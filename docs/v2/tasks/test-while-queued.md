# Test queued requests while they wait (manager 2026-11-29)

**Goal:** cut the 10-15 min waits of the integration lane (owner: "waiting 15min to integrate is wild").
**Done when:** step 1 replay gives the reuse rate and the would-be median / p90; if clearly worth it, step 2 ships behind a switch,
with tests for reuse and every discard case, and a measured before/after on real requests. Time box 3 h (started 2026-11-29 12:55 CET).
Tests only, never deploys. No gate gets weaker.

## Findings so far (2026-11-29, before this task)

Already shipped this session: VirtualPyTest `settleMs: 0`; UI review while queued `d0892e3` (reused on 6 real requests, step
3.6 min -> ~0); merged-code deploy first `23122fb`; safe-restart waits for running lane tests `3b457ae`; log compaction (bug-110e0eb6).

VirtualPyTest lane, from requests.jsonl (times UTC):

| window | arrivals/h | median queue | median created->done | p90 |
|---|---|---|---|---|
| 11-28 06-12 | 4.5 | 0.0 min | 1.4 min | 12.6 min |
| 11-29 07:00-10:04 (before) | 14.0 | 1.0 min | 5.0 min | 12.3 min |
| 11-29 10:04-12:00 (after) | 19.1 | 9.8 min | 13.5 min | 19.3 min |

10:19-11:39 UTC the lane was never idle (37 requests back to back). Waits are queueing: one request at a time, ~1-2 min each,
long tails from big tests (feat/task263-virtual-all 8 min twice), 3 tests killed by restarts before `3b457ae`, and UI reviews
not finished while queued (4-5.5 min on the turn).

## Rules (manager)

- Test on main plus the requests ahead; reuse only when the final merged tree is exactly the tested tree, else test as today.
- A pre-run never delays or takes the test slot of the request being served; respects the two-big-runs host limit.
- A returned request ahead discards the results built on it. A switch turns it off. Tests: reuse + every discard case.

## Step 1: replay (2026-11-29, script /tmp/lanean/pretest.py)

Model: a queued request's pre-run starts when the requests ahead of it are fixed (its own arrival, a later request served first,
or a request ahead returned without push resets it), lasts its real test time + 15 s, one pre-run at a time (2 slots gives the same
result). Reusable when the pre-run finishes before the request's turn; a coalesced (moved) branch counts as not reusable. Saved
test minutes are then removed from a same-order replay of the lane (replay is close to the real numbers: 6.8 vs 7.2 median).

| window | requests with a test | reusable | test min saved | median created->lane done (replay -> with reuse) | p90 |
|---|---|---|---|---|---|
| VPT 11-29 07-12Z (busy) | 74 | 46 (62%) | 36.8 of 73.3 | 6.8 -> 2.6 min | 14.7 -> 9.5 min |
| VPT 11-25..11-29 (5 days) | 884 | 357 (40%) | 143 of 311 | 0.8 -> 0.7 min | 12.5 -> 8.0 min |
| mycodebox 11-25..11-29 | 304 | 67 (22%) | 32 of 390 | 0.9 -> 0.8 min | 3.7 -> 3.6 min |

Not reusable is almost always "queue changed too late" (another request arrived or returned ahead of it). Optimistic parts: it
ignores CPU contention between the pre-run and the served test, and assumes a merge of the same inputs gives the same tree.
Verdict: worth it for VirtualPyTest under load (busy-hour median -4 min, p90 -5 min); not for mycodebox (switch per repo).

## Step 2: build (branch feat/lane-test-while-queued-20261129)

- `mergeOnto` (the real merge, extracted) builds the predicted tree; `preTest`/`preTestOne`/`queuedTest`/`dropQueuedTests` in
  `integration-lane.js`; `run()` takes an abort signal; repo switch `testWhileQueued`.
- Found and fixed while testing: a trigger arriving as a pass ended was lost (preTest and the shipped preReview of `d0892e3`).
- Tests `test/integration-test-while-queued.test.js` (7): reuse with TEST_SLOTS=1, returned request ahead, target moved,
  branch moved, red run not reused, turn stops its own run, switch off.
- After merge: set `testWhileQueued: true` on repos.virtualpytest in `~/.local/state/ghosty/integration.json`, then measure
  reused share, median and p90 of real requests against the table above.

## Live (2026-11-29 afternoon): what held the lane, and fixes

Merged as `2b3e60b`, switched on for VirtualPyTest. Live reuse seen on real requests. The before/after table is not measured yet:
12:34-13:58 UTC one request held the lane (below), and only 4 VPT requests arrived after it.

- **A served test killed 5 times.** int-1a22745da9f414ec2 (thread-guard speedtest, ~20 min test under load) restarted its test at
  12:34, 12:39, 12:58, 13:10, 13:25 and 13:36 UTC. The first five runs were killed after 4.1-19.5 min by mycodebox self-deploy restarts:
  `safe-restart.sh --wait 10` gave up after 10 min on "a lane merge or test". It held VPT for 84 min, and the owner's one-line
  frontend fix waited 66 min at position 9 before being force-merged on GitHub (PR #101).
  Fixed: a review of a still-queued request (`<id>-q`) no longer delays a restart (`fc22470`). A served lane test has its own bound,
  the longest repo test timeout + 5 min (40 min today), and a review past its cap no longer ends that wait (`1799efb`).
  The 6th run finished in 19.9 min with the restart waiting.
- **Old runs kept running after a restart.** KillMode=process leaves the old server's lane runs alive, so the resumed request
  ran its test twice at once. Stopped at start (`6c95a30`). That first version picked groups by cwd and could stop a shell that had
  entered a lane worktree. Now only groups the lane recorded at spawn are stopped: same leader start time, still group leader,
  started by another server (`<state>/integration/runs`, `b2c4a49`).
- **VPT docs requests were never fast.** `fastPaths` counted VERSION.txt (a convention file the lane resolves) as code. It now
  leaves convention files out, as `docsOnlyRange` does (`1799efb`); first live case: feat/app-269-mac (docs + VERSION.txt).
- **A timing test failed at load 30.** "the turn never waits for its own run while queued" now uses a marker, not a 5 s clock (`b2c4a49`).
- **Never again:** an outside script that held restarts by killing `safe-restart.sh` also killed its parent, the tmux server
  (27 sessions, 13:46:58 UTC; ~/CODEBOX_TROUBLESHOOTING.md). Hold a restart with the lane's own bounds, never with an outside killer.

Next, being decided by the manager: a second turn stacked on the served one (design in the session report). Replay of 348 VPT turns
with a CPU gate and 1.3-1.5x slowdown: median 7.1 -> 5.3-5.6 min, p90 24.4 -> 22.6-22.9 min, 14 % of turns stacked.
- **UI review cleanup stopped any matching process.** `stopLeftover` killed every group whose `--out`/`--config` pointed under the
  request's review or worktree paths, including an agent's own vite or gate run by hand there. It now also needs a run record
  (lane: `integration/runs`; the server's own reviewer: `integration/runs-ui`). Limit: if a recorded leader has exited, children
  still running in its group are no longer stopped.

Queued UI review reuse (live since 11-29 10:02 UTC), 19 reviewed VPT turns up to 14:45 UTC: 13 reused (34 min), 6 reviewed again
in the turn (29 min). Each of those 6 had its target move with visual changes after the queued review (1 to 12 merges in between,
during the queue behind int-1a22745da9f414ec2), so reviewing again is correct. Reviewing on the target plus the requests ahead
(as tests do) would save about 15 min on such an afternoon: not built.
