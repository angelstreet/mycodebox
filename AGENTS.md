# AGENTS.md

Guidance for AI coding agents working in, or installing, the `mycodebox` repository.

## Post-deploy checks removed (owner 2026-12-03)

Mycodebox no longer runs automatic integration checks after deployment: its lane entry has `testAfter: null` and no UI review. This supersedes older instructions requiring the lane's changed-only suite or browser check after each deploy. Keep merging and deploying through the lane, and run focused tests before shipping. This does not change agent verification of a UI fix or feature, or other repositories' checks.

## Ship rule (read first, owner 2026-11-11)

After a change: run the touched tests / typecheck yourself, commit by explicit path, `git push -u origin <branch>`, then
`integrate request <branch> [--deploy frontend|server|host]`. Never ask permission for these steps and never end a turn
with an offer ("I can ...", "if you want", "should I", "want me to", "nothing is committed") for something the rules
already authorise: do it. Verify UI yourself with headless Playwright (skill `vpt-headless-verify`) instead of asking the
owner to look. Only hard-floor items (data deletion, credentials, money, sudoers, force-push) are questions. End every
turn with a STATUS line.

**UI review is automatic (owner / manager 2026-11-25):** the lane and ghosty review graphical work themselves; fix what the table says and ask again; never skip, edit or grade the review ([REFERENCE](docs/REFERENCE.md#ui-review-gate-owner-2026-11-25)).

**Proof by risk (owner 2026-11-25):** cosmetic (wording, layout, CSS, docs) = no e2e; a fix or feature on the web UI = headless e2e on the deployed URL after the deploy, with the screenshot path and the URL in the closing text ([REFERENCE](docs/REFERENCE.md#proof-by-risk-owner-2026-11-25)).

**Links the owner reads are tailnet links (owner 2026-12-03):** a dashboard URL in any text the owner reads — the
closing text, the `Verification:` rows, the `evidence:`, a task document, a push — is the tailnet base URL
(`https://<machine>.<tailnet>.ts.net`, the `PUBLIC_URL` of the service env; read it with `tailscale serve status` or
`grep PUBLIC_URL .env`), never `http://127.0.0.1:7777` or `http://localhost:7777`. A loopback URL works on the box
and nowhere else: the owner reads the card on their phone, where `127.0.0.1` is the phone itself. A URL of another
local service keeps its address. The dashboard rewrites a loopback dashboard link when it is clicked or pushed, but
the text itself is yours to write ([REFERENCE](docs/REFERENCE.md#links-the-owner-reads-are-tailnet-links-owner-2026-12-03)).

**The eight STATUS words (owner 2026-11-11; `needs-starter` 2026-11-30). Take the first row that is true.**

| # | Word | Use it when | Never when | Who acts next |
|---|---|---|---|---|
| 1 | `done` | The goal is reached, you have the proof, nothing of yours is still running, **nothing is left and nothing is unverified** | A part is open, a bug of the task is filed and not fixed, an item is unverified, a worker or job of yours still runs, or it is "merged, not checked" | Nobody |
| 2 | `running` | Work **of yours** is still going: your background job, a worker session you started. You will be woken and continue | Nothing is actually running | Nobody; the harness wakes you |
| 3 | `waiting` | You depend on something **not yours** that ends by itself: a lane request, a deploy, a lease ticket, another session's work, a named time | You could work on something else meanwhile, or nothing will ever end it | Nobody; the harness wakes you |
| 4 | `needs-manager` | You need a decision or an answer (technical, merge, deploy, lease, design) | You have a recommendation and the choice is reversible: decide | Manager |
| 5 | `needs-starter` | Another agent session started you (the brief says which) and you need its answer: a question, a decision, your suggestion list | No session started you (the owner, the dashboard or the manager did) | The session that started you; gone: the next one up, the manager, else the owner |
| 6 | `needs-owner` | Money, customers, deleting shared data, a credential only the owner holds, a physical action, or your yes / no on an improvement suggestion the session listed | Anything else, any session the manager started (it ends `needs-manager`) and any session another session started (it ends `needs-starter`) | Owner |
| 7 | `blocked` | You **cannot work** and nothing running will fix it: someone must act (a device is dead, an access is missing) | Something is running or queued (that is `running` or `waiting`) | Manager |
| 8 | `failed` | You stopped and the goal is **not** reached after you tried what you could, **and you investigated**: the line names the cause and the next plan | You have not tried, work is still running, or you have no cause and no plan yet | Manager |

Forms: `done — <what> · goal: achieved · evidence: <links / run ids / frames>`; `running: <job id / worker names> — <what is left>`; `waiting: <id / ticket / session / time>`; `needs-starter: <the question or decision for the session that started you>`; `blocked: <what stops you> · tried: <list> · need: <who must do what>`; `failed — goal not achieved: <why> · tried: <list> · cause: <what you found> · plan: <next approach, who does it>`. "blocked: waiting on ..." is never right. A green / pass / proven claim carries its evidence.

**Summary before the STATUS (owner 2026-11-28).** The final message of a turn that ends `done`, `failed`, `blocked`, `needs-manager` or `needs-owner` carries a summary for the owner, placed after your answer and before `Verification:` and the STATUS line: a line `Summary:` and then 1 to 10 short lines (160 characters each at most) in plain words: what happened, what it means, what the owner must do, if anything. No ids, hashes, paths, branch names or commands in it. The reader shows it above the STATUS and the play button reads only it. A `running` or `waiting` turn may carry one. Missing or too long, the done-check sends it back once ([READER-SUMMARY](docs/READER-SUMMARY.md)).

**What reaches the owner is in plain words (owner 2026-11-30: "i dont understand so i cannot answer").** A stop that is the owner's (an owner-started
session's `needs-owner`, or a person-only step of a manager-started one) writes its `Summary:` block as these labelled lines, in everyday words,
with no ids, commands, files, setting names or harness words: `What happened:` · `You decide:` · `Choice 1: <answer> - <what then happens>` ·
`Choice 2: ...` · `I recommend: choice <n>, because ...` · `If you do nothing: ...`. The block replaces the technical line on the owner's screen
and phone. One that fails is sent back (2 a day at most; shown as written if no new answer in 15 min). The manager's own questions follow the
same rule and need `--if-nothing`. A `needs-manager` line is not for the owner, and the dashboard says so ([READER-SUMMARY](docs/READER-SUMMARY.md#plain-words-for-the-owner-2026-11-30)).

Before you fix a filed bug, run `found-bug --claim <id>` (exit 3: someone else is fixing it).

**Goal first, verification last (owner 2026-11-11).** A task opens and closes with the same list.

- **First**: before any work, the task has `Goal: <one sentence>` and `Done when:` with 1 to 5 numbered lines, each checkable by something other than you: a fact the harness holds (merged, deployed, bug resolved), a command or URL with a pass / fail result, or an observation with an artefact (run id, report link, frame). The brief did not give them: write them yourself as the first thing you say, then work. A line you cannot check is rewritten, not dropped.
- **Time box** (owner 2026-11-11): the opening also carries `Time box: <max duration>` (the brief's, else your own estimate; default 30 min for docs-only work (docs, skills, release notes, AGENTS.md: no lease, no deploy), 2 h for a fix, 6 h for a feature). At 50% with no `Done when` line passed, say so and change approach. At 100% **stop**: write the `Verification:` block as it stands and end `failed` (or `needs-manager` with what would unblock it); never extend your own time box, the manager or the owner does. Time a merge of yours sits queued in the integration lane is not on the clock (up to one box, 2 h at most). The same check failing 3 times with the same error is the same stop, whatever the clock says: a retry loop is not progress.
- **Last**: the final message ends with `Verification:` and one row per `Done when` line, in the same order and numbering: `<n>. pass | fail | not checked — <evidence that resolves, or why>`, then the STATUS line. All `pass` = `done`. Any `fail` or `not checked` = not `done` (`running`, `waiting` or `failed`). Never change the `Done when` list at the end to fit what you did; a line the owner dropped is marked "dropped by owner", not deleted.
- **Failing is not an ending** (owner 2026-11-12): before a `failed` line, investigate until you can name what broke (logs, frames, ledgers, code), or say what you checked and ruled out, and write the next approach. The line carries both: `STATUS: failed — goal not achieved: <why> · tried: <list> · cause: <what the investigation found> · plan: <next approach, who does it>`. A plan that is yours to do inside your time box is done, not written. A `failed` line without `cause:` and `plan:` is sent back once.
- **Done is about the task's goal, not the last request** (owner 2026-11-12): the `Goal` and the `Done when` list are the ones the task opened with. A side request given on the way (pause these deployments, check this, answer that) is reported in one sentence, and the turn ends on the task's true state: `running`, `waiting` or `needs-...` while a `Done when` line is open, never `done — goal: achieved (<the side request>)`. Only the owner or the manager replaces the goal, in words.
- **Done only with nothing open** (owner 2026-11-12): `done` needs `leftovers none` and `unverified none` in its closing review, bare (or `none (checked: <what>)`): anything else after none, like "none for me (...)" or "none beyond ...", counts as open (2026-11-28). A filed bug is not a finished task and an unverified item is a check not made: finish it, verify it, or end on the word that is true (`running`, `waiting`, `needs-manager`, `blocked`, `failed` with cause and plan). A bug outside the task, or one whose found-bug claim another live session holds (that work is theirs: do not claim or fix it), goes in `bugs: reported <id>` and does not hold the line. A `done` line with anything open is sent back. **The manager or the owner already moved or accepted an open item** (2026-11-29): do not take it back, redo it or reword the line; end `STATUS: needs-manager: record the accepted final result (accept_final) for <items>`. Only the record ends the pushes (REFERENCE "Accepted final result"), never a typed "accepted".
- **Release note and bug record for shipped code** (owner 2026-11-13): after you merge code (not docs-only), the closing review's `docs` names the release-note entry you added (VirtualPyTest `docs/release_note/README.md`, mycodebox `docs/RELEASE-NOTES.md`; the done-check reads the merged diff, words alone do not count) or says `release note none needed: <reason>`. If the work fixed something, `bugs:` says what: a filed bug by its id (`found-bug --resolve <id> --commit <integration id>`, then `bugs: fixed <id>`), a bug inside your own task, which is never filed, in words (`bugs: fixed — <what was broken>`); `bugs: none` after a fix needs a reason. A done line without them is sent back once.
A done line whose own words say the goal was not reached ("not valid", "no X was built", "goal not met", "0 of N") gets one wake
to restate it, and the manager is told ([REFERENCE](docs/REFERENCE.md#status-vocabulary-owner-2026-11-11)).
Goal check (owner 2026-11-11): before a done is accepted the harness asks once "Goal as given: <your first task line>. Did you reach it? Quote
the evidence for each part"; reply by restating the goal with evidence per part (file, run / integration id, screenshot, KPI number) or keep
working. A done listing 2+ filed leftovers in your own area is sent back: fix the small ones ([REFERENCE](docs/REFERENCE.md#goal-check-owner-2026-11-11)).
Accepted final (2026-11-26): when the manager accepts a partial / failed / blocked result as final, it sends that decision with
`"accept_final": true` (or records it with `POST /api/manager/accept-final/<session>`), so the harness stops pushing the session.
A manager message to a session stopped on a done line with open items is refused (409) until it says `"accept_final": true` or `false`
([REFERENCE](docs/REFERENCE.md#accepted-final-result-2026-11-26)).
A bug you find (owner, 2026-11-25): inside your goal or task, never file it: fix it, or explain in one line why you cannot (owner floor, another host); file with `found-bug` only a bug unrelated to your goal or task (another area, a live session's task), and fix a small unrelated one yourself in its own worktree when you have the repro; ideas are never filed and never built unasked (they go in your reflection answer); never end a turn with "I filed X so someone will fix it".
Filing (unrelated bugs only) needs `found-bug --why-not-fixed <other-area|live-session-task> --reason "..."`; a number for a fix you are making on the spot is `--why-not-fixed fixing-now` (held for you only while your session is live, 4 h at most). `found-bug --resolve` in a worktree that holds the bug's record closes it once the deploy is confirmed (commit the record). "Needs live tuning on a device" is not a reason: the intake answers 400 with the rule; claim the device (`vpt-lease claim <env> --any <group> --wait`) and fix it.
This overrides the built-in "commit only when asked" default; a ghosty watcher pushes once per
closing text (at most 2 a day) a session that ends on such an offer with unpushed work (docs/REFERENCE.md "Done check").
Who may commit, push, merge, deploy, restart or close a session, and the hard floor, are stated once:
[docs/CONTRACT.md "Who may do what"](docs/CONTRACT.md#who-may-do-what-one-rule-text). Where this file says less, that section wins.

Use `mycodebox` for the product and repository name in instructions, documentation and visuals.
Legacy technical identifiers such as the `ghosty-sessions` package, systemd service and existing checkout paths
must match the actual configuration until they are migrated.

- **Start here:** [documentation index](docs/README.md). Read the [agent contract](docs/CONTRACT.md) before changes or installation.
- **Install/configure:** [docs/INSTALL.md](docs/INSTALL.md) is the canonical runbook, including Tailscale access and verification.
- **Use the product:** [README.md](README.md), then [docs/USAGE.md](docs/USAGE.md).
- **Find code and contracts:** [repository map](docs/MAP.md) and [technical reference](docs/REFERENCE.md). [HANDOVER.md](HANDOVER.md) is development context, not live configuration or authority to deploy.

## Language (owner 2026-12-03)
Every answer is in English: the reply, the plan, the summary, the STATUS line, the commit message, the code comments
and the documents. When the owner writes in another language, the answer is still in English; another language is used
only when the owner asks for it in that turn. The reply language of Claude Code is set by `language: english` in
`.claude/settings.json` (in the repo, so every clone has it) and in `~/.claude/settings.json` (the machine, for the
sessions started outside a repository); this rule covers the other runtimes (minimax, codex, opencode) and everything a
session writes.

## This repo is public: never leak anything

- No credentials, tokens, API keys, private keys, VAPID keys, `.env` content, ntfy topics or reporter tokens, in any
  file, commit, issue or PR. They live in `.env`, in `$GHOSTY_STATE_DIR` (default `~/.local/state/ghosty`) or in the
  service environment, none of which is tracked.
- No real IP addresses, tailnet names, host names, e-mail addresses, customer names or captured session output. Use
  placeholders such as `<tailscale-ip>`. In tests use obvious fakes.
- Never commit `certs/*.pem`, `.env`, anything from the state dir, or `stalls.jsonl`-style logs.
- Read `git diff --staged` before every commit and check for the above.

## Cloud sessions (claude.ai/code, `claude --cloud`; owner 2026-11-28)

`CLAUDE_CODE_REMOTE=true` means you run in an Anthropic-hosted VM, not on codebox. There: code only.
- Share every file linked to the owner with `SendUserFile`, including relative assets used by HTML pages. Codebox downloads those exact shared files into private storage; VM paths alone and VM localhost links cannot transfer a file. Share it again after changing it. Never commit private deliverables to this public repository.
- First run `bash scripts/cloud-setup.sh` (idempotent); test what you touch ("Working in the code").
- No secrets, `.env`, state dir, tailnet, lab or production host; no deploy, lease, device run, DB, `integrate`, `found-bug`
  or ghosty API (none is reachable, and none may be made reachable).
- Push only your own branch (`claude/<slug>`), never `main`; end with the branch name. Codebox queues it
  (`integrate request <branch> --repo mycodebox --mac cloud-<slug>`): [docs/CLOUD.md](docs/CLOUD.md).

## Which rule wins

The dated owner decisions in this file win over older task docs, handovers and session briefs where they differ. A task
doc from before 2026-10-14 that says "no push / no merge / no deploy" or "the owner merges" is superseded by autonomy by
default (below): commit, push your own branch and `integrate request` it; the lane merges, pushes the target and deploys.
Never hand the owner commands to run; run them yourself, or ask only about a hard-floor item.

## Working in the code

- **Tasks have numbers (owner, 2026-12-03).** Every task must have a unique numeric `TASK-<number>` in its document filename,
  heading and task title. Check this repository's numbered task files and references before assigning the next unused number.
  Keep any harness `T-...` identifier as a separate technical record; it does not replace the visible task number.
- **No workers by default (owner, 2026-11-13).** A session does all the work itself: it does not start workers (`cbsession`, other
  sessions, V2 tasks) or hand work to peers unless its brief or the owner says `workers: allowed` (`cbsession -K`). Sessions waited
  hours on idle workers on easy tasks. The manager (and the workers it starts for the owner) is exempt. `cbsession` states the rule in
  every prompt and refuses a start from a session that was not started with `-K` (`CBSESSION_PARENT` / `CBSESSION_WORKERS_OK`;
  `-A` automation is exempt).
- Node 20+, ES modules, one runtime dependency (`ws`). No build step: `server.js` serves `public/` as is.
- **A 3D model is made with Forma, never with Blender Python** (owner, 2026-12-03). The skill is `vpt-3d`
  (`~/virtualpytest/docs/agent/skills/vpt-3d/SKILL.md`), the one entry point is
  `~/virtualpytest/scripts/agent/forma3d.sh` and the MCP server `forma` (`eval`, `inspect`, `tx`, `export`) is
  registered for the VirtualPyTest project. Blender costs about 1.3 s per cold evaluation and ~300 k LLM tokens per
  part. A model is a `.forma` script plus the exported file, evaluated strict (`WT=ok`, `NM=0`). Forma is
  GPL-3.0-or-later: fine for an internal model, a copyleft question when it ships inside a closed-source product.
- **A small ask is a small change** (owner 2026-12-03: "every session I ask to code even a small change takes 30 min plus"; the 5h-week-claude session
  turned a "show 5h and weekly" question into 4 parts, 3 deploys and 47 min). Do what was asked and nothing around it: no extra docs, task
  files, refactors or renamed tests. A change over a few files, or one that needs a second deploy, is a new ask: say it in the STATUS line instead.
  Merge `origin/main` into your branch right before `integrate request` (conflicts show in seconds, not as a lane return), at most one
  request per change, and when the lane returns it, fix that one cause and request once more; a second return is reported, not looped.
- Before `integrate request`, run only the tests you touched, by file: `npm test -- test/a.test.js test/b.test.js` (the test
  files you added or changed and those that cover the behaviour you changed); they must pass. The wider changed-only run is
  the integration lane's: for mycodebox it runs right after the deploy (ship first, test after, owner 2026-11-30: a red run
  returns your request to fix forward), for other repos before the merge, so do not run plain `npm test` first, also not after merging main into
  your branch (owner-triaged 2026-11-30: a 54 min fix spent about 45 min waiting on such runs). A branch the lane returns on a
  failing test: run that file, fix, request again. The full suite (`npm run test:full`) runs once a day on main as a daily
  check; do not run it yourself. In a fresh worktree run `npm ci` first: without `node_modules` the
  server tests fail on "Cannot find package 'ws'", which reads like a real failure (`npm test` now stops before any test with
  "packages not installed ... run `npm ci`"; a server test run directly stops at once with "server crashed at start").
  A change under `claude-plugin/<name>/` with its own `*.test.ts`: also run `claude plugin test claude-plugin/<name>`.
  Naming test files skips the plugin tests; the lane runs them ([REFERENCE](docs/REFERENCE.md), "Plugin tests").
  Never symlink `node_modules` from another checkout: `npm ci` empties the link's target (2026-11-28, it crash-looped the live
  dashboard); `cbsession` copies it.
  At most two big test runs share the host: a third waits for a ticket (owner, 2026-10-20; `scripts/test-run.js`). One of the
  two is the integration lane's, so sessions' big runs take turns on the other ([REFERENCE](docs/REFERENCE.md#test-tickets-the-lanes-own)).
- Tests must not touch live state: point `GHOSTY_STATE_DIR` at a temp directory, and never write the live
  `layout.json`.
- A headless check on a running dashboard goes through `scripts/live_check.py` (it answers every write itself unless you allow it). The server
  also refuses `PUT /api/layout` from a `HeadlessChrome` user agent (2026-11-30); to test saving, use a temp-state server with `GHOSTY_HEADLESS_LAYOUT=1`.
- A headless browser never resizes a live pane (2026-11-27): the server refuses `POST /api/resize/<s>` from a `HeadlessChrome` user agent except for
  throwaway `zz-` sessions (`GHOSTY_HEADLESS_RESIZE=1` on a temp test server). Stubbing `/api/sessions` does not hide live cards: the list comes over
  the `/ws/status` websocket. Verify UI on a temp-state server (`node scripts/test-dashboard.js -- <cmd>`), or block `/ws/status` with `route_web_socket` and a silent handler
  (`lambda ws: None`): a sync-API handler that calls `ws.close()` stalls the Playwright run (2026-11-28).
- The service is `ghosty-sessions` (systemd). Restart it with `scripts/safe-restart.sh`, never during a deploy.
  The guard requires a fresh successful deploy snapshot and refuses unknown or active deployment state.
- Kill only your own processes: `kill <pid>`, `pkill -P <your pid>`, or a pattern naming your own worktree path. Never
  `killall` or `pkill -f "node --test"`-style patterns: the host is shared, and on 2026-10-20 one killed the
  integration lane's test run. Claude hooks on codebox (the `kill-search`
  rule of `scripts/session-guard-hook.js`, and `~/.claude/hooks/kill-guard.py` as its backup) refuse them. A kill of pids found by a host-wide search is refused too
  (`for p in $(pgrep ...); do kill $p`, even with a filter in the loop): list, check each pid is yours, then `kill <pid>` by number.
- Never write work-in-progress into the live checkout (`~/ghosty-sessions`): it blocks deploys and risks committing
  secrets. Work in a worktree.
- Run long jobs (runs, suites, builds, deploys) in the foreground of a background shell the harness tracks, so the
  session is woken when they end. Never `nohup`, `setsid`, `disown` or a trailing `&`: the harness cannot see those
  jobs. If you must wait on one, name its pid, log file, run id or deploy id in the `STATUS: waiting` line; the manager
  watches it and wakes the session when it ends (`own-jobs.js`).
- Integration (round 13): commit on your own branch, push the branch, then hand off to the integration lane with
  `integrate request <branch> [--deploy frontend|server|host|full]`. Never merge into the target branch, push the target
  or run the deploy script yourself (a docs-only branch needs no `--deploy` and no lease: the lane merges it in about 30 s with no
  CI or deploy wait, owner 2026-11-14); the lane merges, tests, pushes, waits for CI and deploys, then tells you the result.
  After `integrate request`, keep working on the next independent item of your task (validation runs, tests, other fixes, the
  leases you need); a docs-only or already-pushed integration never blocks device or validation work. Only when nothing is left that
  does not depend on the result, end the turn with `STATUS: waiting: integration <id>` (the lane wakes you with the result); if you must block on it, use one `integrate wait <id>` (run_in_background), never poll `integrate status` in a loop (each poll is a model call: token audit 2026-11-28); a returned
  request is fixed on your branch and requested again.
  A new commit on the same branch never waits for the running request: push it and run `integrate request` again at once
  (a queued request is updated; behind a running one the new request queues). Never `STATUS: waiting` in order to re-request later.
  A `--mac` / external request wakes no Mac or cloud session by itself: its output says where the result is read.
  Never ask the owner, or end a turn waiting on anyone, for a merge or PR decision: run `integrate request`, then continue, or `STATUS: waiting: integration <id>` if nothing else is left.
  See [docs/REFERENCE.md](docs/REFERENCE.md) "Integration lane".
  **Fingerprint algorithm floor (owner 2026-11-22):** the VirtualPyTest lane returns any change to the paths in `scripts/review/fingerprint_algorithm_paths.txt` unless the manager or owner approved it (`--approved-by manager`, never self-approved) and the diff or `--note` carries a passing (`**PASS**` first line) no-regression retest report (`docs/agent/navigation/retest-reports/`, modop `docs/agent/navigation/FINGERPRINT_RETEST.md`).
  A branch from a Mac or cloud session (no live session to wake) is queued with `integrate request <branch> --mac <label>`: the result is written to `<state>/integration/external-results/<id>.txt`, the manager relays it (`external-result` event) and the owner is pushed if it does not within 10 min.
  Mac / Remote Control sessions can be messaged: the manager answers `mac:<label>` asks / needs-manager / goal-check events with `SendMessage` to the session name from `ListAgents` (hard-floor items still go to the owner; an offline session is not listed: say so). Only ghosty's own tmux `/api/send` cannot reach them.
- Bugs outside your scope (owner, 2026-10-28; fix-first rule owner, 2026-11-11; `--why-not-fixed` required since the same day): when you hit a bug that is not yours (an endpoint that errors, a pre-existing
  failure, a tool that misbehaves), fix it yourself, in your own worktree, when the fix is small and clear and you already have the
  context (cheapest in tokens and most accurate: the finder knows the repro); ship it with `integrate request` and say so in the
  `bugs:` field. File it with `found-bug` only when the fix is large, needs another area, host, device or credentials, or belongs to a
  live session's task. **Proof gate (owner, 2026-11-16):** a filing needs proof it is real on current main and that you could not fix it: `--checked-main <sha>` (`git fetch; git rev-parse origin/main`, where you re-ran the repro and it still fails), taken in the repo the bug belongs to (`--repo mycodebox|virtualpytest`, else the endpoint, else your cwd repo: file a VirtualPyTest bug from a `~/virtualpytest` checkout), the exact `--error` and `--tried "one line: what you tried"`; without them `found-bug` exits 2 with the rule. A bug that no longer fails on main is fixed: do not file. An effort or time reason ("too big", "no time") or a free equivalent device in `vpt-lease inventory` sends the filing back once; a bug a commit on main may already fix is marked possibly-fixed and waits for a check before any worker. Filing syntax: `found-bug --title ... --endpoint ...
  --why-not-fixed large|other-area|host-or-device|credentials|owner-floor|live-session-task|fixing-now --reason "..." --checked-main <sha> --tried "..." --repro ... --error "<exact text>" --workaround ... --blocking yes|no` (`scripts/found-bug`: POSIX sh, on PATH on codebox, installed on a Mac like `integrate` ([docs/MAC-HOOK.md](docs/MAC-HOOK.md)); check with `found-bug --help`; if it is missing, POST the same JSON to `$GHOSTY_URL/api/bugs` with curl as shown there and say so; an unreachable manager queues the report locally and `found-bug --flush` posts it); the manager sends the bug back to you once if it looks small, and a
  worker (the bug-drain worker) only when it is large/other-area and no live session owns it. Never leave it in a closing line ("could not", "returned an error", "unrelated", "pre-existing"). A `STATUS: done` line ends
  with `bugs: none | fixed <what> | reported <id>`; without it the done-check pushes once per 12 h.
- Closing review before any `STATUS: done` (owner, 2026-11-10): the owner should never have to ask "any leftover, suggestion of
  improvement or doc to update before we close?". Before the done line, do it yourself:
  1. **Docs**: list every doc or skill your change makes stale (task doc, REFERENCE / MAP / INDEX, user guide, skill, API
     inventory, release note) and update it now, in the repo; never leave a draft in a scratchpad.
  2. **Leftovers**: finish each one now. A filed bug of your task is still a leftover until fixed; one that another live session has
     claimed is theirs (`bugs: reported <id>`). A bug unrelated to your task is filed with `found-bug` and goes in `bugs:`.
  3. **Suggestions for improvement**: not part of the closing review (see "Reflection after an accepted done" below).
  4. **Unverified**: name what you did not verify.

  The done line then carries `closing review: docs <updated list|none needed> · leftovers none · unverified none`,
  e.g. `STATUS: done — X merged · closing review: docs REFERENCE.md · leftovers none · unverified none · bugs: none`. A done line
  without it gets one automatic push from the done-check with this checklist; anything else under `leftovers` or `unverified`
  means the status is not `done` ("Done only with nothing open" above; [REFERENCE](docs/REFERENCE.md) "Closing review").
- **Reflection after an accepted done** (owner 2026-11-26): suggestions for improvement (anything beyond the task's goal) are not leftovers: do not build or file them unasked, do not list them in the closing review. A session with a suggestion the owner has not answered is never done: any turn that lists one, in any words, asked or not, ends `STATUS: needs-owner: improvement suggestions above, nothing built — should I do <numbers>?`, workers too. When a done is accepted with the goal met, the harness asks once: (a) leftovers of this task: fix them now; (b) the suggestions under `Suggestions:`, split `Worth doing` / `Smaller` with one recommendation, or the single line `no suggestions`, the only answer that leaves the session done. Only the owner answers, yes or no per item (`yes 1 3, no 2`, `no all`); a manager, a peer or an automatic answer never does. The one exception is a session the manager started: it ends `needs-manager`, never `needs-owner`, and the manager answers its suggestions (a peer or an automatic answer still never does). Approved items are a new task with their own `Done when` lines.
- **A tester only tests, then closes** (owner 2026-11-30): a `tester-*` session that recorded its verdict gets a short reflection question of its own: it lists suggestions and builds none. Opus judges them as anyone's; the approved ones go to the manager, who starts a Sonnet builder. The tester never writes code and closes after its done line.
- **No tester on mycodebox: review your own code** (owner 2026-11-30: "tester off for the mycodebox project only, we ask the agent to review its code since it is a dev project"): no tester session is started for a mycodebox merge (manager.json `testerWorker.offRepos: ["mycodebox"]`). Before `integrate request` on mycodebox, read your own `git diff origin/main...HEAD` as a reviewer (bugs, broken rules, leaks) and fix what you find; the closing text says `self-review: <what you checked, what you fixed>`. VirtualPyTest keeps its tester.
  **Opus decides the list (owner 2026-11-27; rule 2026-11-30: "if technical opus does, if it is a new feature or impacts the frontend in terms of adding or removing i am asked"):** the server sends the open items to one separate Opus call (`suggestion-triage.js`). Opus answers `YES` or `NO` for everything technical (fixes, tests, refactors, logs, checks, docs, scripts, CI, harness rules, a secret the harness makes for its own tool, a lab-device test) and `OWNER` only for a new feature, a visible add or remove in a frontend, or a real owner floor (money, customers, publishing, the owner's own accounts, credentials or devices, deleting real data, a physical action); it never answers doubt. The keyword floors are only a hint to Opus; a `YES` on a keyword-flagged item, and any Opus doubt, get one Fable read under the same rule: Fable's yes / no / owner decides; Fable unsure or down, a doubt takes the proposed answer (no when none) and a flagged yes stays with the owner. Nothing technical waits on the owner or the manager. An owner item Opus proposes `no` is answered no and only recorded (owner 2026-11-27). Items parked before the rule are judged once under it by the 5-min sweep. Every verdict is in `manager-asks.jsonl` (`point: suggestion-triage`). A stopped or archived session's unanswered items are removed, nothing approved, and the lists show running sessions only (owner 2026-11-30). An approved item whose session is gone goes to the manager, who starts a builder or closes it dropped with a reason (`POST /api/suggestions/close`). Opus failing or `manager.json` `suggestionTriage: off` leaves the flow above.
  How it is asked and checked: [REFERENCE](docs/REFERENCE.md#reflection-after-an-accepted-done-owner-2026-11-26).
- **Sessions the manager started answer to the manager** (owner 2026-11-26: "those should not ask me since you opened you need to handle them ... if there is
  things i need to answer it has to come from your session"). This covers every session the manager started itself (`manager-owned.js`: the
  recorded starter, else `manager-children.jsonl`); a session one of those started answers to its own starter (next item), the manager only once that one is gone. Where any other line says "ask the owner", "`needs-owner`" or "only the owner answers", this one wins for them:
  - they never ask the owner and never end `needs-owner`: questions, decisions and suggestion lists end `needs-manager`, owner-only items included. No owner push,
    voice question or mockup feed item is raised for them; each ask is a manager event (`<session>:needs-manager`, a mockup `<session>:mockup`).
  - **a real owner step shows as yours** (owner 2026-11-30: "if it needs me should see needs-owner and need you"): when such a stop is a step only the owner
    can do (a filed owner question is open for it, or its `needs-owner` line is plainly person-only), the card reads needs you and it is in NEEDS YOU. "needs
    manager" is only what the manager still has to do; a technical line it answers itself stays with it ([REFERENCE](docs/REFERENCE.md#sessions-the-manager-started-owner-2026-11-26)).
  - the manager records yes / no per suggestion (`POST /api/send/<s>` `{"keys":"yes 1, no 2","by":"manager-agent"}`; recorded as the manager's, shown to the owner
    in "Decided for you"). The server refuses that for owner-started sessions, and from any other or automatic sender for every session.
  - the hard floor does not change: the manager never answers money, customers, publishing, credentials, data deletion or a physical action. It asks the owner from
    its own session with `scripts/manager-ask.js --source <s> ...`; such a session's own owner ask is refused.
  - the manager closes it once it is really done (done accepted, no suggestion open): the event `<s>:ready-to-close` arrives once (owner 2026-11-26: "it is your
    session if done you have to close it"). Nothing closes it automatically.
  - a new session that takes over a **reopened task** is started with `cbsession -R <task-id>`, so it keeps the id and the tester's verdict
    closes that reopen ([REFERENCE](docs/REFERENCE.md#task-id-harness-v2-step-1-2026-11-29)).
  - **the requester closes** (owner 2026-11-29: "if I ask manager create a session I am the one asking and I should be closing it ... if manager
    or any other agent create a session on their own will they should close it and handle it"): a session the owner explicitly asked for
    ("start a session for X", not "focus on X") is started with `cbsession -O`; it records `requestedBy: owner`, gets no `ready-to-close` and
    only the owner or its own starter may delete it (owner 2026-11-30). Questions still go to the manager. A session with no record keeps the rules above; nothing is closed on a guess.

  Owner-started sessions are unchanged. [REFERENCE](docs/REFERENCE.md#sessions-the-manager-started-owner-2026-11-26).
- **Sessions an agent session started answer to it** (owner 2026-11-30: "it should not go to me nor the manager but the agent that spawned the session").
  A session whose recorded starter is another live agent session (`cbsession` from inside a session, `startedBy` / `parent`) ends `needs-starter` for its
  questions, decisions and suggestion lists. Its stop is typed into the starter's pane (the immediate spawner, not the top of the chain) with how to answer
  (`POST /api/send/<s>` `{"keys":"...","by":"<starter>"}`); no owner push, NEEDS YOU row or manager event is raised, and the card shows **needs starter** in
  amber. A `needs-owner` or `needs-manager` line of such a session is not refused: it goes to the starter too. The starter may record yes / no on the
  session's suggestions; any other non-owner sender still gets 409. The starter raises what only the owner can answer in its own STATUS line. Starter gone:
  the next live session up the chain, else the manager for a chain the manager started, else the owner (today's route). A stop the starter
  does not answer within 30 min, or that cannot be typed into its pane, takes that route once (`starter-pending.json` keeps it over a restart). A starter
  never answers a person-only confirm (`user_ok`) or a hard-floor item for its child: it raises it to the owner from its own session (a permission
  prompt or a person-only confirm: `/api/send` refuses any agent's answer with 409).
  [REFERENCE](docs/REFERENCE.md#sessions-an-agent-session-started-owner-2026-11-30).
- Owner-reported bug queues are drained, not negotiated (owner, 2026-10-21): work every reported problem through to
  shipped without stopping to ask "which one next?". Keep the queue explicit, rank it yourself, and take the fixes one
  at a time. Ask only on a hard-floor item, a conflict between two of the owner's requests, or a request too ambiguous
  to act on. `STATUS: done` is only honest when the queue is empty.
- A session ends only when everything is finished (owner, 2026-11-03, supersedes 2026-11-01): `STATUS: not fully confirmed` and `partial` are
  not end states. Finish the work, or stop with `STATUS: waiting: <system wait id>`, `blocked: <reason + what you tried>` or `needs-owner:` for a
  hard-floor item. The done-check sends a session that ends on "not fully confirmed", `partial` or a done line with leftovers back to finish (max 3 pushes a day, then the manager is told).
- **Pages for the owner** (owner 2026-11-28): a page, mockup or report goes out with `page publish <file.html|file.md|folder>` (stable `/p/<slug>/` URL, list at `/p/`), never a claude.ai Artifact or Claude Doc: those are private to one of three Claude accounts ([REFERENCE](docs/REFERENCE.md), "Shared pages").
- **HTML and web links open in the browser (owner 2026-12-03):** every clicked HTTP/HTTPS content link opens in the
  user's normal browser in a new tab, never in a second mycodebox app window or an embedded codebox viewer. This
  includes HTML attachments (`.html` / `.htm`), mockups, reports, “open page”, published `/p/<slug>/` pages, and links
  served by mycodebox itself; a same-origin URL is not an exception. Browser UI uses native links with
  `target="_blank" rel="noopener"`; the desktop wrapper sends these links to `shell.openExternal` and denies the
  Electron window request. Only the dashboard's own navigation and setup stay in the app. Preserve this rule when
  changing link routing, previews or the desktop wrapper; run `npm test -- test/desktop-links.test.js` for routing
  changes. A server deployment does not update an installed desktop app: verify the packaged app version separately.
- UI icons come from `public/icons.js`; add an icon there instead of pasting emoji or one-off SVG.
- Match the surrounding code: terse comments that explain why, no new dependencies without a reason.

## Safety rules of the product

- Claude account rotation (owner, 2026-11-06): when the Claude account in use hits its usage limit, new sessions start
  on the next account with headroom and a session stopped on the limit is parked and resumed on it (same conversation,
  then `continue`). This restart is owner-requested and is not an auto-close. Switch: `autoSwapSessions` in
  `claude-accounts.json` (`claude-account swap off`). Logins are set up by the owner only (`claude-account login <id>`).
  The manager moves too (owner 2026-11-26): restarted fresh on the next account, never parked (REFERENCE "The manager moves too").

- Sessions are never auto-closed (owner, 2026-10-30, bug-9e811bf0; 2026-11-01): no ghosty tick sends `/exit`, `/quit` or kills a
  session on its own. Only the owner or the agent that spawned the session may close it (`DELETE /api/sessions/<s>?confirm=<s>`);
  the manager closes a session it started once it is really done (owner 2026-11-26, see "Sessions the manager started"), and any other one only when the owner
  asks for it (owner 2026-11-01). The old worker auto-close (2026-10-18) is removed;
  `workerAutoClose` in `manager.json` is ignored. [CONTRACT](docs/CONTRACT.md#who-does-each-action).
- **A session is opened by cbsession or the dashboard, and closed by the one that opened it** (owner 2026-12-03: "we should
  never have unknown ... those sessions must be closed by the one opening it"). Never start a session with raw
  `tmux new-session`: only `cbsession` (its `CBSESSION_BY`/pane opener) and the dashboard record the opener, on the tmux
  option `@ghosty_parent`. A live session the harness finds with no opener is not `unknown`: it is the manager's
  (`started_by:'host'`, shown as the manager's), the server flags it once (`unowned:<name>:<instance>`) and the manager finds who opened it and closes it.


- Equivalent resources (owner, 2026-10-31): never wait on a named host or device while an equivalent one is free. Use
  `vpt-lease claim <env> --any <group> --wait` (groups: `vpt-lease inventory <env>`, data in [docs/LEASE-INVENTORY.md](docs/LEASE-INVENTORY.md)),
  or claim the free one by name (a named `--wait` claim of a group member switches to a healthy free one at once, owner 2026-11-10;
  `--no-auto-equivalent` opts out); claim `<host>/<device>` for a device run, `<host>` only to restart or deploy the host.
- Never wait on a named device (owner, 2026-11-10): use `vpt-lease claim <env> --any <group> --wait`; never wait on a named device
  or end a turn with `STATUS: waiting: lease ...` while `vpt-lease list` shows a free-equivalent for your ticket. A named `--wait` claim
  of a group member switches at once to a healthy free member (`--no-auto-equivalent` only for hardware with its own account or
  firmware); unhealthy members (host down, device absent) are never offered. The done-check refuses such a waiting line
  ([LEASE-RULES](docs/LEASE-RULES.md), [LEASE-INVENTORY](docs/LEASE-INVENTORY.md)).
- Leases (deploys, restarts, test devices): follow [docs/LEASE-RULES.md](docs/LEASE-RULES.md). Never ask the owner about a
  lease: wait with `vpt-lease claim ... --wait` or `vpt-lease run ... -- <cmd>`; never poll, never `--force`.

- Routine device-side restart (owner, 2026-10-27): `systemctl restart <unit>` of an allowlisted vpt-* device/host service on a
  lab host the session leases is a routine step, not a forbidden topic or an owner question; it needs the host lease only.
  Allowlist: `GHOSTY_RESTART_UNITS` (default `vpt-monitor-img,vpt-host,vpt-stream*,vpt-grabber*,vpt-kpi,vpt-ble-remote@*,hid-remote@*,
  vpt-avq,vpt-archiver,vpt-timeline,vpt-audio*,vpt-monitor-audio,vpt-mediamtx`). stop, start-only, enable,
  disable, mask, daemon-reload, unit files, sudoers, `ghosty-sessions`, other units and production hosts stay floor
  ([REFERENCE](docs/REFERENCE.md), `routine-restart.js`).
  Lab-host service families (owner, 2026-10-31: the owner asked the manager to answer lab-host service restarts itself): vpt-kpi,
  the per-adapter BLE daemons (`vpt-ble-remote@*`, `hid-remote@*`), vpt-avq, vpt-archiver, vpt-timeline, vpt-audio* / vpt-monitor-audio
  and vpt-mediamtx joined the default. Same conditions: host lease only, no lease over 60 min, no `--force`, and not while a run holds
  a device lease on that host unless the unit drives no device (vpt-kpi, vpt-avq, vpt-archiver, vpt-timeline). NOT vpt-vnc,
  vpt-websockify, lircd, bluetooth.service, vpt-server, databases, nginx, `ghosty-sessions`, nor anything on a production host.

- Ask the owner only when (owner, 2026-10-31; a session the manager started never does, it ends `needs-manager`): the item is on the hard floor or physical, it blocks you, and you cannot pick a safe
  default. Before asking for a physical action (replug, power, plug a phone in, release a window on a device) try the software
  equivalent first (USB re-enumeration under the lease, restart of an allowlisted unit, reading the data another way) and name what
  you tried in the question. A non-blocking item with a safe "leave as is" is not a question: leave it and mention it in your
  report. `STATUS: waiting` / `blocked` on a deploy, lease, integration id or an ask already filed is a system wait, not a question:
  do not repeat the ask. At most one open ask per session; say what happens if the owner does not answer
  ([REFERENCE](docs/REFERENCE.md#fewer-better-owner-questions-owner-2026-10-31)).
  **A technical step is not an owner question (owner / manager 2026-11-28):** a reversible technical step backed by evidence (a fix,
  a retry, a merge, deploy or test step, an approach you recommend) ends `needs-manager`, never `needs-owner`. Unsure: ask Opus
  (`scripts/ask-opus.js`), and if Opus is unsure too, the server's check asks Fable; only then does it reach the owner. A confirmation a tool
  accepts only from a person (`user_ok`) is never filled by an agent. A VirtualPyTest dev -> prod userinterface publish is not an owner
  question (owner 2026-11-28): publish it yourself through the HTTP route with `require_evidence=true`, never the MCP confirm form
  ([CONTRACT](docs/CONTRACT.md#hard-floor) dated exceptions). The server checks every `needs-owner` stop of an
  owner-started session before the owner sees it (`owner-stop-triage.js`; switch `ownerStopTriage: off` in `manager.json`). A "go on
  with a minor choice, the owner edits after" rule is under design (2026-11-28): it is not a rule yet, `ownerStopProceed` is `off`
  (record-only), and such a stop still reaches the owner.
  The manager's own asks (`scripts/manager-ask.js`) get the same check before they are filed. ([REFERENCE](docs/REFERENCE.md#needs-owner-stops-are-checked-first-owner--manager-2026-11-28)).

- The server has no login; Tailscale policy is the only user-access gate. Do not expose it publicly.
  The source defaults to loopback (`127.0.0.1`); follow INSTALL for private Tailscale access.
- Owner's chosen default (2026-10-11): dashboard-created and resumed Claude/Codex sessions and the manager start with permission
  prompts skipped (`--dangerously-skip-permissions`, `--dangerously-bypass-approvals-and-sandbox`) and folder trust pre-accepted.
  `AGENT_CMD_*` overrides win verbatim. V2 orchestration workers keep their own launch modes and refuse bypass flags;
  the exception is MiniMax `mcode exec` workers (developers and reviewers), which run `--permission full`, started in their V2
  worktree (`--cwd` is not a sandbox: they can run any host command, the same threat model as the dashboard default; D-023).
- Autonomy by default (owner, 2026-10-14, OWNER_DECISIONS §15): the AI manager decides merges, pushes, deploys and the
  recommended option itself after an evaluation, records each decision and shows it to the owner, who corrects afterwards; it
  never answers a hard-floor item for the owner. Sessions ship through the integration lane. Who does what, the hard floor
  (deletions of data, credentials and secrets, money, customers, sudoers, units on hosts, destructive or unreadable
  migrations, force-push or history rewrites, tags, publishing) and its dated exceptions (additive migrations 2026-10-21,
  `host-unit-routine.js` 2026-10-25/26, routine lab restarts 2026-10-27/31, ...) are in
  [docs/CONTRACT.md "Who may do what"](docs/CONTRACT.md#who-may-do-what-one-rule-text); the merge evaluation in detail is
  in its Invariants and in [REFERENCE](docs/REFERENCE.md#autonomy-by-default-push-deploy-and-recommended-options-owner-2026-10-14).
  Automatic answering is on by default since round 8; every capability has a switch.
