# Handover — TASK-289: the agent-driven integration lane

Date: 2026-12-04 · Branch: `feat/integraitn-pingpong` · Worktree: `/home/jndoye/ghosty-sessions-integraitn-pingpong`
Task doc: [docs/tasks/TASK-289-agent-integration-no-manager.md](tasks/TASK-289-agent-integration-no-manager.md)

**This note is not committed, on purpose.** A new commit would move the branch tip, and the approval the owner is about to give
is bound to the tip (`258c2cf5a837`). A moved tip voids that approval (the lane drops an approval whose sha is not the branch's
current one), so the note stays in the worktree until the branch is merged.

## One paragraph

The work is finished and tested. The branch is pushed. It is waiting for **one approval**, which only the owner can give right now
(the manager is paused and the peer session cannot approve). The tap unblocks the whole feature: after it, an agent's own request
merges without a manager, a conflict goes to a cheap model instead of a session, and a cosmetic change is no longer opened in a
browser.

## Who waits on what

| Who | Waits for | Where |
|---|---|---|
| **The owner** | One Approve tap on the request below | Dashboard → Integration |
| **The integration lane** | That tap, then it merges and deploys itself | — |
| **The peer session `integration-approval`** (TASK-290) | A verdict on the final sha from me (asked, sent); it holds its own commit until my merge | its own session |
| **The peer session `over-cap`** | Nothing from me; its branch is queued ahead of mine and lands first | its own session |
| **The request `int-1a2419eebbcefe708`** (guard/auth, on the owner's dashboard) | The owner's tap; with the new rule it keeps its hold and cannot slip through | Dashboard → Integration |
| **A fresh session** | This note | this file |

## The pending decision (one, only)

**Approve commit `258c2cf5a837` of `feat/integraitn-pingpong` for mycodebox.**

- Request: `int-1a241ea29a666cba6` — state `returned`, outcome `needs_approval`.
- The owner taps Approve on the dashboard (Integration). Nothing else is needed.
- A manager session could also do it, but **the manager is paused** (owner, 2026-12-04): do not resume it without the owner saying so.
- The peer session `integration-approval` cannot approve: it is not a manager session and its TASK-290 route is not live yet. It was
  asked for a **review verdict** on the same sha, not for an approval.
- **Do not approve `int-1a241e0f6621b22e1`** (sha `b0f13ed1`): it is the older version, without the two fixes below. It is superseded
  by the merge and closes itself.

## The last event

- `16:36:34` the request `int-1a241ea29a666cba6` was queued, `16:36:37` it was returned for an approval (3 s, the deployed lane still
  applies the old rule).
- Last thing done: the two missing fixes committed (`258c2cf5a837`), pushed, the branch requested again, the note rewritten.
- Last check of the request: unchanged, still `returned` for `258c2cf5a837`.

## The goal, in the owner's words

- "the merge should be a script and automatic, not AI driven"
- "a light inexpensive agent woken with a small context to merge the conflict"
- "agent dont require manager to integrate either merge as no conflict or they have to fix it themselves"
- "for small ui we soud not even test" (a cosmetic change is not browser-checked)

## Done when, and where each one stands

| # | Done when | State |
|---|---|---|
| 1 | A conflict the lane cannot resolve deterministically goes to a cheap chain (MiniMax → Claude Haiku → OpenCode) with only the conflict hunks in context; the answer is script-verified (no marker left, the file still parses, the merge completes) and the session is not woken | **done** — `conflict-resolver.js` + the lane call site |
| 2 | No "needs manager approval" for an agent's own request: the lane merges, or the request goes back to the session, or the cheap resolver handles it. The owner's floor (secrets, secret-content, sudoers, systemd, destructive migrations) and the cloud gate still ask | **done** — the floor clears the approvable kinds for an agent's request; **an existing hold is never dropped** (`heldForApproval`) |
| 3 | The restart-done wake fires only for a change that needs a browser check (proof-risk); a cosmetic or no-UI-file change closes with no wake | **done** — `proof-risk.js` + the wake in `server.js` |
| 4 | The touched tests pass, the change is committed, pushed and handed to the lane; the deployed behaviour is verified | **partly** — tests pass, the branch is pushed and queued; the deployed behaviour waits for the approval |

## The two fixes that had to land before the approval

1. **The hold a request already has is never dropped** (`heldForApproval` in `integration-lane.js`). An agent's own request merges
   without a manager, but a request that already came back for approval keeps waiting: its own outcome (`needs_approval`) or a sibling
   request of the same branch that is still waiting (`heldReturn`). An approval is bound to the commit that was returned, so a new
   commit does not inherit it. Without this rule, the guard/auth request still sitting on the owner's dashboard would have merged by
   itself once this branch was live.
2. **The queue-time hint only fires for a cloud branch** (`integration-routes.js`). `integrate request` used to print "Needs manager
   approval … ask the manager now" for every request touching an approvable path. The lane no longer holds an agent's own request, so
   the line sent sessions to wait for an approval nobody asks for. A cloud branch keeps the manager's read, so the hint still fires there.

## What is on the branch

Commits (oldest first): `e79a8850` (the feature), `9d938eae` (merge of origin/main), `7d54cc6a` (the rules in the docs),
`f380505f` (the review fixes), `b0f13ed1` (the notice and the chain order), `258c2cf5a837` (the two fixes above).

Files: `conflict-resolver.js` (new), `integration-lane.js`, `integration-routes.js`, `merge-policy.js`, `proof-risk.js` (new),
`server.js`, `docs/AGENTS.md`, `docs/REFERENCE.md`, `docs/MAP.md`, `docs/CONTRACT.md`, `docs/tasks/TASK-289-*.md`, this note (uncommitted),
tests: `test/conflict-resolver.test.js` (new), `test/proof-risk.test.js` (new), `test/integration-lane.test.js`,
`test/approval-ahead.test.js`, `test/integration-lane-order.test.js`.

Tests: **76 pass / 0 fail** on the touched files, **410 pass / 0 fail** over the 34 lane and route test files.

## What I promised

- **To the peer session `integration-approval`:** a verdict on sha `258c2cf5a837` from its model sequence (a review, not an approval);
  that `int-1a2419eebbcefe708` keeps its hold; that the old request must not be approved; that I would not turn its review into an
  approval myself. Done: the message is sent, the boundary is kept.
- **To the peer session `over-cap`:** where my `server.js` lines are (the import at 189, the wake block at 5799-5820) and that nothing
  of mine touches their slices (the import near 310, ownerNotice 1096, rulesExec 1111, the watcher block before usageTick 5781). Done.
- **To the owner:** one tap, nothing else; the branch is complete and tested; the guard/auth request keeps its hold; the manager stays
  paused.

## Facts to know before touching this

- **The bootstrap.** The deployed lane is the old code and holds any branch touching `merge-policy.js`. This branch is the change that
  removes that hold, so it cannot merge itself: one approval, then everything after it flows.
- **Measured on this box (2026-12-04):** MiniMax M3.1 Flash works (~2 s, ~17k input tokens). Claude Haiku returns 401 on every account
  (the sign-in ends 2026-12-04/05). OpenCode returns no answer and does not exit on a provider error, so it is last. MiniMax is the only
  working member of the chain today; a fall-through is normal, not a bug.
- **The MiniMax config.** `~/.minimax/config.yaml` asks for a 200k window the model does not offer ("Invalid model context_limit"), so
  the call runs on a temp copy of the config without that line (`minimaxConfigCopy`). The owner's config is never touched.
- **A test never calls a model** (`inTest()`): the node test runner sets `NODE_TEST_CONTEXT` in the child that runs the file.
- **The lane resolves first, the model second:** conventions, union files, regenerated files and list files are resolved by script; only
  what is left goes to the cheap model, and only on the files still in conflict.
- **The "merged without a manager" notice** is emitted at push time, and not at all when nothing was merged or when the request is held.
- **The approvable files** (`merge-policy.js`): lane-control = `merge-policy.js`, `scripts/merge-eval.js`, `scripts/integrate`,
  `manager-owned.js`, `integration-lane.js`, `ai-approver.js` (the gate on the gate, owner 2026-12-05); guard-auth = the guard hooks, `lease-routes.js`, `lease-token.js`, `client-scripts.js`, `deploy-live.js`,
  `routine-restart.js`. `server.js` is **not** one of them, which is why the `over-cap` branch merges without an approval.
- **The `over-cap` branch lands first** (queued ahead of mine). Its `server.js` hunks and mine are about a dozen lines apart, so the
  merge is expected to be clean; if the lane does hit a conflict there, it is in the wake block, it is one line, and the cheap resolver
  settles it once this branch is live.

## The next session's checklist

1. Read this note and `docs/tasks/TASK-289-agent-integration-no-manager.md`.
2. Check the request: `scripts/integrate status int-1a241ea29a666cba6`. If it is `merged`/`deployed`, the feature is live — verify the
   behaviour and close the task doc. If it is still `returned`, the owner still has to tap.
3. If the owner taps: the lane merges and deploys mycodebox by itself. Do not run the deploy script. Confirm afterwards that the
   request is `merged` and that the deployed server is the new code.
4. Commit this note after the merge (the sha stops mattering once the branch is in).

## Do not

- Do not resume the manager (the owner paused it) and do not approve from this session: only a manager session or the owner's tap can.
- Do not approve `int-1a241e0f6621b22e1` (the old sha).
- Do not re-request the branch before the approval: a second request would be a second item for the owner.
- Do not force-push, merge into `main`, or run the deploy script by hand.
- Do not run the whole suite: only the touched files, by name.
- Do not open a browser to check a cosmetic change.
