# Unified Claude Code seats: implementation status

The shipped part of [the plan](tasks/TASK-unified-claude-code-plan.md): one registry of eight target seats, a safe
move route with a durable journal, and provider capability reporting. **The feature is off by default**; no existing
session, account-rotation, park/resume, manager or judge path reads it, and no provider was probed.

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

State: `$GHOSTY_STATE_DIR/unified-sessions.json` (registry) and `$GHOSTY_STATE_DIR/unified-moves.json` (journal). Both
are absent by default; a missing registry means `enabled: false`.

Review corrections (2026-12-03, merged `1cd34dcc04b1`): a gateway seat can no longer be selected or launched from a
credential reference plus a verified route; the move forwards and verifies `--model`/`--effort`; an idempotent replay
returns the original failure and a changed payload is `idempotency-mismatch`; waiting moves have `retry`/`cancel` and a
five-second retry sweep with source revalidation; the send queue is the single input owner and holds while a move is
active; the move, legacy account swap, park/resume and auto-park share one session gate; rollback verifies the original
identity and never counts a live target as restored; MiniMax/OpenCode Go billing is `unknown`. The feature remains off
live; `/api/providers` on the deployed revision reports `enabled: false` and all eight seats.

## The eight seats, as the registry reports them

| Seat | Mode | Billing | Capability in this build |
|---|---|---|---|
| `claude:seat-a` | native (account `default`) | subscription | `ready` (default account has a login) |
| `claude:seat-b` | native (account `team1`) | subscription | `ready` (team1 is logged in) |
| `claude:seat-c` | native (account `team2`) | subscription | `ready` (team2 is logged in) |
| `anthropic-api:seat-a` | gateway (ref `anthropic-key:api1`) | metered | `blocked`: no per-session gateway executor in this build |
| `anthropic-api:seat-b` | gateway (ref `anthropic-key:api2`) | metered | `blocked`: no per-session gateway executor in this build |
| `minimax:main` | legacy | **unknown** | `legacy`: the MiniMax CLI is kept, not a unified seat |
| `codex:main` | legacy | subscription | `legacy`: the Codex CLI is kept, not a unified seat |
| `opencode-go:main` | legacy | **unknown** | `legacy`: the OpenCode CLI is kept, not a unified seat |

A seat whose `enabled` is false stays `disabled`; `moveOptions` lists it with its reason rather than hiding it. A
metered target needs `allowMetered: true` **and** a dashboard-origin request. A gateway seat is always `blocked` here:
a credential reference and a verified route are configuration, not an executor, so this build refuses to launch one
under a gateway label. MiniMax and OpenCode Go report billing `unknown` rather than guessing a plan.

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

Credential references look like `anthropic-key:api1` (a file at `~/.config/anthropic/api1.key`) or `env:NAME`. A raw
credential value in the config is dropped and reported as a warning.

## Not done here (concrete blockers, no seat silently omitted)

- **Three of eight seats are ready now**: the three Claude subscriptions (`claude:seat-a/b/c`) report `ready` with
  executor `native-claude-resume`; the accounts and their logins already exist on the box. Live acceptance of all eight
  seats has not run: it needs a separate deployed revision, an independent tester, and the owner's confirmation for the
  account/credential actions below.
- **`anthropic-api:seat-a` / `seat-b`**: an interactive-capable Anthropic API key (or an owner decision on an
  Anthropic-compatible gateway) and a route-verification probe; this build has neither and must not invent them.
- **`minimax:main`, `codex:main`, `opencode-go:main`**: a verified Claude-compatible gateway or translation bridge.
  `raine/claude-code-proxy` is a candidate that translates Codex and OpenCode Go into an Anthropic-shaped API (MiniMax
  is not on its provider list); it is not yet evaluated, installed or proven, so the legacy CLIs stay on their paths.
- **Frontend**: the phase-4 selector ships off by default (merged `5aaf394c4dd8`); its deployed desktop/phone evidence
  needs the feature switched on (phase 5), which is an operator action, not done here. `/api/providers` and
  `/move-options` stay JSON-only until then.
- **Manager, judges and batch sessions** are not migrated.

## Tests

```sh
npm test -- test/unified-seats.test.js test/move-transaction.test.js test/unified-routes.test.js test/unified-selector-ui.test.js
```

The route test boots the real server on a temp state dir and a private tmux socket: feature-off safety, the eight seats,
move-options, feature-off refusal, no-op/dry-run/refusal with no journal, missing/stale revision, model/effort dry-run,
retry/cancel without a journal, and no credential value in the JSON.
