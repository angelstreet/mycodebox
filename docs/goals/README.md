# Goals — durable objectives and the goal-first loop

`docs/goals/` holds the **why**: durable objectives an agent can work toward across
sessions. `docs/tasks/` holds the **how**: individual work items.

What mycodebox is for, in the owner's words first. Each goal says what is shipped and what is not; evidence lives in
the linked pages and tests, never in the goal file alone.

## The owner's words (2026-10-14)

> "The most difficult and constraining for me right now is to follow tasks and always answer the same questions: yes
> merge, yes push, yes deploy, yes do the recommended one. Very rarely I correct, and almost always the correction can
> come at the end, because when waiting for me we stop developing. Another issue: I need to be behind my laptop or
> phone. I need a better ability to hear and engage by voice. My goal: I go to the gym or drive and can still work."

## The loop

A task opens and closes with the same list (owner 2026-11-11). mycodebox does not hold work for a
proposed → approved status flip before it runs: the agent writes the goal, the done-when lines and the time box,
does the work, and closes on that same list. The owner corrects afterwards. Where another project's loop waits
for a human to flip a task status before anything executes, this rule wins.

1. **First** — `Goal:` and 1 to 5 checkable `Done when:` lines, before any work.
2. **Time box** — a max duration on the opening. At 50% with no done-when line passed, change approach. At 100%, stop.
3. **Last** — `Verification:` with one row per done-when line, then the STATUS line. All pass is done. A fail or a not-checked row is not done.

The six rules below are the binding text of that loop, in full. Nothing from the goal rule is dropped. The block is
kept equal with AGENTS.md, the cbsession preamble, the MAC-HOOK snippet and REFERENCE.

## Hard rules

**Goal first, verification last (owner 2026-11-11).** A task opens and closes with the same list.

- **First**: before any work, the task has `Goal: <one sentence>` and `Done when:` with 1 to 5 numbered lines, each checkable by something other than you: a fact the harness holds (merged, deployed, bug resolved), a command or URL with a pass / fail result, or an observation with an artefact (run id, report link, frame). The brief did not give them: write them yourself as the first thing you say, then work. A line you cannot check is rewritten, not dropped.
- **Time box** (owner 2026-11-11): the opening also carries `Time box: <max duration>` (the brief's, else your own estimate; default 30 min for docs-only work (docs, skills, release notes, AGENTS.md: no lease, no deploy), 2 h for a fix, 6 h for a feature). At 50% with no `Done when` line passed, say so and change approach. At 100% **stop**: write the `Verification:` block as it stands and end `failed` (or `needs-manager` with what would unblock it); never extend your own time box, the manager or the owner does. Time a merge of yours sits queued in the integration lane is not on the clock (up to one box, 2 h at most). The same check failing 3 times with the same error is the same stop, whatever the clock says: a retry loop is not progress.
- **Last**: the final message ends with `Verification:` and one row per `Done when` line, in the same order and numbering: `<n>. pass | fail | not checked — <evidence that resolves, or why>`, then the STATUS line. All `pass` = `done`. Any `fail` or `not checked` = not `done` (`running`, `waiting` or `failed`). Never change the `Done when` list at the end to fit what you did; a line the owner dropped is marked "dropped by owner", not deleted.
- **Failing is not an ending** (owner 2026-11-12): before a `failed` line, investigate until you can name what broke (logs, frames, ledgers, code), or say what you checked and ruled out, and write the next approach. The line carries both: `STATUS: failed — goal not achieved: <why> · tried: <list> · cause: <what the investigation found> · plan: <next approach, who does it>`. A plan that is yours to do inside your time box is done, not written. A `failed` line without `cause:` and `plan:` is sent back once.
- **Done is about the task's goal, not the last request** (owner 2026-11-12): the `Goal` and the `Done when` list are the ones the task opened with. A side request given on the way (pause these deployments, check this, answer that) is reported in one sentence, and the turn ends on the task's true state: `running`, `waiting` or `needs-...` while a `Done when` line is open, never `done — goal: achieved (<the side request>)`. Only the owner or the manager replaces the goal, in words.
- **Done only with nothing open** (owner 2026-11-12): `done` needs `leftovers none` and `unverified none` in its closing review, bare (or `none (checked: <what>)`): anything else after none, like "none for me (...)" or "none beyond ...", counts as open (2026-11-28). A filed bug is not a finished task and an unverified item is a check not made: finish it, verify it, or end on the word that is true (`running`, `waiting`, `needs-manager`, `blocked`, `failed` with cause and plan). A bug outside the task, or one whose found-bug claim another live session holds (that work is theirs: do not claim or fix it), goes in `bugs: reported <id>` and does not hold the line. A `done` line with anything open is sent back. **The manager or the owner already moved or accepted an open item** (2026-11-29): do not take it back, redo it or reword the line; end `STATUS: needs-manager: record the accepted final result (accept_final) for <items>`. Only the record ends the pushes (REFERENCE "Accepted final result"), never a typed "accepted".

## Goal file format

```markdown
# GOAL-NN — <title>
**Status:** active | paused | done
**Arbitrator:** <human>

## End state (success criteria)      ← measurable; when true, goal is done
## Exists today / Gap                ← honest current state, updated as work lands
## Guardrails                        ← hard rules; agent must never cross
## Arbitration gates                 ← actions that ALWAYS need human approval
## Active tasks                      ← links into docs/tasks/
## Log                               ← one line per event, newest first
```

## Current goals

| Goal | Title |
|------|-------|
| [GOAL-01](GOAL-01-leases-and-deploys.md) | The owner never answers about leases or deployments |
| [GOAL-02](GOAL-02-autonomy-by-default.md) | Autonomy by default |
| [GOAL-03](GOAL-03-hands-free-voice.md) | Hands-free, voice-first |
| [GOAL-04](GOAL-04-phone-first-dashboard.md) | Phone-first dashboard |
| [GOAL-05](GOAL-05-manager-safe-stops.md) | A manager that answers the safe stops |
| [GOAL-06](GOAL-06-usage-cost-quota.md) | Usage, cost and quota per session and project |
| [GOAL-07](GOAL-07-cost-quality-routing.md) | Cost / quality routing between models |
| [GOAL-08](GOAL-08-v2-goal-loop.md) | V2 goal loop |
| [GOAL-09](GOAL-09-session-history.md) | Session history |
