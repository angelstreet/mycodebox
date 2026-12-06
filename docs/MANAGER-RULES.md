# Manager rules engine (2026-12-04)

Why: the manager made 1,815 logged decisions in 7 days in one long conversation (860M tokens, about 280M of them on wakes that did
nothing). About 65-70 % of the decisions follow a fixed rule. The owner-approved fix: code answers those, and a fresh, short AI
session decides only the four judgement kinds, with the event and the session's facts as its only context.

## Status: the rules act, the AI manager is off (owner 2026-12-04)

- The long-running AI manager is paused by the owner (token bleed) with `scripts/manager-pause.sh on`. The watchdog, the
  nightly restart and the wait loop all respect that pause, so it does not come back by itself.
- The owner chose to switch the rules engine on now, not shadow-only, and with no agreement gate: with the manager off,
  handling events by rules is better than handling none. The executor (built in the `manager-rules-live` session) runs even
  while the manager is paused.
- What acts: every `rule` route does its action. Every `ai` route is one short `claude -p` call (Haiku for `ask-route`,
  Sonnet for the four judgement kinds), with an hourly cap, run on the usable Claude accounts in turn (a usage-limit reply moves
  to the next account and marks this one; the service's default login was at its weekly limit on 2026-12-04). `manager` routes (no rule matched) are never dropped: they stay in
  the feed and go to the owner in a batched digest notice.
- Safety that stays: code never accepts (except the Opus accept-final in the next point), closes or deletes any session and never approves a merge, deploy or permission prompt
  (those rule actions and every `diff-review` verdict go to the digest); a question in a session the manager did not start (the
  owner's own chat) is never answered by the judge. The one session code starts (2026-12-05, owner builder rule): a builder for an
  approved suggestion nobody builds, and only when the item's repo is known from a live pane (`suggestion-orphan`).
- Opus approves, then the owner (owner 2026-12-05: "now that manager is stopped all must be done either automatically or approved
  by an opus when required and then if he cannot answer directed to me"). A judgement that fails (no or bad JSON, an error), says
  `needs-owner` without an owner-floor word (`owner-stop-triage.js` `ownerKeeps`), or would accept on Sonnet climbs one step:
  Sonnet/Haiku -> Opus -> Fable (`manager-judgement.js` `nextModel`). `technical-answer` has an `accept-final` verdict: on Opus or
  Fable it records the session's accepted final result as `by: "opus-approver"` (only while no manager can answer; the session is
  told, and the result reads as passed). The end of the chain, or an owner floor, is one owner notice per session (6 h), not only
  a digest line. The judge now sees the session's last turn for a needs-manager stop. Merges stay with the lane's own AI approver
  chain (`integration-lane.js`). A sensitive path, a critical path, or an owner floor (destructive migration, other
  migrations, fingerprint, secrets, sudoers, systemd units) is read by that chain (owner 2026-12-05). The owner is asked
  only when no step can pass. Secret values are redacted before they are sent. A pass of a floor tells the owner once
  that a floor item was approved by AI. A cloud branch that touches none of these merges with no hold.
- Every decision is logged for the owner's later evaluation: drop, rule action, judgement and digest each write one line to
  `manager-actions.jsonl` with `by: "rules"` or `by: "judge"`, the rule id or kind, the event, the action taken, the reason
  and the tokens used: fields `by`, `route` (drop | rule | ai | manager | digest), `rule` or `judge` (the kind), `event`
  {at,key,kind,title}, `action`, `reason`, `decision` (one readable line), and for a judgement `model`, `verdict`, `message`,
  `tokens`, `costUsd`. `jq -cR 'fromjson? | select(.by=="rules" or .by=="judge")' ~/.local/state/ghosty/manager-actions.jsonl` lists them (`-R` + `fromjson?` skips two old October lines that are not valid JSON).
- Switches in `manager.json` (read on every event, no restart): `rulesAct` (on/off; default off in code), `rulesActRules`
  (default `["*"]`: every rule and kind acts), `rulesJudgePerHour` (the cap, default 12 calls in any 60 min; over it the event goes
  to the digest), `rulesDigestHours` (owner digest at most every 3 h). Switch the executor off: set `rulesAct` to `false`.
- The 7-day replay (rules against what the manager did) is the evaluation report, written below once measured, not a gate.
- To bring the AI manager back: `scripts/manager-pause.sh off`, then `scripts/manager-fresh.sh --now`; switch the executor
  off first if the two should not both act.

## Code

- `manager-rules.js` — `decideEvent(rec, facts)` returns `drop` (do not wake), `rule` (code does `action`), `ai` (a judgement kind)
  or `manager` (no rule matched: the manager sees it as before, never silently dropped). Pure. `coverage(items)` counts the share
  that needs no model.
- `manager-judgement.js` — `buildPrompt(kind, event, facts)` (at most 6,000 characters: instructions, the trimmed event, the trimmed
  facts, nothing else; 12,000 for `over-cap`, which needs the session's prompt and last turn), `modelFor(kind)` (Haiku for
  `ask-route`, Sonnet for four kinds, Opus for `over-cap`; `MANAGER_JUDGE_MODEL=haiku` trials all on Haiku first,
  `MANAGER_JUDGE_MODEL_OVER_CAP=sonnet` moves one kind), `parseVerdict`, `runJudgement({ kind, event, facts, exec })`. The one-shot
  call is `claude -p` with no tools, no saved session, no MCP servers and no settings; `exec` is injected (the executor supplies the
  real one).
- `manager-rules-exec.js` — the executor: `handle(rec)` per new feed line (manager-events.js `onRecord`), `digestTick()` every 5 min.
  Facts it supplies: `sessionGone` (tmux), `managerStarted`, `ownerChat` (a Mac chat, or a session neither the manager nor an
  agent started), `bugDrainLive` (the bug drain's mode file), and for an `over-cap` line the session's last prompt and last turn
  (what the judge needs). Sends use the dashboard's `/api/send` with `by: "manager-rules"`. Actions: `owner` (already pushed,
  digest line only), `owner-notify` (one owner push per reason and subject per 6 h), `build-suggestion` (`startBuilder` starts a
  builder for a session's approved items; a refusal is an owner notice), `keep-open`, `send`. Test: `test/manager-rules-exec.test.js`.
- `over-cap.js` — the watcher that writes the `over-cap` lines (it detects and records; it never acts). Test: `test/over-cap.test.js`.
- `scripts/manager-rules-replay.js` — the replay CLI (coverage of a past day, see "Replay a past day"). Test: `test/manager-rules-replay.test.js`.
- Shadow: with `MANAGER_RULES_SHADOW=1` or `rulesAct` on, the dashboard adds `rules: { route, rule|kind }` to each line of
  `manager-events.jsonl` (computed from the line alone; the executor decides again with the facts).

## The rules (first table)

| Rule id | Fires when | Result |
|---|---|---|
| `handled`, `already-handled`, `session-gone`, `owner-in-chat`, `timed-wait`, `notice` | the wake would find nothing (line already delivered, session gone, owner is in that chat, timed wait, `lease` / `told` / `daily` / `overlap` / `session-closed:*` / `share:*` / `token-budget-*` notices) | drop |
| `relay-owner-answer` | `owner-answer` with the asking session | send to that session |
| `merge-notice` | integration line says merged | drop (the lane tells the session) |
| `external-result` | a Mac or cloud lane result (`external-result.js` does not relay it to the session) | owner (in the executor's digest) |
| `route-suggestion` | Opus triage result | send to the builder (yes) or back to the session |
| `ask-person-only`, `ask-owner-chat`, `ask-limit` | a person-only ask, a question in the owner's chat, credit / quota / billing words | owner |
| `permission-allowlist` / `permission-owner` | permission prompt: own worktree and no deletions / anything else | approve / owner |
| `disk-alert`, `disk-ok`, `health-alert` | disk at or above 90 %, below it, health / quota / credits line | owner alert / drop |
| `ci-fixer`, `ci-owned` | main red with / without an owner of the fix | start the fixer template / drop |
| `timebox` | time-box line | timer message to the session |
| `done-accept-close`, `done-keep-open`, `done-owner-closes`, `done-check-failed` | done check passed, nothing open, manager started it / a suggestion or owner question is open / owner started it / check failed | accept and close / keep open / drop |
| `quota-hold` | a quota `hold` or `resume` line | drop (the quota poll releases it, the owner Resume overrides it) |
| `bug-drain`, `bug-test`, `bug-drain-dry` | a `bug` line: the drain is live / a test report / the drain is dry | drop / drop / owner notice now (one per session per 6 h) |
| `bug-drain-cannot` | a `bug-drain-cannot:<bug id>` line: the drain could not start a worker for it | owner notice now, one per bug per 6 h (the subject is the bug id) |
| `suggestion-orphan`, `suggestion-orphan-owner` | an approved suggestion nobody builds, with / without its session and item number | start one builder for the session's open items / owner notice (a builder that already holds the item starts no second one, 2026-12-06) |
| `deploy-failed`, `deploy-covered` | a failed deploy; a host skipped for a lease or already covered by a catch-up | drop (the interrupt push already told the owner) / drop |
| `over-cap` | a session over its context cap (`over-cap.js`) | judge (`over-cap`): waste / guidance / handover / owner |
| `owner-ask` | a `needs-owner` question the owner-stop check sent on as technical (`ownerAsk` on the line; owner 2026-12-06) | one owner notice; no judge answers it in the owner's chat |
| `done-open` (`technical-answer` on Opus) | a done whose closing review lists open items ("said done, not fully confirmed"; owner 2026-12-06) | straight to Opus (no Sonnet), once per closing text (`judged-once`); an accepted result is not judged again (`already-accepted`) |

## The judgement kinds

`diff-review` (held merge or deploy), `technical-answer` (a needs-manager stop), `done-return` (check passed but the evidence may not
prove the claim), `design-scope` (a needs-manager stop that asks for a design or scope call), `over-cap` (a session over its context
cap: the judge names the class — waste, guidance, handover, owner — and the code acts on it). Plus the tiny Haiku check `ask-route`
for an unclear ask (owner or manager).

## A session over its context cap (owner 2026-12-04)

The problem: nothing watched a session's *context*. A session at 50k tokens re-reads those 50k on every turn, so it burns tokens
without doing more work, and nobody said anything until the spend was visible (the token budget, `token-budget.js`, watches the
spend, much later).

What runs: `over-cap.js` on the usage tick (30 s). Over the cap line it writes ONE `<session>:over-cap` event. One judgement per session per 90 min, and only again once the context grew by 25k more;
the state is in `<state>/over-cap.json`, so a restart does not fire a wave of judge calls. The watcher never acts on a session.

The cap line is GROWTH, not size (owner 2026-12-05): the context of the newest call minus the smallest call of the session in
the window (its start-up load, or what its last compaction left), 75k by default. Every session starts at ~49k before it does
anything (system prompt, tools, skills, AGENTS.md, MEMORY.md), so the old absolute 50k line judged almost every session on its
second call (101 sessions judged, median 58k): a false "waste" verdict and an extra turn on a session that had barely started.

The agent's own last STATUS gates the watcher (owner 2026-12-05): a session that wrote `STATUS: done` is finished, one that wrote
`STATUS: handoff` has already handed its turn to another session, and a session that wrote `STATUS: waiting: integration <id>` has
handed its next step to the lane (the lane wakes it with its own message). None is judged — no event, no judge call, no wake. A
session that waits on something else (a lease, the owner's go-ahead) is still judged (`over-cap.js` `skipsByStatus`). Every skip
leaves one line in `<state>/over-cap.jsonl` (`{ at, session, status, reason, ctx }`), once per session per 90 min and again when
the reason changes: a silent gate that quietly stopped skipping would otherwise look exactly like a working one.

What decides: the `over-cap` judgement kind (Opus by default, one short `claude -p` whose only context is the event, the session's
last prompt and its last turn). The judge names one class, and `manager-rules-exec.js` does the action:

| Class | What the code does | The owner |
|---|---|---|
| `waste` | the session is told to save its state and work in short steps | nothing |
| `guidance` | the judge's own instruction (one concrete next step) is sent to the session | nothing |
| `handover` | the session is told to write its handover note to `~/handovers/<session>-handover.md` and record it in its task doc, then stop; a fresh session continues from it | nothing |
| `owner` | nothing is sent to the session; the judge writes the question for the owner | one notice (per session per 6 h) + the digest |

So a session over the cap costs one short model call and no owner time, unless only the owner can decide. The owner may raise the
line (`manager.json` `overCap`: `{ growth: 100000 }`), switch the watcher off (`overCap: { mode: "off" }`), or switch the kind off
alone (`rulesActRules`). The judge is bounded by `rulesJudgePerHour` (12/h, shared with the other kinds).

## Replay a past day

`node scripts/manager-rules-replay.js [--day YYYY-MM-DD|today|all] [--state DIR] [--file FILE]... [--json]` runs `decideEvent` over that
UTC day of `manager-events.jsonl(.1)` (default yesterday; read-only; no facts, the line alone decides) and prints the no-model share,
the routes, rules, judgement kinds and the kinds that still fall to the manager. Re-checked 2026-12-04: the 63 % below came from a
383-line sample; the full day 2026-12-03 (1,378 events) gives 52.5 % and the whole retained feed (9,704 events) 56.1 %. Most of the
gap is `minimax-poll`, `shared-checkout-dirty`, `deploy` and `orphaned-task` lines, which have no rule yet.

## Measured and not measured

### 7-day replay: rules against what the AI manager did (evaluation, 2026-12-04)

`node scripts/manager-rules-agreement.js --days 7 --md` (test: `test/manager-rules-agreement.test.js`). Each feed line goes
through `decideEvent` on the line alone; the result is compared with the AI manager's own line in `manager-actions.jsonl`
(not `by: rules / judge / harness`) on the same session within 60 minutes, sorted into none / owner / accept / approve / send /
other. A line with no session matches only a manager line naming two of its own distinctive words, never a sweep line; an event
about an integration matches a manager line naming its `int-` id, or naming none within 10 minutes. The feed reached back 5.6
days (`manager-events.jsonl.1` starts 2026-11-28 18:44 UTC), so "7 days" is that window; the feed now rotates at 8 MB (about
9 days in `.1`), so the next run covers the full week. Heuristic by nature: the manager writes free text, so every disagreement is listed for a person to check
in [MANAGER-RULES-DISAGREEMENTS.md](MANAGER-RULES-DISAGREEMENTS.md).

Window: 2026-11-28T18:44:08.000Z to 2026-12-04T15:13:05.779Z, 9920 feed lines.

| Rule id | Events | Agree | Agreement | Manager did (class: count) |
|---|---:|---:|---:|---|
| `notice` | 4894 | 4865 | 99.4 % | none: 4865, approve: 13, other: 2, owner: 9, send: 5 |
| `handled` | 415 | 415 | 100 % | none: 415 |
| `health-alert` | 124 | 123 | 99.2 % | none: 123, approve: 1 |
| `external-result` | 92 | 85 | 92.4 % | none: 85, send: 5, other: 2 |
| `ask-limit` | 13 | 13 | 100 % | none: 13 |

| Judgement kind (no agreement %, the manager judged too) | Events | Manager did |
|---|---:|---|
| `technical-answer` | 502 | approve: 68, owner: 39, accept: 127, send: 80, other: 53, none: 135 |
| `ask-route` | 346 | none: 181, send: 44, owner: 70, accept: 25, other: 17, approve: 9 |
| `diff-review` | 21 | none: 21 |
| `design-scope` | 16 | send: 2, owner: 3, none: 5, other: 2, accept: 4 |

No rule matched (digest now): 3497 events; the manager: accept: 74, none: 3232, send: 71, other: 75, owner: 32, approve: 13.

What the disagreements say (the first run on 2026-12-04 had 118, mostly matching artefacts; tightened matching leaves 37):

- `external-result` (7): **the manager was right, the rule was fixed.** It was a dropped notice; `external-result.js` does not
  relay a Mac or cloud lane result to the session, the manager did (5 sends). It is now its own rule, routed to the owner digest
  (the executor never types into a session on a guess), so these 7 stay listed: the digest replaces the manager's relay.
- `health-alert` (1): the manager approved a merge after a quota line, its own work, not an answer to it. **The rule is fine**:
  the alert has already reached the owner.
- `notice` (29): lease lines the manager acted around: a lease held while a session waits for a merge it then approved, and a
  stream-wall pause it asked the owner about. The lease line itself needed nothing; each one is listed for a person to check.
- Judgement kinds have no agreement %: the manager judged them too, so the table only shows what it did. They are measured live
  from the `by: "judge"` lines (verdict, `tokens`, `costUsd`). Trial calls: Haiku `ask-route` 16,677 tokens, $0.0014; Sonnet
  `technical-answer` 15,866 tokens, $0.025.
- No rule matched: 3,417 events, the manager did nothing on 3,097 (91 %). They now go to the owner digest, never dropped.
- Not in the replay: the executor's session facts (`ownerChat`, `managerStarted`, `sessionGone`); the live log has them.
