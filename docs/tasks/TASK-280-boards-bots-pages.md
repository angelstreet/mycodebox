# TASK-280 — Boards, Bots and Pages inside mycodebox

Harness task id: `T-261203-c34f84` (separate technical record; this number is the visible one).

**Goal:** mycodebox gets three owner-only areas: **Boards** (GitHub issues of chosen repos as a board), **Bots**
(chat with bots: native agent sessions, and **Hermes as the owner's linked bot, instead of Grok Bot** (owner
2026-12-05); OpenClaw stays as a second linked backend), and
**Pages** (the published pages, refreshed from the dashboard). There is no login (removed by owner request 2026-12-05: Tailscale is the gate), and no
token or key ever reaches the browser, a log or this public repo.

## Phases

| Phase | What | State |
|---|---|---|
| 0 | Owner login, CSRF gate, secrets store, config validation | **Done** 2026-12-03 (live, landed); **login, token, cookie and CSRF removed 2026-12-05 by owner request**, the strict same-origin check on writes stays |
| E | Evaluate each bot backend for real before the bot design is frozen | **Done**: OpenClaw and Hermes adopted; Grok dropped 2026-12-05 |
| 1 | Boards (read GitHub issues of a sandbox repo) | Ready: uses the GitHub login already on the box (reads all the boards); the builder creates the sandbox repo |
| 2 | Board writes (labels, comments, moves) | After 1 |
| 3 | Bots core (threads, history, backends behind one interface) | After 2 |
| H | Bots tab with Hermes bots (T30c, T30d), built before Phases 1-3 | **Built** 2026-12-05 (branch `feat/bots-tab-hermes`); the tab became bots in the session list (`feat/bots-in-sidebar`) |
| S | Shared bot setup: one root (skills, tools, connectors, personality) all Hermes bots use, plus each bot's own | **Built** 2026-12-06 (branch `feat/bots-shared-two`), with the first two bots |
| T | Tailscale on the OpenClaw VM so the Mac, phone, codebox and Proxmox reach it directly | **Next** (owner 2026-12-05); needs the owner's Tailscale sign-in |
| 4A | Local CLI bots and the OpenClaw `remote-cli` backend (shown as disabled rows until then) | After 3 |
| 4B | Webhook bots (Grok) | **Parked** 2026-12-05: Hermes instead of Grok Bot |
| 5 | Pages refresh from the dashboard | After 0 |

## Phase 0 — done when (all met 2026-12-03; A1, A3, A5 and the CSRF part of A2 are void since the login was removed 2026-12-05: the routes answer 200 with no cookie, a write without the dashboard's own Origin is still 403)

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
- **Grok:** dropped 2026-12-05 (Hermes instead of Grok Bot). It also could not call back into a tailnet-only dashboard.
- **Hermes:** adopt (owner's choice of host: the same VM as OpenClaw, in its own folder with its own home and Python).
  Replies in about 2 s at about 2.5k input tokens per turn. Unlike OpenClaw, threads stay apart: one Hermes session
  per bot thread, resumed by the session id Hermes reports in its usage file. One-shot mode approves tool actions by
  itself, so a bot always runs with an explicit minimal toolset. Model is chosen per call. A timeout writes no usage
  file and maps to a failure. Ticket T30c, criterion L7.

## Hermes bots in the app (design, 2026-12-05)

- **Where:** the Bots tab (`Sessions | Boards | Bots | Pages`). The sidebar has a **Hermes** group next to the native
  bots; each bot is one row with the usual status dot and unread badge, usually bound to a project.
- **One bot = one Hermes profile; one thread = one Hermes session.** A profile is an isolated Hermes instance with its
  own memory, skills, connectors and settings. Checked live: a fact saved in one profile's memory is unknown to another.
- **Memory:** Hermes's built-in long-term memory per profile, shown read-only in the bot's Settings with Clear/Export.
- **Skills:** per profile; listed with on/off, installs from a registry by the owner only; skills the bot learns show up
  in the same list.
- **Tools and connectors:** an explicit tool allowlist per bot (one-shot mode approves tool actions by itself, so the
  allowlist is the only gate; terminal, files, browser off by default). Connectors that hold an account are added by
  the owner only. Chat-app channels stay off: replies go to mycodebox.
- **Settings:** name, project, model (per call), tools, personality text, memory, skills, connectors, delete bot.
- Ticket T30d, criterion L8.

## Phase H — Bots tab with Hermes bots (built 2026-12-05)

- **Tab:** a `Bots` button in the board's top bar (unread badge) opens a full-screen view with `Sessions | Bots` tabs;
  deep link `/?bots=1&bot=<id>`. Three columns as in the mockup (list, chat, settings panel); one column at a time on a
  phone. Native and Linked rows show disabled until their backends exist.
- **Create / delete:** `+ New Hermes bot` runs `hermes profile create mcb-<id> --clone --no-alias` on the Hermes host;
  Delete (confirm) runs `hermes profile delete -y mcb-<id>` and drops the bot's work folder and its threads here.
- **Turn:** one at a time per bot. Send = `working`; the reply = `done` + unread + toast (when the view is open) + push
  (quiet hours respected); opening the bot = `idle`; a timeout, ssh down, a Hermes failure or an empty reply = `failed`
  with the reason in the thread. Each thread resumes its own Hermes `session_id`; `+ New thread` starts a new one.
- **Every call** passes `-p mcb-<id>` and only the bot's allowlisted `-t` toolsets (default
  `todo,memory,session_search,skills`; messaging toolsets are never allowed). The text goes over stdin, never the
  command line.
- **Settings panel:** name, project, model, personality (`SOUL.md`); Memory (read-only, Clear with confirm); Skills
  (list); Tools (toggles, risky ones in red). No secret reaches the browser (answers go through `redact()`).
- **Tracing:** each turn is a Langfuse trace (tags `agent:hermes`, `bot:`, `project:`, `thread:`, `model:`).
- Code: `bots-model.js` (pure), `bots-service.js`, `boards-bots-routes.js`, `public/bots-view.js`. Tests:
  `test/bots-model.test.js`, `test/bots-service.test.js`, `test/bots-view.test.js`.
- Proof: unit tests, a live run on a `mcbtest` profile (create, two turns with resume, memory, skills, timeout; profile
  deleted after), and a headless run of the whole UI on a temp-state dashboard with a fake Hermes host (desktop and
  phone width).

## Phase S — shared bot setup (built 2026-12-06, owner 2026-12-05)

Today each new bot is a one-time copy (`--clone`) of the default Hermes profile, the default toolsets are fixed in
`bots-model.js`, and nothing is shared between bots. Owner: a root setup all bots use, then each bot's own on top.

| Layer | Skills | Tools | Connectors (MCP) | Personality |
|---|---|---|---|---|
| Shared (all bots) | one folder on the VM, `~/hermes/shared/skills`, mounted in every profile through Hermes `skills.external_dirs` (live, no copy) | default on/off list, editable in the app (moves out of the code) | shared `mcp_servers` list kept by mycodebox | base personality text |
| Per bot | the profile's own skills; Hermes already prefers a profile's own skill over an external one with the same name | switches on top of the shared list | extra servers | its own SOUL.md additions |

- Connectors: Hermes keeps `mcp_servers` per profile only, so mycodebox merges shared + per-bot into each profile's
  `config.yaml` on save and on every shared change. Secrets for connectors stay on the VM, never in the browser or the repo.
- UI: a "Shared" row at the top of the bot list with the same four tabs; a bot's panel marks each item "shared" or "own".
- Done when: a skill added to the shared folder shows in every bot without a restart; a per-bot skill of the same name wins;
  a shared tool or connector change reaches all bots, a per-bot change only that bot; unit tests for the merge; one live check
  on two `mcbtest*` profiles (deleted after); this doc, the explainer page and REFERENCE updated.

- **Built** 2026-12-06 (`feat/bots-shared-two`): `bots-shared.js` + `scripts/hermes/`; REFERENCE "Shared bot setup". Live
  checks on `mcbtest1` (deleted): a shared skill shows with no restart, the own skill of the same name wins, a connector is
  reachable only through `-t mcp-<id>` and cannot reach the terminal, a forced main failure answers from Flash.

## Bots in the session list (owner 2026-12-05, replaces the Bots tab/button layout)

Mockup: `docs/mockups/bots-in-sidebar.html`. Owner: a Bots button implies switching between sessions and bots, but a bot is a
dedicated session that starts other sessions we follow like threads.

- No Bots tab or Bots button. The bot icon in the session list header is a **filter**: on, the list shows only bots and their threads.
- **One bot per project**, listed as the first row of its project group, with a bot icon. It opens as a card like any session.
- The sessions a bot starts (cbsession) sit **under it, indented, like threads**, with their own status dots; a tap opens that session.
- **Pinned bots** and **Pinned sessions** are two separate groups at the top. A pinned bot shows with its threads.
- The bot's settings, memory, skills and tools open from a gear on its card (the panel already built).
- **Built** 2026-12-05 (branch `feat/bots-in-sidebar`, owner approved the mockup): the list plan is `public/side-plan.js`
  (`test/side-plan.test.js`); a session started with `CBSESSION_BY=bot:<id>` is that bot's thread; the bot card is the
  Bots view in card mode; the top-bar Bots button is gone; `/?bots=1&bot=<id>` still opens the bot.

## One message bar for bots and sessions (built 2026-12-06, owner 2026-12-06)

- The bot card has **no input of its own**. Picking a bot (list row, its card, or the bar's target picker, which has a
  `Bots` group) points the dashboard's normal bar at it: the target chip shows the bot icon and name; Send posts to the
  thread on screen through `POST /api/bots/:id/send` (no thread = a new one). Picking a session closes the card and the
  bar targets that session as before.
- Voice, prompt chips and paste/drop work as for a session. A picture or text file (`@<path>` of a dashboard upload) is
  copied to the bot's work folder on the Hermes host before the turn (`<work>/<id>/uploads/`) and the turn reads that
  path; the thread keeps the codebox path. Attach is greyed unless the bot has the Vision or Files toolset.
  A picture is read through `vision`; a text file (`.md`, `.txt`, ...) through the read-only `uploads` root of the bot's
  `fs` connector, so no write-capable `file` toolset is needed (TASK-261208).
- Greyed for a bot, with no text: terminal keys, multi-target, Send while the bot is still answering. Each bot reply has
  the play button (its `Summary:` lines when it has some, else the reply).
- Code: `public/dock-target.js` (pure, `test/dock-target.test.js`), `public/app.js` (bar), `bots-model.js` /
  `bots-service.js` (upload copy). Proof: unit tests and a headless run on a temp-state dashboard at desktop and phone width.

## The first two bots (design, owner 2026-12-05)

Page: `docs/explain/first-two-bots.html`. Both bots are read-only at first: they read, explain and draft; real changes go to a
visible builder session. Built on Phase S (shared + own layers).

- **Codebox bot** (`mcb-codebox`, project mycodebox) and **VPT bot** (`mcb-vpt`, project virtualpytest).
- Models, both bots, through Hermes `fallback_providers`: main MiniMax M3; fallback 1 MiniMax M3.1 Flash (same key, own quota);
  fallback 2 OpenCode Go DeepSeek Flash (a different provider and key, so a MiniMax-wide rate limit still answers);
  fallback 3 Anthropic Claude Sonnet 5.5 (needs an Anthropic key on the VM: owner yes).
- Shared skills: codebase-inspection, systematic-debugging, requesting-code-review, github (read), grounded-citations, plain summary,
  draft-a-task. Shared tools on: memory, skills, todo, session_search, read-only files in the bot's own clone; off: terminal, browser,
  file writes. Shared docs: the owner's house rules. Shared connectors: GitHub (read), Langfuse (read own traces), mycodebox read API.
  Shared harness: read-only, never merge/deploy/restart/delete, Langfuse per turn, time and cost cap per turn, changes become drafted tasks.
- Codebox bot own: skills codebox-sessions, harness-audit (read-only), skills-audit; docs README, MAP, REFERENCE, HARNESS, GOALS, open
  tasks; connectors mycodebox details (panes, lane, deploys, quota) and a read-only mycodebox clone.
- VPT bot own: skills vpt-device-control (status only), deploy/lease rules (read), vpt-headless-verify, tv-requirements; docs VPT INDEX,
  get-started, features, api, LEASE-RULES, bugs; connectors VPT server read API, lease registry (read), GitHub CI runs, read-only clone.
- Done when (with Phase S): both bots exist in the Bots tab under a Shared row; each answers one real question from its own docs; the
  panel marks shared vs own; the fallback order is proven with a forced main failure; no write tool reachable.

- **Built** 2026-12-06: both bots live (`codebox`, `vpt`) with the shared skills above, their own skills, the house
  rules doc and read-only clones on the host. Still a slot: Langfuse read connector (needs a read key on the host) and the
  Sonnet fallback (owner yes on an Anthropic key).

## Phase T — Tailscale on the OpenClaw VM (next, owner 2026-12-05)

Today the VM has no Tailscale; codebox reaches it by ssh over the Proxmox private network (enough for the Bots tab).
Owner: put it on the tailnet so the Mac, phone, codebox and Proxmox reach it directly.

- Owner step: a Tailscale sign-in (login link opened by the owner, or a one-use auth key). Never commit or print the key.
- Install the official package, `tailscale up` with machine name `openclaw`; keep ssh on the private network as the fallback.
- Done when: `openclaw` is listed in the tailnet and reachable from codebox and the Mac; the Bots tab still works; OpenClaw's own
  config and its `main` agent untouched. Optional: the owner removes the two old `grokbot-user-*` machines from the tailnet.
- No host names or tailnet addresses in this public repo.

## Phase A — bots act like our sessions (design, owner 2026-12-06)

Owner decision 2026-12-06: "for me they are bots that should act like our session, same everything; everything should be
logged, either in the same mycodebox Langfuse or a dedicated project in Langfuse". This replaces "read-only at first"
(first two bots, above): a bot is an AI that operates the system, not an advisor.

What a bot lacks today next to a session (found 2026-12-06 when the VPT bot called the operator "Swiss operator" and
said it could not run a probe):
- **Rules:** a turn starts in an empty work folder, so the repo's `AGENTS.md` never loads; the SOUL only names
  `docs/INDEX.md`. The codename rule (a customer is named by its codename, never by its real name) lived in the
  sessions' Claude memory and skills, not in the repo, so the bot never saw it.
- **Tools:** no shell, no ssh, no lease, no Atlas: `readOnly: true` strips every write toolset and the connectors are
  GET-only (`bots-shared.js`, `scripts/hermes/mcb_ro_mcp.py`).
- **Skills and memory:** cut-down copies (`vpt-device-control` status only, deploy rules read only); none of the
  sessions' memory.
- **Logging:** one Langfuse trace per turn (input, reply, usage); the tool calls inside a turn are not traced.

Build (recommended order):
1. **Same rules:** each turn starts in the bot's repo checkout so `AGENTS.md` loads; the codename rule moves into the
   repo (VPT glossary) so sessions and bots read it from one place. **Built 2026-12-06** (owner approved the first
   step through the improvement list of the `botbug` session): a bot with a `repo` starts its turn in that copy
   (`bots-model.js` `turnCommand`, `repo.clone` under `~/hermes/work/repos/`), so the repo's rules file loads; a copy
   that is not on the host falls back to the work folder and the turn still answers. The codename rule is now a line of
   the VPT word list (`docs/agent/platform/GLOSSARY.md` in the virtualpytest repo: an "Operator" term and an approved
   name; the real name is never written there, the leak gate lists it). Steps 2 to 4 are still to build.
2. **Same logging first:** every tool call of a bot turn becomes a span under the turn's trace, in the mycodebox
   Langfuse with tags `agent:hermes` and `bot:<id>` (a dedicated Langfuse project is the alternative: one env change).
   No write tool is switched on before this is live.
3. **Same tools:** the bot runs where the sessions run (codebox, its own worktree) with the terminal toolset, the same
   skills and the same guard hooks: lease before a device, `integrate` lane for code, the hard floor (money,
   customers, deleting shared data, credentials, physical steps, force-push) stays the owner's.
4. **Same closing:** a bot turn that changes something ends with the STATUS line and goes through the same done-check.

Done when: the VPT bot, asked to run a read-only probe on a lab device, takes the lease, runs it, releases it and
answers with the operator's codename wording; every command it ran is a span in Langfuse; the hard-floor guard refuses a
force-push.

### Steps 2 to 4 as built (2026-12-06)

**Logging (step 2).** Hermes runs a `post_tool_call` shell hook (`scripts/hermes/mcb_tool_log.py`) that writes one line
per tool call to a per-profile file; the turn command hands the file back over the same ssh channel and mycodebox sends
one `span-create` per call under the turn (redacted arguments, argument and result size, duration, error). No Langfuse
key lives on the Hermes host. A turn runs inside Hermes's long-lived gateway, so an env variable of the turn command
never reaches a hook: the file name comes from the profile.

**Same tools (step 3): the choice.** No terminal toolset on the Hermes VM: that host holds ssh keys to production and
has none of our guards. Instead one connector of kind `codebox` (`scripts/hermes/mcb_codebox_mcp.py`) with five tools:
`run_command`, `lease`, `ship_branch`, `start_session` (haiku or sonnet), `close_session` (only a session that bot
started; the gate checks the recorded starter, the dashboard records the close as `bot:<id>`). Each call is one ssh to codebox with a key that can only run
`scripts/bot-gate.js` (`restrict,from=...,command=...` in `authorized_keys`). The gate:
- refuses by text (`bot-guard.js`): the owner's floor (force-push, deleting data, credentials, money, customers,
  physical), pushing, merging, deploying, restarting, a device without the bot's own lease, then the session guard;
- runs the command as a session does (owner 2026-12-08: "session and bot should be same"; the bubblewrap sandbox that
  hid the home, keys and GitHub login is gone): the owner's environment and secrets, in the bot's own worktree
  `~/<repo>-bot-<id>`; see docs/BOTS.md "Bot shell versus session shell";
- ships a `bot/<id>-...` branch from the bot's worktree (unforced) and files the integration request; the lane stays the only way in;
- starts at most two visible sessions per bot, with the brief checked against the same floor;
- releases the bot's leases when its turn ends (mycodebox does it).

"Ask Atlas" and the repo's scripts work from `run_command`. A bot with these tools gets a 900 s turn.

**Closing (step 4).** The reply's `STATUS:` line is shown as its own coloured bar. A turn that shipped, started a
session, took a lease or committed and gave no line gets `STATUS: blocked: ...` added by mycodebox.

**To switch a bot on** (state and hosts only, never in this repo): an ed25519 key at `~/hermes/shared/keys/mcb_gate`
with codebox's host key in `keys/known_hosts` beside it; the `authorized_keys` line above on codebox; the bot listed in
`<state>/bots-gate.json` (`{"bots": {"<id>": {"checkout": "<path>", "lane": "<repo key>"}}}`; `sshHosts` is no longer read: the bot has the owner's ssh config);
a `codebox` connector with `target: "<user>@<codebox>"`. Rollback: remove the connector or the `authorized_keys` line.

**Limits, known.**
- Since 2026-12-08 the guard is text only, as for a session: the lane is the hard half for code. A bot holds the owner's
  GitHub login and ssh keys, like every session on codebox.
- The gate trusts the bot id the Hermes host sends: any bot listed in `bots-gate.json` shares one key.
- Right after a bot's tool list changes, the first turn may not see the new tools (the gateway loads them meanwhile);
  an old thread does not gain them, a new one does.
- When only the tool script changes (same connector config), the gateway keeps the old tool list: copy the script to the
  Hermes host, then restart its gateway user service.
- A turn that times out can lose the spans of its last calls.
- The bot cannot look at an image it saved on codebox (its vision tool runs on the Hermes host).

**Verified live 2026-12-06:** the VPT bot took leases, probed a lab phone read-only, released them and answered with the
codename; every call was a span; `git push --force` was refused. The set-top boxes of one lab server were out of reach:
that server refused the auto-sign token.

## Open for the owner

- Rotate the two Anthropic admin keys that a session printed by mistake on 2026-12-06 (they stayed in a session transcript, never in the repo or on the VM).
- Claude Code logins for Hermes: the owner signs in from Connections in the Hermes Webapp (a sign-in, not a key to copy).
- Phase T: a Tailscale sign-in for the OpenClaw VM (login link or one-use auth key).
- Optional: remove the two old Grok Bot machines from the tailnet.
- Done 2026-12-06: provider keys on the VM (owner: "prepare all the keys even if it stays on MiniMax"): MiniMax, OpenRouter,
  Opencode Go and one Anthropic API key (the AngelStreet one; Hermes reads a single Anthropic key). The bots still run on MiniMax.

## Handover

- 2026-12-06: handover at `~/handovers/bot-font-handover.md` on codebox (branch `feat/bot-font`): the bot chat now uses the
  session font and the S / M / L size, and each reply shows the VirtualPyTest stats row (time, ↓in ↑out, cached) plus a copy
  button. The stats row reads the reply's stored `usage` (the field main's thread token chip already keeps), so the two agree;
  owner 2026-12-06: the reply's own time sits on that same line, the play chip right next to the copy one, and the bot name under it is gone (the open bot is the dock's).
  `origin/main` merged 2026-12-06 and the integration re-queued. The next session reads its result, then runs the optional browser check.
- 2026-12-05 late: handover updated at `~/handovers/gro-bot-review-handover.md` on codebox (section "late update"): session
  `bots-shared-two` builds Phase S and the first two bots; owner items: Anthropic key on the VM for fallback 2, Tailscale sign-in for the VM.
- 2026-12-05: session handover note at `~/handovers/gro-bot-review-handover.md` on codebox (Phase 1 ready with the existing GitHub
  login; bots mockup redraw recorded as an owner item).

## Notes

- 2026-12-05: login removed on the owner's words "why any login or password, remove that. If I can access codebox over Tailscale I need to access the bot tab too." (`auth.js` is now the same-origin gate only; `scripts/owner-token.js` deleted; the bot callback token stays for the parked webhook work).
- Design and test plans are kept outside the repo (they name private hosts); this doc holds the public summary.

## Hermes web dashboard link (2026-12-06)
Done: More menu `Hermes`, bot panel `Edit in Hermes`; services and port in REFERENCE ("Hermes web dashboard"). Checked headless on the
tailnet URL: Profiles page lists `default`, `mcb-codebox`, `mcb-vpt`; `?profile=<name>` is the deep link.
Decision (owner addition 2026-12-06, "configure bots in Hermes"): the Hermes pages edit a profile's skills and show its profiles, but
personality (`SOUL.md`), model, tools/MCP and `skills.external_dirs` are rewritten by our sync, so those editors stay here; memory has
no Hermes page (read-only + clear stays). Replacing them would need Hermes to be the source of truth and the sync to stop writing
those keys: a new ask.

## Two-way sync with Hermes (2026-12-06)
Owner decision: edit in both places, small effort, keep them in sync. Done: read-back before panel and before every push, merge rule
per field (model, personality), `applied`/`ownAt` baselines in `bots.json`; details in REFERENCE. Live check with a `mcb-mcbtestsync`
profile: Hermes edit seen here, a later sync kept it, a mycodebox edit seen in Hermes; profile deleted. Not covered: toolsets (not in
the profile, `-t` per turn), connectors and the shared base (still pushed from here).

## Handover (2026-12-06, hermes-web-link session)
Note: ~/handovers/hermes-web-link-handover.md. Open: confirm the dashboard runs ec313b12 after its pending restart; toolsets/connectors are not read back; Hermes as single source of truth is an open owner decision.


