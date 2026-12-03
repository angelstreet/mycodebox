#!/usr/bin/env bash
# Print the events of a manager-wait output file, one per line: time | kind | session | title | jev pick.
# Lines that need the manager (needs-manager, asks, hold, or marked urgent by the event policy) start with "!! ". Read this on every wake, not just the first event.
#   scripts/manager-wake-summary.sh <output-file> [--full]
# Default = compact (owner 2026-12-03, manager token bleed): every event is counted and none is dropped silently, but the
# output stays under WAKE_SUMMARY_MAX_BYTES (3800): "!!" lines get the budget first (printed in file order), cut to 220 chars, the other lines to
# 140; once the budget is spent the remaining lines fold into "+N more: <kind> xN, ..." (the "!!" ones say so with "!!").
# --full prints every event in full, in file order (the old output).
FILE=; FULL=0
for a in "$@"; do case "$a" in --full) FULL=1;; *) FILE=$a;; esac; done
[ -n "$FILE" ] && [ -r "$FILE" ] || { echo "usage: manager-wake-summary.sh <manager-wait output file> [--full]" >&2; exit 2; }
python3 - "$FILE" "$FULL" "${WAKE_SUMMARY_MAX_BYTES:-3800}" <<'PY'
import json, re, sys
from collections import Counter
FLAG_KINDS = {'asks', 'hold', 'needs-manager'}
full, cap = sys.argv[2] == '1', int(sys.argv[3])
rows = []   # (flag, kind, line)
for raw in open(sys.argv[1], errors='replace'):
    raw = raw.strip()
    if not raw: continue
    try: o = json.loads(raw)
    except ValueError:
        rows.append((False, 'unparsed', f'?? unparsed | {raw[:200]}')); continue
    e = o['l'] if isinstance(o, dict) and isinstance(o.get('l'), dict) else o     # manager-wait wraps each event as {"k":..., "l": event}
    if not isinstance(e, dict): rows.append((False, 'unparsed', f'?? unparsed | {raw[:200]}')); continue
    jev = e.get('jev') if isinstance(e.get('jev'), dict) else {}
    kind = str(e.get('kind') or '-')
    text = ' '.join(str(e.get(k) or '') for k in ('title', 'body'))
    flag = kind in FLAG_KINDS or (isinstance(o, dict) and bool(o.get('u'))) or bool(re.search(r'needs-manager', text, re.I))   # `u`: the filter's urgent mark (policy)
    f = lambda v: str(v if v not in (None, '') else '-').replace('\n', ' ')
    rows.append((flag, kind, f"{'!! ' if flag else '   '}{f(e.get('at'))} | {kind} | {f(e.get('session'))} | {f(e.get('title'))} | jev {f(jev.get('pick'))}"))
if full:
    for _, _, l in rows: print(l)
    sys.exit(0)
cut = lambda l, n: l if len(l) <= n else l[:n - 3] + '...'
keep, used, left = {}, 0, {True: Counter(), False: Counter()}
budget = cap - 200                                   # room for the two fold lines
for flag in (True, False):                           # "!!" lines get the budget first, then printed in file order
    for i, (fl, kind, l) in enumerate(rows):
        if fl != flag: continue
        l = cut(l, 220 if flag else 140)
        if used + len(l.encode()) + 1 > budget: left[flag][kind] += 1; continue
        keep[i] = l; used += len(l.encode()) + 1
for i in sorted(keep): print(keep[i])
for flag in (True, False):
    if left[flag]:
        n = sum(left[flag].values())
        print(cut(f"{'!! ' if flag else '   '}+{n} more{' URGENT' if flag else ''}: " + ', '.join(f'{k} x{c}' for k, c in left[flag].most_common()) + ' (--full lists them)', 190))
PY
