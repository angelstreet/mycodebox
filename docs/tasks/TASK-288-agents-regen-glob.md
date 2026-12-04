# TASK-288: a generated file set is a pattern in the lane

**Goal:** two sessions that both add a document must not collide inside a generated file. The lane resolves a
generated index on conflict, but a repo could only name the files one by one, so a generated set (the topic
folder readmes a docs generator writes) had no way into the resolver: the conflict came back as a request.

**Done when:**

1. A configured path may be a pattern: `*` is one path segment, `**` is any number of them, and a file a
   pattern covers is owned by the merge floor, the early conflict check and the resolver.
2. A request whose only conflict is a file a regenerate pattern covers is merged, the generator runs and its
   output is staged (`test/integration-lane.test.js`: "regenerate conflict in a generated folder readme").
3. A pattern never reaches git as a path: the lane takes the target's version of the concrete conflicting file,
   runs the generator and stages what it wrote.
4. A pattern may only cover files the generator writes: a conflicting file the generator did not rewrite comes
   back as a request (the branch's edit is never lost under a merge that claims the file was resolved).

**Time box:** 1 h (a small change in the lane's conflict resolvers).

## Why

The VirtualPyTest docs generator (`scripts/gen_docs_index.py`) writes `docs/agent/INDEX.md`,
`docs/agent/INDEX.json` and a readme in each topic folder. The lane entry named the first two files, so a
conflict in a folder readme came back as a request: two sessions that each added a task document both rewrote
`docs/agent/devices/README.md` and neither could merge alone. The lane already regenerates `docs/bugs/README.md`
the same way, one file by one.

## What changed

- `merge-policy.js`: `pathMatches` (the pattern matcher) and `matchesAny` (a file a configured list owns: the
  exact path, its bare basename or a pattern that covers it). `isConvention` uses `matchesAny`, so the merge
  floor, the early conflict check and the resolver all see a pattern the same way.
- `integration-lane.js`: `classify` asks `matchesAny` which resolver owns a conflicting file, so a regenerate
  group (or a union file) may name a pattern.
- The pattern never reaches git: `classify` keeps the concrete conflicting file it matched, and that is the
  file the resolver takes, runs the generator on and stages.
- The resolver refuses a file the generator did not write: after the generator runs, the files it rewrote are
  known (their status entry changed). A conflicting file that is not among them keeps the target's version and
  the branch's edit would be lost, so the request comes back instead. The live pattern covers the 12 topic
  readmes the docs generator writes and one it does not own (`docs/agent/atlas/README.md`): a conflict there
  comes back as a request, which is the right outcome for a hand-written file.
- A `.` or `..` segment never matches (a pattern stays inside the repo), and a `conventions` entry takes no
  pattern: the restamp rule reads one file by name, so a pattern there would be skipped in silence.

## The repo entry

The VirtualPyTest repo entry (`<state>/integration.json`) names the generated set as a pattern:

```json
{ "files": ["docs/agent/INDEX.json", "docs/agent/INDEX.md", "docs/agent/*/README.md"],
  "cmd": "python3 scripts/gen_docs_index.py" }
```

`docs/agent/<topic>/README.md` is a folder readme the same generator writes; the pattern covers them all, so a
new topic folder needs no lane change. The entry is read again on every request, so the pattern bites as soon
as this change is live (the old code never matched a pattern: the gap stays a gap until the merge lands).

## Verification

1. `npm test -- test/merge-policy.test.js` → pass (the pattern matcher: one segment with `*`, any number with `**`,
   no `..` segment).
2. `npm test -- test/integration-lane.test.js` → pass (a conflict in a generated folder readme is merged and the
   generator's output is staged).
3. The new lane test fails with the matcher off (the request comes back instead) → the test proves the gap.
4. The ownership test fails with the check off (the request is merged and the branch's edit is lost) → the test
   proves the gap it closes.
5. `npm test -- test/merge-policy.test.js test/integration-lane.test.js` → 125 tests, 0 failures.
