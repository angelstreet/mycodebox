# Unified Claude Code gateway: evaluation and install (phase 3)

The bridge that lets Claude Code drive non-Anthropic providers. Chosen candidate: **`raine/claude-code-proxy`**.
This records the phase-3 selection gate ([plan](tasks/TASK-unified-claude-code-plan.md) §3.4). It changes no launch by
itself; the unified feature stays off until the seat registry is switched on.

## The candidate, pinned

| Field | Value |
|---|---|
| Project | `raine/claude-code-proxy` (github.com/raine/claude-code-proxy) |
| Version | `v0.1.50` (2026-11-28) |
| License | MIT |
| Language | Rust (edition 2024) |
| Footprint | one static-ish binary (~24 MB), one user service, `127.0.0.1:18765` |
| Config | `~/.config/claude-code-proxy/` (`config.json`, provider auth) |
| State | `~/.local/state/claude-code-proxy/` (`proxy.log` JSONL, redacts credentials; traffic capture off by default) |
| Upstream endpoints | Codex `chatgpt.com/backend-api/codex`, OpenCode Go `opencode.ai/zen/go/v1` (others: Kimi, Grok, Cursor) |
| Auth ownership | the proxy owns its own provider credentials; it does **not** read native `~/.codex` or OpenCode stores |
| Maintenance | upstream releases often; pin the version and re-run the protocol cases before upgrading |

## Why a source build (codebox)

The published `linux-amd64` release is compiled for a CPU with AVX2. codebox is a QEMU VM whose CPU has **no AVX**
(`sse4_2` max), so the release binary dies with `SIGILL` on the first request. `scripts/install-claude-code-proxy.sh`
builds `v0.1.50` from source with `RUSTFLAGS="-C target-cpu=x86-64"`; that binary runs here and proxies correctly.

## What is installed

- `~/.local/bin/claude-code-proxy` (baseline build).
- `~/.config/claude-code-proxy/env` (0600): `OPENCODE_API_KEY` from the owner's OpenCode Go login.
- `~/.config/systemd/user/claude-code-proxy.service` (user unit; `Linger=yes` on the box).
- Listener: `127.0.0.1:18765`, no client auth (loopback only — keep it loopback).

## §3.4 gate

| Requirement | Status |
|---|---|
| local/private listener | yes, `127.0.0.1` default; **no client auth** — loopback only |
| per-session selection | routing per request by model id (`x-claude-code-session-id` for continuity); one provider credential is shared across sessions, so two tasks are session-routed, not credential-isolated |
| streaming and cancellation | yes |
| correct tool ids/results | translated (Claude function tools ↔ provider tools) |
| capability mapping | registered model catalog; unknown ids rejected locally |
| safe token refresh | yes (proxy-owned credentials) |
| health signals | monitor TUI + structured log; no dedicated `/health` route |
| bounded retries | transport fallback only before an upstream request is sent |
| no credential/transcript logging by default | logs redact known credential keys; traffic capture off by default (must stay off) |
| reversible install through the lane | `scripts/install-claude-code-proxy.sh` + `systemd/claude-code-proxy.service` |

## Supported seats and gaps

- **Codex** (`codex:main`): supported; needs the proxy's **own** ChatGPT (Plus/Pro) device login — not the native
  `~/.codex` store.
- **OpenCode Go** (`opencode-go:main`): supported; needs the OpenCode Go API key (configured). Its catalog also exposes
  MiniMax models (`opencode-go/minimax-m3`, …), so a MiniMax route may exist through OpenCode Go billing.
- **MiniMax** (`minimax:main`): no dedicated provider in the proxy; only reachable, if at all, via OpenCode Go's models.
- **`anthropic-api:seat-a/b`**: not a bridge case — they need an interactive-capable Anthropic API key.

## Open items (owner)

- **OpenCode Go account**: requests are refused with *"Model access is disabled"* and *"hosted outside Europe and the
  United States — select Global"*. Enable model access and the region in the OpenCode Go console.
- **Codex**: run `claude-code-proxy codex auth device` and complete the login.
- Then the ghosty gateway seats can be wired (`resolveLaunch` → `ANTHROPIC_BASE_URL=http://127.0.0.1:18765`) and a real
  tool round trip proven.
