# Unified Claude Code seats — handover (2026-12-03)

Continuation handover for the [plan](tasks/TASK-unified-claude-code-plan.md). The goal: make Claude Code the one
interactive agent, selecting among 3 Claude subscriptions, 2 Anthropic API accounts, MiniMax, Codex and OpenCode Go.
Read [UNIFIED-CLAUDE-CODE.md](UNIFIED-CLAUDE-CODE.md) (shipped design) and [UNIFIED-GATEWAY.md](UNIFIED-GATEWAY.md)
(the bridge) first. This file is the live state and the exact blockers.

## Where it stands: 6 of 8 seats work end to end

| Seat | State | Executor | Proof |
|---|---|---|---|
| `claude:seat-a` (account default) | ready | `native-claude-resume` | live |
| `claude:seat-b` (team1) | ready | `native-claude-resume` | live |
| `claude:seat-c` (team2) | ready | `native-claude-resume` | live |
| `anthropic-api:seat-a` (`individual.key`) | ready | `anthropic-api-key` | pane: "Sonnet 4.6 · API Usage Billing" |
| `codex:main` | ready | `claude-code-proxy` | `claude -p` → `pong` |
| `opencode-go:main` (DeepSeek V4.1 Flash) | ready | `claude-code-proxy` | `claude -p` → `pong` |
| `anthropic-api:seat-b` (`angelstreet.key`) | **blocked** | — | key returns "Credit balance is too low" |
| `minimax:main` | **blocked** | — | no bridge; native `mcode` CLI only |

`/api/providers` on the live dashboard reports this. The feature is **on**; the registry is
`~/.local/state/ghosty/unified-sessions.json` (backup `.bak-20261203`).

## The bridge (Codex + OpenCode Go)

`raine/claude-code-proxy` v0.1.50 (MIT), installed as a user service on `127.0.0.1:18765`
(`~/.local/bin/claude-code-proxy`, unit `~/.config/systemd/user/claude-code-proxy.service`, key in
`~/.config/claude-code-proxy/env` 0600). Built from source with `RUSTFLAGS="-C target-cpu=x86-64"` because the release
binary needs AVX2 and codebox's QEMU CPU has none. Install: `scripts/install-claude-code-proxy.sh`. It owns its own
Codex login (`claude-code-proxy codex auth device`) and reads the OpenCode Go key from the env.

Seats launch Claude Code pointed at the bridge: `ANTHROPIC_BASE_URL=http://127.0.0.1:18765`, model `gpt-6-sol` (Codex)
or `opencode-go/deepseek-v4.1-flash`.

## The two blockers (accounts, not code)

1. **`anthropic-api:seat-b`** — the second API key is `~/.config/anthropic/angelstreet.key` (`sk-ant-api03-…`, an org
   key). It authenticates but the org has **no credit**: `claude -p` answers "Credit balance is too low". `max.admin.key`
   and `team.admin.key` are `sk-ant-admin01-…` **admin** keys, not inference keys. Fix: add credit to the org, or supply
   a second interactive-capable key. Then set the seat's `credentialRef` to `anthropic-key:<name>`.
2. **`minimax:main`** — the MiniMax subscription is the native `mcode` CLI (`~/.local/bin/mcode`, logged in at
   `~/.minimax/auth/prod`), launched as `mcode -m minimax/MiniMax-M3`. The bridge has **no MiniMax provider**. Options:
   (a) find/verify a MiniMax→Anthropic bridge, or (b) route MiniMax through OpenCode Go's `minimax-m3` (currently
   "Model access is disabled" on the Go page), or (c) accept MiniMax stays a legacy CLI.

## Accounts the owner provided (verified)

- 3 Claude subscriptions: `default` (`~/.claude`), `team1`, `team2` (`~/.claude-accounts/<id>/.credentials.json`).
- 2 Anthropic API keys: `individual` (works) and `angelstreet` (org, no credit). Admin keys exist but are not inference.
- MiniMax: `mcode` CLI login (`~/.minimax/auth/prod`).
- OpenCode Go: key in `~/.local/share/opencode/auth.json` (`opencode-go.key`); region now Global, DeepSeek V4.1 Flash
  enabled. `glm-5.3`, `minimax-m3`, `deepseek-v4-pro` still "Model access is disabled" on the Go page.

## Code shipped (all merged to main)

- `unified-seats.js`: seat registry, capability, `validateMove`, `resolveLaunch`; executors `native-claude-resume`,
  `claude-code-proxy`, `anthropic-api-key`.
- `move-transaction.js`: durable move journal; `server.js`: `/api/providers`, `move-options`, `move`/retry/cancel, the
  bridge health probe, `unifiedStart` for native + bridge + API seats.
- `public/app.js`: the phase-4 seat selector (off until enabled).
- Tests: `test/unified-seats.test.js`, `test/move-transaction.test.js`, `test/unified-routes.test.js`,
  `test/unified-selector-ui.test.js`.

## How to continue

1. `curl -s http://127.0.0.1:7777/api/providers` — see the seats and the bridge health.
2. To test a seat: `env -i PATH=$PATH HOME=$HOME ANTHROPIC_BASE_URL=http://127.0.0.1:18765 ANTHROPIC_AUTH_TOKEN=u
   ANTHROPIC_MODEL=gpt-6-sol claude -p "say pong"`.
3. Registry edits: `~/.local/state/ghosty/unified-sessions.json` (a seat needs `enabled`, `mode`, `executor`,
   `baseUrl`, `models`, `credentialRef`).
4. Finish seat-b (credit/key) and MiniMax (route), then run the independent Section 8 tester on the deployed SHA.
