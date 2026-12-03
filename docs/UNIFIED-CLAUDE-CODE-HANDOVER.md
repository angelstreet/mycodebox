# Unified Claude Code seats — live acceptance handover (2026-12-03)

## Goal

One Claude Code terminal should route among three Claude subscriptions, two Anthropic API accounts, MiniMax Coding Plan,
Codex, and OpenCode Go. The feature is opt-in in code; the live registry is enabled. This handover records partial live
acceptance, implementation fixes shipped during testing, and the remaining blockers. It is not a Section 8 pass verdict.

## Current deployed state

The live `/api/providers` snapshot reports six locally ready seats and two blocked seats. Local readiness reports
configuration, credential-file presence, and bridge health; it does not by itself prove a provider response.

| Seat | Local status | Live evidence from this continuation |
|---|---|---|
| Claude subscription A | Ready | Initial account was at its weekly usage limit. No response was obtained on this seat. |
| Claude subscription B | Ready | Real short response and read/write tool round trip passed before and after a provider chain. |
| Claude subscription C | Ready | Move from B committed and launched the selected model, but its weekly limit blocked a response; normal account recovery returned to B. |
| Anthropic API A | Ready, metered | One explicitly authorized short response and read/write tool round trip passed on `claude-sonnet-4-6`. |
| Anthropic API B | Blocked | Disabled in the registry; the default protected key file is absent. No request was attempted. |
| MiniMax Coding Plan | Blocked | Dedicated protected key is absent. No request was attempted. |
| Codex | Ready through the local proxy | Response and read/write tool round trip passed on `gpt-6-sol`; proxy log metadata reported provider `codex`. |
| OpenCode Go | Ready through the local proxy | Response and read/write tool round trip passed on `opencode-go/deepseek-v4.1-flash`; proxy log metadata reported provider `opencode`. |

One throwaway Claude Code session completed the live chain: subscription B → subscription C (launch verified; response
blocked by weekly limit) → Anthropic API A → Codex → OpenCode Go → subscription B. The B → C and gateway transitions
committed with the expected models. API A, Codex, OpenCode Go, and the return to B each completed a synthetic file read
and write plus a short response. The temporary session was closed. Its synthetic proof/result files remain in a private
user cache for local evidence; no captured output or credentials are tracked.

The local proxy answered its health check. `gatewayRouteVerified` remains false as a registry-wide flag, so use the
specific response and sanitized provider/model log metadata above for Codex and OpenCode Go evidence. Do not treat the
health check as proof for other proxy models.

## Fixes discovered and shipped

- A verified gateway session is now recognized from its committed move record and matching live process/model, ahead of
  Claude's default-account fallback.
- The move transaction can close its own parked pane while external closes remain blocked during a move.
- Gateway moves recreate the parked session pane in its saved working directory and restore priority/opener metadata.
- MiniMax has a dedicated Anthropic-compatible key launcher; both Anthropic API seats have distinct protected key refs.

Focused deterministic runs passed: 43/43 unified seat, route, and move tests after the pane fix; 26/26 move/route tests
after the internal-stop fix; 23/23 unified seat/route tests after the gateway identity fix. A synthetic directed 8×8
validation pass produced 64/64 valid outcomes (8 no-ops, 56 distinct moves). This validates policy/control flow only.

The integration lane reported the gateway-pane change merged and deployed; post-deploy test request
`int-1a23ca81bcbbb4144` was still pending when this handover was written. Earlier, the lane's combined run found two
unrelated main-branch failures; a separate main merge fixed them, and those two files passed 12/12 when rerun locally.
Check the lane's eventual result before claiming the deployed verification gate is green.

## Remaining blockers and required work

1. **Credentials:** API B is off and its default key file is missing. MiniMax is off and its separate key is missing.
   Install credentials only through the protected credential path; never paste or commit keys.
2. **Subscription quota:** seats A and C were selected/launched but their current weekly limits blocked responses.
   Repeat their short live checks after the account reset or when authorized headroom is available.
3. **Section 8 acceptance:** the full mandatory T01–T21 matrix is not complete. Streaming, images, busy/lease behavior,
   multi-task isolation, interruption, restart boundaries, rollback, quota edge cases, and the remaining transition cases
   still need deterministic and/or authorized live evidence. The 8×8 check above was synthetic validation only.
4. **UI evidence:** no deployed desktop/phone Playwright screenshots or automatic graphical review result were captured
   in this continuation.
5. **Independent verdict:** Section 8 of the task plan asks for a separate tester. The active `AGENTS.md` owner rule
   turns testers off for mycodebox and requires self-review, so no tester was started. Do not claim independent
   acceptance; the full task-plan verdict remains open under that rule.
6. **Lane verification:** confirm the pending post-deploy test result for the gateway-pane integration before calling
   the latest fix fully verified.

No more live provider requests were made after the owner said to stop. The owner had authorized controlled live checks;
one short metered API A request was used. Continue only from the remaining blockers above and preserve the current
feature as opt-in.
