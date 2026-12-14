# Unharnessed sessions (light Claude Code)

Owner 2026-12-06 (harness tick), 2026-12-07 (light mode).

## What it is

The new-session dialog has a **harness** tick, shown for Claude Code only. Ticked (the default) is a normal session:
our rules, hooks, skills, MCP, and Claude Code's full prompt and tool suite. Unticked starts a **light Claude Code**
that leaves the decisions to the model, after Microsoft's Freehand idea
([github.com/microsoft/FreeHand](https://github.com/microsoft/FreeHand)): a short descriptive prompt, one shell tool,
no rules.

## Why

Freehand's benchmarks (December 2026) show that frontier models do better and cost less with a minimal harness:
Opus 5.5 scored 61.9% with Freehand vs 54.9% with Claude Code on Terminal-Bench 4, at about 30% lower cost. With
weaker models (Sonnet, Haiku) the order reverses. So the light mode is for **Opus-class models**. Use the harness for
anything else.

## What an unticked start removes

| Layer | Ticked | Unticked |
|---|---|---|
| Our layer: CLAUDE.md, AGENTS.md, hooks, plugins, skills, MCP | on | off (`--safe-mode`) |
| Claude Code's system prompt | its own long prompt | `bare-mode.md`, about 150 words, descriptive only |
| Tools | the full built-in set | Bash only (`--tools Bash`) |
| Automatic checks typed into the session (done-check, goal, closing) | on | off |

It stays on our Claude subscriptions: no API key, no per-token billing.

## What stays different from Freehand

- **Context:** Claude Code cannot hand context control to the model. Auto-compaction still runs and cannot be turned off.
- **Meter:** the model does not see its own context size, cost and time after each turn.
- **Timeouts:** a Bash call runs for 10 minutes at most. Longer jobs run in the background.

## Rules that still apply

- Without the hooks and the automatic checks, nothing the session says is checked: read its work yourself.
- **Shipping:** a light session has no AGENTS.md, so in any repo the lane knows the server puts one line on it
  (owner 2026-12-07; names main since 2026-12-08; every lane repo and every agent, Claude and the Codex / MiniMax /
  OpenCode / OpenRouter seats, since 2026-12-09, after a virtualpytest session ended "Should I commit and open a PR?").
  Both variants start `when you finish a change, ship it yourself, without asking (no PR, no question): work in this git
  worktree, never the main checkout; run the tests you touched; commit by path; to sync with main, merge it, never rebase a pushed branch; push the branch`, then:
  - a repo auto ship covers (mycodebox): `end STATUS: done (that stop merges the branch into main and deploys it)`;
  - any other lane repo: ``merge it into main with `integrate request <branch>`, adding `--deploy frontend|server|server+frontend|host|full`
    when the change must be deployed; wait with `integrate wait <id>` (in the background); end STATUS: done once it is
    merged (and deployed)``.

  It is appended to the first message, or parked as a note for the next real turn when the session starts without one.
  A folder outside any lane repo gets nothing. Nothing else from AGENTS.md is added.
- Commands run with the session user's permissions. The mode adds no sandbox.
- The setting follows the session: a park and resume, a rotation or a move onto a gateway seat restart it in the
  same light mode.

## Where it lives

- `bare-mode.js`: the flags, in one place (`BARE_FLAGS`).
- `bare-mode.md`: the system prompt. Keep it descriptive: no rules, no workflow.
- `server.js` (new session, gateway move, gateway resume) and `parking.js` (resume) append the flags.
- Tests: `test/no-harness-keep.test.js`, `test/parking.test.js`, `test/new-session-seat-server.test.js`.
