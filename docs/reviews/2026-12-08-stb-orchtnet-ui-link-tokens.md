# Review: the stb-orchtnet-ui-link session's 11M tokens (2026-12-08)

Owner request: review the session `stb-orchtnet-ui-link` and explain why it shows ~11M tokens, whether all
those tokens are valid or wasted, and how to reduce them. No application code was changed for this review.

> **Re-verified on 2026-12-08** against `/home/jndoye/.local/state/ghosty/usage-ledger.jsonl` and the
> session transcript. The headline totals reproduce exactly. The first draft's top-ten sum, a few call
> indices, the vitest count, the close-out total and the cost figure were wrong; the corrections are listed
> at the end.

## What the session did

One user request: add a link at the top right of the offline map explorer that opens the related user
interface in a new tab, keeping the dev/prod view. The session:

- explored the navigation editor and the map explorer (08:43-08:47),
- edited `AppMapExplorerModal.tsx` (8 times), `Navigation_ScreenTools.tsx` (3), `Navigation_EditorHeader.tsx`
  (1), the modal test (4 edits + 1 write) and the release note (3),
- ran vitest (8 runs), `tsc`, eslint and the icon/size checks,
- loaded two skills and verified in headless Chromium against the live backend,
- shipped commit `50a06986a5` through integration `int-1a254f58a55586bcd` (merge `974bd205e5dc`,
  deploy `main-2026.11.29-97919`) and verified the deployed page.

The task succeeded; the evidence page is `https://<machine>.<tailnet>.ts.net/p/appmap-ui-link-evidence/`.

## Sources and method

- Authoritative rows: `/home/jndoye/.local/state/ghosty/usage-ledger.jsonl`, 131 rows for this session
  (one row per assistant response). The final `cost-state` in the transcript agrees with these rows
  exactly: input 1,046,759, cache read 11,333,347, output 49,197.
- Session transcript: `~/.claude/projects/-home-jndoye-virtualpytest-stb-orchtnet-ui-link/e70ee6eb-....jsonl`.
  It has 933 lines and **258 assistant records**, but those collapse to **131 unique `requestId`s**
  (thinking, text and tool_use are written as separate records of the same request). Summing the JSONL
  directly double-counts and gives **23.6M** (1.90x); the ledger's 131 rows give the real figures below.
- Context per call = `input + cache_read + cache_write` (cache writes were 0).
- "Weighted" contribution: every call re-sends the whole context, so a result added at call *i* is paid
  again in each later call. Estimated as `(context growth - previous output tokens) x remaining calls`;
  the fixed prefix is `first context x 131`. When one response returns several tool results, the delta is
  split between them in proportion to result text length. Individual rows are approximate; the totals are
  internally consistent (they add up to 12.46M weighted context).

## Where the 11M comes from

The ledger totals for this session:

| Field | Tokens |
|---|---:|
| input (fresh, uncached) | 1,046,759 |
| cache read | 11,333,347 |
| **context re-read (input + cache read)** | **12,380,106** |
| output | 49,197 |
| **total billed tokens** | **12,429,303** |

So "11M" is the cache-read portion: **91.5% of the context was re-read from cache**, not fresh input.
There were 131 calls, an average context of **94,505 tokens**, growing from **22,605** on the first call to
**148,607** on the last. The final transcript is ~149k tokens; 12.38M is that same conversation re-sent
**~83 times**. It is not 11M tokens of unique content.

## At a glance: seven avoidable patterns, eight fixes

**Seven avoidable patterns** (each measured in the sections below):

1. Whole-file reads early: ~1.41M for two files.
2. Broad command outputs: ~0.75M for two greps.
3. Two skills loaded into the main loop: ~0.60M.
4. Unused tool schemas: 69% of the wire bytes, ~0.67M.
5. One tool per call: 153 uses / 131 calls; 8 edits to one file, five in 13 s; 31 calls with <=150 output tokens
   carried 3.06M of context.
6. Shipping/verification churn: 8 vitest runs (~0.81M, not 3), 5 push/ls-remote calls (~0.58M), 3 calls just to
   locate `check_release_notes.py` (~0.33M), and 9 post-"done" calls (~1.31M).
7. 17 of 148 request attempts produced no response; 320 s (21.6%) of API time went to retries, an unrecorded hidden
   cost if the provider billed them.

**Eight fixes** (no product change; the savings overlap, so the combined range is the honest one):

1. Batch round trips: several reads/greps per message, one patch or write per logical edit, one script for lint +
   test + typecheck. ~1.5-2.5M.
2. Keep early context lean: grep/rg first, offset/limit reads. ~0.8-1.5M.
3. Cap command output at the source: `head -c`, `grep -m`, `sed -n`, `--stat`. ~0.4-0.7M.
4. Run verification skills in a subagent. ~0.6M plus its own exploration context.
5. Disable unused tools. ~0.5-0.7M.
6. Compact or hand over before the verification tail at ~110k. ~1-2M.
7. Write `Summary:`, `Verification:` and `STATUS:` in one pass. ~0.3-1.0M.
8. Check the 17 no-response attempts for retry/timeout waste.

Combined: **3-5M (25-40%)** without weakening verification.

### Repartition by origin

Shares are of the 12.46M weighted context; the ledger's raw context total is 12.38M.

| Bucket | Weighted tokens | Share |
|---|---:|---:|
| Fixed prefix (system, tool schemas, skills list, project files, env) | 2.96M | 23.8% |
| Tool results (including injected skill bodies) | 6.38M | 51.2% |
| Assistant output re-read (thinking, text, tool inputs) | 3.04M | 24.4% |
| User/system text (hooks, reminders, attachments) | 0.08M | 0.6% |
| **Total** | **12.46M** | **100%** |

### Repartition by tool

| Tool | Weighted tokens | Share |
|---|---:|---:|
| Bash | 3.58M | 28.7% |
| Read | 2.11M | 16.9% |
| Skill | 0.60M | 4.8% |
| Edit | 0.085M | 0.7% |
| Write | 0.006M | 0.1% |

### Repartition by phase

| Phase | Calls | Context | Share | Avg context |
|---|---:|---:|---:|---:|
| A explore (08:43-08:47) | 24 | 1.05M | 8.5% | 43.8k |
| B implement + test (08:47-09:00) | 34 | 2.54M | 20.5% | 74.7k |
| C verify + integrate (09:01-09:19) | 48 | 5.33M | 43.0% | 111.0k |
| D wait/retry (09:21-09:22) | 10 | 1.31M | 10.6% | 131.1k |
| E live proof + close (09:40-09:49) | 15 | 2.15M | 17.4% | 143.5k |

**71% of the context (8.79M) was spent after the code was written** (C + D + E). The implementation itself
was ~2.5M. Verification and shipping, not coding, are the expensive part. Phase D is 10 calls over a long
wait (09:22-09:40); the model was idle, but the next phase still re-read 131k context per call.

### The ten results that cost the most

Each is multiplied by every later call that re-read it.

| When | What | Added | Re-read | Weighted | Share |
|---|---|---:|---:|---:|---:|
| 08:43 | Read `Navigation_EditorHeader.tsx` (32.9 KB, whole file) | 7,768 | 130x | 1.01M | 8.1% |
| 08:44 | Read `AppMapExplorerView.tsx` (11.1 KB, whole file) | 3,191 | 124x | 0.40M | 3.2% |
| 09:02 | `grep` first bullets of `docs/release_note/README.md` (24.7 KB output) | 6,150 | 62x | 0.38M | 3.1% |
| 08:46 | `grep` docs + `git log` (12.7 KB output) | 3,312 | 113x | 0.37M | 3.0% |
| 09:01 | Skill `vpt-headless-verify` (17.0 KB injected) | 4,825 | 73x | 0.35M | 2.8% |
| 08:46 | `grep` docs "map explorer" + `sed -n 100,135p UserInterface.tsx` (9.6 KB) | 2,475 | 117x | 0.29M | 2.3% |
| 08:43 | `grep` routes + modal callers (8.1 KB output) | 1,965 | 127x | 0.25M | 2.0% |
| 09:01 | Skill `frontend-worktree-e2e` (12.0 KB injected) | 3,461 | 72x | 0.25M | 2.0% |
| 08:46 | `sed -n 275,420p UserInterface.tsx` (7.6 KB) | 1,949 | 110x | 0.21M | 1.7% |
| 08:47 | `cat vitest.config.ts` + `ls tests/frontend` (6.8 KB) | 1,797 | 93x | 0.17M | 1.3% |

The top ten alone are **3.68M, 29.6%** of the session. The two whole-file reads at the start are ~1.41M.
The whole-file Read of `AppMapExplorerModal.tsx` (4.9 KB) is eleventh, at 0.17M.

## Valid or wasted?

**Most of it is valid.** The ledger's own `usage/waste.js` rules do not flag this session:

- average context 94.5k, below the 300k "should restart/compact" line;
- cache hit 91.5%, above the 90% line; cache writes/churn 0;
- no subagent context;
- idle polling: 16 of 131 calls (12.2%) wrote under 150 output tokens on a context of at least 100k, for
  1.95M re-read (15.7%), below the 20% line.

So there is no runaway call, no cache churn, no duplicated transcript, and the task shipped. The 11M is the
normal price of a long agentic loop that re-sends its context on every step, with prompt caching working.

**But it is structurally inefficient.** 131 model calls for a small link; 153 tool calls; 66 minutes. The
avoidable patterns are concrete:

1. **Early whole-file reads.** Reading 32.9 KB and 11.1 KB in full cost ~1.41M over the session. Only the
   header/action-slot regions were needed.
2. **Broad command output.** Two exploration commands produced 24.7 KB and 12.7 KB; they cost ~0.75M.
   `head`, `-m`, `sed -n`, `--stat` or a character cap would have kept the same signal.
3. **Skills in the main context.** The two skill bodies (17.0 KB and 12.0 KB, ~8.3k tokens) entered at
   responses 60-61 and were re-read 73 and 72 times: ~0.60M. They were needed for the verification, but not
   in the main loop.
4. **Unused tool schemas.** Of 29,856 bytes of wire tool definitions, 20,599 (69.0%) were for tools never
   used: Agent, AskUserQuestion, ListAgents, ReportFindings, ScheduleWakeup, ToolSearch,
   DeferredToolPlaceholder. That is ~5.1k tokens per call, ~0.67M over 131 calls.
5. **One tool, one call.** 153 tool uses over 131 calls (1.17 per call); 19 Edit calls, 8 to the same file,
   including **five edits in 13 seconds** (08:47:27-08:47:40). 31 calls produced <=150 output tokens while
   carrying 3.06M of context (24.7%); 16 of those sat on >=100k contexts (1.95M, 15.7%). Batching
   independent calls and applying one patch per file would remove many full-context round trips.
6. **Shipping/verification churn.** The first "done" was at 09:41:21; the 9 calls after it (evidence
   publish, goal check, stop-hook rewrite, final summary) re-read **1.31M (10.6%)** at 144-149k context.
   The three check calls alone are ~0.44M. Earlier, 8 vitest runs cost ~0.81M (including 4 runs in 44 s at
   09:15:27-09:16:11, ~0.49M), 5 push/ls-remote calls cost ~0.58M, and 3 calls just to find/run
   `check_release_notes.py` cost ~0.33M.
7. **17 request attempts with no response.** 148 `api-request` records, 131 assistant responses. The 17
   orphans cluster at 09:03, 09:06-09:08, 09:19-09:20 and 09:43-09:44. They carry no usage, but the
   transcript's API time is 1,484,742 ms against 1,164,607 ms excluding retries: **320 s (21.6%) of API
   time in retries**. If the provider billed any of them, the 11M undercounts. Worth checking the
   retry/timeout settings.

## Suggestions to reduce token usage

Ordered by expected effect; none requires a product change. The savings overlap, so the combined estimate
is the honest one.

1. **Cut round trips, not just tokens.** Batch independent reads/greps into one message; apply one
   `apply_patch`/whole-file write per logical edit instead of 5-8 sequential `Edit` calls; run lint + test +
   `tsc` in a single script. Realistic saving: **1.5-2.5M** (12-20%).
2. **Keep the early context small.** Start with `grep`/`rg` and read files with offset/limit or line ranges;
   never dump a 30 KB file when a header and an action slot are needed. A subagent for "find the code" also
   keeps its exploration out of the main context. The two early whole-file reads alone are 1.41M; saving:
   **0.8-1.5M**.
3. **Cap command output at the source.** `head -c 4000`, `grep -m`, `sed -n`, `git --stat`, and summarize
   instead of printing. The two large exploration outputs alone are ~0.75M; saving: **~0.4-0.7M**.
4. **Run verification skills in a subagent.** Load `vpt-headless-verify` / `frontend-worktree-e2e` there and
   return the assertions and screenshot path, not the 29 KB of instructions. Saving: **0.6M** plus the
   subagent's own exploration context.
5. **Disable unused tools for the session.** Removing the unused schemas saves ~3.9k tokens/call even if
   Agent is kept for suggestion 4; ~5.1k if none are used. Saving: **0.5-0.7M**.
6. **Compact or hand over before the long verification tail.** The context was already 110k when the
   verification phase began. A `/compact` or a fresh handover before C would re-read a much smaller summary
   through the 73 remaining calls. Saving: **1-2M** on tokens (cache reads are cheap in dollars, but they
   still count against quotas).
7. **Close out in one pass.** Put `Summary:`, `Verification:` and the `STATUS:` line (with links and run
   ids) in the first "done" message so the evidence publish, goal check and stop hook do not force a
   rewrite at 145k context. Saving: **0.3-1.0M**.
8. **Investigate the 17 no-response attempts.** They add no tokens to the ledger, but they are 11.5% of the
   request attempts and 21.6% of API time; they could be hidden retry cost.

Combined, these plausibly remove **3-5M (25-40%)** without reducing the verification quality that made this
session trustworthy.

## Caveats

- The attribution is approximate; tokenizer effects, hidden reminders and image tokenization blur
  individual rows. The totals and phase split come straight from the ledger.
- The 11.3M cache read is cheaper than fresh input: the price table lists $0.018/M for cache read and
  $0.0503/M for input. The ledger estimates **$0.28** for the session; the final transcript `cost-state`
  says **$7.44** (an earlier snapshot said $6.73). That is a **26.5x** gap, and the price entry is marked
  `ESTIMATE`. Token counts are reliable; the dollar figure is not. If cost is the concern, this
  price-model mismatch is a separate issue.
- Two screenshots (~221 KB of base64 each, from ~570 KB PNGs) were read late, at 09:02:33 and 09:40:58.
  Each added only ~890 tokens and their late insertion keeps their weighted cost low (~70k total, 0.6%);
  they are not a main cause.
- The session is a success: nothing here says the work should have been skipped, only that it could have
  been proven with fewer re-reads.

## Corrections to the first draft

The headline totals, the origin split, the phase split and the conclusions held. These figures were wrong:

- transcript lines 930 -> **933**; direct JSONL double-count ~24.8M -> **23.6M** (1.90x);
- top-ten total ~3.3M / 27% -> **3.68M / 29.6%**; re-read multipliers corrected (130x, 124x, ...), and the
  tenth row is the vitest-config read, not the modal read (the modal read is 11th at 0.17M);
- skills "loaded at calls 72-73" -> **responses 59-60** (the API-attempt numbering was 72-73); their bodies
  enter the context at responses 60-61;
- vitest "3 runs in 42 s (~0.37M)" -> **8 runs (~0.81M)**, including 4 in 44 s (~0.49M);
- push/remote "~6 (~0.66M)" -> **5 calls (~0.58M)**;
- close-out "~0.5M" -> **1.31M for the 9 calls after the first done** (the three check calls alone are
  ~0.44M);
- cost "$6.73" -> **final $7.44** (the $6.73 was an intermediate snapshot), ratio **26.5x** not 24x; API
  time **24.7 min** (19.4 min excluding retries) not 24.2 min;
- "95 turns" -> **94 turns with thinking text**;
- status check "09:43:40" -> **09:43:49**;
- "sed 100,135p + grep on UserInterface.tsx" -> **grep over docs + `sed -n 100,135p` on UserInterface.tsx**
  (the grep was not over UserInterface).

## Session facts

- Session id `e70ee6eb-9ab8-4edf-a1e8-7a02d2c82bd0`, project `virtualpytest-stb-orchtnet-ui-link`,
  started on branch `feat/stb-orchtnet-ui-link`, shipped from `feat/app-map-explorer-ui-link`, model
  `opencode-go/deepseek-v4.1-flash`.
- 08:42:58-09:49:20 wall clock (66.2 min); 24.7 min API (19.4 min excluding retries), 18.2 min tools.
- 131 calls; 153 tool uses: Bash 116, Edit 19, Read 14, Write 2, Skill 2. 148 API-request attempts.
- Output 49,197 tokens (110,469 characters of thinking text across 94 turns); reported thinking tokens 0.
- Median generation 4.7 s, max 86.9 s; cache hit 91.54%.
