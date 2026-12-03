# TASK-286 — Auto router: a short Sonnet call picks the seat, model and effort for every new session

Status: plan only (2026-12-03). No code changes in this document. Builds on
[TASK-284](TASK-284-unified-claude-code-plan.md) (one Claude Code terminal over eight seats,
[handover](../UNIFIED-CLAUDE-CODE-HANDOVER.md)).

**Why:** owner 2026-12-03: "we decided to have claude code start all session but we need to think about having a auto
router: a very short agent sonnet that will evaluate on the prompt the complexity of the task, the available token based
on subscription usage and assign the task automatically. It will create a new session optimized over token."

## Goal

A new session started with "Auto" gets its seat, model and effort from a router that reads the first prompt and the
live quota of every seat, so easy work goes to cheap models, hard work to strong ones, and the subscription with the
most unused headroom is spent first.

## Done when

1. `npm test -- test/auto-router.test.js` passes and proves: the policy table below for each complexity tier, a seat at
   or above 95 % (or with a confirmed limit stop) is never picked, a metered seat is never picked without
   `allowMetered`, an explicit seat/model in the request always wins, and a router timeout or bad JSON falls back to
   the rules default in under 20 s.
2. Shadow phase: `routing-auto.jsonl` holds at least 50 real new-session decisions with complexity, chosen seat, model,
   effort, reason and the quota snapshot used; a short report compares them with what was actually started.
3. Live phase: on the deployed dashboard, a session started with "Auto" opens on the router's seat and model, and its
   card shows the routing reason (headless screenshot on the tailnet URL, desktop and phone).
4. `cbsession -p auto` and `POST /api/sessions` with `{ "agent": "auto" }` start a session through the same router
   (one test each).
5. `docs/REFERENCE.md` and `docs/UNIFIED-CLAUDE-CODE.md` describe the router, its fallback and how to turn it off.

**Time box:** 6 h per phase (feature), phases below are separate sessions.

## Design

### 1. One short Sonnet call, rules choose the seat

The router is split in two, on purpose:

- **The model judges the prompt** (what an LLM is good at): one `claude -p --model sonnet --no-session-persistence
  --setting-sources '' --output-format json` call with a fixed system prompt and no tools, the same shape as the
  existing naming call in `server.js` (`POST /api/new-session/name`). Input: the first prompt (first 4 000 characters),
  the project, and whether files/images are attached. Output (JSON schema enforced):
  `{ "complexity": "trivial|small|medium|large|xl", "kind": "question|docs|fix|feature|investigation|ops",
     "needs_vision": bool, "long_context": bool, "name": "kebab-case-name", "reason": "<= 120 chars" }`.
  The same call returns the session name, so the naming call is replaced, not added: zero extra wait for the owner.
- **Deterministic rules pick the seat** (what a model is bad at: arithmetic on quotas, never inventing a seat id):
  `auto-router.js` takes the complexity and the live seat snapshot and returns `{ seat, model, effort, reason }`.
  Pure function, fully unit-tested, no network.

Why not let Sonnet pick the seat directly: it would need the whole quota table in its prompt (more tokens on every
start), its pick cannot be tested, and a hallucinated seat or a 96 % seat would slip through. The rules can be tuned
from the shadow log without touching the prompt.

### 2. Inputs the rules read (all already exist)

| Fact | Source |
|---|---|
| Seat list, `enabled`, capability, billing, models | `unified-seats.js` / `GET /api/providers` |
| 5-hour and weekly `usedPercent` + `resetsAt` per Claude seat | `quota.js` (`claude-rate-limits.<account>.json`) |
| Codex, MiniMax, OpenCode Go windows | `quota.js` pollers (5 min cache) |
| Confirmed limit stops | `claude-rotation.js` / TASK-282 marks |
| Metered permission | registry `allowMetered` (default false) |

A seat whose quota reading is stale or unknown is ranked last, never treated as empty.

### 3. Policy (first version, tuned from the shadow log)

Tier → model and effort, then the cheapest eligible seat that can serve it:

| Complexity | Examples | Model / effort | Seat order |
|---|---|---|---|
| trivial | a question, a lookup, rename | haiku, low (or OpenCode Go flash / MiniMax-M3.1-Flash) | OpenCode Go → MiniMax → Claude seat with most headroom |
| small | one-file fix, docs edit | sonnet, medium (or MiniMax-M4) | MiniMax → Claude seats → Codex |
| medium | normal fix with tests | sonnet, high | Claude seats → Codex → MiniMax |
| large | multi-file feature, debugging across services | opus, high | Claude seats → Codex (gpt-6-sol) |
| xl | design, plan, architecture, risky migration | opus or fable, max | Claude seats only |

Seat choice among eligible seats (score, highest wins):

- Eligible: enabled, capability `ready`, both windows below 95 %, no active limit stop, model available on the seat,
  vision/long-context supported when needed, not metered unless `allowMetered` and the request comes from the dashboard.
- Score = weekly headroom, boosted when the weekly reset is close (unused quota that is about to reset is free: "use it
  or lose it"), reduced when the 5-hour window is above 80 %.
- No eligible seat for the tier: step one tier down and say so in the reason (`opus unavailable: sonnet on seat-b`).
  Nothing eligible at all: return `blocked` with the earliest reset time; the dialog shows it, nothing is started.

All thresholds live in one exported `POLICY` object so a later change is a one-line diff.

### 4. Where it plugs in

- `POST /api/sessions` with `agent: "auto"` (and the New session dialog's new "Auto" choice, preselected once phase 2
  ships): call the router, then the existing `createSession` with the seat's executor, model and effort via
  `resolveLaunch`. The router's call itself runs on the seat with the most headroom (it is ~1–2 k tokens).
- `scripts/cbsession -p auto`: calls `POST /api/sessions/route` (dry-run route: returns the decision, starts nothing)
  then starts as today with the returned flags.
- The session meta records `routing: { complexity, seat, model, effort, reason, at, overridden }`; the card shows a
  small chip (`auto · sonnet · seat-b`) with the reason on hover. The owner can still change seat with the TASK-284
  move route; that counts as an override in the log.
- Explicit choices always win: a request with a seat or model set skips the router (the rules still refuse a full seat).

### 5. Fallback and safety

- Router timeout 15 s, one attempt. On timeout, error or invalid JSON: complexity from a keyword heuristic
  (`medium` by default), name from `nameFromWords`, `reason: "router unavailable: rules default"`.
- No tools, no file access, no session persistence for the router call (`--setting-sources ''`, temp cwd), like the
  naming call. Prompt text is never logged in full: the log keeps a hash and the first 200 characters.
- Metered seats are never chosen automatically unless the registry sets `allowMetered: true`.
- Kill switch: registry `autoRouter: { "enabled": false }` makes "Auto" fall back to today's default (Sonnet on the
  active account).

### 6. Learning loop (later, not in phase 1–2)

`scripts/v2-ledger.js` already scores model × task type by verified-done rate and tokens per verified task, and
`routing-shadow.js` logs what it would recommend. Phase 4 joins `routing-auto.jsonl` with that ledger to report per
tier: done rate, tokens, re-routes, and owner overrides, and proposes `POLICY` changes. A change is a reviewed diff,
never self-applied.

## Phases

| # | Scope | Ships | Exit |
|---|---|---|---|
| 1 | `auto-router.js` (pure policy) + router call + `POST /api/sessions/route` dry-run + tests | Shadow: every new session also logs what Auto would have done | Done when 1, 2 |
| 2 | "Auto" in the New session dialog and `agent: "auto"` in the API; routing chip on the card | Opt-in, owner picks Auto | Done when 3 |
| 3 | `cbsession -p auto`; manager-started worker sessions use Auto by default | Default for new sessions | Done when 4, 5 |
| 4 | Ledger report + POLICY tuning proposals | Report only | Owner reads it |

Out of scope: moving a running session when its seat fills up (claude-rotation and the TASK-284 move route already do
that), the manager itself, judges and batch jobs.

## Decisions taken here (technical, reversible)

1. Hybrid design (model judges, rules assign) instead of letting Sonnet pick the seat — testable, cheaper, no invented seats.
2. One combined name + route call replaces the haiku naming call — no extra latency.
3. Metered API seats are never auto-picked by default.
4. Shadow first: phase 1 changes no live choice.

## Risks

- **Quota readings lag** (5 min polls, status-line writes only while a seat is used): a seat idle for hours reports only
  its weekly window (TASK-282). Mitigation: stale = ranked last, and the 95 % cut leaves margin.
- **Router misjudges complexity**: an undersized model fails the task. Mitigation: the shadow log, the owner override,
  and phase 4 tuning; the done-check already catches a failed task.
- **Bridge seats (Codex, OpenCode Go) without live acceptance** (TASK-284 Section 8 open): keep them out of the seat
  order until their acceptance row passes; the policy table lists them so enabling is one registry flag.
