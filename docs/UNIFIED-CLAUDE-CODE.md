# Unified Claude Code seats: implementation status

The shipped implementation in [the plan](tasks/TASK-284-unified-claude-code-plan.md) has one registry of nine target
seats, a safe move route with a durable journal, and provider capability reporting. The code default remains off;
the live registry currently enables the feature. A live `/api/providers` check on 2026-12-03 found six locally
selectable seats and two gaps. “Ready” below means the local login/key/bridge check passes; it is not proof of a real
provider response or full acceptance.

## What is in the tree

- `unified-seats.js`: the nine fixed seat ids, config normalization (credential **references only**), capability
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
  move (HTTP 202) is reported, never claimed done. Every eligible seat with models shows a model dropdown in its row,
  offering the same choices as the New session dialog, and preselecting its documented default (`minimax:main` ->
  `MiniMax-M3[1m]`, a native Claude seat -> `sonnet`); the chosen model travels in the move request. Codex and OpenCode
  use the New session catalogs; the OpenCode row shows those names while its value is the `opencode-go/<model>` id the
  bridge runs, and the bridge's `/v1/models` allow-list keeps out a choice it would refuse. The two Anthropic API-key
  seats are hidden from the sheet (not switchable, owner 2026-12-05), though the capability table still lists them. Each
  row is one line: the usage-table name, the dropdown and the Switch button. Off by default, so the legacy account sheet is unchanged.
- Tests: `test/unified-seats.test.js`, `test/move-transaction.test.js`, `test/unified-routes.test.js`,
  `test/unified-selector-ui.test.js`.
- This change adds key-backed Anthropic-compatible endpoint launches for MiniMax Coding Plan, and gives both Anthropic
  API seats explicit per-session API-key executors. The MiniMax key is read from its protected key file inside the child
  shell; the key is not embedded in tmux command text or settings JSON. The seat stays off by default.
- MiniMax subscription (2026-12-03): `minimax:main` now defaults to executor `anthropic-compatible-login` with
  `credentialRef: "mcode-login:en"`. The MiniMax subscription is the `mcode` CLI login (OAuth, audience
  `agent-backend`), and its backend `https://agent.minimax.io/mavis/api/v1/llm` speaks the Anthropic Messages API with
  that bearer token, so no separate API key is needed. The session's settings file sets
  `apiKeyHelper` to `scripts/mcode-token.js`, which prints mcode's current token (read-only on mcode's store) and, when
  it has expired, runs one tiny `mcode exec` so mcode refreshes its own login. Claude Code re-runs the helper every
  5 minutes (`CLAUDE_CODE_API_KEY_HELPER_TTL_MS`) and on a 401. Checked: with the helper set, only the helper token is
  sent (the default account's Claude login is not), and a live Claude Code run on `MiniMax-M4` read and wrote a file.
  Models: `MiniMax-M4`, `MiniMax-M3[1m]`, `MiniMax-M3.1-Flash`. M3 is listed with the `[1m]` tag (a request for plain `MiniMax-M3` resolves to it): Claude Code then uses M3's real 1M window and the launch sets `CLAUDE_CODE_AUTO_COMPACT_WINDOW=1000000` (other models keep 524288), so M3 sessions no longer auto-compact at ~166K. The key-file executor (`anthropic-compatible-key`) remains
  for a MiniMax platform API key, set explicitly in the registry.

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

## The nine seats, as the registry reports them

| Seat | Mode | Billing | Capability in this build |
|---|---|---|---|
| `claude:seat-a` | native (account `default`) | subscription | `ready` (default account has a login) |
| `claude:seat-b` | native (account `team1`) | subscription | `ready` (team1 is logged in) |
| `claude:seat-c` | native (account `team2`) | subscription | `ready` (team2 is logged in) |
| `anthropic-api:seat-a` | gateway (`anthropic-api-key`) | metered | `ready` on live registry; key file present; live response not acceptance-tested |
| `anthropic-api:seat-b` | gateway (`anthropic-api-key`) | metered | live registry points it at `anthropic-key:angelstreet` (a second org, separate from seat A); wired and selectable, but that org has no credit, so a request answers "Credit balance is too low" until it is funded |
| `minimax:main` | gateway (`anthropic-compatible-login`) | subscription | `ready` while `mcode` is signed in; live Claude Code response and file round trip on `MiniMax-M4` (2026-12-03) |
| `codex:main` | gateway (`claude-code-proxy`) | subscription | `ready` on live registry; live response not acceptance-tested |
| `opencode-go:main` | gateway (`claude-code-proxy`) | subscription | `ready` on live registry; live response not acceptance-tested |
| `openrouter:main` | gateway (`anthropic-compatible-key`, `https://openrouter.ai/api`) | metered (OpenRouter credit; `:free` models cost nothing) | `ready` while `~/.config/anthropic/openrouter.key` (0600, a copy of the dashboard's `OPENROUTER_API_KEY`) exists; context 128k (`compactWindow: 131072`); added 2026-12-03 |

A seat whose `enabled` is false stays disabled; `moveOptions` lists it with its reason rather than hiding it. A metered
target needs `allowMetered: true` and a dashboard-origin request. The API seats use independent key references
(`api1` and `api2` by default; the live registry uses `individual` and `angelstreet`) and Claude Code's API-key helper.
MiniMax uses the subscription login described above (`mcode-login:en`); its default seat is disabled until the registry
turns it on.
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

## New sessions start on Claude Code (owner 2026-12-03)

Every new session starts as Claude Code. A dashboard start (`POST /api/sessions`) or a `cbsession -p` asking for
`codex`, `minimax`, `opencode` or `openrouter` starts Claude Code on that provider's gateway seat (`codex:main`,
`minimax:main`, `opencode-go:main`, `openrouter:main`; OpenRouter from the dashboard only); `claude` and `bash` are unchanged. `cbsession -S SEAT` names any gateway seat directly.

- One builder (`unified-launch.js`, `gatewayCommand`) serves moves, dashboard starts and `cbsession`
  (`scripts/unified-launch.js`). Credentials never enter the command: keys and the MiniMax token come through
  apiKeyHelper settings (mode 0600) or the key file.
- The launched process carries `GHOSTY_UNIFIED_SEAT=<seat>`; the dashboard reads it from `/proc/<pid>/environ`, so the
  Move dialog shows the right current seat with no move record.
- A requested model the seat does not list falls back to the seat's first model.
- OpenRouter's key is read by the child shell from its key file. When the key in the dashboard's `.env` is rotated, copy it
  again into `~/.config/anthropic/openrouter.key` (mode 0600). A free model can be rate-limited upstream; that is
  OpenRouter's answer, not a launch failure.
- A seat that is not ready refuses the start with its reason (dashboard 409, `cbsession` exit 2). No silent fallback.
- The old CLI stays reachable: `CBSESSION_LEGACY_PROVIDER=1 cbsession -p ...` or `"legacyAgent": true` on the dashboard API.
  With the feature turned off (`enabled: false`) every start uses the old CLI.

## Turning it on (owner or operator)

Write `$GHOSTY_STATE_DIR/unified-sessions.json`, for example:

```json
{ "enabled": true, "seats": { "claude:seat-a": { "enabled": true }, "claude:seat-b": { "enabled": true } } }
```

Credential references look like `anthropic-key:api1` (a file at `~/.config/anthropic/api1.key`) or `env:NAME`. The
default API B reference is `anthropic-key:api2`; MiniMax uses `mcode-login:en` (the `mcode` CLI login, no key file). Store each key in its own protected
file. A raw credential value in the config is dropped and reported as a warning. Keep API seats disabled unless the
owner has authorized their metered use.

## Not done here (concrete blockers, no seat silently omitted)

- **API B has no credit**: it is wired to the angelstreet org key (owner 2026-12-03: "we dont need credit to integrate
  our existing 2 api key"); a live response needs that org funded. MiniMax runs on the subscription login.
- **Live provider acceptance remains open for all nine seats.** Local readiness is not a real response, tool call,
  file operation, billing verification or account-isolation test. Do not send live requests until the owner authorizes
  the provider usage; a separate tester must run Section 8 on the deployed revision.
- **Codex/OpenCode Go bridge**: `/api/providers` reports both locally ready, but the prior `UNIFIED-GATEWAY.md` notes
  contain stale setup blockers. Reconcile them against current live model/access evidence before claiming acceptance.
- **Frontend**: the selector is enabled by the live registry; deployed desktop/phone evidence and automatic graphical
  review have not been recorded for this acceptance task.
- **Manager, judges and batch sessions** are not migrated.
- **Automatic seat choice** for new sessions is planned, not built: [TASK-286](tasks/TASK-286-auto-router.md).

## Tests

```sh
npm test -- test/unified-seats.test.js test/move-transaction.test.js test/unified-routes.test.js test/unified-selector-ui.test.js
```

The route test boots the real server on a temp state dir and a private tmux socket: feature-off safety, the nine seats,
move-options, feature-off refusal, no-op/dry-run/refusal with no journal, missing/stale revision, model/effort dry-run,
retry/cancel without a journal, and no credential value in the JSON.
