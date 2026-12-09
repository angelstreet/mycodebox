# Harness review against "Unhobbling agent harnesses" (2026-12-09)

Owner ask, 2026-12-09: check the claude.dev article *Unhobbling agent harnesses* (Lance Martin, 2026-12-08) and review the harness in
every project. The article's point: structure that patched older models (verification rituals, per-step reviewers, scripted reasoning,
fixed process, narrow tools, mandated sub-agents, hidden or undersized budgets, IMPORTANT/MUST boosters) now often adds cost without
adding accuracy. Its guidance: check finished work against clear completion criteria, give the goal and the reason, offer delegation
rather than require it, show real limits, and keep hard limits only as backstops.

Scope: the rule sheets of every live repo on codebox, the global Claude config, and the parts of mycodebox that type text into a
session (Stop hook, done check, goal check, session brief). Counts are from the state ledgers (`done-check.jsonl`, `goal-check.jsonl`),
2026-11-25 to 2026-12-09, and from 2026-12-06 12:00 UTC (after the last closing-rule changes) to now.

## What changed in this pass

| Change | Why (article section) | Where |
|---|---|---|
| The closing Stop hook honours the owner's rule switches. `doneCheck` / `goalCheck` / `summaryCheck` set to `off` or `dry`, and `rulesOff` lines `donecheck.closingReview` / `donecheck.openItems`, now also stop the in-turn block. Before, a switch silenced only the late done-check push while the hook (the main enforcement since 2026-12-05) still sent the turn back. No config: every check stays on, as before | Adding and removing structure: the owner can now actually remove a check from the rules page | `scripts/closing-guard-hook.js` (`gateSwitches`, `managerConfigOf`), tests in `test/closing-guard-hook.test.js` |
| Token discipline, rule `skills`: "run verification skills in a subagent" becomes "hand a long verification to a subagent when its output would fill your context". The other seven rules are unchanged | Mis-calibrated sub-agents: a mandated delegation cost ~55% more than the same specialist offered | `token-rules.js` (single source) and its copies: `AGENTS.md`, `scripts/cbsession`, `opencode-instructions.md` |
| Two sentences on rules that do not apply here were shortened (release note) | Remove outdated rules | `AGENTS.md` |

`test/found-bugs-enforce.test.js` "the AGENTS.md sheet stays small" was red on main before this pass (9,568 B, ceiling 9,000 B). The
sheet is now 9,531 B, still over: closing the rest of the gap means deleting owner-dated rules, which is the owner's call (below).

## Findings, mycodebox (codebox harness)

1. **Closing ritual is the largest cost (verification rituals, redundant review).** A task's done turn owes `Summary:`, `Verification:`
   (one row per Done-when line), `closing review: leftovers none · unverified none`, an optional `bugs:` field and the STATUS line. The
   Stop hook blocks a turn missing any of them, and the done/goal checks push again minutes later. Late pushes since 2026-11-25: closing
   review 236, evidence gap 106, summary 98, proof without evidence 36, bugs field 35; goal question 249 and rejected goal replies 78.
   Since 2026-12-06: closing review 28, evidence gap 26, goal question 57. Each push is a full turn over the whole context.
   The `Verification:` rows already carry the completion check the article recommends (finished work against the Done-when lines).
   The `closing review` segment restates the same thing as a fixed string: the cheapest structure to remove.
   **Recommendation:** add `donecheck.closingReview` to `rulesOff` on the rules page (this pass makes that switch take effect in the
   hook too) and measure one week of the scorecard (S1-S9) before and after. Leftovers stay covered by `donecheck.openItems`.
2. **Goal check asks for a restatement when rows are missing (ritual).** It is already narrowed: a done whose Verification rows all
   pass is accepted with no question (82 accepted silently since 2026-12-06). The remaining 57 asks and 9 rejected replies grade the
   reply by goal-word overlap. Keep for now; revisit after finding 1, because most asks follow a done without rows.
3. **Session defaults forbid workers unless the brief says `workers: allowed` (multi-agent).** Keep it as a boundary: a worker is a
   separate visible tmux session with its own cost and lease footprint, not an in-context subagent. Subagents stay the agent's choice.
4. **Time box is self-declared, and the agent sees no clock (no sense of time).** The goal rule asks the agent to set `Time box:`. The
   harness wakes it at expiry (64 wakes since 2026-11-25), but nothing shows elapsed time during the turn, and the turn meter shows time
   and tokens to the owner only. **Recommendation:** when the harness types into a session (wake, lane result), prefix elapsed time
   against the box (`42 of 60 min`). That is a resource signal, not a rule.
5. **Budgets are backstops, not countdowns (good).** The MiniMax token budget (warn 25M, park 60M per 24 h) is not shown to the model,
   and Claude/Codex sessions have none. That matches the guidance: hard limits as backstops, no undersized visible countdown.
6. **No boosters, no reasoning scaffolds.** No IMPORTANT/MUST/CRITICAL in any rule sheet; the uppercase words in code are in comments
   or factual notices (`NOT live`, `NOT restarted`). No `<thinking>`/"think step by step" text anywhere.
7. **Problem-report tool exists (good).** `found-bug` is the article's "tool to report problems with its task or environment" for
   unattended runs, and the ledgers are evidence for audits.

## Findings, other projects

| Project | Sheet | Finding | Recommendation |
|---|---|---|---|
| VirtualPyTest | `AGENTS.md` 16 KB + `CLAUDE.md` 2.5 KB | Outdated rules: questions still go to `needs-manager` and suggestions end `needs-owner`, while mycodebox dropped the manager (2026-12-06) and made suggestions optional with an Opus triage. The closing review still has a `docs` part and "Before a done line, update every stale doc or skill, fix every leftover and verify what is unverified" is a verification ritual on every done. It also tells the agent not to write tokens or elapsed time "you cannot measure them": true today, but the fix is to show them (finding 4), not to forbid them | A separate VirtualPyTest change: align the STATUS words and suggestions with mycodebox, drop the closing-review string, keep Verification rows. Its own lane and reviewer, so not in this pass |
| Cockpit (client dashboard) | `AGENTS.md` 8 KB | Rules are product invariants with the reason and date (what the client may see, snapshot-only, time zones). That is the article's "say when they apply and why" | None |
| Forma (CAD) | `AGENTS.md` 4.9 KB | A numbered "Recommended Agent Loop" plus tool docs. It is offered, not enforced, and the checks are domain invariants (watertight, genus) | None |
| evolai, website | 0.5 KB, 2.5 KB | A pointer, and website content for visiting agents | None |
| Global `~/.claude` | `CLAUDE.md` 1 KB, 3 hooks | Language, troubleshooting pointer, page publishing: short, each with its reason. Hooks are boundaries (kill guard, worktree guard, session guard) plus the closing hook above | None |
| Stale worktrees | ~40 old `AGENTS.md` copies (20 to 48 KB) in `~/virtualpytest-*`, `~/wt-*`, `~/ghosty-*` | An agent started in one of them reads an old, larger rule set | Worktree cleanup, not a rule change |

## How to check the effect

The article's own advice: measure before and after. `harness-audit` (the local skill) and
`scripts/agent/harness_scorecard.py` (VirtualPyTest) give S1-S9 per day. Compare a week with finding 1 switched off against the week
before: done turns per task, pushes per done, tokens per task, and reopened tasks (a rise there means the removed check was paying for
itself). Anthropic's `/doctor prompt-audit` and `/claude-api harness-audit` can be run on each repo for a second opinion.
