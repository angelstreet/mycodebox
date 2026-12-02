#!/usr/bin/env bash
# minimax-reset-watch.sh: one tick of minimax-reset-watch.service (timer: every 15 min).
# Reads the mirror of the MiniMax 5 h window that the dashboard's quota poll writes (<state>/minimax-rate-limits.json),
# and when the window was exhausted at the previous tick and is not any more (a real reset: used % under 100, or a later
# resets_at), appends ONE `quota` event to <state>/manager-events.jsonl so the manager is woken right after the reset
# instead of sitting idle until the next window is noticed. Once per window (key minimax-reset:<resets_at of the old window>).
# A mirror older than 20 min is not trusted: no state change, no nudge (the dashboard poll is down, not the plan).
# The script was missing from the repo, so the unit failed every 15 min (2026-12-02, MiniMax audit).
# Env: GHOSTY_STATE_DIR (default ~/.local/state/ghosty), MM_WATCH_NOW (epoch s, tests only).
set -euo pipefail
STATE="${GHOSTY_STATE_DIR:-$HOME/.local/state/ghosty}"
exec python3 -I - "$STATE" <<'PY'
import json, os, sys, time
state = sys.argv[1]
mirror = os.path.join(state, 'minimax-rate-limits.json')
mem = os.path.join(state, 'minimax-reset-watch.json')
events = os.path.join(state, 'manager-events.jsonl')
now = float(os.environ.get('MM_WATCH_NOW') or time.time())
try:
    cur = json.load(open(mirror))
    w = cur['rate_limits']['five_hour']
    used, resets, at = w.get('used_percentage'), w.get('resets_at'), cur.get('at')
except Exception as e:
    print(f'minimax-reset-watch: no readable mirror ({e})'); sys.exit(0)
if used is None or not at or now - at / 1000 > 20 * 60:
    print('minimax-reset-watch: mirror stale or unusable, nothing done'); sys.exit(0)
try:
    prev = json.load(open(mem))
except Exception:
    prev = {}
exhausted = used >= 100
if prev.get('exhausted') and (not exhausted or (resets or 0) > (prev.get('resets_at') or 0)):
    key = f"minimax-reset:{prev.get('resets_at')}"
    if prev.get('nudged') != key:
        stamp = time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime(now))
        line = {'at': stamp, 'key': key, 'kind': 'quota', 'state': 'reset', 'title': 'MiniMax 5 h window reset',
                'body': f'MiniMax session limit was exhausted and is back ({used:.0f}% used): sessions on the plan can run again.',
                'url': '/', 'priority': 'default'}
        with open(events, 'a') as f:
            f.write(json.dumps(line) + '\n')
        prev['nudged'] = key
        print('minimax-reset-watch: reset seen, manager nudged')
new = {'exhausted': exhausted, 'resets_at': resets, 'nudged': prev.get('nudged')}
tmp = mem + '.tmp'
with open(tmp, 'w') as f:
    json.dump(new, f)
os.replace(tmp, mem)
PY
