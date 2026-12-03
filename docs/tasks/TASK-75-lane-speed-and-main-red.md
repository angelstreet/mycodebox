# TASK-75 — Lower the codebox test time and speed up the integration lane

Created: 2026-12-03. Product: mycodebox.
Status: both parts merged (the lane change and the guard; the guard needed a manager approval, the owner can also approve it
on the dashboard). The post-deploy test of the lane change was still running when this line was written.

## Goal

Make an integration on the codebox cost less waiting, and stop the lane from blaming a merge for a red it did
not cause.

## Done when

1. A red run **after** the deploy whose failing tests fail on the tree before the merge too is returned as
   `test_after_main_red`: the session is told there is nothing to fix on its branch, no session is named to fix
   main's red, and a later green run still marks the merge landed. Proven by
   `test/integration-lane-test-after.test.js` and `test/lane-red-run.test.js`.
2. A repo that tests only after the deploy (mycodebox: `test: null`, `testAfter: "npm test"`) can run the main
   red check at all: the base test command falls back to the command of the repo's post-deploy test. Proven by
   `test/integration-lane-main-red.test.js`.
3. A write into the live dashboard checkout is refused by the session guard, for the file tools and for a shell
   command, with the worktree remedy in the message. Proven by `test/live-checkout-guard.test.js`.
4. The post-deploy test starts sooner: the settle window is 15 s (was 60 s) and is configurable per repo
   (`testAfterDelaySec`). Proven by `test/integration-lane-test-after.test.js`, and the knob by
   `test/integration-lane-main-red.test.js` (config validation).

## What the measurements said (2026-12-03, codebox)

The owner asked for lower testing time and a faster lane. The first answer was not where it was expected.

**The lane's own work is fast.** From the request records (`<state>/integration/requests.jsonl`, 1281 mycodebox
requests): fetch, resolve, evaluate, worktree, merge, push and the deploy steps take **16 s** in total; the
median queue wait is **48 s**. The merge is not the slow part.

**The post-deploy test is the slow part.** From `deployedAt` to the test result: median **767 s**, max **3115 s**.
That gap is the settle window (60 s) plus the run itself. The runs measured from
`<state>/integration/test-logs/*-after.log` took 30 s to 574 s, over 38 to 195 test files.

**The runs are latency-bound, not CPU-bound.** In one run of 195 files the tests spent **1151 s** of their own
time inside a **404 s** wall: the slow files are the routing and timing family (`starter-route-wire` 197 s,
`accept_final` 150 s, `starter that does not answer` 124 s), which wait on real timers and servers. The ten
slowest files were half of the measured time of a red run. So the run's wall time is set by how many files run
at once, not by how fast the host is.

**The red was misattributed.** A red run after the deploy always returned the request with "fix forward on a new
branch". The main red check (owner 2026-11-30) exists, but it was wired only into the *pre-merge* test step, and
mycodebox has no pre-merge test (`test: null`, ship first and test after). Worse, `baseTestCmd()` had no command
to fall back on for such a repo, so the check could not run there at all. The five failures of another session's
area (the starter routing tests) therefore came back as the requesting session's own fault, with nothing it could do.

## The changes

1. **`integration-lane.js`** — the post-deploy path runs the main red check: the failing test files run again on
   the tree before the run's merges (`run.base`); when they all fail there too, the request goes
   `returned_after_deploy` with outcome `test_after_main_red`, no fixer is named, and the session is told
   "nothing to fix on your branch".
2. **`integration-lane.js`** — `baseTestCmd()` falls back to the repo's `testAfter` command, so a repo that
   tests only after the deploy can run the check.
3. **`lane-red-run.js`** — `mainRedReturn` / `anyRedReturn`: a main red return is answered by a later green run
   like any other (its failed files go into the next run's `TEST_ALSO`, and it goes back to `deployed` with
   outcome `test_after_cleared`), but it never names a fixer.
4. **`integration-notify.js`** — the message for that outcome says there is nothing to fix, instead of "fix it on
   a new commit".
5. **`integration-lane.js`** — the settle window before the test after the deploy is 15 s (was 60 s) and
   configurable per repo (`testAfterDelaySec`). The batch merge already groups a burst of merges into one run,
   so the long window was mostly pure waiting.
6. **`scripts/test-run.js`** — `TEST_CONCURRENCY` sets how many test files run at once (default 3, unchanged).
7. **`scripts/live-checkout-guard.js` + `scripts/session-guard-hook.js`** — a write into the live dashboard
   checkout is refused (the file tools by their target path, a shell command by its write targets), with the
   worktree remedy in the message. *This part is in its own branch* (`fix/live-checkout-write-guard-20261203`):
   the guard modules are floored for a manager approval (merge-policy.js, "guard-auth"), and the lane change
   should not wait for that approval round-trip.

## The concurrency: measured, then not shipped

The obvious lever was the concurrency of the post-deploy run, and it was measured on the same tree (79
changed-only test files, the codebox, the same commit):

| files at once | wall time | result |
|---|---|---|
| 3 (today) | 201.8 s | 1031 passed, 0 failed |
| 5 | 147.8 s (-27%) | 1029 passed, **2 failed** |

Both failures at 5 were timing-sensitive: the guard test that gives `flock` 400 ms to take a lock, and a 30 s
UI-review wait. More files at once means more CPU contention, and the timing-sensitive tests lose. A red run
comes back to the session that asked for the integration, which is exactly what this task is about — so the
default stays at 3 and the knob (`TEST_CONCURRENCY`, 1 to 12) is there for a host with more cores. The lane does
not raise it by itself.

## What was left alone, and why

- **The changed-only selection.** A branch that touches `server.js` selects ~100 test files; that is honest
  coverage (those tests really read it), and the loose needle rule that over-selects was measured: tightening it
  to path segments would drop real dependencies such as a helper that reads `public/app.js` by its basename.
- **The timing-sensitive tests themselves.** Their long waits are the thing they prove ("the owner hears nothing
  for 65 s"). Making them faster means a fake clock in the server, not a test tweak.
- **The slot policy.** The lane keeps its own reserved test slot; the shared one stays free for sessions.
