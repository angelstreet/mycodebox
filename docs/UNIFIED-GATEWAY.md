# Unified Claude Code gateway: evaluation and install (phase 3)

The bridge that lets Claude Code drive non-Anthropic providers. Chosen candidate: **`raine/claude-code-proxy`**.
This records the phase-3 selection gate ([plan](tasks/TASK-unified-claude-code-plan.md) §3.4). It changes no launch by
itself. The code default is off; the live seat registry currently has the feature enabled.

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
| Upstream endpoints | Codex `chatgpt.com/backend-api/codex`, OpenCode Go `opencode.ai/zen/go/v1` (others: Kimi, Grok, Cursor). MiniMax Coding Plan uses its own Anthropic-compatible endpoint directly, outside this proxy. |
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

- **Codex** (`codex:main`): the live registry reports the bridge route ready. The bridge owns its provider login; a
  real response and tool round trip have not been independently accepted.
- **OpenCode Go** (`opencode-go:main`): the live registry reports the bridge route ready and the model catalog currently
  lists `opencode-go/deepseek-v4.1-flash`. A real response and tool round trip remain unverified.
- **MiniMax Coding Plan** (`minimax:main`): uses Claude Code's documented Anthropic-compatible endpoint at
  `https://api.minimax.io/anthropic` with a separate M Plan key and model `MiniMax-M4[1m]`; this route does not use this
  proxy. Its executor is in the current implementation branch, but the live key is absent and no request has been made.
- **`anthropic-api:seat-a/b`**: use Claude Code's API-key helper with separate key files. API A is locally configured;
  API B is off, its default key file is absent, and a previously tried alternate key was not accepted for billing.

## Open items (owner)

- **OpenCode Go and Codex**: live bridge and registry checks now report them locally ready, so the older access/region
  and Codex-login notes above are stale. That still does not prove upstream authorization or successful responses;
  confirm with owner-authorized live acceptance before changing access settings or claiming they work end to end.
- **MiniMax and API B**: MiniMax's dedicated key is absent. API B is off; its default key reference is not present and
  a previously tried alternate key was not accepted for billing. Do not copy either key into the registry or repository;
  install or enable them only through the protected credential path after owner authorization.
- **Live round trips**: tool, streaming, interruption, usage/billing and concurrent session isolation remain untested.
