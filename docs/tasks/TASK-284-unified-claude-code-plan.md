# TASK-284 — Unified Claude Code sessions: implementation and independent acceptance plan

Status: done, accepted by the owner on 2026-12-03 after live dashboard starts (see the
[handover](../UNIFIED-CLAUDE-CODE-HANDOVER.md) for evidence and follow-ups). Originally an implementation handoff.
The owner requested a dedicated plan for a builder and testing by a different agent.
Creating this plan does not authorize implementation, account login, paid probes or provider migration now.

## 1. Goal and completion contract

Goal: make Claude Code the standard interactive agent in mycodebox, with one terminal behavior and reader format,
while selecting among three Claude subscriptions, two Anthropic API accounts, MiniMax, Codex and OpenCode Go.
Keep tmux as the persistence and recovery layer. A safe process restart is acceptable; the visible task stays continuous.

Done when:
1. Each of the eight target seats has a recorded capability result, account isolation and correct billing classification;
   unavailable seats are visibly disabled and prevent a claim that the full eight-seat goal is complete.
2. Enabled seats run through Claude Code; switching preserves task identity, worktree, branch, goal, pending inputs and
   conversation continuity, with one active agent process per task and truthful labels for any context conversion.
3. The common terminal, reader, reporter and usage paths work across enabled seats, with authenticated control,
   safe recovery, bounded fallback and no implicit paid usage.
4. A separate testing agent completes Section 8 on the exact deployed revision; every mandatory case has evidence,
   every target seat has a live acceptance result, and task defects are fixed and retested.
5. Rollback is exercised; owning docs and release notes are updated; integration and automatic graphical review pass.

Use a feature-sized time box of six hours per separately scoped implementation phase unless the manager assigns one.
Do not treat this multi-phase program as achievable inside one six-hour session. Keep the parent acceptance list open
until every phase and the independent final acceptance pass. No unsupported provider is silently dropped from scope.

## 2. Baseline to recheck before implementation

The review inspected source at `7008ccb0`; these are source observations, not live account-health claims.

| Concern | Current source | Consequence |
|---|---|---|
| Agent launches | `scripts/cbsession`, `server.js`, `new-session.js` | Four CLI families need distinct launch and screen handling. |
| Claude accounts | `claude-accounts.js`, `claude-rotation.js`, `manager-rotation.js` | Isolated logins share selected conversation/config resources; worker rotation parks and resumes. |
| Reset recovery | `claude-rotation.js` | Already retries after quota returns. Do not rebuild the older plan's missing-reset workaround. |
| Parking/resume | `parking.js`, `crash-resume.js` | Current resumability is tied to each CLI and its conversation ID. |
| Reader | `conversation.js`, `codex-log.js`, `minimax-log.js`, `opencode-log.js`, `transcript-watch.js` | One presentation already exists; transcript discovery/rendering and fallbacks differ. |
| Sending/status | `send-journal.js`, `send-queue.js`, `send-verify.js`, `pane-state.js`, `reporter.js` | Preserve drafts, exact targeting, actor attribution, queued inputs and structured reporting. |
| Quotas/usage | `quota.js`, `usage/`, `session-usage.js`, `usage-view.js` | Claude as the CLI does not imply Claude as the billed model provider. |
| API launches | `scripts/cbsession` | Interactive API use is locally blocked by default after past balance errors; this is not a universal upstream prohibition. |

Read [CONTRACT](../CONTRACT.md), [MAP](../MAP.md), [REFERENCE](../REFERENCE.md) and
[INSTALL](../INSTALL.md). Reconcile relevant changes since this baseline. The older
[provider-rotation plan](TASK-provider-rotation-plan.md) is historical input: this plan governs the single-Claude-Code
interactive workstream, not its unrelated manager/judge expansion proposals.

## 3. Architecture and boundaries

### 3.1 Two connection modes, one visible session

- Native mode: three Claude subscription logins, isolated by `CLAUDE_CONFIG_DIR`. Reuse existing safe account rotation.
- Gateway mode: Anthropic API keys, MiniMax and OpenCode Go through verified Anthropic-compatible routes;
  Codex subscription through a separately evaluated translation bridge.
- Native-to-gateway and gateway-to-native moves default to stop-and-resume in the same tmux task, using the same
  Claude transcript where compatible. A gateway does not automatically pool native Claude OAuth subscriptions.
- Gateway-to-gateway model changes may stay in process only if the selected implementation proves per-session route
  isolation and completed-turn switching. Otherwise use stop-and-resume. Never change all sessions via a global profile.
- If a transcript cannot safely resume on the target, generate a deterministic handover and link both conversation
  segments in the same task reader. Clearly show that this was a new conversation with a handover; never claim lossless resume.

Keep legacy native Codex/MiniMax/OpenCode support during rollout and for historical sessions. Removal is a later,
explicitly approved scope; this project makes new interactive use converge without deleting history or working fallbacks.
Do not migrate the live manager, background judges, batch jobs or orchestration adapters in this workstream.

### 3.2 Seat registry and session identity

Use synthetic identifiers in tracked examples: `claude:seat-a`, `claude:seat-b`, `claude:seat-c`,
`anthropic-api:seat-a`, `anthropic-api:seat-b`, `minimax:main`, `codex:main`, `opencode-go:main`.
Store credential references only, never credential values, in the registry and transition journal.

Registry fields: seat ID, provider, connection mode, billing kind (`subscription` or `metered`), credential reference,
model IDs, supported effort/context/tool/image features, quota source/freshness, health, enabled flag and last probe result.
Unknown quotas/costs remain unknown. Unknown authentication or billing capability disables selection with a reason.
Keep CLI (`claude`) distinct from upstream provider and actual model in APIs, logs and UI.

Stable task fields: task/session identity, tmux target, worktree, branch, original goal and acceptance list,
time box, priority, pause/hold state, queued inputs, lease/job references and conversation segment history.
Track current seat, actual model, effort, process identity, conversation ID and transition revision separately.

### 3.3 Switch transaction

Proposed routes (adapt to existing route conventions rather than duplicating them):

- `GET /api/providers`: safe capabilities, health and billing labels; no secrets.
- `GET /api/sessions/:name/move-options`: eligible targets, exclusions and transition type.
- `POST /api/sessions/:name/move`: target seat/model/effort, expected revision, idempotency key and optional dry run.

Dry run has no writes, process changes, LLM calls or credential refreshes. Validate identifiers and capabilities server-side.
Keep the existing Claude-account route as a compatible wrapper. Reuse existing authentication, Origin and actor checks;
never trust a client-supplied owner attribution to authorize money or credentials.

Persist: `requested -> waiting-idle -> stopping -> starting -> verifying -> committed`, plus `failed`/`rolled-back`.
Use one per-session lock shared by manual moves, quota rotation and crash recovery. Persist intent before side effects;
recover each intermediate state after server restart without launching a second agent.

1. Validate target, billing authorization, credentials presence and expected revision; same-target requests are no-ops.
2. Wait for a completed turn and no draft/tool/child work requiring the current process. Preserve pauses and holds.
   Do not add a force-kill escape hatch. Held leases remain attached to the task, never silently released.
3. Record source identity and a deterministic recovery pack before stopping. Preserve the old transcript unchanged.
4. Stop the exact owned process through existing park guards; prove it stopped before starting the replacement.
5. Launch with a session-specific environment, explicit model and credential source. Subscription launches must clear
   inherited gateway/API variables; gateway launches must not accidentally send native subscription credentials upstream.
6. Verify process, transcript/reporting attachment, selected route and readiness before committing the new target.
7. Deliver pending user input once. Do not issue both an automatic `continue` and a replay of the same prompt.
8. On failure, restore the source when available and authorized, otherwise leave a resumable stopped task with a clear
   reason. Do not claim rollback succeeded when the source account is itself exhausted or unavailable.

No automatic replay of ambiguous in-flight requests: a timeout after upstream acceptance may already have incurred
usage or executed a tool. Switching is between turns; account limits need a bounded, journaled recovery decision.

### 3.4 Gateway selection gate

Evaluate existing software before adding a service. Record pinned version, license, deployment footprint,
upstream endpoints, auth ownership, maintenance/upgrade requirements, supported seats and capability gaps.
`raine/claude-code-proxy` is a candidate for Codex/OpenCode Go, not evidence that all eight seats work.
CC Switch is a candidate configuration/routing tool, not proof of native subscription aggregation or per-task isolation.

Required: local/private listener, per-session selection, streaming and cancellation, correct tool IDs/results,
capability mapping, safe token refresh, health signals, bounded retries, no credential/transcript logging by default,
and a reversible service installation through the lane. Do not modify the Claude Code binary.
Prefer native subscription profiles outside the gateway rather than inventing pooled OAuth replay.
If no candidate passes, ship the profile-based restart path for proven seats and report the gateway gap explicitly;
full program acceptance remains open rather than falsely promising all-provider in-process switching.

### 3.5 Policy and observability

Default cross-provider fallback off; preserve the existing Claude subscription rotation policy.
A person or existing authorized policy selects a metered seat and budget. This plan authorizes no paid probes,
automatic API fallback, new credentials or owner login actions. Test these boundaries with fake providers first.
Enforce authorized budget limits before dispatch, including retries, subagents and background model calls; when usage
cannot be bounded reliably, disable automatic metered routing rather than treating estimates as a hard cap.

Expose provider, seat, actual model, billing type, quota age, transition status and failure reason in one selector and
existing status surfaces. No alias may hide the actual provider behind an `opus`/`sonnet` label.
Keep current permission and hard-floor rules. Claude Code hooks and reporters must work independently of model vendor;
Remote Control and hosted tools are capabilities to verify, not promises inherited from the CLI name.
Journal sanitized transitions and outcomes; send a single actionable notice on exhaustion/failure, with no retry storm.

## 4. Implementation phases for the builder

Each phase gets its own Goal, Done when and time box, and ships via explicit-path commit, push and integration request.
Builder self-review and touched tests remain mandatory even though an independent tester is explicitly requested here.

| Phase | Deliverable | Exit evidence |
|---|---|---|
| 0: discovery | Rechecked baseline, eight-seat capability table, gateway comparison, exact proposed config and blockers | Versioned findings; fake tests complete; live probes only where already authorized; choose candidate based on evidence. |
| 1: registry/launch | Registry, per-session launch configuration, accurate provider/billing identity; disabled by default | Unit coverage of isolation, validation, precedence and missing credentials; no change to default launches. |
| 2: transitions | Durable move transaction, compatibility wrapper, safe resume/handover and rollback | Fault-injection tests at every state; one process and one input delivery demonstrated. |
| 3: gateway | Selected bridge integrated for proven seats, model/capability mapping, health and cancellation | Real tool round trips for each enabled provider, no leakage across two simultaneous tasks. |
| 4: dashboard | Single selector and continuous reader/status/history, responsive UI, no forced old-session conversion | Required mockup/review flow; deployed desktop/phone Playwright evidence and automatic graphical review. |
| 5: controlled rollout | Opt-in throwaway tasks, rollback drill, independent Section 8 acceptance | Tester verdict on deployed SHA; fixes retested; no legacy removal or live-manager migration. |
| 6: finish | Owning docs/release note, safe default change only after acceptance | Lane result and acceptance report; eight-seat goal checked honestly, no unverified target hidden. |

Likely source areas: the baseline files above, `public/app.js`, `public/quota-sheet.js`, `session-history.js`,
`session-meta.js`, `new-session.js` and targeted new registry/move modules. These are navigation hints, not a requirement
to create duplicate abstractions. Update INSTALL, USAGE, REFERENCE, MAP, index and RELEASE-NOTES as behavior requires.

## 5. Builder validation and delivery

Use fresh worktrees, `npm ci` before executable tests, and named touched/covering test files only.
Examples of existing coverage to extend where behavior changes: `test/cbsession.test.js`,
`test/claude-accounts.test.js`, `test/claude-rotation.test.js`, `test/claude-reset-recovery.test.js`,
`test/parking.test.js`, `test/crash-resume.test.js`, `test/send-journal.test.js`, `test/reader-sync.test.js`,
`test/transcript-watch.test.js`, `test/session-history.test.js` and `test/quota-sheet.test.js`.
Add meaningful transaction/provider tests; do not treat string snapshots of the implementation as proof.

Use temporary tracked state helpers and a private tmux socket through `scripts/test-dashboard.js`.
For deployed UI verification use `scripts/live_check.py`, throwaway `zz-` tasks and permitted controls;
never resize live panes, save live layout or type into another person's session. Capture screenshot path and deployed URL.
Do not run the full suite; the lane owns wider verification. Never bypass or grade the automatic graphical review.

## 6. Rollback and upgrade contract

Keep the feature off by default until opt-in acceptance. Disabling it prevents new unified launches and moves,
but must not strand existing gateway-backed tasks: keep their runtime available until explicitly parked or moved.
Keep old readers, launch paths and transcript segments available. Backup only required non-secret configuration using
existing approved mechanisms; preserve local secrets in their current protected stores, never in the repository.

Pin bridge/CLI versions in the evidence record. Re-run protocol, tool, streaming, compaction and switching cases before
upgrading the bridge or Claude Code. Rollback must restore the previous route/config while preserving worktree edits,
queued inputs and readable history; if a source seat is unavailable, show the stopped resumable state honestly.

## 7. Builder-to-tester handoff

The owner explicitly requests a different agent for acceptance testing, overriding the ordinary no-tester default
for this task only. The builder does not start that tester unless the implementation brief delegates session creation;
otherwise the manager/starter assigns it. No tester is launched by this planning task.

Give the tester: goal and acceptance list, implementation/deployed SHA, integration/deploy result, exact CLI/bridge
versions, enabled seats and capability table, temporary environment recipe, authorized test/billing scope, touched-test
results, known limitations, rollback instructions and private evidence location. No credentials or real transcripts.
The tester independently derives cases from this plan; builder green tests alone are not acceptance evidence.

## 8. Dedicated independent testing section — different agent required

### 8.1 Tester brief and rules

Goal: independently prove the unified Claude Code behavior and its failure boundaries on the deployed implementation.
Test only; do not implement fixes, change policy, buy credits, log into owner accounts or mutate live task state.
Report defects to the builder/starter with exact synthetic repro and evidence; builder fixes and ships, tester retests.
Use repository tools and protected credentials only through already authorized mechanisms. Missing authorization is
`blocked`, never `pass`; mocks prove control flow but never prove subscription/model compatibility.

Use two levels: deterministic fake-provider/fault tests, then authorized live throwaway-session acceptance.
Record each case as PASS / FAIL / BLOCKED / NOT RUN, with revision, environment, timestamp, expected/observed behavior,
command or action, exit/result and private evidence path. Redact secrets and personal/session data from public reports.
Create `docs/reviews/UNIFIED-CLAUDE-CODE-ACCEPTANCE.md` for the sanitized verdict when implementation is tested;
put raw logs/screenshots outside tracked source. Do not pre-create a passing report.

### 8.2 Seat and transition coverage

Test all eight seats individually: startup, real provider/model identity, a text response, file read/edit and tool-result
round trip, readiness/reporting, quota/billing labeling, stop and same-seat resume. Use only a temporary repository with
synthetic contents. Exercise streaming, interruption and failure using fakes where causing a live failure would spend
money or exhaust a subscription. Capability exclusions must have visible reasons and tests of the disabled path.

Generate the full directed 8-by-8 transition matrix: 56 distinct-seat moves plus eight same-seat no-ops.
Run every matrix cell with fake endpoints and assert the advertised transition kind, billing checks, preserved identity,
conversation linkage and one active process. For live acceptance, test all six directed native-subscription account moves;
exercise each gateway seat to and from a native seat, each gateway seat to and from another gateway seat, both API seats
as separate identities, and return to the original seat after a multi-provider chain. Repeat any uncovered distinct
transition mechanism live. Mark remaining matrix cells explicitly as fake-only; do not call them live-tested.

### 8.3 Mandatory use-case matrix

| ID | Case | Required result/evidence |
|---|---|---|
| T01 | Existing feature-off dashboard and all four old CLI types | Existing launch/send/reader/park flows remain usable; no automatic migration. |
| T02 | Each seat and missing/expired login | Correct seat/model is proven upstream; unavailable target disabled; login failure never retries another account silently. |
| T03 | Two API accounts and native subscription credential precedence | Separate credential sources; API key never bleeds into native mode or another task; local API restriction relaxed only for proven account capability. |
| T04 | Complete directed transition matrix | Every fake matrix cell recorded; prescribed live paths recorded separately; same-target no-op produces no restart or charge. |
| T05 | Long conversation before/after compaction and provider change | Synthetic facts, file edits and pending goal survive; context limits honored; handover clearly labeled; no invented lossless guarantee. |
| T06 | Streaming text/thinking, tools, images and hosted tools | Correct tool call/result pairing; supported features work; unsupported features visibly rejected or intentionally mapped. |
| T07 | Model discovery, aliases, effort and context limits | Actual provider/model visible; unsupported effort/model rejected; picker failures do not route to a hidden default. |
| T08 | Reader, reporter, summaries, audio and transcript watcher | Continuous ordered history; no duplicate/lost replies; correct STATUS/Summary and prompt attribution; old segments remain readable. |
| T09 | Busy turn, running tool/child/job, held lease | Move waits/refuses safely; no kill of unrelated work; leases/jobs remain attached and visible. |
| T10 | Draft, queued prompt, pause, hold and cancel | Draft retained; pending input delivered once; paused/held task remains so; canceled move leaves source intact. |
| T11 | Double-click, stale revision, duplicate request and rotation race | One transaction wins; idempotent retry returns same result; no second agent or duplicate continuation. |
| T12 | Restart/crash at every persisted transition boundary | Deterministic recovery; source/replacement identity checked; no orphan, duplicate launch or false successful rollback. |
| T13 | Upstream timeout before/after acceptance, malformed stream and gateway outage | Bounded retry only when safe; no ambiguous tool/prompt replay; actionable stopped state or proven rollback. |
| T14 | Quota exhausted, stale/unknown reading, all seats exhausted, reset and recovery | Correct availability labels; bounded notices; existing Claude recovery preserved; no paid or cross-provider fallback without policy. |
| T15 | Metered authorization absent, cap reached, unknown cost, hidden subagent/background calls | No unauthorized dispatch; budget scope includes auxiliary calls and retries; unknown accounting disables automatic paid routing. |
| T16 | Two simultaneous tasks with different providers and accounts | Changing one task cannot affect the other; private routing/config; transcript, quota and reader identity stay distinct. |
| T17 | Security and privacy | Existing Origin/control guards hold; credential references validated; no secrets in argv, dashboard API responses, UI, logs or tracked reports; gateway private. |
| T18 | Dashboard refresh, reconnect, service worker, phone/desktop and light/dark | Selection/status persist; selector usable by keyboard; automatic graphical review passes; deployed URL/screenshots recorded. |
| T19 | Feature disable, rollback and old-session reopen | No stranded task; work and input preserved; old terminal/reader paths still work; source unavailable shown honestly. |
| T20 | Manager, judges, batch and legacy orchestration regression | No unintended migration or new paid fallback; existing automation and hard-floor behavior unchanged. |
| T21 | Bridge restart/token refresh and CLI/bridge version upgrade | Auth isolation maintained; continuation safely rebuilt; required protocol regression cases pass on recorded versions. |

T01–T21 are all mandatory. A capability-specific branch may be not applicable only with a documented capability
reason and a passing test of its rejection/disabled behavior; seat unavailability is BLOCKED, not not-applicable.
Cross-reference each row to executable tests and live evidence so omissions remain visible.

### 8.4 Verdict and retest loop

Tester writes PASS only when all five Section 1 criteria are met, all mandatory rows are satisfied, every seat has its
required live evidence and graphical/deploy gates pass. Otherwise report FAIL or BLOCKED with the exact gap.
A partial rollout may ship disabled/opt-in, but is not completion of the eight-seat goal.
After a fix, retest the failed case plus affected transition/isolation paths on the new deployed SHA; preserve the old
failure record. Builder self-review cannot substitute for the independent verdict. No implementation cleanup removes
legacy support before acceptance and explicit scope approval.

## 9. External references to verify again in Phase 0

These establish capability claims from the review, not runtime acceptance of our accounts:

- [Claude Code authentication and account directories](https://code.claude.com/docs/en/authentication)
- [Subscriptions and gateways](https://code.claude.com/docs/en/llm-gateway#subscriptions-and-gateways)
- [Gateway protocol and model discovery](https://code.claude.com/docs/en/llm-gateway-protocol)
- [MiniMax Claude Code integration](https://platform.minimax.io/docs/m-plan/claude-code)
- [OpenCode Go and other harnesses](https://opencode.ai/docs/console/harnesses/)
- [Codex authentication](https://developers.openai.com/codex/auth/)
- [Candidate proxy provider matrix](https://claude-code-proxy.raine.dev/providers/choosing-a-provider/)
- [CC Switch routing and aggregation limits](https://github.com/farion1231/cc-switch#aggregation-mode)
