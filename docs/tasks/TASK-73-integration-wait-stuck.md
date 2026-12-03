# TASK-73 — Sessions that keep saying "waiting for integration" after the lane finished

Created: 2026-12-03. Product: mycodebox.
Status: analysis recorded; **no code change** (plan only until the owner's go).
Source: the owner's observation — "a lot of sessions waiting for integration even when integration is done".

## Goal

Explain, harness-wise, why a session can keep waiting on an integration request that the lane already finished
(merged, deployed or returned), name every place the result can be lost, and list the levers with their cost.

## Done when — analysis acceptance

1. The mechanism is documented with file and line pointers: where the "waiting" text on a card comes from, the three
   paths that deliver a lane result, and the gates each of them has to pass.
2. The measured numbers are recorded (last 24 h and the 9 days before), taken from `stalls.jsonl`,
   `pending-wakes.json` and `integration/requests.jsonl`.
3. One live case is traced end to end, from the lane record to the refusal that never resolves.
4. The options are written with what each one changes, what it costs and what it risks. Nothing is built here.

## The short answer

The card does not show the lane. **It shows the session's own last sentence.**

A session writes `STATUS: waiting: integration int-…` and stops. The dashboard renders that sentence
(`reporter.js:208` records the reported wait, `pane-state.js:96` `liveState` turns it into the state, and
`public/app.js:3552` `rowLast` puts it on the row). Nothing in the display path ever asks the lane whether that
request is still running. The claim disappears only when the session runs another turn
(`reporter.js:194` and `reporter.js:205` clear the reported wait) or when its pane visibly moves
(`reporter.js:254` `waitingNow` drops a wait whose pane changed).

The lane result does exist, and it does travel — the owner feed and the manager event carry it. But it reaches the
**session** only as text typed into its pane; it is never pushed into the session's state. So when the typing is
refused or delayed, the old sentence stays on the card and the board keeps showing a session "waiting for
integration" for a request that finished minutes ago.

Three paths deliver the result, and all three end in the same typing step:

| path | where | what it does |
|---|---|---|
| lane notify | `integration-notify.js:230` (`tell`) | types the result when the session is stopped; otherwise keeps it for later |
| own-job watch | `own-jobs.js:206` (`stateOf`), `own-jobs.js:393` (`tick`) | polls the lane for the request named in the STATUS and types the outcome when it is final |
| parked wake | `own-jobs.js:315` (`park`), `own-jobs.js:332` (`parkedTick`) | re-reads the ids the STATUS named and types "it already ended" |

Every one of them types through the guarded send (`server.js:1368`, `server.js:470` `assertAgentPane`), which
refuses a pane without an **interactive agent TUI** (`api-extras.js:37` `AGENT_BINS`, `api-extras.js:69`
`shouldRefuse`). A pane holding a bare shell, or one whose agent already exited, is refused with *"no
claude/codex/minimax process running in the pane"*; a pane being driven by a script (`claude -p`, `mcode exec`,
`opencode` with a prompt argument) is refused with *"pane is being driven by a script"*.

The manager's own gates add to that: `manager.js:1721` `stillStopped` (the stop id must still be the current one) and
`manager.js:1723` `canType` (finished turn, not paused, no draft, no menu, under the hourly cap).

## Why it piles up: the lane often wins the race

A docs-only request on this box was created at 14:03:03 and deployed at 14:03:14 — while the requesting session was
still writing its closing text. The session's turn ended at 14:03:47 with "merge pending", 33 seconds after the
merge was already live.

At 14:03:14 the notify found the session mid-turn (`integration-notify.js:239`): *"session not stopped (own-job wake
or the next stop covers it); kept for the next stop"*. That is the normal path — the result is parked in
`pending-wakes.json` (`server.js:5139` `defer`) and typed when the session stops. In the last 24 h, **160 of 186 lane
results were kept for later (154 for a session that was busy, 6 for one not listed) and only 11 were typed straight
away.** The pile-up the owner sees is mostly this queue in flight, plus the leftovers that never left it.

## Measured (state dir, read 2026-12-03)

Last 24 h, from `stalls.jsonl`:

| event | count | reading |
|---|---|---|
| `integration_notify` | 186 | 154 deferred (kept), 11 typed at once, 14 a duplicate key, 6 kept for an unlisted session, 1 unlisted |
| `pending_wake_queued` | 166 | the deferred results |
| `pending_wake_delivered` | 159 | the queue does drain |
| `pending_wake_held` | 146 | 124 "state working" (the race above), 14 a typed draft, 7 idle, 1 a menu |
| `pending_wake_send_failed` | 38 | **all one session**, refused as "not an agent pane" |
| `pending_wake_gave_up` | 5 | the wake gave up after two timeout attempts and the manager was told |
| `own_job_watch` | 9 | only 9 integration watches against 166 queued wakes: the watch is a thin net here |
| `own_job_wake` | 2 | two own-job wakes actually typed |
| `parked_watch` / `parked_wake_dropped` | 10 / 10 | parked, then dropped "moved-on"; **none sent** |

Over the 9 days since 2026-11-25: 1167 integration wakes queued, 1103 delivered, ~64 never delivered;
`parked_wake_dropped` 203 "moved-on", 3 "session-removed", 2 "final-accepted".

So the queue works, and the losses are small in number — but they are **permanent and silent on the card**, and they
concentrate in one shape of session.

## The live case: a one-shot session cannot be woken at all

`fille-char` ran a one-shot OpenCode turn (`scripts/opencode-agent -m … --prompt …`): the agent writes its STATUS and
**exits**, leaving a bare shell in the pane.

- 14:03:14 — the lane deployed its request; the session was mid-turn, so the result was kept
  (`integration_notify`, `sent: false`, "kept for the next stop").
- 14:04:46 onwards — every attempt is refused: *"not an agent pane: fille-char (no claude/codex/minimax process
  running in the pane)"*. The sweep retries every 20 s (`server.js:5144`) and does not count an attempt, so it keeps
  retrying: **27 refusals for this one wake, from 14:04:46 to 14:13:14**, and 4 "held" notes in between.
- 14:11:54 — the first of its three keys gives up, after two timeout attempts (`pending-wakes.js:20`, `MAX_ATTEMPTS`),
  and the manager is told: *"fille-char: integration result never delivered (never stopped)"* (`server.js:1372`). The
  deployed key gives up the same way at 14:13:14.

Three wakes for that session were pending at once (a returned one, the deployed one, a returned-after-deploy one).
The session is over and cannot be resumed, so its last sentence — `STATUS: waiting: integration int-…` — is its last
word. The card keeps it. The manager is told about the delivery, but the *board* is never corrected.

This is the shape that makes the owner see "a lot of sessions waiting for integration": every one-shot session that
ends on a lane id keeps its stale claim, and one-shot sessions are exactly the ones that cannot be woken.

## Which shape waits on what

The STATUS wording decides which net watches it (`stall.js:1182`, `stall.js:1189`, `manager.js:1644`, `manager.js:1653`):

- `STATUS: waiting: integration int-…` → classed `own_job_wait` → the own-job watch polls the lane and types the
  outcome when it is final. This is the intended fast path.
- the same line with a strong ask word in it (`your`, `approve`, `permission`, `sign-off`; `job-refs.js:33`
  `STRONG_ASK`) → not classed as an own job → the parked wake takes it, and it fires once, after the grace.
- `STATUS: waiting: integration int-…` where the request names **another** session's red run
  (`lane-red-run.js` `waitsOnOther`) → the watch stays "running" until the lane marks the request landed.

## What is normal and what is a defect

Normal: the deferral itself (154 of 186 today), the 124 "state working" holds, the 203 "moved-on" drops (the session
got a new stop first — the new stop is the truth), and the 5 give-ups with their manager event.

Defects, in order of cost:

1. **A refused typing costs ten minutes and a pile of log lines before it gives up.** The sweep
   (`pending-wakes.js:96`) retries a wake that `canSoon` cannot deliver every 20 s and does not count an attempt; only
   the timeout path counts (`pending-wakes.js:69` `fire`), so the wake ends at the second timeout (5 min, then 5 min
   more) with `gave_up` and a manager event — 27 refusals in 8.5 minutes for one wake, measured. The session learns
   nothing either way: a pane that will never accept typing cannot be woken, and the card keeps the claim all the
   same.
2. **The board never re-checks a claim.** Nothing compares a session's named integration id with the lane's state to
   clear a stale sentence. The lane knows (`integration/requests.jsonl`), the card does not ask.
3. **A one-shot session cannot be woken, by construction.** Its result can only reach the manager (which it did) and
   the owner (feed, digest). The session itself is unreachable, so its STATUS line is final by construction.
4. **The own-job watch is thin.** 9 watches against 166 queued wakes in 24 h: the deferred queue, not the watch, is
   what actually delivers results.

## Options

**Built on 2026-12-03 (the owner's "ok go"): A, B and C.** D changes the rule the owner wrote and still needs their word.

| option | what it changes | cost / risk |
|---|---|---|
| A. Count the sweep retries **(built)**| `pending-wakes.js` `sweep` counts attempts like `fire` does, so a refusal ends at the first timeout (5 min) with `gave_up` + the manager event instead of 27 refused attempts over 8.5 min | small code change; the session still does not learn the result |
| B. Show the lane state on the card **(built)**| the status payload cross-checks the named integration ids and shows "merged / deployed at HH:MM" beside the claim, so a stale claim is visibly stale | medium: the payload needs the lane, a new field in `public/app.js`, a test |
| C. Deliver to a one-shot session's owner instead **(built)**| when the pane has no agent TUI, the result goes to the manager as "this session cannot be woken" with the branch and the sha, instead of a silent refusal | small; the manager event already exists at `server.js:1372`, it needs the branch and the outcome in the body |
| D. Ask the session to name a lane id only when it is still running | a rule change: a session that just requested an integration should end on `running` (the lane is working) and only park on `waiting` if the lane is genuinely pending | a harness rule change; touches the STATUS vocabulary the owner owns |

Options A and C are independent and small. B is what actually removes the owner's symptom (a card that says "waiting"
on a request that merged an hour ago). D changes the rule the owner wrote and needs their word first.

**What the live proof found (2026-12-03, after the merge).** The first version of B put the note on the two paths that read a
wait reason or a STATUS line. A live check on the deployed board showed the payload carrying `waitLane` for three real sessions
while their cards showed no note at all: the turn record of a finished session often holds no STATUS line, so the card shows the
session's last sentence — the very line that keeps saying "waiting". The note now goes on every path that shows a claim, and the
server scans the texts the board shows (the reported wait, the turn's line, the pane's last message, the closing text) in that
order, so the note is about the request the card names.

**What the render check found (2026-12-03, the same day).** The note sat at the end of the row's claim, and the claim is cut
with an ellipsis: on a long line the truth was cut away with it, and the card looked exactly as before. The claim and the truth
are two pieces of the row now — the claim still ends with an ellipsis, the truth stands next to it and is never truncated.

**Live proof (2026-12-03, after the deploy).** A headless Chromium run on the deployed dashboard (the tailnet URL, never the
loopback one) found the note on three live cards: two name their request ("· deployed at 15:25 UTC"), one does not
("· its integration came back at 15:33 UTC"). No write reached the dashboard, no page error. The Needs you detail line is
covered by `test/topbar-chips-needs-detail.test.js`; no session was in the Needs you state during that check, so that surface
was not seen live.

## How to measure it yourself

```sh
# the deferred results and how they ended, last 24 h
grep -h '"pending_wake' "$GHOSTY_STATE_DIR/stalls.jsonl" | tail -100

# the lane results and why they were or were not typed
grep -h '"integration_notify"' "$GHOSTY_STATE_DIR/stalls.jsonl" | tail -50

# the wakes still kept right now
python3 -c "import json;print(json.load(open('$GHOSTY_STATE_DIR/pending-wakes.json'))['pending'])"

# a session's own last sentence
tmux capture-pane -p -t <session> | grep -o 'STATUS: .*' | tail -1
```

The health check (`scripts/harness-health-check.js`) counts parked wakes sent / held / stuck / lost per day
(`parkedWakeStats`, `scripts/harness-health-check.js:337`). It does **not** count the symptom this task is about: a
session whose claim names an integration that is already final. That metric does not exist yet.
