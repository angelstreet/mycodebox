# Documentation index

mycodebox is the product and repository name. The package, systemd service and existing checkout paths still use
the legacy name `ghosty-sessions`; keep operational commands consistent with those identifiers until migrated.
Start here to choose the right guide. Examples use placeholders; replace them locally, never with private values in commits.

| Task | Read | What it owns |
|---|---|---|
| Understand the product | [README](../README.md), [goals](GOALS.md) | Overview and quick start; what the product is for and what is shipped |
| Install or configure a machine | [Installation](INSTALL.md) | Prerequisites, Tailscale, service, verification, updates and removal |
| Use the dashboard | [Usage](USAGE.md) | First session, sending replies, pause, notifications and troubleshooting |
| Test the dashboard in a browser on the codebox | [Browser testing](BROWSER-TESTING.md) | Headless Playwright: the live read-only gate, a throwaway dashboard, mocked-payload repros, screenshots and the traps |
| Run coding agents in Anthropic's cloud | [Cloud sessions](CLOUD.md) | Account, environment, setup scripts, code-only rules, starting parallel sessions, branch hand-off to the lane |
| V2 Phase-0 baseline (historical) | [Baseline inventory](v2/CURRENT_STATE.md) | Source observations before V2 was built; line references are stale |
| Find why the codebox disk is full | [Codebox storage](CODEBOX-STORAGE.md) | First checks, what filled the disk on 2026-11-30, what was removed, what is still open, safe removal |
| Preserve sessions, logs and screenshots | [TASK-71 implementation task](tasks/TASK-71-session-archive-storage.md), [retention review](LOG-RETENTION-PLAN.md) | Full capture goal, 10 TB storage target, existing MinIO versus R2 costs, daily archiving and recovery acceptance |
| Understand a session stuck on "waiting for integration" | [TASK-73 analysis](tasks/TASK-73-integration-wait-stuck.md) | Why a card keeps waiting on a lane request that already finished: the claim, the three delivery paths, the typing gates, the measured numbers and the options |
| Cover Boss's routines with Hermes | [Boss cover](BOSS-COVER.md) | Heartbeats, ledger mirror, shadow and takeover, the Boss token, the API |
| Understand the Bots tab | [Bots](BOTS.md) | What a bot is, its files, one turn from message to reply, how a turn survives a dashboard restart |
| See how the bot scores are computed | [Bot scoring by Hermes](BOT-SCORING-HERMES.md) | Score model, daily schedule, manual run and dry run |
| Find implementation code | [Repository map](MAP.md) | Components, data flow, state and test locations |
| Read how the Map view is built | [Map view](MAP-VIEW.md) | The repository as a picture: the builder, the routes, what it shows, what is left and the next goals |
| Read what the Map work did, step by step | [Map history](MAP-HISTORY.md) | The worklog: the matrix and the chain, the live layer, Harness, the graph mockup, the agent skills, the kept picture, one map per project, and what each step measures |
| Work as an agent | [AGENTS.md](../AGENTS.md), then [agent contract](CONTRACT.md) | Safety invariants, workflow, completion evidence and the one rule text for merge, push, deploy, restart, closing sessions and the hard floor ([Who may do what](CONTRACT.md#who-may-do-what-one-rule-text)) |
| Look up settings and behavior | [Technical reference](REFERENCE.md) | Environment settings, feature APIs and implementation details |
| Work hands-free (phone, car, gym) | [Voice](VOICE.md) | Voice mode page, spoken digest, notification buttons, headset controls and platform limits |
| Put a Mac's Claude Code sessions under the manager | [Mac Stop hook](MAC-HOOK.md) | Hook install, token, answer channel, privacy and how to disable |
| Install the Mac desktop app | [Desktop app](DESKTOP.md) | Electron wrapper, unsigned .dmg build, first-run address, certificate and notification behaviour |
| Configure native HTTPS | [Certificates](../certs/README.md) | Certificate files, trust and renewal |
| Try or upgrade to V2 (opt-in task engine) | [README roadmap](../README.md#current-capabilities--v2-roadmap), [Migration](v2/MIGRATION.md), [Scoring](v2/SCORING.md) | What is shipped vs planned, upgrade and rollback notes, per-model scoring report |
- [Disk cleanup](DISK-CLEANUP.md): the daily dry-run-first cleanup timer, the disk measurement table and the 90 % disk push.
- [Node1 hard-stop findings (2026-11-28)](PROXMOX-NODE1-CRASHES-2026-11-28.md): journal and netconsole evidence, lockup sysctls applied, staged hardware watchdog, owner-held items.
- [Review: the stb3 variant hour, 2026-11-13](reviews/2026-11-13-stb3-variant-hour.md): why 3 small frontend edits took an hour (timeline, slices, causes); the unpushed-branch check of `integrate request` and the lane's "nothing new" result.
- [Harness pass 2, 2026-11-11](HARNESS-PASS2-2026-11-11.md): STATUS honesty (`failed`, done-but-failed, proof evidence), grant notice, session guard hook, fix claims; design, replay numbers, Mac vs codebox.
- [Token audit](TOKEN-AUDIT.md): how to redo the audit of agent session tokens and waste for any time window (`scripts/token-audit.js`), the questions to answer and the traps; first run in [token-audit-20261128](token-audit-20261128.md).
- [Anthropic prompt-cache audit](ANTHROPIC-CACHE-AUDIT.md): how to redo the Console cache and cost audit per organisation, key, model and day (`scripts/anthropic-cache-audit.py`), match it to local call logs, and the traps found.
- [Token speed per provider and model](tasks/TASK-285-token-speed-stats.md): min / max / average tokens per second of active time, stored in the usage summary, logged, and shown in the Usage view.
- [Unified Claude Code implementation and acceptance plan](tasks/TASK-284-unified-claude-code-plan.md): one interactive CLI across subscription/API seats, safe switching, phased rollout and the separate agent’s acceptance matrix.
- [Auto router plan](tasks/TASK-286-auto-router.md): a short Sonnet call rates a new prompt's complexity, rules pick the seat, model and effort from live quota; shadow first, then an "Auto" choice.
- [Over-cap status gate](tasks/TASK-295-over-cap-status-gate.md): the context-cap rule skips a session that said `done`, handed off (`handoff`) or that waits on an integration, journals every skip, and tells a handover where to write its note.
- [Unified Claude Code seats: implementation status](UNIFIED-CLAUDE-CODE.md): the eight-seat registry, safe move route and journal, live local capability snapshot, and blockers for provider acceptance.
- [Harness v2 final plan 2026-11-29](HARNESS-V2-PLAN.md): today vs target per step with live / record-only / probe-only / proposed labels, several agents, priority and deploy-scope tables, the acceptance scenario, rollout order, measurement; plan only until the owner's go.
- [Harness map 2026-11-28](HARNESS.md): every actor and model, the process per request type as the code runs it, a proposed phase/model split with a verification matrix, the instruction-file and first-call context audit, top 10 issues, PR-sized next steps.
- [Harness review 2026-11-11](HARNESS-REVIEW-2026-11-11.md): why the owner still steps in (codebox and Mac), ten root causes with evidence, floors too wide or too narrow, ranked plan.
- [Harness review 2026-10-14](v2/reviews/HARNESS-REVIEW-2026-10-14.md): where the owner was stopped, how long sessions waited, ranked fixes (input to V2 rounds 8 and 9).
| Nightly RTSP check and replacement | [RTSP nightly](RTSP-NIGHTLY.md) | `rtsp_check.py`, the policy (public/loopback replaced, IP camera only reported), the A/V drift of the host's segment, the browser layer (every tile opened once), schedule, dry/live switch, install and rollback |
| Scheduled bug drain (every 3 h) | [Bug drain](BUG-DRAIN.md) | `bug-drain-tick.js` policy (what is dropped, ranked, started, quota gates), dry/live switch, journal numbers, install and rollback |
| Leases (who may deploy or drive a device) | [Lease rules](LEASE-RULES.md), [lease inventory](LEASE-INVENTORY.md), [central lease service](v2/LEASES-CENTRAL.md) | What to claim, waiting instead of asking, the service design and its cut-over |
| Reader mode: Brief view, agent summary, audio (proposal) | [Reader summary](READER-SUMMARY.md) | Filter list, `Summary:` format and gate, audio from the summary, phone mockup, files and tests to change |
| Scrolling a fullscreen session's terminal ("Smooth scroll") | [Scroll design](SCROLL-DESIGN.md) | Options compared with measured numbers, what shipped, the bench in `scripts/scroll-bench/` |
| Disk growth: merged worktrees, pokemon run videos | [REFERENCE, Integration lane](REFERENCE.md), [Pokemon retention](POKEMON-RETENTION.md) | Lane removes merged worktrees by itself (switch `worktreeCleanup`); the pokemon retention rule is a proposal with a dry run |
| Compare with an open-source codebox | [mycodebox vs Cloudroom](comparisons/mycodebox-vs-cloudroom.md) | Side-by-side UI and functionality of the closest open-source peer, plus the ranked list of things to adopt |
| Compare with the DeepSeek "Super-agent" harness design | [DeepSeek super-agent review](reviews/DEEPSEEK-SUPERAGENT-REVIEW.md) | Each article idea mapped to what the manager and dashboard already do, measured wake economy, ranked proposals and what does not fit |
| Understand the V2 design | [V2 architecture](v2/ARCHITECTURE.md), [verification](../V2_VERIFICATION.md) | Frozen interfaces and recorded test evidence |
| Resume development | [Handover](../HANDOVER.md) | Verification checklist and known limitations |

## Documentation contract

- Installation commands belong in INSTALL; other pages link there instead of carrying a second runbook.
- AGENTS and CONTRACT describe required behavior. REFERENCE describes implementation; it is not permission to enable an integration.
- MAP locates code. HANDOVER is context, never proof of the current machine's configuration.
- Defaults are source defaults, not claims about a deployed service. Saved state and service environment can override them.
- When changing a setting, route, dependency or user flow, update its owning page in the same change.
- Verify claims against code and tests. Record unverified external integrations explicitly. Platform task IDs refer to external history, not prerequisites or files supplied by this repository.
- Keep machine names, addresses, secrets and captured session output out of documentation and test fixtures.
