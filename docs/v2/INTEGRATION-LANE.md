# The integration lane (round 13, owner 2026-10-18)

Owner: "Integration is more urgent: we need to finalize and test it, then integrate it on all sessions; this is where I
see agents collapsing the most." First V2 goal (OWNER_DECISIONS §19): the owner never answers about leases or deployments.

## Problem

Every session develops, tests, merges into `main`, pushes and deploys by itself. Several do it at once: merges race,
`VERSION.txt` conflicts, pushes cancel each other's CI, deploys queue behind leases with nobody watching, and sessions
stop to ask the owner. V2 already defines the roles that fix this (developer, tester, integration; `orchestration/roles.js`)
and an integration controller (`orchestration/integration-controller.js`), but only for the opt-in V2 task engine.

## Design

One **integration lane per repository**, run by the mycodebox server, fed by every session.

1. **Sessions are developers.** A session commits on its own branch, pushes the branch, and hands off:
   `integrate request <branch> [--repo <name>] [--deploy frontend|server|host|full] [--note ...]`. It prints a request id.
   Before queueing, the script compares a local `<branch>` with origin's: unpushed commits, or a branch origin does not have, are refused (`--no-push-check` / `INTEGRATE_NO_PUSH_CHECK=1` skips it; 2026-11-13). A branch already on the target is reported as "nothing new: … no commit of yours was merged", never as a merge.
   The session ends its turn with `STATUS: waiting: integration <id>` (or keeps working on something else). A new commit on the
   same branch is pushed and requested at once, without waiting (see "Coalescing" below). An external (Mac / cloud) request wakes
   no Mac or cloud session: the CLI says so and where the result is read. It never
   merges into the target, pushes the target or runs the deploy script itself.
2. **The lane integrates, one request at a time per repo**, in its own clone (never a session's checkout):
   fetch -> merge evaluation floor (round 7: clean or convention-only conflicts, nothing sensitive) -> merge the branch
   into the current remote target in a fresh worktree (convention files such as `VERSION.txt` resolved by the repo's
   rule and restamped with a fresh build number, so the merge never reuses the target's build number) -> run the repo's
   test command itself (the lane is the independent tester) -> push the target with a
   compare-and-swap (the target moved: re-merge from the new target, never force) -> wait for remote CI on that exact
   commit (when the repo has CI) -> when the request asked for a deploy and CI is green: queue the deploy (approved) and
   wait for it. Same-scope deploys coalesce in the deploy queue.
   A request may instead ride the deploy of a later request of the same repo with a covering scope, but only when the
   commit that deploy built contains this request's merge (`deployed.sha`, git ancestry): a later request that skipped
   the settle window can merge and deploy before this merge lands, and riding it reported a branch deployed that was not
   (bug-07b4057a). Not contained, or unknown: the request deploys itself.
   A CI run CANCELLED because a newer commit landed on the target is not a red: the lane reports `merged_ci_superseded`
   (the newer tip carries the CI), tells the session "nothing to fix, do not branch again", and holds the deploy until
   the newer tip's CI is green.
3. **The session is told the outcome.** Merged at `<sha>`, deployed `<version>`; or the exact reason it was returned
   (merge conflict outside convention files, red tests with the failing output tail, red CI, deploy failed) so the
   session fixes it on its branch and requests again. A codebox session gets one line through the guarded send when it
   is stopped. A queued request that cannot merge, or can only come back for a manager's
   approval, is returned at once, without waiting for its turn ([REFERENCE](../REFERENCE.md), "Early conflict return", "Early approval ask"); any session can block on one `integrate wait <id>` (run it with `run_in_background`: it long-polls the server, which answers on the state change, and it holds until the lane has no work left for the request, so a deployed request whose test after the deploy has not run yet is not final for the waiter; never poll `integrate status` in a loop, each poll is a model call); the manager's own-job watcher wakes a session whose
   STATUS names the request id. Anything ambiguous goes to the manager, never to the owner.
4. **Visible.** An Integration view (queue per repo, the current step, recent results, links to commits and deploys), a
   feed notice per result, and the manager journal.

## Configuration

`<state>/integration.json`, per repository: the lane's own clone path, remote, target branch, test command (null: CI
only), whether CI gates the deploy, the deploy env and the default scope, convention files. Requests name a repository
by its key; a session's checkout is recognised from its `origin` URL.

## What it reuses

The lane is its own module (`integration-lane.js`) with its own durable request log, git steps, compare-and-swap push and CI
wait. From the V2 engine it imports only the merge evaluation floor (`merge-policy.js`) and the usage attribution window
(`usage-window.js`); it also uses the deploy queue on the central lease service and the own-job wake (`own-jobs.js`).
`orchestration/integration-controller.js`, `integration-queue.js`, `ci-gates.js` and `delivery.js` belong to the opt-in V2
task engine and are not used by the lane. The owner's per-merge approval of the V2 controller is replaced by the merge
evaluation (OWNER_DECISIONS §14, §19). The request's `review` field is that evaluation (the merge floor, or the merge
decision's source), not an independent reviewer.

## Rollout

1. Build, review once (state and security are touched), test on a throwaway repository end to end.
2. Configure the real repositories; run the lane next to the old habit for one hour (sessions may use it; nothing forces
   it), watch the results.
3. Switch every session: AGENTS.md, the cbsession handover prompt and the deploy skill say "hand off to the lane"; the
   manager announces it to running sessions; `update_core.sh` started by hand while busy queues a deploy instead of
   failing.

## Interface as built (round 13, lane core)

`<state>/integration.json`:

```json
{ "repos": { "env-a": { "clone": "/abs/path/of/the/lane/clone", "remote": "origin", "target": "main",
  "test": "npm test", "testTimeoutMin": 30, "ci": "github", "ciTimeoutMin": 60,
  "deploy": { "env": "env-a", "defaultScope": "server" }, "conventions": ["VERSION.txt"], "conventionResolver": "take-target" } } }
```

When the merged tree has a `package-lock.json` and a test command is set, the lane runs `npm ci --no-audit --no-fund`
first (step `install`). Commands run with an allowlisted environment (PATH, HOME, locale, TMPDIR, `NODE_*`, CI and a
temp `GHOSTY_STATE_DIR`), never the service's own keys and tokens.

**The website repo** (`website`, 2026-11-11): `target: "master"`, `deploy: null` (Vercel deploys from `master`), `test: "python3 -m pytest tests -q"`, `conventions: []`. The entry is `config/integration-repos/website.json`; see REFERENCE "Integration lane".

**The mycodebox repo** (`mycodebox`, owner 2026-12-03: remove post-deploy checks): `test: null` and `testAfter: null`. The lane merges and deploys without automatic post-deploy tests or browser reviews. Agents run focused tests before shipping. The entry is `config/integration-repos/mycodebox.json`; see REFERENCE "Integration lane".

**The voicebox repo** (`voicebox`, 2026-12-07): `target: "main"`, `deploy: null` (prod is pm2 via the repo's `scripts/ship.sh`, by hand), its own tests (frontend `npm test`, backend `pytest` and the route script), `conventions: []`. The entry is `config/integration-repos/voicebox.json`; see REFERENCE "Integration lane".

Historical behavior before post-deploy checks were removed from mycodebox: the check after the deploy decided with the repo's own policy (`sensitivePath` / `laneControlPath` in `merge-policy.js`, plus `server.js`, `package.json` and `package-lock.json`): a **critical** change (authentication, a database, a deploy, the infrastructure, the lane's own rules, the dependencies, the service core) runs the changed-only suite as before; a **normal** change runs `scripts/lane_browser_check.py`, a headless browser on the live dashboard with one screenshot per view the change touches and every write blocked by `scripts/live_check.py`. Measured on 2026-12-03: the whole changed-only suite took 6.3 min from live to the result (median over 6 merges, 154 of 639 test files), while the browser check takes about 10 s for the views a change touches. The session waits for that result, so the wait the owner saw was the suite, not the merge (the merge, the push and the deploy took 12 to 50 s).

**The virtualpytest repo runs the repo's own bug-id check as its lane test** (`bash scripts/docs/check_bug_ids.sh &&
bash -n .githooks/pre-push`). It used to be a no-op, and that is how a duplicate bug number reached `main` three times
in one day (2026-10-26): the check reads the working tree, so each session saw its own number as free and the clash
only existed in the MERGED tree, where the check could finally see it - after the merge, with `main` red for everyone
until somebody renumbered a file. The lane now sees the merged tree before it pushes, so a clash is returned to the
branch that caused it. The repository also refuses such a push in the first place
(`scripts/docs/bug_id_gate.sh`, wired into `.githooks/pre-push`, BUG-0939): it compares the numbers the push adds with
the numbers `origin/main` already carries. The two together close the gap from both ends, and the lane test is the one
that still holds when a session pushes straight to `main` without the hook.

**Self deploy** (the mycodebox repo itself): `"deploy": { "kind": "self", "liveCheckout": "~/ghosty-sessions",
"restartWaitMin": 10 }`. Every merge (no `--deploy` needed; a re-request of a branch already on the target is not redeployed unless `--deploy` is explicit) is followed by: `node --check server.js` on the merge before
the push (step `precheck`; a failure returns the request); then in the live checkout: refuse when tracked files have
uncommitted changes (untracked files are fine) or the checkout is not on the target; `git fetch` then `git merge --ff-only <tested merge sha>` (never whatever the target is now; refused when the target no longer contains the sha or the live checkout cannot fast-forward to it); `npm ci` when `package-lock.json` changed; `node --check server.js` (a failure is reported, the
service is not restarted); then `scripts/safe-restart.sh --wait <restartWaitMin>` (it restarts `ghosty-sessions`, then try-restarts the usage tailer `ghosty-usage`). The lane runs inside the service it
restarts and the unit sets `NoNewPrivileges`, so the script is launched with `tmux run-shell -b` (the tmux server is
outside the unit) and its output and exit code land in `<state>/integration/restart/<id>.{log,exit}`. The restart is
the last step: the request is first persisted done (`deployed`, "deployed live ghosty at <sha> (was <sha>), restart
scheduled via safe-restart"), the result event and the session notice go out, and only then is the script launched, so
the lane's own restart can neither lose nor re-run the request. A launch failure is recorded as `restartError` and
raised as a manager item; the outcome stays `deployed`.
Live check (token audit 2026-11-28): "deployed" means merged and pulled, not yet running. Once the request's safe-restart waiter has written `<id>.exit` (for a coalesced request, its `restartWaiter`'s), the dashboard's `restart-check.js` (first tick 60 s after start, then every 2 min; self-deploys of the last 24 h) checks that every unit running the changed code started after `restartAt`: `ghosty-sessions` always, plus `ghosty-usage` when the range touches the tailer's paths (`usage/`, `scorecard.js`, `session-history.js`, `claude-accounts.js`). A unit not installed on the box is skipped. A non-zero exit or a unit started before `restartAt` raises one high manager item `integration:<id>:not-live` naming the units and the restart log; each request is checked once (`$GHOSTY_STATE_DIR/integration/restart-check.json`, pruned after 48 h). A waiter whose `<id>.exit` is older than the dashboard process finished before the check was running, so the request is never logged live. If every installed unit it needs started after `restartAt`, it is recorded `unwatched` (`ok: null`) with no item. If one is still older (a later dashboard restart does not restart `ghosty-usage`), it is recorded `ok: false, unwatched: true` and raises the usual `not-live` item, with no restart retry; the exit code, running commit and drill are not judged.
Retry (2026-11-29): when a waiter exits non-zero and a unit is still on old code (the server stayed busy past `restartWaitMin`, or the deploy state was unreadable), the check first calls the lane's `retryRestart(id)` and raises no item yet. It launches one new guarded waiter (`<id>.retry<n>.{log,exit,pid}`), at most 3 per chain; every request a failed waiter left behind joins it and shares the count, and a waiter already pending is joined instead of a second launch. It waits while another self deploy of the repo is running, and refuses when the live checkout holds a sha that failed `npm ci` or `node --check`. When it refuses or the 3 retries are used up, the manager item is raised and its title says why. The record shows `selfDeploy.restartRetries` and `retryAt`; `restartAt` stays, so "started after the merge's restart was scheduled" still means live.
One waiter at a time: the launch writes the waiter shell's pid to `<id>.pid`. If a safe-restart this lane launched is still waiting (no `<id>.exit`, process alive and still a safe-restart shell; a stale entry never blocks), a later self deploy does the pull and checks but launches nothing: the request records `selfDeploy.restart: 'coalesced'` and `restartWaiter: <id of the request whose waiter runs>`, and the notice says "restart pending (coalesced with <id>)". The pending waiter restarts into whatever the live checkout holds then, so the latest pulled sha goes live. The state is read from the persisted requests, so a lane restart keeps it.
`selfDeploy.outcome` says which: `deployed`, `deploy_refused`, `install_failed`, `check_failed`, `restart_refused`,
`restart_failed`, `deploy_failed`. Nothing is ever reset; once the checkout moved, the result carries a `rollback` line: `git -C <live> checkout --detach <prev sha> && scripts/safe-restart.sh`, then `git revert -m 1 <merge>` on the target through the lane (never `reset --hard`; the next self-deploy refuses until the live checkout is back on the target branch).

Files: `integration-lane.js` (queue, steps, restart), `integration-routes.js` (HTTP), `scripts/integrate` (CLI). The queue is
`<state>/integration/requests.jsonl` (append-only, format in `integration-log.js`: a full request on its first save by a lane process and on every change of state, else only the changes, `{of, set, del, steps}`; read it with `readRequests`, never "last line per id", and never cut its head. Code older than this format skips change lines and shows each request as of its last full line, so after a rollback check requests that were open). A client token for the Mac:
`node scripts/lease-token.js add <name> --integrate`. A request's states: `queued`, `running`, then one final state
(`merged`, `deployed`, `returned`, `returned_after_deploy`, `merged_ci_red`, `merged_ci_superseded`, `deploy_failed`, `cancelled`). `notify(request, event)` fires on every
transition; `event.kind` is `queued | running | step | resumed | state | coalesced | final`, `event.final` is true on a final state.

**Coalescing and the settle window** (2026-10-20). Since 2026-11-28 the window applies only where it can save a CI run (end of this block). One branch merged three times in three minutes, restarting the target CI each
time, so a request for a repo + branch + target whose request is still `queued` updates that entry instead of adding a second one:
same id and queue position, the newest tip, the notes appended, the widest `--deploy` scope, the newest `--approved-by` /
`--migration-applied`, and a restarted settle window (`coalesced` counter, `event.kind: 'coalesced'`). The queued entry keeps its task:
a different `--task` is returned as `ignoredTask` and `integrate request` prints it with the way to file under it (cancel, request
again; 2026-11-30, client scripts v21). A request whose predecessor
is `running` is queued as a second entry and marked `afterId`; the lane is serial per repo, so it starts only after that one ends.
A queued request is picked once it has sat unchanged for `settleMs` (top level in `integration.json`, or per repo; default 60 s,
0 disables). The request records `settleUntil` (ISO); a coalesce pushes it back. With no `settleMs` configured the window is cleared at once where a push to the target starts no workflow and the lane waits for no CI (2026-11-28, [REFERENCE](../REFERENCE.md)).

## Target: five stages (owner 2026-11-29)

Owner: "we are mixing integrating, deploying and testing"; "we cannot block 40 min before the next"; "the testers must not be
the one delivering code nor code review nor integrating". Measured on 2026-11-29 (virtualpytest, `scripts/lane-time.mjs`):
232 merges, lane time (turn start to push) median 0.7 min, but the 52 with a UI review had a median of 6.3 min and up to
85 min (`int-1a2292ba3566daaa1`: 8 restarts, 55 min in the turn, the review re-run each time main moved).
(A request resumed after a restart counts from its last turn: the cut turn ran on the old process.) With
`uiReviewInTurn: 'never'` live from 23:12Z, the first 15 virtualpytest merges (to 2026-11-30 00:54Z): median 0.6 min, p90 1.1, max 2.4; the 3 with a UI review 0.8 min.
The first 20 (to 2026-11-30 06:07Z): median 0.51 min, p90 1.5, max 2.4; the 4 with a UI review 0.9 min. Target "median under 2 min over 20" met.
The day before (11-29, whole day, same script): n=254, median 0.66, p90 6.1, UI subset n=56 median 5.6 min.

Main is the dev environment. Nothing slow waits in front of the merge. A break is detected, has a named owner, and is fixed
forward or reverted.

| # | Stage | Who | Blocks | On failure | Live today |
|---|---|---|---|---|---|
| 1 | Dev: code, own unit tests, push | the session that owns the task | nobody | - | **live** (`integrate request`) |
| 2 | Review of the branch commit: code review by a different model; UI check of a changed page on a preview of the branch | a separate reviewer worker, starts at the push / request | at most its own branch, never the lane | back to the developer; a new commit gets a new review | UI: **live**: reviewed while queued, the verdict keyed on the branch commit; with `uiReviewInTurn: 'never'` the turn never waits for it and a late fail reopens the task. Code review: **trial** (`code-review-trial.js`, `codeReviewTrial.mode` dry / report): after the push, never blocks; rows in `<state>/code-review/rows.jsonl` measure cost and catches for a week |
| 3 | Integrate: merge onto main, the fast required tests, push | the lane (program, no AI) | the lane, about 1 minute | returned to the developer; main moved = only this step reruns | **live**; with `uiReviewInTurn: 'never'` (per repo; virtualpytest since 2026-11-29 23:12Z) no UI review runs in the turn and main moving never reruns one; `wait` (default) keeps the old in-turn review |
| 4 | Deploy what changed; close merges share one restart | the deploy runner (program, no AI) | nobody | returned to the developer, with rollback | **live** (deploy queue, coalesced deploys, self-deploy restart waiter) |
| 5 | End-to-end test on the live dev version, one check per "Done when" line, with proof, plus any early check that had not finished | a separate tester worker, started after the deploy | nobody | "Done when" line not met: reopen the task with the same developer. Something else broken: `found-bug`. Live dev badly broken: ask for a revert, shipped by the developer or manager through the lane | **live for mycodebox, dry for virtualpytest** (since 2026-11-29 23:32Z; first live reopen 23:34Z): `tester-worker.js` writes one row per due request (`<state>/tester/runs.jsonl`); `testerWorker.mode: live` (limited to `liveRepos` when set) starts the tester, whose `reopen` verdict reopens the task with its developer. `ui-review-live` still returns a request after a frontend deploy until the tester replaces it |

Role separation is a hard rule: the tester never fixes code, reviews, merges or deploys; the developer never does the final
test of its own task; the reviewer never edits the code. A task is "done" only after the tester's pass.

Where each check runs:
- Runs on the branch alone and takes seconds (rule check, floor, touched tests): before the merge, in the lane; the merge waits.
- Runs on the branch alone but takes minutes (UI review on a preview): starts at the push, beside the branch. If the verdict
  is there when the request's turn comes, it counts. If not, the merge goes ahead and the result arrives after; a fail then
  reopens the task. The lane turn never waits for it.
- Needs the integrated version (a real flow across backend, host, device): after the deploy, by the tester.
- Code review by a second model: starts at the push. The merge waits for it only on risky paths (database migrations, auth,
  infra, deploy scripts); elsewhere it reports after the merge. Started as a measured trial, not a gate.

**Reused from the V2 task engine** (`orchestration/roles.js`): the role profiles `developer` (edit + test in its worktree,
never merges), `tester` (read, inspect, test, review; never edits) and `integration` (the only role that merges and pushes);
`mayPerform(role, action)` is the check a worker prompt and the routes use. `orchestration/integration-controller.js` is not
reused: the lane (`integration-lane.js`) already does its job for every session. **Missing** in the engine and built here:
a reviewer worker bound to a branch commit (stage 2), the hand-back of a late verdict to the task (`tasks.reopen`, step 3 of
[HARNESS-V2-PLAN](../HARNESS-V2-PLAN.md)), and a tester worker started by a deploy (stage 5).

Build order (one small branch each): the UI verdict keyed on the branch commit; the UI review out of the lane turn
(`uiReviewInTurn`); the tester worker after the deploy; the code review trial; a faster UI review. Each part updates the
"Live today" column when it ships.

Later (suggestion only, not built): temporary frontend / server environments per branch, on our Proxmox first and in the
cloud when reviews or tests queue for a machine.

## UI review before the merge (2026-11-25)

A repo with `uiReview` gets a step `ui-review` between the tests and the push for every visual diff, and `ui-review-live`
after a frontend deploy (state `returned_after_deploy` on a fail). Since 2026-11-29 a queued visual request is reviewed while
it waits and its turn reuses that verdict when the merge's visual files are the reviewed ones; `ui-review-live` runs after
the request is already final `deployed`. Rules: [REFERENCE](../REFERENCE.md#ui-review-gate-owner-2026-11-25).

## Tests while queued (2026-11-29)

With `testWhileQueued: true` (virtualpytest) a queued request is merged on the target plus the requests ahead of it and its
tests run there at low priority; its turn reuses a green result only when the merged tree is exactly the tested one, else it
tests again. A request ahead that is returned drops the results built on it. Rules: [REFERENCE](../REFERENCE.md) "Tested while queued".

## Only the merge holds the turn (TASK-276 G2, 2026-11-30)

Two repo switches, both restoring the old behaviour when off.

- `uiReviewOffTurn: true`: a visual request whose UI verdict is not ready at its turn is skipped: it stays `queued` with its place (`uiSkips` counts the skips), the next ready request merges. A ready pass means go, a fail means returned; if the merge's visual files differ from the reviewed ones a new review starts while queued, never inline. After `uiReviewMaxSkips` (default 5) skips the request reviews in its turn as before.
- `batchMax` (default 5; 1 = off; always 1 for a self-deploy repo): up to that many settled ready requests (ordinary merges, no UI review needed, no revert, task branch, cloud, side-lane, approval or already-in-target request) merge in one tree with one install, one test and one force-with-lease push. A red test is bisected: the faulty requests are returned (`tests red`), the rest are pushed. Every request keeps its record, steps and final state (`batch.ids`, own `mergeSha`, shared `sha` = the pushed tip), so the "deployed.sha contains the merge" rule holds. Doc-read recording is not done for a batch. A restart mid-batch resumes the members one by one.

## Infra paths and manager approval

The merge floor treats an explicit list as CI/deploy/infra paths (CI configs, Dockerfiles, terraform/ansible/helm/k8s, `scripts/*deploy*`,
`scripts/*restart*`, `update_core*`, `deploy-runner.js`); files under `test/` or `docs/` and `*.md` never count. When that is the floor's only
reason, the request is returned with `outcome: needs_approval` and a manager item (branch, paths, `git diff --stat`) is raised. The manager
resubmits with `integrate request <branch> --approved-by manager`; only the loopback reporter token or a client added with
`lease-token.js add <name> --integrate --manager` may pass it (403 otherwise; with `INTEGRATION_MANAGER_CLIENT_ONLY=1` only the client, since every session can read the reporter token). The approval is stored on the request and in
`merge-decisions.jsonl` and skips only the infra-path reason: secrets, sudoers, systemd units, conflicts and red tests still return it
(a migration is its own rule, below).
Since 2026-11-28 (manager) the ask also brings an Opus read of the diff (summary, risk flags, what to check first; advice only, never an
approval), it is sent again at 5 min then every 15 min while unanswered, and the approved request at the asked commit goes first in the queue
([REFERENCE](../REFERENCE.md), "Queue order, reminders and advice").

**Approval identity** (2026-10-20). A working session approved its own `update_core` change by passing `--approved-by manager`, so the
lane checks the requesting `session` against `manager.json` `managerSessions`: an approval (`--approved-by`, and with it
`--migration-applied`) is honoured **only** when that session is a manager session. Otherwise the request is still queued and
evaluated as if no approval was given — a floor still returns it — the attempt is stored as
`approvalRefused: { by, session, at }`, and the manager gets one event `lane:self-approval:<request id>`
(`<session> passed --approved-by on <branch>`). A coalesce follows the same rule, and repeating the same claim on one request raises
one event only. Without the `managerSessions` lane option (tests, older wiring) every caller keeps the old behaviour.
On the loopback reporter token the session that makes the claim is the tmux session the request comes from (`peer-session.js`: the
process that owns the connection, followed up to its pane), not the `session` field of the request; a request whose session cannot be
identified carries no approval. An approval covers the commit that was returned for approval (`approvedSha`, shown in the manager
item as "covers commit <sha>"): when the branch tip is a different commit at processing time the approval is dropped
(`approvalStale`), the request is evaluated without it and returned again with the new diff.

**A plain repeat keeps a manager approval** (2026-11-30; it used to drop it and the request came back for approval). While the
request is queued, a repeat with no `--approved-by` and no `--migration-applied`, from any session, keeps `approvedBy`,
`approvedSha` and the migration attestation when all of these hold: the origin tip the repeat read is `approvedSha` (a repeat
that read none drops it), the deploy scope is unchanged, and the note names no retest report it did not name before (the
fingerprint floor takes an approval plus a passing report named in the note). Any other repeat drops it; a claim from a session
that is not a manager drops it too and is stored as `approvalRefused`. A repeat while the approved request is already running
is a new request and carries no approval.

The dashboard's own **merge handoff** (a session's closing line asks for a merge and names no integration id) queues nothing when
the branch already has a queued request: the session is told that id (`merge_handoff_skipped`, `already queued`). Both times on
2026-11-30 it was this handoff, not the session, whose repeat removed the approval. The lane also keeps a manager approval on a
handoff request (`handoff: true`, which reports no tip): the approval stays bound to `approvedSha` and is dropped as stale if
the tip has moved.

**Owner approval on the dashboard** (owner 2026-11-28: "i owner should be able to approve"). The latest request of a branch that was
returned as `needs_approval` (`ownerApprovable` in the API) is listed under "waiting for approval" in the Integration view with its
commit, reason and diff summary, and a two-tap **approve** button. Once the hold has expired to the owner (`needsOwner`) that
section is titled **needs you**. The row stays there, and in `integrate status`, however old the request is and past the
latest-N cutoff. `returned` does not hide it. It leaves when someone answers it or a newer request of the same branch
supersedes it (`ownerApprovable: false`). `POST /api/integration/requests/:id/owner-approve { sha }`
(`lane.ownerApprove`) accepts only that commit, and only while it is still the branch's tip on the remote (409 `approval void`
otherwise). It queues a new request with the same branch, session and deploy scope, `approvedBy: owner`,
`ownerApproval: { sha, request, identity, at }`, journals "approved by owner" and tells the manager. If the tip moves before the
lane processes it, the approval is dropped (`approvalStale`) like any other. A plain repeat of the request keeps it; a repeat with
a claim of its own or another deploy scope does not.
It stands where `--approved-by manager` stands for the approval floors (infra paths, cloud branch, fingerprint floor, which still
needs its retest report), and **waives less**: the UI review still runs. It is the only approval for a destructive migration and
for a critical path (below).

*Who the route lets through:* a same-origin browser request with no token of any kind. Refused (403): every bearer client
(managers included), the reporter token, a request with no browser signal, another origin, a headless browser, a process in a
tmux pane (`peer-session.js`), a local call that no proxy marked as forwarded (so a detached process on the dashboard host, and
also a browser on an SSH tunnel), a call from the dashboard host to its own LAN or tailnet address, and any call whose check cannot
run.
Typing `--approved-by owner` records `<session> citing owner`, never `owner`. **Limit:** the server has no login, so, as for every
owner-only control, a program on another tailnet machine that forges browser headers cannot be told from the owner's browser.
The rule in [CONTRACT](../CONTRACT.md#who-may-do-what-one-rule-text) forbids it; the journal and the manager notice show each use.

## The gate on the gate: the approver's own code (owner 2026-12-05)

The files that decide what needs an approval and who gives it are the *lane-control* kind (`merge-policy.js`
`LANE_CONTROL_FILES['lane-control']`): `merge-policy.js`, `scripts/merge-eval.js`, `scripts/integrate`,
`manager-owned.js`, and — since 2026-12-05 — `integration-lane.js` and `ai-approver.js`, the code of the lane and of
the reviewer that reads the diffs. A change to the approver is therefore read by the AI approver chain before it
merges (`aiGate`): the first pass merges it, approved by `ai-review:<step>` for that commit only, and every
reviewer refusing brings the request to the owner (`lane:ai-review-failed:<id>:<sha>`). Before this, a change to
the approver's own code merged with no review of it at all (`approvedBy: null`).

## Critical paths: the owner's approval or an AI reviewer (owner 2026-12-04, owner 2026-12-05)

A repo can name the files whose fault stops its product for everyone in `scripts/review/critical_paths.txt` (VirtualPyTest: the
FFmpeg capture `run_ffmpeg.sh`, the host update `update_core.sh`, and the script-run path: executors, detached runs, timeouts,
the host and server script routes). A request that changes one of them is held as `needs_approval` (`criticalPaths: [files]`,
reason `needs owner approval: touches critical paths ...`) until it is opened for that exact commit, in one of two ways:

- **the owner's tap** on the dashboard (Integration, owner approval above);
- **an AI reviewer's pass** (owner 2026-12-05, whether or not a manager is up, a cloud branch included): the AI approver chain (Opus, then Sonnet, then Codex,
  MiniMax, OpenCode DeepSeek) reads the diff of the held commit; the first one that passes it queues the branch again, approved by
  `ai-review:<step>` for that commit only. A pass is bound to the commit it read: a push since voids it.
- **The reviewer reads the whole diff** (owner 2026-12-05): the approver's budget is 200 000 characters (the advice read's is
  60 000). A diff that does not fit is cut, and a cut diff fails closed: the reviewer did not read the change, so the verdict is
  void, not a refusal — the commit is read again once the budget has grown (`r.aiReview.cut`). A diff over the budget is not sent
  to the chain at all (no reviewer can pass a cut read): the request carries the diff size and the one action that restores a
  full read — split the branch into smaller ones — and the owner still gets it as the manual fallback.

Not `--approved-by manager`, not an agent's own merge (the free path for infra paths). The owner is not asked before the reviewers
read it: when every reviewer refuses (or none can run, after its three tries), the request comes to the owner with their reasons
(`lane:ai-review-failed:<id>:<sha>`). The owner may still tap approve at any time.

- **The list is read from the target ref**, never from the branch: a branch that empties the list in its own diff is still held.
  A change to the list applies to the merges after it lands. No list on the target: no gate.
- **Format:** the fingerprint list's (`merge-policy.js` `parseCriticalPaths`): one path per line, `dir/` for a folder, `*` for one
  path segment and `**` for any depth, `#` comments. Docs (`isDocFile`) never count.
- **Told once:** with the chain off, the owner gets one item per held commit (`lane:critical-paths:<id>:<sha>`,
  dashboard + push, high priority); the manager gets the ask for information and no reminders (it cannot approve it). With the chain
  on, the owner gets that item only when every reviewer refuses.
- **The session** reads `The lane gets this approval itself ...` (chain on) or `Only the owner approves a change to critical files ...`
  (chain off) and does not request again. A new commit needs a new read or a new tap.
- **Not held:** a revert (`integrate revert`): undoing a bad critical change never waits.
- **Off for a repo:** `criticalGate: false` in its lane config.

To widen or narrow the gate, change the list in the repo; the lane needs no change. Code: `criticalAsk` in
`integration-lane.js`, `criticalTouched` in `merge-policy.js`. Test: `test/lane-critical-paths.test.js`.

## Migrations merge by effect (Q199, owner 2026-10-20; additive migrations are free, owner 2026-10-21)

The migration floor reads the **effect** of a migration, not its path. The lane collects the ADDED lines of each migration file of
the diff (comments and blank lines ignored) and classifies them:

- **Additive**: only `CREATE TABLE`, `CREATE INDEX` and `ALTER TABLE ... ADD COLUMN` (plus the session, policy, grant and RLS
  bookkeeping a real migration carries). A non-SQL migration (alembic `.py`) is additive only when its operations are
  `op.create_table`, `op.create_index` and `op.add_column`; anything else (e.g. `op.drop_column`) is not.
  Anything the lane cannot read (truncated diff, a statement it does not recognise) is **not** additive. Every action of an
  `ALTER TABLE` is classified on its own (one unknown action makes the file not additive), and a file that creates a function
  and also calls it while applying (`CREATE TABLE ... AS`, a view, a column `DEFAULT`, an index or `CHECK` expression) is not additive.

An additive migration can always be applied and merged. The session applies it itself, then requests the merge as usual:

```
integrate request <branch>
```

No `--approved-by` and no `--migration-applied` is needed. Both are still accepted (the lane ignores them; a manager's claim is
only recorded). The merge is journaled in `merge-decisions.jsonl` as a `merge` decision (`lane-migration-<id>`,
`migrationAdditive: true`, plus `migrationRemoved: true` when the diff deletes a migration file outright, which runs no SQL and is neutral) so it shows in the owner's "Decided for you" feed. The "a table the code uses that no schema or
migration creates" check still applies.

A destructive or unreadable migration is not merged by the lane on its own. The reason names what was found:

- `migration is destructive: DROP COLUMN in db/migrations/x.sql` (also `DROP TABLE`, `ALTER ... TYPE`, `RENAME`, `UPDATE`, `DELETE`,
  `INSERT`, `TRUNCATE`, an `op.drop_*`, or a statement that cannot be read)

**Held for the owner (suggestion 2, 2026-12-03).** When these are the request's only floor reasons, the request is returned as
`needs_approval` (`destructiveMigrations: [files]`, reason `needs owner approval: ...`) instead of a plain return, so the owner
can approve it on the dashboard (Integration, the held row). The approval covers that commit only (a new push needs a new
one), the request is queued again by itself, and the merge is journaled as `lane-migration-<id>` with `migrationAdditive: false`
and `approvedBy: owner`. `--approved-by manager` does not cover it (the manager is told the request waits on the owner). A
destructive migration beside any other floor reason (secrets, units, ...) is still returned as before.

**Merged is not applied (suggestion 3, 2026-12-03).** The lane never applies a migration. A merge that brings migration files
(additive or owner-approved; a deleted file does not count) records them as `unappliedMigrations` on the request, adds
"Migration <files> merged but NOT applied ..." to the first line of the result the session gets, and sends the manager one item
(`lane:migration-unapplied:<id>`). The session applies them to each database that runs the code. A request whose manager
attested `--migration-applied`, or whose branch was already on the target, says nothing.

**Still the owner's:** a destructive migration (any DROP, `ALTER ... TYPE/RENAME`, or data write) and an unreadable one (held for the owner's tap, above), and every
other hard floor (secrets, sudoers, systemd units, red tests, conflicts). The text filter (`FORBIDDEN_RE` in `stall.js`) matches a
migration only when the text says it is destructive (drop / truncate / delete / irreversible).

## `integrate request --for <session>` (2026-11-02)

`integrate request <branch> --for <session>` (JSON field `forSession`) names the session that gets the result: the wake message, the pending-wake queue (a busy session gets it at its next stop) and the own-job watch (the named session's `STATUS: waiting: integration <id>` line) all go to that session. The requester is told the final state too. The route checks the name against the live tmux sessions; an unknown name falls back to the requester and the answer carries `forNote` (printed by the script). Typical use: the manager queues a branch for a worker, so the worker is woken, not the manager.

## Worktree cleanup after a merge (2026-11-10)
When a request ends `merged` or `deployed`, the lane removes the requesting worktree and local branch if clean, fully merged, unused by a live tmux session and lease-free; otherwise it leaves it and journals why. Guards, journal and the `worktreeCleanup` switch: [REFERENCE](../REFERENCE.md) "Integration lane".

## Docs-only fast path (owner 2026-11-14)

A merge whose files are all docs (`isDocFile`, convention files ignored) is final at the push: no CI wait and no registry
deploy, even with `--deploy`; the next code deploy carries it. A self deploy (mycodebox) pulls the live checkout and does
not restart for a docs-only range. Numbers and the rule: [REFERENCE "Integration lane"](../REFERENCE.md#integration-lane-round-13-owner-2026-10-18).

**Merged in the same call (owner 2026-12-05: "we should never require integration for a docs-only merge, it should be done
directly").** `integrate request` reads the branch's files against origin's default branch with the same rule (`VERSION.txt`
left out, runtime skill markdown is not a doc). A docs-only branch waits for its merge inside the call (up to 15 min) and
prints the result: the session finishes its turn on `done`, never on `STATUS: waiting`. A conflict or a refusal comes back in
the same call. The lane stays the only writer of main (leak gate, `VERSION.txt`). `INTEGRATE_DOCS_INLINE=0` turns it off;
test: `test/integrate-cli-docs-inline.test.js`.
