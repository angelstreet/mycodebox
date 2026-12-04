# AGENTS.md

Guidance for AI coding agents working in, or installing, the `mycodebox` repository. This file holds the rules of mycodebox only
(owner 2026-12-03: one harness per project): a rule about VirtualPyTest (its devices, leases, releases, 3D models, fingerprint)
belongs in that folder's `AGENTS.md` (`~/virtualpytest/AGENTS.md`), not here.
The generic harness rules every project shares live in [docs/REFERENCE.md](docs/REFERENCE.md) and
[docs/READER-SUMMARY.md](docs/READER-SUMMARY.md): this file keeps the short form of the ones every session needs and a pointer for
the rest (owner 2026-12-04: the sheet was 47.7 KB, twice the VirtualPyTest one for a much smaller product).

## Post-deploy checks removed (owner 2026-12-03)

Mycodebox no longer runs automatic integration checks after deployment: its lane entry has `testAfter: null` and no UI review. This supersedes older instructions requiring the lane's changed-only suite or browser check after each deploy. Keep merging and deploying through the lane, and run focused tests before shipping. This does not change agent verification of a UI fix or feature, or other repositories' checks.

## Ship rule (read first, owner 2026-11-11)

After a change: run the touched tests / typecheck yourself, commit by explicit path, `git push -u origin <branch>`, then
`integrate request <branch> [--deploy frontend|server|host]`. Never ask permission for these steps and never end a turn
with an offer ("I can ...", "if you want", "should I", "want me to", "nothing is committed") for something the rules
already authorise: do it. Verify a UI fix or feature yourself with a headless browser (`scripts/live_check.py`) instead of asking the
owner to look; a cosmetic change needs no browser run. Only hard-floor items (data deletion, credentials, money, sudoers, force-push) are questions. End every
turn with a STATUS line.

**Proof by risk (owner 2026-11-25; cosmetic rule 2026-12-03):** a cosmetic change (wording, layout, CSS, spacing, docs) needs no
browser run: no temporary dashboard, no screenshot on the deployed URL, no release note. Ship it. A fix or feature on the web UI =
a headless check on the deployed URL after the deploy, with the screenshot path and the URL in the closing text
([REFERENCE](docs/REFERENCE.md#proof-by-risk-owner-2026-11-25)).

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

**Summary before the STATUS (owner 2026-11-28).** A turn that ends `done`, `failed`, `blocked`, `needs-manager` or
`needs-owner` carries a `Summary:` block for the owner, after your answer and before `Verification:` and the STATUS line: 1 to 10
short lines (160 characters each at most) in plain words: what happened, what it means, what the owner must do, if anything. No ids,
hashes, paths, branch names or commands in it. Missing or too long, the done-check sends it back once. A stop that is the owner's
writes it as labelled lines in everyday words (`What happened:` · `You decide:` · `Choice 1:` · `Choice 2:` · `I recommend:` ·
`If you do nothing:`), with no ids, commands, files or harness words
([READER-SUMMARY](docs/READER-SUMMARY.md#plain-words-for-the-owner-2026-11-30)).

Before you fix a filed bug, run `found-bug --claim <id>` (exit 3: someone else is fixing it).

**Goal first, verification last (owner 2026-11-11).** A task opens and closes with the same list.

- **First**: before any work, the task has `Goal: <one sentence>` and `Done when:` with 1 to 5 numbered lines, each checkable by something other than you: a fact the harness holds (merged, deployed, bug resolved), a command or URL with a pass / fail result, or an observation with an artefact (run id, report link, frame). The brief did not give them: write them yourself as the first thing you say, then work. A line you cannot check is rewritten, not dropped.
- **Time box** (owner 2026-11-11): the opening also carries `Time box: <max duration>` (the brief's, else your own estimate; default 30 min for docs-only work (docs, skills, release notes, AGENTS.md: no lease, no deploy), 2 h for a fix, 6 h for a feature). At 50% with no `Done when` line passed, say so and change approach. At 100% **stop**: write the `Verification:` block as it stands and end `failed` (or `needs-manager` with what would unblock it); never extend your own time box, the manager or the owner does. Time a merge of yours sits queued in the integration lane is not on the clock (up to one box, 2 h at most). The same check failing 3 times with the same error is the same stop, whatever the clock says: a retry loop is not progress.
- **Last**: the final message ends with `Verification:` and one row per `Done when` line, in the same order and numbering: `<n>. pass | fail | not checked — <evidence that resolves, or why>`, then the STATUS line. All `pass` = `done`. Any `fail` or `not checked` = not `done` (`running`, `waiting` or `failed`). Never change the `Done when` list at the end to fit what you did; a line the owner dropped is marked "dropped by owner", not deleted.
- **Failing is not an ending** (owner 2026-11-12): before a `failed` line, investigate until you can name what broke (logs, frames, ledgers, code), or say what you checked and ruled out, and write the next approach. The line carries both: `STATUS: failed — goal not achieved: <why> · tried: <list> · cause: <what the investigation found> · plan: <next approach, who does it>`. A plan that is yours to do inside your time box is done, not written. A `failed` line without `cause:` and `plan:` is sent back once.
- **Done is about the task's goal, not the last request** (owner 2026-11-12): the `Goal` and the `Done when` list are the ones the task opened with. A side request given on the way (pause these deployments, check this, answer that) is reported in one sentence, and the turn ends on the task's true state: `running`, `waiting` or `needs-...` while a `Done when` line is open, never `done — goal: achieved (<the side request>)`. Only the owner or the manager replaces the goal, in words.
- **Done only with nothing open** (owner 2026-11-12): `done` needs `leftovers none` and `unverified none` in its closing review, bare (or `none (checked: <what>)`): anything else after none, like "none for me (...)" or "none beyond ...", counts as open (2026-11-28). A filed bug is not a finished task and an unverified item is a check not made: finish it, verify it, or end on the word that is true (`running`, `waiting`, `needs-manager`, `blocked`, `failed` with cause and plan). A bug outside the task, or one whose found-bug claim another live session holds (that work is theirs: do not claim or fix it), goes in `bugs: reported <id>` and does not hold the line. A `done` line with anything open is sent back. **The manager or the owner already moved or accepted an open item** (2026-11-29): do not take it back, redo it or reword the line; end `STATUS: needs-manager: record the accepted final result (accept_final) for <items>`. Only the record ends the pushes (REFERENCE "Accepted final result"), never a typed "accepted".
- **Release note (VirtualPyTest only) and bug record for shipped code** (owner 2026-11-13; 2026-12-03): after you merge VirtualPyTest code (not docs-only), the closing review's `docs` names the release-note entry you added (`docs/release_note/README.md`; the done-check reads the merged diff, words alone do not count) or says `release note none needed: <reason>`; mycodebox has no release notes, never write its `docs/RELEASE-NOTES.md`. If the work fixed something, `bugs:` says what: a filed bug by its id (`found-bug --resolve <id> --commit <integration id>`, then `bugs: fixed <id>`), a bug inside your own task, which is never filed, in words (`bugs: fixed — <what was broken>`); `bugs: none` after a fix needs a reason. A done line without them is sent back once.
A done line whose own words say the goal was not reached ("not valid", "no X was built", "goal not met", "0 of N") gets one wake
to restate it, and the manager is told ([REFERENCE](docs/REFERENCE.md#status-vocabulary-owner-2026-11-11)).
Goal check (owner 2026-11-11): before a done is accepted the harness asks once "Goal as given: <your first task line>. Did you reach
it? Quote the evidence for each part"; reply by restating the goal with evidence per part (file, run / integration id, screenshot,
KPI number) or keep working. A done listing 2+ filed leftovers in your own area is sent back: fix the small ones. Accepted final
(2026-11-26): when the manager accepts a partial / failed / blocked result as final, it sends `"accept_final": true`, so the
harness stops pushing the session ([REFERENCE](docs/REFERENCE.md#goal-check-owner-2026-11-11),
[REFERENCE](docs/REFERENCE.md#accepted-final-result-2026-11-26)).
A bug you find (owner, 2026-11-25): inside your goal or task, never file it: fix it, or explain in one line why you cannot (owner floor, another host); file with `found-bug` only a bug unrelated to your goal or task (another area, a live session's task), and fix a small unrelated one yourself in its own worktree when you have the repro; ideas are never filed and never built unasked (they go in your reflection answer); never end a turn with "I filed X so someone will fix it".
Filing (unrelated bugs only) needs `found-bug --title ... --why-not-fixed <other-area|live-session-task> --reason "..."`; a number
for a fix you are making on the spot is `--why-not-fixed fixing-now`. `found-bug --resolve` in a worktree that holds the bug's
record closes it once the deploy is confirmed (commit the record). The full syntax and the proof gate are in
[REFERENCE](docs/REFERENCE.md#found-bugs-owner-2026-10-28).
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

- **Batch the tool calls of one step (owner 2026-12-03, session-minimax review).** One tool call is one full-context round trip:
  the whole conversation is sent again. Measured over the MiniMax transcripts of 7 days, 86% of the turns that carried tool
  calls issued exactly one, though the runtime runs several in a single message when asked. So, for one step: one `bash` with
  `&&` (or `;`) instead of three calls, one `rg` with `| head -n` instead of many, and independent reads or edits issued
  together in the same turn. Never one call per message when the calls do not depend on each other.
- **Tasks have numbers (owner, 2026-12-03).** Every task must have a unique numeric `TASK-<number>` in its document filename,
  heading and task title. Check this repository's numbered task files and references before assigning the next unused number.
  Keep any harness `T-...` identifier as a separate technical record; it does not replace the visible task number.
  Reserve the number with `task new <slug>` (scripts/task-new.js: next free number under a lock, writes the stub in your worktree);
  the integration lane returns a branch that adds a second `docs/tasks/TASK-<n>-*.md` with a number already on the target.
- **No workers by default (owner, 2026-11-13).** A session does all the work itself: it does not start workers (`cbsession`, other
  sessions, V2 tasks) or hand work to peers unless its brief or the owner says `workers: allowed` (`cbsession -K`). Sessions waited
  hours on idle workers on easy tasks. The manager (and the workers it starts for the owner) is exempt. `cbsession` states the rule in
  every prompt and refuses a start from a session that was not started with `-K` (`CBSESSION_PARENT` / `CBSESSION_WORKERS_OK`;
  `-A` automation is exempt).
- Node 20+, ES modules, one runtime dependency (`ws`). No build step: `server.js` serves `public/` as is.
- **A small ask is a small change** (owner 2026-12-03: "every session I ask to code even a small change takes 30 min plus"). Do
  what was asked and nothing around it: no extra docs, task files, refactors or renamed tests. A change over a few files, or one
  that needs a second deploy, is a new ask: say it in the STATUS line instead. Merge `origin/main` into your branch right before
  `integrate request`, at most one request per change, and when the lane returns it, fix that one cause and request once more; a
  second return is reported, not looped.
- Before `integrate request`, run only the tests you touched, by file: `npm test -- test/a.test.js test/b.test.js` (the test
  files you added or changed and those that cover the behaviour you changed); they must pass. The wider changed-only run is
  the integration lane's for other repositories; mycodebox runs none (owner 2026-12-03, see the top of this file), so do not run
  plain `npm test` first, also not after merging main into your branch. A branch the lane returns on a failing test: run that
  file, fix, request again. The full suite (`npm run test:full`) runs once a day on main as a daily check; do not run it yourself.
  In a fresh worktree run `npm ci` first: without `node_modules` the server tests fail on "Cannot find package 'ws'", which
  reads like a real failure. A change under `claude-plugin/<name>/` with its own `*.test.ts`: also run
  `claude plugin test claude-plugin/<name>`; naming test files skips the plugin tests, the lane runs them
  ([REFERENCE](docs/REFERENCE.md), "Plugin tests"). Never symlink `node_modules` from another checkout: `npm ci` empties the
  link's target (2026-11-28, it crash-looped the live dashboard); `cbsession` copies it. At most two big test runs share the
  host: a third waits for a ticket (`scripts/test-run.js`), one of the two being the integration lane's
  ([REFERENCE](docs/REFERENCE.md#test-tickets-the-lanes-own)).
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
  integration lane's test run. Claude hooks on codebox (the `kill-search` rule of `scripts/session-guard-hook.js` and
  `~/.claude/hooks/kill-guard.py`) refuse them, as does a kill of pids found by a host-wide search: list, check each pid
  is yours, then `kill <pid>` by number.
- Never write work-in-progress into the live checkout (`~/ghosty-sessions`): it blocks deploys and risks committing
  secrets. Work in a worktree: a session started from the dashboard or by `cbsession` already opens in its own
  (`~/ghosty-sessions-<name>`), with the packages installed.
- Run long jobs (runs, suites, builds, deploys) in the foreground of a background shell the harness tracks, so the
  session is woken when they end. Never `nohup`, `setsid`, `disown` or a trailing `&`: the harness cannot see those
  jobs. If you must wait on one, name its pid, log file, run id or deploy id in the `STATUS: waiting` line (`own-jobs.js`).
- Integration (round 13): commit on your own branch, push the branch, then hand off to the integration lane with
  `integrate request <branch> [--deploy frontend|server|host|full]`. Never merge into the target branch, push the target or run the
  deploy script yourself (a docs-only branch needs no `--deploy`); the lane merges, tests, pushes, waits for CI and deploys, then
  tells you the result. After `integrate request`, keep working on the next independent item of your task; only when nothing is
  left that does not depend on the result, end the turn with `STATUS: waiting: integration <id>` (the lane wakes you with the
  result); if you must block on it, use one `integrate wait <id>` (run_in_background), never poll `integrate status` in a loop
  (each poll is a model call: token audit 2026-11-28); a returned request is fixed on your branch and requested again. Never ask
  the owner, or end a turn waiting on anyone, for a merge or PR decision: run `integrate request`, then continue. The lane
  mechanics, the external (`--mac`) hand-off and the cloud gate are in
  [REFERENCE](docs/REFERENCE.md#integration-lane-round-13-owner-2026-10-18).
- Bugs outside your scope (owner 2026-10-28; fix-first rule owner 2026-11-11): when you hit a bug that is not yours (an endpoint
  that errors, a pre-existing failure, a tool that misbehaves), fix it yourself, in your own worktree, when the fix is small and
  clear and you already have the context; ship it with `integrate request` and say so in the `bugs:` field. File it with
  `found-bug` only when the fix is large, needs another area, host or credentials, or belongs to a live session's task. The proof
  gate, the full filing syntax and the file-it-only-when-large rule are in
  [REFERENCE](docs/REFERENCE.md#found-bugs-owner-2026-10-28). Never leave it in a closing line ("could not", "returned an error",
  "unrelated", "pre-existing"). A `STATUS: done` line ends with `bugs: none | fixed <what> | reported <id>`; without it the
  done-check pushes once per 12 h.
- Closing review before any `STATUS: done` (owner 2026-11-10): before the done line, do it yourself — (1) **Docs**: update
  every doc or skill your change makes stale now, in the repo; never leave a draft in a scratchpad. (2) **Leftovers**: finish each
  one now (a filed bug of your task is still a leftover until fixed; one another live session has claimed is theirs,
  `bugs: reported <id>`). (3) **Unverified**: name what you did not verify. Improvement ideas are not part of it (see "Reflection"
  below).

  The done line then carries `closing review: docs <updated list|none needed> · leftovers none · unverified none`,
  e.g. `STATUS: done — X merged · closing review: docs REFERENCE.md · leftovers none · unverified none · bugs: none`. A done line
  without it gets one automatic push from the done-check; anything else under `leftovers` or `unverified` means the status is not
  `done` ([REFERENCE](docs/REFERENCE.md#closing-review-owner-2026-11-10)).
- **Reflection after an accepted done** (owner 2026-11-26): suggestions for improvement (anything beyond the task's goal) are not leftovers: do not build or file them unasked, do not list them in the closing review. A session with a suggestion awaiting its first verdict is never done: any turn that lists one, in any words, asked or not, ends `STATUS: needs-owner: improvement suggestions above, nothing built — should I do <numbers>?`, workers too. When a done is accepted with the goal met, the harness asks once: (a) leftovers of this task: fix them now; (b) suggestions under `Suggestions:`, split `Worth doing` / `Smaller` with one recommendation, or the single line `no suggestions` only when there truly were none. A recorded list answers the reflection: after triage, repeat the done line without claiming `no suggestions` if no work remains for this session. Opus triages first (yes = build, no = drop; doubts and owner-only items are parked and do not hold this session). If triage fails, the owner answers yes or no per item (`yes 1 3, no 2`, `no all`); a manager or peer cannot answer for them. A session the manager started ends `needs-manager`, never `needs-owner`; if triage fails, its manager answers. Approved items are a new task with their own `Done when` lines; when handed to a fresh builder, the original session does not build them.
- **No tester on mycodebox: review your own code** (owner 2026-11-30): no tester session is started for a mycodebox merge
  (manager.json `testerWorker.offRepos: ["mycodebox"]`). Before `integrate request`, read your own `git diff origin/main...HEAD`
  as a reviewer (bugs, broken rules, leaks) and fix what you find; the closing text says `self-review: <what you checked, what
  you fixed>`. VirtualPyTest keeps its tester
  ([REFERENCE](docs/REFERENCE.md#reflection-after-an-accepted-done-owner-2026-11-26)).
- **Sessions the manager started answer to the manager** (owner 2026-11-26): they never ask the owner and never end
  `needs-owner`: questions, decisions and suggestion lists end `needs-manager`, owner-only items included. A step only the owner
  can do shows as "needs you" on the card. The manager records yes / no per suggestion; a session the owner explicitly asked for
  (`cbsession -O`) is closed by the owner, and one the manager started is closed by the manager once it is really done.
- **Sessions an agent session started answer to it** (owner 2026-11-30): their stop is typed into the starter's pane and the card
  shows "needs starter"; a person-only step or a hard-floor item is raised to the owner from the starter's own session. The routing
  rules, the ready-to-close event and the fallback when the starter is gone are in
  [REFERENCE](docs/REFERENCE.md#sessions-the-manager-started-owner-2026-11-26) and
  [REFERENCE](docs/REFERENCE.md#sessions-an-agent-session-started-owner-2026-11-30).
- Owner-reported bug queues are drained, not negotiated (owner, 2026-10-21): work every reported problem through to
  shipped without stopping to ask "which one next?". Rank the queue yourself and take the fixes one at a time; ask only on a
  hard-floor item, a conflict between two of the owner's requests, or a request too ambiguous to act on. `STATUS: done` is only
  honest when the queue is empty.
- A session ends only when everything is finished (owner 2026-11-03, supersedes 2026-11-01): `STATUS: not fully confirmed` and
  `partial` are not end states. Finish the work, or stop with `STATUS: waiting: <system wait id>`, `blocked: <reason + what you
  tried>` or `needs-owner:` for a hard-floor item. The done-check sends a session that ends on "not fully confirmed", `partial` or
  a done line with leftovers back to finish (max 3 pushes a day, then the manager is told).
- **Pages for the owner** (owner 2026-11-28): a page, mockup or report goes out with `page publish <file.html|file.md|folder>` (stable `/p/<slug>/` URL, list at `/p/`), never a claude.ai Artifact or Claude Doc: those are private to one of three Claude accounts ([REFERENCE](docs/REFERENCE.md), "Shared pages").
- **HTML and web links open in the browser (owner 2026-12-03):** every clicked HTTP/HTTPS content link opens in the
  user's normal browser in a new tab, never in a second mycodebox app window or an embedded codebox viewer. This
  includes HTML attachments, mockups, reports, published `/p/<slug>/` pages and links served by mycodebox itself; a
  same-origin URL is not an exception. Browser UI uses native links with `target="_blank" rel="noopener"`; the desktop
  wrapper sends these links to `shell.openExternal`. Only the dashboard's own navigation and setup stay in the app.
  Preserve this rule when changing link routing, previews or the desktop wrapper; run `npm test -- test/desktop-links.test.js`
  for routing changes. A server deployment does not update an installed desktop app: verify the packaged app separately.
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


- VirtualPyTest hosts and devices (leases, `vpt-lease`, equivalent devices, routine restarts of lab units): those rules are in the
  VirtualPyTest folder, `~/virtualpytest/AGENTS.md` (moved there owner 2026-12-03); this file holds the mycodebox rules.
- Ask the owner only when (owner 2026-10-31; a session the manager started never does, it ends `needs-manager`): the item is on
  the hard floor, it blocks you, and you cannot pick a safe default. Try the software equivalent first and name what you tried in
  the question. A non-blocking item with a safe "leave as is" is not a question: leave it and mention it in your report. At most one
  open ask per session ([REFERENCE](docs/REFERENCE.md#fewer-better-owner-questions-owner-2026-10-31)).
  **A technical step is not an owner question (owner / manager 2026-11-28):** a reversible step backed by evidence (a fix, a retry, a
  merge, deploy or test step) ends `needs-manager`, never `needs-owner`. Unsure: ask Opus (`scripts/ask-opus.js`), then Fable; only
  then does it reach the owner. A confirmation a tool accepts only from a person (`user_ok`) is never filled by an agent; the server
  checks every `needs-owner` stop of an owner-started session before the owner sees it (`owner-stop-triage.js`).
  ([REFERENCE](docs/REFERENCE.md#needs-owner-stops-are-checked-first-owner--manager-2026-11-28)).

- The server has no login; Tailscale policy is the only user-access gate. Do not expose it publicly.
  The source defaults to loopback (`127.0.0.1`); follow INSTALL for private Tailscale access.
- Owner's chosen default (2026-10-11): dashboard-created and resumed Claude/Codex sessions and the manager start with
  permission prompts skipped (`--dangerously-skip-permissions`, `--dangerously-bypass-approvals-and-sandbox`) and folder trust
  pre-accepted. `AGENT_CMD_*` overrides win verbatim. V2 orchestration workers keep their own launch modes (V2 project:
  `~/mycodebox-v2/AGENTS.md`).
- Autonomy by default (owner 2026-10-14, OWNER_DECISIONS §15): the AI manager decides merges, pushes, deploys and the
  recommended option itself after an evaluation, records each decision and shows it to the owner, who corrects afterwards; it
  never answers a hard-floor item for the owner. Sessions ship through the integration lane. Who does what and the hard floor
  (deletions of data, credentials and secrets, money, customers, sudoers, destructive migrations, force-push, tags, publishing)
  are in [docs/CONTRACT.md "Who may do what"](docs/CONTRACT.md#who-may-do-what-one-rule-text) and
  [REFERENCE](docs/REFERENCE.md#autonomy-by-default-push-deploy-and-recommended-options-owner-2026-10-14).
