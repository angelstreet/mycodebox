# TASK-280 — Boards, Bots and Pages inside mycodebox

Harness task id: `T-261203-c34f84` (separate technical record; this number is the visible one).

**Goal:** mycodebox gets three owner-only areas: **Boards** (GitHub issues of chosen repos as a board), **Bots**
(chat with a bot backend: a local CLI, an OpenClaw agent on another box over ssh, or a webhook bot such as Grok), and
**Pages** (the published pages, refreshed from the dashboard). Every new route sits behind an owner login, and no
token or key ever reaches the browser, a log or this public repo.

## Phases

| Phase | What | State |
|---|---|---|
| 0 | Owner login, CSRF gate, secrets store, config validation | **Done** 2026-12-03 (live, landed) |
| E | Evaluate each bot backend for real before the bot design is frozen | OpenClaw and Hermes done (adopt); Grok waits for the owner |
| 1 | Boards (read GitHub issues of a sandbox repo) | Waits for the owner: a fine-grained GitHub token for a sandbox repo |
| 2 | Board writes (labels, comments, moves) | After 1 |
| 3 | Bots core (threads, history, backends behind one interface) | After 2 |
| 4A | Local CLI bots, then the OpenClaw `remote-cli` backend | After 3 |
| 4B | Webhook bots (Grok) | After E for Grok |
| 5 | Pages refresh from the dashboard | After 0 |

## Phase 0 — done when (all met 2026-12-03)

1. A1: `/api/boards`, `/api/bots` answer 401 without a login and 200 with one; existing routes unchanged.
2. A2: a login or write without the dashboard's own Origin, or without the matching CSRF header, is 403.
3. A3: 5 wrong tokens from one client in 10 minutes, then 429.
4. A4: a secrets folder wider than 0700 or a secret file wider than 0600 makes the routes 503 with the `chmod` fix.
5. A5: the owner token appears in no answer body or header.
6. A6: an invalid `boards.json` / `bots.json` is refused, naming each wrong field; a bot may never use the owner's own
   `main` OpenClaw agent.

**Proof:** A1, A2, A3, A5 on the live tailnet dashboard; A4, A6 on a throwaway server of main `5459c391` (temp
state, own port and tmux). Tests: `test/auth.test.js`, `test/secrets-store.test.js`, `test/boards-config.test.js`.
Integration `int-1a23c8648ebfd0819` (merged at `4ec3945e`, landed after main was fixed at `5459c391`); release note
in `docs/RELEASE-NOTES.md`.

## Phase E — bot backend evaluation

- **OpenClaw:** adopt. Replies in 6-8 s, memory works within one agent. A turn always goes to the agent's `main`
  session whatever session id is sent, so the design is **one dedicated OpenClaw agent per bot**, validated before a
  send; empty output or a non-zero exit is a failure; ssh with a connect timeout; never `--deliver`.
- **Grok:** waits for the owner: a throwaway webhook and key, and the reply channel. The dashboard is tailnet-only
  and the repo's rule forbids a public tunnel, so a Grok callback cannot reach it; recommended reply channel: issue
  comments in the sandbox repo.
- **Hermes:** adopt (owner's choice of host: the same VM as OpenClaw, in its own folder with its own home and Python).
  Replies in about 2 s at about 2.5k input tokens per turn. Unlike OpenClaw, threads stay apart: one Hermes session
  per bot thread, resumed by the session id Hermes reports in its usage file. One-shot mode approves tool actions by
  itself, so a bot always runs with an explicit minimal toolset. Model is chosen per call. A timeout writes no usage
  file and maps to a failure. Ticket T30c, criterion L7.

## Open for the owner

- Fine-grained GitHub token for a sandbox repo, and the sandbox repo itself (Phase 1).
- Grok throwaway webhook + key, and the reply channel choice (Phase E / 4B).

## Notes

- The live cookie has no `Secure` flag because the live `PUBLIC_URL` is `http://`; `Secure` is set when it is https.
- Design and test plans are kept outside the repo (they name private hosts); this doc holds the public summary.
