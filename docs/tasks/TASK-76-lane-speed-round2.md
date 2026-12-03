# TASK-76: the integration lane, faster (round 2)

**Goal:** the codebox integration is slow: the post-deploy test pass took minutes and the lane's own
round-trip cost a session a turn for work that was already live. This round builds the four improvement
suggestions the owner approved (Opus triage, 2026-12-03) on top of TASK-75.

**Done when:**

1. The routing tests run on a scaled clock and keep their proof: `test/starter-route-wire.test.js` passes in
   about 30 s (was about 170 s) and `TEST_TIME_SCALE=1` still passes on the full clock.
2. The changed-only run picks the tests that really use a changed file: the name of another file no longer
   carries a test (`manager.json` is not `manager.js`), and the import graph decides.
3. An integration request whose branch content is already in the target is closed as already merged: no
   approval asked, nothing merged again.
4. The reason of a red request names the ten slowest test files.

**Time box:** 2 h (a fix round on the lane, not a new feature).

## Why the round exists

TASK-75 (round 1) answered "why is it slow" with numbers and fixed two of the three costs. The four
suggestions the owner approved came out of that round's measurements.

## What was measured (round 1, on the codebox)

| What | Cost |
|---|---|
| the lane's own work (merge, push, deploy) | 16-22 s (queue median 48 s) |
| deploy -> the result of the post-deploy test | median 767 s, max 3115 s |
| a changed-only run | 30-574 s over 38-195 files |
| the slowest family | the routing and timing tests: 40-56 % of the run |
| one measured run | 1151 s of test time inside a 404 s wall (latency bound) |

## The four suggestions

### 1. A scaled clock for the routing tests (commit `aa5deb7b`)

The suggestion said the tests hard-code their waits (a 65 s quiet window, 40 s and 100 s poll budgets).
They did, but they were not the cost. The cost was the server: **a pane that changed recently reads as
working for 4 s** (`WORKING_HOLD_MS` in `pane-state.js`), so every step of the route cost 4 s whatever
the test waited. The window now has an env knob (the same 4 s by default) and the test scales it with
its clock (`scripts/test-clock.js`).

The helper lives in `scripts/` on purpose: a changed file under `test/` that is not a test file sends the changed-only run to the full suite.

The test also proves two things better now:

- the "not before the time out" assertion measures from the server's own record
  (`starter-pending.json`), the clock the time out really runs on, not from the moment the text appeared
  in the starter's pane (the guard reads the process table first, about a second later);
- the starter time out keeps a floor of 6 s: the "at once" path after a failed delivery is one tick, and
  the two fall backs have to stay apart.

Measured on the same box: **109 s + 64 s before, 15 s + 13 s after**. `TEST_TIME_SCALE=1` keeps the
full-length run (107 s + 62 s, unchanged).

### 2. Only the tests that really depend on a changed file (commit `27e08a9a`)

The changed-only run picked a test when the changed file's name appeared anywhere in its source, so the
name carried the test: `manager.json` carries `manager.js`, `wait-server.js` carries `server.js`, and a
fixture command line carries both. The selection now asks what a test *uses*: the modules it imports
(through its helpers) and the paths it names (a server it starts, a file it reads).

| Change | Files before | Files after |
|---|---|---|
| `server.js` | 104 | 87 |
| `scripts/integrate` + `scripts/found-bug` | 63 | 11 |
| `public/app.js` + `style.css` + `index.html` | 75 | 47 |
| `server.js` + `push.js` + `manager.js` + `public/app.js` | 208 | 164 |
| a branch of ten files (the lane, the runner, the server, the scripts, two tests) | 286 | 217 |

What it adds is coverage the name missed: a change to `push.js` now also runs the tests that start the
server (the server imports `push.js`), which the name never did. The walk stops at the product's
modules: a test's helpers are part of the test, the modules behind a product module are that module's
own business (the daily full suite on main covers them).

### 3. An already-merged request closes without a round-trip (commit `9b98f217`)

The lane asked the floor (and so the manager) for an approval before it looked at whether the branch had
anything left to bring. A branch whose content is already in the target - a second request for a branch
that was merged, a branch that took the target into itself - was held for an approval of code that was
already live. The lane now asks what the branch still brings: the paths of the branch whose content
differs from the target's. Nothing left means the request is closed as already merged, with no approval
asked and nothing merged again.

### 4. The reason of a red request names the slowest test files (commit `ddedda04`)

A run that took eight minutes said nothing about where the time went. Node's own reporters do not name
the file a test belongs to, so a run that is asked for the durations (`TEST_DURATIONS=1`, the lane asks)
also asks node for the junit report, where every case carries its file. The runner sums the times per
file and prints the ten slowest on one line; the lane reads that line and puts it in the reason of a red
request (before the merge and after the deploy).

## A collateral fix

`CLIENT_SCRIPTS_VERSION` was not raised after another session's change to `scripts/integrate`
(`9ae306ab`), so `test/client-scripts.test.js` failed on main and every changed-only run that touched
the client scripts came back red (commit `bc36f5a3`). The lane returned that red run to the session
whose merge was the newest of the run.

## Status

Done: the four suggestions are merged into the branch `fix/lane-speed-round2-20261203` and the round
asks the lane for it.

What is **not** done, and why:

- the concurrency stays 3 (not 5): 5 is 27 % faster on the same tree but breaks two timing-sensitive
  tests (a 400 ms `flock` wait, a 30 s UI-review wait). The scaled clock removes the routing family from
  the run, which is where the time was; the two failing tests are in other files.
- the floors of the merge (`merge-policy.js`) still judge the paths a branch *touched*, not the paths it
  *brings*: that module is a lane-control path, so changing it asks for a manager approval. A branch
  that brings nothing new but touches a sensitive path is still held for an approval.
