#!/usr/bin/env python3
"""rtsp_replace: the nightly RTSP policy (docs/RTSP-NIGHTLY.md). stdlib only; uses rtsp_check.py.

  rtsp_replace.py [--mode dry|live]        check every rtsp device, apply the policy, journal, print the report
  rtsp_replace.py --apply ENV HOST DEVICE SRC_FILE --out FILE   (internal: runs INSIDE the host lease)

Policy (data: config/rtsp-pool.json); scope: every rtsp_video device and any rtsp:// source:
  ok                          nothing to do
  hls / file / no_source      REPORTED only (no channel or file pool exists)
  ip_camera not ok            REPORTED only, never replaced (owner hardware)
  hls                         restore (same channel, new URL, upstream iptv-org list) else replace (same group, unused on the host,
                              our verified list; device renamed), re-probed 20 s later first; stream_catalog.py
  public / loopback (rtsp)    replaced by the first VETTED pool source that plays right now (loopback sources only on
                              the hosts that run vpt-rtsp), at most maxReplacementsPerNight (3) per UTC day, live mode only
Replacement: a lease on the host (`vpt-lease run`; BUSY => the command never runs, nothing is touched), the FULL current
host-config GET devices merged with the one changed DEVICE<n>_VIDEO (never devices:{}: that deletes every DEVICE<n> key,
bug-591e8166), a payload backup (0600) in the state dir, POST /server/settings/host-config, read-back diff, restart of
vpt-stream through /server/system/controlHostService (allowlisted unit), rtsp_check of the new source, rollback to the
backup when anything fails. A lease that was refused (the command never ran, nothing touched) and an apply step that
died (the host may be half-changed) are two different outcomes in the journal: lease_not_granted / apply_failed.
Journal: <state>/rtsp-nightly/journal.jsonl, redacted. Default mode is dry: no writes at all.
"""
import argparse, copy, datetime, json, os, subprocess, sys, time
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import rtsp_check as rc  # noqa: E402
import stream_catalog as sc  # noqa: E402

STATE = os.path.join(os.environ.get('GHOSTY_STATE_DIR') or os.path.expanduser('~/.local/state/ghosty'), 'rtsp-nightly')
SETTLE = int(os.environ.get('RTSP_SETTLE_SECONDS', '15'))
# The night verifies what it installed before it ends: a source can die minutes after it was put in place (a CDN
# whose signed segments expire), and the channel would then stay dead until the next night (bug-80678895).
INSTALL_VERIFY = int(os.environ.get('RTSP_INSTALL_VERIFY_SECONDS', '300'))
# The host reports its device list (with the device names) every 30 s. A renamed device shows its new name
# in the app only once the host has reported it, so the night waits for that report (bug-ee21b77c).
TITLE_CHECK = int(os.environ.get('RTSP_TITLE_CHECK_SECONDS', '90'))
# A live channel can be dark for a scene longer than the window the live layer is read over (30 s): the tile read
# black at 05:48 and the browser played it bright 4 min later (vpt-nipogi/DEVICE13, 2026-11-24). Before the night
# blames the capture side for a black tile, it reads the tile's live layer once more, this long after the first read.
TILE_RECHECK = int(os.environ.get('RTSP_TILE_RECHECK_SECONDS', '120'))
# The A/V drift the browser's player cannot sync: the audio and the video of the host's republished segment sit
# this many seconds apart on the timeline (bug-c54ea30f on BFM2: the audio 5572 s away from the video). Below it,
# the offset is mux jitter and says nothing (TV3V measured +0.016 s on 2026-11-27 while it played).
AV_DRIFT_SECONDS = float(os.environ.get('RTSP_AV_DRIFT_SECONDS', '1'))
# The early warning (owner 2026-12-01: the drift is caught before the tile goes black). Below 1 s the offset is mux
# jitter (TV3V measured +0.016 s on 2026-11-27 while it played), so the warning starts well above that. A drift
# that grows faster than the rate line crosses the 1 s line inside the night.
AV_WARN_SECONDS = float(os.environ.get('RTSP_AV_WARN_SECONDS', '0.5'))
AV_WARN_RATE = float(os.environ.get('RTSP_AV_WARN_RATE_SPH', '5'))
# The noise floor (owner 2026-12-01): the warning line follows what the host normally shows. A host whose devices sit
# 0.4 s apart is not warned about at 0.5 s, and a clean host is warned about earlier than the fixed line. The line of
# a host is NOISE_FACTOR times its own jitter, held between the min and the max.
AV_NOISE_FACTOR = float(os.environ.get('RTSP_AV_NOISE_FACTOR', '6'))
AV_WARN_MIN = float(os.environ.get('RTSP_AV_WARN_MIN', '0.1'))
AV_WARN_MAX = float(os.environ.get('RTSP_AV_WARN_MAX', '2'))
# How many nights the floor is read over (owner 2026-12-01): one night was too small a sample for a host whose
# jitter moves from night to night.
AV_NOISE_NIGHTS = int(os.environ.get('RTSP_AV_NOISE_NIGHTS', '7'))
# The empty-slot proposals rotate (owner 2026-12-01): the same five channels were proposed every night, so the
# candidates nobody has been offered come first. How many nights of proposals count as "offered".
SUGGESTION_HISTORY_NIGHTS = int(os.environ.get('RTSP_SUGGESTION_HISTORY_NIGHTS', '7'))
AGENT = 'codebox:rtsp-nightly'


def read_mode(name, default='dry'):
    try:
        with open(os.path.join(STATE, name), encoding='utf-8') as f:
            return 'live' if f.read().strip() == 'live' else default
    except OSError:
        return default


def journal(ev):
    os.makedirs(STATE, exist_ok=True)
    ev = {'at': datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds'), **ev}
    with open(os.path.join(STATE, 'journal.jsonl'), 'a', encoding='utf-8') as f:
        f.write(rc.redact(json.dumps(ev, ensure_ascii=False)) + '\n')


def replaced_today():
    today = datetime.datetime.now(datetime.timezone.utc).date().isoformat()
    n = 0
    try:
        for line in open(os.path.join(STATE, 'journal.jsonl'), encoding='utf-8'):
            try:
                e = json.loads(line)
            except ValueError:
                continue
            if e.get('event') == 'replace' and e.get('outcome') in ('replaced', 'rolled_back') and e.get('at', '').startswith(today):
                n += 1
    except OSError:
        pass
    return n


def candidates(entry, pool, exclude=()):
    """Vetted pool sources usable for this device, current source excluded (and the ones that just died)."""
    for s in pool['sources']:
        if not s.get('vetted') or s['url'] == entry['url'] or s['url'] in exclude:
            continue
        if rc.is_http(s['url']) != rc.is_http(entry['url']):  # an HLS device gets an HLS source, an rtsp device an rtsp one
            continue
        if s['kind'] == 'loopback' and entry['host'] not in [h.strip() for h in os.environ.get(s.get('hostsEnv', ''), '').split(',')]:
            continue
        yield s


def probe_pool(pool, ssh_map, timeout):
    """Probe the pool's own candidates, so the report says whether the pool still plays (the pool is never edited here).

    A loopback source only exists on the host that runs it: it is probed from there (through that host's ssh alias),
    the public ones from codebox. Without an alias a loopback source reads 'unverified', never 'ok'.
    The entries are probed in parallel (bug-5473cd69): the public ones time out, and one after the other they added
    about 35 s to every night. The order of the pool file is kept in the report."""
    sources = pool.get('sources', [])

    def one(s):
        if s.get('probe') is False:
            # The owner marked this entry: it is not probed tonight (the report says so, with the reason), so a
            # known-blocked candidate does not cost the night its timeout and does not repeat its failure.
            return {'id': s['id'], 'kind': s.get('kind'), 'vetted': s.get('vetted'), 'status': 'skipped',
                    'from': 'not probed', 'url': s['url'], 'why': s.get('skipReason') or 'not probed tonight'}
        ssh, where = None, 'codebox'
        hosts = [h.strip() for h in (os.environ.get(s.get('hostsEnv') or '') or '').split(',') if h.strip()]
        if hosts:
            ssh = ssh_map.get(hosts[0])
            where = hosts[0] if ssh else f'{hosts[0]} (no ssh alias)'
        res = rc.check_stream(s['url'], timeout, ssh)
        return {'id': s['id'], 'kind': s.get('kind'), 'vetted': s.get('vetted'), 'status': res['status'], 'from': where, 'url': s['url']}

    if not sources:
        return []
    with ThreadPoolExecutor(max_workers=min(6, len(sources))) as ex:
        return list(ex.map(one, sources))


def pick_hls(entry, catalog, used_urls, ssh_map, timeout, tries=8, exclude=()):
    """restore (same channel, new URL) else replace (same group, unused on the host); first that plays, probed from the host."""
    ssh = ssh_map.get(entry['host'])
    for n, (how, c, new_name) in enumerate(sc.candidates(entry.get('name', ''), entry['url'], used_urls, catalog)):
        if n >= tries:
            break
        if c['url'] in exclude:  # a source that just died is never taken again
            continue
        if rc.check_stream(c['url'], timeout, ssh)['status'] == 'ok':
            return {'id': f"{how}:{c['name']}", 'url': c['url'], 'how': how, 'name': new_name, 'label': c['name']}
    return None


def confirm_down(entry, ssh_map, timeout):
    """A live TV channel can blink or answer slowly: re-probe 20 s later with 3x the timeout. -> the confirmed status."""
    time.sleep(int(os.environ.get('RTSP_CONFIRM_SECONDS', '20')))
    return rc.check_stream(entry['url'], timeout * 3, ssh_map.get(entry['host']))['status']


def recheck_tile_live(entry, timeout=20):
    """The tile's live layer read again, TILE_RECHECK seconds after the night read it the first time: a dark scene
    can outlast the window the live layer is judged over. -> its luma, or None when the layer cannot be read (a layer
    that cannot be read is no signal at all, bug-4f69009f: it never means a dark one)."""
    base = rc.tile_base(entry)
    if not base:
        return None
    time.sleep(TILE_RECHECK)
    _, live, _ = rc.stream_media(base, timeout)
    return None if live is None else round(live, 1)


def pick(entry, pool, ssh_map, timeout, exclude=()):
    """First vetted candidate that plays now, probed from the host when we have an ssh alias for it (its network matters)."""
    for s in candidates(entry, pool, exclude):
        ssh = ssh_map.get(entry['host'])
        if rc.is_loopback(s['url']) and not ssh:
            continue
        if rc.check_stream(s['url'], timeout, ssh)['status'] == 'ok':
            return s
    return None


# The lease CLI says on stderr when it got the lease ("lease <id> held, running ..."); when it did not,
# the command never ran and nothing was touched. The two must not be reported as the same thing: a failed
# apply step can leave the host half-changed, a refused lease cannot.
LEASE_GRANTED_MARKERS = ('held, running', 'vpt-lease: granted')
LEASE_REFUSED_MARKERS = ('busy', 'waiting claim cancelled', 'claim again if you still need it',
                          'e_not_authority', 'held by', 'lease is fenced')


def apply_failure(detail, cli_missing):
    """Why the apply step produced no result -> 'lease_not_available' | 'lease_not_granted' | 'apply_failed'."""
    if cli_missing:
        return 'lease_not_available'
    low = (detail or '').lower()
    if any(m in low for m in LEASE_GRANTED_MARKERS):
        return 'apply_failed'   # the lease was granted: the apply step itself died
    if any(m in low for m in LEASE_REFUSED_MARKERS):
        return 'lease_not_granted'
    return 'lease_not_granted'  # the lease CLI failed before it could say anything: nothing ran


# ---------------- the apply step (inside the host lease) ----------------
def other_fields(devices, device, changed=('DEVICE_VIDEO',)):
    return {(d, k): v for d, f in devices.items() for k, v in f.items() if not (d == device and k in changed)}


def apply_one(env, host, device, src_file, out):
    servers = rc.parse_pairs(os.environ.get('RTSP_CHECK_SERVERS'))
    server = servers[env]
    with open(src_file, encoding='utf-8') as f:
        src = json.load(f)  # {id, url, how, name?}: chosen and probed by the nightly run just before the lease
    pool_id = src['id']
    ssh = rc.parse_pairs(os.environ.get('RTSP_CHECK_SSH')).get(host)
    base = {'event': 'replace', 'host': host, 'device': device, 'pool': pool_id}
    result = {'outcome': 'refused'}

    def done(outcome, **kw):
        result.update(outcome=outcome, **kw)
        journal({**base, 'outcome': outcome, **kw})
        with open(out, 'w') as f:
            json.dump(result, f)
        return 0 if outcome == 'replaced' else 3

    try:
        token = rc.server_token()
        cfg = rc.host_config(server, token, host)
    except Exception as e:
        # The apply step must always leave a result behind: a silent death reads like a refused lease,
        # and the two are not the same thing (this one may have left the host half-changed).
        return done('apply_failed', reason=f'host-config read failed: {type(e).__name__}')
    devices = cfg.get('devices') or {}
    # The guard that matters: a payload without the other devices deletes them on the host.
    if not devices or device not in devices or not (rc.is_rtsp(devices[device].get('DEVICE_VIDEO', '')) or rc.is_http(devices[device].get('DEVICE_VIDEO', ''))):
        return done('refused', reason='device not found or not an rtsp/http stream source (nothing sent)')
    old = rc.clean_value(devices[device]['DEVICE_VIDEO'])
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
    os.makedirs(os.path.join(STATE, 'backups'), exist_ok=True)
    backup = os.path.join(STATE, 'backups', f'{host}-{device}-{stamp}.json')  # two repairs on one host in one second collided
    fd = os.open(backup, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)  # holds camera credentials: never in the journal
    with os.fdopen(fd, 'w') as f:
        json.dump({'host': host, 'devices': devices}, f)
    base['backup'] = os.path.basename(backup)
    new = copy.deepcopy(devices)
    new[device]['DEVICE_VIDEO'] = src['url']
    renamed = bool(src.get('name')) and src['name'] != devices[device].get('DEVICE_NAME')
    if renamed:
        new[device]['DEVICE_NAME'] = src['name']
    changed = {'DEVICE_VIDEO', 'DEVICE_NAME'} if renamed else {'DEVICE_VIDEO'}

    def save(payload):
        r = rc.api(server, '/server/settings/host-config', token, {'host_name': host, 'devices': payload}, timeout=60)
        return bool(r.get('success'))

    def restart():
        r = rc.api(server, '/server/system/controlHostService', token, {'host_name': host, 'service': 'vpt-stream', 'action': 'restart'}, timeout=90)
        return bool(r.get('success'))

    def rollback(why):
        ok = False
        try:
            ok = save(devices) and restart()
        except Exception as e:
            why += f' (rollback error {type(e).__name__})'
        return done('rolled_back' if ok else 'rollback_failed', reason=why, old=rc.redact(old))

    try:
        if not save(new):
            return rollback('host-config POST refused')
        after = rc.host_config(server, token, host).get('devices') or {}
        if set(after) != set(devices) or other_fields(after, device, changed) != other_fields(devices, device, changed) \
                or rc.clean_value(after.get(device, {}).get('DEVICE_VIDEO', '')) != src['url']:
            return rollback('read-back differs from the merged payload')
        if not restart():
            return rollback('vpt-stream restart failed')
        time.sleep(SETTLE)
        res = rc.check_stream(src['url'], 10, ssh)
        if res['status'] != 'ok':
            return rollback(f"new source not playing: {res['status']}")
    except Exception as e:
        return rollback(f'{type(e).__name__}')
    return done('replaced', how=src.get('how', 'pool'), old=rc.redact(old), new=src['url'],
                old_name=devices[device].get('DEVICE_NAME', ''), new_name=new[device].get('DEVICE_NAME', ''))


# ---------------- the nightly run ----------------
def lease_cmd(env, host, device, pool_id, out, max_wait=None):
    # The first wait is short (5 min): a busy host must not hold the whole night. A repair the lease blocked is
    # retried at the end of the night with the long wait (RTSP_LEASE_RETRY_MAX_WAIT).
    return ['vpt-lease', 'run', os.environ.get('RTSP_LEASE_ENV', 'node1-vpt'), host, '--agent', AGENT, '--kind', 'host', '--priority', 'P3', '--ttl', '10',
            '--max-wait', str(max_wait if max_wait is not None else os.environ.get('RTSP_LEASE_MAX_WAIT', '5')),
            '--purpose', f'rtsp nightly: replace {device} source', '--',
            sys.executable, os.path.abspath(__file__), '--apply', env, host, device, pool_id, '--out', out]  # env = the server label of RTSP_CHECK_SERVERS


def same_title(a, b):
    """Two device titles are the same when they only differ in case or surrounding spaces."""
    return (a or '').strip().casefold() == (b or '').strip().casefold()


def app_device_name(server, host, device, expected=None, timeout=None):
    """The title the app shows for a device.

    The app's device list comes from the host's heartbeat: the host reports its devices with their names
    every 30 s and the server serves that list. A device renamed in the host config shows under its new name
    only once the host reports it, so the night polls until the name shows up (or the timeout is over).
    -> the name the app shows, None when the host never reported the device.
    """
    timeout = TITLE_CHECK if timeout is None else timeout
    try:
        token = rc.server_token()
    except Exception:
        return None
    deadline = time.time() + max(0, timeout)
    while True:
        name = None
        try:
            for h in rc.api(server, '/server/system/getAllHosts', token).get('hosts') or []:
                if h.get('host_name') != host:
                    continue
                for d in h.get('devices') or []:
                    if str(d.get('device_id') or '').lower() == device.lower():
                        name = d.get('device_name')
        except Exception:
            pass
        if name and (expected is None or same_title(name, expected)):
            return name
        if time.time() >= deadline:
            return name
        time.sleep(10)


def apply_with_lease(e, s, max_wait=None):
    """Run the apply step inside the host lease. -> (res, detail, cli_missing). res is None when the lease was not
    granted (nothing was touched) or the apply step wrote no result. detail is the whole output (the journal
    keeps its tail): the "the lease was granted" marker is printed before the command runs, so a tail would lose it."""
    out = os.path.join(STATE, f"apply-{e['host']}-{e['device']}.json")
    src_file = os.path.join(STATE, f"apply-src-{e['host']}-{e['device']}.json")
    os.makedirs(STATE, exist_ok=True)
    with open(src_file, 'w', encoding='utf-8') as f:
        json.dump(s, f)
    p = None
    try:
        p = subprocess.run(lease_cmd(e['env'], e['host'], e['device'], src_file, out, max_wait), capture_output=True, text=True)
    except OSError as exc:
        # The lease CLI itself is missing (or not executable): nothing was touched, but the night must
        # go on and report it instead of dying on the first down stream. (not `as e`: that unbinds the
        # loop variable `e` at the end of the clause.)
        detail = rc.redact(f'{type(exc).__name__}: {exc}')
    else:
        detail = rc.redact((p.stdout or '') + '\n' + (p.stderr or ''))
    try:
        res = json.load(open(out)); os.unlink(out)
    except (OSError, ValueError):
        res = None
    finally:
        # the chosen source is scratch: it must not pile up in the state dir night after night
        try:
            os.unlink(src_file)
        except OSError:
            pass
    return res, detail, p is None


def run(mode, timeout=10, tiles=False):
    pool = rc.load_pool()
    ssh_map = rc.parse_pairs(os.environ.get('RTSP_CHECK_SSH'))
    servers = rc.parse_pairs(os.environ.get('RTSP_CHECK_SERVERS'))
    entries, errors, hosts = rc.inventory(servers, pool)
    results = rc.check_entries(entries, ssh_map, timeout)
    caps = rc.check_captures(entries)  # what the app shows: the tile's snapshot through its server
    pool_state = probe_pool(pool, ssh_map, timeout)  # does the pool still play? (read-only: the pool is never edited here)
    # The empty slots: a channel from the free lists that plays, proposed for each of them and never applied
    # (owner 2026-11-27: the owner was picking the same seven slots by hand every night).
    suggestions = []
    slot_catalog = None
    probed = {}          # what a candidate answered on a host: probed once, not once per slot
    today = datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%d')
    sticky = previous_suggestions(today)   # the proposal of the last night: it stays as long as it plays
    proposed = suggestion_history(today)   # how often each candidate was offered the last nights: the rotation
    streaks = sticky_streaks(today)        # how many consecutive nights a slot held the same channel
    for e in entries:
        if e.get('kind') != 'no_source':
            continue
        if slot_catalog is None:
            slot_catalog, cat_errors = sc.load()
            errors.extend(cat_errors)
        used = [x.get('url') for x in entries if x.get('host') == e['host']]
        used += [s['url'] for s in suggestions if s['host'] == e['host']]
        s = suggest_channel(e, slot_catalog or [], used, ssh_map, timeout, probed=probed,
                            sticky=sticky.get((e['host'], e['device'])), proposed=proposed,
                            held=streaks.get((e['host'], e['device'])))
        if s:
            s.update({'host': e['host'], 'device': e['device']})
            suggestions.append(s)
    capture_mode = read_mode('capture-mode')  # the capture-driven repair has its own switch: dry until one clean night
    budget = int(pool.get('maxReplacementsPerNight', 3)) - replaced_today()
    rows = []
    catalog = None
    chosen = {}
    deferred = []   # repairs the host lease blocked: retried at the end of the night
    installed = []  # the sources this night put in place: verified again before the night ends
    # The browser layer: what the app really shows (owner 2026-11-27). It runs after the probes, so the probes
    # are not slowed by the browser's own load, and a tile that reads broken is probed again on its own.
    evidence_dir = os.path.join(STATE, f"evidence-{datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%d')}")
    os.makedirs(evidence_dir, exist_ok=True)
    # The tiles whose proof the night's own rows will need: a dark snapshot with a live video (the note). Their
    # frame is kept next to the frames of the tiles that do NOT play, so the rule "a fixed tile also plays live
    # on hover, and its picture is not black" has a picture next to it.
    proof = [{'host': e['host'], 'capture': e.get('capture')} for e, cap in zip(entries, caps)
             if cap.get('capture') == 'ok' and cap.get('luma') is not None and cap['luma'] < rc.BLACK_LUMA]
    tiles_block = rc.tile_sweep(entries, servers, enabled=tiles, evidence_dir=evidence_dir, proof=proof)
    verdicts = rc.tile_verdicts(tiles_block, entries)
    # The re-check of the tiles that were black the night before (owner 2026-12-01): a short second sweep of those
    # cards only, so a recovery is read and not guessed (on 2026-12-01 one of the two black tiles had recovered
    # while two others had gone black). It runs even when the night does not sweep the whole grid (owner 2026-12-01:
    # a recovery was read on no night at all, because the re-check waited for the full sweep): it is a handful of
    # cards, and without a browser it says why instead of staying silent.
    recheck = {'since': None, 'plan': [], 'checked': 0, 'playing': 0, 'recovered': [], 'still_black': [], 'why': None}
    recheck_verdicts = {}
    prev_path, prev_rows = previous_report(today)
    plan = black_tiles_of(prev_rows)
    titles = previous_tile_titles(today)
    cap_paths = {(e.get('host'), e.get('device')): e.get('capture') for e in entries}
    for p in plan:
        p['capture'] = cap_paths.get((p['host'], p['device']))
        p['card'] = titles.get((p['host'], p['capture'])) if p.get('capture') else None
    recheck['plan'] = plan
    if prev_path:
        recheck['since'] = os.path.basename(prev_path)
    if plan:
        # the card is opened by its title: the device's name and, when it differs, the title of last night's card
        names = [n for p in plan for n in (p.get('name'), p.get('card')) if n]
        if names:
            blk2 = rc.tile_sweep(entries, servers, enabled=True, evidence_dir=None, proof=[], only=names)
            recheck['why'] = blk2.get('why')
            recheck_verdicts = rc.tile_verdicts(blk2, entries)
            for p in plan:
                v = recheck_verdicts.get((p['host'], p['device']))
                if not v or not isinstance(v.get('plays'), bool):
                    continue
                p['plays'] = v['plays']
                (recheck['recovered'] if v['plays'] else recheck['still_black']).append(f"{p['host']}/{p['device']}")
            recheck['checked'] = sum(1 for p in plan if 'plays' in p)
            recheck['playing'] = len(recheck['recovered'])

    def choose(e, exclude=()):
        """The source this device could get tonight: the same channel under a new URL, else another channel of the
        same group (hls), else the first vetted pool source that plays (rtsp). -> the choice, or None."""
        nonlocal catalog
        if e['kind'] == 'hls':
            if catalog is None:
                catalog, cat_err = sc.load()
                errors.extend(cat_err)
            used = [x['url'] for x in entries if x['host'] == e['host']] + chosen.setdefault(e['host'], [])
            s = pick_hls(e, catalog, used, ssh_map, timeout, exclude=exclude)
            if s:
                chosen[e['host']].append(s['url'])  # one channel per host: never give it to a second device tonight
            return s
        p0 = pick(e, pool, ssh_map, timeout, exclude)
        return p0 and {'id': p0['id'], 'url': p0['url'], 'how': 'replace', 'label': f"pool {p0['id']}"}

    def apply_choice(e, s, row, max_wait=None):
        """Apply a chosen source under the host lease; the row says what happened. -> the outcome."""
        res, detail, cli_missing = apply_with_lease(e, s, max_wait)
        if res is None:  # the lease was refused or the apply step died: no stream was replaced
            why = apply_failure(detail, cli_missing)
            if why == 'lease_not_available':
                row['action'] = 'report: the lease command could not be run (vpt-lease missing), nothing touched'
            elif why == 'apply_failed':
                row['action'] = 'report: the lease was granted but the apply step failed (see the journal), the host may be half-changed'
            else:
                row['action'] = 'report: host lease not granted (busy or refused), nothing touched'
            journal({'event': 'replace', 'host': e['host'], 'device': e['device'], 'outcome': why, 'detail': detail[-200:]})
            return why
        row['action'] = (f"report: the apply step failed ({res.get('reason', 'see the journal')}), nothing replaced"
                         if res['outcome'] == 'apply_failed' else f"{res['outcome']} ({s['how']}: '{s['label']}')")
        return res['outcome']
    # The A/V drift rate needs the offsets of the last night: they are read before the rows are built.
    prev_av, prev_hours = previous_av_offsets(today)
    # The noise floor of each host (owner 2026-12-01): the warning line follows what that host normally shows, so a
    # noisy host is not warned about at the fixed line and a clean host is warned about earlier.
    floors = host_noise_floors(host_offsets_over_nights(today))
    for e, r, cap in zip(entries, results, caps):
        row = rc.public_entry(e, r)
        row.update({k: v for k, v in cap.items() if k != 'detail'})
        src_ok = r['status'] in rc.OK_STATES
        black_src = False
        tile = verdicts.get((e['host'], e['device']))
        if tile:
            row['tile'] = tile
        tile_bad = bool(tile) and tile.get('plays') is False
        # The re-check of the night before (owner 2026-12-01): this tile was black last night, and this is what the
        # browser says about it now.
        rc2 = recheck_verdicts.get((e['host'], e['device']))
        if rc2:
            row['tile_recheck'] = rc2
        # Two observations of the same tile that disagree: the re-check of last night's black tiles said it plays and
        # the sweep says it does not. The tile is flaky, not a firm fault of the host's capture side (owner 2026-12-02:
        # the night blamed the capture side for a tile it had itself seen play).
        flaky = bool(tile_bad and rc2 and rc2.get('plays') is True)
        if flaky:
            row['tile_flaky'] = True
        av = cap.get('av')
        if av and av.get('offset') is not None:
            # The drift rate: how fast the offset grows since the last night (the capture side republishes with a
            # growing delay). Two measurements are needed, so there is no rate on the first night.
            rate = av_drift_rate(av['offset'], prev_av.get((e['host'], e['device'])), prev_hours)
            if rate is not None:
                av['rate'] = rate
        drift = bool(av) and abs(av['offset']) >= AV_DRIFT_SECONDS
        # The early warning (owner 2026-12-01): a drift that is close to the line, or that grows fast, is named
        # while the tile still plays: the owner hears it before the black tile, not after it. The line is the one of
        # that host (its own jitter), not a fixed number for every host (owner 2026-12-01, the noise floor).
        line = warn_line(e['host'], floors)
        warn = bool(av) and av.get('offset') is not None and (
            abs(av['offset']) >= line
            or (av.get('rate') is not None and av['rate'] >= AV_WARN_RATE))
        file_black = src_ok and cap['capture'] == 'black' and e['kind'] == 'file'
        if src_ok and cap['capture'] == 'black' and e['kind'] == 'hls':
            # Judge the channel over a WINDOW of frames, not on its first frame (2026-11-14): the first frame of a
            # Pluto TV channel is the dark start of an ad break (17/255 on vpt-nipogi/DEVICE7) while the channel
            # itself is bright (103-119 over the window). A channel that is really black stays dark in every
            # sample (16/255 on vpt-nipogi/DEVICE31), so the window does not hide a dead channel.
            y = rc.source_luma(e['url'], 20, ssh_map.get(e['host']))
            row['source_luma'] = None if y is None else round(y, 1)
            black_src = y is not None and y < rc.BLACK_LUMA
            if not black_src:
                # The channel plays, so the tile's darkness is a moment of the channel, not a dead channel. The live
                # layer is read over a 30 s window, and a dark scene can outlast it (vpt-nipogi/DEVICE13 read black at
                # 05:48 and the browser played it bright 4 min later, 2026-11-24): read the tile once more before the
                # night calls it black (bug-9a0cd4c9).
                again = recheck_tile_live(e)
                if again is not None:
                    cap['live_luma'] = again
                    row['live_luma'] = again
                    if again >= rc.BLACK_LUMA:
                        cap['capture'] = 'ok'
                        row['capture'] = 'ok'
        if e['kind'] == 'youtube':
            # A YouTube device (its source is in DEVICE_YOUTUBE_URL) is not an RTSP stream: the nightly has nothing
            # to probe and nothing to replace, and it is not a down stream (2026-11-22).
            row['action'] = 'report: a YouTube device (its source is in DEVICE_YOUTUBE_URL): the nightly does not manage it'
        elif file_black:
            # A file is only reported, never changed, and never blamed on the capture side (owner, 2026-11-13).
            # The clip's own picture is measured now (bug-59664715), so the line says what was seen instead of
            # assuming a cause: the clip's own dark frame, or a tile that shows something else.
            fl = rc.file_luma(e['url'], 20, ssh_map.get(e['host']))
            row['source_luma'] = None if fl is None else round(fl, 1)
            if fl is None:
                row['action'] = ("report: the tile's snapshot and its live video are black: the clip's own picture could"
                                 " not be read (the capture side is not proven), not changed")
            elif fl < rc.BLACK_LUMA:
                row['action'] = ("report: the tile's snapshot and its live video are black, and the clip's own picture is"
                                 f" dark too (luma {row['source_luma']}): the black frame is the clip's own, not a dead"
                                 " stream, not changed")
            else:
                row['action'] = (f"report: the clip plays (luma {row['source_luma']}) but the tile's snapshot and its live"
                                 " video are black: the tile's own frames are dark, not changed")
        elif src_ok and not black_src and cap['capture'] not in ('ok', 'unknown'):
            if cap['capture'] == 'multi_audio':
                row['action'] = (f"report: the source plays but the host stream has {cap.get('audio')} audio tracks: the browser's"
                                 " live player cannot play it: the host's vpt-stream runs a run_ffmpeg.sh from before the one-track"
                                 " fix (bug-ea31641c): restart vpt-stream on that host under its lease, not changed")
            else:
                what = ("the tile's snapshot and its live video are black" if cap['capture'] == 'black'
                        else f"the tile's snapshot is {cap['capture']}")
                row['action'] = (f"report: the source plays but {what}"
                                 + (f" ({cap['age']} s old)" if cap['capture'] == 'stale' and cap.get('age') is not None else '')
                                 + ": host capture side (vpt-stream / thumbnails), not changed"
                                 + (f" (the live layer was re-read {TILE_RECHECK} s later: still dark, live luma {cap['live_luma']:.0f})"
                                    if cap.get('live_luma') is not None and cap['live_luma'] < rc.BLACK_LUMA
                                    and cap['capture'] == 'black' else ''))
        elif src_ok and not black_src and (tile_bad or drift):
            # The source plays but the app's own player does not: the fault is on the host's capture side
            # (vpt-stream), and a channel that plays is never replaced (owner 2026-11-27). The browser layer
            # catches what the capture column cannot see (the capture column reads the segment, not the player).
            tile_part = ''
            if tile_bad:
                # The evidence of the verdict, in the order the nightly session reads it: the buffer, the picture,
                # and what moves (the clock over the two seconds, the clock over the whole time it was watched, the
                # picture itself: a live tile at the live edge nudges its clock backward when it re-syncs).
                seen = [f"readyState {tile.get('readyState')}"]
                seen.append('the picture is black' if not tile.get('bright') else f"brightest pixel {tile.get('bright')}")
                if tile.get('dt'):
                    seen.append('the clock moves')
                elif tile.get('dt_total'):
                    seen.append(f"the clock runs over the whole time it was watched (+{tile.get('dt_total')} s)")
                else:
                    seen.append('the clock does not move')
                if tile.get('picture_changed'):
                    seen.append('the picture changes')
                tile_part = "the tile does not play in the app's browser (" + ', '.join(seen) + ')'
            drift_part = ''
            if drift:
                off = av['offset']
                rate = av.get('rate')
                drift_part = (f"the host's republished segment carries the audio {abs(off):.3f} s "
                              f"{'behind' if off > 0 else 'ahead of'} the video (audio at {av['audio']:.3f} s, "
                              f"video at {av['video']:.3f} s): the browser's player cannot sync the two"
                              + (f"; the offset {'grows' if rate > 0 else 'shrinks'} {abs(rate):.1f} s/h since the last night"
                                 if rate is not None else ''))
            if e['kind'] == 'file' and tile_bad:
                # A file is never blamed on the capture side: its own picture decides (bug-59664715, owner 2026-11-13).
                fl = rc.file_luma(e['url'], 20, ssh_map.get(e['host']))
                row['source_luma'] = None if fl is None else round(fl, 1)
                row['action'] = (f"report: {tile_part} and the clip's own picture is luma {row['source_luma']}:"
                                 " the tile shows the clip's own frames, not changed"
                                 + (f" ({drift_part})" if drift_part else ''))
            else:
                parts = ([tile_part] if tile_bad else []) + ([drift_part] if drift_part else [])
                if flaky:
                    row['action'] = ("report: the source plays but " + ' and '.join(parts) +
                                     ": the tile is flaky (it played at the re-check of last night's black tiles and "
                                     "did not play again in the sweep): the capture side at that moment, nothing changed")
                else:
                    row['action'] = ("report: the source plays but " + ' and '.join(parts) +
                                     ": host capture side (vpt-stream), not changed")
        elif src_ok and not black_src:
            # The thumbnail was dark but the live video plays: the tile is not broken, a looping clip simply moves
            # (2026-11-13, bug-6b227d92). Say so instead of losing it.
            dark_thumb = cap.get('luma') is not None and cap['luma'] < rc.BLACK_LUMA
            moment = 'clip' if e['kind'] == 'file' else 'channel'
            if cap['capture'] == 'ok' and dark_thumb:
                # the two numbers are the proof of the note (bug-6c8bbe31): the reader must not need the JSON for them.
                # A note is not an action: it has its own field, so the action column stays readable (owner 2026-11-27).
                nums = f"snapshot luma {cap['luma']:.0f}"
                if cap.get('live_luma') is not None:
                    nums += f", live luma {cap['live_luma']:.0f}"
                row['action'] = 'none'
                row['note'] = (f"the tile's snapshot was dark but the live video plays (a dark moment of the {moment}),"
                               f" not changed ({nums})")
            else:
                if cap['capture'] == 'unknown' and dark_thumb:
                    # the live video could not be read: the tile is not proven broken, and it is not blamed either
                    row['action'] = ("report: the tile's snapshot is dark and its live video could not be read: the tile is not"
                                     " proven broken (the capture side), not changed")
                else:
                    row['action'] = ('none' if r['status'] == 'ok' or cap['capture'] == 'ok'
                                     else 'report: cannot verify from codebox (no ssh alias, no host snapshot)')
        elif black_src and capture_mode != 'live':
            row['action'] = "report: the channel's own picture is black (host snapshot and source frame); capture checks are dry, nothing changed"
        elif black_src and budget <= 0:
            row['action'] = 'report: black channel; replacement budget used up tonight'
        elif r['status'] == 'ok' and not black_src:
            row['action'] = 'none'
        elif r['status'] == 'unverified' and not black_src:
            row['action'] = 'report: cannot verify from codebox (no ssh alias for the host)'
        elif e['kind'] in ('file', 'no_source'):
            row['action'] = f"report: {e['kind']} source not ok (never replaced automatically: no file pool, and an empty source is the owner's call)"
            if e['kind'] == 'no_source':
                sug = next((s for s in suggestions if s['host'] == e['host'] and s['device'] == e['device']), None)
                if sug:
                    # Suggested, never applied: the row carries the proposal, the night writes nothing.
                    row['suggestion'] = sug
        elif e['kind'] == 'ip_camera':
            row['action'] = 'report: camera down (owner hardware, never replaced)'
        elif budget <= 0:
            row['action'] = 'report: replacement budget used up tonight'
        elif not black_src and (confirmed := confirm_down(e, ssh_map, timeout)) in rc.OK_STATES:
            # It failed once and played on the confirming re-probe: it plays, so it is not a down stream (2026-11-22).
            row['status'] = 'flaky'
            row['action'] = f"report: {r['status']} once, played on the re-probe (slow or flaky), nothing touched"
        elif not black_src and confirmed == 'frozen':
            row['action'] = 'report: frozen picture confirmed (could be a still or radio channel), not changed automatically'
        else:
            s = choose(e)
            if not s:
                row['action'] = ('report: no working same channel or same-group channel in the lists' if e['kind'] == 'hls'
                                 else 'report: no vetted pool source plays now')
            elif mode != 'live':
                row['action'] = f"dry: would {s['how']} with '{s['label']}'" + (f" (device renamed '{s['name']}')" if s.get('name') and s['name'] != e.get('name') else '')
            else:
                outcome = apply_choice(e, s, row)
                if outcome in ('replaced', 'rolled_back'):
                    budget -= 1
                if outcome == 'lease_not_granted':
                    # The host was busy for the short wait: try again at the end of the night, when the other
                    # work is done and the lease is more likely free. A busy lease must not cost the night a stream.
                    deferred.append((e, s, row))
                elif outcome == 'replaced':
                    installed.append((e, s, row))
        if warn and row.get('action') == 'none':
            # A drifting tile that still plays: the note says it before it goes black (owner 2026-12-01).
            row['note'] = ((row.get('note') + '; ') if row.get('note') else '') + drift_note(av, line)
        rows.append(row)
        journal({'event': 'check', 'host': row['host'], 'device': row['device'], 'kind': row['kind'], 'status': row['status'], 'capture': row.get('capture'), 'luma': row.get('luma'), 'action': row['action'], 'note': row.get('note'), 'source': row['source']})
    # The night is over: retry the repairs the host lease blocked, with the long wait.
    for e, s, row in deferred:
        if budget <= 0:
            row['action'] = 'report: replacement budget used up tonight'
            continue
        outcome = apply_choice(e, s, row, max_wait=int(os.environ.get('RTSP_LEASE_RETRY_MAX_WAIT', '20')))
        if outcome in ('replaced', 'rolled_back'):
            budget -= 1
        if outcome == 'replaced':
            installed.append((e, s, row))
        elif outcome == 'lease_not_granted':
            row['action'] = 'report: host lease not granted again at the end of the night, nothing touched'
        elif outcome == 'apply_failed':
            row['action'] = ('report: the lease was granted but the apply step failed at the end of the night (see the journal),'
                             ' the host may be half-changed')
        journal({'event': 'check', 'host': row['host'], 'device': row['device'], 'kind': row['kind'], 'status': row['status'], 'capture': row.get('capture'), 'luma': row.get('luma'), 'action': row['action'], 'note': row.get('note'), 'source': row['source']})
    # Before the night ends: verify what it installed. A source can die minutes after it was put in place (a CDN
    # whose signed segments expire, bug-80678895) and the channel would then stay dead until the next night.
    if mode == 'live' and installed:
        time.sleep(INSTALL_VERIFY)
        for e, s, row in list(installed):
            st = rc.check_stream(s['url'], timeout * 3, ssh_map.get(e['host']))['status']
            if st in ('ok', 'unverified', 'frozen'):
                row['action'] += ' (the new source still plays)'
                journal({'event': 'verify', 'host': e['host'], 'device': e['device'], 'outcome': 'plays', 'source': s['url']})
                # The title the app shows for the device comes from the host's device list: a renamed
                # device is renamed on the tile only once the host has reported the new name
                # (bug-ee21b77c). Only a device the night really renamed is checked.
                new_title = (s.get('name') or '').strip()
                if new_title and not same_title(new_title, e.get('name')):
                    shown = app_device_name(e['server'], e['host'], e['device'], expected=new_title)
                    row['app_title'] = shown
                    if shown and same_title(shown, new_title):
                        row['action'] += f" (the app shows the new title {shown!r})"
                        journal({'event': 'verify', 'host': e['host'], 'device': e['device'], 'outcome': 'title_updated', 'name': new_title})
                    else:
                        row['action'] += (f" (the app still shows the title {shown!r})" if shown
                                          else " (the app shows no title for the device)")
                        journal({'event': 'verify', 'host': e['host'], 'device': e['device'], 'outcome': 'title_stale', 'name': new_title, 'shown': shown})
                continue
            # the source the night installed is dead again: take the next candidate that plays
            if budget <= 0:
                row['action'] += ' (the new source died again: the replacement budget is used up tonight)'
                journal({'event': 'verify', 'host': e['host'], 'device': e['device'], 'outcome': 'died_again', 'source': s['url'], 'detail': 'no budget left tonight'})
                continue
            s2 = choose(e, exclude=(s['url'],))
            if not s2:
                row['action'] += ' (the new source died again and no other source plays now)'
                journal({'event': 'verify', 'host': e['host'], 'device': e['device'], 'outcome': 'died_again', 'source': s['url'], 'detail': 'no other candidate plays'})
                continue
            before = row['action']
            outcome = apply_choice(e, s2, row)
            if outcome in ('replaced', 'rolled_back'):
                budget -= 1
            row['action'] = f"{before}, but the new source died again: {row['action']}"
            journal({'event': 'verify', 'host': e['host'], 'device': e['device'], 'outcome': f"died_again_{outcome}", 'source': s['url'], 'new': s2['url']})
        for e, s, row in installed:
            journal({'event': 'check', 'host': row['host'], 'device': row['device'], 'kind': row['kind'], 'status': row['status'], 'capture': row.get('capture'), 'luma': row.get('luma'), 'action': row['action'], 'note': row.get('note'), 'source': row['source']})
    return {'mode': mode, 'streams': rows, 'errors': errors, 'hosts': hosts, 'pool': pool_state, 'tiles': tiles_block,
            'suggestions': suggestions, 'drift': drift_warnings(rows, floors), 'recheck': recheck,
            'delta': delta_since_last_night(rows, datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%d'))}


def sticky_streaks(today, nights=None):
    """-> {(host, device): (url, the number of consecutive nights the same channel was proposed for that slot)}.

    The streak stops at the first night that proposed something else (owner 2026-12-01: the owner sees at a glance a
    proposal that never moves, and a slot that has held the same channel for a week says so)."""
    streaks = {}
    broken = set()
    for _path, rows in recent_reports(today, nights or SUGGESTION_HISTORY_NIGHTS):
        for r in rows:
            sug = r.get('suggestion') or {}
            key = (r.get('host'), r.get('device'))
            if key in broken:
                continue
            url = sc.base_url(sug['url']) if sug.get('url') else None
            if key not in streaks:
                if url:
                    streaks[key] = [url, 1]
            elif url == streaks[key][0]:
                streaks[key][1] += 1
            else:
                broken.add(key)      # an older night proposed another channel: the streak is broken there
    return {k: (v[0], v[1]) for k, v in streaks.items()}


def suggest_channel(entry, catalog, used_urls, ssh_map, timeout, tries=8, probed=None, sticky=None, proposed=None,
                    held=None):
    """A channel an EMPTY slot could take, from the free lists: the first that plays, probed from the host.

    Suggested only, never applied: an empty source is the owner's call (owner 2026-11-27). The owner was picking
    the same seven slots by hand every night; the night can propose one that plays, from the same lists the
    replacement path uses. Our verified list comes first, so the proposal is the same from one night to the next.
    probed: what an earlier slot already probed on that host (a candidate is probed once, not once per slot).
    sticky: the channel proposed for this slot the last night.
    proposed: how many of the last nights each candidate was proposed (the rotation, owner 2026-12-01: the same
    five channels were proposed every night, so the candidates nobody has been offered come first and the proposal
    walks over the free list). The sticky channel stays available, but it comes last: it is tried even when the
    limit of tried candidates is spent, so a slot never loses its proposal because the list rotated.
    held: the streak of that slot ((url, the number of consecutive nights)), so the row says how long the channel it
    proposes has been proposed for that slot."""
    ssh = ssh_map.get(entry['host'])
    used = {sc.base_url(u) for u in used_urls if u}
    pool = [c for c in catalog if not c.get('ua') and sc.base_url(c['url']) not in used]
    pool.sort(key=lambda c: c.get('list') != 'repo')      # verified list first, then the upstream: stable
    if proposed:
        pool.sort(key=lambda c: proposed.get(sc.base_url(c['url']), 0))   # the least offered first: stable
    head, tail = pool, []
    if sticky:
        base = sc.base_url(sticky)
        head = [c for c in pool if sc.base_url(c['url']) != base]
        tail = [c for c in pool if sc.base_url(c['url']) == base]
    for n, c in enumerate(list(head[:tries]) + tail):
        key = (entry['host'], c['url'])
        if probed is not None and key in probed:
            ok = probed[key]
        else:
            ok = rc.check_stream(c['url'], timeout, ssh).get('status') == 'ok'
            if probed is not None:
                probed[key] = ok
        if ok:
            return {'name': c['name'], 'url': c['url'], 'group': c.get('group', ''), 'how': 'suggest',
                    'probed': 'ok', 'from': entry['host'], 'list': c.get('list', ''),
                    'sticky': bool(sticky) and sc.base_url(c['url']) == sc.base_url(sticky),
                    'offered_nights': (proposed or {}).get(sc.base_url(c['url']), 0),
                    'held_nights': (held[1] if held and held[0] == sc.base_url(c['url']) else 1)}
    return None


def row_state(row):
    """-> how a device's tile stands: black (the capture column), broken (the browser's own player) or ok.
    Two nights are compared on this, so the report can say what changed since the last one."""
    if row.get('capture') == 'black':
        return 'black'
    tile = row.get('tile') or {}
    if tile.get('plays') is False:
        return 'broken'
    return 'ok'


def previous_tile_titles(today):
    """-> {(host, capture): the title of the card} of the last night before today.

    The card's title is not always the device's name (a device named "PD Movie 12 - The Golem (1920)" shows as
    "Samsung TV"), so the re-check of a black tile needs both (owner 2026-12-01)."""
    path, _prev = previous_report(today)
    if path is None:
        return {}
    try:
        with open(path, encoding='utf-8') as f:
            rep = json.load(f)
    except (OSError, ValueError):
        return {}
    out = {}
    for t in (rep.get('tiles') or {}).get('tiles') or []:
        if t.get('host') and t.get('capture') and t.get('name'):
            out[(t['host'], t['capture'])] = t['name']
    return out


def black_tiles_of(rows):
    """-> the tiles that were black or broken in those rows (the re-check of the night before, owner 2026-12-01).

    A tile that was black last night is opened again tonight, so a recovery is read and not guessed: on 2026-12-01
    one of the two black tiles had recovered while two others had gone black."""
    out = []
    for r in rows or []:
        state = row_state(r)
        if state in ('black', 'broken'):
            out.append({'host': r.get('host'), 'device': r.get('device'), 'name': r.get('name'), 'state': state})
    return out


def previous_report(today):
    """-> (the path of the last night's report before today, its rows). The dry reports of a day are ignored:
    a dry run must not become the night the next one is compared to."""
    cands = []
    try:
        names = os.listdir(STATE)
    except OSError:
        return None, []
    for f in names:
        if not (f.startswith('report-') and f.endswith('.json')):
            continue
        day = f[len('report-'):-len('.json')]
        if len(day) == 10 and day < today:
            cands.append((day, os.path.join(STATE, f)))
    if not cands:
        return None, []
    cands.sort()
    path = cands[-1][1]
    try:
        with open(path, encoding='utf-8') as f:
            rows = json.load(f).get('streams') or []
    except (OSError, ValueError):
        rows = []
    return path, rows


def previous_suggestions(today):
    """-> {(host, device): the channel proposed for that slot the last night before today}.

    The proposal sticks: it stays the same until that channel stops playing (2026-11-27: the same slot was proposed
    one night as Africa 24 Sport and the next as ADN TV+, so the proposal moved from night to night and stopped
    being a stable decision aid)."""
    path, prev = previous_report(today)
    if path is None:
        return {}
    out = {}
    for r in prev:
        sug = r.get('suggestion') or {}
        if sug.get('url'):
            out[(r.get('host'), r.get('device'))] = sug['url']
    return out


def recent_reports(today, nights=7):
    """-> [(path, rows)] of the last nights before today, the newest first.

    The dry reports of a day are ignored: a dry run must not become the night the next one is compared to."""
    cands = []
    try:
        names = os.listdir(STATE)
    except OSError:
        return []
    for f in names:
        if not (f.startswith('report-') and f.endswith('.json')):
            continue
        day = f[len('report-'):-len('.json')]
        if len(day) == 10 and day < today:
            cands.append((day, os.path.join(STATE, f)))
    cands.sort(reverse=True)
    out = []
    for _day, path in cands[:nights]:
        try:
            with open(path, encoding='utf-8') as f:
                rows = json.load(f).get('streams') or []
        except (OSError, ValueError):
            rows = []
        out.append((path, rows))
    return out


def suggestion_history(today, nights=None):
    """-> {url: the number of nights it was proposed for an empty slot}.

    The rotation (owner 2026-12-01): the same five channels were proposed every night, so the candidates nobody has
    been offered come first and the proposal walks over the free list instead of repeating itself."""
    counts = {}
    for _path, rows in recent_reports(today, nights or SUGGESTION_HISTORY_NIGHTS):
        for r in rows:
            sug = r.get('suggestion') or {}
            if sug.get('url'):
                u = sc.base_url(sug['url'])
                counts[u] = counts.get(u, 0) + 1
    return counts


def previous_av_offsets(today):
    """-> (the A/V offsets of the last night before today, the hours since that report was written).

    The drift rate needs two measurements: the offset alone says how far the audio and the video sit apart, not how
    fast that distance grows (BFM2: 5572.473 s at 05:48, 6591.384 s at 17:22 on 2026-11-27)."""
    path, prev = previous_report(today)
    if path is None:
        return {}, 0.0
    try:
        hours = (time.time() - os.path.getmtime(path)) / 3600.0
    except OSError:
        hours = 0.0
    offs = {}
    for r in prev:
        av = r.get('av') or {}
        if av.get('offset') is not None:
            offs[(r.get('host'), r.get('device'))] = av['offset']
    return offs, hours


def av_drift_rate(now, was, hours):
    """-> the A/V distance's change since the last night (s/h), or None when it cannot be said.

    The distance is |offset|: how far the audio and the video sit apart. A growing rate points at the capture side (it
    republishes with a delay that grows, the host's segment, not the channel); a shrinking one points at a host that is
    healing. The change is read on the distance and not on the signed offset (bug-32b978da: the magnitude of the signed
    offset read a recovering host as a drifting one, so BFM2 was warned about on the night it recovered, 890.113 s ->
    0.003 s)."""
    if now is None or was is None or not hours or hours <= 0:
        return None
    return round((abs(now) - abs(was)) / hours, 1)


def host_offsets_over_nights(today, nights=None):
    """-> {(host, device): the offsets of that device over the last nights}.

    The floor of a host is what it shows over several nights, not on one (owner 2026-12-01): a host whose jitter
    moves from night to night must neither cry wolf nor be warned too late. Only the nights before the one being
    judged are read: a device cannot raise the line of the night it is judged in."""
    out = {}
    for _path, rows in recent_reports(today, nights or AV_NOISE_NIGHTS):
        for r in rows:
            av = r.get('av') or {}
            off = av.get('offset')
            if off is None:
                continue
            out.setdefault((r.get('host'), r.get('device')), []).append(off)
    return out


def host_noise_floors(measurements):
    """-> {host: the jitter that host normally shows} (the median of the offsets of its devices over the nights).

    The floor is read from the nights before the one being judged: a device cannot raise its own line, and a host
    whose clock is noisy must not cry wolf (owner 2026-12-01: a fixed line cried wolf on the noisy hosts and said
    too late on the clean ones). It is a median, so one drifting device does not raise the floor of its host, and
    one noisy night does not move the floor of the nights around it. A host with no history has no floor: it keeps
    the fixed line."""
    per = {}
    for (host, _device), vals in (measurements or {}).items():
        per.setdefault(host, []).extend(abs(v) for v in vals)
    return {h: sorted(v)[len(v) // 2] for h, v in per.items() if v}


def warn_line(host, floors):
    """-> the offset line of that host (s): its own jitter times the factor, held between the min and the max.

    A host with no measurement keeps the fixed line."""
    floor = floors.get(host)
    if not floor:
        return AV_WARN_SECONDS
    return min(max(AV_NOISE_FACTOR * floor, AV_WARN_MIN), AV_WARN_MAX)


def drift_note(av, line=None):
    """-> the sentence a drifting row carries: the capture side republishes the audio off the video."""
    off = av['offset']
    rate = av.get('rate')
    s = (f"warn: the host's republished segment carries the audio {abs(off):.3f} s "
         f"{'behind' if off > 0 else 'ahead of'} the video")
    if rate is not None:
        s += f", and the distance {'grows' if rate > 0 else 'shrinks'} {abs(rate):.1f} s/h since the last night"
    if line is not None:
        s += f" (the line of that host is {line:g} s)"
    return s + (f": the tile reads black once the two are more than {AV_DRIFT_SECONDS:g} s apart"
                " (the browser's player cannot sync them)")


def drift_warnings(rows, floors=None):
    """-> the devices whose A/V drift is heading for a black tile, before it is black (owner 2026-12-01).

    The night already reads the offset of every capture; this says which of them are drifting, so the owner hears it
    while the tile still plays instead of after it went black. A device is warned when its offset is above the line of
    its host (that host's own jitter, owner 2026-12-01: the noise floor), or when it grows faster than the rate line
    (it crosses the drift line inside the night)."""
    floors = floors if floors is not None else {}
    devices = []
    for r in rows or []:
        av = r.get('av') or {}
        off = av.get('offset')
        if off is None:
            continue
        rate = av.get('rate')
        line = warn_line(r.get('host'), floors)
        near = abs(off) >= line
        # Only a distance that GROWS heads for a black tile (bug-32b978da): a host that recovers (the distance
        # shrinking, BFM2 on 2026-12-02) moves away from the line, so it is not warned about.
        fast = rate is not None and rate >= AV_WARN_RATE
        if not (near or fast):
            continue
        why = []
        if near:
            why.append(f"the audio and the video sit {abs(off):.3f} s apart")
        if fast:
            why.append(f"the distance grows {rate:.1f} s/h since the last night")
        devices.append({'host': r.get('host'), 'device': r.get('device'), 'name': r.get('name'),
                        'offset': off, 'rate': rate, 'line': round(line, 3),
                        'warning': ('the host republishes the audio off the video: ' + ' and '.join(why)
                                    + f": the tile reads black once the two are more than {AV_DRIFT_SECONDS:g} s apart")})
    return {'count': len(devices), 'offset_threshold': AV_WARN_SECONDS, 'rate_threshold_sph': AV_WARN_RATE,
            'drift_threshold': AV_DRIFT_SECONDS, 'noise_factor': AV_NOISE_FACTOR,
            'noise_nights': AV_NOISE_NIGHTS,
            'lines': {h: round(warn_line(h, floors), 3) for h in floors},
            'floors': {h: round(f, 4) for h, f in floors.items()},
            'devices': devices}


def delta_since_last_night(rows, today):
    """What changed since the last night: the devices that became black, that recovered, that stay black, and the
    ones whose own player in the app stopped (or started) playing. The nightly session reads a table of a hundred
    rows; this says what moved in it."""
    path, prev = previous_report(today)
    empty = {'since': None, 'newly_black': [], 'recovered': [], 'still_black': [],
             'newly_broken': [], 'still_broken': [], 'recovered_broken': [], 'changed_rows': 0}
    if path is None:
        return empty
    before = {(r.get('host'), r.get('device')): row_state(r) for r in prev}
    after = {(r.get('host'), r.get('device')): row_state(r) for r in rows}
    d = dict(empty)
    d['since'] = os.path.basename(path)
    for key, state in after.items():
        was = before.get(key)
        name = f"{key[0]}/{key[1]}"
        if state == 'black':
            (d['still_black'] if was == 'black' else d['newly_black']).append(name)
        elif was == 'black':
            d['recovered'].append(name)
        if state == 'broken':
            (d['still_broken'] if was == 'broken' else d['newly_broken']).append(name)
        elif was == 'broken':
            d['recovered_broken'].append(name)
        if was is not None and was != state:
            d['changed_rows'] += 1
    return d


def report_path(day, mode):
    """Where the day's report goes. A dry run never overwrites the day's LIVE report: a read-only run
    must not destroy the night's evidence (the report of 2026-11-19 was replaced by an empty dry one
    this way). A dry run beside a live report gets its own file."""
    path = os.path.join(STATE, f'report-{day}.json')
    if mode != 'dry':
        return path
    try:
        with open(path, encoding='utf-8') as f:
            if json.load(f).get('mode') == 'live':
                return os.path.join(STATE, f'report-{day}-dry.json')
    except (OSError, ValueError):
        pass
    return path


def summary(rows):
    """The night's numbers. A device WITHOUT a source is not a down stream: there is no stream to fix (2026-11-22).
    A device the nightly does not manage (a YouTube device) is not one either."""
    by = {}
    for r in rows:
        by.setdefault(r['kind'], {}).setdefault(r['status'], 0)
        by[r['kind']][r['status']] += 1
    return {'streams': len(rows),
            'down': sum(1 for r in rows if r['status'] not in rc.OK_STATES and r['status'] != 'no_source'),
            'no_source': sum(r['status'] == 'no_source' for r in rows),
            'not_managed': sum(r['status'] == 'not_managed' for r in rows),
            'unverified': sum(r['status'] == 'unverified' for r in rows),
            'by_kind': by}


def night_section(rep, day):
    """-> the night's history section, in the doc's format (the nightly history, owner 2026-12-01).

    The history was missing four nights (2026-11-28 to 2026-12-01): the numbers were in the reports, and writing
    them into the doc was left to the session that ran the night. The night writes its own section now, so the
    history never needs a manual backfill."""
    s = rep.get('summary') or {}
    t = rep.get('tiles') or {}
    cov = t.get('coverage') or {}
    hosts = rep.get('hosts') or {}
    rows = rep.get('streams') or []
    # the ok streams of the report: a device the nightly does not manage (a YouTube device) is not one of them, and
    # a stream that could not be probed is not ok either
    ok = sum(1 for r in rows if r.get('status') in rc.OK_STATES
             and r.get('status') not in ('not_managed', 'unverified'))
    replaced = sum(1 for r in rows if str(r.get('action') or '').startswith('replaced'))
    rolled = sum(1 for r in rows if str(r.get('action') or '').startswith('rolled_back'))
    cams = sum(1 for r in rows if 'camera down' in str(r.get('action') or ''))
    capc = {}
    for r in rows:
        k = r.get('capture', 'unknown')
        capc[k] = capc.get(k, 0) + 1
    errs = rep.get('errors') or []
    inv = 'no inventory error' if not errs else f"{len(errs)} inventory error(s)"
    out = [f"### Night of {day} ({rep.get('mode')}, run by the nightly session)", '',
           f"{s.get('streams', 0)} streams checked, **{ok} ok, {s.get('down', 0)} down**, {replaced} replaced, "
           f"{rolled} rolled back, {cams} cameras down, {s.get('unverified', 0)} unverified. "
           f"{hosts.get('walked', 0)} hosts walked, {hosts.get('read', 0)} read, **{inv}**.", '',
           f"- What the app shows (tile snapshots): {json.dumps(capc)}.", '']
    if t.get('status') == 'skipped':
        out += [f"- The browser layer did not run: {t.get('why')}", '']
    else:
        out += [f"- The browser layer: {cov.get('cards_seen', 0)} card(s) of {cov.get('pages_walked', 0)} page(s) "
                f"walked, {t.get('checked', 0)} tiles checked, {t.get('playing', 0)} play, "
                f"{t.get('not_playing', 0)} do not, {t.get('no_video', 0)} card(s) without a live player (never "
                "judged).", '']
    broken, flaky_broken = [], []
    for r in rows:
        if (r.get('tile') or {}).get('plays') is not False:
            continue
        item = '%s/%s (%s)' % (r['host'], r['device'], r.get('name') or 'a device')
        (flaky_broken if r.get('tile_flaky') else broken).append(item)
    if broken:
        out += ["- The tiles that do not play: " + ', '.join(broken) + " (the capture side's fault, nothing replaced).", '']
    if flaky_broken:
        out += ["- The tiles that do not play but that the night saw play at the re-check (flaky, not a firm fault of "
                "the capture side): " + ', '.join(flaky_broken) + " (nothing replaced).", '']
    notes = ['%s/%s: %s' % (r['host'], r['device'], r['note']) for r in rows if r.get('note')]
    if notes:
        out += ['- The notes:'] + ['  - ' + n for n in notes] + ['']
    dw = rep.get('drift') or {}
    if dw.get('count'):
        names = ', '.join('%s/%s' % (d['host'], d['device']) for d in dw.get('devices') or [])
        out += [f"- The drift warning: {dw['count']} device(s) drift before their tile goes black ({names}).", '']
    rk = rep.get('recheck') or {}
    if rk.get('plan'):
        why = f" ({rk['why']})" if rk.get('why') else ''
        out += [f"- The re-check of the tiles that were black on {rk.get('since')}: {rk.get('checked', 0)} checked, "
                f"{len(rk.get('recovered') or [])} play now, {len(rk.get('still_black') or [])} still black{why}.", '']
    sug = rep.get('suggestions') or []
    if sug:
        out += ['- The empty slots (proposed, nothing applied):']
        for x in sug:
            out += [f"  - {x['host']}/{x['device']}: {x.get('name')} "
                    f"(held for {x.get('held_nights', 1)} night(s))"]
        out += ['']
    d = rep.get('delta') or {}
    if d:
        out += [f"- The delta: since {d.get('since') or 'the last night'}: "
                f"{len(d.get('newly_broken') or [])} newly broken, {len(d.get('recovered') or [])} recovered, "
                f"{len(d.get('still_broken') or [])} still black.", '']
    return '\n'.join(out)


def history_insert_at(text):
    """-> where the night's section goes in the history doc: right after the last night of the history."""
    lines = text.split('\n')
    last = None
    for i, l in enumerate(lines):
        if l.startswith('### Night of '):
            last = i
    if last is None:
        return None
    end = last
    for j in range(last + 1, len(lines)):
        l = lines[j]
        if l.startswith('#'):        # the next section of the doc
            break
        if l.strip():
            end = j
            continue
        k = j + 1                    # a blank line: the night goes on only when what follows is one of its lines
        while k < len(lines) and not lines[k].strip():
            k += 1
        if k >= len(lines) or lines[k].startswith('#'):
            break
        if not (lines[k].startswith('-') or lines[k].startswith('*') or lines[k].startswith(' ')):
            break
    return sum(len(l) + 1 for l in lines[:end + 1])


def ship_history_section(section, day, mode):
    """-> the night's section, shipped into the history doc through the lane (owner 2026-12-01).

    The night writes its section; pasting it into the doc was the last manual step. The night now opens a branch on
    the docs repo, inserts the section after the last night of the history, commits it, pushes it and asks the lane to
    merge it. The live checkout is never touched: the work happens in a worktree of its own, which is removed again.
    A dry run ships nothing. Anything that goes wrong is said, never hidden: the section stays in the state folder
    either way and the night goes on."""
    how = (os.environ.get('RTSP_NIGHTLY_SHIP_HISTORY', 'on') or 'on').strip().lower()
    if mode != 'live':
        return {'shipped': False, 'why': 'a dry run ships nothing'}
    if how in ('', 'off', '0', 'no'):
        return {'shipped': False, 'why': 'the shipping of the history is off (RTSP_NIGHTLY_SHIP_HISTORY)'}
    repo = os.environ.get('RTSP_NIGHTLY_DOCS_REPO') or os.path.dirname(
        os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    doc = 'docs/RTSP-NIGHTLY.md'
    if not os.path.isdir(os.path.join(repo, '.git')):
        return {'shipped': False, 'why': 'the docs repo is not a git checkout'}
    branch = 'feat/rtsp-nightly-history-%s' % day
    work = os.path.join(STATE, 'worktree-night-%s' % day)

    def git(*args):
        return subprocess.run(('git', '-C', repo) + args, capture_output=True, text=True)

    git('worktree', 'remove', '--force', work)      # a leftover of a night that did not finish
    git('branch', '-D', branch)                      # a branch of a night that is retried
    r = git('worktree', 'add', '-b', branch, work, 'origin/main')
    if r.returncode != 0:
        r = git('worktree', 'add', '-b', branch, work, 'HEAD')
        if r.returncode != 0:
            return {'shipped': False, 'why': 'the worktree could not be opened: %s' % (r.stderr or '')[-200:]}
    pushed = False
    try:
        path = os.path.join(work, doc)
        if not os.path.isfile(path):
            return {'shipped': False, 'why': 'the history doc is not in the repo'}
        with open(path, encoding='utf-8') as f:
            text = f.read()
        at = history_insert_at(text)
        if at is None:
            return {'shipped': False, 'why': 'the history doc has no night to insert after'}
        rest = text[at:].lstrip('\n')
        with open(path, 'w', encoding='utf-8') as f:
            f.write(text[:at] + '\n' + section.rstrip('\n') + '\n\n' + rest)
        subprocess.run(('git', '-C', work, 'add', doc), capture_output=True, text=True)
        r = subprocess.run(('git', '-C', work, 'commit', '-m',
                            'docs: the night of %s in the RTSP history' % day,
                            '-m', 'The nightly writes its own section of the night; this is the merge of it.'),
                           capture_output=True, text=True)
        if r.returncode != 0:
            return {'shipped': False, 'why': 'the commit failed: %s' % (r.stderr or '')[-200:]}
        if how == 'doc':              # the branch and the commit only: no push, no lane
            return {'shipped': False, 'prepared': True, 'branch': branch,
                    'why': 'the branch is ready; the push was not asked for (RTSP_NIGHTLY_SHIP_HISTORY=doc)'}
        r = subprocess.run(('git', '-C', work, 'push', '-u', 'origin', branch), capture_output=True, text=True)
        if r.returncode != 0:
            return {'shipped': False, 'prepared': True, 'branch': branch,
                    'why': 'the push failed: %s' % (r.stderr or '')[-200:]}
        pushed = True
        r = subprocess.run(('integrate', 'request', branch, '--repo', 'mycodebox',
                            '--note', 'The night of %s in the RTSP history: the nightly writes its own section.' % day),
                           capture_output=True, text=True)
        if r.returncode != 0:
            return {'shipped': False, 'prepared': True, 'branch': branch,
                    'why': 'the lane refused the request: %s' % (r.stdout + r.stderr)[-200:]}
        request = next((w for w in (r.stdout or '').split() if w.startswith('int-')), None)
        return {'shipped': True, 'prepared': True, 'branch': branch, 'request': request}
    finally:
        git('worktree', 'remove', '--force', work)
        if pushed:
            git('branch', '-D', branch)       # the remote has it; the lane merges it there
        # a branch that was not pushed is kept: its commit is the night, a hand can push it


def main(argv):
    # A real parser: an unknown flag used to be ignored and the night ran anyway (bug: `--help` ran a
    # dry pass and overwrote the day's live report). Now `--help` prints the usage and exits, and an
    # unknown flag is an error: nothing runs.
    ap = argparse.ArgumentParser(prog='rtsp_replace.py', description='the nightly RTSP check and replacement policy')
    ap.add_argument('--mode', choices=('dry', 'live'), default=os.environ.get('RTSP_NIGHTLY_MODE', 'dry'),
                    help='dry: probe and report only (default); live: apply the policy')
    ap.add_argument('--apply', nargs=4, metavar=('ENV', 'HOST', 'DEVICE', 'SRC_FILE'), help=argparse.SUPPRESS)
    ap.add_argument('--out', help=argparse.SUPPRESS)
    ap.add_argument('--tiles', action='store_true',
                    help='also read the app in a headless browser: every tile opened once, the verdict in the report '
                         '(owner 2026-11-27). Needs node and playwright; without them the report says it was skipped.')
    a = ap.parse_args(argv)
    if a.apply:
        return apply_one(a.apply[0], a.apply[1], a.apply[2], a.apply[3], a.out)  # pid = the chosen-source JSON file
    mode = a.mode
    rep = run(mode, tiles=a.tiles)
    rep['summary'] = summary(rep['streams'])
    os.makedirs(STATE, exist_ok=True)
    day = datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%d')
    os.makedirs(STATE, exist_ok=True)
    # The night's history section (owner 2026-12-01): the night writes it, so the history never needs a manual
    # backfill (it was missing four nights in a row), and it ships it into the doc itself (owner 2026-12-01: the
    # paste was the last manual step).
    section = night_section(rep, day)
    # the section follows the report's name: a dry run never overwrites the live night's section
    night_path = report_path(day, mode).replace('report-', 'night-').replace('.json', '.md')
    with open(night_path, 'w', encoding='utf-8') as f:
        f.write(section + '\n')
    # The report is written before the shipping: the night's evidence is there even when the shipping hangs.
    with open(report_path(day, mode), 'w') as f:
        f.write(rc.redact(json.dumps(rep, indent=2)))
    shipped = ship_history_section(section, day, mode)
    rep['history'] = {'section': night_path, **shipped}
    with open(report_path(day, mode), 'w') as f:
        f.write(rc.redact(json.dumps(rep, indent=2)))
    print(f"the night's history section: {night_path}")
    if shipped.get('shipped'):
        print(f"the history of the night is on its way to the doc: {shipped.get('branch')} ({shipped.get('request')})")
    elif shipped.get('why'):
        print(f"the history of the night was not shipped: {shipped['why']}")
    print(f"mode={mode}\n" + rc.table([{**r, 'status': f"{r['status']} -> {r['action']}"} for r in rep['streams']]) + ''.join(f'\nERROR {e}' for e in rep['errors']))
    s = rep['summary']
    print(f"{s['streams']} streams, {s['down']} down, {s['no_source']} without a source, {s['not_managed']} not managed,"
          f" {s['unverified']} unverified; by kind: {json.dumps(s['by_kind'])}")
    capc = {}
    for r in rep['streams']:
        capc[r.get('capture', 'unknown')] = capc.get(r.get('capture', 'unknown'), 0) + 1
    print(f"tile snapshots (what the app shows): {json.dumps(capc)}; capture repairs: {read_mode('capture-mode')}")
    # A note is not an action: it has its own field, so the action column stays readable (owner 2026-11-27).
    for r in rep['streams']:
        if r.get('note'):
            print(f"note: {r['host']}/{r['device']} - {r['note']}")
    # A suggestion is not an action either: an empty slot with a channel proposed for it, never applied.
    for s in rep.get('suggestions') or []:
        held = s.get('held_nights') or 1
        print(f"suggestion: {s['host']}/{s['device']} - {s['name']} ({s['url']}), probed from {s['from']}: plays"
              f" (not applied: an empty source is the owner's call)"
              + (f", the same channel for {held} night(s)" if held > 1 else '')
              + (', kept from the last night' if s.get('sticky') else ''))
    d = rep.get('delta') or {}
    if d.get('since'):
        print(f"since {d['since']}: {len(d['newly_black'])} newly black, {len(d['recovered'])} recovered,"
              f" {len(d['still_black'])} still black, {len(d['newly_broken'])} newly broken in the app,"
              f" {len(d['recovered_broken'])} recovered, {d['changed_rows']} row(s) changed")
    elif d:
        print('since the last night: no earlier report to compare with')
    # The A/V drift rate: the offset says how far the two streams sit apart, the rate says how fast that grows
    for r in rep.get('streams') or []:
        av = r.get('av') or {}
        if av.get('rate') is not None and abs(av['rate']) >= 1:
            print(f"a/v drift: {r['host']}/{r['device']} - the offset is {av['offset']:.3f} s and"
                  f" {'grows' if av['rate'] > 0 else 'shrinks'} {abs(av['rate']):.1f} s/h since the last night")
    # The early warning (owner 2026-12-01): the drift that is heading for a black tile, said while it still plays.
    dw = rep.get('drift') or {}
    if dw.get('count'):
        print(f"a/v drift warning: {dw['count']} device(s) drift before their tile goes black")
        for d in dw.get('devices') or []:
            print(f"  {d['host']}/{d['device']} - {d['warning']}")
    # The re-check of the tiles that were black the night before (owner 2026-12-01): a recovery is read, not guessed.
    rk = rep.get('recheck') or {}
    if rk.get('checked'):
        print(f"re-check of the tiles that were black on {rk.get('since')}: {rk['checked']} checked,"
              f" {len(rk.get('recovered') or [])} play now, {len(rk.get('still_black') or [])} still black")
        for name in rk.get('recovered') or []:
            print(f"  {name} - plays now")
        for name in rk.get('still_black') or []:
            print(f"  {name} - still black")
    tb = rep.get('tiles') or {}
    # The cards that carry no live player (a drone, a PC screen) are named apart: they are not stream tiles.
    extra = (f", {tb.get('no_video', 0)} card(s) without a live player (not stream tiles)"
             if tb.get('no_video') else '')
    cov = tb.get('coverage') or {}
    if cov.get('pages_total'):
        # How much of the grid the sweep read (owner 2026-12-01): the tiles block says it, so a short sweep is never
        # read as a fleet that plays.
        extra += f", {cov.get('cards_seen', 0)} card(s) of {cov.get('pages_walked', 0)} page(s) walked"
    if tb.get('status') == 'ok':
        print(f"tiles (the app's own player): {tb.get('checked', 0)} checked, {tb.get('playing', 0)} playing,"
              f" {tb.get('not_playing', 0)} not playing{extra}")
    elif tb.get('status') == 'partial':
        print(f"tiles (the app's own player): {tb.get('checked', 0)} checked, {tb.get('playing', 0)} playing,"
              f" {tb.get('not_playing', 0)} not playing{extra}, the rest not read ({tb.get('why')})")
    elif tb.get('status') == 'skipped':
        print(f"tiles (the app's own player): skipped ({tb.get('why')})")
    if rep.get('pool'):
        print('pool: ' + ', '.join(
            (f"{p['id']} {p['status']} ({p.get('why')})" if p.get('why') else f"{p['id']} {p['status']} (from {p['from']})")
            for p in rep['pool']))
    walked = f"{rep['hosts']['walked']} host(s) walked, {rep['hosts']['read']} read"
    if not rep['streams']:
        print('no stream devices found' + (' (inventory errors above)' if rep['errors'] else '') + f' ({walked})')
    else:
        print(walked)
    return 1 if (rep['summary']['down'] or rep['errors']) else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
