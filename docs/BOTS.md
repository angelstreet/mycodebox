# Bots

How the Bots tab works: what a bot is, where it runs, and how one turn goes from the owner's message to the reply. Code:
`bots-model.js` (pure: rules, remote commands, parsers), `bots-shared.js` (pure: shared + own setup), `bots-service.js`
(I/O: files, ssh), `boards-bots-routes.js` (HTTP), `public/bots-view.js` (UI). Tests: `test/bots-*.test.js`.

## What a bot is

- One bot = one Hermes profile `mcb-<id>` on the Hermes host (`GHOSTY_HERMES_HOST`), reached over ssh. The dashboard
  holds no model key; the profile does.
- One thread = one Hermes session. The first turn of a thread launches a session; Hermes returns its `session_id` in the
  usage file and the next turn passes `--resume <session_id>`. A thread whose launch toolsets are no longer all on starts
  a new session (`resumeSessionId`), so switching a tool off always holds.
- Setup has two layers (`bots-shared.js`): the **shared** layer (skills folder, default tools, connectors, base
  personality, model chain) in `<state>/bots-shared.json`, and each bot's **own** layer in `<state>/bots.json`. On every
  save the merge is written into the profile (`config.yaml`, `SOUL.md`) by `scripts/hermes/mcb_profile_apply.py`.
- What a bot may do: only the toolsets on the `-t` allowlist (`TOOLSETS`); connectors are read-only MCP servers
  (`mcb_ro_mcp.py`), except `codebox`, which acts only through the gate on codebox (`scripts/bot-gate.js`,
  `<state>/bots-gate.json`). A lease a turn took is released when the turn ends.

## Bot shell versus session shell

A bot with the `codebox` connector but no entry in `bots-gate.json` has no shell: every call answers `has no codebox
tools`. To fix it, add `"<id>": {"checkout": "<path>", "lane": "<repo key>"}` under `bots`; the gate reads the file on
every call, so nothing is restarted. A new bot is not listed by itself.

A listed bot is a session (owner 2026-12-06 "same everything", restated 2026-12-08; the bubblewrap sandbox it had
before is gone). `run_command` runs as the owner, starting in the bot's own worktree of its `checkout`,
`~/<repo>-bot-<id>` on `feat/bot-<id>`, made like a session's by `session-worktree.js` (never in the checkout itself).
It has the owner's home, the GitHub login (`gh`), the ssh hosts and keys, and `~/.config/agent-home/secrets.env`, sourced
as `cbsession` sources it. Commits are authored `bot <id>`; `MYCODEBOX_SESSION=bot-<id>` names it to `integrate`.

It is refused what a session may not do (`bot-guard.js`): the owner's floor (force-push or deleting a remote branch,
merging past the lane, deleting data, money, customers, physical steps, changing or printing a credential, `sudo`),
driving a device without its own lease, and the session guard (`scripts/session-guard-hook.js`). Code reaches main
through the lane: `ship_branch`, which pushes `bot/<id>-<topic>` from the worktree and files the request, or a push and
`integrate request`, as a session does.

Files that must travel between hosts (the owner's Mac, codebox, the Hermes VM) go through the shared git hub,
`codebox:~/git/`, as agent-home does. A bot cannot read the Mac's Desktop: macOS refuses it over ssh ("Operation not
permitted"), for sessions too.

A bot does not drive the Mac's apps either: `osascript`, `screencapture` and `tccutil` are refused (`mac-gui` rule,
owner 2026-12-08). Each AppleScript target app (Finder, Safari, System Events, Preview) popped a macOS consent dialog
"sshd-keygen-wrapper wants access to control …" on the owner's screen; only the `hermes` bot did this. Screenshots are
taken on codebox with Playwright and sent as a picture.

## What one turn may cost (owner 2026-12-08)

Every model call of a turn re-reads the whole thread, so a turn costs (calls) x (thread size). Measured on 2026-12-08:
the VPT bot spent 33M tokens in one turn (152 calls at 216k each), the Voicebox thread 65M over 394 calls, 250 of them
in turns that timed out, most of those a `sleep 150` then a check. Hermes ships with no cap on a turn's calls and
compacts a thread at half the model's window: 500k tokens on MiniMax M3, so never. `profileApply` now writes three
limits into every profile (`TURN_LIMITS` in `bots-shared.js`; a `limits` object in `bots-shared.json` overrides them):

| Limit | Default | Hermes key | Effect |
|---|---|---|---|
| `maxCalls` | 60 | `agent.max_turns` | at the cap Hermes writes a summary as the reply; the owner says "continue" |
| `warnAt` | 0.75 | `agent.budget_warning_ratio` | the bot is told once, at 45 calls, to wrap up |
| `compressAtTokens` | 80000 | `compression.threshold_tokens` | the thread is compacted past 80k tokens, whatever the window |

`SOUL.md` also gets a generated block (`COST_BLOCK`): never poll, read a slice and not the file, batch independent calls
in one step (Hermes takes several entries in `tool_call`'s `calls` list; measured, the two bots sent 969 batches of
exactly one call, and 4 steps in 5 carried a single tool call), view a skill only when needed, move work of more than
about 40 tool calls to a session. Worst case for one turn is now 60 x 80k = 4.8M tokens.

The block's rules are the sessions' token-discipline rules: both come from one list, `token-rules.js` (`botRules()`
for a bot, `sessionRules()` for the prompt `scripts/cbsession` writes). `test/token-rules.test.js` fails when
`scripts/cbsession`, `AGENTS.md` or `opencode-instructions.md` drifts from it. A rule is changed there first.

Not covered: a turn that fails or times out stores no usage, so the Bots tab undercounts (it showed 12M of the
Voicebox thread's 65M); the true figure is in the profile's `state.db` (`sessions.input_tokens`, `api_call_count`).

## Parallel threads (owner 2026-12-07)

A bot answers several threads at once: one running turn per thread, at most 3 (`MAX_PARALLEL_TURNS`). A second message in
a thread that is still being answered is refused. A bot with the `codebox` connector runs one turn at a time, because its
threads share the repo copy and its leases. The tool log is one file per Hermes session; while two brand-new threads run
together their live bubble shows the clock without a tool line.

## Files

| Where | File | Holds |
|---|---|---|
| codebox `<state>/` | `bots.json`, `bots-shared.json`, `bots-gate.json` | bot records, shared layer, gate list |
| codebox `<state>/bots/<id>/` | `state.json` | unread count, last error, `running` (the turns in progress, one per thread) |
| | `threads.json` | threads: title, `sessionId`, launch toolsets |
| | `messages.jsonl` | every message: owner, bot, system; a reply carries its `turnId` |
| Hermes host `~/hermes/shared/bin/` | `mcb_*.py` | host scripts, pushed once per dashboard process |
| Hermes host `~/hermes/turns/<turnId>/` | `in`, `pid`, `boot`, `out`, `err` | one running turn (see below) |

## One turn (detached, owner 2026-12-07)

A bot turn does not live in the dashboard process, the same way a session lives in tmux and not in the dashboard. Before
2026-12-07 a turn was a foreground ssh child of the server: a dashboard restart lost the reply and the thread said
"Send again". Now:

1. **Send** (`send`): the owner message is stored, `state.json` gets a `running` entry `{thread, msgId, at}`. `msgId` is the
   turn id from here on.
2. **Prepare** (`turn`): the profile is synced once per server process, attached uploads are copied to the host, and
   the Hermes command is built (`turnCommand`: cwd, `-p`, `--resume` or launch flags, `--usage-file`, `-z "$(cat)"`,
   then `__MCB_RC`, the usage JSON and `__MCB_TOOLS` + the tool log).
   A bot's first turn after a server start checks that write: if it failed, the turn fails with "could not prepare the
   bot profile" instead of letting the bot answer with the personality from before the deploy, and the next turn (Retry)
   syncs again. The successful write is logged with the files it changed, so a reply that misses a new personality block
   can be told from a deploy that never restarted the dashboard.
   The turn runs under `timeout -k 30`: a Hermes that outlives its time limit is killed 30 s later, dashboard up or not.
3. **Start** (`turnStartCommand`): one short ssh writes the message to `turns/<turnId>/in` and runs the command under
   `setsid nohup sh -c ...`, its output going to `out.tmp`, renamed to `out` when it ends (`out` is the done mark). The
   ssh prints `__MCB_STARTED=<pid>` and closes; the turn keeps running on its own. `state.json` gets `started: true`
   and a `deadline` (the turn's timeout + 120 s).
4. **Collect** (`collect`): `turnWaitCommand` waits up to 50 s and prints `__MCB_TURN=done` + the output, or
   `running`, `lost`, `unknown`. The dashboard loops on it; an ssh that fails is retried every 5 s until the deadline.
5. **Finish** (`finishTurn`): the reply (or `Failed: <reason>`) is appended with its `turnId`, the thread gets the
   session id, the state goes to done/failed, the owner is notified, leases are released, the trace is sent, and
   `turnAckCommand` deletes the host folder. A turn whose `turnId` is already in the thread is not stored again, so a
   turn collected twice gives one reply.

### Dashboard restart

At start `recover()` reads every `state.json` with a `running` turn. A turn marked `started` is collected again (step
4): the UI keeps showing "working" and the reply lands as if nothing happened; it is never sent again, since a resend
could repeat what the turn already did (a push, a lease, a session).

| The host says | Thread shows |
|---|---|
| `done` (finished while the dashboard was down) | the reply |
| `running` | "working", then the reply |
| `lost`: no output and the process is gone, or the host rebooted (`boot` id changed) | `Failed: the Hermes host lost the turn ...` |
| unreachable until the deadline | the turn is killed there (`turnKillCommand`, by session id), `Failed: timeout ...` |
| `unknown` (the folder is gone) | `Failed: the turn is not on the Hermes host` |

A turn not marked `started` never reached the host (the restart hit during step 2, or the turn predates detached turns).
It follows `recoverTurn`: the owner's message is sent again once (`attempt` 1) when no acting connector (`codebox`) is
on, the old ssh child of a pre-detached turn being stopped first; with an acting connector on, or on a second cut, the
thread says "The server restarted during this turn; its reply was lost. Send again."

The kill and the lost check compare the host's boot id with the one saved at start, so a pid reused after a reboot is
never taken for the turn, nor killed. Folders older than 7 days are swept at the next start.

## Webhook bots (Grok Bot agents)

A `type: "webhook"` bot is an agent that lives outside mycodebox (a Grok Bot agent) and is reached over HTTP
(`webhook-bots.js`). It is a row of the session list like a Hermes bot: `project: null` under **Bots**, a project name under
that project's group. It has threads, queue, stop and replies, but no settings panel (its setup lives where the agent lives).

`<state>/bots.json` entry (no secret in it):

```json
{ "id": "grokbot-example", "label": "example (Grok Bot)", "type": "webhook", "project": "example-app",
  "model": "Grok Bot", "secretRef": "grokbot-webhooks:grokbot-example" }
```

Optional: `badge` (the row's label, default `model` then `Grok Bot`), `callbackUrl` (default
`<PUBLIC_URL>/api/bots/<id>/reply`), `color`. `<state>/secrets/grokbot-webhooks` (JSON, 0600; folder 0700):

```json
{ "callbackToken": "<shared callback token>",
  "grokbot-example": { "url": "<webhook URL>", "secret": "<signing secret>" } }
```

An entry may carry its own `callbackToken`; the top-level one is the fallback. A URL that is not set (a placeholder) makes
a send fail at once with "the webhook URL is not set", never a stuck turn.

- **Out** (owner sends): `POST <url>`, body `{botId, threadId, messageId, text, callbackUrl, attachments?}`, headers
  `Content-Type: application/json` and `X-Mycodebox-Signature: t=<unix seconds>,v1=<hex>` with
  `v1 = HMAC-SHA256(secret, "<t>.<raw body>")`. Timeout 15 s; a non-2xx or network error fails the turn in the thread.
- **Attachments**: the same files as a session (images, text files). `attachments` = `[{name, type, size, url}]`, also listed at
  the end of `text`; the bot downloads each with `GET /api/bots/<id>/upload/<name>` and `Authorization: Bearer <callbackToken>`.
  Only files attached to one of this bot's own messages are served.
- **Back** (the bot answers): `POST /api/bots/<id>/reply`, `Authorization: Bearer <callbackToken>`, body
  `{threadId?, replyTo?, text, error?}` (`replyTo` = the `messageId` it answers). No Origin check on this one route; a
  missing or wrong token is 401, a bot that is not a webhook bot 404. No `threadId`: the thread of `replyTo`, else the only
  waiting thread, else a new thread (the bot may write first). The reply is pushed to open dashboards (`/ws/status`
  `{type:"bots"}`).
- **Mirror** (the Grok Bot conversation copied in): `POST /api/bots/<id>/sync`, same `Authorization: Bearer <callbackToken>`,
  body `{threadId?: "grokbot-mirror", title?: "Grok Bot chat", messages:[{id, role: "user"|"assistant", text, ts?}]}`
  (`ts` = unix ms or ISO date). Creates the thread, upserts each message by `id`, never removes one (messages sent from
  mycodebox stay), orders the thread by time, never posts to the webhook, pushes `{type:"bots"}` when something changed.
  A partial batch appends to what the thread already holds. The same message may arrive under two ids
  (`gb-<project>-<pos>` from a manual refresh, `gbx-<entry_id>` from the watcher): an incoming message is treated as
  already present when the thread holds the same role (user/assistant) and the same normalized text (trimmed, whitespace
  collapsed) within 10 minutes (`SYNC_DUPE_WINDOW_MS`), in either arrival order; identical short texts far apart stay
  separate messages. New assistant messages raise the bot's unread badge, with the same grammar as a Hermes reply, unless
  the sync is a first import, older history (older than what the thread already held or at/before the bot's `lastSeenAt`),
  a message the owner already answered, or the copy of a `/reply`. Opening the thread (`POST /api/bots/<id>/seen`) clears it.
  -> `200 {ok, threadId, added, updated, total}`. On a Hermes bot, `POST /api/bots/<id>/sync` stays the profile sync.
- **No sync on open** (zero-token unread): selecting or opening a Grok Bot row, and refreshing the bot list, never send a
  sync-request to the bot and never wake it. The manual refresh button in the Grok Bot chat head is the only caller of
  `POST /api/bots/<id>/sync-request`.
- **Watcher heartbeat** (the external watcher's liveness): `POST /api/bots/watcher/heartbeat`, same
  `Authorization: Bearer <callbackToken>` as `/sync` (no Origin check; 401 missing/wrong token), body
  `{at: ISO date|unix ms, lastSeq?: number, bots?: object|array}` (a bad body is 400 and writes nothing). Stored
  atomically in `<state>/bots/watcher-heartbeat.json` with the server-side `receivedAt`. `GET /api/bots/watcher/heartbeat`
  returns `{ok, watcher: <stored + ageMs + stale> | null, stale}`, and `GET /api/bots` carries the same `watcher` field plus
  `watcherStale` on each webhook bot. Stale = no heartbeat for 5 minutes (`WATCHER_STALE_MS`, measured from `receivedAt`)
  or never received; the Bots UI then shows a small amber dot near the Grok Bot rows (no text). `watcher` (like `shared`)
  is a reserved bot id and cannot be used in `bots.json`.
- **Panel** (Grok Bot right panel, `type: "webhook"` only, never Hermes): the four sections Goals (project goals from
  `docs/GOALS.md` or `docs/goals/GOAL-*.md` in the bot's repo on disk, plus bot-pushed goals), Score (the bot's row in
  `/api/bot-scoring`, mapped by `grokbot-<name>` -> `<name>` or `bot.project`), Routines and Needs you (bot-pushed).
  Persisted atomically in `<state>/bots/<id>/panel.json` (no secret in it). Project goals show no status badge, a green
  tick when the status says done/achieved/completed or `done: true`; a goal with a description (the first paragraph of
  its file before the first subheading) shows it as a tooltip and expands on click.
  - `GET /api/bots/<id>/panel` (dashboard auth): `{ok, botId, goals: {projectGoals: [{id, title, status, description}], botGoals:
    [{title, status, done, note}]}, score: <bot-scoring row or null>, routines, needsYou, updatedAt}`. 404 for a non-webhook bot.
  - `POST /api/bots/<id>/panel`, `Authorization: Bearer <callbackToken>` (same auth as `/sync`, no Origin check), body: any of
    `routines`, `needsYou`, `goals` (an unknown top-level field or no field is 400; a bad item is 400 and nothing is written).
    A field left out keeps its stored value; an empty array clears it. -> `200 {ok, updatedAt, routines, needsYou, goals}`.
  - `POST /api/bots/<id>/sync` also accepts optional `routines`, `needsYou`, `goals` next to `messages` in the same request;
    the panel fields are saved after the thread writes succeed (an invalid field rejects the whole call with 400 and writes
    nothing; an identical repeat sync rewrites nothing and keeps `updatedAt`). Without panel fields the body and response are unchanged.
  - Payload schemas (limits: 50 items per list, text fields trimmed and length-checked; an unknown item field is 400):
    - `routines`: `[{name: string (required, 1..120), schedule?: string (<=120), trigger?: string (<=120), enabled?: boolean
      (default true), note?: string (<=500), nextRun?: string (<=80)}]`.
    - `needsYou`: `[{title: string (required, 1..200; `prompt` is accepted as an alias), kind?: "approval"|"question"|"review"|"input"
      (default "input"), detail?: string (<=1000), since?: string (<=80)}]`.
    - `goals`: `[{title: string (required, 1..200), status?: string (<=60), done?: boolean (default false), note?: string (<=300)}]`
      or a bare string (`"title"` -> `{title, status: null, done: false, note: null}`).
- **No reply** in `GHOSTY_WEBHOOK_REPLY_TIMEOUT_S` (default 1800 s): the turn fails so the thread is free again.

## Checks

- Unit: `npm test -- test/bots-model.test.js test/bots-service.test.js` (the model test runs the detached start, wait,
  kill and ack in a real local shell with a fake Hermes).
- Live host check (2026-12-07): a harmless job started with `turnStartCommand` on the Hermes host returned in 0.3 s,
  was `running` from a new ssh, then `done` with its reply; the ack removed it; a killed job read `lost` and left no
  process.
