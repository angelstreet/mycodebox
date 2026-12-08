# Reader mode: filtered view, agent summary, audio from the summary (proposal, 2026-11-28)

Status: **step 1 built (2026-11-28)**: the `Summary:` parser, the `summary` / `status` fields of `/api/reply`, the done-check (R) in `dry`, the rule in AGENTS.md and the `cbsession` brief, and a play button that reads the summary only (owner 2026-11-28; REFERENCE "Owner summary before the STATUS"). The Brief / All / `>_` reader view (step 2) is not built. Owner request (2026-11-28): the terminal may show every log line, but the reader
should show only what the owner needs to read. The STATUS line comes last and is the most important thing. Each agent
writes a short summary for a human, 10 lines at most. The play button reads that summary, never the full last response.

![Phone-width mockup: Brief view with a summary (left), an older session with no summary (right)](images/reader-summary-mockup.png)

Mockup source: [images/reader-summary-mockup.html](images/reader-summary-mockup.html) (passes `mockup-lint.js`);
the 390 px render is [images/reader-summary-mockup-phone.png](images/reader-summary-mockup-phone.png).

## 1. What the reader renders today

| Piece | Where | What it does |
|---|---|---|
| Toggle | `public/app.js` `toggleReader`, `readerOn` | `Aa` / `>_` button per card; the choice is saved in `localStorage['ghosty.reader']` (reader is the default). A Mac session is always the reader. |
| Last reply | `GET /api/reply/<s>` (`server.js` `replyOf`) | The last `⏺` block cut from the tmux pane, 6 000 characters at most. A Mac session uses `remote.lastText`. |
| Whole conversation | `GET /api/transcript/<s>` (`conversation.js` `readConversation`, else `server.js` `transcriptOf` from the pane) | A Claude session reads its own session file: owner prompts as `> `, reply text, `· summary` thinking updates, one `` `Tool arg` `` line per tool call, `![](path)` for sent files. Claude sessions and fullscreen sessions load it automatically (`autoFullDue`), so **for Claude the reader shows the whole conversation, not the last reply.** Codex and MiniMax sessions get the pane text. |
| Rendering | `app.js` `renderReply` | Owner prompts in a blue block; prompts typed by the AI side (lane, manager, harness: `prompt-sig.js`) in a gray block labelled `AI · <sender>`, long ones folded; consecutive tool lines folded into `▸ N commands · Bash ×3, Read`; tables, code, pictures. |
| Waiting prompt | `paintReader` | While the session waits for input, the last 24 pane lines are appended as a code block. |
| Copy and audio | `paintReader` → `copyPromptButtonHtml`, `audioChipHtml` (`public/audio-chip.js`) | Both get `audioText = text`, the **same text the reader shows**. |

What the reader does not do: it has no separate summary view, and nothing hides the agent's working narration, lane
notices or verification blocks. The turn's closing block (`Summary:` through the STATUS line) is only framed by a rule
and an inset panel (`renderReply` → `closingKind`, owner 2026-12-05), so it reads apart from the prose above it. A turn
shows one closing block: when a goal / done / status check makes the agent rewrite it, `conversation.js` keeps the last
draft and cuts the earlier ones (`dropOlderClosing`), because a check prompt is not a new turn.

**Audio bug found on the way.** For a Claude session `text` is the whole loaded conversation (`c.full`, up to 40 000
characters on the first load, 200 000 after "older conversation"). `tts.js` refuses anything over `MAX_TEXT = 8000`
characters (`text too long`), so on most Claude cards the play button spins and then fails. On a Codex or MiniMax card
it reads up to 6 000 characters of pane text, about 6 minutes of speech. Both go away with section 5.

## 2. What fills the reader: measured on live sessions

The 25 most recent Claude session files on codebox, run through `readConversation` (newest 60 000 characters each) and
classified per paragraph (script: section 9). Share of reader characters:

| Kind | Share | Real example (shortened) |
|---|---|---|
| Agent prose | 37.7 % | final answers **and** working narration ("Reading the reader-mode code before checking the server side") |
| Tool call lines | 22.4 % | `` `Bash git worktree list \| head -30 && cat …` `` |
| Prompts typed by the AI side (briefs, manager, wakes) | 20.2 % | `> You are picking up work in a fresh session on this host. Working directory: …` |
| Lane and harness notices | 9.9 % | `> <pasted_content …> Integration int-… returned: tests red (exit 1): 1 failing: T03 …` |
| Paragraphs with a STATUS line | 5.8 % | `STATUS: waiting: integration int-1a22192878427cc29` |
| Verification blocks | 2.6 % | `Verification: 1. pass — docs/token-audit-20261128.md has the …` |
| Thinking updates | 1.4 % | `390 of the 658 parked sessions point at deleted folders … · summary` |

So about 60 % of what the reader shows today is not for the owner to read, and much of the remaining prose is narration
written between tool calls.

## 3. Filter list: the new "Brief" view

The reader gets three views in one segmented control in the card header: **Brief** (new, the default), **All** (today's
reader, unchanged) and **`>_`** (terminal). The choice is saved per browser like the current toggle.

**The reply / conversation switch is always reachable (owner addendum, 2026-11-28).** Today's "last reply only" /
"earlier conversation" button was the first line of the scrolling text, so after scrolling down it took a long scroll back
to reach it. It is now sticky at the top of the reader (`public/style.css`, merged b01ac09); that stays until step 2.
Is one button enough? No: a toggle whose label names the *other* mode does not show which mode you are in. **Placement
(owner decision, 2026-11-28, shipped 8cd3988):** on desktop the switch sits left of the model label under the composer
(`switchReaderMode`, `syncDockModel` in `public/app.js`), always visible whatever the scroll; phones keep the sticky
in-reader button, which is hidden above phone width (owner 2026-11-29). Step 2 builds on that spot instead of a header-only control: it turns the switch there into a two-way
**Reply | Conversation** control (scope: the last turn, or every loaded turn) with the active segment filled, and the
Brief / All / `>_` view choice sits beside it on the same line. Scope and view are separate choices: Brief +
Conversation is the question-and-summary list of older turns, All + Reply is today's default. "↑ older conversation"
stays at the top of the loaded text, as today. Both choices are saved per browser.

| Item | Brief view | Why |
|---|---|---|
| Owner's own prompts (blue) | **keep** | the question the answer belongs to |
| Last turn's final prose (agent text after its last tool call) | **keep** | the answer |
| Pictures and files the agent sent (`![](path)`, SendUserFile) in the last turn | **keep** | mockups and screenshots are meant for the owner |
| Waiting prompt (the question on screen while the session waits) | **keep** | the owner must answer it |
| Summary block | **keep, as a card** just above the STATUS | section 4 |
| STATUS line | **keep, last, pinned** below the scroll area as a coloured word plus its headline | owner: "most important is status" |
| Tool call lines | hide; one `▸ N steps` line per run, tap to open | 22 % of the text, never read on a phone |
| Thinking updates (`· summary`) | hide inside the same `▸ N steps` | progress chatter |
| Working narration: agent prose followed by more tool calls in the same turn | hide inside `▸ N steps` | the "now I will read X" lines |
| Prompts the AI side typed (lane, manager, done-check, goal-check, wakes, session brief) | fold to one line `Lane · merged and deployed` (sender label + first 60 characters) | the owner did not write them; the line is enough to follow the story |
| `Verification:` block, `closing review:` and `bugs:` fields | fold under the STATUS card: `▸ checks and evidence` | proof for the manager and the harness, not reading for the owner |
| Older turns (before the owner's last prompt) | each shows its owner prompt plus its summary (or its STATUS headline when it has none) | a long session reads as a list of questions and answers |
| Harness notices (`<system-reminder>`, `<task-notification>`, command tags) | already dropped by `conversation.js` `strip` | unchanged |

**What counts as "final prose".** In the turn after the owner's last prompt, the agent text that comes after the last
tool line. If a turn ends with a tool line (still working), Brief shows the newest prose paragraph and `▸ N steps`.
A Codex or MiniMax pane has no tool records: there the pane fallback's tool lines (`transcriptOf`) and the `NOISE_LINE` /
`CHROME_LINE` rules already in `server.js` do the same job.

The STATUS colours reuse the dashboard tokens: done `--done`, running `--working`, waiting `--idle`, needs-manager (retired)
`--manager`, needs-owner and failed `--waiting`, blocked `--accent`.

## 4. The summary: format, parsing, how each agent writes it

### Format

```
Summary:
- Resume failed when the folder of a parked session was gone.
- 390 parked sessions had that problem.
- Resume now rebuilds the folder first, then starts the session.
- Merged and live since 14:20 Paris time.
- Please try Resume on one parked session.

Verification:
1. pass — …

STATUS: done — …
```

- A line that is exactly `Summary:` (markdown `**` around it allowed), followed by 1 to 10 lines; each line at most
  160 characters. Bullets (`-`, `•`, `1.`) or plain sentences are both fine.
- Placed in the turn's final message, **after the answer and before `Verification:` and the STATUS line**, so the order on
  screen and in the pane is: answer, summary, checks, status.
- Plain words for a non-technical reader: what happened, what it means for the owner, what the owner must do (if
  anything). No ids, hashes, paths, branch names or commands; those stay in the answer and the STATUS line.
- The block ends at a blank line followed by a non-list line, at `Verification:`, at a `STATUS:` line, or at the end of
  the message.

### Parser: one pure module shared by server and browser

New file `public/reader-summary.js` (pure, no DOM; the server imports it the way it imports `public/prompt-sig.js`):

- `summaryOf(text) -> { lines: string[], tooLong: boolean, lineCount: number, bulleted: boolean } | null`: the **last** `Summary:` block
  in `text`. Pane continuation rows (indented two or more spaces, not a new bullet) are joined to the line above, the
  same rule `lastStatus` uses, so a summary wrapped by a narrow tmux pane still counts as 10 lines, not 25.
  A bullet is read from the raw row before the `⏺` / `•` pane glyph is blanked, so a bulleted list is never joined into one long
  line. `bulleted` says whether the block was written as bullets. A bare `Verification` / `STATUS` row (no colon) ends the block
  too. `tooLong` is true above 10 lines or when one line is over 160 characters.
- `briefOf(text, ai) -> segments[]`: the filter of section 3, as segments `me | steps | ai | prose | media | summary |
  checks | status`, so `renderReply` only draws them. `lastStatus` / `headlineOf` from `status-honesty.js` give the
  STATUS card (moved or re-exported so the browser can import them).

### How each agent provides it

| Agent | Where the rule reaches it | Where the server reads the summary |
|---|---|---|
| Claude Code (codebox) | AGENTS.md / CLAUDE.md of the repo, and the `cbsession` brief | its session file: the last assistant text (`conversation.js`, new `lastReplyText(file)`), falls back to the pane |
| Codex | AGENTS.md (Codex reads it natively), the `cbsession` brief | the pane: `closingLines(plain, 90)` from `stall.js`, the same text the done-check reads |
| MiniMax (`mcode`) | the `cbsession` brief (it is the first prompt) | the pane, as Codex |
| Mac / Remote Control sessions | the repo's AGENTS.md; the Mac Stop hook already sends the stop text | `remote.lastText(s)` |
| The manager | AGENTS.md and its own start brief | the pane, as Codex. It is exempt from the gate below (it talks to the owner in its own session). |

`GET /api/reply/<s>` gains two fields, computed from the same text as the reply:
`summary: string[] | null` and `status: { kind, headline } | null`. The reader asks for them when the reply hash
changes, as today, so there is no new polling.

### First gate: the Stop hook, in the same turn (owner 2026-12-05)

`scripts/closing-guard-hook.js`, a plain `settings.json` Stop hook (the plugin's Stop guard is skipped on Team accounts), checks the
closing text with the same parsers as below: no STATUS line, or a closing STATUS without a good `Summary:`, blocks the stop once
with a two-line reason, and the agent fixes it before its turn ends. No message, no wait, no model. Fails open (outside tmux,
manager, subagent, second pass, any error). `scripts/install-guard-hooks.js --all-accounts` puts it in every Claude config dir;
`cbsession` runs that on each Claude launch. The done-check gate below stays as the backup (Codex, MiniMax, a missing hook).

**The whole closing block, in the same bounce (owner 2026-12-06).** The gate used to answer only for the STATUS line and the
`Summary:`. The other two checks came minutes later from the done-check, as a message typed into the session: the reader showed
it as an "AI · check" block **between the agent's closing prose and its summary card** (owner screenshot, 2026-12-06), and the
session rewrote its closing up to four times. The gate now judges the whole block of a task session (one with a stored goal)
with the parsers of `done-check.js` itself — the closing review on the STATUS line, nothing open in it, and one `Verification:`
row per stored Done-when line — and names **every** gap in **one** reason, so one rewrite answers all of them. The gate's
reason is a meta record: the reader never shows it, the done-check's push does. A session without a stored goal, a tester (it
owes its verdict line) and a throwaway `zz-` session owe none of it; the done-check stays their backup.

### The gate: done-check sends back a missing summary

A long summary is accepted, by the hook and by the done-check (owner 2026-12-07: a resend re-reads the whole context only to fix
layout). The 10 lines of 160 characters stay the writing rule. A closing review on its own row above the STATUS line counts too.

A new check in `done-check.js`: a session whose final closing turn ended with a STATUS of `done`, `failed` or `blocked`,
and whose closing text has no summary, gets **one** push per distinct STATUS line, at most 2
a day, only while idle (same `quiet` and `MAX_NUDGES_PER_TICK` rules). A `needs-*` turn that only asks or confirms is not
woken for a missing summary (approved suggestion 8, 2026-12-06). `running` and `waiting` turns are never pushed: the summary is welcome there but not
required, and the reader then shows the STATUS card alone. When the closing-review push (G) also fires, it carries the
summary line too, so a session gets one message, not two. The separate reminder, like every done-check message (below), waits 2 minutes (`MESSAGE_HOLD_MS`) after the
session last received anything, and a later tick sends it. Two records count, the later one wins: what the dashboard sent
(`<state>/last-send.json`, `last-send.js`), and what the session's `ghosty-reporter` plugin saw arrive (`reporter.messageAt`, kept in
`<state>/reporter-sessions.json`): every submitted prompt, including a background-job notice or one typed in the terminal or Remote Control,
and another session's message. A message report the plugin could not deliver (a dashboard restart, or the 30 s of quiet that follows any
failed report) is retried in the background as `heard`, 2, 7, 17, 37 and 77 s later, with the message's age (2026-11-30: a job notice 17 s
after a restart was lost). Both survive a dashboard restart. A session without the plugin (Codex, MiniMax) is held after dashboard
sends only. Switch: `manager.json` `summaryCheck: live | dry | off`,
shipped as `dry` first (journal only); `live` by default since 2026-11-29 (owner). The screen text only raises the doubt: a Claude
session's full last reply decides, because the screen read missed a good summary in 25 of 146 compared trial records.

### Old sessions and a missing summary

- No `Summary:` block: the summary card says "No summary in this reply." in muted text, and there is no play
  button (owner 2026-11-28: "has to be the summary only"; the STATUS headline is not read either). The reader never falls back to reading the whole reply.
- Running sessions are not migrated: they get the rule through the gate's push the next time they end a turn, and new
  sessions get it from AGENTS.md and the `cbsession` brief.
- Considered and rejected: a server-side model call that writes the summary for an old session. It costs tokens on every
  turn of every session (the 2026-11-28 token audit asked for fewer model calls), and a summary written by someone who did
  not do the work can be wrong in a confident way. It can be added later behind a switch if old sessions turn out to matter.

## 5. Audio: read the summary only

Today (`public/app.js` `paintReader`): `audioText = String(text || '').trim()`, where `text` is the shown reply or the
whole loaded conversation; `audioChipHtml({ text: audioText, label: 'Read reply aloud' })`.

Built (step 1, owner 2026-11-28: "has to be the summary only"), in `paintReader`:

```js
const spoken = spokenSummaryOf(c?.summary);   // /api/reply `summary` lines (section 4); never the STATUS line or the reply
const actions = `<div class="rd-actions">${copyPromptButtonHtml({ text: audioText, label: 'Copy reply' })}${
  spoken ? audioChipHtml({ text: spoken, label: 'Read summary aloud' }) : ''}</div>`;
```

- No summary in the turn: the play button is shown disabled, with no text (owner, 2026-11-29). The STATUS headline is not read either.
- Browser proof after a deploy: `scripts/reader-audio-check.js <baseUrl> <session>` (REFERENCE).
- Step 2: the chip moves into the summary card header (mockup); "Copy reply" stays in the All view.
- `tts.js`, `audio-chip.js` and the `/api/tts` routes do not change: a summary of 10 lines of 160 characters is at most
  1 600 characters, well under `MAX_TEXT`, and the hash cache works as before (same summary, same audio file).
- Voice mode (`voice.js`, `public/voice-view.js`) does not read session replies today and is out of scope.

## 6. Files and tests that change

| File | Change |
|---|---|
| `public/reader-summary.js` (new) | `summaryOf`, `briefOf` (pure) |
| `public/app.js` | `paintReader`: Brief / All / `>_` control and the Reply / Conversation control under the composer, left of the model label (builds on `switchReaderMode`, 8cd3988; phones keep the sticky `rd-more` button), summary card, pinned STATUS card, spoken text; `renderReply` draws `briefOf` segments in Brief; `toggleReader` becomes a three-way choice saved in `localStorage['ghosty.readerView']` (an old `ghosty.reader` value maps to Brief or `>_`) |
| `public/style.css` | `.rd-sum`, `.rd-status`, `.rd-steps`, `.rd-ai-line`, segmented control; the reader's bottom padding for the pinned STATUS |
| `public/icons.js` | no new icon (play, chevrons exist) |
| `status-honesty.js` | `lastStatus` and `headlineOf` moved to `public/status-line.js` (pure) and re-exported here, so the browser can import them |
| `conversation.js` | `lastReplyText(file)`: the last assistant text of the session file (Claude summary source) |
| `server.js` | `/api/reply/<s>` adds `summary` and `status`; reads the session file for a Claude session, else `closingLines` of the pane, else `remote.lastText` |
| `done-check.js` | check (H) "summary missing or too long", message `summaryMessage()`, joined to the closing-review push |
| `manager.json` switch | `summaryCheck` read by `done-check.js` like `doneCheck`; default `dry` for the first day, `live` since 2026-11-29 |
| `AGENTS.md` | the rule text below (the sheet keeps the short form; the STATUS table lives in `docs/STATUS-TABLE.md`, owner 2026-12-04) |
| `scripts/cbsession` | one line in the brief, below "End every turn with one STATUS line" (line 206 today) |
| `docs/REFERENCE.md`, `docs/MAP.md`, `docs/USAGE.md`, `docs/RELEASE-NOTES.md` | reader views, summary rule, `/api/reply` fields, the new check; MAP row "Browser views, reader" names `public/reader-summary.js` |

| Test | Change |
|---|---|
| `test/reader-summary.test.js` (new) | `summaryOf`: found / missing / last block wins / 11 lines = tooLong / 161-char line = tooLong / pane-wrapped rows joined / `**Summary:**` / ends at `Verification:` and `STATUS:`. `briefOf`: tool runs become one `steps`, narration between tools hidden, final prose kept, AI prompts become one line, Verification folded, STATUS last; fixtures built from the section 2 examples with fake ids |
| `test/done-check.test.js` | (H) pushes once on a done without summary, never on `waiting` / `running`, once per STATUS line, merged into the (G) push, `dry` writes the journal only |
| `test/conversation.test.js` | `lastReplyText` returns the last assistant text, skips tool results and sidechains |
| `test/status-honesty.test.js` | unchanged; must still pass after the move (re-export) |
| `test/audio-chip.test.js` | unchanged (chip API unchanged) |
| `test/reader-paint.test.js`, `test/phone-reader-wrap.test.js`, `test/reader-measure.test.js` | re-run; Brief adds a pinned element, so the phone wrap check gets one case with the STATUS card at 390 px |
| `test/server-reply.test.js` (new, small) | `/api/reply` returns `summary` and `status` for a pane fixture and for a session-file fixture, on a temp `GHOSTY_STATE_DIR` |
| Headless Playwright (after deploy) | 390 px and desktop: Brief shows prompt, steps line, summary card, STATUS card last; play renders the summary only (POSTed text = summary); All still matches today |

## 7. Exact rule text for agents

**AGENTS.md**, a paragraph of the sheet (the STATUS table moved to `docs/STATUS-TABLE.md`, owner 2026-12-04):

> **Summary before the STATUS (owner 2026-11-28).** The final closing turn (`done`, `failed` or `blocked`) carries a summary
> for the owner, placed after your answer and before `Verification:` and the STATUS line: a line `Summary:` and then 1 to 10
> short lines (160 characters each at most) in plain words, bullet points are fine: what happened, what it means, what the
> owner must do, if anything. No ids, hashes, paths or commands in it. The reader shows it above the STATUS and the play
> button reads only it. A `needs-*` turn that only asks or confirms needs no summary; one the owner must read carries it
> too (approved suggestion 8, 2026-12-06). A `running` or `waiting` turn may carry one. Missing, the done-check
> sends it back once (link: `docs/READER-SUMMARY.md`).

Since 2026-12-05 the AGENTS.md paragraph is **Short closing**: the closing turn is the summary, `Verification:` and the STATUS line, with no
account of the work above them, and a follow-up after a done is answered by the done STATUS line alone (no new summary asked). Since
2026-12-06 an answer-only turn ends the same way: when the goal asks for an answer and the reply cites no commit or integration id
(`answerOnlyTurnOf`), the answer and its STATUS line owe no summary, `Verification:` or closing review (suggestion 1, session harness-ping).
Since the owner's 2026-12-06 ask ("for each question i ask i get polluted by summarize") the message that started the turn decides, not
the session's stored goal: a question inside a work task ends bare too (`answerOnlyPrompt`), and a done reply of 3 lines at most to a lane
result or judge notice ends bare (`noticeShortReplyOf`). Both are `bareTurnOf`, shared by the Stop hook and the done-check.

Since 2026-12-05 the closing turn could also carry the session's **own reflection** above the done line. It is optional since 2026-12-06
(approved suggestion 3): a session that recommends something lists it under `Suggestions:` (`Worth doing:` / `Smaller:`, numbered) and the
Opus triage answers it; one that recommends nothing writes nothing, and the harness asks no question after the done.

**`scripts/cbsession` brief**, new line after "End every turn with one STATUS line …":

> Before `Verification:` and the STATUS line, write `Summary:` and 1 to 10 short plain-language lines for the owner
> (what happened, what it means, what they must do); bullet points are fine; no ids, paths or commands. The reader and the play button show
> only that summary. Short closing (owner 2026-12-05): nothing else above them; a follow-up after a done is the done
> STATUS line alone. Above the STATUS line: the `Suggestions:` block or the single line `no suggestions`.

**Done-check message** (`summaryMessage()`):

> Done check: your last message has no `Summary:` block, or it is longer than 10 lines (or a line is over 160
> characters). The owner reads only the summary and the STATUS on the phone, and the play button reads only the
> summary. Add `Summary:` with 1 to 10 short plain-language lines, bullet points are fine (what happened, what it means, what the owner
> must do; no ids, paths or commands) just before `Verification:`, then repeat the STATUS line unchanged. For an owner decision, the
> optional labelled lines `What happened:`, `You decide:`, `Choice 1:`, `Choice 2:`, `I recommend:`, `If you do nothing:` give the owner
> answer buttons.

## 8. Rollout

1. PR 1 (server + gate, no UI change): `public/reader-summary.js`, `public/status-line.js`, `/api/reply` fields,
   `conversation.js` `lastReplyText`, done-check (H) in `dry`, AGENTS.md and `cbsession` rule text, tests. Deploy
   `server`. New sessions start writing summaries; the journal shows how many turns would be pushed.
2. PR 2 (reader): Brief / All / `>_`, summary card, pinned STATUS, audio from the summary. Deploy `frontend`; headless
   check at 390 px and desktop on the deployed URL.
3. After one day of `dry` with a push rate under 1 in 5 closing turns: `summaryCheck: live`. Turned on 2026-11-29 on the owner's yes. The rate
   was far above 1 in 5 (329 of 501 closing replies in the conversation files that day had no usable summary, a rough count over every
   file); the daily limit of 2 per session bounds the cost.
4. Running sessions need no migration: the rule reaches them through the push on their next closing turn; old turns show
   "No summary in this reply." and read the STATUS aloud.

## Plain words for the owner (2026-11-30)

Cause: the STATUS line is written for the harness and the manager (ids, commands, harness words). The summary check looked only at presence and
length, and only the manager's questions had a wording gate, with no "if you do nothing" and no check of code words.

- **The one check**: `public/plain-ask.js` (`checkPlainAsk`): the `Summary:` block of the owner's stop, short (1 to 10 lines, under 160
  characters each), in plain words, with **no ids or commands** (a web address is allowed; `branch`, `lane` and other ordinary words are fine).
  The labelled lines and the choice / recommendation / harness-word rules are gone (approved suggestion 11, 2026-12-06): they caused a rewrite
  round the owner could not see the reason for. The two rules left are: the same question, in plain words without ids or commands.
- **Where**: `owner-stop-triage.js`, once a stop is the owner's (floor wording, Opus, error or timeout), and for a manager-started session's
  person-only step (`owner-step.js` `line`). Who decides what reaches the owner is unchanged.
- **Fails the check**: sent back to the session; `ownerStop: rewrite`, not in NEEDS YOU, push held. It fails toward the owner: the stop is shown as
  written after 15 min, when the message cannot be sent, after 2 send-backs a day, and for Mac / cloud rows. A session with an accepted final result is never sent anything. With `ownerStopTriage: off`,
  owner-started stops are not checked.
- **Passes**: the plain block is the push text, the NEEDS YOU line and the answer popup's question (`ownerAsk` in the session status). A block
  that still carries `Choice n:` lines gets those as its answer buttons (the recommended one marked, each sends `Choice n: ...`); plain
  bullet points get no buttons, and the owner answers by typing or voice.
- **Manager questions**: `checkAsk` also needs `--if-nothing`, options that say what they do, and no ids or code words in any line the owner
  reads (question, what, why you, do-nothing, each choice). The question card, the Needs you list, the push text, copy and read-aloud show
  `You decide: ...` (the question itself) and `If you do nothing: ...` on their own lines (`askSummary` in `public/manager-ask.js`; fixed 2026-11-30 after the first version kept only the first line of "what").
- **First line of "what"** (2026-11-30): the card shows only that line, so the gate wants one whole sentence there: at least 4 words, ending on
  the line, not opening with "It", "Also", "See" or the like, nor with a "this" / "that" that names nothing ("This is overdue", "This replaces ..."). "This week
  the invoice is overdue" and "This is about the lab router." pass.
- **No ping-pong between the checks** (2026-12-05, int-wordy resent its summary 3 times; simplified 2026-12-06): a long summary is no longer
  sent back by the closing hook (2026-12-07); the
  send-back asks for the same question, one short row per line, no ids or commands, and nothing else (the labelled template is gone,
  approved suggestion 11). The same question back within 10 min of a working flicker keeps its verdict, with no new model call
  (`FLICKER_MS` in `owner-stop-triage.js`).
- **Count** (2026-11-30): every outcome is a row of `<state>/plain-words.jsonl` (`sent-back`, `fixed`, `as-written` with why, `passed`,
  `to-manager` and `refused` for a manager question). `to-manager` is a stop that went to the manager: counted only after a send-back, as its
  own total instead of "no later question" (rows from before this change have no such outcome). `node scripts/plain-words-count.js
  [--since <ISO time>]` prints the totals; a send-back is `fixed` also when the rewrite arrives as a new stop. A one-week count is a dated
  task (due 2026-12-07).
- **Word list**: for the owner's stop, internal ids and commands only (backticks, switches, paths, file names, one-word setting names); a web
  address passes. The manager's own questions and the suggestions rewritten for the owner keep the wider list (harness and developer words,
  machine names, technology short forms), because those texts are not the session's own closing words (approved suggestion 11, 2026-12-06).
- **Suggestion lines**: once every listed item has its answer, a leftover `needs-owner: improvement suggestions ...` line is not a needs-you stop
  (`ownerStop: answered`).
- **Suggestions left to the owner** (`suggestion-plain.js`): each is rewritten in everyday words by one Opus call, because the session that
  listed it has finished. The rewrite starts as soon as a row joins the list, whichever way it got there (also an approval for a Mac session); rows still
  waiting are also taken about 30 s after every dashboard restart and by the 5-min sweep. A saved text that a stricter word check now refuses
  counts as waiting again within the same 3-try limit (a text that passed starts the count afresh; one saved before 2026-12-01 may still carry earlier failures); it stays on the row until a passing one replaces it, and is removed after the third failure. The same word list checks the text (code words, internal ids, and technology names or short forms such as processor,
  picture-format and command-line terms); a refused one is sent back to that writer once. After 3 failed tries the session's
  own words show, with a note on the row that it was not simplified (also on an approved row not yet passed on); a writer that cannot be reached costs no try (asked again by the 5-min sweep). The list shows the everyday text (the original is
  the row's hover text) and one line: yes builds it, no drops it, no answer means it is not built and nothing waits. Approvals not yet passed to
  their Mac session are rewritten the same way (also once the session is gone); that line then names the rows it covers, and each approved row
  says its own: yes keeps it, no drops it, no answer leaves it approved (the owner's own approval has nothing to answer).
- **Manager lines**: a card's reason and its tooltip start with "Not for you (AI review)" / "for the AI reviewer, not for you" (was "manager" until 2026-12-06: no manager runs).

## 9. How the numbers in section 2 were made

A throwaway script imported `readConversation` from `conversation.js` and `TOOL_LINE` from `public/tool-lines.js`, read
the newest 60 000 characters of each of the 25 most recently changed session files under the account `projects/`
folders, split on blank lines and counted characters per kind with the regexes of section 3 (AI prompts by their
`> ` prefix; lane and harness prompts by their opening words: `Done check`, `Goal check`, `Integration int-`,
`<pasted_content`, `Read …/inputs/`). It was run once on 2026-11-28 and is not kept in the repo.
