# mycodebox release notes

The release note of this repo (owner 2026-11-13). Every merged code change (not docs-only) adds one entry at the top of
`## Unreleased`; the done-check reads the merged diff for this file (REFERENCE "Closing review"). Entry form: one line,

what changed and why it matters, ending with `· area: <area>`.

## Unreleased

- **Today's provider breakdown names OpenCode (owner, 2026-12-03)** — the "Today" tab's per-model entries carried
  no agent, so the usage view had to guess the provider from the model name; an OpenCode model (`opencode/…`,
  `openrouter/…`) has no name it can guess, and its tokens landed in "Other" next to Anthropic, OpenAI and
  MiniMax. The tailer now writes the agent into today's per-model entries, like the 14-day window's, so
  OpenCode's own row (its flat monthly fee, a dash and never `$0`) stands where it belongs. Code:
  `usage/ingest.js`; test: `test/usage.test.js` · area: usage

- **The session rows keep the token column's space, and OpenCode reads like the other monthly plans (owner, 2026-12-03)** — a session with no token usage left a hole in its row, so the elapsed times and the token counts did not line up from one row to the next; the chip's slot now keeps its width even when the figure is missing, in the sidebar list and in the board rows alike. OpenCode Go is a flat monthly plan like the others (Claude Max, ChatGPT Plus, MiniMax Token Plan), so the usage sheets now name it — "OpenCode" in the provider breakdown instead of a raw id — and the docs list it with the other monthly subscriptions. A model with no list price shows a dash, never `$0`. Code: `public/style.css`, `public/usage.js`, `public/usage-view.js`, `public/app.js`; tests: `test/session-token-chip.test.js`, `test/opencode-provider-label.test.js` · area: usage

- **The quota sheet opens on a phone (owner, 2026-12-03, suggestion 1)** — the quota chip is hidden below 1320 px, so a phone had no way into the sheet that holds every plan window and every API spend. The **More** menu now carries a **Quota by provider** entry (the `scale` icon) that opens the same dialog. Code: `public/index.html`, `public/app.js`; test: `test/quota-sheet.test.js`, `scripts/quota-sheet-check.py` · area: dashboard

- **Your other API spend is in the sheet (owner, 2026-12-03, suggestion 2)** — the OpenRouter credit and the RunPod balance were only chips in the top bar, so "what did I spend" had no single answer. Both are now provider sections of their own in the sheet: OpenRouter (credit left, spent against the key limit, spent today and this month) and RunPod (prepaid credit left, the burn per hour, when it runs out), with the money left as their header chip. A provider with no reading says so instead of showing a number. Code: `public/quota-sheet.js`, `public/app.js`; test: `test/quota-sheet.test.js` · area: dashboard

- **The amber and red thresholds live in one file (owner, 2026-12-03, suggestion 3)** — they were in `public/app.js` and `public/quota-sheet.js`, so changing one left the other behind and the bar could call a number amber while the sheet called it green. They are now in `public/quota-level.js`, read by the bar, the sheet, the quota chips and the Jev credit view. Code: `public/quota-level.js`, `public/quota-sheet.js`, `public/app.js`, `public/quota-chips.js`, `public/jev-view.js`; test: `test/quota-sheet.test.js` · area: dashboard

- **Unified Claude Code moves fail closed and replay honestly (review fixes, 2026-12-03)** — the opt-in unified move path now refuses every gateway target instead of launching native Claude with a gateway label, because a credential reference and a verified route are not a per-session executor. The selected `--model` and `--effort` are forwarded and checked on the live process; a failed move replays its real failure, an idempotency key is bound to its payload, and a parked move can be retried or cancelled with source revalidation. Pending input stays with the send queue, the single guarded delivery owner, and the legacy account swap, park/resume and auto-park paths share one per-session gate. MiniMax and OpenCode Go report billing `unknown` instead of a guessed plan. Code: `unified-seats.js`, `move-transaction.js`, `server.js`, `parking.js`; tests: `test/unified-seats.test.js`, `test/move-transaction.test.js`, `test/unified-routes.test.js`, `test/parking.test.js`; doc: `docs/UNIFIED-CLAUDE-CODE.md` · area: sessions

- **OpenCode sessions allow all permissions (2026-12-03)** — dashboard and command-line session launches set the blanket permission allow setting, including external directory access, so agents can work across checkout folders without approval blocks · area: sessions

- **Unified Claude Code seats: a safe, opt-in move path (owner plan, 2026-11-30)** — the eight-seat plan now has a registry and a move journal in the tree: `GET /api/providers` reports each target seat and its capability honestly, `GET /api/sessions/<s>/move-options` and `POST /api/sessions/<s>/move` validate a native stop-and-resume move, and a restart recovery never launches a second agent. Off by default (`unified-sessions.json`); the existing Claude-account route is unchanged, legacy MiniMax/Codex/OpenCode CLIs stay on their own paths, and no provider was probed. API/gateway seats stay blocked until a credential reference and a verified route exist. Code: `unified-seats.js`, `move-transaction.js`, `server.js`; tests: `test/unified-seats.test.js`, `test/move-transaction.test.js`, `test/unified-routes.test.js`; doc: `docs/UNIFIED-CLAUDE-CODE.md` · area: sessions

- **DeepSeek OpenCode sessions open again (2026-12-03)** — route DeepSeek V4.1 Flash to OpenCode's actual free model instead of a nonexistent OpenRouter free ID. Keep OpenCode and OpenRouter credentials separate; preserve saved dashboard selections. Regression coverage: `test/opencode.test.js`.

- **The session list shows each session's token count (owner, 2026-12-03)** — a session's token burn was only visible in the Usage view, so the owner had to open it to see which session eats the week; every sidebar entry and board row now carries a compact chip (`12.3M tok`) with that session's tokens over the 14-day usage window, and its tooltip gives the exact total plus today's split (input / output / cache read / cache write). A session that never burned a token shows nothing, and a usage summary from an earlier day says "today: unknown" instead of zero. Cost stays in the Usage view (the cost chip was dropped in October). Code: `public/usage.js` (`sessionTokenChip`), `usage-view.js` (`forSession`), `public/app.js` (`syncTokenChip`), `public/style.css`; tests: `test/usageview.test.js`, `test/session-token-chip.test.js` · area: dashboard

- **The wake log says what really woke the manager (owner, 2026-12-03)** — the 48 h audit of the manager's wakes found the log itself wrong on four points: the hourly sweep was counted as an owner prompt (the classifier knew only the old wording "Manager hourly sweep", while the manager's own `ScheduleWakeup` payload says "Hourly manager sweep"); the watchdog nudge and the harness check are typed by the harness into the manager's box and were counted as the owner too; a prompt pasted into that box arrives wrapped in `<pasted_content id="...">`, and the wrapper hid the start of the text from every pattern, so the manager's own restart kick was never a `kick`; and a manager session whose every turn was refused by a usage limit never billed, so it left no ledger row and the ledger-only discovery missed it (the live manager of 2026-12-03 was absent from the log with all its wakes). 48 "owner" wakes were really 11. The sweeps are a `sweep` in either wording, the harness prompts are their own triggers (`watchdog`, `harness_check`), the wrapper is stripped before the patterns run, and the transcripts are also found through the live tmux session map. The recomputed total now matches the usage ledger to the cent. Code: `manager-wakes.js`; test: `test/manager-wakes.test.js`; doc: `docs/MANAGER-WAKE-AUDIT-2026-12-03.md` · area: harness

- **The quota sheet reads by provider, and a flat fee never sits next to pay-per-token money (owner, 2026-12-02)** — the "Subscription quota" popup was one flat list: the API orgs first, then the Claude accounts, then the other plans, so a line said nothing about which provider it belonged to and a 200 EUR/month subscription stood next to a dollar spend with nothing to tell them apart. The sheet is now **"Quota by provider"**: one section per provider (Anthropic, OpenAI, MiniMax) with a chip for its worst window, and inside each provider a **Subscription** group (a flat monthly fee, its time windows in %) apart from an **API** group (pay per token, money in $). One row grammar for both (name, value, when): the value is the label itself — a percentage or a dollar amount — with no bar (owner 2026-12-03: "no need for the bar visualization percentage label is better"), so the sheet is shorter and the number is what the eye compares. Each provider folds away (owner 2026-12-03: "each provider collapsible"): the name is a button with `aria-expanded`, the chip stays visible so the sheet still answers "how full is this one" at a glance, and a folded provider stays folded when the sheet refreshes. The HTML is built by `public/quota-sheet.js` (pure, unit tested); the dead CSS of the old list is gone. Code: `public/quota-sheet.js`, `public/app.js`, `public/style.css`; test: `test/quota-sheet.test.js` · area: dashboard

- **A daily job can run without leaving its window open (owner, 2026-12-02)** — `cbsession -B` starts a MiniMax session headless (`mcode exec`): it runs one prompt and ends by itself when the work is done, instead of leaving a TUI that held about half a gigabyte long after the job finished (the nightly RTSP and the daily game-bot run of 2026-12-02 did: done at 07:20 and 07:50, still resident at 11:30). The final message is written to `~/handovers/<name>.final.md`. Code: `scripts/cbsession`; test: `test/cbsession.test.js` · area: host

- **The health watchdog now sweeps the workers a test leaves behind (owner, 2026-12-02)** — a fixture that leaks stayed alive forever: on codebox a fake `mcode` from a v2 bench run had been running since Nov 28 with its working directory already deleted, next to three private tmux servers of test runs. The old leftover rule only knew test command lines (`node --test`, vitest), so it never saw them. The watchdog now finds a worker whose parent is gone when it is a stub in a temp dir (with a temp or deleted working directory) or a private tmux server of a test run, and kills it at every cleanup level. A socket a person named (`tmux -L work`) and the dashboard's own tmux are never touched. Code: `scripts/health-watch.js`; test: `test/health-watch.test.js` · area: host

- **Codex and OpenCode commands group in the reader (owner, 2026-12-02)** — their lower-case tool lines (`exec`, `bash`, `read`, `grep` …) showed one by one; they now collapse into the same group as Claude's · area: reader
- **Docs: OpenCode database use (2026-12-02)** — REFERENCE lists what the reader and park/resume read from the OpenCode database and how a pane finds its session · area: docs
- **The cloud card shows its Claude login under the input box (owner, 2026-12-02)** — the `login <name>` text from the entry below sat in the card header, which card view and the phone hide; it now ends the line under the input box (`cloudLoginText` in `public/cloud-note.js`; test `test/cloud-note.test.js`) · area: cloud

- **A cloud card names its Claude login and says a picture will be shrunk (owner, 2026-12-01)** — the card header of a cloud session now shows `login <name>` (which Claude login runs it, since a start picks one with headroom), and attaching a picture while a cloud card is the target shows a note that it is shrunk to about 8 KB, so a blurry answer is no surprise. Code: `public/cloud-note.js`; test `test/cloud-note.test.js`; options for bigger pictures in `docs/cloud-pictures-design.md` · area: cloud

- MiniMax plan: the audit recounted served calls only (4 390 in 30 h, 1 331 on M3). `minimax-reset-watch.service` works again (the script was missing); the cuts to game_2048, the Sherlock shadow, banner reads and the fleet report are in VirtualPyTest (docs/minimax-usage-audit-20261201.md). · area: minimax

- **`integrate wait` waits for the result, not for the deploy (owner, 2026-12-02)** — the lane tells the requester "deployed" and runs its test after the deploy in the background, so the wait used to return while that test was still to come: the session read the status again for the result (four times on 2026-12-02, each read a model call). A request that is deployed but whose test after the deploy has not run yet is now **not settled**: the wait holds until that result is known (`requestSettled`, the kv field `pending`), and the client keeps waiting while it is pending. Code: `integration-lane.js`, `integration-routes.js`, `scripts/integrate`; tests: `test/integrate-wait.test.js`, `test/integration-lane-wait.test.js` · area: integration-lane

- **A question form shows its question, not the key hint (owner, 2026-12-02)** — a session asking a multi-option question (options with descriptions, "Enter to select · Tab/Arrow keys to navigate") showed that key hint as the reason in the answer popup; the question above option 1 ("What should happen when a guest's expiry date passes?") is now shown · area: needs-you
- **The nightly RTSP night no longer blames the capture side for a tile it saw play itself (owner, 2026-12-02)** — the night can read the same tile twice (the re-check of last night's black tiles, then the sweep of the grid); when the two disagree the tile is **flaky**, and the row says so instead of naming the host's capture side as the fault. The report carries `tile_flaky` and the night's history lists those tiles apart. Code: `scripts/agent/rtsp_replace.py`; test: `test/rtsp-check.test.js` · area: rtsp-nightly

- **The nightly RTSP drift warning no longer cries wolf on a host that is recovering (owner, 2026-12-02)** — the rule took the magnitude of the change of the A/V offset, so a distance that was shrinking was warned about as "the tile reads black once the two are more than 1 s apart" (on 2026-12-02 BFM2 recovered, 890.113 s → 0.003 s, the tile playing, and the night still warned). The rate is now the change of the distance and only a distance that grows is warned about. Code: `scripts/agent/rtsp_replace.py`; test: `test/rtsp-check.test.js` · area: rtsp-nightly

- **RunPod chip finds the key the CoC training uses (owner, 2026-12-01)** — the chip said "no key" although the key was already in `~/.env`; it now reads `RUNPOD_API_KEY` from the service environment, then `~/.config/runpod/api.env`, then `~/.env` · area: dashboard
- **A session you resume is not parked again for the same archive (owner, 2026-12-01)** — a session archived in the Claude app came back on Resume and was parked again within 30 s, because `claude --resume` keeps the archived Remote Control id. Resume now holds the auto-park while that id stays the same (a new id, after you reconnect Remote Control, ends the hold). State in `archive-hold.json` · area: parking
- **Desktop app: a page of your server opens in a new app window (owner, 2026-12-01)** — "open page", a shared page, a file or a picture clicked in the Mac app now opens in its own window of the app instead of your normal browser; a link to any other site still opens in the browser. This replaces the 0.1.1 rule. Needs the new app build (0.1.2) · area: desktop app
- **The top bar says "full" for a plan that is used up (owner, 2026-12-01)** — Codex showed "0% 5h 100% wk" while its week was spent; any plan with a window at 100% now reads "full" (with the time it is back when known), as the Claude accounts do · area: dashboard
- **RunPod credit in the top bar (owner, 2026-12-01)** — the RunPod balance shows beside the OpenRouter credit (amber at $5, red at $0; the tooltip has the spend per hour and the hours left). It needs a RunPod API key: `RUNPOD_API_KEY=` in `~/.config/runpod/api.env` on the box (or the same variable in the service environment); with none, the chip says "no key". `GET /api/runpod-credit` · area: dashboard
- **The Needs you list says more about a stopped session (owner, 2026-12-01)** — a session that stopped without a filed question showed only the AI's one-line reply. Its row now lists its last message, why it needs you or why it stopped, what the AI would answer and the options it saw · area: needs-you
- **A picture sent to a cloud session is capped at 8 KB of base64 (owner, 2026-12-01)** — a real cloud session refused to retype a 25 KB block into a file, so it could not look at the picture; at 8 KB (picture shrunk to 800 px down to 200 px) a real cloud session decoded it and read the word and colours. Code: `cloud-attach.js`; test `test/cloud-attach.test.js` · area: cloud
- **A cloud start runs on a login that has room (owner, 2026-12-01)** — New session > cloud always used the default login, which was at its weekly limit while the active login had room, so every cloud session answered "You've hit your weekly limit". The start now takes the first login with headroom (active first), tries the next once if the start fails, and the result and `cloud-sessions.jsonl` say which login was used. Code: `cloud-launch.js`, `scripts/cloud-start`; test `test/cloud-launch.test.js` · area: cloud
- **A cloud session is told not to judge a picture's base64 by eye (owner, 2026-12-01)** — a flat picture gives long runs of one letter and a session called it corrupt without decoding it; the line under the picture block now says to decode and open the file · area: cloud
- **Questions in the session panel, and a `waiting` stop on an owner question reaches Needs you (owner, 2026-12-01)** — the side panel has a Questions section (open questions of the session, options, recommended one outlined, click jumps to where it was asked); a `STATUS: waiting: ... Q373` or "waiting: owner's decision" line was read as a lane wait and never reached the Needs you bar, it is now the owner's turn (`stall.js` waitsOnOwnerQuestion, `ask-model.js`); test `test/waiting-owner-question.test.js` · area: dashboard

- **A picture reaches a cloud session (owner, 2026-12-01)** — New session > cloud and a cloud card's message box refused a picture ("a picture cannot be sent to a cloud session") because the Claude program sends text only. The picture is now shrunk on codebox (ImageMagick, longest side 1000 px or less, JPEG) and goes inside the message as a base64 block with a line telling the cloud session to decode it and open it with its Read tool; it shares the 60 KB cap with the other files, and a picture that cannot fit even shrunk is refused with that reason. Code: `cloud-attach.js`; tests `test/cloud-attach.test.js`, `test/cloud-launch.test.js` · area: cloud
- **A longer text hides the controls beside the input box (owner, 2026-12-01)** — once the box holds two lines, the target, text-size and conversation-mode controls on its left step aside and the box takes their room; they come back when the box is empty (after a send or a delete). Computer layout only · area: dashboard
- **The input bar moves left of the session panel (owner, 2026-12-01)** — with the panel open (or its thin strip) the bar at the bottom ran under it; it now ends where the panel starts · area: dashboard
- **The nightly RTSP night ships its own history section into the doc (owner, 2026-12-01)** — the paste into the doc was the last manual step of the night; the night now opens a branch on the docs repo, writes its section after the last night, commits it and asks the lane to merge it, and it never writes in the checkout of the session · area: rtsp-nightly
- **The nightly RTSP noise floor is the median of the last seven nights (owner, 2026-12-01)** — one night was a small sample: a host whose jitter moves from night to night got a floor that moved with it, so the drift warning was early on one night and late on the next; the floor is now the median of the nights, and the report says how many nights were read · area: rtsp-nightly
- **The nightly RTSP proposal says on the printed line for how many nights it was proposed (owner, 2026-12-01)** — the report carried the streak of a proposal but the printed line did not, so a proposal that never moves was only seen by opening the report · area: rtsp-nightly
- **The chat reader shows a MiniMax session's conversation, not its terminal (owner 2026-12-01)** — a MiniMax card showed the raw screen ("Loading 12min44s ... Alt+Enter queue") in the reader because only Claude and Codex sessions had a file to read. The reader now reads mcode's own session file, found by the text on the pane (the Codex way) and kept through restarts; prompts, replies and tool lines show, spinner and dock text do not. Code: `minimax-log.js`; test `test/minimax-log.test.js` · area: reader
- **The nightly RTSP drift warning follows the noise floor of the host (owner 2026-12-01)** — a fixed line cried wolf on the hosts whose clock is noisy and said too late on the clean ones; the line of a host is now its own jitter (what its devices showed the night before) times a factor, and the report says the floor and the line of every host · area: rtsp-nightly
- **The nightly RTSP night re-checks last night's black tiles on every night (owner 2026-12-01)** — a recovery was read on no night at all, because the re-check waited for the full sweep; it is a handful of cards, so it runs on every night and opens the card by its title, which is not always the device's name · area: rtsp-nightly
- **The nightly RTSP night writes its own history section (owner 2026-12-01)** — the history of the nights was missing four nights in a row because the numbers had to be re-typed by hand; the night now writes its own section, in the doc's format, next to its report · area: rtsp-nightly
- **The nightly RTSP proposal says for how many nights a slot held the same channel (owner 2026-12-01)** — a proposal that never moves was invisible in the list; the row now carries the number of consecutive nights that slot held the same channel · area: rtsp-nightly
- **The nightly RTSP night warns about a drifting tile before it goes black (owner 2026-12-01)** — the night already measured how far the host's audio and video sit apart; it now names the devices that are heading for a black tile (over 0.5 s apart, or growing faster than 5 s/h) while the tile still plays, so the drift is heard days before the black picture · area: rtsp-nightly
- **The nightly RTSP night offers the empty slots a channel nobody has offered yet (owner 2026-12-01)** — the same five channels were proposed every night and the owner stopped reading the list; the proposal now walks over the free list (the candidates nobody has been offered come first), and the row says how many nights each one was offered · area: rtsp-nightly
- **The nightly RTSP night re-opens the tiles that were black the night before (owner 2026-12-01)** — a recovery is read in the browser instead of guessed: the report says which of last night's black tiles play now and which are still black · area: rtsp-nightly
- **The nightly RTSP sweep no longer calls a half-read grid a fleet that plays (bug-81def50d)** — on 2026-12-01 the sweep opened 70 of the pi4 grid's 113 cards and the report still said ok; the grid says how many pages it has, so a sweep that stopped early now says so, names the pages it did not read, and carries how much of the grid it read · area: rtsp-nightly
- **A cloud start no longer offers a folder that cannot work (owner 2026-12-01)** — the project list showed a "mycodebox" that was the deploy lane's own copy; it is never on a branch, so every cloud start from it failed with a git message. It is hidden, the real mycodebox folder is listed under that name, and a folder with no branch now says so in plain words · area: sessions
- **"Open" on a Needs-you item goes to where the question was asked (owner 2026-12-01)** — it showed the chat wherever it was last scrolled. It now puts the message that first names the question at the top, so what led to it is right there; a stop with no filed question opens at the start of its last reply. In the phone popup the title of a manager question opens it too · area: dashboard
- **OpenCode can be picked for a new session (owner 2026-12-01)** — the new session window has OpenCode with four free OpenRouter models from four different companies, one preselected; paid models are refused. The session shows working / idle like the others. Free providers may keep what is sent to them · area: sessions
- **One way less to open the session panel (owner 2026-12-01)** — the panel button in the card header is gone: the icon column at the right edge already opens the panel and its arrow closes it · area: dashboard
- **Text files can be sent to a cloud session (owner 2026-12-01)** — an attached text file (60 KB over all files) now goes inside the message, on a cloud card and in the first task of a new cloud session. Only files attached in codebox are read. Pictures and other binary files are still refused, with the reason: Claude's send command takes text only. Pictures stay unsupported (decided 2026-12-01 by the manager: no unofficial use of the owner's Claude sign-in) · area: dashboard, cloud
- **MiniMax limit: nightly RTSP on Flash, fallback stops at the plan limit (2026-12-01 audit)** — the RTSP night ran on the heavy M3 model (1 673 calls in 7 days, one night 1 104) and now runs on Flash with a 120-call stop; the manager's AI fallback pauses 30 min on the first "usage limit reached" answer instead of hammering the plan. Report: docs/minimax-usage-audit-20261201.md · area: manager, rtsp-nightly
- **Chat pictures open full screen and zoom (owner 2026-12-01)** — on a phone a screenshot in the reader was too small to read. A tap now opens it full screen: pinch or tap to zoom, drag to move; Back, Esc or × closes, and a button still opens it in a new tab. Shell cache `ghosty-shell-v252` · area: dashboard
- **The Cloud list always gets its "open" button (2026-12-01)** — a list that loaded before the page knew the cards stayed without the button until reopened; it now redraws when a card appears · area: dashboard
- **No hidden "remove group" button on touch screens (owner 2026-12-01)** — in the phone side panel a hand-made group's header had an invisible × that a tap made visible, and a tap on it removed the group with no question. It is now shown only where there is a mouse · area: dashboard
- **"Send to" shows pinned sessions first (owner 2026-12-01).** The session selector under the message box now opens with a Pinned group, in the side panel's order; the other sessions follow, sorted by need as before.
- **Cloud sessions open inside the dashboard** — tapping one jumped to claude.ai and could end on "This session couldn't be found". It is now a normal card: you read the conversation, send it messages and see whether it is working, without leaving the dashboard. · area: cloud
- **Mac sessions are visible again in the phone's session list** — the separate Cloud list took half the drawer and pushed them out of sight. · area: dashboard
- **On a phone, send, mic and attach stay beside the session selector** — they used to sit beside the text box and jump up once a message grew past one line. · area: dashboard

- **A cloud session also starts when the local copy is a little behind** — a start was refused whenever a change had just been merged; now only unpushed local work stops it. · area: cloud

- **Starting a cloud session from New session works** — the dashboard could not find the claude program, so every start waited two minutes and failed with a misleading message. It now finds it, and if a start does fail it stops at once and says why. · area: cloud

- **The cloud tick box in New session is dark** — it was a white box; it now uses the dialog's colours, and its label is just "cloud". · area: dashboard

- **New session is compact on a phone** — the agents and a single priority button (tap: P0, P1, P2) share one line, the models fit on one line, and the cloud option is a tick box under them for Claude. · area: dashboard

- **MiniMax sessions turn red only for their real dialogs, and a wait is no longer called a deploy wait by default** — words in a MiniMax reply or typed draft no longer read as a prompt, its file-write approval and question dialogs are now detected, and a session waiting on a time, a quota or its own job is no longer shown as waiting on a deploy · area: dashboard

- **A reply that only quotes a prompt no longer turns a session red** — a Claude or Codex session whose input box is on screen is not read as waiting on words in its reply, and a quoted prompt phrase never counts, so its closing STATUS line is read again. Real prompt screens are detected as before. · area: dashboard

- **The top boxes show device names, and your own approvals leave the Suggestions box** — a device id inside a job's title or a purpose line now reads as the device's name, and an item you already approved is no longer listed while it waits to reach its Mac session. · area: dashboard

- **A health report no longer holds a secret of a process command line** — the process tables of the report, the manager alert and the log line are masked before they are written, so a token that came as a JSON argument (`{"token": "..."}`), as a flag (`--api-key=...`) or as an environment assignment (`TOKEN=...`) is gone from the report, and the report of 2026-12-01 was masked in place · area: harness

- **Fewer random test failures, and one more crash leftover is cleaned up** — the stand-in agents of six more server tests take a message of several lines as one turn (one shared helper), every changed-only test run now includes the tmux cleanup check, and the folder the dashboard makes to start a cloud session carries the cleanup mark, so the health watch removes one a crash left · area: tests

- **Two tests that could turn the check after a deploy red are fixed** — the accepted-result test no longer lets a late multi-line message run over the step it checks (its stand-in agent takes one message as one turn and the test waits for it to go quiet), and the suggestion-sweep test ends its private tmux server when a run is cut off · area: tests

- **A new test folder can no longer be missed by the cleanup** — tests and test scripts make temp folders one shared way (`scripts/tmp-mark.js`), every name starts with `ghtmp-`, and the health watch removes only that mark, so the hand-kept prefix list is gone. A test refuses any other way. A branch that still calls `mkdtemp` in `test/` or `scripts/` must switch after merging main. The test dashboard's folders and each test run's TMPDIR carry the mark too · area: tests

- **Two tests now cover what they claim** — the browser test's sample question saves a choice number followed by a reason, as real questions do, and checks the recommended mark; the spawned-session test again waits long enough (65 s) to hear an owner notice that is sent late · area: tests

- **A finished session is no longer kept open for a check that will never come** — with testers off for a repo, a change nobody judged (or a tester still queued) no longer holds the session that made it, and no verdict is asked for, also while that session is open · area: tester

- **No more requests to judge mycodebox changes nobody is waiting on** — with testers off for a repo and the developer session closed, a tester that ends with no verdict no longer wakes the manager; the change stays recorded as not judged. A developer still open is reported as before · area: tester

- **A tester no longer takes a merge without its deploy as live** — a request that ended merged while the deploy it asked for never ran now counts as not landed, so its test lines wait. Docs-only changes count as before. The notice about waiting lines no longer asks for a fix when nothing is open · area: tester

- **Testers can check more on the throwaway dashboard without their own helpers** — its stand-in session can show a permission menu, plan prompt or confirm stop, or end a turn with a chosen question; the done check can run within seconds; and the rule that test sessions named zz- send no notices is written down. The tester verdict's refusal now says what each listed request is today instead of repeating an old state · area: tester

- **A report on a finished suggestion is no longer read as a new one** — a line like "Suggestion 1 is now live: ..." in a session's report adds nothing to the suggestion list · area: needs-you

- **Older everyday-word suggestions are checked again** — when the plain-words check gets stricter, a saved text it now refuses is rewritten (3 tries; after that the row shows the original and says it was not simplified) · area: needs-you

- **Suggestions are in everyday words sooner, with fewer technical terms left in** — a new row is rewritten as soon as it joins your list (also an approval for a Mac session), and waiting ones about 30 s after a dashboard restart; the check now also refuses plurals such as "GPUs" or "PNGs", and "ffmpeg", "ADB" and "H264" · area: needs-you

- **A manager message sent the instant a session stops is checked too** — a message to a session that just ended "done" with open items could be typed without saying whether it accepts the result, because the dashboard's status was one check behind. · area: sessions

- **The cost chip and usage view read less from disk** — after the first load following a restart, a new cost summary no longer reads the usage history that is too old for the period shown. · area: sessions

- **`integrate request` says at once when a branch needs the manager's approval** — a change to a deploy, lane-control or guard file was queued with "keep working, wait for the lane" and came back seconds later held for approval; the first reply now names the files and tells the session to ask the manager · area: integration

- **The dashboard reads much less from disk** — the task list, tester runs and owner-question list are read again only when they change, and the wake check, decision list and per-request usage lookup read only new lines · area: sessions

- **An automatic answer no longer lands on a permission menu whose cursor was moved** — the menu was recognised only with the cursor on option 1, so a harness message or another session's send could pick an option; a kept result cut by a restart is also no longer typed twice · area: sessions

- **"Not live yet" no longer gives a false end time, and the waiting line names what holds it** — a lease a long run keeps renewing is shown as held since a time with no end, instead of an expiry that keeps moving; a waiting session is asked to name the catch-up deploy and the lease in its STATUS line · area: integration

- **Close a stuck tester reopen with evidence** — the owner or the manager can now close a tester's reopen that no tester can clear any more (mycodebox testers are off), by writing what shows the line holds; a deploy alone still never clears it · area: tester

- **Start a session in the cloud from New session** — a cloud switch in the New session dialog starts a Claude cloud session for the chosen project; cloud sessions started that way show in the left panel as cloud:<name> · area: cloud

- **The stop-command guard no longer takes a folder variable on trust** — a folder kept in a variable now counts only when written so the shell itself refuses it if empty, and not at all when the command could change it in a way the guard cannot read; 21 command forms that could have stopped other sessions' programs are now refused · area: session guard

- **No tester for mycodebox** — mycodebox merges no longer get a tester session; the session that wrote the code reviews its own change before shipping. VirtualPyTest is unchanged · area: tester

- **A restart no longer shortens the wait after a failed suggestion check, and an unwritten message is not counted as sent** — frequent deploys could call the model again every few minutes, and a reminder that failed to save never went out · area: suggestions

- **A tester's ideas go to the manager** — a tester still lists its improvement ideas after its verdict, but builds none: the approved ones go to the manager, who hands them to a builder session · area: tester

- **The top bar shows the tests under way** — a Testing tile beside Integration counts the testers with no verdict yet and the merges whose tester is waiting to start, leads with the session being tested, and lists them per project; a tap opens the tester. · area: dashboard

- **A merge result held behind a draft or a permission prompt is checked again too** — when it is finally typed it says whether the dashboard runs the new code now, not what was true when it was held · area: integration

- **Suggestion follow-ups no longer stall during busy deploy hours** — retries, plain wording, reminders and unbuilt-work messages waited for five minutes without a restart; they now also run shortly after a start when due, without repeating messages or model calls · area: suggestions

- **Testers only test, then close** — a tester session that gave its verdict is no longer asked for improvement ideas or handed approved ones to build, so testers stop turning into builders and piling up · area: tester

- **The kill guard sees through more command forms** — `xargs -rn 1 killall`, `xargs ionice -c3 killall` and `stdbuf -o0 pkill node` used to slip past the check that blocks killing every session's processes · area: session guard

- **Codex sessions in one folder are no longer mixed up** — resuming a Codex session and its usage line now use only the conversation whose text is on that session's screen, and the reader remembers it through dashboard restarts · area: sessions

- **A tester run says why the earlier proof was not reused** — when lines that had passed get a tester again, its run entry names the check that stopped the reuse, so nobody has to replay old records to find out · area: tester

- **A folder variable set after moving into a folder no longer counts on later lines** — if the move had failed, the process search could have reached other sessions; stop the command on a failed move first, or keep everything on one chain (suggestion 3) · area: session guard

- **A Codex table reads as one table** — the reader now shows a Codex session from Codex's own conversation log, with the text as written and the earlier conversation; before, it was rebuilt from the terminal, which broke tables into separate boxes · area: reader

- **The reused pass survives a cleared red run** — a pass is also kept after the lane has marked an unrelated red test run as cleared; before, the clearing made every later merge test the unchanged line again · area: tester

- **A child's question is not typed into a starter whose agent just quit** — the agent is checked again right before typing; if it is gone, the question goes the fallback way instead of into the plain terminal (suggestion 1) · area: harness

- **Stopping processes by group is allowed only for a session's own group** — the guard accepted any group number, so one command could end another session's processes (suggestion 2) · area: session guard

- **A new question is announced even right after the last one** — a session's different question within a minute of its previous one was silently dropped; only an exact repeat is held back now (suggestion 2) · area: needs-you

- **The test copy of the dashboard shows typed text in its input box** — its stand-in session used to show it below the box, so a test of "do not type over a draft" read the box as empty · area: tests

- **A merge result delivered late says whether the dashboard runs it now** — a result kept until the session stops is checked again just before it is typed, so it no longer says the new code is not loaded when the dashboard already restarted on it · area: integration

- **The kill guard trusts a folder variable only when it surely still holds your folder** — a variable that was emptied again, or set where the setting does not carry over (a subshell, a skipped branch, another shell), no longer lets a search-and-kill through · area: session guard

- **A less noisy backup kill guard is in the repo, not installed** — the new version lets plain text that only mentions `pkill` or `killall` pass and is now tested, but codebox still runs the old, stricter one, which can still block such text (suggestion 1) · area: session guard

- **A left process no longer stalls a test run after its plugin tests** — the runner waits 5 s for plugin-test output after an exit, then goes on to its cleanup, and ends plugin tests that ignore a cut. · area: tests

- **A tester is shown the right merge when another session built the item** — the brief also searches under the other session's suggestion number when the duplicate-work check matched the two items. · area: harness

- **Only the owner answers a permission prompt or a person-only confirm, whatever the path** — the plan approval prompt now counts, a confirm asked in a finished reply is protected too, scripts on the voice answer are refused, and the server's own automatic messages wait until a permission prompt is gone instead of typing into it · area: sessions

- **The kill guard also stops a broad `pkill` or `killall` run through `find -exec`** — `find . -exec pkill node \;` used to slip past and could end other sessions' processes (suggestion 1) · area: session guard

- **More ways of saying "waiting for another session's merge" are understood** — saying whose merge it is after the word merge could still queue your own unfinished work; it is now a plain wait · area: integration lane

- **Changes to the kill and send-keys guards now wait for the manager's approval** — like the other session guard files; a test fails if a new guard module is left off that list · area: integration lane

- **The kill guard also stops `killall` and `pkill` run through `xargs`** — `pgrep ... | xargs killall` used to slip past the check that blocks killing every session's processes · area: session guard

- **The delayed-starter test runs in about half the time** — it no longer waits for the once-a-minute notice timer, still checks that you receive nothing, and its last step now proves you hear of the new question, not an earlier one (suggestion 1) · area: tests

- **The test safety check reads every usual way of starting tmux** — a start written with other options first, or inside a command line, could slip past when set up before its cleanup · area: tests

- **A tester verdict survives a dashboard restart** — when the reply is lost, the tool waits, checks whether it was recorded, and posts again only if it was not, so it is neither lost nor posted twice (suggestion 1) · area: harness

- **A passed line is not tested again when only other files' tests went red** — a red test run after a deploy no longer cancels a pass whose own code and tests are unchanged, and a tester started for a separate bug fix is told to reuse that proof and test only the fix · area: tester

- **Browser checks can play a status change** — the shared helper now sends a working, then stopped status to the page, so a check can see the alert that only fires on a change without writing its own socket code · area: tests

- **An OpenCode session still counts as a starter** — the rule that only a running AI agent counts had left it out (suggestion 1) · area: harness

- **More technical words are caught, and a suggestion that stayed technical says so** — technology names and short forms now count as technical words in every text meant for you; when a suggestion still has no everyday text after three tries, its row says it was not simplified · area: needs-you

- **Sessions no longer look gone for a moment after an action** — every server check that reads the session list now uses the last poll while a new one is due, and a dashboard that connects at that moment gets the list at once · area: sessions

- **Two more ways around the stop-command safety rules are closed** — a search fed into a loop from the side, or a stop run in a helper shell, can no longer end other sessions' programs · area: harness

- **The alert for a builder kept open says when a busy machine caused the delay** — if the done check had to wait because the host was loaded, the alert gives how often and when, and the check's log records it · area: harness

- **The test dashboard can ignore a busy host** — with `--idle-host`, a tester's throwaway dashboard still messages its sessions when the machine is loaded, so acceptance can be tested · area: tests

- **Approved suggestions not yet passed on are in everyday words too** — each such row in your list is rewritten and says what happens if you don't answer, and the line at the top now says which rows it covers · area: harness

- **Waiting for another session's merge no longer merges your own work** — a session saying it waits on another session's merge could have its own uploaded, unfinished work queued for merging; it is now treated as a plain wait · area: integration lane

- **No agent can answer another session's permission prompt or person-only confirm** — the send route now refuses it unless it comes from the owner's dashboard; before, this rule was only written in the agents' instructions · area: sessions

- **A question is no longer sent to a plain terminal** — a session counts as another one's starter only while an AI agent runs in it; before, an exited agent's open terminal still counted and the question was typed into its shell (suggestion 1) · area: harness

- **The stop-command safety rules are now all in the tested guard** — a search of your own folder is no longer refused when the folder is stored in a variable, and broad stop commands that slipped past the first version are refused; the old safety script stays on as a backup · area: harness

- **An unpushed branch is no longer sent for merging** — a session waiting on someone else's merge could have its own unpushed branch queued, returned and queued again, waking it each time · area: integration lane

- **Test cleanup cannot reach the live terminal server** — two tests now close their own server by its exact address, and a check fails a test that sets up the safety cleanup too late · area: tests

- **The plain-words count shows rewritten questions that went to the manager** — they get their own total instead of being listed as "no later question"; applies from this change on (suggestion 1) · area: harness

- **Merged worktrees are cleaned up again** — a lane change had turned two of the cleanup's settings into comment text, so every merged worktree was left in place · area: integration lane

- **One more test tmux server is cleaned up, and the cleanup cannot reach the live one** — the send-keys guard test's server no longer outlives a cut-off run, the guard test now catches that setup, and the cleanup ends a server by its exact socket · area: tests

- **A finished session keeps its five-minute wait when another one closes just before it** — closing one cleared the idle time the check reads, so a session more than an hour past its verdict was closed at once (suggestion 4) · area: harness

- **A test run cut off by a restart now cleans up** — when the program reading a run's output went away, the runner crashed and left its tests and their background processes running; it now ends them and tidies up · area: tests

- **A restart no longer re-sends stops already handled** — after a dashboard restart a stop is read the same way as before it, so one already routed is not routed a second time · area: manager

- **A search-and-kill loop can no longer end other sessions' processes** — the guard on codebox now refuses a command that searches the whole machine for processes and kills what it finds; list them, check each is yours, then kill by number · area: harness

- **Test tmux servers no longer outlive a cut-off run** — every test that starts its own tmux server now ends it once the test process is gone, and a guard test keeps new ones in line · area: tests

- **A withdrawn approval says when its session reported done since** — your Yes / No row and the manager's notice warn that the work may be finished, so you do not answer as if nothing had arrived (suggestion 1) · area: needs-you

- **A suggestion that mentions finished work is no longer marked built** — "work that's already done" in an item's text describes other work, so the item stays open for triage; the one item recorded wrongly is open again · area: suggestions

- **A stop made during a dashboard restart is no longer lost** — a session that stopped while the dashboard was restarting now reaches its starter, NEEDS YOU or the fallback like any other stop · area: manager

- **A separate bug fix gets its own tester** — a fix shipped under a task whose lines had already passed could be skipped, so nobody else tested it; a fix commit that changes code and names none of the task's lines now starts a tester told to check it · area: testers

- **Fewer good manager questions refused** — a first line such as "This week the invoice is overdue" was refused for starting with "This"; only an opening that points at something unnamed is refused now · area: needs-you

- **A session started by another one keeps its starter right after a dashboard restart** — the first status check had nothing earlier to read, so every starter counted as gone for that check (suggestion 1) · area: harness

- **One session fixes a shared failed test run** — when one run returns several merges, one live session is named to fix it and the others are told to wait · area: integration

- **A returned merge is marked landed by itself** — a later green run that ran the failed tests and contains the merge withdraws the return, so nothing has to be sent again · area: integration

- **A quick tester is no longer told it gave no verdict** — a verdict posted before the tester's start had returned was missed by the silent-tester check, which nudged the tester, told the manager the code was unjudged and would later have closed the session · area: testers

- **The test dashboard can start with prepared data** — `--seed <dir>` loads test files before the server starts, so a tester no longer writes their own launcher; the live data and links are refused (suggestion 2) · area: test

- **The plain-words rule is counted, and a manager question must open with a full sentence** — a count of questions sent back, fixed or shown as written reports itself after a week; the one description line your card shows must make sense alone · area: needs-you

- **Improvement suggestions left to you are in everyday words** — each is rewritten and checked before you read it, and the list says what yes, no and no answer do; the screen test also checks the recommended mark on a manager question · area: harness

- **A session whose latest report is refused is no longer closed right after another session closes** — closing one cleared what the check reads, so the next one in the same pass looked fine; a real-server test now covers this decision (suggestion 2) · area: harness

- **Published pages are no longer replaced by accident** — publishing a file whose name matches another session's page is refused unless the name is chosen on purpose, and the last 5 versions of each page are kept · area: pages

- **The merge status now says whether the test after a deploy passed or failed** — before, a pass left no trace there and a session had to read the lane's raw records; the list also marks pending, passed or failed, and says when a failed one was later marked landed (suggestion 2) · area: testing

- **A manager question shows in full** — "You decide", "Why you" and "If you do nothing" are no longer hidden in a small scroll box above the answer buttons; on a short screen the whole popup scrolls. · area: needs-you

- **A slow test run after a deploy no longer sends merges back** — running out of time before any test failed now counts as no result: it runs again, and after three such runs the manager is told. A test that had already failed still counts (suggestion 5) · area: testing

- **The merge status now shows the test running after a deploy** — when it started, how many merges it covers and how many wait for the next one (suggestion 7) · area: testing

- **Linking a fix says when the task id is missing** — a session with no task of its own was told that two task ids must differ; it is now told to name the task with `--task` · area: harness

- **A final report is no longer read as new suggestions** — lines such as "Suggestion 1: built and live." started a new list, so the report's own sentences came back as five suggestions to judge · area: harness

- **A closed session no longer comes back as a second, unknown one in the history** — a status check that started before the close could add it again; two tests that failed now and then are fixed, one because of this bug and one that relied on a three second timer (suggestion 4) · area: sessions

- **An earlier accepted done no longer releases a later refused one** — a session building approved suggestions stays open while the done it shows lists unfinished work or fails its checks (suggestion 1) · area: harness

- **The duplicate-work warning names every matching session** — it named only one, so a session could check the wrong one and build a fix that another was about to ship · area: harness

- **A checked fix no longer leaves the older task reopened because another line waits** — a tester that holds a line can still confirm a linked fix, if it says why that fix has already landed and needs nothing that is still on its way (suggestion 1) · area: testers

- **No more "held" badge on a session card** — a session the manager holds for quota shows only its Resume button; the hold itself works as before. · area: sessions
- **A session can no longer close another as the owner** — a close sent from a session's own terminal is recorded and judged as that session, whatever name it gives, like a send already is · area: sessions

- **Manager questions say what you decide and what happens if you do nothing, and no codes slip through** — both lines now show on the question card, the list, the phone alert and read-aloud; ids in the answer choices and harness or machine words are sent back · area: needs-you

- **The test after a deploy now finishes even when the dashboard restarts** — each restart used to start it over, so with frequent deploys many changes waited a long time with no result; now the next start picks up the same run and saves what it found (suggestion 2) · area: testing

- **The reader shows a Codex session correctly** — the empty input box, its footer and a menu on screen no longer appear as something you typed, and the last reply is the reply, not the footer. · area: reader

- **A session building approved suggestions closes only after its done is accepted** — a done line that the checks had refused or not yet accepted could close it after 5 idle minutes; it now stays open, and the manager is told once if that lasts 2 hours (suggestion 1) · area: harness

- **Tester skip survives a returned merge** — a returned request whose merge was never pushed no longer turns off the skip of unrelated merges for its whole task · area: testers

- **A dashboard restart no longer breaks an archive in progress** — the restart now waits for it. Before, it could leave the exit command typed but not
  sent, with the session half archived. · area: sessions

- **No extra tester for a docs or test only change while another check is running** — once every line has passed, such a change starts no tester; the earlier change still has to be judged, and any code change still starts one · area: testers

- **No repeat tester when a passed check's own files have not changed** — for a check on an approved suggestion, the earlier pass is reused while the code and test files behind it are unchanged, even if the task shipped other code or another tester is still out; any doubt still starts a tester, and the existing off switch covers it · area: harness

- Removal on close now also covers the dashboard's own worktrees, which the first version always kept; the live checkout itself is never removed · area: harness

- **Sidebar age for a session waiting on its starter** — it showed a cut-off "starte" instead of how long it has waited · area: sidebar

- **Old Opus approvals that never arrived are checked again** — an undelivered approval made before the 30 Nov rule is judged under it; one that is the owner's is withdrawn, comes back for a yes / no and the manager is told not to pass it on (suggestion 20) · area: suggestions

- **The manager is reminded of an approval that has not arrived** — after 3 hours, once per item, so they no longer pile up unseen (suggestion 21) · area: suggestions

- **How often testers are shown the right merge can be counted** — one read-only command reports how many suggestion lines in real tester briefs name a merge · area: testing

- **A warning for crowded task checks** — when a new task puts several numbered parts in one check, whoever starts it and the session doing it are told, since any failed part would read as that one check · area: harness

- **Closing a session now removes its worktree when that loses nothing** (merged, nothing unsaved, nothing else using it), and the daily cleanup removes old temporary files, trash older than 14 days and MiniMax task logs older than 30 days, so the coding machine stops filling with leftovers · area: harness

- **Automatic done-check reminders no longer arrive on top of another message** — every reminder and question now waits 2 minutes after the session last received anything, not only the summary reminder, then goes out by itself; a reminder held back on purpose is logged as a hold, no longer as a failed send, including the time-limit reminder held by typed text · area: sessions

- **No tester stays open silently** — a tester that goes quiet with no verdict is nudged after 1 h and closed after 6 h, and a daily check lists every open tester with why it is open · area: testers
- **When an agent needs you, it says it in plain words** — your screen and phone show what happened, what to decide, each choice, the recommended one and what happens if you do nothing; technical text is sent back to the agent first, an answered suggestion question stops asking for you, and lines meant for the manager say they are not for you · area: needs-you

- **A busy dashboard no longer sends a starter's question to you** — while you or a session changed something (a priority, a new session), the dashboard briefly thought a live starter was gone and could send its child's question to you instead · area: sessions

- **A late "reply finished" report sends the waiting message at once** — when that report reached the dashboard late, a message held for the session waited for the next retry or the time limit; it now goes out as soon as the report is accepted, and not for a report that was ignored · area: sessions

- **A failed deploy no longer costs repeat testers** — one deploy that failed on a git race voided every earlier tester pass of its task; the next deploy is now skipped when both its merge and the failed one change nothing tested, and any doubt still starts a tester · area: testers

- **Cloud branches get an agent review** — a second model reads each cloud branch and passes or returns it, failing closed to the manager; a branch the cloud log names is gated whoever queues it; shadow mode by default · area: integration

- **Testers wait for a free slot instead of being killed** — on a full host a tester start waited for a session slot past its 3 min limit and was killed with no retry; the start now outlives the slot wait · area: testers

- **A tester is shown where each line's work landed** — its brief lists the merges made for the task and by its developer, and names the one for a suggestion when a commit message says so, so work merged earlier is not judged missing · area: testing

- A device that connects to the dashboard directly counts as the owner only when it is on the approved device list (`owner-devices.json` in the state dir); viewing and sending still work from any device, and the Serve address is unchanged · area: needs-you

- **A fix link can be previewed** — the manager or owner can see which earlier failures it would clear before anything is recorded or cleared; a mistyped option now stops the command · area: harness

- **The sender check covers every address of this machine** — a local session could still use another name by calling the dashboard on a different address; those calls and the "Decided for you" undo are now checked too, except through the Tailscale web address · area: send

- **mycodebox ships first and tests after** — the merge lane no longer runs the test suite before a mycodebox merge, so a fix is live about a minute after its turn; the tests run right after the deploy instead, and a red run sends the change back to its session to fix forward · area: integration

- **A mycodebox deploy no longer fails when two git fetches collide** — the live checkout's fetch is tried again after a ref-lock race instead of refusing the deploy · area: integration

- **Approved suggestions say who approved them, and you can say yes or no** — rows read only "Not delivered", so it looked like they waited for you with no buttons; each now names the approver, and any approval that is not yours has Yes (keep) and No (drop) until it reaches its session · area: dashboard

- **The `cbsession -x` dry run works in sessions that may not start workers** — a tester can now check the launch command; real starts are still refused, and such a dry run writes to a temp folder, not over a session's own prompt files · area: harness

- **Linking a fix shows every earlier failure it will clear** — the follow-up's tester and the link reply now list them all, and a tester's pass no longer clears a failure that arrived after it was briefed · area: harness

- **A builder stays open while its code is unchecked** — it was still closed after six hours when its tester said nothing or never started; it now stays until the code gets a verdict, and the manager is told at once about a failed start · area: testing

- **A later change that adds a code file is tested again** — after an earlier pass, a merge that only added new code got no tester, though a new file can change how things behave; new docs and tests are still skipped · area: testing

- **A session waiting on its integration hears the result within a minute** — a result kept back because the session read as busy now goes in once the session has sat idle at its prompt for a minute, instead of after 5; a held one is logged with the reason · area: integration

- **No "needs you" pop-up for a question its starter answers** — the dashboard's toast and browser notification now follow the NEEDS YOU list, so a session asking its starter (or the manager) no longer pops "needs you" on your screen · area: dashboard

- **Copied browser details no longer make a script count as you** — a script on the dashboard's own machine that faked them closed a money question; an answer or approval now counts only from another device, directly or through Tailscale's proxy (a browser on that machine itself needs `GHOSTY_OWNER_LOCAL=allow`) · area: needs-you

- **Testers get a ready-made test dashboard** — one command starts a separate copy with a model login and a stand-in session and removes it afterwards, so testers no longer build their own · area: testing

- **Merged frontend worktrees are removed again** — the cleanup after a merge kept every worktree that held a TypeScript build cache file, which only the daily cleanup treated as a cache · area: disk

- **A finished turn's time is read in Paris time** — the dashboard read the "done 5:58 PM" stamp of an agent as UTC, so a turn that ended an hour ago looked a day old after each restart; idle done testers were never closed because of it · area: sessions
- **A failure fixed under a follow-up task no longer leaves the first task reopened** — the follow-up is linked to it, its tester is shown the failure, and only a pass that confirms it is gone closes the old reopen. Before, the old task stayed reopened although fixed · area: harness

- **A tester that ends on done is closed** — testers that said done and went idle stayed open because the close waited for an answer to the follow-up question most never give; a tester idle on a done line after its verdict and latest round now closes 5 minutes later · area: tester

- **Cloud branches run their tests in a sandbox** — code written on a cloud VM now installs and tests on codebox without access to the home dir, secrets or the network, a first step before cloud work can merge without a manager read; no sandbox on the host means the branch is not run · area: integration

- **Saving settings no longer drops them for a moment** — while the dashboard rewrote its settings file, a check reading it at that instant used the built-in defaults, so a disk limit or a switch you had set could be ignored once; this also made a disk test fail now and then. The file is now replaced in one step. One earlier suggestion that was wrongly shown as built is open again · area: settings

- **A reopen notice now says how to keep the task ID** — whoever started a follow-up had to remember the option or the task got a new ID; every notice of a reopened task now gives the ready `cbsession -R <task>` command · area: tasks

- **A message another session typed no longer shows as yours** — a note one session typed straight into another's window showed in your blue, because nothing recorded who sent it. The dashboard now reads who typed from the sessions' own records, recognises a sender tag at the start of a message, and records everything it types itself; such messages show grey with the sender's name. What you type in the dashboard, on the phone, by voice or in a terminal stays blue · area: reader

- **A follow-up on a never-tested task keeps its checklist** — its tester got only the goal sentence; the task now keeps its "Done when" lines and the tester checks each one · area: testing

- **A builder's code is tested even when filed under another task** — a testing session building approved suggestions now gets its own tester for each change, and an older pass on that other task cannot skip it · area: testing

- **An ignored task id is now said** — a second request for a branch that is still queued keeps its first task, and the reply names the id it did not take and how to use it (run `integrate self-update` on a Mac) · area: integration lane

- **Fixes from the independent check of the test rules** — a testing session that built something could stay open for good or close before fixing a failed check; a follow-up fix could be tested against the wrong task's list; a retried or owner-approved request could lose its task · area: testing

- **The question check also refuses a secret asked for in another word order** — "text your password to me", "your password: text it to me" and "dictate to me your password" are now treated as secret requests, like the wordings fixed earlier the same day; typing your own password on your own device stays allowed · area: owner questions

- **The dashboard checks which session sent a note** — a session on this machine can no longer have its note recorded as yours, the manager's or another session's: it is recorded under its own name. Senders the dashboard cannot place in a session, such as background services, are recorded as before. · area: send

- **You can see whether replies lost in a restart come back** — the server now records each late end-of-turn report, whether it was used or ignored and why, without the reply text · area: reporter

- **The daily full check now tests the message reporter too** — its own tests run every day even when nothing in it changed, so a break caused from outside (such as a Claude Code upgrade) is reported by name; a run that skips them no longer counts as green · area: tests

- **A broken reporter test can no longer slip in** — when the message reporter's files change, its own tests now run with the usual test run and before the change is merged, and a failure stops it · area: tests

- **A reply that ends around a restart still reaches the dashboard** — a lost end-of-turn report, with its note on background work still running, is retried for just over a minute and ignored if anything newer has arrived · area: reporter

- **Returned work reaches the manager too** — a merge returned for a fix, or a tester waiting on a returned or failed one, also lifts "accepted as final", so the session's next request for help is not lost. The "main stayed red, request it again" message is no longer dropped as a repeat · area: manager

- **Fixes wait less on tests** — sessions now run only the test files they touched and leave the wider run to the integration lane; running tests while a merge of main is still uncommitted no longer counts everything new on main as the branch's change · area: tests

- **A session that needs you is red everywhere, also in a tab left open** — an open dashboard tab kept the code it loaded until the app shell itself changed, so a fixed needs-you colour still showed teal hours later; a tab now reloads by itself after a deploy. Every surface now takes its colour from one rule, and a stop that asks you to pay for something counts as yours · area: needs-you

- **A message that arrives around a restart still delays the summary reminder** — when a session's report of an incoming message was lost, including in the 30 seconds of quiet after a failed report, it is now retried for just over a minute · area: reporter

- **A finished session no longer reads idle while Claude's command list is open** — with a tall list under the box the dashboard lost the finished turn, its status line and the saved draft flag; the list is now left out when the screen is read · area: dashboard
- **A branch's own fault is no longer called "main is red" when main is broken at another step** — for a check made of several steps, the lane now compares which step failed on the branch and on main. The notice for a single failing test also reads correctly · area: integration lane

- **Code built by a tester now gets its own test** — when a testing session builds an approved improvement, a different session checks it, and the builder stays open until that check is in; ordinary testing is still not tested again · area: testing

- **The single card's header keeps the session name on a narrower window** — it drops the model, then the project, then the age when short of room, and the side panel now needs a window of 1200 px, so no header button is pushed off the card · area: dashboard

- **No more overlap warning for VirtualPyTest's release note** — the lane keeps both sessions' entries in that file too, so sharing it alone no longer counts · area: overlap-guard

- **A single card says how long its session has been open** — on a computer, the header of the one open card shows the age from the session's first open, and a reopen under the same name (fresh context, account move, crash resume) does not reset it · area: dashboard

- **No more repeat tests from misfiled or already-checked work** — an old task id typed again by mistake is now refused (a real follow-up fix says so), and a test that waited for a restart checks first whether it is still needed · area: testing

- **No more overlap warning for the release notes** — sessions that each added a release note were told to coordinate or wait for one another; the lane keeps both entries, so this file alone no longer counts · area: overlap-guard

- **Four more ways of typing into another session are refused** — the block let the command through behind `timeout` with options or `sudo -u`, inside `$(...)` in quotes, and in a script fed to `bash`; it now refuses these too · area: session-guard

- **Less load from the dashboard and its tests** — the file of a session's conversation is remembered instead of searched for in every project folder each time, bug titles are processed once when matched to merged fixes (same answers; a small extra saving of about 6% on top of the larger fix made the same day), and the restart-safety test uses lightweight shell stand-ins (about 40 CPU seconds a run instead of about 90) · area: performance
- **Sessions can no longer type notes into each other as if they were you** — a note typed straight into another session's terminal showed up there as your own typing. Claude sessions are now refused that command and told to send the note through the dashboard, which records who sent it. Scripts and other kinds of agent are not covered.

- **A tester is closed only once it is finished** — the first version closed a tester 5 minutes after its verdict, which cut short testers building approved suggestions and told six of them to discard edits; it now waits until the done is accepted and no suggestion is open, and a later round closes after its own done · area: tester

- **A follow-up on a reopened task keeps its ID** — a new session taking one over got a new ID, so the tester checked the new task and the old record never updated; `cbsession -R <task>` now keeps it while the task is reopened · area: tasks

- **The saved draft flag sees a draft above a tall command list** — it read only the last 14 lines, so cards and automatic decisions could treat the box as empty while sends were held; it now uses the same reader as the hold · area: sends

- **The Xcode install question is accepted in its real wording** — the first fix passed only a trimmed copy; and asking to be texted, messaged or read a password or PIN is now checked as a request for a secret · area: sessions

- **A dashboard freeze now leaves a clue** — each logged pause of 0.5 s or more also says how long the main thread ran its own code, did system work or waited for a processor (`userMs`, `sysMs`, `cpuWaitMs`, `majorFaults` in `event-loop-lag.jsonl` and `/api/health`); what is left was blocked · area: dashboard

- **Listing filed bugs no longer stalls the dashboard** — each listing stopped every request for about 0.4 s, because each commit title was split into words again for every open bug; once per commit now, about 0.07 s, with the same marks · area: dashboard

- **Each goal of a one-line task list is checked on its own** — a "Done when: 1. … 2. … 3. …" list written on one line was stored as one item, so a tester could not pass or send back one part; it is now stored as separate lines (tasks already stored are unchanged) · area: tester

- **A script can no longer answer a question as you** — a send that only claimed to be yours closed a money question; a tap or typed number now counts only from the dashboard in your browser, and a permission question can no longer be swapped for a plain fact question · area: needs-you

- **A warning before the same work is built twice** — when a suggestion is approved, the session is now told if another session has an approved fix for what looks like the same problem, and the activity log records whether a sent approval carried its complete checklist · area: harness

- **A reopened task can reach the manager again** — a session accepted as final stayed muted when a tester reopened its task, so its urgent request to the manager was lost until an hourly sweep (2026-11-30). A tester reopen, a failed deploy or a not-live merge now drops the acceptance before the session is woken · area: manager

- **A lighter status line** — every open Claude session redraws it, and each redraw started `jq` up to five times; it now starts it once, with the same text and saved files (a redraw measured about 140 ms before and 40 ms after) · area: harness

- **The summary reminder also waits after messages the dashboard did not send** — a background-job notice, another session's message or a line typed in the terminal now starts the same 2-minute hold (Claude sessions, which report them), so the reminder no longer lands on top of them · area: done check

- **"Nothing is built" no longer marks a suggestion as built** — a negated or conditional wording (nothing, not, never, until, if, once) earlier in the same clause is not a build report, so the item stays open for its yes or no. The one record this hid from the manager is put back · area: manager

- **Close reasons that were cut at 300 characters are whole again** — before the over-long reason was refused, it was cut with no mark. The dashboard restores those once, on start, from the suggestion journal, which kept them in full · area: manager

- **A tester's proof is no longer cut without a word** — a proof over 2,000 characters is refused with its length, nothing is recorded, and the developer gets an accepted proof whole when a task is reopened · area: harness

- **A password cannot slip into an owner question beside a sign-in step** — the own sign-in exception accepts only listed on-device steps and done / later answers; any other wording, and a request for a phone passcode, is checked as a secret request · area: sessions

- **A tester closes itself after its verdict** — testers stayed open after posting their verdict until someone closed them by hand; the harness now closes each one 5 minutes after the verdict, hands a refused close (unsaved work, a lease) back to the tester once, and tells the manager once if it is still refused 15 minutes later · area: tester

- **A question sent to a session's starter is never lost** — if the starter does not answer within 30 minutes, cannot be reached or is gone, the question comes to you (or the manager, for its own sessions) once, also after a dashboard restart; a starter never answers money, secrets, deletions or a physical step for its child · area: sessions

- **A session started by another session asks that session, not you** — its questions and suggestion lists are typed into the pane of the session that started it, which answers or raises them itself; nothing reaches you or the manager. A new STATUS word, `needs-starter`, and an amber **needs starter** card. Once that session is gone, the stop goes to the next one up, else the manager or you as before · area: sessions

- **The answer popup offers the real choices** — a question ending in a list like "[1 paid account / 2 free / 3 later]" now gets one button per option that replies with its number, instead of "Yes, continue" · area: sessions

- **The feed says when a queued message could not be confirmed** — when mycodebox gives up without knowing the result, you can check the session instead of seeing nothing · area: sessions

- **The MiniMax task bar is hidden in all its forms** — once the work finished, the bar ("✓ Tasks · 1 result ready") still showed as the reply · area: reader

- **A session waiting on something is no longer left unwoken after a short last turn** — a pane ending on `STATUS: waiting` read as idle, which silently dropped its wake; it now counts as a finished turn, and any wake dropped before it was sent leaves a `parked_wake_dropped` record the daily health check counts · area: manager

- **A finished session is no longer sent back for explaining that nothing is left** — when its status line says nothing is left over, the done check no longer reads the explanation above it as unfinished work (2026-11-30: that cost an extra turn). A list written there no longer counts either; the status line decides, and every other check on it is unchanged · area: sessions

- **A half-typed Claude command is no longer submitted by a manager or automatic send** — with the command list open under the box (after `/` or `/m`), the dashboard saw no unsent text and sent its own message on top of it. The text is now held whatever the list's height · area: dashboard

- **A VirtualPyTest branch blocked only by a broken main is retried too** — the lane now reads the failing test names from pytest runs and checks them against main alone (the failing files, or the whole test command when `baseTest` is set, as in the live VirtualPyTest setting); when main fails them too, the branch comes back as "main is red" and is queued again when main moves; a test also guards the `npm test` re-run used for mycodebox · area: integration lane

- **The session that started a session for you can close it again** — a session started at your request could be closed only by you, even when its starter had opened it by mistake (2026-11-30: a review started on the wrong model). Its own starter may now close it too; any other agent is still refused · area: sessions

- **"Needs manager" now means the manager has something left to do** — a step only you can do (your own sign-in or install, or an open owner question) reads "needs you" and is in your needs-you list, also for a session the manager started; a question for such a step is no longer refused as a request for a stored value · area: sessions

- **A working MiniMax session keeps its last reply** — with tool rows under it, the reader said "no reply yet" · area: reader

- **A switch for the tester skip** — skipping a repeat tester after an unrelated later merge can now be turned off with a live setting (`testerWorker.skipUnrelated: "off"`), with no code change or restart · area: harness

- **The MiniMax task bar is no longer shown as a reply** — the reader showed MiniMax's task list and "Tasks · N background active" as the newest reply, hiding the conversation under "last reply only" · area: reader

- **Waiting test runs take turns** — a freed test slot went to whoever checked first, so one run waited 2 hours while later ones got in; waiting runs now get it in the order they came · area: tests

- **Less CPU for session Git details and the done check** — the session list re-reads a folder's repo, branch and changed-files mark every 30 s instead of every 10 s (a new folder is still read at once) and reads each repository's remote address once, again only when its Git config changes; these values are for display, and deploy, merge and cleanup guards still run their own Git reads. The done check lists a repository's branches with one Git call instead of up to two per word. Also fixed: a repository with no remote showed no project or branch, and a failed Git read wiped what was already known. · area: dashboard

- **One way to measure the dashboard's disk reading, and a restart wait no longer ends on one slow answer** — `node scripts/disk-reads.js` counts all real files over several windows, drops windows with a restart and says pass or fail against a limit. A waiting restart retries an unanswered check up to 3 times, and its log shows each wait's time and the total. · area: harn

- **A running session with a shell and a monitor stays green** — the footer "1 shell, 1 monitor" was not read as running work, so such a session turned grey while its tests ran · area: status

- **An automatic message is no longer shown as yours** — the go-ahead on a minor choice ("The owner's rule …"), the lane hand-off line and the new-session brief showed in the owner's blue when no send was on record, and the go-ahead was kept as something the owner said, which can count as a reply to an open question; their fixed openings now mark them in the reader, terminal and side panel, whatever typed them · area: reader

- **A running session stays green** — about 10 minutes after a turn ended on `STATUS: running` or `waiting`, its dot turned grey although its test run or shell was still going; it now stays green while that work is alive, and still turns grey when nothing is · area: dashboard

- **A prompt jump waits for the older conversation** — clicking a prompt in the session panel while the older conversation was still loading said it was too old and did not move, and a short refresh answering first could throw the long answer away; both now wait for it, and a failed load says so · area: dashboard

- **One project at a time in Needs you, Suggestions and Integration** — each list has an All / virtualpytest / mycodebox choice it remembers (the full integration view follows the Integration one), and an Integration row now leads with the session name in bold, the branch under it · area: dashboard

- **The usage page shows its numbers about 2 s sooner, and Jev credits as money** — it stayed on "loading…" until its slowest side feed answered (3.6 to 7.6 s in 15 loads on 2026-11-30), and the credits row read "[object Object]" · area: usage

- `integrate wait` stops when it is killed (it kept polling after SIGTERM), and a request the lane stopped retrying because main stayed red for 24 h now says there is nothing to fix on the branch: request it again once main is green. Client scripts version 19. · area: integration

- **VirtualPyTest retries when its main is broken; testers see earlier verdicts** — a VirtualPyTest request that is red because main itself fails is now queued again by the lane once main moves (lane setting, live since 2026-11-30). A new tester of a task now gets the earlier testers' verdicts, proof and notes in its brief. · area: integration lane

- An automatic prompt is never read as your answer: a script's `claude -p` run, a scheduled trigger or another session's message no longer answers suggestions, sets a goal or closes a needs-you question, a script run no longer replaces its session's status or closing text, and the "owner replied" event wakes the manager at once instead of after up to 5 minutes. On a Mac your typed answers count once its Stop hook copy is updated; until then use the dashboard. · area: owner questions

- **A headless browser can no longer save the dashboard layout** — a verify run saved a favorite project into the owner's real settings; the server now refuses layout saves from headless Chrome (403 `headless`) except on a test server that sets `GHOSTY_HEADLESS_LAYOUT=1` · area: dashboard

- **Fewer false or incomplete prompts about a session's work** — the unfinished-work check leaves out branches and folders known to be another session's; a tester that starts while an unlanded merge request looks abandoned tells the manager how to release it; and an approval now carries the new round's "Done when" list, which a line break in an item no longer cuts short · area: harness

- **Two changes adding to the temporary-folder list no longer block each other** — when both add names at the same place, the merge keeps both and drops repeats; any other clash in that file still goes back to its author. Six repeated names are gone and a test stops them coming back. · area: harness

- **The secret-question check knows more wordings** — asking you to reply with a password, write down a token, drop it into a file, or say what your password is for a device now also needs the search for a copy we already hold. · area: owner questions

- **The installed `integrate` command now stays current by itself** — each dashboard deploy refreshes the outdated copy on the server, which had kept giving the old advice after a new rule shipped · area: integration lane

- **"Queued message sent" waits for the real submit** — the feed and the log no longer say sent while Enter is unconfirmed, or when it did not submit the message · area: sessions

- **No repeat tester for an unrelated later merge** — once every "Done when" line that is not deferred has passed, a later merge of the task that changes none of the tested lines starts no tester, and the tester run log says why. It compares lines, not meaning, and starts a tester whenever it cannot tell · area: harness

- **Naming another question category no longer lets a secret request through** — under every category the check now catches any kind of key (payment, AI service, signing, encryption) and database, webhook or connection addresses; only clearly harmless keys, such as remote-control or keyboard keys, are left alone. · area: owner questions

- **The project list no longer closes by itself** — opened while the projects were still loading (a browser's first visit), it shut when the default project was preselected · area: dashboard

- **The secret-question check has fewer ways around it** — it now also catches asks worded as copy, upload, save, update or store, or asking the owner to tell a password, applies whatever category the question names, and refuses a short value written into the search lines. The list of temporary-folder names is one per line, so two changes no longer conflict on it. · area: owner questions

- **The tester waits for the running code** — for a change to the dashboard itself, the independent tester now starts only once the running dashboard has loaded it, not while the restart is still pending; the manager is told if that takes over an hour · area: harness

- Fewer disk reads on the dashboard: the decision journal (11 MB) is parsed once per appended line instead of read whole every 20 s, and a stopped session's last reply is read again only when its conversation file changes. · area: performance

- **Less dashboard CPU for the project list, and tests no longer leave processes behind** — the folder scan starts about 1/5 of the git processes it did (257 instead of 1319 on codebox, about 2 s of CPU instead of 12-14 s per scan) with the same list and refresh time; the test runner now ends whatever a run's tests left running (private tmux servers and stand-in agents had stayed for up to 37 h) · area: performance

- **An unsent numbered list is protected too** — in Codex and MiniMax, a message you had typed as a numbered list was taken for a menu, so a manager or automatic send could submit it with its own text; long MiniMax drafts that scroll in their box were missed as well. Both are held now · area: dashboard

- Main red retry, round 2: a branch returned because main is red is queued again on every move of main for 24 h (no count that unrelated merges use up), also after a direct push, keeps its manager or owner approval, and its session is told when the lane stops; a repo with its own `baseTest` is checked even when its tests name no files · area: integration lane

- **An approval for a Mac session now shows as not delivered until someone confirms it arrived**: nothing can be typed into a Mac session, and one approval was passed to another session and held with nothing showing it never arrived. The Suggestions tile and its list mark these; passing the message on is recorded as delivery only once confirmed for that session, or when the item is closed as built or dropped. Older approvals with no confirmation show too. · area: dashboard

- **Favorite projects in New session** — a star on each project row keeps that project at the top of the list, on every device · area: dashboard

- **A branch that is red only because main is red is retried by the lane** — the lane re-runs the failing test files on main alone; when they fail there too, the request comes back as "main is red, nothing to fix on the branch" and is queued again by itself once the next merge moves main, so its author no longer rebases and force-pushes to retry · area: integration lane

- **The owner is no longer asked to type a secret we may already hold** — a credentials question that has the owner add, enter or provide a value is refused unless it says which setting names were searched for, in which places (`--searched`), and why no existing copy can be used (`--why-not-reuse`), never a value; the refusal says to look first and to use a found copy without asking (Q340: the session waited about 8 h for two secrets we already held) · area: owner questions

- **A test now catches scripts that would cut off piped output**: a command-line script that prints and then forces an exit now fails the tests unless it is listed with why its output stays small; `npm test` runs the check for any changed script. · area: host

- **The task-doc buttons stop re-reading every session file** — every 30 s the dashboard read the newest 3 MB of each session's conversation file to find the task docs it wrote (the largest disk reader left: about 140 MB in 3 minutes over 19 sessions); it now reads only what was appended, and an unchanged file not at all, with the same result · area: dashboard

- **A merge waiting in the lane no longer runs out a session's time box**: time queued is not on the clock, up to one box and 2 h at most (2026-11-30: 55 min queued ended a 1 h box before the test started). · area: harness

- **The tester waits for the rest of a task** — while another merge request of the same task is queued, running or returned, the tester judges only what has landed and holds the lines that need the rest; a reopen then needs a reason that the landed change itself is wrong, the developer is told what is held, and held lines are tested once everything is in (the manager can release a request that will never come) · area: tester

- **Unsent text in Codex and MiniMax is now protected** — in Codex, a message you had typed but not sent was not seen at all, so a manager or automatic send could submit it with its own text; in MiniMax, one starting like its example text ("Message ...") or below an empty first line was missed. Both are held now · area: dashboard

- **A repeated integration request no longer throws away an approval** — if a session asked again for the same change while it waited in the queue, or the dashboard asked on its behalf, the manager's approval was dropped and the change came back to be approved again. The approval now stays when nothing about the change or what it deploys is different, and the dashboard no longer asks again for a change already in the queue · area: integration

- **A right panel on the single card** — on a computer with one card on screen, a panel that closes to a thin strip shows the session's summary, every manager decision (this session or all), your prompts (a click moves the conversation there), its files and its links · area: dashboard

- **A waiting session is woken when what it waits on is done, even with background shells open** — a session sat all morning on "waiting" for an integration that was already live: shells of two stuck subagents made it look busy and every wake was skipped silently. A busy pane now delays a wake 10 min at most, a wait that was already over when the session stopped is told once, and a wake held 15 min goes to the manager and to the daily health check · area: manager

- **An unsent shell command is now protected too** — a message you had typed in Claude's shell mode (the `!` prompt) was not seen as your text: a send with no name could run it, and other messages were added to it and run as commands. That box is now held, also when it is empty, and so are typed words that look like Claude's grey example text · area: dashboard

- **Usage counts only assistant lines** — request snapshots in Claude transcripts (`api-request-blob`) were left out only because they carry no timestamp; the ingest now drops them by type, with a test, so a format change cannot double the counted cost · area: usage

- **A failing lease import keeps its whole printed plan** — when another program read the output, a long plan could be cut off if the import failed after printing it · area: host

- **An open session card no longer misses a screen update** — when a request (not the 1 s refresh) was first to read a changed screen, an open card kept the old text until the screen changed again; every read now sends what it finds, once, and without waiting for the other 1 s jobs · area: dashboard

- **The approval command keeps the deploy** — when a merge waits for the manager, the printed command now repeats the `--deploy` that was asked; run as printed before, it could merge without deploying (installed copies: `integrate self-update`) · area: lane

- **A long closing note is refused, not cut** — closing an approved suggestion with a note over 300 characters now closes nothing and says so; it used to cut the note silently and could lose the test evidence · area: manager

- **Older working copies can no longer take the lane's test place** — working copies made before the lane got its own big-test place could still use it, and the lane waited again. After its first test run the lane now leaves the place marked as reserved; until then, or after a reboot, an older copy can still take it · area: integration

- **A busy lane no longer keeps merged changes from loading** — the dashboard restart waited for every lane test, and on 2026-11-30 one test followed another so closely that merged changes stayed unloaded for over an hour. A test that started less than a minute ago is no longer waited for and simply starts over; a restart still never happens during a deploy · area: integration

- **No 60 s hold for VirtualPyTest integrations, and a way to count what it costs** — the live config has had `settleMs: 0` since 2026-11-29; a test now pins that it removes the hold on a re-send too, and `scripts/hold-extra-runs.js` counts the extra lane runs and extra pushes since then · area: integration lane

- **The "queued message not sent" notice also goes out with no restart** — the queue removes a message as soon as it has typed it, so the notice stayed silent outside restart recovery · area: sessions

- **The integration lane no longer waits to test** — one of the two big-test places is now kept for the lane; on 2026-11-30 it had waited up to 8 minutes for a session's test run before testing a change. The limit of two big runs is unchanged, so sessions' own big runs now go one at a time · area: integration

- **An internal publish is no longer read as the publishing floor** — a suggestion that mentions a userinterface dev -> prod publish or a dashboard page publish (both ours, owner 2026-11-28) was parked with the owner on the word alone; public publishing (YouTube, blog, stores, npm) still is the owner's · area: suggestions

- **The bug list is read from disk only when it changes** — the dashboard read the 1.3 MB bug file in full several times a minute (every list, claim and stop check); it is now parsed again only after a change, and a report written by another process is still seen at once · area: dashboard

- **A pane can be read at any depth up to 10000 lines** — `GET /api/pane/<session>?lines=300` answered 400 (the floor was 1000), so a tester's check for new output always read false; any depth from 1 is accepted now · area: dashboard

- **A needs-you question now hears what you write in its session** — before, only an option tap or a bare number closed it, so a thing already done stayed on screen. Now any message you write there (dashboard, voice or terminal), also up to an hour before the question was filed, is judged by Opus: clearly answered closes it; unsure keeps it, shows "You replied" on its card and wakes the manager at once. A permission question (money, credentials, publishing, deletion, host units and the other floors) is never closed this way, and other agents' sends never count. Switch: `askReply: off` in manager.json · area: owner questions

- **A wrapped STATUS line is read whole, and the card reason clamps cleanly** — a STATUS line over two or three closing rows was read as its first row only, so a needs-manager reason stopped mid-sentence; the card also showed the top of a hidden third line · area: dashboard

- **Piped script output is no longer cut off** — `codebox-spawns --json` lost everything past the first 64–128 KB when another program read it, so the JSON did not parse; the same early exit cut long output from the leak scan, the docs check, the task record, the page list and four replay / score scripts · area: host

- Suggestions of a closed or archived session are removed from the Suggestions list, including ones already stuck there; nothing is approved. · area: manager

- **Old cut goals now say so in the tester brief** — goals saved before 2026-11-30 were cut at 300 characters without a mark, and testers were still handed them as whole; the brief now ends such a goal with `… [cut]` (the lost words are gone, the stored goal is unchanged) · area: tester

- **`page rm <slug>` removes one page, and nothing else** — `rm` joins `page remove`; a second argument now removes nothing (it was silently ignored) and a slug whose folder is a link or a file is refused · area: pages

- **An approved suggestion only counts as built when there is proof** — an accepted "done" used to mark every approved suggestion as built, including one that never reached its session. Now it must be a checked line of the finished work; otherwise it stays open and the manager is told once. · area: suggestions

- **A "needs manager" card says why** — the card header only said "needs manager" and the pane had to be read for the reason (the board row already showed it); the reason now sits under the header of the grid and full card · area: dashboard

- **Test sessions no longer reach the manager** — a throwaway test session now adds nothing to the manager's event feed, so the manager is not woken or reminded about it, and its stops make no model call; a bug it files is still sent · area: manager

- **An open bug can get a note** — `found-bug --note <id> "text"` adds what was learned (manual steps, a new clue) without resolving the bug; `found-bug list` and the bug-drain worker show it (installed copies: `found-bug --self-update`) · area: bugs

- **A test copy of the dashboard cannot reach the lab lease host** — only the running service reads the lab lease registry or installs the lease client there; a copy started from the main code, by hand or with the old override switch is refused · area: lease

- **A script that leaves out its name is no longer taken for you** — a send with no sender name counts as yours only when the dashboard itself made it (a real browser on this dashboard's page; the origin header alone, a copied browser name alone and a headless browser do not count). Anything else is logged as `unnamed`: it waits while your unsent text is in the box, closes no question of yours, answers no suggestion and accepts no result. The voice answer route follows the same rule · area: dashboard

- **The load check and a live deploy say what they mean** — `codebox-spawns` states that its counts are minimums (`at least N`, `--json` field `note`), and once a self-deploy is live the first line of `integrate status` shows "live since HH:MM:SS UTC" in place of "restart pending" / "restart scheduled". · area: host

- **The sender is also told when Enter does not submit a queued message** — recovery gives it one Enter and then drops it from the queue; until now only the log said so · area: sessions

- **A new or changed test now always runs the temp folder cleanup check** — a test using a temp folder name missing from the cleanup list fails on its own branch, locally and in the integration lane, instead of turning main red for the next one · area: tests

- **Opus decides the technical suggestions; the owner sees only new features, on-screen adds or removes and real floors** — the owner list had grown to 30, most of them technical (keyword hits like "drops", "rm", "reboot" and Opus doubts). Opus now answers yes / no for everything technical, Fable reads its doubts and keyword-flagged yeses, nothing goes to the manager, and the items already parked are judged once under the new rule · area: suggestions

- **A stopped or archived session leaves "needs you"** — its open questions are closed unanswered and the manager is told · area: manager

- **A helper Claude started inside a session no longer gives away that session's devices** — a background `claude -p` (a script, a triage call or a test server run from a session's window) took the session's name from its window and, when it finished, released that session's device leases; only the session's own interactive Claude releases them now (bug-9f650428) · area: leases

- **A tester is no longer asked to fix a bug it filed** — the bug goes to the bug drain at once, which starts another session or tells the manager to give it to one; testers are told not to claim or fix it · area: tester

- **An open card no longer makes an idle session be captured every second** — opening a card deepens the capture; when the text came back the same, the new depth was not remembered, so the idle pane was captured again on every tick while the card stayed open (3 of 30 live sessions, about 30% of all captures); the depth of each real capture is now kept · area: dashboard
- **The registry install also installs the token tool** — `scripts/registry-install.sh` now copies `scripts/lease-token.js` (it left the 2026-10-18 copy on the registry host, which silently ignored `--read-only` and issued a full-write token); a file new on the host is installed without a backup and removed on rollback; `lease-token.js` refuses an unknown flag or extra word instead of issuing a token (TASK-276) · area: lease

- **Lease tokens can be read-only** — `node scripts/lease-token.js add <name> --read-only` stores `"scope": "read"`; that token may only look (check, list, status, inventory, a lease, events, deploy list/last) and gets 403 on claim, release, renew, heartbeat, narrow, mode, owner routes, import, every deploy write and ticket polling; tokens without a scope are unchanged. The VPT server will hold one so hosts can ask whether they are leased before a self-update restart (TASK-276). After the merge run `scripts/registry-install.sh` on the registry host (lease-routes.js is not part of the dashboard deploy); the owner issues the token · area: lease

- **The dashboard stops re-reading the same files** — measured with a kernel trace, it read about 244 MB a minute: the manager settings ~300 times a second, the 300 KB goals file ~5 times a second, a 16 MB tail of the usage ledger every 20 s and other sessions' conversations backwards in 4 MB chunks each time they grew; the two settings files are now parsed again only when they change (a change still takes effect at once, no restart), and the ledger and conversation readers read only the appended bytes, with the same results · area: dashboard

- **A server deploy now also waits for a deploy of the Pis that run a secondary server (and the other way round)** — they share one code tree there; the box list is the `serverBoxes` key of manager.json per environment (default vpt-pi1 and vpt-pi4) · area: deploy

- **A host deploy no longer blocks a server deploy of the same environment** — the deploy queue now has one lane per target (server, frontend, each host); a full deploy waits for all of them and holds them; `perTargetQueues: false` in manager.json restores the two lanes per environment · area: deploy

- **A tester's checklist is no longer cut without saying so** — a suggestion was cut at 300 characters when saved, so a tester read half a sentence as the whole point; it is now kept up to 1500, and any wording that still hits a limit ends on a whole word with `… [cut]` (older saved items are marked once; their lost words are gone) · area: tester

- **A line saying nothing is left no longer counts as work left** — the done check sent back a finished session whose summary said "Leftovers and unverified items: none. I found no new bugs."; real items on such a line are still caught · area: done-check

- **Phone top bar** (2026-11-30): after Focus was removed, all the session counts still fit on a narrow phone; the compact spacing stays. · area: dashboard

- **Focus is removed** (owner 2026-11-30). The dashboard has no Focus button or list any more, and nothing is hidden because of its project:
  "Needs you", notifications, the voice queue and the manager's updates show every session again. Ask the manager if you want to concentrate
  on some projects. `cbsession -P`, the `project` field of a session start and `/api/focus` are gone. Saved settings and records stay on
  disk, unused. Notices about throwaway test sessions are still kept from you. The earlier notes about Focus below are history.

- **A card waiting on the manager says "needs manager"** — in place of the teal dot, worded like "needs you" · area: ui

- **An unwatched restart still alerts on old code** — the live check skipped every restart that finished before the dashboard started, so a usage service left on old code raised nothing. It now raises the `not-live` item when a required unit is older than the scheduled restart; such a restart is still never called live · area: integration

- **The daily checks finish inside their time limit** — a check over its time is now stopped at once, even one that catches the stop signal; before, the leak check could run 10 min over and systemd killed the whole run with no report (29 and 30 Nov) · area: daily-checks

- **Delete is the far-right button on a session row** — it no longer sits between park and rename · area: ui

- **Published pages keep indented lists indented** — a list inside a list item no longer shows as extra numbered steps; publish a page again to update it · area: pages

- **Only the merge holds a repo's turn: UI reviews step aside and ready requests merge in one batch** — with `uiReviewOffTurn` a visual request whose review is not ready is skipped (keeps its place, reviewed after `uiReviewMaxSkips` skips as before) and the next ready one merges; `batchMax` (default 5, 1 = off) puts up to that many ready requests in one tree, one test and one push, and a red test is bisected so only the faulty request is returned. In plain words: a slow page review no longer makes everyone wait, and five small merges cost one test run · area: integration

- **A task line that waits on a date can be deferred** — the manager or owner sets the date: until then no tester tests or reopens it, from then it is tested again; the daily checks now refuse unknown options and `--help` runs nothing · area: harness

- **A session waiting on the manager no longer reads "offline"** — its row in the session list shows how long it has been quiet · area: ui

- **On a phone, back opens the session list** — the card with the list open is home: the app opens on it, back on a card shows the list, back there says "press back again to exit" · area: ui

- **Phones show every session in the list, and give a long message the full width** — a saved top-bar filter no longer drops rows from the Sessions drawer, sessions waiting on the manager have their own count, the S / M / L button is back in the card header, and past one line send / voice / attach move beside the session selector · area: ui

- **A restart no longer cuts the wait before a summary reminder** — the time of each session's last message is now kept, so the reminder still waits its 2 minutes after a deploy · area: sessions
- **Follow-ups with a date now start by themselves** — a task due on a date wakes the manager that day; the missing-summary count uses it and leaves out testers' practice sessions · area: manager

- **No more "last reply only" bar on phones** — the bar pinned over the conversation is gone; "earlier conversation" still shows when only the last reply is loaded, and desktop keeps its switch under the composer · area: dashboard

- **A tester can add a later check to its verdict** — a dated note sits beside the result without changing it, so the record no longer stays at "not checked"; new testers are told how · area: tester
- **Test sessions no longer notify you** — notices about throwaway `zz-` sessions are not pushed, queued for the summary or listed · area: sessions
- **You are told when the manager's nightly restart fails** — a notice gives the reason, another says how many feedback drafts were set aside and where; parking a session that closed together with Claude now succeeds · area: sessions

- **The "manager held" alert says why** — it now quotes the restart script's own reason instead of guessing that unsent text is the cause · area: sessions
- **The quick Enter retry leaves other pasted blocks alone** — right after a send it now presses Enter again only for that send's own pasted block, as restart recovery does · area: sessions

- **The nightly manager restart no longer gets stuck on unsent feedback drafts** — it saves a copy of them and closes the question without sending anything; parking also waits when a screen cannot be read or you type during a forced move · area: sessions

- **A manager stopped on its usage limit keeps your half-written text** — it no longer clears the box to restart; it waits until you send or delete the text, and tells you once · area: sessions
- **The manager's timers, parking and restarts leave your half-written text alone too** — the watchdog message and the nightly restart no longer count as you, and a restart, account move or recovery that would send your unfinished text now holds back · area: sessions
- **A merge request is no longer sent back by a passing git hiccup** — a fetch that met a worktree still being created (the review after a push) failed the request; it is now run again · area: integration
- **Restart recovery only submits its own pasted block** — it remembers which `[Pasted text #n]` is ours (never seen: line count alone, 1 min, not 10); `scripts/send-drill.mjs` reruns the restart cases on a real Claude Code · area: sessions
- **Automatic checks wait for your typing and leave test sessions alone** — the done check, goal question and job wake-ups now hold back while there is text in the box or the screen cannot be read, and try again later; throwaway `zz-` test sessions no longer receive them · area: sessions
- **The manager and automatic messages never send what you were typing** — with your half-written text in the box, their message now waits and arrives alone once the box is empty, even when it was sent to go at once; their Enter or number key is refused. Your own sends and answers to menus work as before · area: sessions
- Fix: a queued message was typed several times (up to 10) when poll ticks piled up behind a slow poll: the send queue now runs one tick at a time, so each entry is delivered once (bug-d5153e57, there since the queue shipped on 2026-10-20) · area: server

- **The sender is told when a queued message is dropped** — if someone adds to a half-delivered queued message it is never sent; the manager or the sending session now gets a notice naming the target and the message, and the dashboard feed records it · area: sessions

- **A failed check closes once a tester sees that point pass** — when the tester confirms the point and reports a separate bug, naming the passed point now closes the old failed check; without naming it, it stays open · area: sessions
- **A test copy of the dashboard can no longer slip through to the real reservation list with an empty setting** — a setting of "null" or "0" is now refused, and the merge evaluation tool on a test copy without a fake list contacts neither the real list nor the live dashboard by itself · area: leases
- **A tester can no longer fail a point that does not exist** — a mistyped point number is now refused, so the failed check is saved with the right wording and can be closed later · area: sessions
- **A queued or automatic message no longer sends what you were typing** — in a new or busy session, your half-written text is now seen and the message waits until the box is empty · area: sessions

- **A test copy of the dashboard no longer reaches the real lab reservation list** — with a fake list configured, the lease reads and releases, the bug intake, the bug drain a blocking bug starts and the lease statistics now use the fake or nothing · area: leases
- **A tester now gets the task's whole Goal and "Done when" lines** — lines wrapped over several lines in a brief were cut at the first one, so a tester could pass a check it had only half read. A rule line that ran a command while the brief was written, and lost a word, is fixed too · area: sessions

- **A tester can end done after a reopen verdict** — the status check read the tested task's lines as the tester's own, so a correct reopen could never close; it now goes by the recorded verdict · area: sessions

- **An unsent queued message is no longer recorded as delivered** — when an interrupted send stays in the input box (a person added to it, or Enter did not take), the log now says unsent · area: sessions

- **Merge results for focus projects always reach the manager** — with Focus projects on, a VirtualPyTest or codebox result asked for by a session started in another project's folder was held back · area: needs-you
- **A restored session keeps its project** — Focus projects still knows the project declared at its start after Resume or an account swap; another session reusing the name gets nothing · area: needs-you

- **Focus can be turned back on from the dashboard** — a "Focus off" chip names the listed projects and turns it on (two taps), changing only that setting · area: needs-you

- **A long send that worked now says so** — the reply lacked its "submitted" confirmation because an empty input box was read as unreadable · area: sessions
- **"Submitted" is claimed only after the message was seen in the box** — a screen that had not caught up looked as empty as a delivered send, and the send was dropped from the later check · area: sessions
- **A message sent to a session is no longer left typed and unsent** — a dashboard restart between typing and Enter left it in the input box, and a queued one could then arrive twice. Restarts now wait for sends in progress, and an interrupted send is submitted once, never when a person added text · area: sessions

- **The Focus chip stays on screen on narrow phones** — at 360 to 390 px it and its hidden count were pushed out of the top bar by the other chips · area: needs-you

- **Focus projects shows on the dashboard** — a "Focus on · N hidden" chip lists what is kept out of Needs you and can turn focus off (two taps) · area: needs-you

- **A session can be given its project when it starts** — `cbsession -P`, so another project's session started from the home folder is hidden without a manual setting; a later session with the same name does not inherit it · area: needs-you

- **A dashboard settings save keeps hand edits** — saving manager settings wrote back the copy read at server start, which could turn Focus projects back on or off · area: needs-you

- **`codebox-spawns` no longer makes test runs look like coverage runs** — every `node --test` child starts with Node's zero coverage thresholds, so the largest test group read as "coverage is on". It is off (only `--experimental-test-coverage` turns it on); the child now shows as `node [node --test file]`. · area: host

- **Older suggestions rounds reach the tester in full too** — rounds saved before full lines were kept are rebuilt from the recorded suggestion texts · area: needs-you
- **Testers get the whole "Done when" lines, and a failed Git read no longer unhides another project** — a tester judged lines cut at a colon or 120 characters, and one slow or failed Git read could forget a session's project and send its held notices · area: needs-you
- **Manager wakes held by Focus projects now come back when it is switched off** — a held wake only returned if its check sent it again, and some checks send only once; it is now delivered within about 30 seconds · area: needs-you

- **Code review trial: a restart no longer loses a read** — a dashboard restart during the model read left no row (3 of 5 mycodebox merges, since each self deploy restarts). A pending row is written first, and the server reads such a request again a minute after boot · area: integration lane

- **Focus projects now also stops the manager wakes sent by automatic checks** — a check about another project's session (for example "said done but did not reach its goal") still woke the manager · area: needs-you

- **Focus projects now also recognises sessions that are already closed** — for a closed Mac session, or one whose work folder was removed, the project was never found, so its items stayed visible; two lists read at once could also show an item before its project was known · area: needs-you

- **A tester started by a self deploy can post its verdict** — the restart cut the server while the tester was starting, so its run row was never written and the verdict was refused (404). The row is now written first, and a verdict from the request's own tester rebuilds a missing row from the lane record · area: integration lane

- **A tester's reopen stays open until a tester passes the task** — any later deploy of the task cleared a reopen from the tester, so the developer could close the task without the tester checking again. Only a tester pass closes it now. Also: a bad read of manager.json keeps the last good tester / trial switches instead of the start-time ones, and `liveRepos` may be one name · area: integration lane

- **Tester and code review switches apply without a restart** — `testerWorker` and `codeReviewTrial` in manager.json were read once at start, so a dry to live flip waited for the next restart (a drill request got a dry row). They are now read again whenever the file changes · area: integration lane

- **Lane time counts a resumed request from its last turn** — `scripts/lane-time.mjs` counted a request cut by a restart from its first start, so the old process's held turn inflated the lane time. It now counts from the start of the last turn · area: integration lane

- **Tester: live for some repos only** — the tester after the deploy could only be live everywhere or nowhere. `testerWorker.liveRepos` now limits live testers to the listed repos; the others keep writing dry rows · area: integration lane

- **The restart wait now covers a whole lane turn, and each turn gets its own 8 min** — on 11-29 a restart cut one VirtualPyTest turn's UI review after 2 min, because the 8 min had started counting with the turn before it. Another restart (22:31Z) did not wait at all for a turn that was waiting for its own queued review, and cut that review. Each new in-turn review now gets its own 8 min, at most 2 turns in a row (16 min in all), and a turn is named from the start of its UI review step · area: integration lane

- **Focus projects: you can limit “Needs you” to chosen projects** — while it is on, sessions and suggestions of other projects do not show as needing you, are not pushed or read aloud, and do not wake the manager. Nothing is removed or answered, and switching it off brings them back. Off by default (`manager.json` `focusProjects`) · area: needs-you

- **Code review trial: a second model reads each merged diff, never blocking (five stages, stage 2)** — nothing read a change's code but its author. After the push, a different model (Fable by default) now lists real defects in the diff, one row per request with its cost and the risky paths it touches (migrations, auth, infra, deploy scripts). It measures cost and catches for a week before anything blocks. `codeReviewTrial.mode`: off (default), dry (rows only) or report (findings to the developer) · area: integration lane

- **A tester after the deploy, dry first (five stages, stage 5)** — the developer used to be the only one to say its task worked. After a deploy (or a merge with nothing to deploy) a tester that is not the developer now checks the task's "Done when" lines on live dev and posts pass, reopen or found-bug with proof (`scripts/tester-verdict`). A reopen gives the task back to its developer and holds its done line. Ships as `dry` (rows in `tester/runs.jsonl`, nothing started); `testerWorker.mode: live` starts the testers · area: harness

- **The phone session list shows every session again** — phones applied a hidden "tasks only" filter by default, so with one TASK session the list showed only that one, with no button to turn it off. The filter is now off by default and never applies on phones · area: dashboard

- **The lane turn no longer waits for the UI review (`uiReviewInTurn: 'never'`, five stages)** — on 11-29 a request with a visual diff spent a median 6.3 min in the turn (max 85 min), mostly its UI review, re-run each time main moved. The verdict now belongs to the branch commit: one made while queued counts whatever landed since; with none ready the merge goes ahead and the pushed merge is reviewed after. A late fail reopens the task with its developer (`returned_after_deploy`, the merge stays). Default `wait` keeps the old behaviour · area: integration lane

- **A suggestion approved by the later second review now reaches its session** — it was only recorded: no message and no new round, so approved work was missed. A yes now starts the round and tells the session; a no wakes nobody. A summary reminder also waits 2 minutes after another message to that session, then goes out later · area: suggestions

- **The manager answers a duplicated suggestion once** — the manager's list merges two sessions' copies of the same action, as the owner's list already did, and one answer covers both; on 2026-11-29 it had said yes to one copy and no to the other · area: suggestions
- **The whole UI review now runs under the processor limit** — only its browser and build tools were capped; the review program and what it starts still ran beside the dashboard. The CPU placer now moves them with the tests (4-core cap, lane weight 400). Loads after a restart of the placer service. · area: codebox cpu

- **A refused push keeps its UI verdict when VERSION.txt only got its ordinary version line (virtualpytest)** — every VirtualPyTest merge changes VERSION.txt, so the docs-only rule never applied there. A path in `uiReviewKeepAlso` now passes only if, at all four commits, it holds nothing but the `current:` / `previous:` version lines. The step names that file as the reason the verdict was kept. Any other content means it is reviewed again; fail and cannot are never kept · area: integration lane

- **Server restarts wait for a lane turn's UI review, and close server deploys share one restart** — on 11-29 five self-deploy restarts in 23 min each cut the same VirtualPyTest turn's UI review (about 6 min each, and 6 requests waited behind it). `safe-restart.sh` already waited for a review holding the machine, but not for one still waiting for it. The lane now names its in-turn reviews and its queued self deploys in `restart-hold.json`. The restart waits at most 8 min for an in-turn review (`restartTurnReviewWaitMin`), then goes ahead and logs the cut to `restart-cuts.jsonl`. It waits at most 10 min for self deploys queued close behind (`restartGatherMin`), so they share one restart. 0 turns either off, and `GHOSTY_REVIEW_WAIT_MIN=0` still restarts at once. The deploy guard is unchanged. After a refused push, the turn keeps its UI verdict when only docs landed on the target since the review (`uiReviewKeepOnDocs`, `uiReviewKeepAlso`); anything else is reviewed again · area: integration lane

- **The Usage page shows its Quality section again** — the page read the whole scorecard reply instead of today's scorecard, so the manager score, its three parts and the Claude plan line never appeared · area: usage
- **Summary reminders skip sessions on another machine** — the dashboard cannot type into them, so every send failed; they are now only listed as missing a summary. · area: harness

- **API keys are masked in ghosty's own logs, the scorecard shows Opus use, and `mm-manager-session.service` has a fixed boot order** — `stalls.jsonl` and `reporter-sessions.json` keep only the prefix of a known key or token shape (`mask-keys.js`; older lines are not rewritten). The Usage sheet's Manager block gained an Opus row (doubts shown, times asked, verdicts). A drop-in orders `mm-manager-session.service` after `ghosty-base-session.service`. · area: manager

- **Missing-summary reminders are on (owner 2026-11-29)** — a finished turn without a usable `Summary:` now gets one reminder, at most 2 a day per session; the full reply decides, so a summary the screen read missed is no longer flagged. `summaryCheck: dry` or `off` switches back. · area: harness

- **Technical suggestion doubts go to the manager, and duplicates are asked once** — of the 34 suggestions waiting on the owner, 13 were design or risk calls and 2 were asked twice. Fable now tags each doubt for the manager or the owner. Only a stated, purely technical one with no floor or in-person sign goes to the manager; anything unclear stays with the owner. The same action from two sessions is now one row with both names · area: suggestions

- **A deployed change whose live UI review gave no verdict is no longer left unchecked in silence** — when the review after a deploy cannot run (the preview did not start, the browser crashed, the machine stayed busy) or a restart cut it more than 2 h after the deploy, the manager gets one notice naming the request and the reason. 4 such reviews since 11-01 went unnoticed. Notice only: nothing is retried and the request keeps its state · area: integration lane
- **A plain "yes" no longer approves suggestions parked with you** — a "yes" typed to answer another question was recorded as approval of four parked items, among them a file deletion and a reversed decision. A parked item now needs its number, "all" or "none" (or the dashboard's per-item answer) · area: suggestions

- **UI reviews take the machine in a fixed order, and a queued review no longer gives up** — the lane's reviews (in-turn before a merge, then queued, then the live review after a deploy) now queue for the machine one at a time instead of racing for its lock, and a live review waits at most 20 min. A queued review keeps asking while its request waits instead of stopping after 3 tries (most queued verdicts were lost that way on 11-29). It stops cleanly when its request leaves the queue, and a running review is never interrupted. Per repo, `uiReviewLockOrder: priority` turns it on (off by default). Also covers the stacked queued review (`uiReviewWhileQueued: stacked`, 11-29): it reviews on the target plus the requests ahead, and returns a fail early when the requests ahead bring no visual file · area: integration lane
- **A new round no longer asks what earlier rounds' merges fixed** — the bug-record check now reads only changes merged since the previous round was accepted, and all of them when that time is unknown; the release-note check is unchanged · area: done-check
- **A new round no longer asks for web proof of earlier rounds' work** — the proof check now ignores changes merged before the previous round was accepted; everything merged since still needs proof, and when that time is unknown the check stays as wide as before · area: done-check
- **The manager's wake list stops re-reading hundreds of megabytes every minute** — each refresh of the wake list read the whole usage ledger and every manager transcript again (up to 191 MB each); it now reads only what was added since, and the scorecard takes the decision log from the same shared reader. The numbers are unchanged (checked against a full read on the live files). · area: dashboard

- **Resolving a deployed fix closes its bug record** — `found-bug --resolve`, run where the record lives, marks it Closed and fills in the fixing change once the integration queue confirms the deploy; otherwise it says why and leaves the record alone · area: found-bug

- **A bug number for a fix made on the spot** — `--why-not-fixed fixing-now` sends no "you filed this" follow-up and starts no second worker while the filing session is live, for 4 hours at most; after that the bug is handled like any other · area: found-bug

- **Long renders no longer slow down the dashboard and the agents** — a Blender render of product pictures took about 2 of the 6 cores for more than 10 minutes, as much as the dashboard. The CPU placer now puts background renders (Blender, Remotion) last in line, capped at 2 cores; a render still finishes, only later when the box is busy. · area: codebox cpu

- **A host deploy now updates the Windows host too, and a dated reminder fires before something expires** — a "host" deploy left the Windows PC on a 5-day-old build; the daily health check now warns 45 days before the Tizen signing certificates run out. · area: deploy

- **The dashboard stops re-reading its whole decision log** — the manager log (65 MB) was read and parsed in full about 15 times a minute, about half a second of frozen dashboard each time; it is now read once, then only the new lines. The task scan reads only the newest copy of each task doc, and only when it changed. A test no longer leaves a folder in the home directory on every run. · area: dashboard

- **A merge wait no longer queues a branch named "is"** — "once the virtual-device branch is merged" was read as a request for the branch "is"; plain words after "branch" are skipped and the name before it is used (bug-9d0ba0cb) · area: integration

- **Suggestion questions in plain words** — when the owner is asked about improvement suggestions, the notification lists each item's own words instead of "should I do 8, 9?". A suggestion that only says a device is already plugged in no longer counts as a physical action for the owner.

- **Fewer suggestions wait on the owner, and approved ones are no longer lost** — when Opus hesitates on an item with no owner floor, Fable answers it, and only a Fable doubt reaches the owner (the parked items get one such pass); approved items of a closed session go to the manager, who starts a builder or records why it is dropped. · area: suggestions

- **A session waiting on its own job is still woken after a dashboard restart** — the watch lived only in memory, so a restart between the wait and the end of the job (for example a host restart deferred behind a lease) left the session waiting for ever. Watches are saved in the state directory and re-attached to the same stop after a restart.
- **The cbsession MCP test no longer depends on the host's load** — it asked the live dashboard's session cap, so on a loaded host the start waited until the test timed out; the test now switches the cap off and never calls the live dashboard.

- **The one who asked for a session closes it** — a session the owner asked an agent to start (`cbsession -O`) is now marked as the owner's: the manager is no longer told to close it and cannot delete it; sessions an agent starts on its own stay that agent's to close. In plain words: what you ask for stays until you archive it · area: sessions

- **Integration rows show the integration id (owner 2026-11-29)** — so "integration int-…" in a session's text can be matched to a row; a waiting row reads "#2" and "12m", without the word "queued". · area: dashboard

- **The integration time table shows on the dashboard** — the browser's request for it was refused ("bad token"), so the Integration view showed no times; the dashboard may now read it like the request list. · area: integration view

- **No "Sent: option N" line under an answered question (owner 2026-11-29)** — the picked option's colour already says it; sending and failure messages stay. · area: dashboard

- **The question pop-up shows the whole "session · Qid" title on a phone** — it was cut before the number; it now wraps. · area: dashboard

- **A text file an agent saved in /tmp opens in the file panel (owner 2026-11-29)** — it said "outside the home folder and the scratchpads", while pictures and pages from /tmp already opened; owner-only (0600) files, secret-looking names and hidden folders stay closed. · area: files

- The Integration view explains each request in plain words: one sentence per row (who asked, where it stands, what comes next, how long it took), and a tap on a request (in the list or the Integration tile) opens it alone with its steps as a plain checklist and why it stopped; on top, integration time per repo for 24 h and 7 days (min, median, average, 90%, max of queue wait, lane work and total) so a slow lane shows at a glance · area: integration view
- **Leases name who holds them and which device (owner 2026-11-29)** — each lease row leads with the holding session (a deploy lease: the session that asked for the deploy) and shows the device's name instead of its id; manager questions start with the session they come from and no longer repeat the recommended option as "My view" · area: dashboard UI
- **Each row of the Integration and Leases lists shows how long it has waited** — "4m queued" or "12m processing" on every row, and the Leases list now also shows the claims still in the queue; the time left on a lease moved to the tooltip. · area: dashboard

- **An integration result says whether the running dashboard has loaded the merged code** — read from the running process each time (result message and `integrate status`), so a live check no longer runs on the old code before the restart; also, a deploy-runner test no longer fails at random on a busy host. · area: integration lane

- **The manager's dot is red when it needs you (owner 2026-11-29)** — while questions in the manager's Needs you list are open, its dot, card header, tab and the "needs you" filter show it as needing you, even while it keeps working · area: dashboard UI

- The dashboard no longer re-captures a session's screen when nothing was printed in it since the last capture (tmux window activity, a full capture every 30 s anyway): most of the ~10 tmux processes a second it started for idle sessions. · area: host

- New command `codebox-spawns` (`scripts/codebox-spawns.js`): which short-lived processes load the box and who starts them, by group and command, over a few seconds. `top` and `ps` never show them and codebox has no tracing tools. · area: host

- A self-deploy's result says the change is not live until the restart, and `integrate status <id>` shows "live HH:MM:SS" once the restart check saw ghosty-sessions start on it. · area: integration

- **A session named with a date keeps its device lease (bug-c7e5b53a)** — `-20261129` at the end of an agent name was read as a process id, and such sessions recorded no real holder; now only a number up to 4194304 can be a pid, and any live tmux session of that name records its pane pid, so closing it frees its leases · area: leases

- **An owner answer typed on a session card closes its question** — a bare "1" on the card now closes the owner question that session is stopped on (Q334 stayed open after the owner answered), only when exactly one question is open for it and its stop still points at it; otherwise the manager is told and nothing closes. A session that moves on no longer closes a permission question by itself (Q335 was closed that way), and the manager hears of every question closed without a tap. In plain words: answered questions leave your list, and no permission is ever assumed · area: manager

- **The reader shows a reply as soon as the terminal does (owner 2026-11-29)** — Claude saves a reply to its session file only after the tool call that follows it, up to 3 s later; while a session works, the reader now adds the reply text already on screen and swaps in the saved copy when it arrives; the reader's own jump to the bottom no longer holds the next update back 1.2 s. In plain words: no more waiting in the reader for what the terminal already shows · area: dashboard

- **Installed `integrate` copies learn about new options again** — the client scripts' version goes to 12: four changes to `integrate` today (the task id option, the approval pins) kept version 11, so no installed copy was told to update and `integrate request --task` failed as an unknown option. A test now fails when a client script changes without a new version. In plain words: the lane's command line on every machine stays current · area: integration

- **Docs no longer wait behind a code merge (owner / manager 2026-11-29)** — in VirtualPyTest a docs-only request merges beside a running test, in a second copy of the repo; the lane records which docs each test really opens, and a code merge beaten by docs its test never opened goes out without testing again. In plain words: a doc fix lands in about a minute instead of waiting 45 to 90 minutes, and big merges are still tested alone · area: integration

- A merge's version label is put back to the target branch's name: a merge made outside the lane (VirtualPyTest pull request #101) left main labelled `claude/rehost-stream-modal-map-btn-…`, and every lane merge since copied that label, so deploys showed a feature branch name (bug-06b27913). In plain words: main's builds are called `main-…` again from the next merge · area: integration

- **The reader keeps up with the terminal (owner 2026-11-29)** — the server watches the session file of each open card and tells the reader the moment it is written, and the reader may ask again after 250 ms instead of 1 s. In plain words: a reply shows in the reader within a fraction of a second of the terminal, not 2 s and more later · area: dashboard

- The merge check reads a repo's schema and migration files once per version of that folder instead of on every evaluation: on VirtualPyTest it spawned up to 300 git processes per check, about 140 a second on a busy lane. · area: host

- **Notifications at the top right (owner 2026-11-29)** — the short notices ("name – Done", "needs you", confirmations) show under the top-right card's buttons instead of centred over the card text; "sent / delivered" shows right of the Attach button, next to Send (above it on a phone) · area: dashboard UI

- **A failed lane test run can be read** — each test run saves its whole output to a file, and a returned request names it. The test runner no longer loses the list of failures and the totals when its output is read slowly. An acceptance sent with a message to a Mac session is refused with the call that records it, and the acceptance server test no longer waits a minute of real time. In plain words: when tests fail in the lane, the full record is there to say why. · area: integration

- **Dialogs open in the middle; readable links (owner 2026-11-29)** — every dialog, the answer card included, is centred on desktop and phone instead of sitting at the bottom, and links use the dashboard accent colour instead of the browser blue · area: dashboard UI

- The CPU placer no longer takes the dashboard's own service for the sessions' tmux unit: a lane test run's private tmux server there (a lower pid after a wrap) made it move the dashboard server and the lane's UI review into the uncapped orphans scope, where they stayed. In plain words: the dashboard keeps its CPU priority and the lane's browser checks stay under the test cap · area: host

- **A deploy counts only when the new code runs** — VirtualPyTest deploys now check, after each server and host restart, that the process reports the commit just pushed, and fail when the old one still runs; the lane keeps the answer on the request, and mycodebox's restart check also requires the running commit to contain the merge. A failed check after a deploy reopens the task: the session is told once and its done line is sent back until a later deploy is proven. In plain words: "deployed" now means "running", and a fix that did not land stays with whoever made it · area: harness-v2

- Server tests that start a server against a private tmux socket now pass `TMUX_TMPDIR` to it, so they also run with a private tmux directory (`env -u TMUX TMUX_TMPDIR=$(mktemp -d) npm test`), the safe way after the 2026-11-29 tmux loss. In plain words: the tests can be run fully apart from the live sessions · area: tests

- **Needs you opens the questions directly; cleaner suggestions; the fold chevron sits in the filter row (owner 2026-11-29)** — a click on the Needs you tile shows every question with its answer buttons, grouped by session, with no list of names to go through first; the suggestions list loses its header and the green proposal line, the proposed button is the green one; the chevron that folds the filter chips and tiles is at the end of the filter row, and folded it leaves a thin line with the counts. · area: dashboard

- **Bottom bar and card headers (owner 2026-11-29)** — the voice button sits between Send and Attach; one S / M / L button left of the message box sizes the text of every card and is gone from the card headers; a card that needs you says "need you" in its header instead of showing a dot. · area: dashboard

- **Suggestions have their own tile, empty tiles are hidden, and one button folds the rows** — the suggestions left to you are a Suggestions tile in the top row (a click opens the yes / no list); a tile with nothing in it is hidden so the others get the room; the chevron next to the bell hides or shows both rows under the bar, the filter chips and the tiles, at once. In plain words: more room for the sessions, and the suggestions are seen at a glance · area: dashboard

- **One task id per goal** — a session's goal now gets an id (`T-<date>-<6 hex>`) that the integration lane stamps on each of the session's requests (`integrate request --task` for a Mac or cloud session), and every lane state, merge, deploy version and the done line lands in `<state>/tasks.jsonl`; `node scripts/task.js <id>` prints it. In plain words: one id shows what was asked, what merged, what deployed and what the session said at the end · area: harness-v2
- **Harness v2 starting numbers** — `scripts/harness-baseline.js --repo <repo>` saves one dated file per repo: request to merged and deployed (median, slowest 10%), queue wait by deploy scope (a request still queued counts until now), returns, failed deploys, open bugs and repair time, owner asks, and every number the records cannot give yet with its missing event. In plain words: v2 trials are compared with a saved before-picture · area: harness-v2
- Recording a result as final now shows: the session no longer reads "needs the manager", its card says it was accepted (not passed), and a session the manager started raises ready-to-close. In plain words: an acceptance no longer looks like a question nobody answered. · area: done-check
- In plain words: a session is no longer told to take back a bug that another running session has already claimed, every send-back says what to do when the manager already decided, and a typed "accepted" to a session with open items is refused until the manager says whether it records the result as final. The rules now agree: done means nothing left and nothing unverified. · area: done-check
- **A session that asks the manager again is heard** — a new request that started like an earlier one was silently dropped for 6 hours, and the 10-minute reminder could take the answer to the previous request as its own. On 29 Nov, 8 requests never woke the manager; replayed with this change, none is dropped. Plain repeats of one unanswered request still wake only once. This covers Mac sessions too · area: manager

- **The Integration tile and the integration view work on the plain http address too** — on `http://<tailscale-ip>:7777` the browser sends no same-origin signal, so the lane refused the dashboard's reads and the tile said "Lane unavailable"; the dashboard now marks its reads with a header no other site can send. In plain words: the lane shows on every address you open the dashboard on · area: dashboard

- **The top strip is four status tiles** — Needs you, Deploying, Integration and Leases each have a fixed tile with a count and one readable line; the full list opens under the tile, and a quiet tile stays greyed instead of vanishing. The integration lane shows on the dashboard for the first time. In plain words: the red pills that were cut off and hard to read are gone · area: dashboard

- **The reader shows the question a session is waiting on** — an open question or permission box was missing from the full conversation view, which stopped at the tool's name and looked frozen; it is now shown under the text and follows the terminal · area: reader

- The lane can test a queued request while it waits: on main plus the requests ahead of it, at low priority, with at most one big test run on the host. At its turn a green result is reused only when the merged tree is exactly the tested one; anything else tests again. A request ahead that is returned drops the results built on it. Switch: `testWhileQueued: true` per repo (on for VirtualPyTest). In plain words: when the lane is busy, most requests no longer wait for their own tests at their turn. · area: integration lane

- The daily checks keep to a 38-minute budget: a slow check is cut and reported as broken, and the report is still written. In plain words: one slow check no longer wipes the whole daily report, as it did on 27 and 29 Nov. · area: daily checks
- A restart of the dashboard now waits (10 min at most) for a lane merge or test that is running, as it already did for a UI review, instead of killing it and making the request test again. In plain words: a dashboard update no longer costs a queued branch its test run. · area: integration lane
- A deploy of code already on main no longer waits behind the merges queued before it: the lane takes it with the quick requests, as it needs no merge or test. In plain words: "deploy what is merged" starts in seconds, not after the whole queue. · area: integration lane

- **The reader keeps up with the terminal** — a click on a session shows its conversation at once (it is loaded in the background) and new terminal output reaches it in about a second, not 5 s or more · area: reader

- **A server restart that gave up is tried again** — when the server stayed busy too long, merged changes waited for some later merge to restart it. The restart is now retried up to 3 times before the manager is told · area: integration lane

- **Quoting another agent's request no longer counts as waiting** — a finished session that named someone else's queued merge as evidence was told it was not done. A done line now waits only on its own requests · area: done check
- A session waiting for a deploy is marked "the system finishes it" only when the running deploy is its own (its lease agent or its lane request): any unrelated deploy used to silence the stop, so the manager was never told. · area: manager

- **The Mac app builds again** — GitHub no longer starts the macos-14 build machine, so the desktop app is now built on macos-15 · area: desktop app

- The integration lane's request log is compacted to one line per request when the lane starts (453 MB down to 40 MB), so a restart reads less and the disk stops filling. In plain words: the lane's history file no longer grows forever. · area: integration lane

- **Desktop app: links open in your normal browser** — a shared page, a file or any other web link clicked in the Mac app now opens in the computer's browser, even when it is on your own mycodebox server; the dashboard itself stays in the app. Needs the new app build (0.1.1), a server deploy does not change it · area: desktop app

- **UI changes no longer hold up the integration queue** — the UI check before a merge took about 4 minutes in the one-at-a-time slot while every request behind it waited. A queued UI request is now checked while it waits, and its turn reuses that result when the merged UI files are exactly the ones checked. The check of the live pages after a deploy no longer keeps the requester waiting either: it is told "deployed" at once and handed back afterwards only if that check fails · area: integration lane

- **"full until …" on one line** — the tooltip of a used-up account says "full until" and the time on one line (tooltips can now be up to 520 px wide), and the bar says "until" instead of "to" · area: dashboard

- **The usage line stays on one line with a fourth status counter** — below 1600 px the counters and system readings sit closer, so an extra "idle" counter no longer wraps the figures at 1440 or 1512 px · area: dashboard

- **Merged changes deploy without a 5-minute pause** — a merged request waited up to 5 minutes for a later request's deploy to carry it, mostly for nothing. It now asks for its own deploy at once, and the deploy queue still combines waiting ones. A merge covered by another deploy is reported deployed only when that deploy's commit contains it; otherwise it is deployed again · area: integration lane

- **A greyed-out play button replaces "no summary yet"** — a reply with nothing to read aloud shows the play button disabled, with the reason in its tooltip · area: dashboard

- **No more waiting to send a second change** — a session waited for its first merge request to finish before it asked for a follow-up change of the same branch. `integrate request` now says to ask at once (it updates a waiting request or queues behind a running one), and for a Mac or cloud request it no longer says the session will be woken: it says where the result is read · area: integration lane

- **The usage figures at the top fit on one line** — the 1 / 2 / 4 / 6 buttons are stacked two by two and "New" has no plus sign on desktop; the "back on" time of a used-up account shows from 1880 px wide, one line holds from about 1440 px, and a window too narrow for one line still wraps instead of cutting · area: dashboard

- **No more "last reply only" bar over the conversation on desktop** — the switch under the message box does the same job, so the top one now shows on phones only · area: dashboard

- **The "go on with a minor choice" rule is under design (2026-11-28).** `ownerStopProceed` is set to `off` (record-only): such a stop reaches the owner again, and the verdict is still recorded for the trial. AGENTS.md no longer tells sessions to go on with a minor choice by themselves.
- **A refused send keeps your text** — when the refusal came back at once, a delayed clean-up of the message box erased the text that had just been given back · area: dashboard

- **Waiting is no longer shown as done** — a session that ends on `STATUS: waiting` for something outside it (another session's merge, a lane request) had a blue done dot; it now reads as working, unless the line asks the owner for something · area: dashboard

- **A full disk says so** — a send or an image upload that fails because the disk is full now shows "disk full" with the free space instead of only "failed · retry"; any other refused send shows the server's reason, and a message already typed is no longer reported as failed because its record could not be saved · area: dashboard

- **A minor question no longer stops the agent** — when an agent asks you a small choice that is easy to undo and has already proposed an option, the check of "needs you" stops now tells it to go on with that option; you see it under "Decided for you" and edit it afterwards. Money, customers, credentials, deleting data, physical acts, names and confirmations only a person may give still come to you. Switch: `ownerStopProceed: off` · area: owner questions

- **No more approval reminders for a change that is already in** — the lane re-sent an approval ask nearly 4 hours old whose commit had already reached main; reminders now stop when the commit is in, the branch moved or was deleted, and never apply to asks from before the reminders existed · area: integration lane

- **Approvals stop waiting at the back of the queue** — a request the manager approved at the exact commit it was asked about now goes next, once; docs- and test-only requests (read from the changed files, not a label) go before code, and nothing waits behind them more than three times; an unanswered approval ask is sent again at 5 min, then every 15 min; each ask comes with an Opus summary and risk flags of the diff, which never approve anything · area: integration lane

- **A new session waits while codebox is full** — `cbsession` holds a start while 8 sessions are working or the load is 3 per core or more (from a week of load data), and starts as soon as there is room; no session is ever closed for it, and `CBSESSION_CAP=off` skips the wait · area: sessions

- **Context, session usage and cache under the message box** — for the selected Claude or Codex session: how full the context window is, the tokens the whole conversation used (subagents included) and the share read from the cache. Desktop and tablet; Codex shows no subagent split.

- **A re-sent branch no longer waits a minute for nothing** — the merge queue held a branch sent again within 10 minutes for 60 seconds to avoid a second automated test run; it now holds only where a push can start one (still held: virtualpytest and evolai) · area: integration lane

- **You can approve a held change from the dashboard** — a change the integration lane holds for approval now shows an approve button under Integration, good for the exact commit shown and recorded as approved by the owner; agents are refused and the screen review still runs · area: integration

- **Each screen review says where its time went** — the integration request now records how long its review waited for the machine and how long it looked at pages, to decide how to shorten the merge queue · area: integration lane

- **The top bar's first usage line is no longer cut off** — with a disk warning the figures wrapped to three or four lines that did not fit the bar. The lines are tighter, with smaller text at 1420 px and below.

- **An approval ask no longer waits in the queue** — a request that can only come back for the manager's approval (CI, deploy or infra files, the fingerprint floor, a cloud branch) is returned at once; the rules and the commit the approval covers are unchanged · area: integration lane

- **An idle Codex session can be parked again** — Codex 0.172 keeps its own app-server daemon running below it, and Park refused every time with `running child process: … codex`. Those two daemon processes no longer count as work; any other child still refuses the park.

- **A skill-only change is now deployed** — the lane took the assistant's skill files for documentation, so a fix to them was merged but never went live; they now deploy and need a release note like code · area: lane

- **An early conflict return names only the files to fix** — it also listed the version file and release notes, which the lane resolves itself, so a session could have set out to fix them by hand · area: lane

- **A request that cannot merge comes back at once** — queued requests are merged on paper when they are queued and after each push; a conflict outside the convention files returns them without waiting for their turn, any doubt leaves them queued · area: lane

- **The lane no longer damages long release notes** — it decoded git output chunk by chunk, so accented and symbol characters could break: today's false "release note conflict" returns, and broken characters in a merged file. A further release-note entry of the same task is also no longer dropped silently · area: lane

- **The top bar shows every Claude account** — `claude`, `team1` and `team2` each have their own entry instead of only the one in use. A green dot marks the account in use; a used-up one has a red name and reads `full`, with the time it is back (on screens narrower than 1780 px the time is in the tooltip and the quota sheet). Like the rest of the quota figures, it is hidden at 1320 px and below.

- **The manager's questions to the owner are checked by Opus first** — `manager-ask` now runs the same check as a session's needs-owner stop: a lab publish is refused, owner-floor wording is filed at once, anything else goes to Opus (Fable when Opus doubts) and a technical one is refused with "decide it yourself". None of the 11 open questions of 2026-11-28 had been checked. Q310's lab-publish wording is now recognised, and a STATUS line after the model's verdict no longer makes it unreadable · area: manager, owner asks

- **Each cloud session is told its exact branch** — `cloud-start` adds "push to exactly `claude/<label>`" to the task (default label `c-<UTC time>`), logs it as `branch` and prints the hand-off command; a session left to choose named its own branch and codebox missed it · area: cloud

- **A return waiting on an approval says who approves** — instead of "fix it and request again", it names the manager-only command and, when a working session passed `--approved-by` itself, says that claim was ignored; that sent sessions round the queue twice · area: lane

- **`page remove <slug>`** takes a published page down; before, a stray page was removed by hand in the state folder · area: pages

- **A browser test edit no longer reruns every test** — a change to a Python file in `test/browser/` now runs only the tests that reach it, also through another browser file; anything that cannot be followed (a deleted file, one no test reaches, other shared test files) still runs everything (2026-11-28) · area: tests

- **Merge reviews go first, and a restart no longer waits for a queued one** — the lane's reviews before a merge and after a deploy now ask for the review machine ahead of hand-run and nightly reviews (the reviewer side is in VirtualPyTest). The restart guard waits only for a lane review that holds the machine's review lock: one still queued has no work to lose. Tests `test/integration-ui-review.test.js`, `test/safe-restart.test.js` · area: integration lane, restart

- **Agents cannot switch the live dashboard folder to another branch** — a failed `cd` once let a branch switch run there. The session guard now refuses it, also after a failed `cd`; going back to main, file restores and the lane's rollback command (which names the checkout) still run. Claude sessions only (2026-11-28) · area: harness

- **Live browser checks cannot write, and the NEEDS YOU strip has a browser test** — `scripts/live_check.py` answers every write itself unless it is explicitly allowed; `test/needs-you-visibility.test.js` checks in a real browser when the strip is on screen (2026-11-28) · area: tests

- **Correction to "Parked suggestions can be answered on desktop again"** — only the button inside the NEEDS YOU strip had disappeared with the hidden strip; the top bar's suggestions button opened the list throughout, as the new browser test shows (2026-11-28) · area: dashboard

- **A busy review machine no longer sends a merge back** — one lock covers every UI review on the machine, hand-run ones too; a lane review that waited 10 minutes for it was returned although nothing had been judged. The lane now asks again itself, 3 tries in all; any other answer counts as before. Test `test/ui-review-busy.test.js` · area: integration lane · bug-0d71ebd1

- **Question popup: copy sits beside play; no stray comma in the recommendation** — with one question the copy icon is on the play button's row, as in the reader (several questions keep one per row); a recommendation written "1, reason" no longer reads "(, reason)" (2026-11-28) · area: dashboard

- **Parked suggestions can be answered on desktop again** — with nothing else waiting, NEEDS YOU counted 0 and the whole strip was hidden, taking the "suggestions" button with it. The strip now stays while that button is there and is still hidden when empty (2026-11-28) · area: dashboard

- **A dashboard restart waits for a running UI review** — a restart threw the review away and the request started it over (one started over about 5 times while other changes deployed). `scripts/safe-restart.sh` now waits for it, 10 minutes at most (`GHOSTY_REVIEW_WAIT_MIN`, 0 = off), then restarts anyway; the deploy guard is unchanged and read again before the restart. Tests in `test/safe-restart.test.js` · area: integration lane

- **The temp-folder cleanup list covers the lane log test** — `test/integration-log.test.js` creates `intlog-` folders that `TMP_PREFIXES` did not name, so `health-watch.test.js` failed on main and returned merges (2026-11-28) · area: tests

- **Two lease-lock tests no longer fail on a busy host** — the calls that must succeed had 150 to 200 ms, and `lock()` checks that limit right after breaking a stale lock, so a slow host reported "busy" with the lock free and the lane returned a merge (2026-11-28). Those calls now wait up to 5 s; the calls that must be refused keep the short wait. Test-only change · area: tests

- **The copy icon in the manager question popup is no longer a red circle** — the popup's button rule also styled the copy icon, so it looked like an alert (owner screenshot, 2026-11-28). It now has the same quiet style as every other copy icon. The phone-width scroll check (`scripts/scroll-bench/verify.py`) is reliable again: its swipes start inside the reader, and its test app shows Claude Code's "Jump to bottom" hint, without which a slow run failed · area: dashboard

- **`page publish folder/index.md` is named after the folder** — every lone `index.md` / `index.html` was published as `/p/index/`, so the next one replaced it · area: pages

- **Cloud branches are read before the lane runs them** — a security review found that a branch pushed from a Claude Code cloud session was installed and tested on codebox like any other, with the dev user's files and the tailnet in reach. A request queued with `--mac cloud-<label>` now goes to the manager first and runs only after the manager approves that exact commit. `cloud-start` also writes its log line as real JSON in a private file, refuses odd labels and a task starting with `-`, and the cloud setup installs an exact Node version. · area: lane

- **The lane's request log records only what changed** — every save appended the whole request with all its step output, so `integration/requests.jsonl` reached 444 MB. It now writes a full line on a change of state (and after a restart) and only the changes otherwise; existing lines stay as they are. Replaying the real history this way: 427 MB becomes 89 MB, with the same requests rebuilt · area: harness

- **Click an option in the NEEDS YOU question list to answer it** — "i shoud be able toclick to seelct a decision" (owner 2026-11-28). The options in the strip popup were plain text; each is now a button that sends the same answer as the bottom-right popup, marks the choice, says when a send failed, and the popup stays open for the next question · area: dashboard

- **Cloud sessions start on Sonnet too** — `scripts/cloud-start` now passes `--model sonnet` instead of leaving the model to the account's default; the new `-m <model>` chooses another one · area: cloud sessions

- **Disk cleanup frees space again, and `--help` no longer deletes** — merged worktrees were kept only for tsc's `*.tsbuildinfo` (and one generated API spec), so the run freed 0 items while `/` was at 93 % and new sessions were paused; both now count as cache (`.env` and every other ignored file still keep a worktree). `--help` ran a live cleanup: it now prints usage, and an unknown flag is refused. The run also collects reviewer exports a killed UI review left behind (about 170 MB each, idle over 24 h) · area: harness

- **A new worktree gets a copy of `node_modules`, not a link** · `npm ci` in a linked worktree emptied the live checkout's `node_modules` and crash-looped the dashboard and the integration lane (2026-11-28). `cbsession` now copies it, and disk cleanup keeps any cache another worktree links to · area: harness

- **The token audit can be run again** — `scripts/token-audit.js` prints the audit figures, models, top sessions and waste findings for any time windows from the usage ledger; the steps and traps are in [TOKEN-AUDIT](TOKEN-AUDIT.md).

- **The API spend values carry a dollar sign** — "put dollars in both it is money" (owner 2026-11-28): the top bar reads `Claude API 94/945$ - 200/200$` · area: usage

- **A full disk no longer reads as "already exists"** — creating a session on a disk at 90 % or more was refused with the toast `"<name>" already exists`, because the dialog took every 409 for a taken name. It now shows the disk guard's own message; "already exists" is only for a taken name · area: dashboard

- **API spend takes one short group in the top bar** — "we take too much spaces ... Claude API 94/945 - 200/200 since 200 is max" (owner 2026-11-28). The two org groups (`Claude API 94/945$`, `Claude team API 200/11$`) become one `Claude API 94/945 - 200/200`: spent / credit left per org, and spent / limit, red, once an org has reached its monthly limit (its API calls are stopped, so the credit does not matter). The org and exact figures are in each value's title · area: usage

- **The Anthropic cache audit can be run again** — `scripts/anthropic-cache-audit.py` prints cache use and cost per organisation, API key, model and day or hour from the Admin API reports (read-only, keys never printed); the steps and traps are in [ANTHROPIC-CACHE-AUDIT](ANTHROPIC-CACHE-AUDIT.md).

- **API credit shows spend / credit left, with the real limits** — "better show spending / credit ... 94/945 we round numbers" (owner 2026-11-28). The header reads `Claude API 94/945$ · Claude team API 200/11$`: spent this month / prepaid credit left, whole dollars, red when the org hit its monthly limit or has no credit left. The Admin API has no balance endpoint, so the credit is the Console figure written in `quota-budgets.json` (`creditUsd`, `creditAt`) minus the cost recorded since; the popup shows it with the limit. The budgets had the two orgs' limits swapped (AngelStreet is capped at $200 and stopped until Dec 1, not $1000) · area: usage

- **The top bar is shorter and easier to read** — one block per source; the quota strip now reads `CLAUDE 5% wk · MINIMAX 8% 5h · OPENROUTER -$0.20 · CLAUDE API 94/200$ · CLAUDE TEAM API 212$` and wraps to a second row instead of clipping; the extra-usage "left" chip and unlimited windows are gone from it; CPU / RAM / disk details show only on an amber or red value (always in the tooltip); amber values are no longer bigger than the rest (an unrelated `.warn` style leaked in) · area: dashboard

- **A shared page no longer opens as "hidden folder"** — the UI review send-back typed a shared page's stored file path into the session, the reader turned it into a /files/ link, and that link answered 403, so the owner thought the agent had sent a broken link (it had not; 2026-11-28). The review table now names the public /p/ URL, and an old /files/ link to a shared page's file redirects to it · area: pages

- **A restart no longer breaks the UI review** — a ghosty restart left the running review alive, and the resumed request rebuilt the same tree under it. The old preview then wrote a real `frontend/node_modules` folder there, so the new review did not link the packages and the lane said "the preview did not start" (`Cannot find package '@vitejs/plugin-react'`): one frontend merge was returned and one live page got no delivered verdict on 2026-11-28. The lane now stops the leftover review's process group before it touches that request's trees. Test in `test/ui-review-leftover.test.js` · area: integration lane

- **New Claude sessions run on Sonnet** — "i prefer to have sonnet" (owner 2026-11-28). `cbsession` without `-m` and `POST /api/sessions` without a model now pass `--model sonnet`; a chosen model and an `AGENT_CMD_CLAUDE` override win, and resume keeps the conversation's own model. Also fixed: crash resume put the pane footer's model name on the command line (`--model Opus 5.5`, a stray `5.5` prompt) and now passes only the launch line's `--model` · area: sessions

- **A lab publish of a navigation tree no longer stops for the owner** — userinterface-audit stopped as needs-owner to publish two stb-orchtnet items to production because the MCP publish tool opens a confirm form only a person may fill, and "publish" read as the owner's publishing floor; the owner answered "Should not require me here i never said we cannot publish" (2026-11-28). A dev -> prod userinterface publish is now a dated exception in CONTRACT and AGENTS.md (the session publishes through the HTTP route with `require_evidence=true`, never the form), and the needs-owner check sends such a stop to the manager with no model call, unless the ask also touches another floor. Package, release, video and post publishing stay the owner's. `owner-stop-triage.js` `labPublish`, tests `test/owner-stop-triage.test.js` · area: harness

- **`scripts/cloud-setup.sh --force` never empties a linked live `node_modules`** — a codebox worktree can link its `node_modules` to the live checkout, where `npm ci` deletes the live modules and takes the dashboard down; the script now refuses `npm ci` (exit 2) when `node_modules` is a symlink. · area: tests
- **The whole test suite passes in a cloud session** — seven tests failed only on the Anthropic cloud VM: two relied on chmod, which root ignores (now skipped as root); two read a killed child as alive because the VM leaves it a zombie (a zombie now counts as gone, and the orphaned lease waiter gets 10 s under load); the rtsp night test downloaded the public channel list from the internet (it now uses an empty local list); and `mm-manager.sh` used a node path that exists only on codebox (it now falls back to the `node` on PATH). · area: tests

- **Claude Code notices under a finished turn are cut by position, and a nightly check catches hidden stops** — any paragraph Claude prints below its `✻ … for 7m` marker with no prompt, tool call or spinner after it is now dropped before the STATUS line is read, so a notice wording Claude adds later cannot grey a needs-owner LED again. The daily harness-health check reads the pane of every idle agent session and reports `harness-health:hidden-stop` when one ends on a needs-owner / needs-manager / blocked line the dashboard does not show. · area: status

- **API credit shows the real spend** — the live Usage and Cost Analytics API puts each row's amount under `cost` (`{cost:{amount, list_amount, currency, requests}}`), while the parser read only a top-level `amount`, so every org showed $0 with "no cost recorded yet" (the AngelStreet org had $200 this month). `parseCostReport` now reads `cost.amount`; a fixture of the live shape is in `test/api-credit.test.js` · area: usage

- **Cloud view and Node 24 in cloud sessions** — the More menu has a read-only Cloud view (`/?cloud=1`): every Claude Code cloud session started with `cloud-start`, its task, a link to it and the integration that handed its branch back. Cloud sessions were only visible in the claude.ai sidebar. `scripts/cloud-setup.sh` now switches the cloud VM from Node 22 to Node 24 like codebox, so tests behave the same in both places · area: cloud
- **Technical needs-owner stops go to the manager first** — "sometimes when technical i should not be asked to make decision" (owner 2026-11-28). A needs-owner stop of a session the owner started is checked before the owner hears of it: owner-floor items and approvals the owner reserved (a confirmation a tool accepts only from a person, names, looks) go to the owner at once; otherwise Opus decides, and Fable decides when Opus is unsure; a technical stop goes to the manager and shows under "Decided for you" with its question. Any error, timeout or unclear reply still reaches the owner; switch `ownerStopTriage: off` in `manager.json`. The daily harness health check counts the stops and flags the unchecked ones. AGENTS.md and the status wording now say a reversible technical step with evidence ends needs-manager. `owner-stop-triage.js`, tests `test/owner-stop-triage.test.js`, `test/harness-health-check.test.js` · area: harness

- **An MCP input form shows its real question** — when an MCP server asks for input ("Type the name 'x' to confirm"), the stall parser stopped at the form's `❯ *` field as if it were the owner's last prompt and showed the key hint "Esc to cancel · ↑/↓ to navigate" as the question; the field is now part of the closing text and the hint and button rows are skipped. · area: status

- **A needs-owner stop stays a needs-you after a session resume** — Claude Code prints its own notices under a finished turn ("Artifact comment monitor ... didn't resume", "/remote-control is active"); they pushed the turn marker and the STATUS line out of the parsed closing text, so a needs-owner stop showed idle with a grey LED and no NEEDS YOU chip. Those trailing notice paragraphs are now cut from the pane body (`noticeEnd` in `stall.js`) before the turn and the status are read. · area: status
- **The ask popup gets a MiniMax suggestion when Jev is out, and says why when it cannot** — with no OpenRouter credit every AI suggestion came from the free MiniMax fallback, and almost every call failed (57 of 74 today "answer is not JSON", 8 timeouts): mcode 0.7 reads `--system-prompt` as background, so MiniMax answered the agent in prose. The instructions now travel in the user turn with `--prompt-mode work` and an `--output-schema`, the limit is 40 s, an unreadable answer gets one more try and a busy fallback is waited for. The popup names who made the suggestion and, when there is none, says what happened (failed + reason, skipped + reason, Jev not needed) instead of "not run yet / not asked". Auto-answer gates unchanged. Tests in `test/minimax-fallback.test.js`, `test/ask-why-source.test.js` · area: manager

- **Header shows the API spend of each Anthropic org** — the quota row only showed the Claude extra-usage budget; it now also shows one chip per org with an admin key, `<org> $spent` this month (budget in the hover title) (amber at 80 %, red at 95 %, dimmed when not live), from `api-credit.js`. It updates when the server pushes `apiCredit` and when the quota popup's refresh is pressed. Test in `test/anthropic-spend.test.js` · area: usage

- **Reader copy keeps its focus while history loads** — opening the clipboard menu now protects it from a conversation repaint immediately, preserving keyboard focus when an early copy overlaps the history load. · area: reader

- **One reader clipboard icon copies the reply, full session, or summary** — the icon beside the audio controls now opens three choices. Reply always copies the latest answer, full session loads the unbounded transcript, and summary copies only its lines. Missing or failed sources stay unavailable, copy failures can be retried, and keyboard and HTTP clipboard fallbacks preserve focus. · area: reader

- **Quota popup refresh pulls API credit now** — a newly added admin key showed only after the next 15 min pull. The popup's new **refresh** button sends `GET /api/api-credit?force=1`, which pulls the Admin API cost report at once (at most once a minute). USAGE.md's troubleshooting row now says which key types work (`sk-ant-admin01`) and how the others fail (401 / 403). Test in `test/api-credit.test.js` · area: usage

- **Cloud sessions for code fixes** — Claude Code cloud sessions (claude.ai/code, `claude --cloud`) can now fix mycodebox and VirtualPyTest code off the codebox VM: `scripts/cloud-setup.sh` installs each repo's test dependencies (idempotent, a no-op outside the cloud), `scripts/cloud-start` starts one session from codebox and logs it to `cloud-sessions.jsonl`, `AGENTS.md` carries the code-only rule, and branches come back through `integrate request --mac cloud-<slug>` (docs/CLOUD.md). Two tests that failed only on Node 22 (the cloud's Node) are fixed: the external-result sweep treated an ack written a fraction of a millisecond early as missing, and the lane's red-test check now pins the spec reporter · area: cloud

- **The status socket backs off; the Pages list names the login** — the dashboard's `/ws/status` socket retried every 2 s for as long as the server was away (30 attempts a minute per open dashboard during a restart); it now waits 1 s, 1.6 s, 2.6 s ... up to 15 s like the session sockets, and resets once connected. `page publish` records the Claude login (`personal`, `team1`, `team2`; a Claude Code session without `CLAUDE_CONFIG_DIR` is `personal`) and `/p/` shows it. AGENTS.md: mock `/ws/status` in a headless run with a silent handler. Tests in `test/status-reconnect.test.js`, `test/pages.test.js` · area: dashboard, pages
- **Shared pages play video on Safari** — `/p/<slug>/` files now answer HTTP Range requests (206 / 416, `accept-ranges: bytes`): Safari on an iPhone or a Mac plays a `<video>` only with them, so a published episode page showed a dead player. Test in `test/pages.test.js` · area: pages
- **Shared pages: one dashboard link for every agent page** — claude.ai Artifacts are private to the Claude account that made them, and sessions run on three accounts, so the owner had to share each one by hand. `page publish <file.html|file.md|folder> [--slug s]` (`scripts/page`, `pages.js`) copies the page and the files it links to into `<state>/pages/<slug>/` and prints `<dashboard>/p/<slug>/`; publishing the same slug again updates it at the same URL. `/p/` lists the pages (More menu > Pages). Pages (and `/files/` mockups) are served sandboxed with `connect-src 'none'` and `form-action 'none'`: a page's script cannot call the dashboard API. Mockup lint and the UI review read a `/p/<slug>/` URL. Test in `test/pages.test.js` · area: pages

- **The live check only judges restarts it watched** — on its first run the lane's live check marked about 30 older self-deploys "live" although their restarts finished before it existed. A request whose safe-restart waiter exited before the dashboard process started is now recorded `ok: null, unwatched: true`: no manager item, never logged live.

- **`/?usage=1` opens the usage page** — the comments and REFERENCE named `/?usage=1`, but only `/?usage-page=1` was wired; both now open it.

- **"Deployed live" is checked after the restart** — the lane reported "deployed live, restart scheduled" before any restart ran and nobody looked afterwards, so two usage fixes ran nowhere for hours. Once a self-deploy's safe-restart waiter exits (or the waiter it was coalesced with), the dashboard (`restart-check.js`, every 2 min) checks that each unit running the changed code started after the restart was scheduled: `ghosty-sessions` always, `ghosty-usage` when the tailer's paths changed (a unit not installed is skipped). A failed restart or a unit still on old code becomes one high manager item `integration:<id>:not-live`; each request is checked once (`integration/restart-check.json`).

- **The usage page says when its numbers come from older code** — the usage tailer stamps every summary with `writer` (`pid`, `startedAt`, `sha`, `usage/code-version.js`), and `GET /api/usage` adds `writer.behind`: true when the tailer's own files changed between its commit and the live checkout. The usage page then shows a short amber note (the tailer has not restarted since its code changed).

- **Hidden subagent work ignores request snapshots** — the harness health check's hidden-agent detector also read `api-request-blob` lines, which repeat earlier turns, so an old `cbsession` start in a snapshot could mask a real subagent result. It now reads only `user` / `assistant` turns, like the loop detector.

- **Usage changes go live on deploy** — `scripts/safe-restart.sh` restarted only the dashboard service, so the usage tailer (its own unit, which writes the usage summary: ledger, waste, loops) kept old code until a reboot; both loop fixes above were merged and "deployed" yet the summary still listed 81 waits. After a successful restart it now also runs `systemctl try-restart ghosty-usage` (best effort; offsets on disk, deterministic ids, nothing lost). Test in `test/safe-restart.test.js` · area: usage

- **Loop findings count real turns only** — the usage loop detector also read Claude Code's `api-request-blob` lines (request snapshots with no timestamp that repeat earlier turns), so they slipped past the 48 h window and inflated counts (a manager transcript: 81 `manager-wait.sh` runs listed, 48 real in the window; the earlier "73 inside the window" figure counted them too). Only `user` / `assistant` lines count now (`usage/loops.js`, test in `test/usage-loops.test.js`) · area: usage

- **Loop findings follow the 48 h window** — the usage loop detector cached each transcript's commands without their time, so a session whose transcript stopped growing kept counting commands older than 48 h until the file's mtime left the window (seen while re-measuring: a manager transcript last written 28 Nov 00:10 still listed 81 waits, 73 of them inside the window). Cached items now carry their time and are cut to the window on every pass (`usage/loops.js`, test in `test/usage-loops.test.js`) · area: usage

- **Usage & cost is wide and centered, table cells no longer overlap** — the full usage page sat in the 560px sheet; it now opens up to 1180px wide, centered (`.sheet.uv-sheet` in `public/style.css`), and the agent name / plan label in the "Where it goes" table shrink with an ellipsis instead of running over the Tokens column.

- **Suggestion rows are short** — the popup no longer prints "Owner only: …" / "Opus in doubt: …" (now the row's hover text), the green line is just Opus's proposal ("yes" / "no", no "Opus proposes:"), and the button reads "Yes" instead of "Yes, build it". `public/parked-view.js`.

- **The reader's "last reply only" / "earlier conversation" switch is also under the composer** — a pill at the left of the line that shows the provider and model ("Claude Sonnet 5.5 · medium"), always in reach while the conversation scrolls; same action as the button inside the reader (`switchReaderMode`). Desktop only: that line is hidden on phones, where the sticky in-reader button stays. `public/app.js`, `public/style.css`.

- **The reader's "last reply only" button stays in view** — it was the first line of the scrolling conversation, so after scrolling down it took a long scroll back up to reach it. The switch ("last reply only" / "earlier conversation") is now sticky at the top of the reader. `public/style.css`.

- **NEEDS YOU shows 0 when only suggestions are open** — the headline count added 1 for the "suggestions · N" chip, so the strip read "NEEDS YOU 1" while nothing needed the owner. The chip stays, the count no longer includes it. `public/app.js` `renderAttention`.

- **Resuming a parked session whose worktree was cleaned up now works** — 390 of 658 parked sessions pointed at a merged, removed worktree and Resume failed with "cwd must be an existing directory". Resume now recreates the folder at the same path (a detached worktree of the main checkout it was named after, else an empty folder; only under $HOME), so `claude --resume` finds its transcript. `cwd-gone.js` `restoreGoneCwd`, `server.js` resume `validate`.

- **A Claude account switch after a limit error leaves a record, and /api/health says when every account is used up** — `ask-opus.js` now shares the server's retry helper (`onAccounts`), each switch writes a `claude-account-switch` row (from, to, source) to `manager-asks.jsonl`, and `/api/health` carries `claudeAccounts: { total, usable, allUsedUp }` (true only when accounts are configured and none has headroom). `claude-accounts.js` `accountsHealth` / `recordSwitch`.

- **Suggestion triage and ask-opus run on a Claude account with headroom, and errored lists are retried** — every triage failed on 2026-11-27 evening with "weekly limit" because the server ran `claude` on the used-up Default account while Team had room. Both now pick the active account first, skip accounts marked used up, set `CLAUDE_CONFIG_DIR` for the child, and retry once on the next account after a limit error (which marks the first used up); a 5-minute sweep re-runs lists whose triage errored. `claude-accounts.js` `usableAccounts`, `suggestion-triage.js`, `scripts/ask-opus.js`.

- **The owner's suggestion list hides the items Opus said no** — "in suggestions i dont want to see the ones Opus said no" (owner 2026-11-27). An item Opus answers NO, or DOUBT with a stated proposal of no (a floor item too: a no is always safe), is answered no to the session like any no and only recorded (`manager-asks.jsonl`, `suggestions.jsonl`); `GET /api/suggestions/owner` and the quiet chip list only the items Opus proposes yes or has no clear answer on. At start the ledger answers the already parked proposed-no items no (`via: hide-no`, record kept); dismissed items stay dismissed (2026-11-27, owner order). Tests: `test/suggestion-triage.test.js`, `test/suggestion-parked-wire.test.js` · area: harness, dashboard

- **The pane-state rules have their own tested module, and the subagent stop no longer depends on Claude's footer wording** — the per-tick live state (offline / waiting / working / idle, and done behind background subagents) moved from `server.js` into `pane-state.js` with direct tests; a hand-over STATUS turn with running subagents (reporter count) and no main-turn marker ("esc to interrupt") is a stop even when the "Waiting for N background agent" footer is reworded or missing (2026-11-27, approved suggestions 1 and 3). Tests: `test/pane-state.test.js`, `test/needs-owner-bg-agent.test.js` · area: harness

- **A needs-owner turn shows as needs-you while background subagents still run** — userinterface-audit ended on `STATUS: needs-owner` while a general-purpose subagent kept the pane spinning ("Waiting for 1 background agent to finish"); the pane state stayed working, so no stall was logged, no push went out and the dot stayed green. A Claude pane that only spins for its background subagents under a reporter turn that ended on a hand-over STATUS (done / needs-owner / needs-manager / blocked / failed) now counts as a finished turn; a new prompt, the subagent's result waking the session, or the footer going away make it working again; a turn without such a line stays green (2026-11-27). Tests: `test/needs-owner-bg-agent.test.js` · area: harness, dashboard

- **The owner's suggestion list holds only real open items** — the first live triage of `coc-daily-20261127` sent six rows to the owner and one was real: "none left except 1" and "the same item as N" lines became items, reworded repeats of built items became new items, and "describe the price (0)" / "cost the A57 its run" read as money. Reference lines are no longer items, reworded lines match their item, items the session reports built are closed as built, the money floor needs spending words, and the start-up `reconcile()` cleans the items recorded before (2026-11-27, manager finding). Tests: `test/suggestion-triage.test.js` (the coc-daily transcript and its live ledger) · area: harness

- **A suggestion list repeated with notes no longer duplicates its items, and the manager's unclear answer is asked back to the manager, not the owner** — a session that restated its list as "1. <item> — built and merged" got two new items, so the manager's "yes 1 2 3, no 4" read two ways, nothing was recorded, and the owner was pushed "which numbers did you mean?" for a session the manager started (2026-11-27). Items now match on their first clause; an ambiguous answer from the manager comes back as a manager event. Tests: `test/suggestion-triage.test.js` · area: harness

- **The Opus suggestion triage now really runs on the live server** — every call failed with `spawn claude ENOENT` (the service's PATH has no `~/.local/bin`), so sessions fell back to waiting on the manager; it now finds `~/.local/bin/claude`, runs on the active Claude account (`CLAUDE_CONFIG_DIR`), logs claude's own words on a failure ("exit 1: You've hit your weekly limit") and no longer risks an EPIPE crash when claude exits before reading (2026-11-27). Tests: `test/suggestion-triage.test.js` · area: harness

- **A headless browser can no longer resize a live session's pane** — a verify run on the live dashboard shrank four live panes (the MiniMax manager among them) to 60x12; `POST /api/resize/<s>` now answers 403 `headless` for a `HeadlessChrome` user agent, except throwaway `zz-` sessions or `GHOSTY_HEADLESS_RESIZE=1` (2026-11-27). Tests: `test/headless-resize.test.js` · area: dashboard

- **Suggestions parked with the owner can be answered on the dashboard, and a session being triaged no longer looks stuck** — a `suggestions · N` chip (NEEDS YOU strip; a note chip in the phone's summary bar) opens Yes / No per item with Opus's proposal and why it is the owner's; only the owner's browser can answer. While Opus triages, the session shows as working, not as needing you. Opus now also reads the closing text the suggestions came from. Also fixed: on a phone the alert row hid the manager-questions chip when no session chip was shown (2026-11-27). Tests: `test/suggestion-triage.test.js`, `test/suggestion-parked-wire.test.js` · area: harness, dashboard

- **Opus answers improvement suggestions, so sessions no longer wait on them** — a separate Opus call triages each list: worthy technical items are answered yes and unworthy ones no, and the session is told at once. Only items Opus doubts, or that hit an owner floor (money, customers, publishing, credentials, deleting data: never approved), reach the owner as a 4-column row with Opus's proposed answer, and they never hold the session. Every verdict is recorded in `manager-asks.jsonl` (`point: suggestion-triage`); `manager.json` `suggestionTriage: off` restores the old flow (2026-11-27, owner order). Tests: `test/suggestion-triage.test.js` · area: harness

- **The daily harness check flags an inactive manager failover unit, and cbsession refuses an API-key session it cannot run** — `ghosty-manager-failover` sat inactive with nobody told, so the MiniMax standby could never replace a used-up Claude manager: `harness-health-check.js` now has a `manager failover unit` row and a `harness-health:manager-failover` finding when it is `inactive` / `failed`. `cbsession -b <key>` started an interactive Claude Code session that the API refuses on its first turn ("Credit balance too low"); it now exits 2 with a `claude -p` hint unless `CBSESSION_API_INTERACTIVE=1` (2026-11-26). Tests: `test/harness-health-check.test.js`, `test/cbsession.test.js` · area: harness

- **A lease reservation keeper holds several resources for one agent for a fixed time** — `scripts/lease-reserve-keeper.js` claims one exclusive multi-resource lease for a named agent, heartbeats it, renews it, re-claims at once at the 60-min hold cap or after a loss, and releases + runs an on-end command at the end time or on `stop` (2026-11-26, owner order: all STBs reserved for `userinterface-audit` for 24 h); tests in `test/lease-reserve-keeper.test.js`.

- **A session that hit "You hit your weekly limit" is now moved to another Claude account** — the stop scan required "You've", so artifact never swapped (2026-11-26); it also reads "You're out of usage credits", retries a failed swap, and resumes a Fable session on opus. Tests: `test/claude-accounts.test.js`.

- **The daily checks now say when an installed systemd unit lags its repo template** — a merged `CPUWeight=20` for health-watch sat uninstalled for 2 days and the CPU slice templates still said 300 % after the host moved to 400 %. `installed-copies-check.js` compares each `systemd/` template (comments dropped, `<user>`/`<uid>` filled) with `/etc/systemd/system/<unit>` plus its drop-ins and reports every template line missing on the host; host-only lines and local `Environment=` values are fine, a unit not installed is listed, not a finding. Report only: installing stays a root step. The tests slice and placer templates now match the reviewed host settings (400 %, 2048 tasks) · area: health

- **A health-watch tick no longer burns 2 to 6 minutes of CPU** — every 5-min tick spent about 156 s inside one regular expression (`isStuckNodeTest`, backtracking on long process command lines), investigation or not: 26 ticks of 2026-11-26 averaged 153 s of CPU. It is now a token walk with the same meaning, and the worktree liveness check resolves each path and each process argument once per tick (about 40 s of CPU per investigation before, 9 s after), and asks git once whether a worktree's tip is on origin (`rev-list --count HEAD --not --remotes=origin` in place of `for-each-ref --contains`, which took 40 s of a 56 s investigating tick; same answer on 89 live worktrees). `du` was not the cause: it was already niced and cached for 60 min · area: health watch

- **A deploy's server-restart warning no longer wakes the manager** — each queued server deploy raised it twice ("waiting up to 10 min", "restarting now") with nothing to do; it is still in the event file and the owner views, and a failed deploy still wakes urgently · area: manager

- **Open tabs pick up the play-on-tap change, and a late render stays silent** — a tab reloads only when `sw.js` changes, so tabs opened earlier kept rendering every reply; the shell cache version is bumped. Audio no longer starts if you left the reply while it rendered · area: voice

- **Read-aloud renders only when you tap play** — every reply the reader showed started a piper render (90 in 24 h) whether or not it was heard. The first tap now renders, then plays; on a browser that refuses the late start (iPhone), tap play again · area: voice

- **The read-aloud play and speed buttons work** — since 2026-10-08 the chip returned right after a successful render, before attaching their click listeners, so play did nothing · area: voice

- **Read-aloud no longer takes codebox to 100 % CPU** — piper ran with one pinned thread per core (373-470 % on 6 cores), several at once. A render is now niced (10), uses 2 onnxruntime threads and renders queue one at a time (8000 chars: 58 s, peak 199 %); the audio chip waits 10 min instead of 90 s, and a half-written WAV is no longer served as ready · area: voice

- **"Deployed" now means live: a deploy that left a leased host on old code is told as NOT live, and sessions waiting on it are woken when it is** — 117 of 273 deploy runs of 2026-11-24..25 ended `SKIPPED: RUNNING OLD CODE (restart deferred)` (vpt-pi1 ~20 times, one session held a lease for hours) and the requesting sessions still said "deployed". The runner now records which hosts each deploy skipped (`<deploys>/<id>.skipped.json`, written before the deploy is finished) and `deploy-live.js` reads the registry's active catch-up deploys: an integration is `live` only when no skipped host still waits for its catch-up, else `pending`. The line typed to the requesting session says `NOT live yet on vpt-pi1: restart deferred (lease <holder>, until ~HH:MM UTC)` and to end on `STATUS: waiting: integration <id>`; the feed title says "deployed, NOT live yet"; `GET /api/integration/requests/:id` carries `live` / `notLiveText` / `pendingHosts`, `GET /api/integration/live` lists every pending integration, and `manager-status-scan.sh` prints a `deployed-not-live` line for each. A session ending on `STATUS: waiting: integration <id>` or `deploy <id>` is not woken while the truth is pending and is woken with "now live on every host" the moment the catch-up ran (own-jobs, same wake path). The done-check pushes ONCE when a closing text claims deployed / live / in prod for an integration that is still pending ("not live on <hosts> yet; end on STATUS: waiting: deploy <id>"). The vpt-host restart rule is unchanged: it still waits for every lease. In plain words: "deployed" is only said when the new code runs on every host, and a session that waits for it is woken as soon as that is true · tests `test/deploy-live.test.js`

- **The goal check no longer rejects every reply when the goal is just a screenshot** — a goal given as an uploaded image path (`@/home/.../uploads/...png`) was split into path words the reply never names ("names 0 of the goal's words, 3 needed"), so 4 sessions looped 3-4 times on 2026-11-24/25. File paths and links are now dropped before the goal words are counted; a goal that is only attachments is restated by any reply that gives evidence (`goal-check.js` `stripAttachments`). In plain words: send a screenshot as the task, the agent is no longer asked to repeat the file name.
- **found-bug files only a bug unrelated to your task** — `--why-not-fixed` now takes only `other-area` or `live-session-task`; `large`, `host-or-device`, `credentials` and `owner-floor` exit 2 with the rule (owner 2026-11-25: a bug, leftover or idea inside your task is fixed or explained in the reply, never filed). The intake still reads old records with those reasons.

- **Archiving a session in the Claude app now removes it from the dashboard** — every 60 s ghosty lists the Remote Control sessions of each Claude account (`GET /v1/code/sessions`, the call the CLI itself makes) and acts only on `status: archived`: a codebox session is parked (resumable) by the existing auto-park checks even when its CLI missed the 4090 disconnect line, and a `mac:` row (no pane to park) is removed, matched by its Remote Control id or, else, by a title whose every listed session is archived. Idle, completed, disconnected, rate-limited or vanished sessions never trigger it; a row that posts after its archive stays. The Mac hook now sends the Remote Control URL from the transcript (exact match after the next hook install). Token: the account's own OAuth token on codebox, in memory for that GET only. Switch `manager.json` `archiveSync:false`; journal `archive-sync.jsonl` (docs/tasks/TASK-mac-archive-sync.md) · area: parking

- **Host deploys no longer end the nightly scheduled runs** — a P3 (scheduled) device lease used to yield to every queued host deploy, though the runner starts host deploys with `skip_leased` (code synced, vpt-host restart deferred to a catch-up), so every integration deploy evening ended the nightly STB campaigns (bug-4c604fc3: 11-24 21:48-00:14 UTC eight yields on vpt-pi1 / vpt-mf1, no run of the four completed in a week). Yield and the 60 min hold cap now count only a deploy whose `deploy start` would be refused by the lease (`deployWaitsOn`); between 21:00 and 03:00 UTC (`scheduledSpareWindowUtc`) a catch-up waits for a scheduled run and gates no claim meanwhile, then restarts the host when the run releases it · area: lease-service

- **The Platforms page stops showing registry junk and shortens its labels** — an env whose every ledger row was written by a `test:` agent more than 24 h ago (the `e` residue of the update_core ledger harness, which ran the live CLI before the 2026-10-24 frozen fixture) is hidden and counted in one `N test env hidden` line; a host key that is another key written twice (`vpt-wise1vpt-wise1`, recorded before the registry refused glued names, bug-2495f66e) is not a row; env and host labels drop `-vpt` / `vpt-` (`node1`, `pi1`) display-only, real names stay in titles, data and requests, never when two names would collide (`envLabel` / `hostLabel`, `public/platforms-view.js`); no ledger row is deleted · area: platforms

- **A server deploy warns, and waits up to 10 min, for the `vpt-lease run` tasks it would cut** — before a `server` / `full` deploy restarts the server, the runner names the running tasks (`server restart will lose N running task(s): <lease ids / holders>`, plan log plus a `deploy:<id>:warning` manager event), gives a progressing run up to 10 min (30 s polls) to end, then proceeds and warns again; never forced, hosts-only deploys unaffected (incident 2026-11-24: a restart lost task 3a6273b2 and its lease sat 40 min). First real server deploy that meets a vpt-lease run: check ~/.local/state/ghosty/deploys/<id>.log for the warning line (real end-to-end deploy not run: waived by manager, tests + fake-server replay) · area: deploy

- **A run that stopped progressing no longer looks active to the lease service** — `vpt-lease run` gives the wrapped command `$VPT_LEASE_PROGRESS_FILE`; `vpt_run.py` keeps its mtime at the last answer of the server. When it is older than 5 min (`VPT_LEASE_PROGRESS_STALE_S`) the heartbeat goes `active:false` with `stalled: "<task id>, server not answering"`, the idle clock stops being reset, the lease shows `stalled`, and the nudge text names `lease held, run not progressing: <task id>, server …` (incident 2026-11-24: 40 min of 502 held a device lease, heartbeating active) · area: lease

- **A parser that drops input lines is not "deleting data"** — suggestion triage sent "a regression test that the ingest parser drops request-snapshot lines" to the owner ("snapshot" read as data). "drop" is no data floor when a parser-like part (parser, filter, ingest, reader, scanner, tokenizer, decoder, extractor, matcher) drops input lines / entries / blocks / events / chunks / fields and the same sentence names no old or stored data, table, database or disk; delete / remove / purge and every other drop count as before. `suggestion-triage.js` `filtersInput` · tests: `test/suggestion-triage.test.js` · area: harness

- **A Claude refill clears fallback limit marks, and old pane output cannot recreate them** — fresh headroom and recorded window resets now override older marks consistently in account rotation and health. Rotation compares the session's last activity with refill evidence instead of treating a reread as a new stop; a waiting manager checks readings each tick. Temp-state regressions cover a fallback mark spanning the weekly reset, fresh and expired-only readings, service restarts, and genuinely new limit stops. · area: account rotation

- **Claude usage-limit stops switch account and resume automatically, or wait for the earliest reset** — accounts below 99% remain usable (95% is a warning); a confirmed stop overrides its preceding quota reading. Stopped conversations are reconsidered each tick without extending their limit mark, including across service restarts, then resume on an account with room and receive `continue`. Pause, switch-off, lease and job guards remain in effect. Tests use temporary account and parking stores plus an isolated server for `/api/quota` and `/api/health`.

- **The usage page survives a missing summary, and the daily report has a results table** — `/api/usage` keeps serving the last good summary when `usage-summary.json` is missing or half-written (404 only if none was ever read), and the page says "no usage summary yet" instead of an endless "loading…". The daily report now opens with a `Check results` table (one row per check, including `ui-overflow`: pass / FAIL / BROKEN), so a phone overflow failure shows in the table.

- **"no summary yet" where the play button would be** — a reply without a `Summary:` block now shows a muted hint instead of no button at all, so it does not look broken. `spokenStatusOf` (unused since the summary-only play button) is gone from `public/status-line.js`. New dev check `scripts/reader-audio-check.js <baseUrl> <session>`: the reader's play button on a running dashboard, headless, read-only · area: reader

- **The Waste tab shows when each advisory last reached the manager, and a phone-width check now guards every view** — one line per advisory kind ("5 h ago · session" or "never"); a single list of advisory kinds with a drift test; a daily 390 px overflow check over the page map; the manager restart log prints the handover line it reads.

- **The triage record says which rule and which words sent a suggestion to the owner** — each floor item's `manager-asks.jsonl` line (`point: suggestion-triage`) now has `floorRule` (`suggestion-triage FLOORS.<name>` or `doubt.js ownerOnly (ownerFloorMatch / hardMatch)`) and `floorWords` (the matched words, e.g. "wipe the backups"), so a false floor like the 2026-11-28 "drops" is found by reading the record, not by the owner. `suggestion-triage.js` `floorMatchOf` (`floorOf` is now its `.floor`) · tests: `test/suggestion-triage.test.js` · area: harness

- **The reader's play button reads the agent's summary only** — owner: "has to be the summary only". It no longer falls back to the STATUS line; a turn without a `Summary:` block has no play button (`public/app.js` paintReader, `test/reader-chip-wiring.test.js`) · area: reader
- **The reader's play button works after the reader repaints** — the chip was wired only on the reader's first paint, so a chip painted later (after "no reply yet", or after a smooth-scroll swap) did nothing on tap. Every reader rebuild now wires its chips (`public/app.js` paintReader, test `test/reader-chip-wiring.test.js`) · area: reader

- **The suggestion-triage owner floor matches real data deletion, not the word "drops"** — on 2026-11-28 a dashboard suggestion ("the state frame drops managerAsk") went to the owner as "owner floor (\"drops\")". The data floor now needs a deletion verb aimed at data (tables, rows, records, history, logs, recordings, backups, branches, sessions...) or `rm -rf` / `drop table`; "drops" / "remove" / "delete" in a UI, journal or code sense is no floor, and the other ownerOnly floors see those words masked. On the live ledger this changes three past items only (the two "drops" items and one "overwrites" item). `suggestion-triage.js` `isDataDeletion`, `maskNonData` · tests: `test/suggestion-triage.test.js` · area: harness

- **The board says why a session needs the manager** — the status frame now carries `stall.managerAsk` for needs-manager sessions (cut to 600 chars), and the board row line 2 and the sidebar dot title show "needs the manager: <ask>". `manager.js` `stallOf`, `public/state.js` `managerReasonOf`, `public/app.js` · tests: `test/manager-reason.test.js` · area: dashboard

- **Agents write a short summary for the owner, and the play button reads it** — a turn that ends done / failed / blocked / needs-manager / needs-owner now carries `Summary:` and 1 to 10 plain lines before `Verification:` and the STATUS (AGENTS.md, the `cbsession` brief). `GET /api/reply/<s>` gives `summary` and `status` (`public/reader-summary.js`, `conversation.js` `lastReplyText`), the reader's play button reads the summary when there is one, and a new done-check (R) asks once for a missing or too long one, joined to the closing-review push; `manager.json` `summaryCheck` is `dry` (journal only) until the owner switches it · area: reader

- **Only a bare "none" closes leftovers and unverified, and `npm test` repeats its scope under the totals** — live done lines read "unverified none (only the PDF preview … can't …)", "none for me (…)", "none beyond the open …", "none I can act on (6 hosts unreachable …)"; the hedge word list of 0578dd5 missed most. A leftovers / unverified value now counts as nothing only when bare (none, nothing, n/a, -) or `none (checked: <what>)`; anything else after none holds the done line (needs-manager, done-with-open push). The rule text in AGENTS.md, the cbsession preamble, MAC-HOOK, GOAL-RULE and REFERENCE says so. `npm test` prints `ℹ scope N of M test files (why)` after node's totals, so a changed-only pass count is not read as the full suite (2026-11-28, triage YES). Tests: `test/done-with-unverified.test.js`, `test/status-honesty.test.js`, `test/test-run.test.js` · area: harness

- **The reader's play button reads the STATUS line only, not the whole reply** — on Claude cards the reader shows the full conversation and the play button sent all of it to text-to-speech, which failed above 8000 characters. It now reads "Status: <kind>. <claim>" from the last STATUS line (`public/status-line.js`, shared with `status-honesty.js`); no STATUS, no play button. Step 1 of `docs/READER-SUMMARY.md` makes it read the summary instead. · area: reader

- **"unverified none (… not yet fired live)" no longer counts as none** — after the done-with-unverified fix went live, token-audit-followup-20261128 re-ended on "unverified none for the task (live manager restart path deferred-to-manager; the two new advisories not yet fired live)" and stayed done. A leftovers / unverified value that starts with none but names deferred, pending, untested or not-yet work is now open, so the session shows as needs-manager. `status-honesty.js` `isNothing`. Tests: `test/done-with-unverified.test.js` · area: harness, dashboard

- **A done that still lists unverified items is a manager item, and the done check no longer races the lane** — on 2026-11-28 token-audit-followup said done with five unverified items and the dashboard showed done; the done check told it "1 commit not on main (814bc38)" while the lane was merging that commit. A done whose closing review lists leftovers or unverified items now shows as needs-manager ("said done, not fully confirmed"); the done check re-fetches main right before sending and skips branches with a queued or running lane request. A faithful end-to-end test (the manager's own traces → waste → tick → feed) now covers the restart advisory that 15a148a let through the own-session filter. Tests: `test/done-check-fresh.test.js`, `test/done-with-unverified.test.js`, `test/context-advisory.test.js` · area: harness, dashboard

- **Manager and subagent-heavy sessions get a restart/narrow-prompt advisory, and the usage page fits a phone** — token audit follow-up 2026-11-28: `context-advisory.js` now turns a `subagent-heavy` finding and a manager session over 300k average into low-priority manager events (the manager one tells it to write a handover line to `~/vpt-manager/docs/manager-handover.log` and run `manager-fresh.sh`, whose kickoff reads that line); the Waste and Trending tabs no longer overflow a 390 px screen. Tests: `test/context-advisory.test.js`.

- **Test servers get 60 s to start, and two flaky tests are steady** — `npm test` on a loaded box showed ~24 "server did not start" failures after ~15 s. Ten test files carried their own 15 s poll; they now share `test/helpers/wait-server.js` (default 60 s, `TEST_START_TIMEOUT_MS` overrides, the error carries the server log and the time waited). Also fixed: `triage-acct-` was missing from `TMP_PREFIXES` (health-watch cleanup), and the `tts.test.js` queue-order assertion no longer depends on `stat()` timing under load (2026-11-28). Tests: `test/helpers/wait-server.js` users, `test/health-watch.test.js`, `test/tts.test.js` · area: tests

- **The quota popup opens in the middle of the screen and shows every Claude account plus the API credit per org** — the popup was a bottom sheet that showed only the active Claude account. It is now a centred dialog (desktop and phone): API credit this month per Anthropic org (spent / budget / left, Max 200 USD and Team 1000 USD by default, `quota-budgets.json` in the state dir overrides) from the Admin API cost report every 15 min, then one block per Claude account with its 5h and week windows, the active one marked and a limit mark shown as "limit until <time> — <reason>", then the other plans. An org without `~/.config/anthropic/<org>.admin.key` shows how to add it; no local estimate is shown because the usage ledger cannot tell API-key spend apart (2026-11-28). `api-credit.js`, `GET /api/api-credit`. Tests: `test/api-credit.test.js`, `test/claude-accounts.test.js` · area: dashboard
- **Fewer model wakes for waiting** — token audit 2026-11-28 point d (poll-size calls were 10.8% of Claude calls, $105 / 48 h). `scripts/manager-wait.sh` holds a non-urgent batch until `MANAGER_WAIT_MIN_S` (default 300 s) after the previous delivery (urgent lines unchanged, `0` = off); `integrate status` on a request that is not final says to run one `integrate wait` in the background instead of polling (the wait was already a server-held long-poll; client scripts v10), and AGENTS.md says so; a MiniMax session whose calls are mostly polls gets a deferred `<session>:minimax-poll` manager event with its poll share (advisory, nothing stopped). Tests: `test/manager-wait.test.js`, `test/integrate-wait.test.js`, `test/minimax-meter.test.js`, `test/manager-event-filter.test.js` · area: harness

- **Fullscreen terminal scrolling stays in the terminal by default** — Smooth scroll had switched the card to Reader on any upward scroll; the optional setting is now off by default · area: dashboard

- **Big-context sessions reach the manager as an advisory, and a 1-hour prompt cache TTL can be turned on per session** — token audit 2026-11-28 savings #2 and #5. A `high-avg-context` waste finding (avg context > 300k per call) becomes one low-priority `<session>:context-advisory` manager event per finding (24 h cooldown, says manager- or owner-started; the manager restarts only its own sessions at a natural stop), deferred by the wake filter. `CBSESSION_CACHE_1H=1` or `<state>/cache-1h.json` exports `CLAUDE_CODE_PROMPT_CACHE_TTL=1h` and `ENABLE_PROMPT_CACHING_1H=1` (verified in Claude Code 2.1.332) for selected cbsession / V2 Claude sessions; default off. Tests: `test/context-advisory.test.js`, `test/cache-ttl.test.js`, `test/manager-event-filter.test.js` · area: harness, usage

- **Token waste detectors, per-account usage, burn vs limit and test-loop detection in the usage summary** — the owner burns three Claude accounts and MiniMax fast and asked where the tokens go (2026-11-28). `usage-summary.json` and `/api/usage` now carry `perAccount` (the Claude account a session ran on, read from the process env of live sessions and kept in `session-accounts.json`; codex and minimax are one login each; sessions never seen live are `unknown`), `waste` (48 h detectors: average context > 300k, cache hit < 90%, cache_creation churn, subagent share, idle polling, Opus/Fable on tiny calls), `burn` (hourly burn vs `claude-rate-limits.*.json` / `minimax-rate-limits.json` with time to 100% at the window's average pace) and `loops` (same Bash command or prompt repeated in one session, from the transcripts: test-loop, wait-loop, command-loop, prompt-repeat). The detectors also fill the previously empty `outliers` list, and the scorecard gets a `waste` line per day. Code: `usage/waste.js`, `usage/loops.js`, tests `test/usage-waste.test.js`, `test/usage-loops.test.js`. Report: `docs/token-audit-20261128.md`.
- **The Opus records name the Claude account they ran on** — follow-up to the account-with-headroom fix: `manager-asks.jsonl` lines of the suggestion triage (verdicts and errors) and of `ask-opus.js` (also its JSON output) carry `account`, so a limit error can be traced to its account; `ask-opus.js` finds `~/.local/bin/claude` like the triage (2026-11-28). Tests: `test/suggestion-triage.test.js`, `test/doubt.test.js` · area: harness

- **The nightly retries a slow page, keeps its channel proposal, and says how fast the A/V drift grows** — three improvements the owner approved on 2026-11-27. The browser layer opens the device-control page **once more** before it gives up (one slow page cost the night its whole browser layer: the page did not answer within 30 s at 17:26 while the same code swept the full grid at 17:03; the navigation and the wait for the cards are the retried unit, and a dead browser is still relaunched). The channel proposed for an empty slot **sticks**: the proposal of the last night is tried first for that slot and kept as long as it plays (`sticky: true`, *kept from the last night* in the night's output), so the proposal no longer moves from night to night — a kept channel that stopped playing is dropped like any other candidate. The report carries the **drift rate** of the A/V offset next to the offset (`av.rate`, in s/h, against the offsets of the last night's report): BFM2's offset grew 5572.473 s → 6591.384 s in one day, and a growing rate says the capture side republishes with a growing delay. Tests: `test/rtsp-check.test.js` · area: rtsp nightly
- **The nightly's browser layer never writes the auto-sign token into the report** — Playwright quotes the URL it was given in its own error text, and that URL carries the auto-sign token, so a device-control page that did not answer in time put the token in plain text in the night's report file (the owner reads it, and it is pasted into the docs). Every message the sweep leaves (`why`, `not_checked`, a tile's `error`) is masked now — the value of `auto_signed`, and of any other secret query parameter, becomes `***` — and the Python masks it again before the text reaches the report (2026-11-27). Tests: `test/rtsp-check.test.js` · area: rtsp nightly
- **The nightly suggests a channel for the empty slots and says what changed since the last night** — seven slots of the fleet carry no source (`vpt-nipogi/DEVICE4`, `5`, `6`, `17`, `22`, `23`, `24`) and the owner was picking the same ones by hand every night: the night now takes the free lists (our verified copy first), skips the channels already used on that host, **probes the candidates from the host** and proposes the first that plays, in the row's `suggestion` field and the report's `suggestions` array — **never applied**, an empty source is the owner's call. The report also carries a `delta` block (`newly_black`, `recovered`, `still_black`, the same for the browser layer, `changed_rows`), so the nightly session no longer diffs a hundred rows by hand. And the three public pool candidates that timed out from codebox for 13 nights (their own note says port 554 is blocked) are not probed any more: the pool marks them, the night reads them as `skipped` with the reason and saves its timeout · area: rtsp nightly
- **The nightly says what the server answered, and keeps the frame of a tile that plays** — an inventory error named only the exception (`ERROR pi4/vpt-lenovo4: HTTPError`), so a reader could not tell a blip the night retries from a refusal; the status is now in the line (`HTTPError 503`). And the night's evidence folder held only the frames of the tiles that do **not** play, so the rule "a fixed tile also plays live on hover, and its picture is not black" had no picture next to it: the frame of a tile that plays is now kept for the rows that need the proof (a dark snapshot with a live video, the note) · area: rtsp nightly
- **The nightly's browser layer reads a live tile that re-syncs its clock as a playing tile** — a live channel at the live edge nudges its clock backward when it re-syncs, and the sweep read that as a dead tile: FireTV (−0.05 s) and ILTV (−0.54 s) were reported every night as a capture-side fault although both play (their clocks ran on: FireTV from 119 s to 141 s over 24 s, ILTV from 148 s to 170 s). The tile is now watched over the **whole** time it was read (`dt_total`) and its picture is hashed twice (`picture_changed`): a tile lives when its clock runs, when it ran over that time, or when its picture changes — a frozen slate has none of the three, so the real faults (the black tile of BFM2, the frozen slate of Cine 666) still show · area: rtsp nightly
- **The nightly's browser layer does not count a card without a live player as a broken tile** — the device-control grid also shows the drones and the PC screens, and those cards carry no `<video>` at all, so the sweep had no verdict for them and the first whole night with the layer counted a drone card and a PC screen as broken tiles. A card with no live player is now seen and counted apart (`no_video`), never judged and never a fault of a device; the counts of the layer are read from the tiles themselves, so the report cannot claim a broken tile that was never read · area: rtsp nightly
- **The nightly RTSP job reads the A/V offset of the host's segment and opens every tile in a browser** — a tile can be bright and still black in the app: BFM2's republished segment carried its **audio 5572.473 s** away from its video (measured 2026-11-27) and the capture column called it `ok`, so the drift was only ever found by hand. The job now reads the audio and video start times of the segment it already downloads (`av` per device in the report; an offset beyond `RTSP_AV_DRIFT_SECONDS` is reported as a capture-side fault — below it, mux jitter says nothing), and `rtsp_replace.py --tiles` opens every tile of the device-control grid **once** in a headless browser (readyState, how far the clock moved, the brightest pixel; a tile that reads broken under the sweep's load is probed again on its own; the frame of a broken tile lands in the night's evidence folder). A tile that does not play while its source plays is reported as a host-capture fault (`vpt-stream`) and **nothing is replaced**. The "dark snapshot but the live video plays" note also left the action column for its own `note` field, so the action column stays a column of actions. Tests: `test/rtsp-check.test.js` · area: rtsp nightly
- **Mobile session actions use the requested Archive, Delete, Edit, Swap order** — the icon buttons sit edge to edge with 24 px horizontal targets, keeping the sidebar compact · area: dashboard
- **Mobile session actions are closer together and include Park** — the sidebar keeps the archive icon available on touch screens for sessions that can be parked, while narrowing the gaps between row actions · area: dashboard

- **Codex defaults to GPT-6.1 Sol** — New sessions default to `gpt-6.1-sol` and offer it even when the local model cache is stale. V2 routing registers the model and records ChatGPT-account pricing as unknown rather than inferring API prices (2026-11-26) · area: Codex

- **One session card at a time on phones** — The dashboard opens a single card on mobile, including when a previous visit or link requested the grid. Use the Sessions drawer or swipe the card to switch sessions · area: dashboard

- **Phone sessions stay visible when there are no task sessions** — The Tasks filter applies only while an unhidden `TASK-` or `TASK_` session exists. If active filters match nothing, the grid and Sessions drawer offer **Clear filters** · area: dashboard

- **Codex model picker excludes the two GPT-6.2 models rejected by interactive sessions** — An earlier change inserted GPT-6.2 Sol and Astra because `codex exec` succeeded, but dashboard-created interactive sessions rejected both with `model_not_in_accessible_catalog`. Even the freshly updated CLI cache lists them, so the picker explicitly filters them; the V2 registry and price rows return to their prior entries, and the live Codex model line is restored separately from its backup (2026-11-26) · area: Codex

- **An in-task fix is recorded in words, not as a filed bug** — the done check sent every fix without a `bug-<id>` back with "file the bug you fixed", while `found-bug` refuses a bug inside the session's own task (owner 2026-11-25): sessions were pushed into filings the rules forbid. `bugs: fixed — <what was broken>` now passes; a filed bug is still named by its id. The rule bullet in AGENTS.md, the cbsession preamble and MAC-HOOK says so, and AGENTS.md tells a fresh worktree to run `npm ci` before `npm test` (manager 2026-11-26) · area: done check

- **A session with open suggestions is told first, and nothing else** — the push that makes a session with unanswered suggestions end on `STATUS: needs-owner: improvement suggestions ...` sat behind the proof, closing-review and load gates of the done check and reached ghosty 7 min late. It now runs first, without the load gate, and while items are open no other done check types into the session (owner 2026-11-26: "if there is suggestion open we cannot be on done") · area: done check

- **A finished turn keeps its exact text after 10 quiet minutes** — the reporter counted as live only within 10 min of its last event, so a finished (silent) session fell back to the pane scrape, where a long STATUS line wraps and was missed (ghosty read done at 12:32 and "no STATUS line" later). `turnForStop` now holds the turn until a newer prompt, the session's end or the stop ending; other reporter reads keep the 10 min window · area: reporter

- **A manager that could not update its manual now says so, and mockups of manager-started sessions go to the manager** — `manager-fresh.sh` ignored a failed manual checkout (and skipped it for a dead manager): it now raises `manual:update-failed` and warns in the kickoff, which also no longer says "never close a session". A manager-started session's mockup is no longer put in your feed; the manager can object · area: manager harness

- **A session that says done with suggestions still open is told to end on the question** — ghosty's closing STATUS line wrapped over 8 pane rows (one cut short before a long URL); `statusLine` followed at most 6 rows of at least 60 characters, so the stop read as "no STATUS line", the done check skipped it, and the push that makes a session with open suggestions end on `STATUS: needs-owner: improvement suggestions ...` never went out: the pane said done, the LED was red. A wrapped STATUS line is now followed for up to 12 rows, and a row cut short because the next word (a URL, a path) did not fit counts as wrapped · area: stall

- **A manager-started session's startup prompt no longer reaches you** — the server learned who started a session only once its agent was up, so a confirmation prompt in those seconds was queued in your digest; `cbsession` now records a manager start before the tmux session exists · area: manager harness

- **"do 1 and 2" answers a second round of suggestions by the numbers the session showed** — ghosty listed two new suggestions as "1." and "2."; the ledger keeps one numbering per session, so they were items 5 and 6, and the owner's "ok do 1 and 2" read as items 1 and 2 (1 already answered) and recorded nothing: the finished session stayed red. The ledger now remembers the numbers of the latest list: a reply that reads only one way takes it, one that reads both ways differently records nothing and asks the owner in the feed · area: suggestions

- **A session the manager started never asks you** (owner 2026-11-26) — its questions and suggestion lists go to the manager (event `needs-manager`, no push, not in NEEDS YOU), the manager answers its suggestions (listed in "Decided for you"), and what only you may decide arrives as the manager's own question naming the session. The same holds for sessions those sessions start (their starter was never recorded before). The manager gets `ready-to-close` once when one is really done; nothing closes by itself. Sessions you start are unchanged · area: manager harness

- **A bare "1" now answers the improvement suggestions** — to "should I do 1 and 2?" the owner replied "1"; the session built item 1, but the ledger only counted replies with a yes / no word, kept all 3 items open, and the finished session stayed red (needs you) under its `STATUS: done`. A reply of numbers only now reads as "only those" (yes to them, no to the rest), unless the closing question offers a numbered menu (`[1 yes / 2 no]`, `(1)`, `1.` lines), where the number stays a menu key; a bare "N" of N items is asked back like "do the N" (`suggestions.js` `bareNumbersOk`) · area: suggestions

- **The lane's UI review is capped with the tests, and OCR runs one thread per tesseract** — vite, esbuild and the headless Chrome of the UI review gate ran uncapped in `ghosty-sessions.service` (1.7 cores while the tests slice was empty); the placer now moves them to `cb-lane.scope` (tests slice, 4-core cap). `scripts/codebox-tesseract` (installed as `~/.local/bin/tesseract`) sets `OMP_THREAD_LIMIT=1`, so two OCR runs no longer mean eight runnable threads. A transient scope created with a pid that had already exited stayed `failed` and blocked every later start (`cb-tests.scope` for an hour: the test cap did nothing); the placer now runs `reset-failed` and starts it again · area: codebox cpu

- **A picture an agent saved in /tmp opens from the reader** — the link to `/tmp/vpt-shots/…jpg` answered 403 (only the home folder and the Claude scratchpads were served); media files this user owns under `/tmp` are served too, never through a hidden folder or a non-media type · area: reader

- **A new Claude session no longer loses its first turn's report** — the reporter plugin's first send can take over 800 ms on a cold start, which it read as "ghosty is down" and stayed silent for 30 s, dropping the first prompt and turn end. A send that answers late now ends the silence. Also documented: on Team / Enterprise accounts Claude Code's `cc-plugin-sec-default` skips every `classic.*` plugin hook (organisation policy, not changed here); the done check works there from `turn.end` (`test/team-account-reporter.test.js`), what is missing and the one admin setting are in REFERENCE "Session reporter" · area: reporter

- **Two branches adding a release note no longer bounce each other** — the integration lane merges clashing new entries of `docs/RELEASE-NOTES.md` itself, keeping each once (needs `unionFiles` for mycodebox in `integration.json`); any other change to the list is still returned · area: integration

- **An ambiguous answer to a suggestion list is asked back, not guessed** — "do the 4" of a list of 4 was recorded as item 4 only while a person (and the session) meant all four, so three items stayed open and the session read as needing you for an hour. Now nothing is recorded and the feed asks: reply `yes 1 2 3 4` for all or `yes 4, no 1 2 3` for item 4 only · area: suggestions

- **The manager moves to another Claude account by itself, and the owner is warned before the accounts run out** — it was excluded from rotation (a push only), so everything stalled with its account. Now a usage-limit stop, or being idle on an account at 95 %, restarts it fresh on the next account with headroom (`manager-rotation.js` + `manager-fresh.sh`); with none free the owner gets the next reset time and it restarts once one frees up. One early alert fires when all accounts together hold no more than one fresh account's week · area: manager

- **The manager starts on the active Claude account** — `scripts/manager-fresh.sh` (nightly, watchdog relaunch, context cap, manager-resume) always started it on the default account, so it stalled when that account ran out; `manager-command.js` now adds `CLAUDE_CONFIG_DIR` + `GHOSTY_CLAUDE_ACCOUNT` like cbsession, and the folder is trusted in that account's own `.claude.json` · area: manager

- **In doubt, the harness now says to ask Opus** — a `jev-ask.js stop` that Jev did not decide, and each session question in the manager's event feed, carry "in doubt: ask Opus to answer" with the command; the new `scripts/ask-opus.js` runs `claude -p --model opus` once and records the answer in `manager-asks.jsonl`. Owner-floor asks (money, credentials, customers, publishing, deleting data, physical) get no hint and are never sent. The server calls no model by itself · area: manager

- **A parked note is no longer lost on a failed send** — a note added to a message that stayed unsubmitted goes back to waiting, and a hook flag left by a killed Claude process no longer blocks notes for another agent in that pane · area: harness

- **An integration result reaches a stopped session within seconds, also when its stop was missed** — the result was typed on the session's turn-end event only; a stop that came during the restart of its own deploy was lost and the session stayed on `waiting: integration` (and red) for the 5 min timer. A sweep every 20 s now delivers a kept wake to every session that is stopped · area: sessions

- **A parked note also arrives during a long turn** — a Claude session working for an hour gets no new prompt, so an overlap warning could land after its commit; the reporter plugin now also attaches waiting notes after a tool call (at most one check a minute) · area: harness

- **The CPU placer finds the tmux server's unit itself, also caps the lane's test runs, and health-watch tells you when it is blind** — `cgroup-placer.js` read a fixed unit (`mm-manager-session.service`) while every pane lived in `ghosty-base-session.service`, so the codebox slices stayed empty for 5 days and tests ran uncapped (load 13-20 on 6 cores). It now reads the source from the tmux server's cgroup, warns when none of the panes are in it, moves the lane's test-shaped processes (the dashboard server stays) into `cb-lane.scope` (weight 400), counts `tsc` and `tesseract` as test work, and puts `ghosty` in the core slice. `scripts/test-run.js` runs 3 test files at once (Node's default was 5). `health-watch` raises `cpuslices` when CPU pressure avg300 is over 50 % and the slices are empty. Needs the root steps in `~/CODEBOX_TROUBLESHOOTING.md` (R1-R4) to take effect · area: codebox cpu

- **No more wakes just to answer `STATUS: acknowledged`** — a changed AGENTS.md, the overlap and shared-checkout guards and the lease pin notes are no longer typed into a session: each is a note delivered once with its next real turn (Claude: hidden context from the reporter plugin; other agents: added to the next message ghosty sends). A finished session was woken 3 times in 30 min, re-reading its whole context each time · area: harness

- **Suggestion follow-ups** — the reflection question goes out soon after a session finishes (not only every 5 minutes, and not held back by a moderately busy host); each `yes` starts that work at once; a session started without a prompt takes its goal from your first task; `integrate self-update` now updates the Mac Stop hook too (run it twice the first time); output of a command is no longer read as a suggestion · area: harness
- **More menu: Rules, Session log, one Usage entry** — `Rules` shows AGENTS.md, the STATUS table and the contract (read-only); `Session log` shows the selected session's stats, your prompts, its STATUS lines and the manager's events in time order; `Usage & cost` is now one entry (the compact sheet is its "classic view" button); `Alerts` is renamed `Notifications` (the bell still shows the feed); V2 tasks and Install moved under "Legacy & rarely used" · area: menu

- **A session that said `STATUS: done` no longer stays green while the reflection question waits** — the dot read working until the question was asked and answered, which could be an hour; it now reads done, goes green only while the question is really being answered, and red when suggestions need you · area: status dot

- **A `STATUS: done` line outranks the "1 shell" footer** — a session that said done while Claude's footer still listed a background shell stayed green; the shell footer is now its own signal and the done line wins, like it does over the reporter's task count · area: status dot

- **A session that writes its own task document gets the MD button** — the button was only for sessions named `taskNN`; the server now also lists the `docs/tasks/*.md` files a session wrote (read from its session file), whatever its name · area: task document

- **A UI review that does not run no longer blames your branch** — the returned request says whether the reviewer broke or could not review, and the manager is woken the first time, also for a live-page review, which used to fail silently · area: integration

- **The dock shows the effort next to the model** — under the input, `Claude  Fable 5.2 · medium`: the effort is read from the session file (Claude Code does not print it in the footer), refreshed once a minute · area: dock

- **The dock shows the model for a session with many subagents** — the model was read from the last 12 pane lines, so subagent lines under Claude's footer hid it and the label under the input showed only `Claude`; the footer line is now found in the last 40 lines · area: dock

- **The harness sees real background tasks, also after a restart** — the parked wake and the stop facts asked the reporter for a count it never returned, and a server restart forgot every session's background tasks and scheduled wakeups. Both are fixed; the count never overrules a turn that ended on `done`, `needs-owner`, `blocked` or another hand-over line · area: manager

- **A session is not done while one of its suggestions has no yes or no from you** — any listed improvement, in any turn, keeps it out of done (red "needs you", no "is done" push) until you answer each one (`yes 1 3, no 2`, `no all`), workers included; the manager and automatic answers cannot answer for you, and approved items become a new task with its own checks · area: harness

- **An accepted done is no longer woken by its time box** — a finished session that answered a notice with `STATUS: acknowledged` was told its time box had run out, because only the latest STATUS word was read. A done that passed the checks now closes that task's box, on codebox and Mac sessions · area: harness

- **The UI review runs again, and a new import in the reviewer can no longer break it** — the lane copied a fixed list of folders; once VirtualPyTest's reviewer imported a script outside it, graphical requests came back on `ModuleNotFoundError`. The export now also follows the reviewer's imports, transitively, on the product's target branch (`scripts/ui-review-closure.py`) · area: integration

- **A session that ends on `needs-owner` stays red** — Claude lists its artifact live-update monitors as background work, which made such a stop a "background wait" (green, no ask, no push). Those monitors are no longer counted, a closing hand-over STATUS outranks any background count, and the row keeps its verdict after a bare keypress or a server restart · area: manager

- **A finished task now ends with a reflection** — once a done is accepted with the goal met, the harness asks once for the task's leftovers (fix now) and for improvement suggestions (a ranked list with a recommendation, none built unasked); suggestions worth doing show as `needs-owner` (or `needs-manager` for a worker), nothing answers them automatically, and the old "implement your own proposals" push is gone. Also fixed: a session writing its goal-check reply was asked the same question again. Mac: copy the new Stop hook · area: harness

- **A browser with no saved choice opens cards as the reader** — the default was the reader on a phone only, so a desktop browser that had lost its site data (or a new one) showed the raw terminal until `Aa` was tapped; the reader is now the default everywhere, `>_` still switches to the terminal and is remembered · area: reader

- **A result the manager accepted as final is left alone** — after the manager accepted a partial review, the harness still sent a time-box wake and a "blocked lacks tried/need" check and woke the manager with new `asks` events. The manager now records the acceptance (`accept_final: true` on the decision message, or `POST /api/manager/accept-final/<session>`); the done-check, time box, stop handling and asks stay quiet until a new owner or manager task message. No failed row becomes a pass · area: harness

- **The needs-owner hold now really holds** — it listened on the `waiting` alert (a prompt on screen), but a `STATUS: needs-owner` stop reaches the owner as the manager's `asks` alert, so it never fired. `test/ui-review-wire.test.js` drives a real server with a stand-in agent pane; it fails on the old wiring · area: harness

- **A server the UI review cannot sign in to is reported as not reviewed** — the lane takes the new `partial` verdict: the request goes on and its message says "NOT fully reviewed, not a pass" · area: harness

- **A failing UI review chip on a session card is red, not green** · area: harness

- **A restart no longer loses the day's nightly UI review** — the day is stamped when the run ends, not when it starts · area: harness

- **A restart no longer blocks the review after a deploy** — a ghosty restart during `ui-review-live` left its worktree, and the resumed request answered "could not run" on its own leftover · area: harness

- **A session with a background shell after its turn reads green again** — Claude's footer `1 shell · ↓ to manage` / `1 shell still running` was not recognised as background work, so such a session showed the blue done dot · area: sessions

- **A cited screenshot no longer fails a needs-owner ask** — the hold reviews the HTML / SVG file or the branch, never the evidence frames a session names · area: harness

- **The UI review gate no longer skips in silence** — the first run through the deployed lane exported the reviewer without its script (`git ls-tree` given a folder and a file inside it lists the file only), and python's exit 2 for "cannot open" read as "not a visual change". The export now asks per path and refuses to run without the script, and a skip or pass counts only when the reviewer's own last line says it · area: harness

- **Graphical work is reviewed by ghosty before you are asked to look at it** — sessions delivered screens nobody had opened, and the owner was the first reviewer. A repo with a `uiReview` block now has the lane preview every visual change before the merge and return it with a table when a page got worse (nothing merges, deploys or asks), review the live pages after a frontend deploy (`returned_after_deploy`), and review the key pages every night; a `needs-owner` stop on something visual is held, reviewed and sent back up to 2 rounds before the owner is pushed with the verdict. The reviewer is taken from the product's main branch, so a session cannot skip, edit or grade it · area: harness

- **The reader no longer sometimes reloads in the raw boxed style** — `/api/transcript` read the Claude session id from the status cache, which many actions clear; for that moment it fell back to the wrapped tmux pane text (boxed lines, tables as plain text). It now polls first, so the session file is always used.

- **The manager is restarted fresh when its context passes 300k, not only at night** — the context reached 887k between two nightly restarts and calls over 400k were half of the manager's cost. `scripts/manager-context-cap.js` (run by the 5-min manager watchdog, no tokens) uses the nightly path (`manager-fresh.sh`: idle with no draft, `/exit`, relaunch, kickoff from the open items), never while the manager works, at most 2 a day, with a decision line in `manager-actions.jsonl` each time. Switch: `manager.json` `contextCap` (`0` = off). · area: manager
- **The daily report has a Manager cost section** — wakes, cost per wake, median and p90 context and idle share for the last 24 h against the 7-day average, with one `daily:manager-cost` finding past a threshold (`daily-checks.json` `managerCost`). Each wake now records its model calls and largest context. The section says that quality still only becomes real when the owner taps "wrong" on a bad manager action. · area: manager

- **A UI fix or feature is no longer accepted as done without a headless browser check on the deployed site; cosmetic changes need none** — the done-check classifies the merged diff (`proof-risk.js`): wording, JSX text, styles, CSS and docs are cosmetic; any logic line or a backend route change under a UI change is a fix / feature and needs a headless run, a screenshot file newer than the deploy and a deployed-host URL in the closing text, asked once, then the manager hears the second miss. Switch: manager.json `proofRisk` live | dry | off · area: done-check
- **Mockups are checked for readability before the owner sees them** — `POST /api/mockups` reads the page (`/files/<path>` or a loopback url) and refuses it (422, nothing in the feed) when a sentence has over 12 words, a text block over 140 characters, a string repeats, helper text sits on the page (hint / help / note / caption / description classes, "Note:", "This page"...), a table header has over 2 words or 18 characters, or the page has over 250 words; the posting session is sent up to 8 defect lines and re-posts. Tooltips are not counted. Switch `manager.json` `mockupLint` live (default) | dry | off (`mockup-lint.js`) · area: mockups


- **The scorecard no longer inflates the server on every refresh (cause of the slow reader opens, owner 2026-11-25)** — one scorecard load is ~2 s of CPU and adds 230 MB (7 days) to 660 MB (30 days) of heap on the server's one thread, and the Usage sheet and cards asked again every minute; the server grew to 2.6 GB resident over a few hours, and then every child process it starts (tmux, git) blocks the thread ~40 ms instead of ~6 ms. The result is now kept 5 min and served stale for up to 30 min while one background load refreshes it (`cachedScorecard`, `scorecard.js`); the first load of a window still waits · area: server
- **A resumed session no longer shows under Parked (owner 2026-11-25: cockpit)** — the "over the limit" part of Parked lists LIVE sessions to park, and it listed up to 3 more than the number over the limit, including the pinned manager and a session resumed a minute ago; it now shows only the idlest ones (as many as are over the limit), none idle under 10 min and none pinned · area: dashboard

- **Opening a session costs the server fewer tmux captures and transcript reads (owner 2026-11-25: 3 to 5 s on a click)** — the reads a click makes (`/api/reply` and `/api/transcript` fallbacks, `/api/snapshot`, the conversation tail) are shared per session for 1.5 s (`PANE_SHARE_MS`, single flight: ten clicks make one capture, a send forgets the session's copy), and every `tmux capture-pane` of the server runs at most 4 at a time (`PANE_CAPTURES`), the tick's own captures included; the poll tick itself still captures fresh (`pane-cache.js`, `server.js`). Measured on the live server (2.6 GB resident): each child process the server starts blocks its one thread for ~40 ms (fork of the big process), 7.3 s of 8.2 s of main-thread time in a profile, which is why replies stall under load · area: server

- **The X on a Parked row works** — the request went out without a JSON content-type and the server answered 400 (`content-type must be application/json`), found by probing the live route after the deploy; the button now sends `{}` as JSON · area: dashboard

- **The Parked list is compact, searchable and shows when each session last spoke (owner 2026-11-25)** — every row shows the time since its last message (no more "idle" word), the Resume button replaces it only on mouse-over (always shown on a touch screen), and a search box above the list filters the parked and over-limit rows by name (shown once the list has more than 6 rows; typing keeps its focus through the 20 s refresh), an X on each parked row clears its entry (`POST /api/sessions/<name>/forget-parked`, `parking.forget`: only the record that Resume reads goes, the conversation file stays), the Notes section is no longer shown, and a sidebar group with 0 sessions (all pinned elsewhere, like `virtualpytest-internal 0`) has no header · area: dashboard

- **Park on a Mac session removes it from the list instead of failing (owner 2026-11-25)** — a `mac:` row has no tmux pane, so Park answered "invalid session name" and the row stayed; the route now drops the row (`drop` in `remote-stops.js`; it comes back only if that Mac posts again) and the dashboard also removes any row the server cannot park ("no such session" / "invalid session name") with a "removed from the list" toast · area: dashboard

- **The top strip hides NEEDS YOU when nothing needs you** — on a wide screen the block with "none" is no longer shown (as for an idle DEPLOY); the blocks that remain share the row, LEASES taking what is left (`.alertrow` in `public/style.css`; phones unchanged) · area: ui

- **A session that says `STATUS: done` is no longer green because of background tasks the reporter still counts** — the closing-line rule that already covered needs-owner / needs-manager / blocked / failed now covers `done` as well, so the reporter's background count and the state-derived `background_wait` stall no longer turn it back to working (owner 2026-11-24: lol-first-waves-opus, 3 counted tasks, green after its done line); real process signals (pane child, script) still show working · area: dashboard
- **The card header drops the "n / N" counter and gets a text-size button and the fullscreen icon (owner 2026-11-24)** — one button shows S, M or L and cycles M, L, S, M (M is the default font, L is 2 above, S is 2 below; stored like the old size, so the top-bar A− / A+ keep working and the letter follows them); the fullscreen icon is now shown in the desktop card header too (`.fsz`, `.open`, `cycleSize` in `public/app.js`) · area: dashboard
- **The top strip hides an idle DEPLOY block and sizes NEEDS YOU to its chips** — on a wide screen DEPLOY shows only while a deploy runs or waits, NEEDS YOU is as wide as its chips (at most 45%) and LEASES takes all the rest, so lease chips are no longer cut off · area: ui

- **The health watchdog stops re-investigating the same finding every 5 min (incident 2026-11-24)** — disk sat at its 85 % limit, so every tick ran the full INVESTIGATE (du walks, process tables, worktree scan): 48 s CPU per tick, 396 reports, load 13-14 on 6 cores. A tripped check unchanged since the last investigation (same key, not worse by more than 1 point / 10 %, no manager wake due) now skips it for 30 min with one log line; worse, new, `--force` or 30 min elapsed investigates. The du / ps / journalctl / docker reads run under `nice -n 19 ionice -c3`, the unit gets `CPUWeight=20` + `IOSchedulingClass=idle` (optional, owner-run: `sudo cp <repo unit, with <user> and path filled in> /etc/systemd/system/ghosty-health-watch.service && sudo systemctl daemon-reload`; measured live 2026-11-24: 48 s CPU per tick before, skipped ticks under the logging threshold, one 49 s investigation per 30 min after), reports older than 7 days stay pruned (`investigateDecision`, `scripts/health-watch.js`) · area: health watch

- **The Platforms sheet is wider and every host or device is on one line (owner 2026-11-24)** — the sheet was 560 px wide and a failed host wrapped "last deploy failed" under its version (two lines per device). On a window 700 px or wider it is now up to 1040 px and the LIVE rows do not wrap (the name is shortened with an ellipsis if it must be); IN USE rows keep their VPT-lock sub-line, and a phone keeps the old wrapping (`.sheet.platforms` in `public/style.css`) · area: dashboard

- **Resizing the window no longer flashes the terminal (owner 2026-11-24)** — every frame of a window drag re-fitted the font, resized xterm and cleared and rewrote the whole screen, and the status tick did the same mid-drag: about 25 full repaints in a 5 s drag, with the text size jumping between steps. The first size event of a drag now lays out at once, then the terminal keeps its last layout until the size has been quiet for 0.4 s and lays out once; the resize request to the tmux window waits 0.7 s after the last layout (fewer reflows of the agent's screen). Measured headless on a live card with the resize request mocked: DOM changes during a 5.8 s drag 8855 → 2066 (idle baseline about 700 per 5.6 s) (`settled`, `dragging` and `layoutTerm` in `public/app.js`) · area: dashboard

- **The manager can no longer leave work with no visible owner unnoticed (2026-11-24)** — an Opus review of vpt-monitor-subtitle ran as a hidden Agent subagent of the manager, its findings went to an unrelated session and nobody fixed it for hours. The manual (TASK-44-MANAGER §5, VirtualPyTest repo branch `task44-ai-manager`, pushed) and the fresh-start kickoff now say: subagents are for read-only lookups; work that changes something is a named `cbsession` in the same turn, and the owner is told its name. `harness-health-check.js` scans the manager's transcripts for Agent calls whose result says recommend / propose / fix with no `cbsession` start in the same turn, prints `hidden-agent-work: N` in its table and raises one daily finding (the daily-checks push) naming them, with a test on a fixture transcript. The live manager picks the manual and kickoff up at its next nightly fresh start · area: manager harness

- **The night reads a tile's live layer again before it calls a live channel black (2026-11-24)** — the live layer is judged over a 30 s window, and a dark scene can outlast it: `vpt-nipogi/DEVICE13` read black at 05:48 on 2026-11-24 (snapshot 0, live layer 16, source 151) while the browser played the channel bright 4 min later, so the night blamed the host's capture for a channel that plays. It now reads the tile once more (`RTSP_TILE_RECHECK_SECONDS`, 120 s) before it blames the capture side: a tile that plays then is written as the note it is ("the tile's snapshot was dark but the live video plays"), and one that is still dark says so in the row. Only the tile's live layer is read again: the pool, the devices and the config are untouched (`scripts/agent/rtsp_check.py` `tile_base`, `scripts/agent/rtsp_replace.py` `recheck_tile_live`, with a test) · area: rtsp nightly

- **Catch-up vs device leases pinned, bug-ec1e2d3b closed as not a bug (2026-11-24)** — the 08:10Z catch-ups on vpt-nipogi / vpt-mf1 started in a gap: the lease journal shows no device lease live on either host during the restart (device50 released 08:00:07, next claim 08:24:10; device3 released 08:02:35, next 08:27:19). A regression test (`test/lease-service.test.js`) now fixes the rule: a strict catch-up is refused under a device lease, and once running it holds the host so device claims wait; `docs/LEASE-RULES.md` states it · area: lease service

- **A session that asked the owner something no longer shows green (owner 2026-11-23)** — `task250-small-model` ended on `STATUS: needs-owner: …` but stayed green (working) because the reporter still counted one background task and the stall classifier said `background_wait`. A closing `needs-owner`, `needs-manager`, `blocked` or `failed` line now outranks those two signals; a real process in the pane (background marker, script child) still shows working (`public/state.js` `isLoopWaiting`) · area: dashboard

- **Manager and integration-lane messages are gray, not owner-blue (owner 2026-11-23)** — a prompt starting "Manager:" or "Integration int-<id>" is recognised as the AI side's even when its send was not logged, so the reader shows it gray with its label instead of as the owner's (`prompt-sig.js` `aiSenderOf`) · area: dashboard

- **The dashboard server no longer stalls on the scorecard (owner 2026-11-23)** — every scorecard load re-read and parsed the whole 190 MB usage ledger and 40 MB stall log on the server's main thread (profile: about 60 % of its time, event-loop stalls of 1.2 s), which delayed every other answer (reply, transcript, status). It now streams the files and parses only the window (days + 8), and concurrent loads share one (`readJsonl` `since`, `cachedScorecard` in `scorecard.js`); same numbers, longest event-loop stall 1188 ms → 16 ms · area: dashboard

- **A parked session leaves the list at once (owner 2026-11-23)** — after Park the session stayed listed until a status frame removed it (slow over a relayed link), and a second Park showed "Can't park …: no such session". The dashboard now drops the session as soon as the park succeeds or the server says it is not running, with the toast "is not running (already parked)" (`parkSession` in `public/app.js`) · area: dashboard

- **A stalled request no longer leaves the reader on "no reply yet" (owner 2026-11-23)** — over a relayed link a `/api/reply` or `/api/transcript` request could hang with no error; the reader kept `busy` set, showed "no reply yet" and never asked again. Both requests now have a deadline (8 s and 30 s, `getJson` in `public/app.js`), a failure retries on the next tick, and the empty reader says "loading…" or "could not load — retrying…" instead of "no reply yet" while the answer is outstanding · area: dashboard

- **A session opens on its newest text first (owner 2026-11-23)** — the reader fetched a session's whole conversation (up to 200 KB) when a card opened, which took 10+ s over a relayed link. `GET /api/transcript/<s>?max=N` now returns about the newest N characters (`partial: true` when older text exists) and the reader asks for the newest 40 000 first; older text loads when you scroll near the top or press "↑ older conversation", with the scroll position held. Fullscreen sessions (local scroll) and "earlier conversation" still load everything; answers apply in the order asked, so a late refresh cannot replace the older text; "last reply only" now repaints at once when pressed mid-scroll (`conversation.js` `tailChars`, `public/app.js` `loadTranscript`, `loadOlderConversation`) · area: dashboard

- **Pages and answers are gzipped, so a session opens fast over a slow link (owner 2026-11-23)** — selecting a session showed an empty reader for 10+ s from a Mac that reaches the codebox through a Tailscale relay (~20 KB/s): the reader fetches the whole conversation (up to 205 KB of JSON) and the shell files (`app.js` 357 KB, `style.css` 207 KB), and the server sent all of it uncompressed. JSON answers over 1 KB and the text files in `public/` are now gzipped when the browser accepts it (a conversation is 4 times smaller, `app.js` 3.3 times; compressed static files are cached per file version) (`gzip-send.js`, `json()` and `serveStatic()` in `server.js`) · area: dashboard

- **A session that said STATUS: done shows blue, not green (owner 2026-11-23)** — a finished turn with a reporter count of background tasks or crons was shown as working (green); `task250-small-model` stayed green for 33 minutes after `STATUS: done` because the reporter still counted one task while its claude process had no child at all. An explicit `STATUS: done` closing line now wins over that count (our status rules: done = nothing of the session's is running); a pane background footer, a script child, a `STATUS: waiting` / `running` line or a guessed done without a STATUS line still read as working (`public/state.js` `saidDone`) · area: dashboard

- **Attaching and creating work over a slow or relayed link (owner 2026-11-23)** — from a Mac reaching the codebox through a Tailscale relay (no direct path: 20 KB/s, a 60 KB picture timed out at 30 s) the new-session dialog stayed on "creating…" although the session existed, and attached pictures timed out. Now: a picture over 250 KB is shrunk before it goes (max 1600 px, PNG or JPEG, only when clearly smaller), the upload time allowed grows with the file (30 s to 180 s), "create" waits for a running upload, and when the create answer does not arrive in 20 s the dialog asks whether the session exists and carries on (`public/upload.js` `shrinkImage`, `uploadTimeoutMs`; `public/app.js` `openNewSession`) · area: dashboard

- **Upload debugging from the Mac (owner 2026-11-23)** — every `POST /api/upload` is now logged (`<state>/uploads.jsonl`: browser and system, file name, type sent, size, time, status and the reason: refused type such as HEIC, too big, empty, or the browser dropped the connection), a refusal names the type it got, and a browser whose upload failed for good reports it (`POST /api/upload-report`; a request that never arrived is queued and sent on the next page load). `/upload-debug.html` shows the browser's network facts, uploads a generated test image (100 KB, 3 MB, 12 MB) or a real file with timing, lists the log and copies it for the agent; `GET /api/upload-log` (`upload-log.js`, `public/upload.js` `reportUploadFailure`) · area: dashboard

- **New session: leave the name empty and the prompt names it (owner 2026-11-23)** — type a first message and the name field stays empty ("named from your prompt"); on create one Haiku call (`POST /api/new-session/name`, about 6 s, no session file kept) returns a 2 to 4 word kebab-case name, falling back to the prompt's first meaningful words, then to the project name; a name you type wins and a taken one gets `-2`. The prompt box is 5 lines in a smaller font (`new-session.js` `cleanAiName`, `nameFromWords`) · area: dashboard

- **Commands group and fold in the reader when the session file is not found (owner 2026-11-23)** — with no session file the reader falls back to the pane, which writes tool lines as `Bash(cd …` (often cut before the closing paren); only the `Bash cd …` form of the session file was grouped, so each command stood alone. Both forms are now one collapsed group per run of consecutive commands (`public/tool-lines.js`) · area: dashboard

- **Context summaries and long AI messages fold in the reader (owner 2026-11-23)** — Claude Code's "This session is being continued from a previous conversation…" summary was shown blue, as if the owner had typed it. It is now an AI prompt (gray, "AI · context summary"), and any AI prompt over 4 lines or 400 characters (summary, manager message, check) starts folded to its first line; a click opens it and the reader keeps it open across repaints (`public/prompt-sig.js` `foldsPrompt`) · area: dashboard

- **Web links in the reader open on a tap (owner 2026-11-23)** — the phone app shows the reader, and a plain `https://…` URL in an answer was plain text there (only the terminal linked it). URLs in the reader are now links that open in a new tab; sentence punctuation stays outside the link and a path inside a URL is not also a file link (`public/file-links.js` `linkUrls`) · area: dashboard

- **Attaching .md and .txt files from a Mac works (owner 2026-11-23)** — a Mac browser often gives a .md / .txt no type, so the upload went out as `application/octet-stream` and was refused, and .txt was refused outright. The attach button, drop, paste and the new-session dialog now take images and text files (.md, .txt, .csv, .json, .yaml, .log) by extension, and the saved copy keeps its name (`<time>-<id>-ai_bot_story_ep01_final_script.md`), so the agent sees what it is (`upload-kind.js`, `public/upload.js` `uploadType`) · area: dashboard

- **Files an agent names open in a side panel (owner 2026-11-23)** — like Cursor / Claude Code: a path in the reader (`docs/X.md`, `server.js:120`, `INVENTORY.md`) or the terminal opens a panel on the right (full screen on a phone) with the file: markdown rendered, code with line numbers and the named lines marked. Buttons: copy the content, copy the path, full screen, open in a new tab (`/view.html`), close (Esc / back). Links inside the file open beside it. `GET /api/file` (`file-view.js`) serves text files only, at most 1 MB, under home or the scratchpads, never a dot folder (except Claude skills, agents, memory and CLAUDE.md), a binary or a secret-looking name · area: dashboard

- **Picture, video and page paths are clickable in the terminal too (owner 2026-11-23)** — on the phone the card shows the terminal, where only URLs were links, so `[file] out/ep01.mp4` could not be opened. A picture / video / page / PDF path in the terminal now opens in a new tab, and the reader also shows relative paths (`out/a.png`) inline. A relative path is looked up in the session's folder by `/files-in/<session>/<path>` (`findInFolder`: `<cwd>/<path>`, else a bounded search; dot folders skipped), which redirects to the checked `/files/` route · area: dashboard

- **Fingerprint gate reads the real retest report verdict (owner 2026-11-22)** — the lane required **PASS** on the first non-empty line, but `fingerprint_retest.py` reports start with a title (or frontmatter) and carry the verdict on line 3, so a passing retest was returned. The verdict is now the first line within the first 15 lines containing **PASS** or **FAIL**; FAIL first or none still blocks · area: integration lane

- **Park / move on the owner's word kills the session's own running work (owner 2026-11-22)** — the dashboard Park button, the account switch and `claude-account move` used to answer "Can't park …: busy, background job, running child process". They now end the turn, stop only the descendants of that session's Claude pane (SIGTERM, SIGKILL after 4 s) and park / resume anyway; the toast and CLI name the killed pids and the leases still held (not released). `--safe` and the automatic limit swap keep the refusal · area: sessions

- **Fingerprint algorithm merge gate (owner 2026-11-22)** — in the virtualpytest lane a change to the paths listed in `scripts/review/fingerprint_algorithm_paths.txt` is returned unless a manager approved it (`--approved-by manager`) and a no-regression retest report is in the diff (`docs/agent/navigation/retest-reports/`) or named in `--note`; docs in those folders pass · area: integration lane

- **Owner-ask auto-resolve reads the STATUS word only (bug-71b3ff6a)** — a stop with no STATUS line (plain text, classified `done`) no longer resolves the session's owner asks; only an explicit done / running / waiting STATUS does, pinned by a stall test · area: manager

- **An owner ask also resolves when its session's branch is merged (bug-71b3ff6a, second trigger)** — a merged / deployed integration request of the session closes its older open owner asks (`reason: ... its branch <b> was merged`), so an item the session already acted on is never listed again · area: manager

- **A stale owner item resolves itself (bug-71b3ff6a)** — the owner answers in the session pane and nothing told the ledger, so asks stayed "waiting for you" for hours after the session built, merged and closed. A later stop whose STATUS is done / running / waiting (not on the owner) now appends `state: resolved` (reason, at, `via: session-moved-on`) to `manager-owner-asks.jsonl`; the open view, `manager-status-scan.sh` and the stale list drop it · area: manager

- **Pictures and HTML mockups open from the reader, on any device** — a file an agent sent (SendUserFile) or a picture / page path it wrote showed as a bare name, and the file sat on codebox. The reader now shows pictures inline (click: full size in a new tab) and gives pages, PDFs and videos an "open ↗" link; the dashboard serves them at `/files/<path>` (media types only, home folder and scratchpads only, no dot folder except uploads, HTML sandboxed). Shell cache `ghosty-shell-v181` · area: dashboard

- **Pasted check messages show as the AI's, not yours** — the session file stores a long prompt as `<pasted_content id="…">…`, so the start of the text never matched the logged send and the done check's "Status check:" messages showed in the owner's blue. The sender match now reads the text inside the wrapper, and "Status check:" joins the known check phrases · area: dashboard

- **Goal check reads a "Goal:" line that starts with a short word** — the restatement check needed the first word after `Goal:` to have 3+ characters, so "Goal: in read mode, …" was rejected as "lacks a restatement of the goal" twice. It now needs three words after `Goal:` ("goal: achieved" still does not count) · area: harness

- **One click back to your last request in the reader** — reading a long session meant scrolling up to find what you last asked. The reader's jump buttons now have a person button between ⤒ and ⤓: it puts your latest request at the top of the reader and flashes it; each further click goes to the request before it. Reader only; a reader showing the last reply only loads the whole conversation first. Shell cache `ghosty-shell-v179` · area: dashboard

- **Tool calls fold away in the reader** — each tool call was its own code line, so a working session's reader was mostly `Bash ...` / `Read ...` lines. Consecutive calls are now one group, collapsed by default ("▸ 5 commands · Bash ×3, Read, Write"); a click opens it and it stays open while the reader repaints. Checked on a live session: 47 loose lines became 8 groups. Shell cache `ghosty-shell-v178` · area: dashboard

- **Tables show as tables in the reader, and a grid card never cuts the session name** — the reader now reads the session file, where tables are Markdown (`| a | b |`), and only drew the box-drawing tables of the pane: each row showed as raw text. Pipe tables now render like the others (25 of 25 in a checked session). In a grid of several cards the name is no longer capped at 60% of the header, and the project / branch chip is hidden whenever the name or the chip itself would be cut (`fitProj`, measured on each sync and resize). Shell cache `ghosty-shell-v177` · area: dashboard

- **Smooth scroll: scrolling a fullscreen session's terminal up now glides** — every scroll step of a Claude Code fullscreen terminal was a request to the server and a redraw by the app, so the text moved a round trip late and in whole rows (measured: 3 moves a second at 300 ms, a flick of 252 px landing in one jump). With "Smooth scroll" on (default), scrolling up shows the conversation in that card and scrolls it locally (every pixel, momentum, a real scrollbar, no request), and reaching the bottom returns to the live screen; it is per card and never saved, so the `>_` choice and reloads are unchanged. Switch: More menu "Smooth scroll: on/off" on a phone, the text popover on desktop. Options, numbers and why the others lose: `docs/SCROLL-DESIGN.md` · area: dashboard

- **The goal and done checks show as `AI · check`, not as you** — the dashboard's own checks (goal / done check, rules watch, overlap and checkout guards, bug drain) typed into a session without logging the send, so the reader showed them as your messages. They now go through one logged send (`harnessSend`, actor `harness`); older ones are recognised by their opening phrase ("Goal check:", "Done check:") · area: dashboard

- **Your own messages stand apart from the AI's, and the reader shows the whole conversation** — the manager, the checks (goal / done check) and the integration lane type into a session like you do, so their prompts looked like yours. The server now keeps, per session, the recent prompts the AI side sent (`GET /api/senders/<session>`, from the send log; seeded from `stalls.jsonl` at start): in the reader your prompts are blue and the AI's stay gray with their sender (`AI · manager`, `AI · check`, `AI · integration lane`); in the terminal your past prompts turn blue too. The reader of a non-fullscreen Claude session now loads the whole conversation from the session file, like a fullscreen one (it showed only the last reply, cut from the wrapped pane, where a wrapped line read as a code block). The account label is gone from every card header (it is in the agent badge's tooltip). Shell cache `ghosty-shell-v175` · area: dashboard

- **Leaner card headers in a grid of several cards** — the ⚡ reporter mark, the Claude account label, the priority chip and the purple worktree fork are hidden when the grid shows 2 or more cards; the branch stays. The account is now in the agent badge's tooltip (`account: ...`). The one-session view and the open card keep everything. Shell cache `ghosty-shell-v174` so open tabs reload · area: dashboard

- **A message ending in a screenshot path is sent, not left in the prompt** — an uploaded screenshot is sent as `@<path>` at the end of the text, which opens Claude Code's file suggestion list; the dashboard's Enter only picked the suggestion, so the text stayed in the prompt. The send check did not catch it: it read the list's `❯ /path` row as the prompt, saw no trace of the message, and counted it as sent. Now a trailing `@path` gets a space (the list does not open, one Enter sends; probed on Claude Code 2.1.330), and the prompt parser skips the suggestion row, so the Enter retry works if a list opens anyway · area: dashboard

- **A channel that failed once and played on the confirming re-probe reads `flaky`, not a down stream** — a TV channel can blink: the night counted it as "down" while its own re-probe proved it plays, so the "N down" number included streams that were fine. Such a row is now `flaky` (it plays) and the summary leaves it out of "down" · area: rtsp-nightly
- **The nightly says what is down instead of counting every device without a source** — a device whose `DEVICE_VIDEO` is empty has no stream to repair (it is reported, never changed), and a YouTube device (its source lives in `DEVICE_YOUTUBE_URL`, not `DEVICE_VIDEO`) was read as a down stream every night while its tile played: the night of 2026-11-22 reported "8 down" when nothing was broken, which reads like 8 broken streams. The summary now reads "N streams, X down, Y without a source, Z not managed", the report carries the same split in a `summary` block, and the exit code follows it (0 when no stream is down) · area: rtsp-nightly

- **The goal check no longer re-asks a reply it already accepted** — the server can re-stamp when a finished turn ended (`doneAt`), and the gate took the later stamp for a new done turn, so an accepted reply was asked the goal question again about 10 min later, without limit (asks are not bounces). The gate now also remembers the accepted closing text (whitespace-normalized): the same text is the same turn · area: done-check

- **The manager no longer re-queues a branch the lane just answered "already in main"** — a session whose closing line named a branch that was not its own (it waited on that request) got the same integration queued under its name every ~75 s, each ending "nothing new"; the merge hand-off now skips a branch with an already-merged request in the last 30 min and logs `merge_handoff_skipped` · area: manager

- **`manager-fresh.sh --now` brings back a manager whose tmux session is gone** — it stopped with "no manager session" when the `manager` session itself was missing (not only its claude process), so a restart needed a hand `cbsession` launch; `--now` now creates the session in the manager worktree (`MANAGER_DIR`, default `~/ghosty-sessions-manager`, else `~/ghosty-sessions`), then launches and sends the kickoff. Without `--now` it still stops · area: manager

- **Open dashboards pick up new looks at once, and the reader matches the terminal** — the service worker's cache name was not bumped by the recent dashboard changes, so an open tab or the installed app kept the old stylesheet (no scrollbar, the old sans-serif reader) until a hand reload; it is `ghosty-shell-v173` now, so open tabs reload. The reader's text column now starts and ends where the terminal's does, your messages look as in the terminal (`❯` and a gray background behind the text), and messages you send while the agent works (stored as queued commands) show as yours. The conversation is read backwards from the session file, skipping tool output unparsed, so a long session shows its whole recent conversation (a 23 MB file: 107 k characters in 89 ms; the 3 MB tail had held 2 k) · area: dashboard

- **The card shows only the conversation: Claude Code's diff side panel is cut off, and your messages are bubbles as in the Claude app** — a session where `/diff` was opened draws a diff panel in the right third of a wide pane ("/diff to close", "No changes this session"); the Claude app never shows it, and on the dashboard it took reading space. Each row of the panel is now cut at its border column (`stripDiffPanel`, pane-hints.js). In the reader, your messages are right-aligned gray bubbles, the AI's answers plain text on the left · area: dashboard

- **The resize-hint box is really gone** — Claude Code draws its close mark as ✕ (U+2715), not ×, so the box's top border was never matched and stayed above the prompt; both marks are matched now (test built from the captured pane) · area: dashboard

- **Your messages stand out in the reader, and the resize-hint box no longer leaves a hole above the prompt** — in the conversation view each owner message is an orange-barred, tinted block labelled "You", so it is not mistaken for the AI's answer (harness notices such as `<task-notification>` are no longer shown as yours). The reader now uses the terminal's actual text size and line spacing (the terminal shrinks its font to fit the pane; the reader stayed bigger), at least 11 px. Claude Code's "Resize your terminal…" box is removed whole (its wrapped top border, the wrapped hint, or the bordered box with its × alone), and the rows it took go to the top of the screen instead of sitting empty between the text and the prompt · area: dashboard

- **A gray scrollbar that follows the scroll, and a reader in the terminal's style** — the thumb is solid gray (at least 40 px) on a visible track; on a fullscreen terminal it moves with every wheel / touch step (an estimate over the conversation's length, reset when Claude Code leaves its "Jump to bottom" / "new messages (ctrl+End)" hint) and ⤓ sends ctrl+End, Claude Code's own jump to the bottom. The reader uses the terminal's font, size and colours, with the owner's prompts as a highlighted `>` block and Claude Code's progress lines marked `· summary`, as in the terminal · area: dashboard

- **The reader shows the progress lines the terminal shows** — Claude Code prints its short progress updates in the terminal (marked "· summary"); they are stored as "updates" thinking in the session file and the reader skipped them, so the two views of a fullscreen session differed. The reader now shows them in italics; other thinking stays hidden, as in the terminal · area: dashboard

- **A card no longer switches between reader and terminal by itself** — scrolling a fullscreen session's terminal switched the card to the reader without saving it, so the next reload (every deploy) flipped it back to the terminal: views changed under the owner. Now only the `>_` button changes the view; a fullscreen terminal scrolls the live screen, the reader scrolls the conversation locally, and an open reader showing the whole conversation reloads it every 5 s so it keeps up with a working agent (it lagged a turn behind the screen) · area: dashboard

- **The jump arrows no longer cover the scrollbar thumb on a phone** — on narrow screens the ⤒ ⤓ buttons sit 22 px from the card's edge, left of the 12 px scrollbar · area: dashboard

- **The card's scrollbar is a visible bar with a moving thumb at the card's right edge** — the first bar was an empty faint track inside the text column for fullscreen sessions and nothing moved. Now one bar per card sits at the card's right edge, a bright thumb (at least 28 px) on a visible track that follows the reader, a terminal with scrollback, or a fullscreen terminal (there the thumb is an estimate: the app's position cannot be read, so it is at the bottom unless Claude Code shows "Jump to bottom"; the first scroll opens the reader, whose thumb is real). Drag the thumb or tap the track to jump. A fullscreen session's conversation is preloaded so the first scroll is instant · area: dashboard

- **The "Resize your terminal to at least 110 columns" box is hidden on the cards** — Claude Code prints that hint in its own pane when the card is narrow; the dashboard now blanks the three lines of the box before painting, so it no longer sits above the prompt · area: dashboard

- **The server records its own event-loop lag** — on 2026-11-20 the page's API calls hung for 15 s while curl answered in 4 ms and nothing recorded whether the loop stalled (the 13:10 stall stays unexplained, not reproducible). A 100 ms timer now measures how late it fires: the 20 worst lags with timestamps are in `GET /api/health` (`eventLoop`), and every lag of 500 ms or more is one line in `<state>/event-loop-lag.jsonl` (`event-loop-lag.js`). Open for the owner, no blocker: look at the new always-on scrollbar of the card and the reader on a real phone · area: server

- **A fullscreen session is recognised when its card opens** — the deeper capture sent on opening a card carried no `alt` flag, so the card saw the session as having scrollback a moment after the first snapshot and the wheel did nothing (lol-first-waves-opus); the flag now travels with it · area: dashboard

- **A fullscreen session scrolls locally: its conversation is loaded into the card** — scrolling a Claude Code fullscreen session (alternate screen, no tmux scrollback) used a server request per step and felt sticky; now the first scroll opens the card's reader, which holds the whole conversation read from Claude's own session file (the newest ~3 MB; `GET /api/transcript/<session>` now answers from it, `conversation.js`) and scrolls in the browser with no request. The live screen is one tap away (`>_`) · area: dashboard

- **The reader's scrollbar is always on in Chrome and on phones** — `scrollbar-width` / `scrollbar-color` on the reader beat the `::-webkit-scrollbar` rules and brought back the overlay bar that hides when idle; only the 12 px `::-webkit-scrollbar` bar is left, so it stays visible · area: dashboard

- **The whole dashboard uses the Claude Code app's dark look** — the page and the terminal card are near-black (`#191919`, the sidebar and panels `#1f1f1f`) with `#e6e6e6` terminal text, not only the reader view (`Aa`); the browser theme colour follows · area: dashboard

- **The phone list shows every session in one line** — on a phone the NEEDS YOU, DEPLOY and LEASES strips and the repo line under each name are gone, so the list gets the height and a session is one row (the red dot, the "N need you" button and the lease and platform buttons still carry that information) · area: dashboard

- **Scrolling a session card is fluid, and every card shows a scrollbar** — a fullscreen Claude Code pane now gets real wheel notches (a line each, batched while a request is in flight; the server answers as soon as the app redrew and pushes the pane at once instead of on the next 1 s tick), a finger drag no longer freezes the repaint until it lifts, a scrolled-up reader is no longer yanked back by the 1 Hz repaint (only new history lines are appended, no 11 000 px jump), and wheel notches glide (`smoothScrollDuration`). Every card has a visible 10 px scrollbar in the right gutter (xterm's own bar painted over the last columns): a draggable thumb for panes with scrollback, the track only for the alternate screen, where the app's length is unknown; the reader's bar is always on too · area: dashboard

- **The phone list shows the session name first** — a list row on a phone no longer carries the struck-through account label, the model text, the reporter bolt or the activity line, which wrapped the row and cut the name to "man…"; the name now takes the width · area: dashboard

- **No pills in the left session list** — the held / paused / ready / Remote Control chips no longer sit in a row of the left list (they pushed the agent badge and the time onto a second line); the session card and its header still show them · area: dashboard

- **Sessions in the alternate screen scroll again** — a Claude Code session in fullscreen mode (lol-first-waves and others) runs in tmux's alternate screen, which keeps no scrollback (`history_size` 0), so the card had nothing to scroll: the wheel, a touch drag and the ⤒ ⤓ buttons did nothing. The snapshot now carries `alt`, and for such a pane the card sends the wheel, touch drag and jump buttons to the app as PageUp / PageDown through the new `POST /api/scroll/<session>` (`alt-scroll.js`); panes with scrollback scroll as before · area: dashboard

- **The reader looks like the Claude Code app, and a Mac session opens in it** — the reader (the `Aa` view) now uses the app's reading style: 15 px sans text in `#efefef` on a `#191919` page, in a 730 px centred column. A `mac:` session has no terminal, so its card is always the reader and `GET /api/reply/mac:<name>` returns the text of its last stop · area: dashboard

- **A Mac session's card is no longer blank** — a `mac:` session has no tmux pane, so its terminal card showed nothing at all; the card (and `GET /api/pane/mac:<name>`) now shows where the session runs (machine, project, folder, Remote Control link) and the text of its last stop, and follows each new stop · area: dashboard

- **The docked session list gives the name more of the row** — the agent column is 62 px (was 92) and the time column 38 px (was 46), and the empty priority slot no longer takes a gap, so the name keeps about 40 px more before it is cut · area: dashboard

- **The left session list gives its width to the name** — the priority badge and the reporter bolt are gone from each row of the left list (the priority is still set on the card and the header), so a long session name is cut later · area: dashboard

- **The nightly RTSP session shows under virtualpytest** — the dashboard groups a session by the git repo of its folder, and the nightly started in a mycodebox worktree, so a VirtualPyTest stream check sat under MYCODEBOX. `run.sh` now starts it from a `~/virtualpytest` worktree and the prompt reads and runs the tool by its absolute `~/ghosty-sessions` path · area: rtsp-nightly

- **A session started by cbsession now runs on the active Claude account** — the account rotation only reached the dashboard's create and resume paths, so every session started by `cbsession` (the manager's worker sessions) ran on the default account and burned its quota while the other seats sat idle: the team seats' rate files had not been written for two weeks although one of them was the active account. `cbsession` reads the active account from `claude-accounts.json` and exports the same `CLAUDE_CONFIG_DIR` and `GHOSTY_CLAUDE_ACCOUNT` as the dashboard (bug-6434d8a9) · area: claude-accounts

- **The history of a session loads in the dashboard again** — the pane endpoint refused fewer lines than the server's own pane depth (2000 on this host), so the dashboard's first request (1000 lines) answered 400 and the history of a session never loaded; the floor is now the 1000 lines the dashboard asks for (bug-4f9afc93) · area: server

- **A swapped session is not swapped again, and the owner hears it when every account is used up** — the first live swap (2026-11-19) moved the session to the next account and then moved it once more: the resumed pane replays the whole conversation, so the old "You've hit your weekly limit" sat in the tail again, the tick read it as a new stop, marked the fresh account used up and left the session with no account at all. A limit stop now counts only when it is the agent's last output, so the replay is not a stop; and the notice to the owner ("every Claude account is used up") was never delivered because the push feed item is not a promise and the `.catch()` on it threw instead · area: claude-accounts

- Merge evaluation no longer blocks a branch that deletes or edits prose docs named after credentials or sudoers, and scans only added lines, so a 670-file deletion is readable · area: merge-policy

- **A session stopped on "You've hit your weekly limit" is now seen, so the account is marked and the session is moved** — the limit-stop regex of the Claude account rotation only knew "you've hit your limit", while Claude Code 2.x prints "You've hit your weekly limit · resets Nov 21, 2pm (UTC)": the stop was invisible, no account was marked used up and no session was swapped, so sessions sat on the weekly limit for days (the `marks` stayed empty). The words naming the window or the model ("weekly", "usage", "Opus", "5-hour") are now part of the stop; the same wording is read in the card's limit note and in the usage-limit resume of the agent ("You've hit your usage limit"), which names its pool the same way · area: claude-accounts

- **The nightly checks the title the app shows for a device it renamed** — the app's device list comes from the host's heartbeat (the host reports its devices with their names every 30 s), so a device renamed in the host config shows under its new name only once the host has reported it: the night of 2026-11-19 repaired `vpt-nipogi/DEVICE7` and the app kept the old channel title for it, which was filed as an idea (bug-ee21b77c). The night now reads the title the app shows for the device it renamed and says so in the row ("the app shows the new title …" / "the app still shows the title …"), with `app_title` in the report and a `verify` event (`title_updated` / `title_stale`) in the journal · area: rtsp-nightly

- **The nightly reads its own flags, and a dry run cannot overwrite the day's live report** — `rtsp_replace.py` looked only for `--mode` and `--apply` and ignored every other flag, so `--help` started a full dry pass of the night; that pass then wrote the day's `report-<date>.json` with an empty one, and the live report of 2026-11-19 was gone (the night had to run a second time to write it again). The script now parses its flags (`--help` prints the usage and exits, an unknown flag is an error and nothing runs), and a dry run writes `report-<date>-dry.json` beside the day's live report instead of replacing it · area: rtsp-nightly

- **Quota alerts under 95% and refused self-approvals no longer wake the manager alone** — both are deferred like disk alerts (they ride with the next real event); the wake replay now counts deferred events as delivered later, not lost. Replay of 2026-11-11: 410 to 347 wakes, 72.9% to 71.2% no-op, 0 lost actions · area: manager

- **The dashboard answers to the names of this box only** — a browser request whose `Host` is not an IP address, `localhost`, a single-label name, a `*.ts.net` name, this machine's hostname, the host of `PUBLIC_URL` or a name in `GHOSTY_ALLOWED_HOSTS` gets `421` before routing (`host-allow.js`); token clients are not affected. The same-origin rule of the dashboard only means something under a name of the box · area: server

- **Approve and deny follow the calling session; a deploy request is pre-approved only by trusted clients** — a credential-less dashboard-style request from a process inside a tmux pane is that session and may create or cancel V2 tasks but not approve or deny; the `approved` field of a lease deploy request counts only for an owner client, the runner client or a `DEPLOY_AUTO_APPROVE_CLIENTS` client · area: integration-lane

- **A merge approval counts for the session that sends it and for the commit that was shown** — `--approved-by` on the reporter token is honoured when the request comes from a manager session's own pane (the lane reads which tmux session the connection belongs to), and it covers the commit the manager item showed: if the branch moved since, the request comes back for approval with the new diff instead of merging · area: integration

- **A remote bug client acts under its own name, and V2 check ids are plain names** — a report or fix claim sent with a client token is recorded as `mac-<client>` (or `<session>@mac-<client>`), never as a session of this box, and an acceptance check id must match `[A-Za-z0-9][A-Za-z0-9._-]{0,63}` so the verifier's log files always stay in the task's artifact folder · area: api

- **The migration floor reads every ALTER TABLE action, and a login from a header is a claim** — the lane now classifies each action of an `ALTER TABLE` on its own (an unknown action means not additive) and treats a file that creates a function and calls it while applying (`CREATE TABLE ... AS`, a view, a column `DEFAULT`, an index or `CHECK` expression) as not additive. A lease owner action whose login comes from a request header is journalled as `claimed:<login>` instead of `owner:<login>`; who may perform the action is unchanged · area: merge-policy, leases

- **A lost live-layer measurement is measured again** — the GETs of a tile's live video retried three times, but the ffprobe/ffmpeg measurement of the newest segment did not: a slow host under load lost the reading, and the tile came back as "the live video could not be read" (the night of 2026-11-17 read `vpt-nipogi/DEVICE21` that way while its segment measured 196/255 by hand). The measurement now gets a second try before the layer counts as unreadable, so one slow pass is no longer a lost reading (bug-c27e2c95) · area: rtsp-nightly
- **The nightly's pool probe runs in parallel** — the pool entries were probed one after the other, and the three public candidates that time out on port 554 added about 35 s to every night. They are probed in parallel now (the pool file's order is kept in the report), so the pool block costs about the slowest single probe instead of the sum (bug-5473cd69) · area: rtsp-nightly

- **A tile whose live video could not be read is no longer called black** — the capture check read "the live video is dark" from a live layer it could not even read (a fetch or ffmpeg timeout under load): the night's dry run of 2026-11-17 called `vpt-nipogi/DEVICE21` black while its newest segment measured 196/255 (bright) when fetched by hand. A black verdict needs the three signals to agree (dark thumbnail, dark live video, black source frame), so an unreadable live layer is now `unknown` — "the tile's snapshot is dark and its live video could not be read: the tile is not proven broken" — and the night neither repairs nor blames it (bug-4f69009f) · area: rtsp-nightly

- **The nightly now probes its own pool and the report says so** — the pool was read only when a stream was down and a replacement was chosen, so a broken pool source showed up nowhere in the night's evidence and every night session re-probed the pool by hand (six nights in a row). The run now probes each pool entry on every night: a loopback entry from the host that runs it (through that host's ssh alias), the public ones from codebox, and writes a `pool` block (id, kind, vetted, status, vantage) into `report-<date>.json` plus one stdout line (`pool: smoke ok (from vpt-pi4), wowza-bbb timeout (from codebox)`). The pool file is still never edited by the nightly: a failed probe is reported, not acted on (bug-c64fb86c) · area: rtsp-nightly
- **The nightly's dark-snapshot note now carries the luma numbers that prove it** — a tile whose thumbnail is dark while its live video plays is reported as a note, but the line said "the tile's snapshot was dark but the live video plays" without the two values the run had just read, so the reader had to open `report-<date>.json` to see them. The note now reads "(snapshot luma 27, live luma 94)": the line the night prints is its own evidence (bug-6c8bbe31) · area: rtsp-nightly

- **found-bug checks the proof against the repo the bug belongs to** — the proof gate (`--checked-main`) and the possibly-fixed marks only looked at the dashboard's `origin/main`, so a VirtualPyTest bug could not be filed (its sha was refused) and could be marked fixed by an unrelated dashboard commit. A report now carries `repo` (`--repo`, else the endpoint, else the filer's cwd repo); the server checks that repo's `origin/main` (one fetch on a miss). Dashboard filings keep the same gate · area: found-bug
- **A replacement the nightly installs is verified before the night ends** — a source can die minutes after it was put in
  place (2026-11-15: the nightly repaired the black channel `vpt-nipogi/DEVICE31` with "RMC Decouverte", whose playlist still
  answered HTTP 200 while every playback probe failed 6/6 ten minutes later: the signed segments inside had expired), and the
  channel then stayed dead until the next night. The night now re-probes what it installed from the host (5 min later): a source
  that still plays is left alone, a source that is dead is replaced again with the next candidate that plays (the dead one is
  never taken again), and the nightly budget still bounds the night · area: rtsp-nightly
- Bug intake proof gate: `found-bug` / `POST /api/bugs` refuse a filing without `--checked-main <sha of origin/main>`, the exact error and `--tried` (exit 2 with the rule); effort / time reasons and a free equivalent device send a live filer's bug back once; open bugs a main commit may already fix are marked `possiblyFixed` and skipped by the bug drain until checked (`found-bug --checked <id>`); the scorecard shows filed / fixed-by-filer / stale-closed per day, so stale and already-fixed filings stop costing a worker · area: bug intake
- `cbsession` waits for the project's MCP servers before it starts Claude (bug-dfa9f42a): Claude Code connects an MCP server once, at start, so a worker started inside the 15 s of a VirtualPyTest server deploy had no `virtualpytest` tool for its whole life and spent 20 more turns reading code. `scripts/mcp-ready.js` asks each HTTP MCP server of the project until it answers (60 s at most, `CBSESSION_MCP_WAIT`); one still down is named in a warning and in the prompt, with the command-line fallback · area: platform
- Done-but-failed check: a done line with `goal: achieved`, an all-pass `Verification:` block and a reported bug id is no longer sent back for mentioning the filed out-of-scope failure; "goal not achieved / met" still fires (bug-6b6e6440) · area: platform
- Manager wakes: a wake that wrote a decision line about a session to manager-actions.jsonl (how a stop that needs no message is answered) is no longer counted as an empty wake; on 2026-11-16 this takes the harness-caused empty share from 26 of 31 to 8 of 32 (bug-2279681a) · area: platform


- **Scheduled (P3) leases end 2 min after a dev claim or deploy starts waiting** — a stream-wall run held `vpt-nipogi/device50` for 4.3 min against a waiting claim because the guard only stopped renewing and the 10 min TTL ran out. A P3 lease now also yields to a queued deploy and the lease service ends it 2 min after the first `yield` (`yield-grace`); a missed scheduled run is acceptable, a waiting dev claim is not; the rtsp-nightly repair claim is now P3 ttl 10 (was P1 ttl 20) · area: lease-service
- **`found-bug` sends back "needs live tuning on a device"** (bug-171d2ca9) — seven bugs were filed as large/host-or-device with only "needs live tuning on device50" as the reason and the intake accepted them. `POST /api/bugs` now answers 400 with the rule (claim the device with `vpt-lease claim <env> --any <group> --wait`, fix it, `integrate request`) when `why` is large, host-or-device or other-area and the reason is only live tuning or runs on a device; a reason that names a real blocker (host unreachable, device absent, busy, credentials) still files · area: found-bug
- **A channel whose own picture is black is now repaired by the nightly** — the capture-driven repair is live since
  2026-11-15 (`<state>/rtsp-nightly/capture-mode`): a channel whose **own** frames are dark (not just the host's snapshot
  of it) is replaced from the free lists like a dead one, once the safety checks agree (three dark snapshots 10 s apart,
  the tile's live video, and the source's own frames over a window). A file is never replaced, and a host capture that is
  dark while the source plays is only reported · area: rtsp-nightly
- **A session brief no longer repeats the rules its repo already carries** (TASK-239 audit 2026-11-15, bug-4a33bae4) — `cbsession` printed the STATUS table and the goal rule in every prompt (1,914 words for a handover start) while 734 of the 832 words of those two blocks were word for word in the AGENTS.md the same brief tells the session to read, and the ship rule came three times. When the repo's AGENTS.md carries the STATUS table, the goal rule, the fix-first rule and the closing review, the brief now points to it (416 words for a handover start, 228 for a `-t` one); a repo without them keeps the full text. The STATUS table itself is brought up to the owner's rules of 2026-11-12 in its five copies: `done` only with nothing left and nothing unverified, `failed` only after an investigation, with `cause:` and `plan:` in its form · area: sessions
- Manager event filter: time-box alerts and no-progress of a non-Claude session ride with the next wake, a disk alert under 95% no longer closes the batch window, the manager's own undelivered integration result and `cmtest-` probe stops are dropped; replay prints the kinds of the wakes that stay empty (bug-2279681a) · area: platform

- **Image and video files merge with no approval** (owner 2026-11-17: "if i say yes to the agent it must do it without constraint") — the `adds N image/video files (needs --approved-by manager)` floor reason is removed; `--approved-by` is still accepted and still skips the infra-path reason. Still refused: secrets, migrations, sudoers, units, other binaries, red tests, conflicts, a diff over the 2 MB text-scan cap. · area: integration-lane
- **(superseded above) Image and video files merge with a manager approval** (owner 2026-11-15) — the lane returned every new binary file, one line each, and counted their diff headers in its 2 MB scan cap, so the website's 12 3D Learn cards (5,400 WebP frames, 92 MB) could not merge even with `--approved-by manager` (int-1a1def0c18d73f6ed). A new image, video or font file is now left out of the line scan and is one reason (`adds 5400 image/video files (needs --approved-by manager): ...`) that a manager approval clears; other binaries (archives, executables) still never merge, and a media-named text file is still scanned for secrets · area: integration-lane
- **A tile's live layer is judged over a window of the host's recent segments, not over one segment** (bug-37646a38) — the nightly read the tile's live video from the single newest HLS segment, so one dark segment called the whole tile black and the report blamed the host capture: `vpt-nipogi/DEVICE10` read black at 05:48 on 2026-11-15 (thumbnail 16, live layer 27) while the channel itself played (source luma 169), and the browser proved the tile plays again minutes later (readyState 4, the picture on screen). The live layer is now read over the host's last 30 s of segments: a tile that played a moment ago is seen, and a tile that is really black stays dark in all of them (`vpt-nipogi/DEVICE31`, 16/255) · area: rtsp-nightly
- **A file tile is measured against the clip itself** (bug-59664715) — the nightly said a black tile of a looping file was "a dark frame of the clip itself" while admitting in the same sentence that it had never compared the clip's own picture (the source frame was only read for HLS channels), so a file whose capture really was broken would have read the same. The clip's own picture is now measured too (over a window, past a film's black leader) and the report says what was seen: the clip's own dark frame, or a tile that shows something else. A file is still only reported, never changed and never blamed on the capture side · area: rtsp-nightly
- **ghosty-usage no longer grows ~25 MB/h** (bug-1babb8b3) — the tailer read the whole 113 MB ledger (240k rows) as one string at start-up, joined it into another for the compaction write, and re-read and parsed all of it every 15 min for the scorecard; the JS heap stayed flat (~63 MB) but RSS ratcheted up (806 MB 5 min after a restart, 1 GB at 36 h). The ledger is now streamed line by line, the compaction is written in 1 MB chunks and the scorecard keeps only today's rows: start-up peak RSS 808 -> 395 MB, +35 MB -> +1 MB over 12 scorecard posts · area: usage
- **A live channel is judged over a window, not on its first frame** (bug-5ab9d8b4) — the nightly read the FIRST frame of a channel to decide whether the channel itself was black, but a channel can open on a dark frame: the Pluto TV channel of `vpt-nipogi/DEVICE7` starts its ad break on a frame of 17/255 and was called "the channel's own picture is black" while the channel itself played (the browser shows a movie frame, and the brightest frame of a 3 s window reads 103-119). The source is now judged over a window of frames (2 a second, 6 s, sampled again 10 s later if the window is dark), so an ad break no longer reads as a dead channel — and a channel that is really black stays black: `vpt-nipogi/DEVICE31` reads 16 over every window (1, 3, 6, 12 and 30 s). In plain words: a dark first frame no longer gets a healthy channel replaced · area: rtsp-nightly
- **Docs-only work ships in about 30 s, with a 30 min box** — the lane ends a docs-only merge right after the push (no CI wait, no deploy even with `--deploy`; mycodebox pulls live without a restart), and `cbsession` gives a docs task a 30 min box and a "no lease, no deploy" line: int-1a1d97e6aef011feb spent 27 s merging and 3 min 44 s in a host deploy, under a 2 h box · area: integration-lane
- **The unanswered-stop reminder reaches the Claude manager** — it was typed to the first entry of `managerSessions`, the MiniMax standby `mm-manager` (26 reminders on 2026-11-13 never reached the manager); it now goes to the first manager session that is not the failover standby, and stops sent to the wrong session are reminded once to the right one · area: manager-wakes
- **An idle session or Mac no longer keeps a lease, and a waiting stop is answered at once** — a codebox session at its prompt for 10 min with no background job loses its exclusive lease (`idle-release`, note to the session), a Mac holder with no renewal for 20 min and a waiter loses it too (nudge at 10 min, nothing while a run is attached), and a stop on a named-device wait while an equivalent is free gets the claim command within seconds; the 2026-11-11 replay shows 0 wrong releases and the first real releases ran on 2026-11-13: devices held by sessions that were only sitting there (9 idle nudges, 10 waits beside a free equivalent on 2026-11-11) · area: leases
- **New sessions do the work themselves: no workers unless the brief says so** — every `cbsession` prompt now carries the rule, a session started without `-K` cannot start another one (`cbsession` refuses, exit 2; the manager, the dashboard and `-A` automation are exempt), and AGENTS.md states it: sessions waited hours on idle workers for easy tasks · area: sessions
- **A request with nothing new is stopped at the prompt and named as such** — `integrate request` (client scripts v4) refuses a branch with commits origin does not have, or one that is not on origin, before it is queued (`--no-push-check` skips it), and a lane result for a branch already on the target now reads "nothing new: … no commit of yours was merged" instead of "merged <branch> at <another branch's sha>": two such requests deployed nothing and misled a session for ~14 min on 2026-11-13 ([review](reviews/2026-11-13-stb3-variant-hour.md)) · area: integration-lane
- **A stop the manager left unanswered is sent back to it once, and blocking bugs reach it only when the drain cannot start them** — a session stop with no message and no decision line after 10 min is typed to the manager (`stop-answer.js`); chained `manager-wait.sh` wakes are named as wait wakes, not own jobs; a blocking bug filing goes to the bug drain first and wakes the manager only as `bug-drain-cannot`: fewer wakes that do nothing (S7) · area: manager-wakes
- **A refused lease and a failed apply step are no longer the same thing** — the nightly report and the journal tell them apart
  (`lease_not_granted` / `apply_failed`): a claim the lease CLI refused touched nothing and is retried at the end of the night, while
  an apply step that died after the lease was granted is reported as such (the host may be half-changed), so the reader and the retry
  no longer go after the wrong cause · area: rtsp-nightly
- **A busy host lease no longer costs the night a stream** — the first lease wait is short (5 min) and a repair the lease blocked is
  retried at the end of the night with the long wait (20 min), reusing the source that was already probed: the nightly no longer
  gives up on a host another session is holding · area: rtsp-nightly
- **A film that opens on a black leader is not a dead stream** — the probe looks past the leader before it calls a picture frozen,
  and the nightly deletes its scratch file after the apply step: a healthy movie is no longer reported as broken, and the state dir
  no longer fills up night after night · area: rtsp-nightly
- **A night that finds nothing now says how much it looked at** — the nightly report carries `hosts` (`walked`: the hosts the
  servers listed, `read`: the hosts whose config answered), so "no rtsp devices found" can no longer be read as an empty inventory:
  15 hosts walked and 15 read is a fleet without an RTSP source, while 15 walked and 14 read is a host that did not answer ·
  area: rtsp-nightly
- **A loopback pool source can be vetted from the host that runs it, and a missing lease CLI no longer kills the night** —
  `rtsp_check.py --host <host>` (its ssh alias from `RTSP_CHECK_SSH`) and `--ssh <alias>` play a loopback source where the host
  plays it instead of always answering "unverified", and in live mode a `vpt-lease` that is not on the PATH is reported as "the
  lease command could not be run, nothing touched" and the night goes on instead of dying on the first down stream · area: rtsp-nightly
- **A black tile now needs both of its pictures dark** — the nightly reads the tile's thumbnail *and* the live video the browser
  plays (the newest HLS segment, the brightest picture it holds), so a dark moment of a moving clip is reported as a note instead of
  a dead stream, and a looping clip is never blamed on the capture side: the capture-driven repair now replaces a channel only when
  thumbnail, live video and source frame all agree · area: rtsp-nightly
- **The agent runtime's own process-group guard is no longer read as the session's job** — `own-jobs` treats an inline node module
  (`node --input-type=module --eval`) as the runtime's infrastructure, like the `node -e` helper next to it: a STATUS word that merely
  sits inside that command line ("live" in "keepalive", "table" in "system32") no longer pins a `done` line to `running` · area: harness
- **Done-check asks for the release note and the bug record after a code fix** — a `STATUS: done` line after a merged code integration (not docs-only) whose diff has no release-note entry and whose closing review gives no `release note none needed: <reason>`, or whose fix names no bug id in `bugs:`, is sent back once with the two asks. In plain words: a shipped fix leaves a release note and a bug record without the owner asking · area: harness
- **Hourly disk sweep: merged idle worktrees go when `/` is above 85 %** — `scripts/disk-cleanup.js --sweep --above 85 --min-age-h 2 --journal FILE` (new `ghosty-disk-sweep` timer, hourly) exits at once below the threshold and above it removes only worktrees merged into origin/main, clean, unused and idle over 2 h (the daily run keeps 24 h), with the same guards (no dirty tree, no live pane / session / lease / open request, no `--force`) and a journal line per removal with before / after disk use; same owner switch, dry run by default · area: harness
