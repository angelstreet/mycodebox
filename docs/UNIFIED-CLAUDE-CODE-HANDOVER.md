# Unified Claude Code seats — handover (2026-12-03)

Continuation handover for the [implementation and acceptance plan](tasks/TASK-unified-claude-code-plan.md). The goal is
one Claude Code interface across three Claude subscriptions, two Anthropic API accounts, MiniMax Coding Plan, Codex
and OpenCode Go. Read [implementation status](UNIFIED-CLAUDE-CODE.md) and [gateway evaluation](UNIFIED-GATEWAY.md).

## Current live snapshot

The live `/api/providers` endpoint reports the feature enabled and six locally selectable seats. This is configuration
and local credential/bridge health only; it is not proof of end-to-end provider responses or completion of the goal.

| Target | Live capability | What the check establishes |
|---|---|---|
| Three Claude subscriptions | ready | The three configured account logins are present |
| Anthropic API account A | ready | Its configured key file is present; live request acceptance is not recorded here |
| Anthropic API account B | blocked | Seat is disabled in the live registry |
| MiniMax Coding Plan | legacy | No unified MiniMax launcher was deployed at the time of this snapshot |
| Codex | ready | The local bridge answers and the seat is configured |
| OpenCode Go | ready | The local bridge answers and the seat is configured |

The implementation adds a MiniMax Coding Plan launcher at MiniMax's Anthropic-compatible endpoint and gives both
Anthropic API seats explicit key-backed executors. The MiniMax seat still needs its separate protected key and
authorized live acceptance. API B needs an enabled registry entry and an owner-approved, usable API credential; no
credential contents belong in the repository or this report.

## What remains before the goal is reached

1. Deploy and review the current implementation, including the MiniMax executor.
2. Provide an authorized usable second Anthropic API credential and the MiniMax Coding Plan credential through the
   protected credential store. The API seats are metered and require explicit authorization before dispatch.
3. Complete live acceptance for all eight seats, including real provider/model identity, text and tool round trips,
   task isolation, switching, reader/reporting continuity, billing labels, rollback and the full Section 8 matrix.
   Mocks and bridge model listings do not count as live seat acceptance.
4. Have a separate tester run Section 8 on the deployed SHA. Any failure returns to the builder for a fix and retest.

The UI selector is enabled in the live registry, but this acceptance record has no deployed phone/desktop screenshots
or automatic graphical review result. The manager, judges, batch work and legacy session migration remain outside this
task's scope.
