# Review: the stb-orchtnet-ui-link session's 11M tokens (2026-12-08)

Owner request: review the session `stb-orchtnet-ui-link` and explain why it shows ~11M tokens, whether all
those tokens are valid or wasted, and how to reduce them. No application code was changed for this review.

## What the session did

One user request: add a link at the top right of the offline map explorer that opens the related user
interface in a new tab, keeping the dev/prod view. The session:

- explored the navigation editor and the map explorer (08:43-08:47),
- edited `AppMapExplorerModal.tsx` (8 times), `Navigation_ScreenTools.tsx` (3), `Navigation_EditorHeader.tsx`,
  the modal test and the release note,
- ran vitest, `tsc`, eslint and icon/size checks,
- loaded two skills and verified in headless Chromium against the live backend,
- shipped commit `50a06986a5` through integration `int-1a254f58a55586bcd` (merge `974bd205e5dc`,
  deploy `main-2026.11.29-97919`) and verified the deployed page.

The task succeeded; the evidence page is `http://100.74.90.82:7777/p/appmap-ui-link-evidence/`.

## Sources and method

- Authoritative rows: `/home/jndoye/.local/state/ghosty/usage-ledger.jsonl`, 131 rows with this session id
  (one row per assistant response).
- Session transcript: `~/.claude/projects/-home-jndoye-virtualpytest-stb-orchtnet-ui-link/e70ee6eb-....jsonl`.
  It has 930 lines and **258 assistant records**, but those records collapse to **131 unique `requestRef`s**
  (thinking, text and tool_use are written as separate records of the same request). Summing the JSONL
  directly double-counts and gives ~24.8M; the ledger's 131 rows give the real figures below.
- Context per call = `input + cache_read + cache_write` (cache writes were 0).
- "Weighted" contribution: every call re-sends the whole context, so a result added at call *i* is paid again
  in each later call. Estimated as `(context growth - previous output tokens) x remaining calls`; the fixed
  prefix is `first context x 131`. The split below is approximate at the margin but adds up to the ledger.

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
**148,607** on the last. The final transcript is ~149k tokens; 12.4M is that same conversation re-sent
**~83 times**. It is not 11M tokens of unique content.

### By origin

| Bucket | Weighted tokens | Share of context |
|---|---:|---:|
| Fixed prefix (system, tool schemas, skills list, project files, env) | 2.96M | 23.9% |
| Tool results | 6.38M | 51.6% |
| Assistant output re-read (thinking, text, tool inputs) | 3.04M | 24.5% |
| **Total context** | **12.38M** | **100%** |

Tool results by tool: Bash 3.51M (28.3%), Read 2.18M (17.6%), Skill 0.59M (4.8%), Edit 0.08M, Write 0.01M,
user/hook text 0.01M.

### By phase

| Phase | Calls | Context | Share | Avg context |
|---|---:|---:|---:|---:|
| A explore (08:43-08:47) | 24 | 1.05M | 8.5% | 43.8k |
| B implement + test (08:47-09:01) | 34 | 2.54M | 20.5% | 74.7k |
| C verify + integrate (09:01-09:21) | 48 | 5.33M | 43.0% | 111.0k |
| D wait/retry (09:21-09:40) | 10 | 1.31M | 10.6% | 131.1k |
| E live proof + close (09:40-09:50) | 15 | 2.15M | 17.4% | 143.5k |

**71% of the context (8.79M) was spent after the code was written** (C + D + E). The implementation itself
was ~2.5M. Verification and shipping, not coding, are the expensive part.

### The ten results that cost the most

Each is multiplied by every later call that re-read it:

| When | What | Added | Re-read | Weighted | Share |
|---|---|---|---:|---:|---:|---:|
| 08:43:16 | Read `Navigation_EditorHeader.tsx` (32.9 KB, whole file) | 7,768 | 129x | 1.00M | 8.1% |
| 08:44:04 | Read `AppMapExplorerView.tsx` (11.1 KB, whole file) | 3,191 | 123x | 0.39M | 3.2% |
| 09:02:54 | `grep` over `docs/release_note/README.md` (24.7 KB output) | 6,150 | 61x | 0.38M | 3.0% |
| 08:46:27 | `git log` + doc greps (12.7 KB output) | 3,312 | 112x | 0.37M | 3.0% |
| 09:01:22 | Skill `vpt-headless-verify` (17.0 KB injected) | 4,825 | 72x | 0.35M | 2.8% |
| 08:46:12 | `sed -n 100,135p` + grep on `UserInterface.tsx` | 2,475 | 116x | 0.29M | 2.3% |
| 08:43:42 | `grep path=` on `App.tsx` (60 lines) | 1,965 | 126x | 0.25M | 2.0% |
| 09:01:27 | Skill `frontend-worktree-e2e` (12.0 KB injected) | 3,461 | 71x | 0.25M | 2.0% |
| 08:46:52 | `sed -n 275,420p` on `UserInterface.tsx` | 1,949 | 109x | 0.21M | 1.7% |
| 08:43:42 | Read `AppMapExplorerModal.tsx` (4.9 KB) | 1,303 | 127x | 0.17M | 1.3% |

The top ten alone are ~3.3M, 27% of the session. The two whole-file reads at the start are ~1.4M.

## Valid or wasted?

**Most of it is valid.** The ledger's own `usage/waste.js` rules do not flag this session:

- average context 94.5k, below the 300k "should restart/compact" line;
- cache hit 91.5%, above the 90% line; cache writes/churn 0;
- no subagent context;
- small-output calls on large contexts: 16 calls, 1.95M, **15.7%**, below the 20% idle-poll line.

So there is no runaway call, no cache churn, no duplicated transcript, and the task shipped. The 11M is the
normal price of a long agentic loop that re-sends its context on every step, with prompt caching working.

**But it is structurally inefficient.** 131 model calls for a small link; 153 tool calls; 66 minutes. The
avoidable patterns are concrete:

1. **Early whole-file reads.** Reading 32.9 KB and 11.1 KB in full at calls 2 and 5 cost ~1.4M over the
   session. Only the header/action-slot regions were needed.
2. **Broad command output.** Two exploration commands produced 24.7 KB and 12.7 KB; they cost ~0.75M.
   `head`, `-m`, `sed -n`, `--stat` or a character cap would have kept the same signal.
3. **Skills in the main context.** The two skill bodies (29 KB, ~7.3k tokens) were loaded at calls 72-73
   and re-read ~60 times: ~0.59M. They were needed for the verification, but not in the main loop.
4. **Unused tool schemas.** Of 29,856 bytes of wire tool definitions, 20,599 (69%) were for tools never
   used: Agent, AskUserQuestion, ListAgents, ReportFindings, ScheduleWakeup, ToolSearch,
   DeferredToolPlaceholder. That is ~5.1k tokens per call, ~0.67M over 131 calls.
5. **One tool, one call.** 153 tool uses over 131 calls (1.17 per call); 19 Edit calls, 8 to the same file,
   including **five edits in 12 seconds** (08:47:28-08:47:40). 31 calls produced <=150 output tokens while
   carrying a large context: 3.06M (24.7%). Batching independent calls and applying one patch per file
   would remove many full-context round trips.
6. **Shipping/verification churn.** After the first "done" at 09:41:21, the status check (09:43:40), goal
   check (09:48:41) and stop-hook feedback (09:49:11) made the session rewrite the close-out at ~145k
   context: ~0.5M. Earlier, ~6 push/remote checks (~0.66M), 3 vitest runs in 42 s (~0.37M) and 3 calls just
   to find/run `check_release_notes.py` (~0.33M) are visible in the timeline.
7. **17 request attempts with no response.** 148 `api-request` records, 131 assistant responses. The 17
   orphans cluster around 09:03, 09:06-09:08, 09:19-09:20 and 09:43-09:44 (likely retries/timeouts/aborts).
   They carry no usage, so if the provider billed any of them the 11M undercounts. Worth checking the
   retry/timeout settings.

## Suggestions to reduce token usage

Ordered by expected effect; none requires a product change.

1. **Cut round trips, not just tokens.** Batch independent reads/greps into one message; apply one
   `apply_patch`/whole-file write per logical edit instead of 5-8 sequential `Edit` calls; run
   lint + test + `tsc` in a single script. Realistic saving: **1.5-2.5M** (12-20%).
2. **Keep the early context small.** Start with `grep`/`rg` and read files with offset/limit or line
   ranges; never dump a 30 KB file when a header and an action slot are needed. A subagent for "find the
   code" also keeps its exploration out of the main context. Saving: **0.8-1.5M**.
3. **Cap command output at the source.** `head -c 4000`, `grep -m`, `sed -n`, `git --stat`, and summarize
   instead of printing. Saving on the two large exploration outputs alone: **~0.4M**.
4. **Run verification skills in a subagent.** Load `vpt-headless-verify` / `frontend-worktree-e2e` there and
   return the assertions and screenshot path, not the 29 KB of instructions. Saving: **0.6M** plus the
   subagent's own exploration context.
5. **Disable unused tools for the session.** Removing the unused schemas saves ~3.9k tokens/call even if
   Agent is kept for suggestion 4; ~5.1k if none are used. Saving: **0.5-0.7M**.
6. **Compact or hand over before the long verification tail.** The context was already 110k when the
   verification phase began. A `/compact` or a fresh handover before C would re-read a much smaller
   summary through the 73 remaining calls. Saving: **1-2M** on tokens (cache reads are cheap in dollars,
   but they still count against quotas).
7. **Close out in one pass.** Put `Summary:`, `Verification:` and the `STATUS:` line (with links and run
   ids) in the first "done" message so status/goal/stop hooks do not force a rewrite at 145k context.
   Saving: **0.3-0.5M**.
8. **Investigate the 17 no-response attempts.** They add no tokens to the ledger, but they are 11.5% of the
   request attempts and could be hidden retry cost.

Combined, these plausibly remove **3-5M (25-40%)** without reducing the verification quality that made this
session trustworthy.

## Caveats

- The attribution is approximate; tokenizer effects, hidden reminders and image tokenization blur
  individual rows. The totals and phase split come straight from the ledger.
- The 11.3M cache read is cheaper than fresh input: the price table lists $0.018/M for cache read versus
  $0.0503/M for input, and the ledger estimates **$0.28** for the session. The provider's `cost-state` in
  the transcript says **$6.73**, and the price entry is marked `ESTIMATE`. Token counts are reliable; the
  dollar figure is not. If cost is the concern, this price-model mismatch (24x) is a separate issue.
- Two 221 KB screenshots were read late (09:02, 09:40). Image tokens are small relative to the total and
  their late insertion keeps their weighted cost low; they are not a main cause.
- The session is a success: nothing here says the work should have been skipped, only that it could have
  been proven with fewer re-reads.

## Session facts

- Session id `e70ee6eb-9ab8-4edf-a1e8-7a02d2c82bd0`, project `virtualpytest-stb-orchtnet-ui-link`,
  branch `feat/app-map-explorer-ui-link`, model `opencode-go/deepseek-v4.1-flash`.
- 08:42:58-09:49:20 wall clock (66 min); 24.2 min API, 18.2 min tools.
- 131 calls; 153 tool uses: Bash 116, Edit 19, Read 14, Write 2, Skill 2.
- Output 49,197 tokens (~110 KB of thinking text across 95 turns); reported thinking tokens 0.
- Median call 4.7 s, max 86.9 s; cache hit 91.54%.
