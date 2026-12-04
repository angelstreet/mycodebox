# Manager rules engine (2026-12-04)

Why: the manager made 1,815 logged decisions in 7 days in one long conversation (860M tokens, about 280M of them on wakes that did
nothing). About 65-70 % of the decisions follow a fixed rule. The owner-approved fix: code answers those, and a fresh, short AI
session decides only the four judgement kinds, with the event and the session's facts as its only context.

## Code

- `manager-rules.js` — `decideEvent(rec, facts)` returns `drop` (do not wake), `rule` (code does `action`), `ai` (a judgement kind)
  or `manager` (no rule matched: the manager sees it as before, never silently dropped). Pure. `coverage(items)` counts the share
  that needs no model.
- `manager-judgement.js` — `buildPrompt(kind, event, facts)` (at most 6,000 characters: instructions, the trimmed event, the trimmed
  facts, nothing else), `modelFor(kind)` (Haiku for `ask-route`, Sonnet for the four kinds; `MANAGER_JUDGE_MODEL=haiku` trials all on
  Haiku first), `parseVerdict`, `runJudgement({ kind, event, facts, exec })`. The one-shot call is `claude -p` with no tools; `exec`
  is injected, so nothing runs until a caller supplies it (no caller does yet).
- `scripts/manager-rules-replay.js` — the replay CLI (coverage of a past day, see "Replay a past day"). Test: `test/manager-rules-replay.test.js`.
- Shadow: with `MANAGER_RULES_SHADOW=1` the dashboard adds `rules: { route, rule|kind }` to each line of `manager-events.jsonl`
  (computed from the line alone; nothing acts on it). Off by default, so the paused manager is not touched.

## The rules (first table)

| Rule id | Fires when | Result |
|---|---|---|
| `handled`, `already-handled`, `session-gone`, `owner-in-chat`, `timed-wait`, `notice` | the wake would find nothing (line already delivered, session gone, owner is in that chat, timed wait, `lease` / `told` / `daily` / `overlap` / `session-closed:*` / `share:*` / `token-budget-*` notices) | drop |
| `relay-owner-answer` | `owner-answer` with the asking session | send to that session |
| `merge-notice` | integration line says merged | drop (the lane tells the session) |
| `route-suggestion` | Opus triage result | send to the builder (yes) or back to the session |
| `ask-person-only`, `ask-owner-chat`, `ask-limit` | a person-only ask, a question in the owner's chat, credit / quota / billing words | owner |
| `permission-allowlist` / `permission-owner` | permission prompt: own worktree and no deletions / anything else | approve / owner |
| `disk-alert`, `disk-ok`, `health-alert` | disk at or above 90 %, below it, health / quota / credits line | owner alert / drop |
| `ci-fixer`, `ci-owned` | main red with / without an owner of the fix | start the fixer template / drop |
| `timebox` | time-box line | timer message to the session |
| `done-accept-close`, `done-keep-open`, `done-owner-closes`, `done-check-failed` | done check passed, nothing open, manager started it / a suggestion or owner question is open / owner started it / check failed | accept and close / keep open / drop |

## The judgement kinds

`diff-review` (held merge or deploy), `technical-answer` (a needs-manager stop), `done-return` (check passed but the evidence may not
prove the claim), `design-scope` (a needs-manager stop that asks for a design or scope call). Plus the tiny Haiku check `ask-route`
for an unclear ask (owner or manager).

## Replay a past day

`node scripts/manager-rules-replay.js [--day YYYY-MM-DD|today|all] [--state DIR] [--file FILE]... [--json]` runs `decideEvent` over that
UTC day of `manager-events.jsonl(.1)` (default yesterday; read-only; no facts, the line alone decides) and prints the no-model share,
the routes, rules, judgement kinds and the kinds that still fall to the manager. Re-checked 2026-12-04: the 63 % below came from a
383-line sample; the full day 2026-12-03 (1,378 events) gives 52.5 % and the whole retained feed (9,704 events) 56.1 %. Most of the
gap is `minimax-poll`, `shared-checkout-dirty`, `deploy` and `orphaned-task` lines, which have no rule yet.

## Measured and not measured

Replayed on the live `manager-events.jsonl` (383 lines, facts absent, so only the line decides): 63 % need no model (230 drop,
12 rule), 10 % go to a judgement session (27 `ask-route`, 11 of the four kinds), 27 % match nothing and stay with the manager.
Facts the feed does not carry (done-check state, triage results, permission prompts, CI state) are for the callers to supply when the
engine is wired to act. The 80-90 % token saving is still a guess: the engine does not act yet, so nothing is measured.
