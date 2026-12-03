# Unified Claude Code seats: implementation status

The shipped part of [the plan](tasks/TASK-unified-claude-code-plan.md): one registry of eight target seats, a safe
move route with a durable journal, and provider capability reporting. **The feature is off by default**; no existing
session, account-rotation, park/resume, manager or judge path reads it, and no provider was probed.

## What is in the tree

- `unified-seats.js`: the eight fixed seat ids, config normalization (credential **references only**), capability
  derivation, move validation, `resolveLaunch`, and `createUnifiedSeats`.
- `move-transaction.js`: a file-backed move journal (`states` in `move-transaction.js`) with one request per session,
  a per-session lock, persisted intent before side effects, idempotency keys, stale-revision refusal, a `waiting-idle`
  retry, and a restart recovery that verifies an already-started target or rolls back; it never launches a second agent.
- `server.js` (additive): `GET /api/providers`, `GET /api/sessions/:name/move-options`,
  `POST /api/sessions/:name/move`, and a best-effort `recover()` after the first poll. The existing
  `/api/sessions/:name/claude-account` route and `swapClaudeAccount` are unchanged.
- Tests: `test/unified-seats.test.js`, `test/move-transaction.test.js`, `test/unified-routes.test.js`.

State: `$GHOSTY_STATE_DIR/unified-sessions.json` (registry) and `$GHOSTY_STATE_DIR/unified-moves.json` (journal). Both
are absent by default; a missing registry means `enabled: false`.

## The eight seats, as the registry reports them

| Seat | Mode | Billing | Capability in this build |
|---|---|---|---|
| `claude:seat-a` | native (account `default`) | subscription | `ready` when that account has a login, else `blocked` |
| `claude:seat-b` | native (account `team1`) | subscription | `blocked` until the account is configured and logged in |
| `claude:seat-c` | native (account `team2`) | subscription | `blocked` until the account is configured and logged in |
| `anthropic-api:seat-a` | gateway (ref `anthropic-key:api1`) | metered | `blocked`: no credential ref and no verified gateway route |
| `anthropic-api:seat-b` | gateway (ref `anthropic-key:api2`) | metered | `blocked`: no credential ref and no verified gateway route |
| `minimax:main` | legacy | metered | `legacy`: the MiniMax CLI is kept, not a unified seat |
| `codex:main` | legacy | subscription | `legacy`: the Codex CLI is kept, not a unified seat |
| `opencode-go:main` | legacy | metered | `legacy`: the OpenCode CLI is kept, not a unified seat |

A seat whose `enabled` is false stays `disabled`; `moveOptions` lists it with its reason rather than hiding it. A
metered target needs `allowMetered: true` **and** a dashboard-origin request. A gateway target needs a credential
reference **and** `gatewayRouteVerified`; neither is claimed in this build.

## Move semantics (native, proven path)

1. `validateMove` refuses unknown, disabled, legacy, unavailable, metered-unauthorized, model and effort targets and
   returns `noop` for the current seat.
2. The route persists the intent and checks `expectedRevision` (read it from `move-options`) before any side effect.
3. A busy session parks the move at `waiting-idle` (HTTP 202, retryable); a stop failure restores the source.
4. After stop, the target account is attached with the existing resume path, then identity (process id + account) is
   verified before the move commits; queued inputs are delivered once. Verify failure is `failed`, not a false success.
5. Recovery at startup inspects the journal and either commits a target that is already attached or rolls back; it never
   starts an agent.

## Turning it on (owner or operator)

Write `$GHOSTY_STATE_DIR/unified-sessions.json`, for example:

```json
{ "enabled": true, "seats": { "claude:seat-a": { "enabled": true }, "claude:seat-b": { "enabled": true } } }
```

Credential references look like `anthropic-key:api1` (a file at `~/.config/anthropic/api1.key`) or `env:NAME`. A raw
credential value in the config is dropped and reported as a warning.

## Not done here (concrete blockers, no seat silently omitted)

- **Live acceptance of all eight seats has not run.** It needs a separate deployed revision and an independent tester,
  and the owner's confirmation for the account/credential actions below.
- **`anthropic-api:seat-a` / `seat-b`**: an interactive-capable Anthropic API key (or an owner decision on an
  Anthropic-compatible gateway) and a route-verification probe; this build has neither and must not invent them.
- **`minimax:main`, `codex:main`, `opencode-go:main`**: a verified Claude-compatible gateway or translation bridge;
  until then the legacy CLIs stay supported on their existing paths.
- **Frontend**: no new UI; `/api/providers` and `/move-options` are JSON-only. Any later UI change follows the
  frontend review and deployed headless-proof gates.
- **Manager, judges and batch sessions** are not migrated.

## Tests

```sh
npm test -- test/unified-seats.test.js test/move-transaction.test.js test/unified-routes.test.js
```

The route test boots the real server on a temp state dir and a private tmux socket: feature-off safety, the eight seats,
move-options, feature-off refusal, no-op/dry-run/refusal with no journal, missing/stale revision, and no credential value
in the JSON.
