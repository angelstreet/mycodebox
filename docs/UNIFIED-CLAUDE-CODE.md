# Unified Claude Code seats: implementation status

The shipped implementation in [the plan](tasks/TASK-unified-claude-code-plan.md) has one registry of eight target
seats, a safe move route with a durable journal, and provider capability reporting. The code default remains off;
the live registry currently enables the feature. A live `/api/providers` check on 2026-12-03 found six locally
selectable seats and two gaps. “Ready” below means the local login/key/bridge check passes; it is not proof of a real
provider response or full acceptance.

## What is in the tree

- `unified-seats.js`: the eight fixed seat ids, config normalization (credential **references only**), capability
  derivation, move validation, `resolveLaunch`, and `createUnifiedSeats`.
- `move-transaction.js`: a file-backed move journal (`states` in `move-transaction.js`) with one request per session,
  a per-session lock shared with the legacy account swap and park/resume paths, persisted intent before side effects,
  idempotency keys bound to the payload, stale-revision refusal, a `waiting-idle` retry/cancel path, and a restart
  recovery that verifies an already-started target or rolls back; it never launches a second agent.
- `server.js` (additive): `GET /api/providers`, `GET /api/sessions/:name/move-options`, `GET /api/sessions/:name/move`,
  `POST /api/sessions/:name/move`, `POST /api/sessions/:name/move/retry`, `POST /api/sessions/:name/move/cancel`, a
  five-second `retryWaiting` sweep, and a best-effort `recover()` after the first poll. The existing
  `/api/sessions/:name/claude-account` route and `swapClaudeAccount` keep their behaviour but take the same gate.
- `public/app.js` (phase 4, merged `5aaf394c4dd8`): when `GET /api/providers` reports the feature on, the account badge
  opens a seat selector (`move-options`, then `move` with `expectedRevision` and an idempotency key); a `waiting-idle`
  move (HTTP 202) is reported, never claimed done. Off by default, so the legacy account sheet is unchanged.
- Tests: `test/unified-seats.test.js`, `test/move-transaction.test.js`, `test/unified-routes.test.js`,
  `test/unified-selector-ui.test.js`.
- This change adds key-backed Anthropic-compatible endpoint launches for MiniMax Coding Plan, and gives both Anthropic
  API seats explicit per-session API-key executors. The MiniMax key is read from its protected key file inside the child
  shell; the key is not embedded in tmux command text or settings JSON. The seat stays off by default.

State: `$GHOSTY_STATE_DIR/unified-sessions.json` (registry) and `$GHOSTY_STATE_DIR/unified-moves.json` (journal). Both
are absent by default; a missing registry means `enabled: false`.

Review corrections (2026-12-03, merged `1cd34dcc04b1`): a gateway seat can no longer be selected or launched from a
credential reference plus a verified route; the move forwards and verifies `--model`/`--effort`; an idempotent replay
returns the original failure and a changed payload is `idempotency-mismatch`; waiting moves have `retry`/`cancel` and a
five-second retry sweep with source revalidation; the send queue is the single input owner and holds while a move is
active; the move, legacy account swap, park/resume and auto-park share one session gate; rollback verifies the original
identity and never counts a live target as restored; at that point MiniMax/OpenCode Go billing was `unknown`. Billing
is `metered` for Anthropic API, `subscription` for native Claude, Codex, OpenCode Go and the dedicated MiniMax Coding
Plan path; unknown usage/cost remains unknown. The MiniMax launcher is implemented, but its provider has not been
live-probed.

## The eight seats, as the registry reports them

| Seat | Mode | Billing | Capability in this build |
|---|---|---|---|
| `claude:seat-a` | native (account `default`) | subscription | `ready` (default account has a login) |
| `claude:seat-b` | native (account `team1`) | subscription | `ready` (team1 is logged in) |
| `claude:seat-c` | native (account `team2`) | subscription | `ready` (team2 is logged in) |
| `anthropic-api:seat-a` | gateway (`anthropic-api-key`) | metered | `ready` on live registry; key file present; live response not acceptance-tested |
| `anthropic-api:seat-b` | gateway (`anthropic-api-key`) | metered | `blocked` on live registry: seat disabled; default `api2` file absent; a previously tried alternate key was not accepted for billing |
| `minimax:main` | gateway (`anthropic-compatible-key`) | subscription | `blocked` on live registry before this change: legacy; MiniMax key file absent |
| `codex:main` | gateway (`claude-code-proxy`) | subscription | `ready` on live registry; live response not acceptance-tested |
| `opencode-go:main` | gateway (`claude-code-proxy`) | subscription | `ready` on live registry; live response not acceptance-tested |

A seat whose `enabled` is false stays disabled; `moveOptions` lists it with its reason rather than hiding it. A metered
target needs `allowMetered: true` and a dashboard-origin request. The API seats use independent key references
(`api1` and `api2`) and Claude Code's API-key helper. MiniMax uses its documented Anthropic-compatible endpoint at
`https://api.minimax.io/anthropic`, bearer-token auth from `~/.config/anthropic/minimax.key`, and the documented
`MiniMax-M4[1m]` model. Its default remains disabled until its credential is installed and live acceptance passes.
Codex and OpenCode Go use their bridge-owned credentials; each is a different provider seat/model selection.

## Move semantics (native, proven path)

1. `validateMove` refuses unknown, disabled, legacy, unavailable, metered-unauthorized, model and effort targets and
   returns `noop` for the current seat.
2. The route persists the intent and checks `expectedRevision` (read it from `move-options`) before any side effect.
3. A busy session parks the move at `waiting-idle` (HTTP 202); the retry sweep or the explicit retry route revalidates
   the source identity, and cancel is allowed only before any side effect. A stop failure verifies the source and reports
   `rolled-back` only when the original process is really back.
4. After stop, the target account is attached with the existing resume path, and the selected `--model` / `--effort` are
   forwarded and verified on the live process before the move commits. Pending input stays in the send queue, which is
   the single delivery owner and keeps the original actor and durable acknowledgement; the move does not retype it.
5. Recovery at startup inspects the journal and either commits a target that is already attached or rolls back; it never
   starts an agent. A target process is never mistaken for the source during rollback.

## Turning it on (owner or operator)

Write `$GHOSTY_STATE_DIR/unified-sessions.json`, for example:

```json
{ "enabled": true, "seats": { "claude:seat-a": { "enabled": true }, "claude:seat-b": { "enabled": true } } }
```

Credential references look like `anthropic-key:api1` (a file at `~/.config/anthropic/api1.key`) or `env:NAME`. The
default API B reference is `anthropic-key:api2`; MiniMax uses `anthropic-key:minimax`. Store each key in its own protected
file. A raw credential value in the config is dropped and reported as a warning. Keep API seats disabled unless the
owner has authorized their metered use.

## Not done here (concrete blockers, no seat silently omitted)

- **Two of eight seats remain unavailable on the live box**: API B is off; its default `api2` file is absent and a
  previously tried alternate key was not accepted for billing. MiniMax's `minimax` credential file is absent. These
  account/credential steps require owner authorization; no new provider call or account funding was attempted.
- **Live provider acceptance remains open for all eight seats.** Local readiness is not a real response, tool call,
  file operation, billing verification or account-isolation test. Do not send live requests until the owner authorizes
  the provider usage; a separate tester must run Section 8 on the deployed revision.
- **Codex/OpenCode Go bridge**: `/api/providers` reports both locally ready, but the prior `UNIFIED-GATEWAY.md` notes
  contain stale setup blockers. Reconcile them against current live model/access evidence before claiming acceptance.
- **Frontend**: the selector is enabled by the live registry; deployed desktop/phone evidence and automatic graphical
  review have not been recorded for this acceptance task.
- **Manager, judges and batch sessions** are not migrated.

## Tests

```sh
npm test -- test/unified-seats.test.js test/move-transaction.test.js test/unified-routes.test.js test/unified-selector-ui.test.js
```

The route test boots the real server on a temp state dir and a private tmux socket: feature-off safety, the eight seats,
move-options, feature-off refusal, no-op/dry-run/refusal with no journal, missing/stale revision, model/effort dry-run,
retry/cancel without a journal, and no credential value in the JSON.
