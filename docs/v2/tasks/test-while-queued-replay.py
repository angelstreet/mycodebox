# Replay: would a test run while queued (on main + the requests ahead) have been reusable at the request's turn?
import json, sys, statistics as S
from datetime import datetime
REPO = sys.argv[1] if len(sys.argv) > 1 else 'virtualpytest'
A, B = (sys.argv[2], sys.argv[3]) if len(sys.argv) > 3 else ('2026-11-28T00:00', '2026-11-30T00:00')
SLOTS = int(sys.argv[4]) if len(sys.argv) > 4 else 1
d = {}
for l in open('/home/jndoye/.local/state/ghosty/integration/requests.jsonl'):
  try: r = json.loads(l)
  except Exception: continue
  if 'id' in r: d[r['id']] = r
  elif r.get('of') in d:
    b = dict(d[r['of']]); b.update(r.get('set', {}))
    for k in r.get('del', []): b.pop(k, None)
    if 'steps' in r: b['steps'] = (b.get('steps') or [])[:r['steps']['at']] + r['steps']['items']
    d[r['of']] = b
t = lambda s: datetime.fromisoformat(s.replace('Z', '+00:00')).timestamp()
LANE = {'fetch', 'resolve', 'evaluate', 'worktree', 'merge', 'test', 'ui-review', 'push'}
rs = []
for r in d.values():
  if r.get('repo') != REPO or not (A <= (r.get('createdAt') or '') < B): continue
  ls = [s for s in (r.get('steps') or []) if s.get('name') in LANE and s.get('startedAt')]
  if not ls: continue
  st, en = t(ls[0]['startedAt']), max(t(s.get('endedAt') or s['startedAt']) for s in ls)
  tests = [s for s in ls if s['name'] == 'test' and s.get('endedAt')]
  last = tests[-1] if tests else None
  rs.append(dict(id=r['id'], br=r['branch'], c=t(r['createdAt']), st=st, en=en, state=r['state'], pushed=bool(r.get('pushed')),
                 test=(t(last['endedAt']) - t(last['startedAt'])) if last else 0, testok=bool(last and last.get('ok')),
                 coal=r.get('coalesced') or 0, upd=t(r['updatedAt']) if r.get('updatedAt') else None))
rs.sort(key=lambda x: x['st'])
# returned/ended-without-push events (they invalidate predictions built on them), from every request of the repo
rets = [x for x in rs if not x['pushed']]
reuse, why = {}, {}
slot = [0.0] * SLOTS
for x in rs:
  if not x['test']: continue
  ahead = [y for y in rs if y['st'] < x['st'] and y['en'] > x['c']]          # served between its arrival and its turn
  tl = x['c']
  tl = max([tl] + [y['c'] for y in ahead if y['c'] > x['c']])               # a later request served first changes the tree
  tl = max([tl] + [y['en'] for y in ahead if not y['pushed']])               # one ahead returned: discard, start over
  if x['coal']: why[x['id']] = 'branch moved (coalesced)'; continue          # unknown when: count as not reusable
  i = min(range(SLOTS), key=lambda k: slot[k]); begin = max(tl, slot[i]); done = begin + x['test'] + 15
  slot[i] = min(done, x['st']) if done > x['st'] else done                    # a pre-run still going at the turn is dropped
  if done <= x['st']: reuse[x['id']] = x['test']
  else: why[x['id']] = 'not ready' if tl + x['test'] + 15 <= x['st'] else 'queue changed too late'
def sim(save):
  end = 0; out = []
  for x in rs:
    sv = (x['en'] - x['st']) - save.get(x['id'], 0)
    s = max(x['c'], end); end = s + sv; out.append(end - x['c'])
  return out
m = lambda v: round(S.median(v) / 60, 1); p90 = lambda v: round(sorted(v)[max(0, int(.9 * len(v)) - 1)] / 60, 1)
base, new = sim({}), sim(reuse)
real = [x['en'] - x['c'] for x in rs]
tested = [x for x in rs if x['test']]
print(f"{REPO} {A}..{B} slots={SLOTS}: requests {len(rs)}, with a test {len(tested)}, reusable {len(reuse)} ({round(100*len(reuse)/max(1,len(tested)))}%), test min saved {round(sum(reuse.values())/60,1)} of {round(sum(x['test'] for x in tested)/60,1)}")
from collections import Counter; print('  not reusable:', dict(Counter(why.values())))
print(f"  real lane created->lane done: median {m(real)} p90 {p90(real)} | replay same order: median {m(base)} p90 {p90(base)} | with reuse: median {m(new)} p90 {p90(new)}")
