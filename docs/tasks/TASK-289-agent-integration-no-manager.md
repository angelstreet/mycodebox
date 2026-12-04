# TASK-289: the integration path without a manager

**Goal:** make the integration path agent-driven end to end: the lane merges an agent's own request by
itself, a conflict is settled by a light cheap model with a small context (or comes back to the session
that asked for it), and nothing waits for a manager approval in between.

**Done when:**

1. A conflict the lane cannot resolve deterministically goes to a cheap model chain (MiniMax, Claude
   Haiku, OpenCode) with only the conflicting regions in the prompt; the answer is verified by script
   (no marker left, the file still parses, the merge completes) and the session is not woken.
2. The "needs a manager approval" return is gone for an agent's own request: the lane merges it (no
   conflict) or the request comes back to the session to fix itself or the cheap resolver settles it.
   The owner's floor (secrets, migrations, sudoers, systemd units) and the cloud gate are untouched.
3. The restart-done wake fires only for a change that owes a browser check: a cosmetic change, or one
   with no web UI file, closes with no wake and no browser run.
4. The touched tests pass, the change is on the branch, pushed and handed to the lane, and the deployed
   behaviour is checked.

**Time box:** 4 h.

## Why

The owner (2026-12-04): "i dont undertsnad the integrating phase for me we burn tokens it shoudl be aa
script and automatic not ai driven ... we open a ession on a worktree the merge shodl be done on main
only if conflict we shoudl have an integration ai that ost few tokesn like minimax M3.1 or opencode
deepseek or haiku we can defines fallabck to cost use less that will handle the merge conflict when
required but using a full session ping pong waste token" and "1+2 agent dont require manager to integrate
either merge as no conflict or they have to fix it themselves or we put a light inexpensive agent waked
with small context to merge the conflict".

A full session round trip costs about 150k cached tokens; the cheap resolver costs a few hundred.

## What changed

### 1. The merge floor no longer asks for a manager on an agent's own request

`merge-policy.js` keeps the floor as it was; the lane decides what it asks for. `floorOf()` passes
`approveInfra: true` for a request that is not a cloud branch and that has no hold yet, which clears
the approvable kinds (CI/deploy/infra, lane-control, guard/auth) and nothing else:

- the owner's floor is untouched: a secret path, a migration, a sudoers file, a systemd unit and
  secret-looking content still return the request, and a destructive migration still waits for the
  owner's tap;
- a cloud branch (code written on an Anthropic cloud VM or a cloud agent host) keeps the manager's read:
  the lane runs untrusted code on this box;
- the merge is written down (`r.selfApproved`) and the owner is told once, as information. Nothing waits
  on that item.

A request that already came back for approval keeps its hold (`heldForApproval`): the manager-free path
never clears a hold that exists, and an approval is bound to the commit that was returned. The owner's
pending tap is not lost to a new rule.

The vehicle of every "returned for approval" test is now the cloud label: that is the gate that still
asks.

### 2. A conflict goes to a cheap model instead of a session

`conflict-resolver.js` (new) offers a conflicted file to a chain of cheap models in order: MiniMax M3.1
(`mcode`), Claude Haiku, then OpenCode's free model (Claude comes before OpenCode because `opencode run`
does not exit on a provider error: it retries until the timeout, measured 90 s with no answer on
2026-12-04).

- only the conflicting regions go into the prompt (six lines of context around each), never the file,
  never the repository, never the session;
- the answer is never trusted: it must carry one block per conflict, leave no marker, and the file must
  still parse (JSON, Python, JavaScript);
- the lane resolves what it owns first (convention files, union files, regenerated files, list files), so
  the model only ever sees what the lane cannot resolve by itself;
- the merge floor learns about it: `resolveConflicts` tells the floor that the caller resolves the
  conflict, so the conflict is no longer a reason to refuse the request, and the early check no longer
  returns a conflicting request while it waits in the queue;
- a failure is today's behaviour: the request comes back to the session that asked for it.

### 3. The restart-done wake asks for a browser check only when one is owed

`proof-risk.js` grows `needsBrowserProof()`: the same rule the done-check uses. A cosmetic change, or a
change with no web UI file, is not woken for a browser run (a browser run and a round trip for a wording
change is the waste the owner named). An unknown diff keeps the wake: the session decides.

The lane's own post-deploy checks stay off for mycodebox (owner 2026-12-03): `testAfter: null`, no UI
review.

## The use case the owner asked about (the manager-rules-live session)

The guard-rule request of that session (`int-1a2419eebbcefe708`) was returned because it touches
`scripts/session-guard-hook.js`, a guard/auth path: an approvable kind, so the lane asked for a manager,
the manager's read said "needs-owner", and it went to the owner's digest. Under this rule an agent's own
request on that path merges by itself. The request that is already held stays held: the owner releases it
with one tap on the dashboard (that path is unchanged), or a manager session approves it. The session
asking again does not clear the hold - that is the point of the rule, and it is what keeps the owner's
pending tap meaningful.

## Status

Done (2026-12-04): the branch `feat/integraitn-pingpong` was merged into `main` at `4061cfd3e21c` and
deployed live (the dashboard runs that commit since 16:41:16 UTC). The live proof of the manager-free
path: an ordinary request for a doc-only change queued with no approval line and no manager, and merged
by itself. The bootstrap needed one approval from the owner, because the deployed lane was still the old
code and held any branch that touches `merge-policy.js`.
