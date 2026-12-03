# TASK-72 — Usage & cost: the agent filter applies to the whole page

**Goal:** On the Usage & cost page, choosing an agent (codex, claude, …) narrows the *whole* page to that
agent's sessions — no Claude, Anthropic, other projects or manager-only rows are shown below the filter.

**Done when:**
1. With `agent = codex` selected, the headline tiles, Per Models, Per Providers, Per Projects, Per Quota and
   the session list all show codex-only data (no Anthropic/Claude/other-project rows).
2. With `agent = claude`, the same holds for claude, and the manager quality row stays.
3. `npm test -- test/usage-view.test.js test/opencode-provider-label.test.js` passes.

**Reported by:** owner, 2026-12-03 (screenshot `Usage & cost`, filter `codex`).
**Branch:** `fix/usage-filter-whole-page-20261203`.

The filters lived only in the session rows: the tiles, Per Providers, Per Quota and the manager quality row
read the global `/api/usage` payload and ignored `ui.f`. Sections now rebuild from the already-filtered
session rows when any filter is active (`isFiltered`/`sumRows`/`sumCost` in `public/usage-view.js`); the Jev
credits row and the manager quality row are manager-wide, so they hide when an agent filter is active.
