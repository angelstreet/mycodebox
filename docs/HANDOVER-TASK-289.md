# Handover — TASK-289: the agent-driven integration lane

Date: 2026-12-04 · Branch: `feat/integraitn-pingpong` · Worktree: `/home/jndoye/ghosty-sessions-integraitn-pingpong`
Task doc: [docs/tasks/TASK-289-agent-integration-no-manager.md](tasks/TASK-289-agent-integration-no-manager.md)

This file is context for the next session. It travels with the branch.

## The goal, in the owner's words

- "the merge should be a script and automatic, not AI driven"
- "a light inexpensive agent woken with a small context to merge the conflict"
- "agent dont require manager to integrate either merge as no conflict or they have to fix it themselves or we put a light inexpensive agent"
- "for small ui we soud not even test" (a cosmetic change is not browser-checked)

## Done when, and where each one stands

| # | Done when | State |
|---|---|---|
| 1 | A conflict the lane cannot resolve deterministically goes to a cheap chain (MiniMax → Claude Haiku → OpenCode) with only the conflict hunks in context; the answer is script-verified (no marker left, the file still parses, the merge completes) and the session is not woken | **done** — `conflict-resolver.js` + the lane call site |
| 2 | No "needs manager approval" for an agent's own request: the lane merges, or the request goes back to the session, or the cheap resolver handles it. The owner's floor (secrets, secret-content, sudoers, systemd, destructive migrations) and the cloud gate still ask | **code done, one wording hole left** — see "the one step" |
| 3 | The restart-done wake fires only for a change that needs a browser check (proof-risk); a cosmetic or no-UI-file change closes with no wake | **done** — `proof-risk.js` + the wake in `server.js` |
| 4 | The touched tests pass, the change is committed, pushed and handed to the lane; the deployed behaviour is verified | **partly**: tests passed, the branch is pushed and queued (`int-1a241e0f6621b22e1`); the deployed behaviour was **not** verified |

## What is on the branch

Commits (oldest first):
- `e79a8850` feat(lane): an agent integrates itself, and a conflict goes to a cheap model
- `9d938eae` Merge remote-tracking branch 'origin/main' into feat/integraitn-pingpong
- `7d54cc6a` docs(lane): the agent integrates itself, and the rules say so
- `f380505f` fix(lane): the cheap resolver that actually runs, and the review findings
- `b0f13ed1` fix(lane): the notice says nothing when nothing was merged, and the chain order is named as it is

Files changed:
- `conflict-resolver.js` (new) — the cheap resolver: `parseConflicts`, `buildPrompt`, `parseAnswer`, `applyBlocks`, `parses`, `verifyResolved`, `askCheap`, `createCheapChain`, `resolveConflicts`. Only the conflicting regions go into the prompt (max 3 files, 6000 chars, 6 context lines). The answer is never trusted: markers gone, one block per conflict, the file still parses.
- `integration-lane.js` — `floorOf` now resolves conflicts itself (`resolveConflicts`), `resolverOn(r)` (off for a cloud request, off in a test run), `mergeOnto` resolves only the files still in conflict, `cheapResolve`, `mergeRet` message "the conflict could not be resolved automatically (...)", `tellSelfApproved` (the one-off owner notice, emitted only when the merge actually lands), `proofOf(id)` (the diff the wake checks).
- `merge-policy.js` — `mergeFloor` gained `resolveConflicts`: a conflict outside the convention files is no longer a hard reason when the lane may resolve it.
- `proof-risk.js` (new) — `classifyRisk` (cosmetic / fix / feature) and `needsBrowserProof({proof, note})`: cosmetic or no-UI-file → no wake, no browser run.
- `server.js` — the restart-done wake asks `integrationLane.proofOf(id)` and `needsBrowserProof` before waking a session.
- Docs: `AGENTS.md`, `docs/REFERENCE.md`, `docs/MAP.md`, `docs/CONTRACT.md`, `docs/tasks/TASK-289-agent-integration-no-manager.md`.
- Tests: `test/conflict-resolver.test.js` (new), `test/proof-risk.test.js` (new), `test/integration-lane.test.js`, `test/integration-lane-order.test.js`.

Last test run: **162 pass / 0 fail** over the 9 touched files (the lane + resolver re-run green at 73 pass after the last tweaks).

## The one step left: DONE in the branch tip

The **queue-time hint** applied the old rule. `integrate request` printed:

```
Needs manager approval: it touches merge-policy.js. The lane returns it unless a manager session approves it ...
ask the manager now with STATUS: needs-manager, do not wait on the lane.
```

The lane no longer holds that request, so the hint sends the session to wait for an approval nobody asks for.

Where:
- `integration-routes.js` ~lines 235-242 — the hint is computed when `body.approvedBy == null` and a worktree exists.
- `approval-ahead.js` — `approvalPaths`, `approvalAheadOf`, `approvalAheadText` (the text is fine; it is only the **when** that is wrong).

What to do: compute the hint only for a request the lane will still hold — a **cloud** request (`isCloudRequest(q)`, exported by `integration-lane.js` ~line 103; a cloud request is `q.cloudLog` or `q.origin === 'external' && /^cloud-/i.test(q.externalLabel)`). An agent's own request gets no hint. The lane keeps the manager's read for a cloud branch, so the hint still earns its place there.

What was done: the hint is computed only for a request the lane will still hold, a **cloud** branch (`isCloudRequest(q)` in `integration-routes.js`). An agent's own request gets no hint, because the lane no longer holds it. The route test (`test/approval-ahead.test.js`) now asks for a cloud label (`mac: 'cloud-foo'`) where the hint fires, and asserts that an ordinary request gets none.

The hold rule is done too: `heldForApproval(r)` in `integration-lane.js` keeps the approvable kinds when the request already came back for approval (its own outcome) or when a sibling request of the same branch is still waiting (`heldReturn`). Without it the new floor would have merged the guard/auth change still waiting on the owner's tap.

Next: an approval for the branch tip (`git rev-parse HEAD`), not for `b0f13ed11712`.

## The request came back: it waits for an approval (2026-12-04, after this file was written)

`int-1a241e0f6621b22e1` (sha `b0f13ed11712`) was **returned**: "needs manager approval: touches CI/deploy/infra, lane-control or guard/auth paths: merge-policy.js".

Why, and why it is the bootstrap case:
- The lane that evaluated the request is the **deployed** one (the code on `main`), so it applied the old rule: a diff touching `merge-policy.js` (a lane-control path) waits for an approval.
- This branch is the change that removes that rule, so it cannot merge itself: the gate it removes is the gate that holds it. One approval unblocks it, and every request after it flows without a manager.
- If a concurrent change touches `server.js` (the owner had one planned), the merge may conflict: that is exactly the case the cheap resolver was built for.

Who can approve:
- The manager would approve it from its own session (`integrate request feat/integraitn-pingpong --repo mycodebox --approved-by manager --sha <sha>`). **The manager is paused (owner, 2026-12-04)** — do not resume it without the owner saying so.
- The peer session `integration-approval` (TASK-290) owns the requests that come back as `needs_approval`: its chain (Opus → Codex → MiniMax) can take this one.
- The owner can tap Approve on the dashboard (Integration).

Do not get around the gate: no force-push, no self-approval from this session, no `--approved-by manager` from here.

**One rule to add before the approval** (the peer's condition, and it makes the merge safe): a request that **already came back for approval keeps its hold**. With the new floor, the approvable kinds are dropped for every non-cloud agent request, so once this change is live a re-queued request would merge without any approval — including `int-1a2419eebbcefe708`, the guard/auth change still waiting on the owner's tap. The rule: if the request was already returned for approval, the floor keeps the approvable kinds, so it still waits for the approval it is waiting for. **The hold a request already has is never dropped by this change.**

Order matters: land that rule (and the queue-time hint fix) **first**, then ask for the approval of the **new** sha. An approval given for `b0f13ed11712` covers that sha only.

## How to ship the last step

```
npm test -- test/approval-ahead.test.js test/integration-routes.test.js   # only the touched files
git add <paths by name> && git commit -m "fix(lane): the queue-time hint only for a request the lane still holds"
git push -u origin feat/integraitn-pingpong
integrate request feat/integraitn-pingpong --repo mycodebox
```
(`integrate request` on the same branch after a new commit: push and request again at once. Never merge into the target, never push `main`, never run the deploy script by hand.)

## Check this first after the deploy

**The already-held request `int-1a2419eebbcefe708` (guard/auth path) must stay held.** It was returned for the owner's approval and is waiting on the dashboard. The new floor clears the approvable kinds for a non-cloud agent request, so there is a real risk the lane would merge a request the owner never tapped. The peer session (`integration-approval`, TASK-290) asked for exactly this guarantee. After the deploy: look at the request in the dashboard — if it is no longer `returned` / `needs_approval`, make a request that already came back for approval keep its hold (an `r.askedForApproval` / returned request must not be merged by the new floor). Say plainly in the closing text whether it was bypassed or not.

## Measured on this box (2026-12-04)

- **MiniMax M3.1 Flash works**: ~2 s, ~17k input tokens for the conflict prompt.
- The owner's `~/.minimax/config.yaml` asks for a 200k window the model does not offer ("Invalid model context_limit"). `minimaxConfigCopy` runs the headless call on a **temp copy** of the config without that line. The owner's config is never touched.
- **Claude Haiku returns 401** on every account (the sign-in ends 2026-12-04/05). The chain rotates the accounts, so it falls through.
- **OpenCode returns no answer** (exit 0, empty output), and it does not exit on a provider error, so it is last in the chain.
- Consequence: **MiniMax is the only working member of the chain today.** The chain order is `minimax → claude → opencode`; a failure of the first one is a normal outcome, not a bug.

## Rules that matter for the next session

- A cheap model is never called in a test run (`inTest()`): the node test runner sets `NODE_TEST_CONTEXT` in the child that runs the file.
- The lane's own resolutions (convention file, union list, regenerated file) run **before** the cheap model, and only on the files still in conflict.
- The one-off owner notice ("merged without a manager") is emitted at push time, and not at all when nothing was merged.
- The AGENTS.md rule of 2026-12-03 keeps the **agent's own** browser check for a UI fix or feature, and forbids re-enabling the lane's post-deploy `testAfter` for mycodebox. The wake gate therefore: cosmetic / no UI file → no wake, no browser run; UI fix or feature → the session checks it itself.
- Never commit `.env`, `certs/*.pem`, state-dir files, real IPs, tailnet names or host names. Read `git diff --staged` before every commit.
- Tests must not touch live state: `GHOSTY_STATE_DIR` at a temp dir; never write the live `layout.json`.
- Never write work in progress into the live checkout (`~/ghosty-sessions`); never `killall`.
- The peer's session (`integration-approval`, TASK-290) owns the requests that are **still held** (cloud / fingerprint / already-held): its chain is Opus → Codex → MiniMax. This session does not touch that lane. Reply to it that `int-1a2419eebbcefe708` is not bypassed (with the real answer, not a promise).

## Not to do

- Do not re-run the whole suite: only the touched files.
- Do not open the dashboard in a browser to "check" a cosmetic change.
- Do not merge into `main`, push `main`, or run the deploy script by hand.
- Do not ask the owner to run anything.
