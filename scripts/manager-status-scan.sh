#!/usr/bin/env bash
# Read-only sweep for the manager: for every tmux session print "<session>: <last STATUS line>" when that line says
# needs-manager, needs-owner, failed (goal not achieved), blocked or ready-for-gate, and "<session>: done-with-leftovers: <first item>" when the last STATUS is done
# but the closing text lists work the session can do itself (same rules as done-leftovers.js; owner-only items do not count).
# "<session>: done-without-closing-review" when a done line has no `closing review:` segment (done-check.js closingReviewOf). A session whose last STATUS is one of these is never "idle".
#   scripts/manager-status-scan.sh [--full|--json]      (exit code 0 always)
# Default = compact (owner 2026-12-03, manager token bleed: the full scan was 8-21 KB on every sweep and stayed in the
# manager's context): open bugs fold into one count line with the newest 5, orphaned-task rows into one line per task,
# every line is cut to 200 chars and the whole output to STATUS_SCAN_MAX_BYTES (3800); a cut ends with "... N more
# line(s): --full". --full prints every line in full (the old output); --json is always full.
# Also lists `<TASK-NN>: orphaned-task: ...` for task docs with open rows and no live session (GET /api/unfinished).
# Also lists `<session>: done-bounced: N today by the goal check` (GET /api/goal-check, goal-check.js).
# Also lists `<session>: no-progress: <evidence>` (GET /api/progress-watch) and `<checkout>: shared-checkout-dirty: <paths>` (GET /api/shared-checkouts) and `<a>+<b>: overlap: <paths>` for two sessions changing the same file (GET /api/overlaps).
# --json prints [{"session": ..., "status": ...}, ...]. Only reads panes (tmux capture-pane), never types into one.
JSON=0; FULL=0
case "$1" in --json) JSON=1;; --full) FULL=1;; esac
LINES_BACK="${STATUS_SCAN_LINES:-300}"
MAX_BYTES="${STATUS_SCAN_MAX_BYTES:-3800}"
scan() {
python3 - "$JSON" "$LINES_BACK" "$FULL" <<'PY'
import json, re, subprocess, sys
as_json, back, full = sys.argv[1] == '1', sys.argv[2], sys.argv[3] == '1'
FLAG = re.compile(r'needs-manager|needs-owner|failed|blocked|ready-for-gate', re.I)
STATUS = re.compile(r'^\W*STATUS:', re.I)
def tmux(*a):
    try: return subprocess.run(['tmux', *a], capture_output=True, text=True, timeout=10).stdout
    except Exception: return ''
DONE = re.compile(r'^\W*STATUS:\s*(done|ok|complete|completed|finished)\b', re.I)
OWNER = re.compile(r'\b(owner|jev|you must|needs? you|account|purchase|buy|pay(ment)?|invoice|money|budget|credentials?|secrets?|tokens?|password|api[- ]?key|re-?plug|unplug|plug(ged)? in|press(ing)? the|power[- ]?cycle|physical(ly)?|sudoers?|customer)\b', re.I)
HEAD = re.compile(r'^\W*(left to do|leftovers?|remaining( work| items| steps)?|still (to do|open)|todo|to do|open( items)?)\s*:\s*(.*)$', re.I)
def first_item(pane):
    # the last closing block only: the node pipeline in done-leftovers.js is the tested reference, this mirrors it for a shell sweep
    items, last = [], None
    for i, l in enumerate(pane):
        if STATUS.match(l.strip()): last = i
    if last is None: return None
    m = re.search(r'\bopen\s*:\s*(.+)$', pane[last], re.I)
    if m: items += [x.strip() for x in m.group(1).split(';')]
    for i, l in enumerate(pane[:last]):
        h = HEAD.match(l)
        if not h: continue
        if h.group(h.re.groups).strip(): items += [x.strip() for x in h.group(h.re.groups).split(';')]
        for b in pane[i + 1:i + 15]:
            bm = re.match(r'^\s*(?:[-*•]|\d+[.)])\s+(.+)$', b)
            if bm: items.append(bm.group(1).strip())
            elif b.strip(): break
    items = [re.sub(r'[*_`]+', '', x).strip(' .;,') for x in items]
    items = [x for x in items if x and not re.match(r'^(none|nothing|n/a|-)$', x, re.I) and not OWNER.search(x)]
    return items[0] if items else None
hits = []
for s in tmux('list-sessions', '-F', '#{session_name}').splitlines():
    s = s.strip()
    if not s: continue
    last, pane = None, tmux('capture-pane', '-p', '-J', '-t', s + ':', '-S', '-' + back).splitlines()
    for line in pane:
        if STATUS.match(line.strip()): last = line.strip()
    if last and FLAG.search(last): hits.append({'session': s, 'status': last})
    elif last and DONE.match(last):
        item = first_item(pane)
        if item: hits.append({'session': s, 'status': 'done-with-leftovers: ' + item})
        elif not re.search(r'closing[ -]review\s*[:=]', last, re.I): hits.append({'session': s, 'status': 'done-without-closing-review'})
# orphaned tasks: open doc rows, no live session (unfinished.js; scripts/resume-task TASK-NN)
try:
    import os, urllib.request
    u = json.load(urllib.request.urlopen('http://127.0.0.1:%s/api/unfinished' % os.environ.get('PORT', '7777'), timeout=5))
    for o in u.get('orphaned', []):
        hits.append({'session': o['task'], 'status': 'orphaned-task: rows %s open, %s' % (','.join(r['n'] for r in o['open']), o['why'])})
except Exception: pass
# overlapping sessions: same file changed by two sessions (overlap-guard.js)
try:
    o = json.load(urllib.request.urlopen('http://127.0.0.1:%s/api/overlaps' % os.environ.get('PORT', '7777'), timeout=5))
    for x in o.get('overlaps', []):
        hits.append({'session': x['key'], 'status': 'overlap: %s (older %s, first seen %s)' % (', '.join(p['path'] for p in x['paths'][:4]), x['pair'][0], x.get('firstSeen', '?'))})
except Exception: pass
# shared checkouts that are dirty / off main / ahead of origin/main (shared-checkout-guard.js)
try:
    c = json.load(urllib.request.urlopen('http://127.0.0.1:%s/api/shared-checkouts' % os.environ.get('PORT', '7777'), timeout=5))
    for x in c.get('checkouts', []):
        if not x.get('clean', True) and x.get('confirmed'):
            hits.append({'session': os.path.basename(x['checkout']), 'status': 'shared-checkout-dirty: %s (%s; sessions %s)' % (', '.join(f['path'] for f in x['files'][:4]), '; '.join(x['reasons']), ','.join(x['sessions']) or 'none active')})
except Exception: pass
# looping / no-progress working sessions (progress-watch.js; the manager judges, never Esc)
try:
    pw = json.load(urllib.request.urlopen('http://127.0.0.1:%s/api/progress-watch' % os.environ.get('PORT', '7777'), timeout=5))
    for x in pw.get('found', []):
        hits.append({'session': x['session'], 'status': '%s: %s' % ('no-progress' if x.get('kind') != 'loop' else 'no-progress (loop)', '; '.join(x.get('evidence', [])[:3]))})
except Exception: pass
# dones bounced by the goal check today (goal-check.js; codebox and Mac sessions; capped = the manager was told)
try:
    g = json.load(urllib.request.urlopen('http://127.0.0.1:%s/api/goal-check' % os.environ.get('PORT', '7777'), timeout=5))
    for n, x in sorted(g.get('sessions', {}).items()):
        if x.get('bouncedToday'): hits.append({'session': n, 'status': 'done-bounced: %d today by the goal check%s' % (x['bouncedToday'], ' (cap reached, manager told)' if x.get('capped') else '')})
except Exception: pass
# unresolved found-bugs (found-bugs.js; resolve with `found-bug --resolve <id> --commit <sha>`)
try:
    b = json.load(urllib.request.urlopen('http://127.0.0.1:%s/api/bugs' % os.environ.get('PORT', '7777'), timeout=5))
    for x in b.get('bugs', []):
        if not x.get('resolved') and not x.get('test'): hits.append({'session': x['id'], 'status': 'open-bug: %s (%s)' % (x['title'][:100], x.get('session', '?'))})
except Exception: pass
# routine integration merged/deployed events the wake filter drops (manager-event-filter.sh); one line, last hour
try:
    import os, time, datetime
    f = os.path.join(os.environ.get('GHOSTY_STATE_DIR') or os.path.expanduser('~/.local/state/ghosty'), 'manager-events.jsonl')
    cut, n = time.time() - 3600, 0
    for l in open(f):
        try: e = json.loads(l)
        except Exception: continue
        if re.match(r'^int-[0-9a-f]+:(merged|deployed)$', e.get('kind') or '') and datetime.datetime.fromisoformat(e['at'].replace('Z', '+00:00')).timestamp() >= cut: n += 1
    if n: hits.append({'session': 'integration', 'status': '%d routine integration events skipped (last hour)' % n})
except Exception: pass
# integrations deployed but NOT live: a leased host's restart is deferred (deploy-live.js, GET /api/integration/live); the notify text says the same
try:
    import os, urllib.request
    sd = os.environ.get('GHOSTY_STATE_DIR') or os.path.expanduser('~/.local/state/ghosty')
    tok = open(os.path.join(sd, 'reporter.token')).read().strip()
    rq = urllib.request.Request('http://127.0.0.1:%s/api/integration/live' % os.environ.get('PORT', '7777'), headers={'x-ghosty-reporter-token': tok})
    for x in json.load(urllib.request.urlopen(rq, timeout=5)).get('pending', []): hits.append({'session': x['id'], 'status': 'deployed-not-live: ' + x.get('text', '')[:200]})
except Exception: pass
def compact(hits):
    # one line per orphaned task (rows summed), one count line for the open bugs (newest 5 by list order), lines cut to 200
    out, tasks, bugs = [], {}, []
    for h in hits:
        st = h['status']
        if st.startswith('open-bug: '): bugs.append(h); continue
        if st.startswith('orphaned-task: '):
            m = re.match(r'orphaned-task: rows (\S+) open, (.*)$', st)
            t = tasks.get(h['session'])
            if t is None:
                t = tasks[h['session']] = {'session': h['session'], 'docs': 0, 'rows': 0, 'why': (m.group(2) if m else st)[:90]}
                out.append(t)
            t['docs'] += 1; t['rows'] += len(m.group(1).split(',')) if m else 0
            continue
        out.append(h)
    lines = []
    for h in out:
        if 'docs' in h: lines.append('%s: orphaned-task: %d row(s) open in %d doc(s), %s (scripts/resume-task %s)' % (h['session'], h['rows'], h['docs'], h['why'], h['session']))
        else: lines.append(f"{h['session']}: {h['status']}")
    if bugs:
        newest = '; '.join('%s %s' % (b['session'], b['status'][len('open-bug: '):][:50]) for b in bugs[-5:])
        lines.append('open-bugs: %d unresolved (GET /api/bugs); newest: %s' % (len(bugs), newest))
    return [l if len(l) <= 200 else l[:197] + '...' for l in lines]
if as_json: print(json.dumps(hits))
elif full:
    for h in hits: print(f"{h['session']}: {h['status']}")
else:
    for l in compact(hits): print(l)
PY
# open owner asks with no alert in the push feed (manager-ask-scan.sh); not in --json output
[ "$JSON" = 0 ] && "$(dirname "$0")/manager-ask-scan.sh"
# open owner asks older than GHOSTY_ASK_STALE_H (default 48 h): re-verify, then resolve or narrow (manager-ask.js --stale)
[ "$JSON" = 0 ] && node "$(dirname "$0")/manager-ask.js" --stale
}
if [ "$JSON" = 1 ] || [ "$FULL" = 1 ]; then scan; exit 0; fi
# compact: cut the whole output at a line boundary under MAX_BYTES, then say how much was left out
scan 2>&1 | python3 -c '
import sys
cap, used, kept, rest = int(sys.argv[1]), 0, [], 0
for l in sys.stdin.read().splitlines():
    l = l if len(l) <= 240 else l[:237] + "..."
    if rest or used + len(l.encode()) + 1 > cap - 60: rest += 1; continue
    kept.append(l); used += len(l.encode()) + 1
if kept: print("\n".join(kept))
if rest: print("... %d more line(s): manager-status-scan.sh --full" % rest)
' "$MAX_BYTES"
exit 0
