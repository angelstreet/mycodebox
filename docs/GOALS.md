# Product goals (open only)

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

## Other open goals

| Goal | Status |
|---|---|
| Cost / quality routing between models | The manager's router is shadow only ([ROUTING](v2/ROUTING.md), [SCORING](v2/SCORING.md)) |
| V2 goal loop: a goal, deterministic checks, an independent review, an honest outcome | Off by default (`GHOSTY_V2=1`) ([README roadmap](../README.md#current-capabilities--v2-roadmap)) |

## Proposed new goals (draft, owner to confirm)

Not written yet. Candidates from recorded owner decisions: owner request is the go (no re-asking); technical calls
are the manager's (Sonnet, Opus, Fable, then the owner); every stop gets a reply or a decision; no wasted tokens;
fix the harness, not just the session; any work is a visible session.
