# Use mycodebox

[Documentation index](README.md) · [Installation and configuration](INSTALL.md)

## First session

Start an agent in tmux as the same Unix user as the dashboard service. For example, from a terminal in your project:

```bash
tmux new-session -s demo
# Inside tmux, run your installed agent CLI, or use the shell.
# Detach without stopping it: Ctrl-b, then d.
```

Open the URL configured in INSTALL from a device connected to your tailnet. Sessions appear after the next poll (normally about a second).
The new-session button can also launch an installed agent; configure `AGENT_CMD_*` first as described in INSTALL.
OpenCode offers the models of the OpenCode Go plan (a flat monthly fee, so a session never stops for credits). A provider may keep what you send it, so do not give it private material.

## Starting sessions from a shell

`scripts/cbsession` starts a tmux agent session (Claude with Remote Control, Codex, MiniMax, OpenCode) with a handover or
prompt. Keep `~/.local/bin/cbsession` as a symlink to it (`ln -sf <checkout>/scripts/cbsession ~/.local/bin/cbsession`);
see [docs/skills/codebox-sessions.md](skills/codebox-sessions.md). Past sessions: `GET /api/history` ([REFERENCE](REFERENCE.md)).

## Read and reply

1. Select a session on the board. Check its name and working directory before sending.
2. Use reader mode for the last answer, or terminal mode for the pane output. In reader mode a picture an agent sent or named shows inline (click: full size in a new tab) and an HTML mockup, PDF or video gets an "open ↗" link, served by the dashboard so it opens on any device on the tailnet. In terminal mode (>_) the same paths are links: tap one to open the file in a new tab; a relative path such as `out/ep01.mp4` is found in the session's folder. A text file an agent names (`docs/X.md`, `server.js:120`) is a link in both modes: it opens in a panel on the right (full screen on a phone) with copy content, copy path, full screen and new-tab buttons; Esc or back closes it. Messages the AI side typed (manager, checks, the integration lane, Claude Code's context summary) are gray with their sender, not blue like yours; a long one starts folded to its first line: click to open. A web address (`https://…`) is a link in both modes and opens in a new tab; the person button next to ⤒ / ⤓ jumps to your last request. Status is inferred from the screen unless a reporter supplies events; it can be wrong.
   With "Smooth scroll" enabled (the saved setting; it has no menu entry any more, owner 2026-12-06), scrolling a fullscreen (Claude Code) terminal up shows the conversation and scrolls it locally; the bottom returns to the live screen. It is off by default, so terminal scrolling stays in the terminal ([why](SCROLL-DESIGN.md)).
   Tap the clipboard icon beside the audio controls to choose **Copy reply**, **Copy full session**, or **Copy summary**. The reply stays the latest answer even when earlier conversation is shown. Full session loads the complete transcript; summary copies just the summary lines. A missing summary is unavailable. The play button asks the same: **Play reply**, **Play full session** or **Play summary**. Code and tool lines are not read. A long text plays in parts, one after the other; download is offered when the audio is a single part.
3. Type a reply or choose a quick key. Sending types into the real tmux session. Check the selected target, especially in grid or multi-target mode.
4. Use filters for project, agent and state. P0/P1/P2 set priority; shared ordering and pins persist on the server, while some display preferences are per device.
   The left list can be cut down by project (the layers button in the Sessions head). A project header also carries a small **+** at its right: it opens **New session** with that project already chosen, so creating a session there takes one click less. On a computer, hovering a project header shows the up and down arrows at its right: they move that whole group of sessions up or down in the list. Pinned stays on top and the rest stays at the bottom, and the new order is shared with the other devices. On a phone there are no arrows (no hover there): the order is set on the computer, while the **+** stays reachable.
   The Tasks filter (sessions with a `TASK-` or `TASK_` prefix) is off by default and does not apply on phones. On a phone the filters apply to the cards only: the Sessions drawer lists every session (except the ones you hid), and the top bar has one count per state, including sessions waiting on the manager. Every session row (drawer, list, board) also shows that session's token count over the last 14 days (`12.3M tok`); the tooltip gives the exact total and today's split (input / output / cache read / cache write), and a session that never burned a token shows nothing. A bot's row in the list shows the same chip for its primary model's tokens over the same window (a turn served by a fallback model is not counted), and each thread chip in the bot card carries that thread's tokens. At the bottom of the Sessions drawer, a footer gives the four overall token numbers: `day` (today so far against yesterday at the same hour) and `week` (the last 7 days against the 7 before), each with the change in %. If your filters leave the dashboard empty, tap **Clear filters** there. On a phone, home is the card with the Sessions drawer open: the app opens on it (not when a link points at a page or session), the Android back button on a card opens the drawer, and back there asks to press again to exit. On a phone the S / M / L text-size button is in the card header (desktop: in the composer), and a message longer than one line takes the full width, with send, voice and attach beside the session selector.

Pause sends Escape once and holds automatic replies. Resume clears the hold and sends `continue`; neither is just a visual toggle.
Killing a session ends its tmux process. Parking is for eligible Claude sessions and is subject to idle, lease and running-job checks.

## Suggestions: yes or no before done

A session that lists an improvement suggestion is not done until you answer it. It shows as **needs you** (red), and no "is done" notification
goes out. Open it, read the numbered list and reply in the send box (or type in the session): `yes 1 3, no 2`, `do 1, no to the rest`,
`no all`, or just the numbers you want (`1` = yes to 1, no to the rest). Each item is recorded; the ones you leave out stay open. Numbers
match the session's latest list or the dashboard's item numbers; if they could mean either, nothing is recorded and you are asked which.
A bare `ok` is not an answer, and neither is anything the
manager sends (except for a session the manager started: the manager answers those, never shows them to you as "needs you", and its
yes / no is listed in "Decided for you"; what only you may decide arrives as the manager's own question, naming the session). Approved items become the session's next task. Details: [reference](REFERENCE.md#no-done-while-a-suggestion-has-no-yes--no-owner-2026-11-26-suggestionsjs).

## Phone features

The phone dashboard opens one session card at a time. Tap **Sessions** to choose another session, or swipe left or right across the card header to switch. Swipe up or down inside the card to scroll its output.

Use a trusted HTTPS URL for installation, microphone and Web Push. Install from your browser's app menu when supported.
On iOS/iPadOS, use Add to Home Screen and open the installed app before enabling notifications where required by the OS.
Tap the bell to subscribe and use the notification test. The bell at the top right opens the **Alerts** sheet: its **Notifications**
switch turns the alert on and off (the bell is green while it is on), and the feed below it is what the manager and ghosty told you.
The phone must be able to reach the tailnet endpoint when fetching notification details.
Voice requires the optional local transcription dependency; attaching images, PDFs or text files (.md, .txt, .csv, .json, .yaml, .log) stores them in `~/.ghosty/uploads/` under their own name after a unique prefix. On a cloud session (New session > cloud, or a cloud card) a picture is shrunk to a small JPEG and sent inside the message as text (60 KB over all files); the cloud session decodes and reads it. A PDF goes as its text plus pictures of the pages that fit (about three full pages; a scan has only the pictures), and the message names any page left out; this needs `poppler-utils` and ImageMagick on the server. Codex Cloud gets the text only.
Browser and OS support varies; accepting a certificate warning is not a reliable secure-context setup.

## Upload problems

An image or file that will not attach: open `/upload-debug.html` on the device that fails (the Mac browser or the phone app). It shows the browser's network facts, uploads a test image or the real file with its timing, and lists what the server and the browsers logged (refused type such as HEIC, too big, the connection dropped, offline). "copy for the agent" puts that log on the clipboard. Slow uploads from a Mac are usually the network path: `tailscale status` on the codebox shows `relay` instead of a direct address for that Mac; pictures over 250 KB are shrunk before sending for that reason.

## The More menu

- **Map**: the project you are working in as a picture: the routines that run, the skills the agent owns, the files, the tests and the docs,
  with the edges between them (a timer runs a script, a file imports another, a test covers a module, a doc documents a file).
  One cluster per area of [MAP.md](MAP.md), the biggest areas named on the picture. Beside it are the words of the selected node (what
  leads into it, what it leads to) and the list of the areas with what each one holds (`GET /api/map`). Something is always selected, so
  the sheet never opens on an empty panel. Drag to pan, two fingers to zoom, `fit` for the whole picture; tap a node, a name or an area
  for what it links to.
- **Rules** (`/rules.html`): each closing check's switch (on, dry run, off), per-line On / Off, and Drop / Change; `/?switches=1` opens it.
- **Harness**: opens the harness poster page (`/p/harness-poster/`), which links to the rules page (`/rules.html`: each closing check, its rules, its file, and a switch to turn it off). It is also a node in the [Map](MAP-VIEW.md): the harness governs the three documents and the checkout itself.
- **Session log** (top of More > History, collapsed, owner 2026-12-06: no own menu entry): the selected session's stats, your prompts, its STATUS lines and the manager's events in time order (`GET /api/timeline/<session>`; the prompts and STATUS lines come from a Claude session's own file).
- **Usage & cost** (`/?usage-page=1`, alias `/?usage=1`): tokens and API-equivalent cost per agent, project, model, day and session; "classic view" opens the compact sheet.
- **Pages**: the pages, mockups and reports agents published with `page publish` (`/p/`), newest first; each opens at its own `/p/<slug>/` link, on a phone too. `page rm <slug>` on codebox takes one down.
- **Notifications**: turns the phone / browser alert on; the bell shows the feed.

The entries the owner took out of the More menu (owner 2026-12-06) open by their address:

  The MiniMax spend per **lane** (a family of sessions: the dated runs of one job, e.g. `rtsp-nightly` or `coc-daily`) is a
  report on the host: `node scripts/lane-spend-report.js` prints the lane table ([REFERENCE](REFERENCE.md#per-lane-minimax-spend-report-owner-2026-12-03-suggestion-1)).
- **Voice mode** (`/?voice=1`): the hands-free page, also opened by the notification's **Speak it** button ([VOICE](VOICE.md)).
- **V2 tasks** (`/?tasks=1`): goals, evidence, approvals (needs `GHOSTY_V2=1` on the server).
- **Install app** (`/?install=1`): add the app to the home screen (an APK on Android; the browser menu does the same).
- **App version** (Android): the bottom of the ⋮ menu shows the installed version, with an **Update** button when `public/codebox.apk` is newer. To publish one, build it with a higher `versionCode` and `versionName` and the same signing key, then replace that file.
- **Platforms** (`/?platforms=1`), **Review stops** (`/?review=1`), **Jev decisions** (`/?decisions=1`): the old pages a newer one replaced.
- **Page mockups** (`/page-preview.html`): sample-data designs of the old pages, a separate tab.
- **Text size**: no entry any more — the keyboard (Ctrl `-`, Ctrl `=`, Ctrl `0`) and the S / M / L button on a card still change it.
- **Smooth scroll**: no entry any more — the saved setting decides (off unless it was turned on); the text popover that carried the
  switch went with the Text size row ([SCROLL-DESIGN](SCROLL-DESIGN.md)).

## One project at a time (Needs you, Suggestions, Integration)

On a computer, each of these three lists opens with **All**, **virtualpytest** and **mycodebox** (plus any other project that has an item),
each with its count. Pick one and the tile shows only that project: its name is in the tile title and the count follows it. Each list keeps
its own choice, so filtering Integration never hides a question under Needs you. The choice is remembered on that device. "Nothing for
virtualpytest · 3 elsewhere" means other projects still have items. The full integration view uses the Integration choice (picked at its top);
its timing tables always show every project. An item whose project is unknown is shown under every choice.

An Integration row shows the **session name** first in bold, the branch under it.

## Opening a question

**Open** in the Needs-you list (on a phone: the title of the red popup) shows that chat at the message that first names the
question; scroll up for what led to it. For a stop with no filed question it shows the start of the last reply.

## The session panel (one card, on a computer)

With one card on screen (the card view, or a grid that holds one card) on a computer at least 960 px wide, a panel on the right
shows that session. The `»` button closes it to a thin strip with counts; `«` or a strip icon
opens it again. Each section folds, and the dashboard remembers what you left open. It is hidden on phones and in full-screen reading.

- **Summary** (folded at first): the `Summary:` lines of the last reply, or of the latest reply that had one while the next is being written.
- **Questions**: the open questions this session raised for you, with their options and the recommended one outlined; a click moves the
  conversation to the message where it was asked.
- **Manager decisions**: what was asked, the result, who decided (Opus, Fable, the manager, the lane rules), when and, on a click, why.
  Tabs show this session or all sessions. Automatic merges, deploys and "continue" replies are hidden until you tick "show automatic".
- **My prompts**: newest first; a click moves the conversation to that prompt.
- **Files**: sent, edited or mentioned; a click opens the file panel (a picture, page or video opens in a new tab).
- **Links**: a click opens a new tab.

## Optional panels

**Preview new pages** (`/page-preview.html`) opens a separate tab with sample-data designs for AI manager,
Review stops, Platforms, Jev decisions, Usage & cost, Alerts and Install app. It is no longer in the More menu
(owner 2026-12-06). This is a visual preview: its buttons do not change settings or sessions. Use the live panels.

Usage/quota may be unavailable until the relevant CLI or tailer is configured. Costs are estimates at API-equivalent prices, not subscription invoices.
The quota button opens a compact dialog that reads by provider: one section per provider (Anthropic, OpenAI, MiniMax, OpenCode, and the pay-per-token ones), each
with a chip for its fullest window and a **Subscription** badge beside its name. The compact dialog uses one horizontal
row per account: identity with an accessible status dot (orange for the active seat, red when a window is full, grey while it has headroom), plan, and a percentage/reset column for each window.
Columns align across providers. Same-day resets show the time; later resets show the date. Hover for the full timestamp. Under each percentage the sheet shows what the usage ledger recorded inside that window, in the measure that plan counts: Anthropic and OpenAI split it into fresh work and cache (`fresh 2.3M · cache 430M`), MiniMax shows the calls (`807 calls`) because its share counts calls and not tokens, and OpenCode Go says `limit counts spend` because its limit counts money, so no token count can be read against it. A `≥` prefix means the number is a floor (the window opened before the ledger's 14-day range, or some rows had no seat), `≈` that a session changed seat inside the window, so part of it may sit on another seat; the tooltip gives the bound. The providers publish a share of the plan's limit, never a token cap, so it is what was burned, not the ceiling. Every Claude seat gets the same
two window columns (5-hour and weekly); the 5-hour window is reported only while it is open (it opens with the seat's use
and lasts five hours), so a seat that has not been used for five hours shows a dash with "not reported: no open 5-hour window" in its tooltip, and the reason stands as one line under the table. No progress bars or duplicate
blocked-until lines are shown. On narrow screens the table scrolls horizontally; desktop account headers stay pinned.
The **API** group shows one organization per row (pay per token: this month's spend per
Anthropic org, spent / limit / left and the prepaid credit left, also shown in the header as `Claude API 94/945$ - 200/200$`:
spent / credit left per org, spent / limit once the limit is reached; needs an admin or organization-scoped key in
`~/.config/anthropic/<org>.admin.key`, limits and the Console credit reading in `<state>/quota-budgets.json`).
Two more providers have no flat fee, only money that drains with use, so they have their own section with an **API** group
alone: **OpenRouter** (credit left, spent against the key limit, spent today and this month) and **RunPod** (prepaid credit
left, the burn per hour and when it runs out). Each provider folds away with its name, and the folded ones stay folded.
On a phone the quota button is not shown: the **More** menu carries a **Quota by provider** entry that opens the same dialog.
The AI manager panel shows its effective state at the top and places unrated stops in the review queue. Expand
Automatic replies to choose routine cases, AI reviewer to choose Suggest or Auto and any AI reply types, and Deploys
to inspect the runner. AI Auto sends only when the reviewer is configured, automatic replies are on, and an eligible
AI reply type is selected. Suggestions alone do not send anything.
Platforms, leases and deploys require the external platform integration; an empty panel is not an installation failure.
See [REFERENCE](REFERENCE.md) for each feature's settings and API.

## Session history

Open **More (the three dots) > History**. It lists every agent session the server has recorded, newest first, one row per
run (a reused name is a new row). Phone: compact cards. Desktop: a table. **Load more** fetches the next 50.

| Column | Meaning |
| --- | --- |
| session, model | Session name and provider / model (the model seen in the ledger when none was recorded at start). |
| by | Who started it: `dashboard`, `cbsession`, `v2`, `manager` or `unknown`. |
| start, end | Local time. `running` while the session is still alive. |
| elapsed | End (or now) minus start. |
| active | Sum of the gaps between consecutive turns, each gap capped at 5 minutes, so idle waiting does not count. `—` when no turn was recorded. |
| turns, tokens | Turns found in the usage ledger for this run; input / output / cache tokens. `—` when none. |
| cost | API-equivalent USD, not an invoice. `subscription` for flat-rate providers (MiniMax, OpenCode Go); `unknown` when any turn could not be priced. Never shown as $0. |
| prompt / handover | The path, or the short sanitized text, recorded at start. It is not a link. |

Filters: provider, model, started by, running or ended, and a start-date range (from / to, your local days). Tap a row:
a running session that has a card on the dashboard opens that card; any other row opens a detail sheet with all fields and
the usage per day.

## V2 task board (opt-in)

The **V2 tasks** item in the More menu is for the V2 task engine and works only when the server was started with
`GHOSTY_V2=1`; otherwise it says the engine is off. Nothing else about the board changes.

- **List.** One row per task with a state badge, the goal, the next action and when it last changed. A task is shown as
  `done (accepted)` only when it was accepted with passing checks and an independent review. `waiting`, `needs owner`
  and `unknown` are separate badges: `unknown` means the log could not be read or an external effect is unconfirmed.
- **Detail.** Definition of done, each acceptance check with its latest evidence and commit SHA (evidence for an older
  SHA is labelled and does not count), reviewer verdicts, decisions with their rationale, usage (a missing figure reads
  `unknown`, never 0), resources and effects, and the state history.
- **New task.** Goal, optional repository path, optional acceptance command. It goes through the same intake as the API.
  The goal loop picks it up at once: it runs in a worktree under `GHOSTY_V2_WORK_ROOT`, only in repositories listed in
  `GHOSTY_V2_REPOS`, and stops at `accepted`, `waiting` or `needs owner` ([enable V2](INSTALL.md#optional-v2-task-engine-opt-in-off-by-default)).
- **Approve or deny.** Shown only while a task waits on a request. The buttons answer that exact request (its id and the
  head SHA are sent with the click); the answer is recorded as the owner. They never approve anything else.
- **Cancel.** Stops a task that is not finished; it cannot be resumed.

The view polls every few seconds while it is open and does nothing otherwise. Routes and fields: [REFERENCE](REFERENCE.md#v2-task-api-opt-in).

## Troubleshooting

| Symptom | Check |
|---|---|
| Phone cannot connect | Both devices connected to Tailscale; correct URL; grants/ACLs; `tailscale serve status`; service health. A loopback listener is intentionally inaccessible by direct tailnet IP. |
| No sessions | `tmux list-sessions` as the service user; same tmux socket/environment; active agent session |
| Page loads but cards freeze or send fails | WebSocket connection and browser console; proxy Host/Origin preservation; do not disable Origin checks |
| PWA, mic or bell unavailable | Trusted HTTPS with matching DNS name, browser permissions/support, installed-app requirements |
| Settings in `.env` ignored | Node does not load it automatically; check the service's EnvironmentFile path and use the guarded restart procedure |
| Reporter events missing | New Claude session loaded the plugin; loopback URL/port correct; same state directory or token-file override; token readable by that user |
| Usage/quota missing | Optional tailer/CLI authentication and feature settings; unknown or stale data is not zero usage |
| API credit row says "no admin key" or "key refused" | Put an Admin API key (Console > Settings > Admin keys, `sk-ant-admin01-...`; only an org admin can create one) for that org in `~/.config/anthropic/<org>.admin.key`, chmod 600, then press **refresh** in the quota popup (else it refreshes within 15 min). Other key types fail: a normal `sk-ant-api03` or service `sk-ant-svc` key gets 401 "requires an Admin API key"; an org-scoped `sk-ant-usr` key without the usage/cost read permission gets 403 "Missing permissions" |
| Old UI after update | Reload; close/reopen installed app; inspect service-worker update before clearing browser storage |

Use local logs for diagnosis, but redact session text, keys and infrastructure details before sharing an issue.

Claude account display metadata (`email`, `planLabel`, `price`) can be set per account in
`<state>/claude-accounts.json`. These labels never come from login files. The compact quota table shows each Claude account label above its configured email. A personal Max price is shown
only on the default account; other seats show Team unless explicitly configured otherwise.
