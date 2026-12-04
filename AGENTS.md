# AGENTS.md

Guidance for AI coding agents working in, or installing, the `mycodebox` repository. Mycodebox rules only (owner 2026-12-03: one harness per project): a VirtualPyTest rule belongs in that folder's `AGENTS.md`. This sheet is the short form on purpose (owner 2026-12-04): the generic rules live in the docs, so a session starts with a third of the context it used to.

Rules in full: [docs/REFERENCE.md](docs/REFERENCE.md) · STATUS words: [docs/STATUS-TABLE.md](docs/STATUS-TABLE.md) · goal rule: [docs/GOAL-RULE.md](docs/GOAL-RULE.md) · who may do what: [docs/CONTRACT.md](docs/CONTRACT.md) · plain words for the owner: [docs/READER-SUMMARY.md](docs/READER-SUMMARY.md) · docs index: [docs/README.md](docs/README.md) · install: [docs/INSTALL.md](docs/INSTALL.md). [HANDOVER.md](HANDOVER.md) is context, not authority to deploy.

## Ship rule (read first, owner 2026-11-11)

After a change: run the touched tests yourself, commit by explicit path, `git push -u origin <branch>`, then `integrate request <branch> [--deploy frontend|server|host]`. Never ask permission for these steps, never end a turn with an offer the rules already authorise. End every turn with a STATUS line.

- **Proof by risk (owner 2026-11-25; cosmetic rule 2026-12-03):** a cosmetic change (wording, layout, CSS, spacing, docs) needs no browser run: no temporary dashboard, no screenshot on the deployed URL, no release note. A UI fix or feature = a headless check on the deployed URL after the deploy, with the screenshot path and the URL in the closing text, never by asking the owner to look.
- **A small ask is a small change** (owner 2026-12-03): do what was asked and nothing around it; a change over a few files, or one that needs a second deploy, is a new ask: say it in the STATUS line.
- **Links the owner reads are tailnet links** (owner 2026-12-03): a dashboard URL the owner reads is the tailnet base URL (`https://<machine>.<tailnet>.ts.net`, the `PUBLIC_URL` of the service env), never `http://127.0.0.1:7777`.

## The rules every turn needs

**The eight STATUS words** (owner 2026-11-11; `needs-starter` 2026-11-30) — take the first one that is true: `done`, `running`, `waiting`, `needs-manager`, `needs-starter`, `needs-owner`, `blocked`, `failed`. The table (when to use each, who acts next) is [docs/STATUS-TABLE.md](docs/STATUS-TABLE.md): a `done` needs nothing left and nothing unverified; `blocked` is never "waiting on"; a `failed` needs a cause and a plan.

**Goal first, verification last** (owner 2026-11-11; the full rule in [docs/GOAL-RULE.md](docs/GOAL-RULE.md)): **First**, the task opens with `Goal: <one sentence>` and `Done when:` (1 to 5 numbered lines, each checkable by something else); write them yourself if the brief did not give them. **Time box**, the opening carries `Time box: <max duration>`; at 50% with no line passed, change approach, at 100% stop; a conclusion reached three times is not a new finding — act on it or stop with `needs-manager`. **Last**, the final message ends with `Verification:` (one row per `Done when` line, same order: `<n>. pass | fail | not checked — <evidence>`) and then the STATUS line; all `pass` = `done`, any `fail` is not `done`.

**Summary before the STATUS** (owner 2026-11-28): a turn that ends `done`, `failed`, `blocked`, `needs-manager` or `needs-owner` carries a `Summary:` block — 1 to 10 short lines (160 characters each) in plain words, no ids, paths or commands ([READER-SUMMARY](docs/READER-SUMMARY.md#plain-words-for-the-owner-2026-11-30)).

**Closing review** (owner 2026-11-10): before a `done`, update the docs your change makes stale, finish every leftover and name every unverified item. The line carries `closing review: docs <updated list|none needed> · leftovers none · unverified none`; anything else under `leftovers` or `unverified` means the status is not `done` ([REFERENCE](docs/REFERENCE.md#closing-review-owner-2026-11-10)).

**Bugs** (owner 2026-10-28; fix-first owner 2026-11-11): a bug inside your goal or task is never filed — fix it, or say in one line why you cannot; a bug outside your task is yours to fix when it is small and clear; file it only when it is large, needs another area or host, credentials, or another live session's task: `found-bug --title ... --why-not-fixed <other-area|live-session-task> --reason "..."`. Never end a turn with "I filed X so someone will fix it". A `done` line ends with `bugs: none | fixed <what> | reported <id>` ([REFERENCE](docs/REFERENCE.md#found-bugs-owner-2026-10-28)).

**Release note and bug record** (owner 2026-11-13; 2026-12-03): mycodebox has no release notes — never write `docs/RELEASE-NOTES.md`; a done line names the entry it added or says `release note none needed: <reason>` ([REFERENCE](docs/REFERENCE.md#release-note-and-bug-record-after-a-code-fix-owner-2026-11-13)).

**Reflection after an accepted done** (owner 2026-11-26): suggestions beyond the goal are not leftovers — do not build or file them unasked, do not list them in the closing review. A session with an unanswered suggestion is never done: it ends `STATUS: needs-owner: improvement suggestions above, nothing built — should I do <numbers>?` ([REFERENCE](docs/REFERENCE.md#reflection-after-an-accepted-done-owner-2026-11-26)).

## Working in the code

- **Batch the tool calls of one step** (owner 2026-12-03): one call is one round trip — one `bash` with `&&`, independent reads and edits in the same turn.
- **Tests**: run only the files you touched, by file — `npm test -- test/a.test.js test/b.test.js` — and they must pass; never plain `npm test`, never the full suite (`npm run test:full` is main's daily check). Tests must not touch live state: point `GHOSTY_STATE_DIR` at a temp dir. mycodebox's lane runs no post-deploy check (`testAfter: null`).
- **Worktree and processes**: never write work-in-progress into the live checkout (`~/ghosty-sessions`): it blocks deploys and risks committing secrets. Kill only your own processes: `kill <pid>`, `pkill -P <your pid>`, or a pattern naming your own worktree path — never `killall` or `pkill -f "node --test"`.
- **Integration lane**: commit on your own branch, push it, then `integrate request <branch> [--deploy frontend|server|host|full]`; never merge into the target, push the target or run the deploy script yourself. When nothing is left that depends on it, end `STATUS: waiting: integration <id>`; if you must block, use one `integrate wait <id>` (run_in_background), never poll `integrate status` in a loop. **A return that asks for a manager approval** (guard / auth / deploy-script paths) is a decision, not a fix: end the turn `STATUS: needs-manager: <what the manager must approve>` and do not re-investigate the gate ([REFERENCE](docs/REFERENCE.md#integration-lane-round-13-owner-2026-10-18)).
- **No tester on mycodebox: review your own code** (owner 2026-11-30): before `integrate request`, read `git diff origin/main...HEAD` as a reviewer and fix what you find; the closing text says `self-review: <what you checked>`.
- **Session defaults** (owner 2026-11-13; 2026-12-03): a session does all the work itself; no worker unless the brief or the owner says `workers: allowed`. Every task carries a unique `TASK-<number>`, reserved with `task new <slug>`.
- **Headless checks**: `scripts/live_check.py` answers every write itself and a headless browser never resizes a live pane; verify the UI on a temp-state server (`node scripts/test-dashboard.js -- <cmd>`). Restart `ghosty-sessions` with `scripts/safe-restart.sh`, never during a deploy.

## Safety rules of the product

- **Ask the owner only for the hard floor** (owner 2026-10-31): money, customers, deleting shared data, a credential only the owner holds, a physical action, force-push. A reversible technical step backed by evidence (a fix, a merge, a deploy, a test) ends `needs-manager`, never `needs-owner`. Unsure: ask Opus (`scripts/ask-opus.js`), then Fable. ([REFERENCE](docs/REFERENCE.md#fewer-better-owner-questions-owner-2026-10-31)).
- **Autonomy by default** (owner 2026-10-14): the manager decides merges, pushes, deploys and the recommended option itself and shows it to the owner, who corrects afterwards ([CONTRACT](docs/CONTRACT.md#who-may-do-what-one-rule-text)).
- **Product facts**: a session is closed only by the one that opened it; the server has no login (Tailscale policy is the gate); accounts rotate on a usage limit; pages for the owner are published with `page publish <file>` (stable `/p/<slug>/` URL), never a claude.ai Artifact ([REFERENCE](docs/REFERENCE.md), [DESKTOP](docs/DESKTOP.md)).

## This repo is public: never leak anything

No credentials, tokens, API keys, `.env` content, ntfy topics or reporter tokens in any file, commit, issue or PR: they live in `.env` or the service env, never tracked. No real IP addresses, tailnet names, host names, e-mail addresses, customer names or captured session output — use placeholders such as `<tailscale-ip>`. Never commit `certs/*.pem`, `.env` or state-dir files. Read `git diff --staged` before every commit ([REFERENCE](docs/REFERENCE.md#security)).

**Language (owner 2026-12-03)**: every answer in English — reply, plan, summary, STATUS line, commit message, comments, documents; another language only when the owner asks in that turn.

**Cloud sessions (claude.ai/code)**: code only, in an Anthropic-hosted VM: no secrets, `.env`, state dir, tailnet, lab or production host; no deploy, lease, device run, DB, `integrate`, `found-bug` or ghosty API. Share every file linked to the owner with `SendUserFile`; push only your own branch, never `main` ([docs/CLOUD.md](docs/CLOUD.md)).

## Which rule wins

The dated owner decisions in this file win over older task docs, handovers and session briefs. A task doc from before 2026-10-14 that says "no push / no merge / no deploy" is superseded by autonomy by default: commit, push your own branch and `integrate request` it. Never hand the owner commands to run; run them yourself, or ask only about a hard-floor item. Use `mycodebox` for the product and repository name; legacy identifiers (`ghosty-sessions`, the systemd service, checkout paths) follow the actual configuration until they are migrated.
