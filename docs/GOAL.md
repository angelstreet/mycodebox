# Goals (the one goal file)

What mycodebox is for, in the owner's words first. This file lists only what is **not yet shipped**: anything
shipped is removed (owner, 2026-12-03). Shipped state lives in [V2_PROGRESS](../V2_PROGRESS.md),
[RELEASE-NOTES](RELEASE-NOTES.md) and the linked pages.

## The owner's words (2026-10-14)

> "The most difficult and constraining for me right now is to follow tasks and always answer the same questions: yes
> merge, yes push, yes deploy, yes do the recommended one. Very rarely I correct, and almost always the correction can
> come at the end, because when waiting for me we stop developing. Another issue: I need to be behind my laptop or
> phone. I need a better ability to hear and engage by voice. My goal: I go to the gym or drive and can still work."

## G0. The owner never answers about leases or deployments

Open part only: liveness of Mac lease holders. A Mac holder without a Mac-hook heartbeat is bounded by its TTL only;
the service that expires leases runs on the registry host, outside ghosty. Needs the Mac hook
([MAC-HOOK](MAC-HOOK.md)). The `lease-nudge` ask reaches Mac holders through the feed only, not the Mac hook channel.
Status: [V2_PROGRESS](../V2_PROGRESS.md) Round 12, row (c).

## G1. Autonomy by default

Open parts: the Round 8, 9 and 10 items (push/deploy decisions, "recommended option" default, "Decided for you"
digest, Mac Stop hook, central lease service) are not marked shipped in the source file. Each must be checked live
and then either removed from this list or kept with its gap. Mac Stop hook install is owner-side
([MAC-HOOK](MAC-HOOK.md)).

## G2. Hands-free, voice-first

| Open part | Status |
|---|---|
| Voice mode, spoken digest, headset / car buttons, Wake Lock, notification actions with screen off | Round 8; phone checks MANUAL, not confirmed ([VOICE](VOICE.md)) |
| A wake word, recording with the screen locked | Not possible in a browser PWA today ([VOICE](VOICE.md#honest-limits)) |

## Other open goals (V2 is delivered and no longer listed here)

| Goal | Status |
|---|---|
| Cost / quality routing between models | The manager's router is shadow only ([ROUTING](v2/ROUTING.md), [SCORING](v2/SCORING.md)) |

## Proposed new goals (draft, owner to confirm)

Not written yet. Candidates from recorded owner decisions: owner request is the go (no re-asking); technical calls
are the manager's (Sonnet, Opus, Fable, then the owner); every stop gets a reply or a decision; no wasted tokens;
fix the harness, not just the session; any work is a visible session.

## The task rule (every session)

The rule below is copied word for word into AGENTS.md, the cbsession preamble, the MAC-HOOK snippet and REFERENCE (kept equal by `test/status-honesty.test.js`, which reads everything after this heading). Keep it last in this file.

**Goal first, verification last (owner 2026-11-11).** A task opens and closes with the same list.

- **First**: before any work, the task has `Goal: <one sentence>` and `Done when:` with 1 to 5 numbered lines, each checkable by something other than you: a fact the harness holds (merged, deployed, bug resolved), a command or URL with a pass / fail result, or an observation with an artefact (run id, report link, frame). The brief did not give them: write them yourself as the first thing you say, then work. A line you cannot check is rewritten, not dropped.
- **Time box** (owner 2026-11-11): the opening also carries `Time box: <max duration>` (the brief's, else your own estimate; default 30 min for docs-only work (docs, skills, release notes, AGENTS.md: no lease, no deploy), 2 h for a fix, 6 h for a feature). At 50% with no `Done when` line passed, say so and change approach. At 100% **stop**: write the `Verification:` block as it stands and end `failed` (or `needs-manager` with what would unblock it); never extend your own time box, the manager or the owner does. Time a merge of yours sits queued in the integration lane is not on the clock (up to one box, 2 h at most). The same check failing 3 times with the same error is the same stop, whatever the clock says: a retry loop is not progress.
- **Last**: the final message ends with `Verification:` and one row per `Done when` line, in the same order and numbering: `<n>. pass | fail | not checked — <evidence that resolves, or why>`, then the STATUS line. All `pass` = `done`. Any `fail` or `not checked` = not `done` (`running`, `waiting` or `failed`). Never change the `Done when` list at the end to fit what you did; a line the owner dropped is marked "dropped by owner", not deleted.
- **Failing is not an ending** (owner 2026-11-12): before a `failed` line, investigate until you can name what broke (logs, frames, ledgers, code), or say what you checked and ruled out, and write the next approach. The line carries both: `STATUS: failed — goal not achieved: <why> · tried: <list> · cause: <what the investigation found> · plan: <next approach, who does it>`. A plan that is yours to do inside your time box is done, not written. A `failed` line without `cause:` and `plan:` is sent back once.
- **Done is about the task's goal, not the last request** (owner 2026-11-12): the `Goal` and the `Done when` list are the ones the task opened with. A side request given on the way (pause these deployments, check this, answer that) is reported in one sentence, and the turn ends on the task's true state: `running`, `waiting` or `needs-...` while a `Done when` line is open, never `done — goal: achieved (<the side request>)`. Only the owner or the manager replaces the goal, in words.
- **Done only with nothing open** (owner 2026-11-12): `done` needs `leftovers none` and `unverified none` in its closing review, bare (or `none (checked: <what>)`): anything else after none, like "none for me (...)" or "none beyond ...", counts as open (2026-11-28). A filed bug is not a finished task and an unverified item is a check not made: finish it, verify it, or end on the word that is true (`running`, `waiting`, `needs-manager`, `blocked`, `failed` with cause and plan). A bug outside the task, or one whose found-bug claim another live session holds (that work is theirs: do not claim or fix it), goes in `bugs: reported <id>` and does not hold the line. A `done` line with anything open is sent back. **The manager or the owner already moved or accepted an open item** (2026-11-29): do not take it back, redo it or reword the line; end `STATUS: needs-manager: record the accepted final result (accept_final) for <items>`. Only the record ends the pushes (REFERENCE "Accepted final result"), never a typed "accepted".
