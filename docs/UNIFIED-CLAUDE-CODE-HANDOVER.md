# TASK-284 — Unified Claude Code seats: handover (2026-12-03, evening)

**Status: done (owner, 2026-12-03, 23:15 Paris time).** The owner started sessions from the dashboard and confirmed
"it works now ... task is done". Every new session starts on Claude Code, including OpenRouter (nine seats, see
[UNIFIED-CLAUDE-CODE.md](UNIFIED-CLAUDE-CODE.md)). The items under "Remaining work" are follow-ups, not blockers.

Plan: [TASK-284](tasks/TASK-284-unified-claude-code-plan.md). Design: [UNIFIED-CLAUDE-CODE.md](UNIFIED-CLAUDE-CODE.md),
bridge: [UNIFIED-GATEWAY.md](UNIFIED-GATEWAY.md). Owner of this handover from 2026-12-03 evening: the session the owner
asked to "take ownership" of it. Owner direction (2026-12-03): finish the implementation first; who runs the Section 8
acceptance test is decided after that. Not a Section 8 pass verdict.

## Goal

One Claude Code terminal routes among three Claude subscriptions, two Anthropic API accounts, the MiniMax subscription,
Codex and OpenCode Go. The feature is opt-in in code; the live registry turns it on.

Next workstream: [TASK-286](tasks/TASK-286-auto-router.md), the auto router (a short Sonnet call picks the seat, model
and effort for every new session from the prompt and the live quota). A session that resumes TASK-284 continues there.

## Seats: all nine are wired

| Seat | How it runs | Builder live evidence (2026-12-03) |
|---|---|---|
| Claude subscription A (`default`) | native account | Launch only: the account's weekly limit is used up until Sat 5 Dec 15:00 Paris time. |
| Claude subscription B (`team1`) | native account | Response and file read/write round trip passed, before and after a provider chain. |
| Claude subscription C (`team2`) | native account | Move from B committed with the chosen model; weekly limit used up until Mon 7 Dec 13:00 Paris time. |
| Anthropic API A (`individual` key) | API key, metered | One short response and file round trip passed on `claude-sonnet-4-6`. |
| Anthropic API B (`angelstreet` key) | API key, metered | Wired to the second org's key (owner: no credit needed to integrate). That org has no credit, so a request answers "Credit balance is too low". |
| MiniMax subscription | `mcode` login via apiKeyHelper | Deployed (`dd9e3fea6a0c`) and enabled. A dashboard session moved onto it (move committed, revision 1); after the dashboard restart it answered on `MiniMax-M4` and wrote `out.txt` from `fact.txt` (3 Dec, 21:20 Paris time). |
| Codex | local bridge | Response and file round trip passed on `gpt-6-sol`. |
| OpenCode Go | local bridge | Response and file round trip passed on `opencode-go/deepseek-v4.1-flash`. |
| OpenRouter | API key (`~/.config/anthropic/openrouter.key`), metered | Dashboard start opened Claude Code on the seat; the free Nemotron model (now the default) answered. Paid models need OpenRouter credit (balance was negative on 3 Dec). |

New sessions: picking Codex, MiniMax, OpenCode or OpenRouter in the dialog or in `cbsession` starts Claude Code on
that provider's seat (owner 2026-12-03). `legacyAgent: true` / `CBSESSION_LEGACY_PROVIDER=1` keeps the old CLI.

One throwaway session completed the chain B → C → API A → Codex → OpenCode Go → B (earlier continuation).

## MiniMax: the subscription, no separate key

The MiniMax subscription is the `mcode` CLI login. Its backend (`agent.minimax.io/mavis/api/v1/llm`) speaks the
Anthropic Messages API with the login's bearer token, so Claude Code can use it directly. The seat's settings file sets
`apiKeyHelper` to `scripts/mcode-token.js`: it prints mcode's current token (it never writes mcode's store) and, once the
token has expired, runs one tiny `mcode exec` so mcode refreshes its own login. Claude Code re-runs the helper every
5 minutes and on a 401. A local header capture showed that only the helper's token is sent, never the Claude login.
If mcode is signed out, the seat shows blocked with "run `mcode login`".

## Remaining work (follow-ups after done)

0. **OpenRouter credit**: paid OpenRouter models answer only after a top-up (owner's call); free models work.
1. **API B credit**: a live API B response needs the angelstreet org funded (owner's call; not needed for integration).
2. **Quota**: repeat the short live checks of seats A and C after their resets (dates above).
3. **UI evidence**: deployed desktop/phone screenshots of the seat selector and the automatic graphical review.
4. **Section 8 acceptance (T01–T21)**: who runs it (a separate tester as the plan says, or self-review as the newer
   mycodebox rule says) is the owner's decision after implementation. The synthetic 8×8 matrix check (64/64) proves
   policy and control flow only.

## How to continue

1. `curl -s http://127.0.0.1:7777/api/providers` — seats, capability and bridge health.
2. Registry: `~/.local/state/ghosty/unified-sessions.json` (a seat needs `enabled`, `mode`, `executor`, `baseUrl`,
   `models`, `credentialRef`). Back it up before an edit.
3. Bridge seat check: `env -i PATH=$PATH HOME=$HOME ANTHROPIC_BASE_URL=http://127.0.0.1:18765
   ANTHROPIC_AUTH_TOKEN=u ANTHROPIC_MODEL=gpt-6-sol claude -p "say pong"`.
4. MiniMax token helper check: `node scripts/mcode-token.js >/dev/null && echo ok` (prints nothing secret).
