#!/usr/bin/env python3
"""rtsp_check: is a network/file stream source alive? (stdlib only; ffprobe + ffmpeg on PATH)

Scope (owner, 2026-11-11): every device of model `rtsp_video` (the app's generic stream model: rtsp://, HLS http(s)://, looping
local files, empty source) plus any rtsp:// source. Kinds: loopback | public | ip_camera (rtsp), hls, file, no_source.

Per stream: connects (ffprobe, 10 s), has a video stream (codec / resolution), and frames advance
(ffmpeg decodes 12 frames, per-frame md5s must differ and pts must move). Statuses: ok, no_connect, no_video,
frozen, timeout, unverified (loopback source on a host we cannot reach). Credentials never leave memory:
every printed or journaled string goes through redact().

  rtsp_check.py URL [URL...]            check URLs (label = redacted URL)
  rtsp_check.py --inventory             check every rtsp DEVICE<n>_VIDEO of the hosts on RTSP_CHECK_SERVERS
  --host H   probe these URLs from the host H (its ssh alias comes from RTSP_CHECK_SSH): a loopback source is
             only reachable there
  --ssh ALIAS   probe these URLs from that ssh alias directly
  --json   JSON only   --timeout N   per-step seconds (default 10)
Exit: 0 all ok or unverified, 1 a stream is not ok, 2 nothing could be checked (no server, no streams, auth failure).
Env: RTSP_CHECK_SERVERS="<label>=<server url>,..." ; RTSP_CHECK_TOKEN_CMD (prints an X-Auto-Sign token);
     RTSP_CHECK_SSH="<host>=<ssh alias>,..." (probe loopback sources on the host itself).
"""
import json, os, re, subprocess, sys, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor

FFPROBE = os.environ.get('RTSP_CHECK_FFPROBE', 'ffprobe')
FFMPEG = os.environ.get('RTSP_CHECK_FFMPEG', 'ffmpeg')
CRED = re.compile(r'(?i)(rtsps?|https?|rtmp|udp)://[^/\s@]*@')
OK_STATES = ('ok', 'unverified', 'not_managed', 'flaky')  # unverified = could not be probed from here, not a failure;
# not_managed = a device whose source the nightly does not manage (a YouTube device): not a failure either;
# flaky = it failed once and played on the confirming re-probe (the nightly gives it that status): not a failure either
LOOPBACK = {'127.0.0.1', 'localhost', '::1'}
FILE_LEADER_SEEK = int(os.environ.get('RTSP_FILE_LEADER_SEEK', '60'))  # seconds to skip past a film's black leader


def redact(text):
    """Strip user:password@ from any URL inside text."""
    return CRED.sub(lambda m: m.group(1) + '://***@', str(text))


def clean_value(raw):
    """A host-config value may carry an inline `  # comment`; the source is what is before it."""
    return re.split(r'\s+#', str(raw).strip(), maxsplit=1)[0].strip()


def is_rtsp(value):
    return clean_value(value).lower().startswith(('rtsp://', 'rtsps://'))


def is_http(value):
    return clean_value(value).lower().startswith(('http://', 'https://'))


def is_file(value):
    v = clean_value(value)
    return v.startswith('file://') or v.startswith('/')


def host_of(url):
    try:
        return (urllib.parse.urlsplit(url).hostname or '').lower()
    except ValueError:
        return ''


def is_loopback(url):
    return host_of(url) in LOOPBACK


def _run(cmd, timeout, ssh=None):
    if ssh:  # the source is only reachable from the host: run the same tool there
        cmd = ['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', ssh, ' '.join(_q(c) for c in cmd)]
    return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)


def _q(s):
    return "'" + str(s).replace("'", "'\\''") + "'"


def _frames(url, timeout, ssh, opts, seek=None):
    """-> [(pts, md5)] of the decoded frames. framemd5 prints one line per frame: "0, pts, dts, dur, size, md5"."""
    cmd = [FFMPEG, '-v', 'error', *opts]
    if seek is not None:
        cmd += ['-ss', str(seek)]
    cmd += ['-i', url, '-vf', 'fps=4', '-frames:v', '12', '-an', '-f', 'framemd5', '-']
    try:
        stdout = _run(cmd, timeout, ssh).stdout
    except subprocess.TimeoutExpired as e:
        stdout = e.stdout.decode('utf-8', 'replace') if isinstance(e.stdout, bytes) else (e.stdout or '')
    frames = []
    for line in stdout.splitlines():
        parts = [x.strip() for x in line.split(',')]
        if len(parts) >= 6 and parts[0].isdigit():
            frames.append((parts[1], parts[-1]))
    return frames


def _duration(url, timeout, ssh):
    """-> duration of a media source in seconds (0 when unknown)."""
    try:
        p = _run([FFPROBE, '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', url], timeout, ssh)
        return float((p.stdout or '').strip().splitlines()[0])
    except (subprocess.TimeoutExpired, OSError, ValueError, IndexError):
        return 0.0


def check_stream(url, timeout=10, ssh=None):
    """-> dict(status, detail, codec, width, height, frames, distinct). Never contains the credentials."""
    url = clean_value(url)
    if not url:
        return {'status': 'no_source', 'detail': 'DEVICE_VIDEO is empty', 'codec': None, 'width': None, 'height': None, 'frames': 0, 'distinct': 0}
    out = {'status': 'no_connect', 'detail': '', 'codec': None, 'width': None, 'height': None, 'frames': 0, 'distinct': 0}
    if (is_loopback(url) or is_file(url)) and not ssh:
        out.update(status='unverified', detail='loopback/file source: only the host can reach it (no ssh alias set)')
        return out
    # input options only the matching demuxer/protocol knows: an unknown one makes ffmpeg refuse the input
    opts = (['-rtsp_transport', 'tcp', '-timeout', str(int(timeout * 1e6))] if is_rtsp(url)
            else ['-rw_timeout', str(int(timeout * 1e6))] if is_http(url) else [])
    try:
        p = _run([FFPROBE, '-v', 'error', *opts,
                  '-show_streams', '-select_streams', 'v', '-of', 'json', url], timeout, ssh)
    except subprocess.TimeoutExpired:
        out.update(status='timeout', detail=f'ffprobe timed out after {timeout}s')
        return out
    except OSError as e:
        out.update(detail=redact(f'cannot run ffprobe: {e}'))
        return out
    if p.returncode != 0:
        out['detail'] = redact((p.stderr or 'ffprobe failed').strip().splitlines()[-1] if (p.stderr or '').strip() else 'ffprobe failed')[:200]
        return out
    try:
        streams = json.loads(p.stdout or '{}').get('streams') or []
    except ValueError:
        streams = []
    if not streams:
        out.update(status='no_video', detail='connected, no video stream')
        return out
    s = streams[0]
    out.update(codec=s.get('codec_name'), width=s.get('width'), height=s.get('height'))
    # Decode 12 frames sampled at 4 fps (~3 s of picture: a still scene of 0.5 s is not a frozen stream), bounded by the timeout. Not `-t 3`: an RTSP stream's first
    # pts is the publisher's uptime, so -t cut everything on a live smoke stream. framemd5 prints one line per frame:
    # "0, pts, dts, dur, size, md5".
    frames = _frames(url, timeout, ssh, opts)
    out['frames'] = len(frames)
    out['distinct'] = len({m for _, m in frames})
    pts = {t for t, _ in frames}
    frozen = len(frames) < 2 or out['distinct'] < 2 or len(pts) < 2
    if frozen and is_file(url):
        # A film can open on a black leader (seconds of identical frames): the first window then says "frozen"
        # while the file plays fine. Look past the leader before calling it frozen. Files only: seeking a live
        # stream is meaningless, and a live picture that does not move IS frozen.
        dur = _duration(url, timeout, ssh)
        # int(): the seek goes to ffmpeg as a whole number of seconds
        seek = FILE_LEADER_SEEK if dur <= 0 else int(min(FILE_LEADER_SEEK, max(1.0, dur / 2)))  # a short clip has no 60 s in it
        deep = _frames(url, timeout, ssh, opts, seek=seek)
        if len(deep) >= 2 and len({m for _, m in deep}) >= 2 and len({t for t, _ in deep}) >= 2:
            frames = deep
            out['frames'] = len(frames)
            out['distinct'] = len({m for _, m in frames})
            frozen = False
    if len(frames) < 2:
        out.update(status='frozen', detail=f'{len(frames)} frame(s) decoded')
    elif frozen:
        out.update(status='frozen', detail='frames do not change')
    else:
        out.update(status='ok', detail='')
    return out


# ---- inventory through the server's host-config route (GET only here) ----
def parse_pairs(text):
    d = {}
    for part in (text or '').split(','):
        if '=' in part:
            k, v = part.split('=', 1)
            d[k.strip()] = v.strip()
    return d


_TOKEN = {}


def server_token():
    if 'v' in _TOKEN:  # one token per run: every server accepts the same auto-sign token
        return _TOKEN['v']
    _TOKEN['v'] = _server_token()
    return _TOKEN['v']


def _server_token():
    cmd = os.environ.get('RTSP_CHECK_TOKEN_CMD') or os.path.expanduser('~/virtualpytest/scripts/agent/auto_sign_token.sh')
    return subprocess.run([cmd], capture_output=True, text=True, timeout=30).stdout.strip()


def api(server, path, token, body=None, timeout=60, retries=None):
    """GETs retry on 5xx / network errors (a slow server behind its proxy answers 502 now and then: one blip skipped a whole
    server's hosts for the night). A POST is never retried."""
    import time, urllib.error
    tries = (int(os.environ.get('RTSP_API_RETRIES', '3')) if retries is None else retries) if body is None else 1
    for attempt in range(tries):
        try:
            return _api_once(server, path, token, body, timeout)
        except urllib.error.HTTPError as e:
            if e.code < 500 or attempt == tries - 1:
                raise
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            if attempt == tries - 1:
                raise
        time.sleep(float(os.environ.get('RTSP_API_RETRY_SECONDS', '10')) * (attempt + 1))


def _api_once(server, path, token, body=None, timeout=60):
    req = urllib.request.Request(server.rstrip('/') + path, headers={'X-Auto-Sign': token, 'Content-Type': 'application/json', 'User-Agent': 'rtsp-nightly/1'},
                                 data=json.dumps(body).encode() if body is not None else None, method='POST' if body is not None else 'GET')
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode() or '{}')


def host_names(server, token):
    return sorted(h.get('host_name') for h in api(server, '/server/system/getAllHosts', token).get('hosts', []) if h.get('host_name'))


def host_config(server, token, host):
    return api(server, '/server/settings/host-config?host_name=' + urllib.parse.quote(host), token, timeout=40)


def classify(url, pool):
    """no_source | file | hls | loopback | public (host is in the pool's public hosts) | ip_camera (any other rtsp: owner hardware)."""
    if not clean_value(url):
        return 'no_source'
    if is_file(url):
        return 'file'
    if is_http(url):
        return 'hls'
    h = host_of(clean_value(url))
    if h in LOOPBACK:
        return 'loopback'
    if h in {host_of(e['url']) for e in pool.get('sources', []) if e.get('kind') == 'public'}:
        return 'public'
    return 'ip_camera'


def load_pool(path=None):
    path = path or os.environ.get('RTSP_POOL_FILE') or os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'config', 'rtsp-pool.json')
    with open(path, encoding='utf-8') as f:
        return json.load(f)


def error_name(e):
    """-> the error's name for the report, with the HTTP status when there is one.

    A host read that answers 503 is a blip the night retries; a 404 or a 403 is a refusal. The bare name
    'HTTPError' says nothing about which, and a night that reports one leaves the reader guessing (2026-11-27:
    'ERROR pi4/vpt-lenovo4: HTTPError', gone on the next night)."""
    code = getattr(e, 'code', None)
    return f'{type(e).__name__} {code}' if code else type(e).__name__


def inventory(servers, pool):
    """-> (entries, errors, hosts). entries carry the raw url in memory only (key 'url'); use public_entry() to print.
    hosts: how much was looked at ('walked' hosts listed, 'read' hosts that answered), so a night with no rtsp
    device says how much was walked instead of looking like an empty inventory."""
    entries, errors = [], []
    walked = read = 0
    for env, server in servers.items():
        try:
            token = server_token()
            names = host_names(server, token)
        except Exception as e:
            errors.append(f'{env}: {error_name(e)}')
            continue
        walked += len(names)
        for host in names:
            try:
                devs = host_config(server, token, host).get('devices') or {}
            except Exception as e:
                errors.append(f'{env}/{host}: {error_name(e)}')
                continue
            read += 1
            for dev, f in sorted(devs.items()):
                v = f.get('DEVICE_VIDEO', '')
                if is_rtsp(v) or f.get('DEVICE_MODEL') == 'rtsp_video':
                    kind = classify(v, pool)
                    if kind == 'no_source' and clean_value(f.get('DEVICE_YOUTUBE_URL', '')):
                        # A YouTube device is modelled as rtsp_video but its source lives in DEVICE_YOUTUBE_URL: it is
                        # neither an empty slot nor a broken stream (2026-11-22: the night read it as "down" every night
                        # while its tile played). The nightly does not manage it: reported, never replaced.
                        kind = 'youtube'
                    entries.append({'env': env, 'server': server, 'host': host, 'device': dev, 'name': f.get('DEVICE_NAME', ''),
                                    'url': clean_value(v), 'kind': kind,
                                    'capture': os.path.basename(clean_value(f.get('DEVICE_VIDEO_CAPTURE_PATH', '')).rstrip('/'))})
    return entries, errors, {'walked': walked, 'read': read}


def public_entry(e, res=None):
    d = {k: v for k, v in e.items() if k not in ('url', 'server')}
    d['source'] = redact(e['url'])
    if res:
        d.update(res)
    return d


# ---- what the app shows: the host's snapshot of the device, read through its server (owner 2026-11-11: "I still see
# BFM black screen"; the source played, so a source check alone said "fixed") ----
# Black = even the bright part of the picture is dark: the 90th-percentile luma (signalstats YHIGH, 0-255) under 32.
# The mean (YAVG) is not enough: a dark, letterboxed film scene averaged under 24 and was called black (Sintel, 2026-11-11).
BLACK_LUMA = float(os.environ.get('RTSP_BLACK_LUMA', '32'))
STALE_SECONDS = int(os.environ.get('RTSP_STALE_SECONDS', '120'))  # latest.jpg is rewritten about once a second
# The SOURCE side of a black tile: a live channel is judged over a WINDOW of frames, not on its
# first frame. The first frame of a channel says nothing about the channel: a Pluto TV channel
# starts its ad break on a dark frame (17/255 measured on vpt-nipogi/DEVICE7, 2026-11-14) while
# the channel itself is bright (103-119 over the same window). A channel that is really black
# stays dark over every window (16/255 on vpt-nipogi/DEVICE31 over 1, 3, 6, 12 and 30 s), so the
# window does not hide a dead channel.
SOURCE_LUMA_WINDOW_SEC = float(os.environ.get('RTSP_SOURCE_LUMA_WINDOW_SEC', '6'))
SOURCE_LUMA_SAMPLES = int(os.environ.get('RTSP_SOURCE_LUMA_SAMPLES', '3'))
SOURCE_LUMA_RESAMPLE_SECONDS = float(os.environ.get('RTSP_SOURCE_LUMA_RESAMPLE_SECONDS', '10'))
# The tile's LIVE layer is judged over a window of the host's recent segments, not over the single newest one:
# the newest segment can be dark for a moment (a Pluto ad break, the dark credits of a looping clip) while the
# tile plays. vpt-nipogi/DEVICE10 read black at 05:48 on 2026-11-15 and played again minutes later
# (bug-37646a38). A tile that is really black stays dark over the whole window (vpt-nipogi/DEVICE31: 16/255).
TILE_LIVE_WINDOW_SECONDS = float(os.environ.get('RTSP_TILE_LIVE_WINDOW_SECONDS', '30'))
TILE_LIVE_WINDOW_MAX_SEGMENTS = int(os.environ.get('RTSP_TILE_LIVE_WINDOW_MAX_SEGMENTS', '60'))


def luma(path_or_url, timeout=20, ssh=None, all_frames=False, window=None, seek=None):
    """Brightness of the bright part (signalstats YHIGH, 90th percentile) of the first frame of a picture or stream, or None.
    all_frames: every frame of the file (a live segment): the brightest picture it holds.
    window: read this many seconds of the source (2 frames a second) and return the BRIGHTEST frame
      of that window, not its first one. A live channel is judged over a window: its first frame can
      be the dark start of an ad break while the channel itself plays bright.
    seek: read from this second on (a film can open on a black leader).
    """
    v = clean_value(path_or_url)
    opts = (['-rtsp_transport', 'tcp'] if is_rtsp(v) else ['-rw_timeout', str(int(timeout * 1e6))] if is_http(v) else [])
    if all_frames:
        frames = []
    elif window:
        frames = ['-frames:v', str(max(1, int(float(window) * 2)))]
    else:
        frames = ['-frames:v', '1']
    vf = 'signalstats,metadata=print:key=lavfi.signalstats.YHIGH'
    if window and not all_frames:
        vf = f'fps=2,{vf}'   # 2 frames a second: the window is sampled, not read frame by frame
    cmd = [FFMPEG, '-v', 'info', *opts]
    if seek is not None:
        cmd += ['-ss', str(seek)]   # an input seek: read further into the file
    try:
        p = _run(cmd + ['-i', v, *frames, '-vf', vf, '-f', 'null', '-'], timeout, ssh)
    except (subprocess.TimeoutExpired, OSError):
        return None
    m = re.findall(r'YHIGH=([0-9.]+)', (p.stderr or '') + (p.stdout or ''))
    if not m:
        return None
    # A segment's first frame can be a transition frame: the live layer is judged on the brightest picture it holds.
    # A windowed source is judged the same way: the brightest frame of the window, not its first.
    return max(float(x) for x in m) if (all_frames or window) else float(m[-1])


def source_luma(path_or_url, timeout=20, ssh=None):
    """How bright a live channel's OWN picture is, judged over a window instead of on its first frame.

    The first frame of a channel says nothing about the channel (a Pluto TV channel starts its ad
    break on a dark frame: 17/255 measured on vpt-nipogi/DEVICE7, 2026-11-14, while the channel
    itself is 103-119 over the same window). A channel that is really black stays dark over every
    window (16/255 on vpt-nipogi/DEVICE31 over 1, 3, 6, 12 and 30 s), so the window does not hide a
    dead channel: it is dark in every sample, and the samples are 10 s apart.

    -> the brightest frame of the window, or None when the source cannot be read."""
    import time
    best = None
    for i in range(max(1, SOURCE_LUMA_SAMPLES)):
        if i:
            time.sleep(SOURCE_LUMA_RESAMPLE_SECONDS)
        y = luma(path_or_url, timeout, ssh, window=SOURCE_LUMA_WINDOW_SEC)
        if y is None:
            return None
        best = y if best is None else max(best, y)
        if best >= BLACK_LUMA:
            return best      # a bright frame in the window: the channel plays
    return best


def file_luma(path, timeout=20, ssh=None):
    """How bright the picture of a FILE itself is: over a window, and past a black leader (a film can open on
    seconds of black, the same place the frozen probe looks). -> the brightest frame found, or None when the
    file cannot be read. A file is only reported, never changed: this measures the clip, it never acts on it
    (bug-59664715)."""
    best = luma(path, timeout, ssh, window=SOURCE_LUMA_WINDOW_SEC)
    dur = _duration(path, timeout, ssh)
    seek = FILE_LEADER_SEEK if dur <= 0 else int(min(FILE_LEADER_SEEK, max(1.0, dur / 2)))
    deep = luma(path, timeout, ssh, window=SOURCE_LUMA_WINDOW_SEC, seek=seek)
    for y in (best, deep):
        if y is not None and (best is None or y > best):
            best = y
    return best


def _fetch(url, timeout=20):
    """GET through the device's server with the auto-sign header, 3 tries on 5xx / network errors.
    -> (status, body, last_modified); status 'ok' | 'missing' | 'unreachable'."""
    import time, urllib.error
    req = urllib.request.Request(url, headers={'X-Auto-Sign': server_token(), 'User-Agent': 'Mozilla/5.0 rtsp-nightly/1'})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return 'ok', r.read(), r.headers.get('Last-Modified')
        except urllib.error.HTTPError as x:
            if x.code == 404:
                return 'missing', None, None
            if x.code < 500 or attempt == 2:
                return 'unreachable', None, None
        except Exception:
            if attempt == 2:
                return 'unreachable', None, None
        time.sleep(float(os.environ.get('RTSP_API_RETRY_SECONDS', '10')) * (attempt + 1))


def _bytes_luma(body, timeout=20):
    import tempfile
    with tempfile.NamedTemporaryFile(suffix='.jpg') as f:
        f.write(body or b''); f.flush()
        return luma(f.name, timeout)


def playlist_segments(body):
    """-> [(segment name, duration in s)] of an HLS media playlist, oldest first."""
    segs, dur = [], 0.0
    for line in (body or b'').decode('utf-8', 'replace').splitlines():
        line = line.strip()
        if line.startswith('#EXTINF:'):
            m = re.search(r'#EXTINF:\s*([0-9.]+)', line)
            dur = float(m.group(1)) if m else 0.0
        elif line and not line.startswith('#'):
            segs.append((line, dur))
            dur = 0.0
    return segs


def _segment_audio_luma(body, timeout=20):
    """-> (audio track count, brightest frame luma, A/V offset) of one media segment.

    The offset is the audio's start time minus the video's start time, in seconds: how far the two
    streams of the host's republished segment sit on the timeline. It is the drift the browser's player
    cannot sync, so the tile stays black while the source plays (bug-c54ea30f on BFM2: the audio 5572 s
    from the video, measured 2026-11-27; bug-16d06d74 on Cine 666). 0 when both streams start together,
    None when the segment carries no audio or no video (nothing to compare)."""
    import tempfile
    with tempfile.NamedTemporaryFile(suffix='.ts') as f:
        f.write(body or b''); f.flush()
        try:
            p = subprocess.run([FFPROBE, '-v', 'error', '-show_entries', 'stream=index,codec_type,start_time', '-of', 'csv=p=0', f.name],
                               capture_output=True, text=True, timeout=timeout)
        except (subprocess.TimeoutExpired, OSError):
            p = None
        # An MPEG-TS lists each stream twice (under its program and on its own): count unique indexes, not lines.
        audio = None
        starts = {}
        if p is not None:
            rows = [[x.strip() for x in line.split(',')] for line in p.stdout.splitlines() if line.strip()]
            audio = len({r[0] for r in rows if len(r) >= 2 and r[1] == 'audio'})
            for r in rows:                          # the first line of a stream wins: the program copy repeats it
                if len(r) >= 3 and r[0].isdigit() and r[0] not in starts:
                    try:
                        starts[r[0]] = (r[1], float(r[2]))
                    except ValueError:
                        pass
        av = None
        video = next((v for v in starts.values() if v[0] == 'video'), None)
        audio_st = next((v for v in starts.values() if v[0] == 'audio'), None)
        if video and audio_st:
            av = {'audio': audio_st[1], 'video': video[1], 'offset': round(audio_st[1] - video[1], 3)}
        return audio, luma(f.name, timeout, all_frames=True), av


def stream_media(base, timeout=20):
    """What the browser player loads: the host's newest HLS segment.
    -> (audio_tracks, luma, av) of that segment, (None, None, None) when it cannot be read.
    audio: hls.js does not play a TS with several audio tracks (bug-ea31641c): the live tile stays black.
    luma: the live layer's brightness (the tile's video, not its thumbnail), judged over a WINDOW of the
    host's recent segments: the newest segment alone can be dark for a moment while the tile plays
    (bug-37646a38: vpt-nipogi/DEVICE10 read black at 05:48 on 2026-11-15 and played again minutes later).
    av: the audio/video start-time offset of the segment: the drift the browser's player cannot sync."""
    st, pl, _ = _fetch(f'{base}/segments/output.m3u8', timeout)
    if st != 'ok':
        return None, None, None
    segs = playlist_segments(pl)
    if not segs:
        return None, None, None
    st, body, _ = _fetch(f'{base}/segments/{segs[-1][0]}', timeout)
    if st != 'ok':
        return None, None, None
    audio, live, av = _segment_audio_luma(body, timeout)
    if live is None:
        # A slow host can make the ffprobe or the ffmpeg measurement time out under load (bug-c27e2c95): the reading
        # was lost and the tile read as "the live video could not be read". One more try gives the host a second chance.
        audio2, live2, av2 = _segment_audio_luma(body, timeout)
        if live2 is not None:
            audio, live = (audio2 if audio2 is not None else audio), live2
            av = av2 or av
    if live is not None and live < BLACK_LUMA:
        # The newest segment is dark: walk back over the host's recent segments and keep the brightest frame.
        # A tile that plays shows it in that window; a tile that is really black stays dark in all of it.
        spent, count = 0.0, 0
        for name, dur in reversed(segs[:-1]):
            if spent >= TILE_LIVE_WINDOW_SECONDS or count >= TILE_LIVE_WINDOW_MAX_SEGMENTS:
                break
            spent += dur
            count += 1
            st2, body2, _ = _fetch(f'{base}/segments/{name}', min(timeout, 8))
            if st2 != 'ok':
                break
            y = _segment_audio_luma(body2, min(timeout, 8))[1]
            if y is not None and y > live:
                live = y
            if live >= BLACK_LUMA:
                break
    return audio, live, av


def tile_base(e):
    """The URL prefix of the tile the app shows for a device: its snapshot and the stream its live player loads.
    None when the device has no capture path (an empty source has no tile)."""
    cap = e.get('capture')
    if not cap or not e.get('server'):
        return None
    return f"{e['server'].rstrip('/')}/host/{urllib.parse.quote(e['host'])}/stream/{urllib.parse.quote(cap)}"


def capture_check(e, timeout=20):
    """-> {capture: ok|black|stale|multi_audio|missing|unreachable|unknown, age, luma, live_luma, audio, av}.
    What the app shows of the device: the tile's snapshot (thumbnail luma) and the stream its live player loads
    (live_luma), read through the device's server. av: the audio/video start-time offset of that stream, the
    drift the browser's player cannot sync (a tile stays black while the source plays)."""
    import email.utils, time
    cap = e.get('capture')
    if not cap or not e.get('server'):
        return {'capture': 'unknown', 'age': None, 'luma': None, 'live_luma': None, 'audio': None, 'av': None}
    base = tile_base(e)
    st, body, last = _fetch(f'{base}/thumbnails/latest.jpg', timeout)
    if st != 'ok':
        return {'capture': st, 'age': None, 'luma': None, 'live_luma': None, 'audio': None, 'av': None}
    age = None
    if last:
        try:
            age = int(time.time() - email.utils.parsedate_to_datetime(last).timestamp())
        except (TypeError, ValueError):
            age = None
    y = _bytes_luma(body, timeout)
    if y is not None and y < BLACK_LUMA:
        # A dark scene is not a black screen: black only if it stays dark over three snapshots, 10 s apart.
        for _ in range(2):
            time.sleep(float(os.environ.get('RTSP_BLACK_RESAMPLE_SECONDS', '10')))
            st2, body2, _ = _fetch(f'{base}/thumbnails/latest.jpg', timeout)
            y2 = _bytes_luma(body2, timeout) if st2 == 'ok' else None
            if y2 is None or y2 >= BLACK_LUMA:
                y = y2 if y2 is not None else y
                break
            y = max(y, y2)
    audio, live, av = stream_media(base, timeout)
    live_luma = None if live is None else round(live, 1)
    dark = y is not None and y < BLACK_LUMA
    # A tile has two pictures: the thumbnail (what a page with many tiles shows) and the live video (what a page with
    # few tiles, and every hover, shows). Black only if BOTH are dark (2026-11-13): a looping clip moves, so its
    # thumbnail can be a dark moment while the live tile shows a picture.
    # A live layer that could not be READ is no signal at all (bug-4f69009f): a fetch or ffmpeg timeout under load
    # read it as "the live video is dark" and called a playing tile black. It is 'unknown' now: not proven broken.
    status = ('stale' if age is not None and age > STALE_SECONDS else
              'unknown' if dark and live_luma is None else
              'black' if dark and live_luma < BLACK_LUMA else
              'multi_audio' if audio is not None and audio > 1 else 'ok')
    return {'capture': status, 'age': age, 'luma': None if y is None else round(y, 1),
            'live_luma': live_luma, 'audio': audio, 'av': av}


def check_captures(entries):
    with ThreadPoolExecutor(max_workers=6) as ex:
        return list(ex.map(capture_check, entries))


# ---- the browser layer: what the app really shows (owner 2026-11-27) ----
TILE_SWEEP_SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'rtsp_tiles.mjs')
TILE_SWEEP_MAX_SECONDS = int(os.environ.get('RTSP_TILE_SWEEP_MAX_SECONDS', '1800'))
TILE_SWEEP_CARD_MS = int(os.environ.get('RTSP_TILE_SWEEP_CARD_MS', '15000'))
APP_URL = os.environ.get('RTSP_APP_URL', 'https://virtualpytest.angelstreet.io')
PLAYWRIGHT_PATH = os.environ.get('RTSP_PLAYWRIGHT_PATH') or os.path.expanduser(
    '~/virtualpytest/tests/e2e/playwright/node_modules/playwright')


def _find_node():
    """The node binary of the browser layer. The night's own PATH is a short one (scripts/rtsp-nightly/run.sh), so the
    node it installs under ~/.local is looked up too: a browser layer that silently skips every night because of a
    PATH would be worse than one that says it could not run."""
    import glob
    import shutil
    node = shutil.which('node')
    if node:
        return node
    for path in sorted(glob.glob(os.path.expanduser('~/.local/node-*/bin/node')), reverse=True):
        if os.access(path, os.X_OK):
            return path
    return None


# The browser layer's own text never keeps a secret: Playwright quotes the URL it was given in its error text, and
# that URL carries the auto-sign token. Every message that comes back from the sweep is masked before it is written.
_SECRET = re.compile(r'([?&](?:auto_signed|token|access_token|auth|key|sig|signature|password|passwd|secret)=)[^&\s"\'<>]+', re.I)


def _mask(text):
    """-> the text with every secret query value replaced by '***' (the name of the parameter stays)."""
    return _SECRET.sub(r'\1***', str(text or ''))


def tile_sweep(entries, servers, enabled=False, evidence_dir=None, proof=None, only=None):
    """What the app shows, read in the app's own browser: every tile of the stream devices, opened once.

    -> the tiles block of the report: {status, checked, playing, not_playing, no_video, tiles, not_checked, why}.
    A sweep that could not run says so. The block is never a false 'ok': a tile that was not read is not
    a tile that plays, and a tile that reads broken is probed again on its own before it is called broken.
    proof: the tiles whose frame is kept even when they play (a dark snapshot with a live video: the note).
    only: the card titles to open (the re-check of the tiles that were black the night before, owner 2026-12-01).
    An empty list opens every card."""

    def skipped(why):
        return {'status': 'skipped', 'why': why, 'checked': 0, 'playing': 0, 'not_playing': 0, 'tiles': [], 'not_checked': []}

    if not enabled and os.environ.get('RTSP_TILE_SWEEP', 'off').strip().lower() in ('', 'off', '0', 'no'):
        return skipped('the browser layer is off (--tiles or RTSP_TILE_SWEEP=on turns it on)')
    node = _find_node()
    if not node:
        return skipped('node is not on the PATH and none is installed under ~/.local: the browser layer cannot run')
    if not os.path.isdir(PLAYWRIGHT_PATH):
        return skipped(f'playwright is not installed at {PLAYWRIGHT_PATH}')
    with_server = {}
    for e in entries:
        if e.get('server'):
            with_server.setdefault(e['server'], []).append(e)
    payload = {
        'app': APP_URL,
        'token': server_token(),          # through stdin, never in argv: the process list would show it
        'platformServers': [{'name': label, 'url': url} for label, url in servers.items()],
        'servers': [{'name': label, 'url': url,
                     'tiles': [{'host': e.get('host'), 'device': e.get('device'), 'name': e.get('name'),
                                'capture': e.get('capture')} for e in with_server.get(url, [])]}
                    for label, url in servers.items() if url in with_server],
        'playwrightPath': PLAYWRIGHT_PATH,
        'perCardTimeoutMs': TILE_SWEEP_CARD_MS,
        'budgetSeconds': TILE_SWEEP_MAX_SECONDS,
        'evidenceDir': evidence_dir,          # the frame of a tile that does not play: the night's evidence
        'onlyNames': sorted({str(n).strip() for n in (only or []) if n and str(n).strip()}),  # the re-check opens only these cards
        'proof': [p for p in (proof or []) if p.get('host') and p.get('capture')],   # the tiles whose frame is kept even when they play
    }
    try:
        p = subprocess.run([node, TILE_SWEEP_SCRIPT], input=json.dumps(payload), capture_output=True,
                           text=True, timeout=TILE_SWEEP_MAX_SECONDS + 180)
    except subprocess.TimeoutExpired:
        return skipped(f"the browser layer did not answer within {TILE_SWEEP_MAX_SECONDS + 180}s")
    except OSError as e:
        return skipped(f'node could not be run: {e}')
    try:
        out = json.loads(p.stdout or '{}')
    except ValueError:
        return skipped('the browser layer did not answer with a result')
    if not isinstance(out, dict):
        return skipped('the browser layer did not answer with a result')
    out.setdefault('status', 'skipped')
    out.setdefault('tiles', [])
    out.setdefault('not_checked', [])
    out.setdefault('why', None)
    # How much of the grid the sweep really read (owner 2026-12-01, bug-81def50d): the grid says how many pages it
    # has, so a sweep that stopped early says so instead of reading like a fleet that plays.
    out['coverage'] = {'pages_walked': out.get('pages_walked'), 'pages_total': out.get('pages_total'),
                       'cards_seen': out.get('cards_seen'), 'servers': out.get('servers') or []}
    # A signed URL inside an error message is masked here too: the report is read by the owner and pasted into the
    # docs, and it never keeps a token.
    out['why'] = _mask(out.get('why'))
    for nc in out.get('not_checked') or []:
        if isinstance(nc, dict):
            nc['why'] = _mask(nc.get('why'))
    # The counts are read from the tiles themselves, never trusted from the sweep's own summary: a card that
    # carries no live player (a drone, a PC screen) is not a stream tile, so it is neither playing nor broken.
    tiles = [t for t in (out.get('tiles') or []) if isinstance(t, dict)]
    judged = [t for t in tiles if isinstance(t.get('plays'), bool)]
    out['checked'] = len(judged)
    out['playing'] = sum(1 for t in judged if t.get('plays'))
    out['not_playing'] = sum(1 for t in judged if not t.get('plays'))
    out['no_video'] = len(tiles) - len(judged)
    return out


def tile_verdicts(tiles_block, entries):
    """-> {(host, device): the tile's verdict} of the report's tiles block, matched to the devices.

    A card is matched by the stream it loads (its host and its capture), and by its device name when the
    stream cannot be read (a device whose player never started)."""
    by_cap, by_name = {}, {}
    for e in entries:
        if e.get('capture'):
            by_cap.setdefault((e.get('host'), e.get('capture')), e)
        if e.get('name'):
            by_name.setdefault(e['name'], []).append(e)
    out = {}
    for t in tiles_block.get('tiles') or []:
        if not isinstance(t.get('plays'), bool):
            # A card with no live player (a drone, a PC screen): not a stream tile, so it has no verdict and
            # it is never a fault of a device.
            continue
        e = by_cap.get((t.get('host'), t.get('capture')))
        if e is None:
            cand = by_name.get(t.get('name')) or []
            e = cand[0] if len(cand) == 1 else None
        if e is None:
            continue
        out[(e.get('host'), e.get('device'))] = {
            'plays': t.get('plays'), 'readyState': t.get('readyState'), 'dt': t.get('dt'),
            'dt_total': t.get('dt_total'), 'picture_changed': t.get('picture_changed'),
            'bright': t.get('bright'), 'name': e.get('name'), 'reprobe': t.get('reprobe'),
        }
    return out


def check_entries(entries, ssh_map, timeout):
    def one(e):
        if e['kind'] == 'youtube':
            # Its source is in DEVICE_YOUTUBE_URL: there is nothing to probe here, and nothing to replace.
            return {'status': 'not_managed', 'detail': 'its source is in DEVICE_YOUTUBE_URL', 'codec': None,
                    'width': None, 'height': None, 'frames': 0, 'distinct': 0}
        return check_stream(e['url'], timeout, ssh_map.get(e['host']))
    with ThreadPoolExecutor(max_workers=4) as ex:
        return list(ex.map(one, entries))


def table(rows):
    cols = ['host', 'device', 'kind', 'status', 'capture', 'codec', 'res', 'source']
    lines = [[str(r.get(c, '') or '') for c in cols] for r in rows]
    for r, l in zip(rows, lines):
        l[6] = f"{r.get('width')}x{r.get('height')}" if r.get('width') else ''
    w = [max(len(c), *(len(l[i]) for l in lines)) if lines else len(c) for i, c in enumerate(cols)]
    fmt = lambda l: '  '.join(x.ljust(w[i]) for i, x in enumerate(l)).rstrip()
    return '\n'.join([fmt(cols), *map(fmt, lines)])


def main(argv=None):
    a = list(sys.argv[1:] if argv is None else argv)
    as_json = '--json' in a
    timeout = 10
    if '--timeout' in a:
        i = a.index('--timeout'); timeout = int(a[i + 1]); del a[i:i + 2]
    ssh_map = parse_pairs(os.environ.get('RTSP_CHECK_SSH'))
    ssh = None
    # A loopback source is only reachable from the host that runs it: without an alias the probe can only say
    # 'unverified'. --host takes the alias of that host from RTSP_CHECK_SSH, --ssh names it directly.
    if '--ssh' in a:
        i = a.index('--ssh'); ssh = a[i + 1]; del a[i:i + 2]
    if '--host' in a:
        i = a.index('--host'); ssh = ssh_map.get(a[i + 1]); del a[i:i + 2]
    flags = {x for x in a if x.startswith('--')}
    urls = [x for x in a if not x.startswith('--')]
    errors, rows = [], []
    hosts = None
    if '--inventory' in flags:
        pool = load_pool()
        entries, errors, hosts = inventory(parse_pairs(os.environ.get('RTSP_CHECK_SERVERS')), pool)
        rows = [public_entry(e, r) for e, r in zip(entries, check_entries(entries, ssh_map, timeout))]
    else:
        for u in urls:
            rows.append({'host': '-', 'device': '-', 'kind': 'adhoc', 'source': redact(u), **check_stream(u, timeout, ssh)})
    report = {'streams': rows, 'errors': errors, 'ok': sum(r['status'] == 'ok' for r in rows), 'total': len(rows)}
    if hosts is not None:
        report['hosts'] = hosts
    print(json.dumps(report, indent=2) if as_json else table(rows) + ''.join(f'\nERROR {e}' for e in errors) + f"\n{report['ok']}/{report['total']} ok"
          + (f" ({hosts['walked']} host(s) walked, {hosts['read']} read)" if hosts else ''))
    if not rows:
        return 2
    return 0 if all(r['status'] in OK_STATES for r in rows) and not errors else 1


if __name__ == '__main__':
    sys.exit(main())
