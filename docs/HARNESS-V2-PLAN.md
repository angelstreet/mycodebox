# Harness v2: final plan (2026-11-29)

The owner-readable version is the shared page `/p/harness-v2/` (v11). This file keeps the technical record behind it.
**Status: plan only. Nothing here is built, no setting is changed and nothing is deployed until the owner says "go".**

Labels: **live** = runs today and the records show it · **record-only** = runs, writes what it would do · **probe-only** = tried
on test runs only · **proposed** = this plan, not built. Inputs: [HARNESS.md](HARNESS.md) (as-is map, 2026-11-28), code at
`3b457ae` (mycodebox) and `f281ee9010` (VirtualPyTest), state records read on 2026-11-29.

## 0. Two things called "v2"

- **Task engine V2** (October, `orchestration/`): task contract, goal loop, shadow router; loaded only behind `GHOSTY_V2`
  (`server.js` `V2_ON`). Idle since 2026-10-14 (3 tasks). **record-only**. Proposed: mark "retired, code kept".
  Two parts of that programme now run on their own: the integration lane (round 13) and the central lease service (round 10). **live**
- **Harness v2** (this file): a redesign of how sessions, the manager and the lane work together. It does not restart the engine.

## 1. Pipeline: today and target

| Step | Today | Target |
|---|---|---|
| Request | dashboard or manager **live** | gets a task id (request, Done-when, owner, deployed version, proof) **proposed** |
| Owner | the session; `started_by` unknown for 1,705 of 2,825 starts; fallback `manager-children.jsonl` **live** | one owner per task id; owner changes written on the task **proposed** |
| Implementation | one agent, one worktree, one branch (`cbsession`, `shared-checkout-guard.js`) **live** | unchanged |
| Checks | rule check, diff-selected tests, UI review **live**; no model reads the code | required lane tests kept; code review as a measured trial on risky paths **proposed** |
| Integration | one request per repo; `queueOrder`: approved commit, passed over 3 times, fast/inTarget, FIFO **live** | priority + ageing, `--after` dependencies **proposed** |
| Deployment | only from explicit `--deploy` (bare = `full` for VirtualPyTest) **live** | scope from changed files **proposed** |
| Proof | done-check, goal-check, health URL, unit start times, `deploy-live.js` pending/live **live**; running sha not compared | live version = merged commit, then the cheapest check that proves the goal; proof kept under the task id **proposed** |

Failed check: before merge, the request returns to its session (`integration-notify.js`) **live**; after deploy,
`returned_after_deploy` leaves the change live with no named repairer **live** → target: the task reopens with its owner and
ends `repaired` or `rolled back` **proposed**. Owner question: Opus check, `manager-owner-asks.jsonl`, push **live**.

**Target pipeline: five stages (owner 2026-11-29).** Dev (the session) → review of the branch commit (separate reviewer worker,
never blocks the lane) → integrate (the lane: merge, fast tests, push, about 1 min) → deploy (deploy runner) → end-to-end test on
the live dev version by a separate tester worker that reopens the task on a missed "Done when" line. Table, rules, what is live
and the switches: [INTEGRATION-LANE "Target: five stages"](v2/INTEGRATION-LANE.md#target-five-stages-owner-2026-11-29). **target**

## 2. Several agents

- Overlap: `overlap-guard.js`, path level, every minute, never blocks **live**. Manager rule: older or wider task owns the area.
  Function-level detection only if the weekly review shows path-level misses real clashes **proposed**.
- Dependencies: none today (only `afterId`, same branch). Proposed `integrate request --after <task|branch>`.
- Conflicts: early `git merge-tree` return **live**; the requesting session fixes its branch; the other keeps working.
  A returned request with no session (example: `session:null`) goes to the manager **proposed**.
- GitHub PRs: the lane never opens or reads them. VirtualPyTest: 3 owner-merged PRs in 30 days, the rest dependabot.
  mycodebox: none since 2026-10-18. Cloud `claude/*` branches: `needs_approval` at the exact commit **live**, unused since.
  Proposed: PRs only for outside contributors and dependency bumps; review is a lane step, not a second queue.

## 3. Priority, deploy, restart

| Kind | Worker first | Integrates first | Yields to a deploy? |
|---|---|---|---|
| Urgent bug | 1 (one slot above the cap) | 1 | never; interrupts all that is not priority |
| Required check | 2 | 2 | interrupted unless on a P0 lease; then ≤ 10 min **proposed** |
| Normal bug | 3 | 3 | interrupts all that is not priority |
| Feature | 4 | 4 (docs/tests fast lane before it, **live**) | interrupts all that is not priority, at once |
| Periodic background | scheduled | – | always interrupted at once, note on its lease; no relaunch logic **proposed** |
| Stream walls | – | – | lowest: no lease, any request takes the device (merged 2026-11-29, live after its migration) |

All rows **proposed** except where marked. Priority: set by the manager at task start from kind and the owner's words;
the owner may change it; a session cannot raise its own; ties FIFO; one level up per hour waited; `passedOver` persisted
(today in memory, reset on a lane restart).

Owner rule (2026-11-29, "interrupt, do not wait"): a merge, push, deploy or restart for a fix or feature never waits on
anything that is not priority (a wall, a scheduled run, a script). Priority = a person's Take Control or a P0 lease (≤ 10 min,
then go ahead). Everything else is aborted at once with a note on its lease ("interrupted by deploy <id> for <task>"), so its
holder sees the impact; no stop/relaunch orchestration. Today vs target:
- Server/full deploy waits ≤ 10 min for `vpt-lease run` leases, never for `deployment:*` (`deploy-runner.js`) **live**.
- Host deploy: `skip_leased` sync, restart deferred to a catch-up; P3 yields outside 21:00–03:00 UTC, waits inside it
  (catch-up on a lab host waited 119.5 min, 2026-11-28/29) **live** → no time window, no catch-up: abort, restart, lease note **proposed**.
- Yielded run: `skipped`, retried every 5 min up to 3 h (`deployment_scheduler.py`) **live** → the lease note is the record;
  the holder relaunches if it cares, a scheduled run runs at its next turn, a script is just aborted **proposed**.
- Take Control: in-memory `manual_control` lock, not read by `update_core.sh`, lost on restart → **not protected**.
  Proposed: Take Control holds a priority lease (≤ 10 min wait, warning shown).
- Non-repeatable proof run: protected only on a P0 lease (≤ 10 min, then the deploy goes ahead and the lease says so) **proposed**.
- Required lane tests: kept.
- Lease what you touch (owner example 2026-11-29): a full deploy held `vpt-windows/*` (≤ 38 min) while an agent waited to restart
  the display adapter and run GPU capture tests; the deploy touches that host for about 30 s (rsync + `vpt-host` task restart).
  Today a lease names a purpose, a kind, a mode and `--shared` **live**; a rolling host deploy releases each host when it is done
  (`release-hosts`) **live**; a full deploy holds every host until it ends **live**. Proposed: (a) a full deploy takes a host only
  for its own step and releases it when done, like a rolling one; (b) a lease names what it touches (units it restarts, devices,
  drivers), and two leases on one host share it when those sets do not overlap (deploy: `vpt-host` + changed units; adapter
  restart: the GPU driver), else the second waits as today; unknown = exclusive.

Owner example (2026-11-29): a one-line VirtualPyTest frontend fix (no server/host impact) queued 9th, about 5 min of UI review
then behind 8 serial merges, about 8 min in all. Today one FIFO queue for all kinds **live**. Proposed: frontend-only changes batch
with the docs/tests fast lane, UI review runs while queued, never behind a server or host deploy; target request to live < 5 min.
Second owner example (2026-11-29): a docs-only VirtualPyTest branch from the Mac waited 20+ min behind one request whose
merge tests ran 26 min (one request at a time per repo; 14 queued). Proposed: docs/tests-only branches merge between runs,
within 1 min, never behind a running test.
Big alone, small blends (owner 2026-11-29: "a big task needs to be tested and merged separately, but some small fix, docs, bug
could blend in"). Today every request is one serial turn, docs and one-line fixes included **live**. Target:
- Big (a feature, a change across scopes, a migration, or more than about 50 changed code lines): its own turn, its own test
  run, its own deploy; a failure is its own. Nothing code blends into it.
- Docs (`.md` only): never wait for a turn. They merge beside a running turn in a second clone, and a turn whose push is beaten
  by docs its test never opened (recorded at run time, `scripts/doc-reads.py`) pushes without testing again; a doc the test
  opens or a folder it lists means a new test as today. **Built, in review** (docs side lane, VirtualPyTest only; mycodebox
  deploys itself, so it stays in the queue).
- Small fix (one scope, no migration, up to about 50 changed code lines): may share one test run with other small fixes queued
  at the same time (a batch of at most 5, never with a big one); a failing batch is split in halves until the failing fix is
  found and returned alone, the others merge. **Proposed, not built.** Cost: a failing batch takes about log2(N) more runs;
  a fix that passes alone but breaks with another is returned and must be requested again.
Deploy once (owner 2026-11-29: "5 fixes: merge them one after another, then deploy once"). Today merges stay serial (each fix is
tested on main with the previous ones in; a failing one is returned alone) **live**; each push asks for its own deploy, and queued
deploys combine only at the same commit; a host deploy whose hosts a newer queued host deploy covers is cancelled **live**.
Proposed: the same rule for server and frontend deploys (a queued deploy whose commit a newer queued one of a covering scope
contains is cancelled, its integration says "deployed with <newer id>"), so N merges in a row deploy once at the newest commit.
Cost: one failed live check then covers N merges, so it reopens every task in the batch (step 3) and a rollback undoes all of
them. Measured 2026-11-29 (node1-vpt): 24 server/frontend/full requests, 23 ran, 81 min in all (median 2.3 min, queue wait 19 min
in all, max 7); none had a newer covering request queued when it started, so the rule would have saved 0 min that day. Worth it
only once frontend batching (above) makes merges outrun deploys; not built.

Scope from changed files (proposed; explicit `--deploy` may only widen):

| Paths | Scope | Restarts |
|---|---|---|
| docs, tests only | none | nothing (fast lane, **live**) |
| VirtualPyTest `frontend/` | frontend | `vpt-frontend-prod` |
| VirtualPyTest `backend_server/` | server | `vpt-server` (+ heatmap, discard units if active) |
| VirtualPyTest `backend_host/` | host | `vpt-host` + aux units where `HOST_CODE_PATHS` hash changed |
| VirtualPyTest `shared/` | server + host | both |
| mixed | union (not `full`) | only those |
| mycodebox `public/` only | none | nothing (served from disk per request) |
| mycodebox server code | dashboard | `ghosty-sessions`, then `ghosty-usage` via `safe-restart.sh` (coalesced, **live**) |

Healthy: today `/server/health` 200 + fresh unit start times (`verify_host_units_fresh`) **live**; `restart-check.js`
114 entries, 14 failed, no retry recorded. Proposed: health returns the running commit; deploy done only when it matches.
Lane free: VirtualPyTest at the push (`afterPush` tail: CI, deploy, live UI review) **live**; mycodebox after the restart is launched **live**.

Acceptance scenario (VirtualPyTest; feature A frontend+server, urgent bug B in `backend_host/` for one lab host, nightly run on that host):
B integrates first (today: FIFO); A integrates right after B's push; A restarts frontend + server, B restarts vpt-host + aux on that
host; the nightly run is aborted at once with a lease note and runs at its next turn; proof = the host reports the merged commit, then B's failure
replayed passes. Same function: overlap note within a minute, B first, A rebases or is returned early. Unrelated host: untouched.
Records: `requests.jsonl` (seq, priority, steps), `deploys/<id>.log`, lease journal (`yield`, `reason`),
`deployment_executions.skip_reason`, `overlap-guard.jsonl`, task record (proposed).

## 4. Rollout order (after the owner's go)

| # | Step | Files | Needs | Acceptance | Way back |
|---|---|---|---|---|---|
| 0 | Baseline per repo (**live** 2026-11-29) | `scripts/harness-baseline.js` → `<state>/harness-v2/baseline-<repo>-<date>.json` | – | one saved file per repo | – |
| 1 | Task id (**live** 2026-11-29: `tasks.js`, `<state>/tasks.jsonl`, `scripts/task.js`; found-bug link comes with step 3) | `goals.json` → task records, `integrate`, lane, goal gate | 0 | one id across session, request, proof | switch off |
| 2 | Live version check (**built** 2026-11-29: `REVISION` + `running_commit`, `live-version.js`, restart-check commit rule) | VPT health routes, `update_core.sh`, `restart-check.js`, `deploy-live.js` | 1 | deploy left on old code returns itself | record-only switch |
| 3 | Failed fix stays owned (**built** 2026-11-29: `tasks.reopen`, goal gate `reopenedOf`; the found-bug `reopened` state is not built yet) | `integration-lane.js`, found-bugs | 1 | forced live failure reopens the task, wakes owner once | switch |
| 4 | Interrupt, do not wait: abort non-priority at any hour, lease note; Take Control priority lease | `lease-service.js`, `deployment_scheduler.py`, device control | 2 | scenario on a test host: 0 min waited, lease shows the interruption | restore today's yield rules by setting |
| 5 | Priority, ageing, `--after`, scope from files | `integration-lane.js` `queueOrder`, `session-cap.js` | 1 | replay last week: urgent first, none waits > 2 h; scope matches 50 merges | FIFO by setting |
| 6 | Owner answer delivered once; phone summary | `owner-asks.js`, `pending-wakes.js`, `push.js` | 1 | next real question: one push, one delivery | old path |
| 7 | Trials: code review, handoff, weekly review | lane review step, `cbsession` | 1–6 | section 7 | record-only |
| 8 | Integration time visible (owner 2026-11-29: "the integrations time statistics should be shown somewhere to see if our min max average integration is good") | `GET /api/integration/stats`, Integration view | 0 | per repo, last 24 h and 7 days: count, merged share, queue wait / lane work / total as min, median, average, 90 %, max, on the dashboard | hide the block |
| 9 | Suggestions handled, not piled (owner 2026-11-29: "we create tons of suggestions but we don't do the ones that make sense or just ignore the ones that don't") | `suggestions.js`, `suggestion-triage.js`, manager | 1 | every approved item has a builder (session or task) or a recorded drop reason; an item of a closed session no longer waits on the owner; the open count is shown and falls | record-only |
| 10 | Install impact declared, checked before restart (owner 2026-11-29: "anything that will impact rollout, database, env configuration, services, if an agent edits something impacting the install"; manager go: design only) | `integration-lane.js` (evaluate), release notes, `update_core.sh`, `deploy-live.js` | 2 | see "Install impact" below | record-only |

First demonstration (after step 3): one real small bug per repo, with one task id end to end and one deliberately failing
post-deploy check returned to the same owner, fixed and verified on the live version.

Measured 2026-11-29 for step 9 (`/api/suggestions`): 48 items wait on the owner (25 sessions, 34 of them from closed sessions);
177 approved, 5 marked built, 147 of the approved from sessions already closed; 17 recent triage calls ended in an error. The
gap is after the answer: nothing carries an approved item to built, and nothing closes an item when its session ends.

### Install impact (step 10, design only, 2026-11-29)

Today the release note and the bug process are rules with checks; install impact is neither. An agent can add a `.env` key, a
database migration, a systemd unit, a dependency or an install step, get merged and deployed, and the break shows only when a host,
a fresh install or a client box picks it up. The pieces that exist: migrations are on the hard floor with the additive exception
(2026-10-21, lab migrations routine 2026-10-18); units and sudoers are on the floor; mycodebox `docs/INSTALL.md` and the VPT
`.env.example` files are the references, but no rule says to update them and nothing checks that a host has what the code needs.

Design (nothing built, no rule changed until the owner's go on the build):

1. **Detect from the diff, not the label.** The lane's evaluate step classifies changed paths per repo: migrations
   (`setup/db/migrations/`), settings (`*.env.example`, a new `os.getenv` / `process.env` name), services (unit files, `update_core.sh`,
   install scripts), dependencies (`package.json`, `requirements*.txt`), proxy (`infra/proxy/`). The class list lives in the repo config.
2. **Declare it.** A change with install impact carries an `Install impact:` line in its release-note entry: what a new install does
   and what an update does. A missing line returns the request, like a missing release note.
3. **Docs ship with it.** The same change updates the install runbook, the update script and, when a customer box needs it, a client
   patch (`patch/`). A missing one returns the request with the file it expects.
4. **Check before the restart.** The deploy applies pending additive migrations per environment, in order, and checks each host has
   every settings name the new code reads (names only, never values). A miss stops that host before its restart, keeps the old code
   running and reopens the task (step 3's path). A destructive or rewriting migration stays on the hard floor.
5. **Record-only first.** One week the lane only records what it would have returned; the owner sees the count before it enforces.

Done when (each checked by something other than the builder):

1. Replaying last week's merges in both repos, the classifier names every merge that touched a migration, a settings name, a unit,
   a dependency or an install script (a list compared by hand against the diffs: 0 missed).
2. A test request that adds a settings name with no `.env.example` line and no `Install impact:` note is returned by the lane with
   both reasons (request id).
3. A test deploy whose new code reads a settings name missing on one lab host stops that host before its restart, the old code keeps
   running there, and the task reopens once (`integrate status`, `tasks.jsonl`).
4. An additive migration merged on a branch is applied on each lab database before the code that uses it restarts (deploy log per env).
5. The record-only week's report (would-return count per repo and class) is published as a page before enforcement is switched on.

## 5. Checks, bugs, phone

Cheapest proving check: docs = read + links; backend = replay the original failure on the live version; browser UI = headless
on the live page; device = the result on the device (not "Sent"); deploy = live version = merged commit + health.
Independent reviewer: trial on lane, auth, deploy and money paths. In-scope bug stays with its finder to live verification.
Unrelated urgent bug while the bug drain is dry (120/120 dry runs): the manager names a session. Failed fix already live:
the task reopens with its owner (repair or `revertOf`, never used yet). Owner answers: today `send-verify.js` retries Enter,
no exactly-once; proposed: keyed delivery like `pending-wakes.js`. Summary check: `done-check.js` `summaryCheck` is live by
default since 2026-11-29 (owner), as AGENTS.md says.

## 6. Providers and machines

codebox: Claude, Codex, MiniMax **live**. Own VM: MiniMax set up, never ran (login missing). Anthropic cloud: Claude
**probe-only**; per its docs it counts toward the plan's usage limits with no separate VM charge, about 4 vCPU,
16 GB RAM, 30 GB disk per session, no duration or concurrency limit documented (code-only: no tailnet, lab or device). Mac: Claude **live** (owner-started). Limits: Claude account swap and resume in the same conversation **live**;
MiniMax Enter after reset **live**; Codex alert only; cloud unknown. No cost rule (owner 2026-11-29): a place is used only if it adds no charge
beyond the subscriptions already paid; one that costs extra is dropped, not trialled. Handoff trial: worker 2 gets task id, branch, passed checks,
next action; pass = lands without rerunning passed checks, under a third of worker 1's tokens.

## 7. Measurement

Baseline 22–28 Nov in the addendum page; the saved per-repo baseline is `node scripts/harness-baseline.js --repo <repo>`
(14 days, queued requests count their wait until now; the 2026-11-29 files are the reference). Unknown today, with the missing event: request to verified (task created / verified),
deploy wait by cause (deploy waited + cause), minutes a ready deploy waited on background work, target 0 (same), interrupted
runs (lease interrupted by deploy id for task), bugs reopened (bug reopened / verified), tokens per verified task (task verified).
Weekly: the manager compares similar tasks, gives sample sizes, records keep / undo / continue per trial, names a worker for an
approved fix and checks it at the next review. Gaps today: no weekly report, manager daily reports stop 2026-11-19, and
`ghosty-daily-checks.service` timed out on 2026-11-29.

## Decisions reserved for the owner

1. Go for steps 0–3, then the two demonstrations.
2. Answered 2026-11-29: interrupt, do not wait (section 3).
3. Answered 2026-11-29: nothing may cost money; free places only (section 6).
