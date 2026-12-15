# Token audit (how to redo it)

Use it for "where do the tokens go, what is waste". It covers the agent sessions on this host (Claude, Codex, MiniMax,
OpenCode). For the Claude API bill of the applications, use [ANTHROPIC-CACHE-AUDIT](ANTHROPIC-CACHE-AUDIT.md).
First run, its method and fixes: [token-audit-20261128.md](token-audit-20261128.md). Its results are on the private
page `token-audit-20261128-full`.

## Steps
1. **Figures:** `node scripts/token-audit.js --window FROM,TO` (UTC; default: last 48 h). It prints the comparison table,
   per agent and model, the top 10 sessions and the waste findings. It reads `usage-ledger.jsonl` only. Its output names
   sessions and costs: write it outside the repo and share it with `page publish`.
2. **Compare:** give several `--window`: the window of the last audit, the new one, and the same hours of earlier days.
3. **Live view:** the usage page (Waste tab) or `GET /api/usage`: `waste`, `perAccount`, `burn` (against the plan limits)
   and `loops` (the same command or prompt repeated in a session, from the transcripts). They cover the last 48 h only.
   First check `writer.behind`: `true` means the usage tailer runs older code than the checkout.
4. **Answer these**, with numbers: (a) context per call and the share from very large calls; (b) cache hit, and sessions
   under 90%; (c) what subagents read and cost; (d) loops and polling; (e) big models on tiny turns; (f) agents other
   than Claude. For (d) and for the cause behind any large session, read that session's transcript.
5. **Rank savings** by share of the window's cost. Say for each who acts: a harness change, the manager or the session's
   owner. Check what already shipped (last audit, [REFERENCE](REFERENCE.md) "Waste, accounts, burn and loops") first.
6. **After a fix:** rerun with a before and an after window. Report volume too: a quiet period alone is not proof.

## Traps
- Cost is the ledger's API-equivalent price, a proxy: subscription plans weigh models differently. Unpriced agents show
  $0, which does not mean free.
- "Context" is input plus cache reads and writes. A high cache hit does not make a 600k context cheap: look at size too.
- The account a Claude session ran on is not in the ledger. It is only known for sessions seen alive since 2026-11-28
  (`session-accounts.json`); the script does not split by account, `/api/usage` does.
- All waste findings of one session share one trace id: tell them apart by kind and id.
- Loop counts were once inflated by transcript lines without a time stamp (fixed). Confirm a surprising count by hand.
- Script against the first audit's window (2026-11-26T00:00,2026-11-28T00:14): its main figures match the private
  results closely. "Manager-labelled calls" (label contains `manager`) does not match the later re-measure, so compare
  that row only between windows run with this script.

## Wake-ups with no work behind them (measured 2026-11-29)

Source: the Claude transcripts on codebox changed in the 4 days before the date (main thread only, no subagents). A "wake" is a prompt the
harness typed, matched by its opening words; "no tool call" means the whole reply up to the next prompt ran no tool. Tokens read =
input + cache write + cache read of each model call, mostly cache reads, so the cost is far lower than the same count of fresh input.

| Harness message | wakes | replies with no tool call | tokens read per such reply | tokens read in all of them | tokens written |
|---|---|---|---|---|---|
| integration result | 1053 | 556 (53%) | 270,555 | 150,428,673 | 142,810 |
| task notification (background job, Monitor) | 1932 | 281 (15%) | 177,569 | 49,897,005 | 53,784 |
| status check | 125 | 73 (58%) | 213,499 | 15,585,469 | 41,612 |
| reflection | 88 | 56 (64%) | 130,827 | 7,326,364 | 38,735 |
| goal check | 66 | 36 (55%) | 182,824 | 6,581,691 | 30,301 |
| done check | 135 | 32 (24%) | 197,811 | 6,329,961 | 18,304 |
| rules watch | 58 | 22 (38%) | 210,523 | 4,631,520 | 1,430 |
| UI review | 6 | 4 (67%) | 203,869 | 815,476 | 1,828 |
| overlap guard | 4 | 2 (50%) | 203,872 | 407,745 | 63 |
| own-job wake | 18 | 1 (6%) | 87,325 | 87,325 | 450 |

Reading it: "no tool call" is an upper bound on waste, not waste. In a sample of five, an integration-result reply was usually the
session's real final report; a status-check reply usually restated the done line in the required form. The integration result is still by
far the largest: about two thirds of all tokens read by tool-less replies. A wake that only confirms an already reported result (seen once
in the task-notification sample) is the clear waste case. No message was changed from this measurement.

## Daily session review (owner 2026-12-15)

`scripts/session-review.js`, a check of the daily runner (`daily-checks.json`, id `session-review`). Report only: no rule, session or
manager is touched. It digests the 3 dearest sessions of the last 24 h plus the dearest one that did not end `done`, without a model, and
asks Opus once for a cause from a fixed list. The same cause in 3 sessions within 7 days is shown as a pattern with its proposed change.
Page `/p/session-review/`: the latest report and a list of all days, each with its own page. Kept per day in `<state>/session-review/<day>.json`
(report, verdicts, every prompt decision); the verdicts also go to `<state>/session-review.jsonl`, which the 7-day count reads. By hand: `--dry-run` writes nothing, `--no-ai` skips the model calls.

## Fresh start against compaction (measured 2026-12-15, 7 days, 284 main-thread transcripts)

| What | Figure |
|---|---|
| automatic compactions; sessions with 3 or more | 284; 46, making 51% of all calls |
| context before a compaction, at the first call after it, at the first call of a new session | 168k, 61k, 36k (medians) |
| files touched again that were already known: 20 calls before a compaction, 20 calls after | 52%, 58% |
| context growth over 20 calls: before, after | 26k, 28k |
| most that replacing every automatic compaction with a fresh start (4k handover) could save | 6.7% of the main-thread cost |

Compaction loses little memory here; the saving is an upper bound, because a fresh session must read its way back in.
**Prompt gate** (`prompt-gate.js`): 793 owner prompts replayed. Rules settle 82% as `continue` (context under 80k, a short answer, work still
open). Of 64 others, Opus said `continue` for 62. MiniMax M3 agreed with Opus on 55 of 64, but on only 1 of the 9 prompts where M3 wanted to
compact, start fresh or batch. So M3 must not act alone: the daily review runs it in shadow and counts (`<state>/prompt-gate.jsonl`).
