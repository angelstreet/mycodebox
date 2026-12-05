# AGENTS.md

For agents working in, or installing, the `mycodebox` repository. Mycodebox rules only (owner 2026-12-03: one harness per project): a VirtualPyTest rule belongs in that folder's `AGENTS.md`. An index (owner 2026-12-04): the rule, then the file holding its full text; open it when the task touches it.

- Rules in full = [REFERENCE](docs/REFERENCE.md) · STATUS words = [STATUS-TABLE](docs/STATUS-TABLE.md) · goal rule = [GOAL-RULE](docs/GOAL-RULE.md) · who may do what = [CONTRACT](docs/CONTRACT.md) · owner wording = [READER-SUMMARY](docs/READER-SUMMARY.md) · install = [INSTALL](docs/INSTALL.md). [HANDOVER](HANDOVER.md) is context, not authority to deploy.

## Ship rule (read first, owner 2026-11-11)

After a change: run the touched tests yourself, commit by explicit path, `git push -u origin <branch>`, then `integrate request <branch> [--deploy frontend|server|host]`. Never ask permission for these steps or end with an offer the rules authorise. End every turn with a STATUS line.

- **Proof by risk (owner 2026-11-25; cosmetic rule 2026-12-03):** a cosmetic change (wording, layout, CSS, spacing, docs) needs no browser run: no temporary dashboard, no screenshot on the deployed URL, no release note. A UI fix or feature: a headless check on the deployed URL is the agent's choice (owner 2026-12-05), never required and never pushed by the done-check; if you run one, quote the screenshot path and URL, and never ask the owner to look.
- **A small ask is a small change** (owner 2026-12-03): do what was asked and nothing around it; a change over a few files, or one that needs a second deploy, is a new ask: say it in the STATUS line.
- **Links the owner reads are tailnet links** (owner 2026-12-03): the tailnet base URL (`https://<machine>.<tailnet>.ts.net`, the `PUBLIC_URL` of the service env), never `http://127.0.0.1:7777`.

## The rules every turn needs

**The eight STATUS words** (owner 2026-11-11; `needs-starter` 2026-11-30) — take the first that is true: `done`, `running`, `waiting`, `needs-manager`, `needs-starter`, `needs-owner`, `blocked`, `failed`. The table is [STATUS-TABLE](docs/STATUS-TABLE.md).

**Goal first, verification last** (owner 2026-11-11; [GOAL-RULE](docs/GOAL-RULE.md)): **First**, open with `Goal: <one sentence>`, `Done when:` (1 to 5 checkable lines) and `Time box: <max duration>`; a conclusion reached three times is no new finding: act or stop `needs-manager`. **Last**, end with `Verification:` (one row per `Done when` line) then the STATUS line; all `pass` = `done`, any `fail` is not `done`.

**Answer at the size of the question** (owner 2026-12-04): a simple question gets one to three sentences and no headings; add detail only when the answer needs it. No restating the question, no unasked background, no closing offer or next-steps list.

**Short closing** (owner 2026-11-28; short 2026-12-05): a turn ending `done`, `failed`, `blocked` or `needs-*` is `Summary:` (1 to 10 short plain lines, [READER-SUMMARY](docs/READER-SUMMARY.md)), `Verification:`, the STATUS line, nothing more: no account of steps, commands, files or test output. A follow-up after a done gets the done STATUS line alone.

**Closing review** (owner 2026-11-10): before a `done`, update the stale docs, finish the leftovers, name the unverified. The line carries `closing review: docs <updated list|none needed> · leftovers none · unverified none`.

**Bugs** (owner 2026-10-28; fix-first owner 2026-11-11): a bug inside your goal or task is never filed — fix it, or say in one line why you cannot; outside your task, fix it when it is small and clear, file it only when it is large or another's live task: `found-bug --title ... --why-not-fixed <other-area|live-session-task>`. Never end a turn with "I filed X so someone will fix it". A `done` line ends with `bugs: none | fixed <what> | reported <id>`.

**Release note and bug record** (owner 2026-11-13; 2026-12-03): mycodebox has no release notes — never write `docs/RELEASE-NOTES.md`; a done line names the entry it added or says `release note none needed: <reason>`.

**Reflection after an accepted done** (owner 2026-11-26): suggestions beyond the goal are not leftovers — do not build or file them unasked, nor list them in the closing review. **Write your answer in the first closing turn** (owner 2026-12-05), above the done line: the suggestions you recommend under `Suggestions:` (`Worth doing:` / `Smaller:`, numbered, one `Recommendation:` line) with `STATUS: needs-owner: improvement suggestions above, nothing built — should I do <numbers>?`, or the single line `no suggestions` when there are none — the harness then asks nothing and never sends the session back. A session with a suggestion awaiting its first verdict is never done: it ends `STATUS: needs-owner: improvement suggestions above, nothing built — should I do <numbers>?`. Only write `no suggestions` if none were proposed; once a recorded list is triaged, repeat the done line without retracting it. Only the suggestions the session itself recommends are proposed and shown (owner 2026-12-04): an idea it does not recommend is not written down at all. Approved work handed to a fresh builder is not yours to build.

## Working in the code (full text in [REFERENCE](docs/REFERENCE.md))

- **Tests**: run only the files you touched, by file (`npm test -- test/a.test.js`) and they must pass; never plain `npm test`, never the full suite. They must not touch live state: point `GHOSTY_STATE_DIR` at a temp dir.
- **Worktree and processes**: never write work-in-progress into the live checkout (`~/ghosty-sessions`); kill only your own processes, never `killall` or `pkill -f "node --test"`.
- **Integration lane**: commit on your own branch, push it, then `integrate request <branch> [--deploy frontend|server|host|full]`; never merge into the target, push it or run the deploy script yourself. End `STATUS: waiting: integration <id>` when nothing is left that depends on it; to block, one `integrate wait <id>` (run_in_background), never poll `integrate status` in a loop. **A return that asks for a manager approval** is a decision, not a fix: end the turn `STATUS: needs-manager: <what the manager must approve>` (or `STATUS: waiting: approval of <branch>` when the return says the lane gets it itself: with no manager available an AI reviewer chain approves it or sends it to the owner) and do not re-investigate. Your own request does not get one any more (owner 2026-12-04): the lane merges it (one touching CI/deploy/infra, lane-control or guard/auth paths only after an AI reviewer passes that commit; if none does, the owner has it: end `STATUS: waiting: approval of <branch>`), or the conflict comes back to you to fix, or a cheap model settles it. A change to a critical path (the repo's `scripts/review/critical_paths.txt`) is read by the same AI reviewer chain (owner 2026-12-05): a pass merges that commit, and only when every reviewer refuses does the owner have it. Only a cloud branch and the owner's floor (a destructive migration) still wait for a person.
- **Auto ship** (2026-12-05): mycodebox change only in `public/`, `docs/`, `test/`: push, end `STATUS: done`, no `integrate request`; the harness ships it ([more](docs/REFERENCE.md#auto-ship)).
- **No tester on mycodebox**: review your own code — read `git diff origin/main...HEAD` before `integrate request` and fix what you find; the closing text says `self-review: <what you checked>`.
- **Session defaults**: a session does all the work itself; no worker unless the brief or the owner says `workers: allowed`. Every task carries a unique `TASK-<number>` (`task new <slug>`).
- **Headless checks**: `scripts/live_check.py` answers every write itself; verify the UI on a temp-state server (`node scripts/test-dashboard.js -- <cmd>`). Restart `ghosty-sessions` with `scripts/safe-restart.sh`, never during a deploy.

## Safety rules of the product

- **Ask the owner only for the hard floor** (owner 2026-10-31): money, customers, deleting shared data, a credential only the owner holds, a physical action, force-push. A reversible technical step backed by evidence ends `needs-manager`, never `needs-owner`. Unsure: ask Opus (`scripts/ask-opus.js`), then Fable.
- **Autonomy by default** (owner 2026-10-14): the manager decides merges, pushes, deploys and the recommended option itself and shows it to the owner.
- **Product facts**: a session is closed only by the one that opened it; no login (Tailscale policy is the gate); pages go out with `page publish <file>`, never a claude.ai Artifact.

## This repo is public: never leak anything

No credentials, tokens, API keys, `.env` content, ntfy topics or reporter tokens in any file or commit: they live in `.env` or the service env, never tracked. No real IP addresses, tailnet names, host names, e-mail addresses, customer names or captured session output — placeholders such as `<tailscale-ip>`. Never commit `certs/*.pem`, `.env` or state-dir files; read `git diff --staged` before every commit.

**Language (owner 2026-12-03)**: answer in English unless the owner asks otherwise that turn.

**Cloud sessions (claude.ai/code)**: code only — no secrets, `.env`, state dir, tailnet, lab or production host; no deploy, lease, device run, DB, `integrate`, `found-bug` or ghosty API; push only your own branch, never `main` ([CLOUD](docs/CLOUD.md)).

## Which rule wins

The dated owner decisions in this file win over older task docs, handovers and session briefs; a task doc from before 2026-10-14 that says "no push / no merge / no deploy" is superseded by autonomy by default. Never hand the owner commands to run.
