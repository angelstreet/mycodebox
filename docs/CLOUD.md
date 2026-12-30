# Cloud sessions (Anthropic-hosted coding VMs)

Owner request 2026-11-28: code fixes for mycodebox and VirtualPyTest can run in Claude Code cloud sessions
(claude.ai/code, `claude --cloud`) instead of on the codebox VM, several in parallel. This page is the runbook.

## Cloud first (owner 2026-12-30)

**Routing.** A bot's coding session starts in the cloud: `cbsession` sends it to `cloud-start` (Claude Sonnet, or the
Claude model asked with `-m`), `-p codex` to `codex-cloud-start`. It stays on codebox only with
`--local --local-reason "<why>"`; `--local` without a reason is refused, and `-S`, `-B`, `-b`, `-R` need it too. The
reason is kept in the session history (`local_reason`). `-x` prints the route. A handover or prompt file is inlined:
the VM cannot read codebox paths. `POST /api/sessions` without a browser behind it follows the same rule
(`local: true, localReason`).

**Owner starts** (`-O`, `--owner`, the dashboard) stay local as before, never wait for the cap
and are never auto-parked. They still count as working sessions for bots. An `-A` automation is not the owner.

**Unattributed launches.** `cbsession` run outside tmux without `CBSESSION_BY` (a hand-run terminal too) is a bot's
start: cloud by default, `--local` needs a reason and waits for the cap, and it is not recorded as an owner session.
From a terminal the owner adds `-O` or `--owner`.

**Local cap.** A bot's local start waits while 4 local sessions work or the 5-minute load is 6 or more, checking every
30 s, with no time limit. `manager.json` `sessionCap: { "max": 4, "load": 6 }` or `"off"`; env
`GHOSTY_SESSION_CAP_MAX`, `GHOSTY_SESSION_CAP_LOAD`, `GHOSTY_SESSION_CAP=off`. The older key `loadPerCore` is ignored.

**Auto-park.** A session whose last status is `done` and that stayed idle 45 minutes is parked (worktree kept, Resume
brings it back). Never owner sessions, sessions waiting on input, working ones, ones with an open lane request or no
recorded starter. `manager.json` `autoParkDone: { "idleMin": 45 }` or `"off"`; env `GHOSTY_AUTO_PARK_IDLE_MIN`.

**Launching bot.** Each start records `bot` (history, `cloud-sessions.jsonl`). The Bot scoring page shows Cloud-first
as this week's cloud share of a bot's sessions; the bot's own weekly yes / no shows only when there is no session.

## How it works

```
codebox                                   GitHub                         Anthropic cloud VM
-------                                   ------                         ------------------
1. push the branch to fix  ─────────────▶  branch
2. scripts/cloud-start ── claude --cloud ─────────────────────────────▶  fresh VM clones the branch
                                                                          3. bash scripts/cloud-setup.sh
                                                                          4. edit, run the tests
                                           claude/<slug>  ◀───────────── 5. push its own branch
6. on STATUS done codebox files integrate request claude/<slug> --mac cloud-<label> (cloud-ship.js; or by hand)
7. the lane merges, tests, deploys (on codebox, as for any branch)
```

The VM gets the repository and nothing else. It cannot reach codebox, the tailnet, the lab or production, so every
step that needs them (steps 6 and 7) stays on codebox. The dashboard's **Cloud** view lists each session started
with `cloud-start`.

## What you can and cannot do there

| Can (code only) | Cannot (stays on codebox) |
|---|---|
| Read and edit the code of the branch | Read `.env`, the state dir, `~/.ssh`, `~/.config` or any secret: none is in the VM |
| Install packages from public registries (npm, PyPI, GitHub) | Reach the dashboard, the lane, the tailnet, lab hosts, devices, databases or production servers |
| Run unit tests, typecheck, lint (mycodebox: only the touched files, `npm test -- test/<name>.test.js`; VirtualPyTest `pytest tests/rollout tests/shared`, `tsc`) | Deploy, restart a service, take a lease, run a device or a validation, query or migrate a DB |
| Run several sessions in parallel, each in its own VM | Run `integrate`, `found-bug` or any ghosty API (none is reachable) |
| Push its own `claude/<slug>` branch | Push `main` (branch-protected) or anyone else's branch |
| Answer follow-up messages; be taken over locally (`claude --teleport`) | Tests that need a live service, a device, a GPU or a real key: run those on codebox after the hand-off |

`cloud-start` finds `claude` itself (`CLAUDE_BIN`, else the PATH, else `~/.local/bin/claude`: the dashboard service has no
such folder on its PATH, so until 2026-12-01 no start from the New session window worked), passes it no API key, and when
`claude` quits without a session link it stops at once with what `claude` said.

A checkout that is only behind its pushed branch starts (the VM gets the newer pushed code); one with commits that are not
pushed is refused.

## How secrets stay out

- **Nothing secret is in git.** `.env`, `certs/*.pem`, the state dir and logs are never tracked (AGENTS.md "never leak"),
  so the clone the VM receives has none. The tests run on fakes and temp state dirs: they need no real key.
- **Nothing secret is in the environment.** The *Default* environment has no variables and no network secrets; never add
  any. `cloud-start` sends only the repo, the branch and the task text (write no secret in a task).
- **None of our GitHub tokens in the VM.** It pushes through Anthropic's GitHub connection of the default login; we
  created no token and copy none in. The platform does put its own credential variables in the VM (`GH_TOKEN`,
  `GITHUB_TOKEN`, cloud-provider names; seen by name only in the 2026-11-28 review): their reach is the GitHub
  connection's, so keep that connection limited to the repos cloud work needs.
- **No path into our network.** Network *Limited* (package registries, GitHub). There is no Tailscale in the VM.
- **The agent knows where it runs.** `CLAUDE_CODE_REMOTE=true`, and each repo's `AGENTS.md` "Cloud sessions" forbids
  secrets, deploys, leases, devices and DB there.
- **What comes back is read before it runs.** Code from a cloud VM reaches codebox only as a `claude/*` branch queued
  with `--mac cloud-<label>`. The lane returns such a request for manager approval before it installs or tests anything
  (its install and tests run on codebox, where the dev user's files and the tailnet are in reach); the manager reads the
  diff and approves that exact commit (a new push needs a new approval).
- **Treat a cloud branch as untrusted code**: a confused or prompt-injected agent needs no secret to do harm, only a
  pushed branch. Write no secret and no internal detail in a task (`cloud-start` logs its first line, private file).

Known limits (2026-11-28):
- The code itself is copied to Anthropic VMs while a session runs (VirtualPyTest is private): the same trust as using
  Claude Code on codebox.
- claude.ai connectors (MCP) on the account bypass the network allowlist: keep those that reach our data off for cloud work.
- The settings above are a convention: a person editing the environment could add a secret or widen the network. Never do.
- VirtualPyTest CI runs on self-hosted lab runners. Its "Deploy harness" workflow ran on every pushed branch, cloud
  branches included (fixed in the workflow 2026-11-28: `main` and PRs to `main` only), and a branch can still change a
  workflow file in its own push. Closing that needs GitHub settings (runner group limited to `main`, secrets in an
  environment restricted to `main`): an owner item.
- The pushed branch is public at once on mycodebox (a public repo), before any review: nothing private in a cloud task.
- A key once committed stays in git history even after the file is cleaned, and every clone carries it: rotate such a
  key, deleting the file is not enough (VirtualPyTest TASK-08 §4 tracks such a rotation).

## What is offloaded, what is not

| Offloaded to the cloud VM | Not offloaded |
|---|---|
| CPU, RAM, disk of the clone, installs, tests, typecheck (4 vCPU, 16 GB RAM, 30 GB+ disk per session) | Tokens: cloud sessions count toward the same plan usage limits as local ones; there is no separate VM charge |
| | The lane, deploys, device runs, leases, DB, manager: they stay on codebox |

## How many at once (measured 2026-11-30)

No documented limit, so it was measured on the `default` login: 100 sessions started with `cloud-start -m haiku` in
steps of 5, 10, 25, 50, 100 (07:47 to 07:52 Paris), each told to wait 3 × 590 s and reply OK.

- **All 100 were accepted**: no refused start, no error text.
- **Only the first 50 got a VM.** The other 50 stayed `working` with no worker (`WORKER_STATUS_UNSPECIFIED`,
  `disconnected`) for 47 min, until they were archived: a silent queue, not a refusal. About 13 other cloud sessions
  of the account were already running, so the cap is about 50 to 60 running VMs per account.
- **Cost**: weekly plan usage went from 61 % to 63 % for the whole test (cheapest model, idle waits).
- A long `sleep` in the task is blocked by the cloud agent's own rules: 10 of 50 asked how to wait instead of working.
  Give a cloud task real work, not a timer.

So plan for **at most about 50 cloud sessions running at once per login**; a start beyond that is accepted and sits
queued with no sign. Sessions are stopped with `POST https://api.anthropic.com/v1/code/sessions/<cse_id>/archive`
(OAuth bearer of the login; `session_` ids from `cloud-sessions.jsonl` become `cse_`).

## Start time and storage (measured 2026-11-30)

Two `haiku` sessions on this repo, tiny read-only task; seconds from launching `cloud-start`. A sample of two. No setup script,
npm or tests ran in them.

| Step | A | B |
|---|---|---|
| Session created | 4.8 | 6.1 |
| VM ready (environment runner started) | 6.1 | 8.1 |
| Checkout present (clone 2.1 s in A, fetch 1.1 s in B) | 8.2 | 9.3 |
| First command | 13.5 | 12.8 |

- The times come from the session's event log (`GET /v1/code/sessions/<cse_id>/events`, the `env_manager_log` entries). A logged
  "Saving setup for next time" and cloned a shallow checkout; B logged "Restored saved setup" and only fetched.
- No shared disk seen: A wrote a marker in `$HOME` and `/var/tmp`; B, started while A was unarchived, found neither. Each had its
  own boot id, a local `/dev/vda`, and no network mount among the types checked (nfs, cifs, fuse, virtiofs, 9p).
- Reused between sessions: Anthropic's [environment cache](https://code.claude.com/docs/en/cloud-environments), a filesystem
  snapshot taken at setup, rebuilt after about 7 days. Neither VM had `node_modules`.
- Archiving does not delete: A's command output was still readable through the API afterwards.

## Which login owns it

The login the start runs on is chosen when it starts (owner 2026-12-01: the default login was at its weekly limit while another had room).
From the dashboard (`POST /api/cloud-sessions`, `cloud-launch.js`) it is the first of `usableAccounts()` (`claude-accounts.js`): the
**active** login if it has headroom, else the next one in the list with headroom; a login marked used up or over its limit in its rate file
is skipped. A start that fails (no link) is tried once on the next login. The result carries `login`, and the `cloud-sessions.jsonl` line has
a `login` field (`default` when `cloud-start` runs by hand with no `GHOSTY_CLAUDE_ACCOUNT`; set `CLAUDE_CONFIG_DIR` yourself to start on a
Team login). A cloud session is on the plan of the login that started it, and its card shows on the dashboard whichever login that was. Each
login needs its own GitHub connection on claude.ai for the session to push `claude/*` branches (default: proven 2026-11-28).
No token is read or copied: only the `claude` program runs on the chosen login.

## Environment

- **Default** (exists on a Max plan; used for the 2026-11-28 proofs): network *Limited* with package managers allowed
  (GitHub, npm, PyPI ...), no variables, no secrets. Nothing else is needed: `cloud-start` adds to each
  task that the agent runs `bash scripts/cloud-setup.sh` before its first check (idempotent, a no-op outside the cloud), runs
  type-check, lint and tests itself, and leaves integration to codebox (2026-12-17: it was only in the repos' `AGENTS.md`,
  VirtualPyTest's lost it, and a session ended `blocked` with no `node_modules`).
- **Optional one-time owner step (speed only):** claude.ai/code → environment selector under the message box → the
  gear next to *Default* (or *New environment*, name `mycodebox-cloud`) → *Setup script* → paste, then *Save*:

  ```bash
  for s in "$PWD"/scripts/cloud-setup.sh /home/user/*/scripts/cloud-setup.sh; do [ -f "$s" ] && CLAUDE_CODE_REMOTE=true bash "$s" || true; done; exit 0
  ```

  The install is then cached in the environment snapshot (about 7 days) instead of running in each session
  (VirtualPyTest: about 90 s). Leave *Network access* on Limited + package managers, *Environment variables* and
  *Network secrets* empty.
- Repo setup scripts: `scripts/cloud-setup.sh` in each repo. mycodebox: Node 24 like codebox (the VM ships 22; the binary comes from the
  `node-linux-<arch>` npm package, the npm registry being allowed), then `npm ci`; after it, test only the files you
  touch, by name: `npm test -- test/<name>.test.js`. VirtualPyTest:
  a venv in `~/.venvs/vpt-cloud` with the server + host requirements and pytest, and `frontend/node_modules` with the
  CI's vitest/testing-library extras (then `pytest tests/rollout tests/shared`, `tsc --noEmit`).

## Rules (owner 2026-11-28)

No secrets, no `.env` values, no lab or production credentials in the environment, and no tailnet access into our
network. Cloud work is code only: no device runs, deploys, leases or DB. Each repo's `AGENTS.md` carries this as
"Cloud sessions"; the agent sees `CLAUDE_CODE_REMOTE=true`.

- `main` is branch-protected on both repos; a cloud agent pushes only its own `claude/<slug>` branch.
- Never add environment variables or network secrets to the environment, never widen network access to *Full* or add
  our hosts to the allowlist.
- claude.ai connectors (MCP) enabled on the account bypass the network allowlist. Keep connectors that reach our
  data off for cloud work, or tell the agent not to use them.

## Starting sessions (several in parallel)

From codebox (any session; the branch must be pushed, the VM clones the GitHub remote at that branch):

```bash
scripts/cloud-start -C ~/ghosty-sessions -l fix-foo -t "Fix ... ; run the tests"
scripts/cloud-start -C ~/virtualpytest -l fix-bar -f /tmp/task.txt
```

`cloud-start` passes `--model sonnet` (owner 2026-11-28; `-m <model>` wins; checked on 2.1.332: a cloud session started with `--model haiku` ran on
Haiku). It runs `claude --cloud` (creating a cloud session is interactive only: `--print` is refused) in a private
tmux, prints the session URL and appends one line to `$GHOSTY_STATE_DIR/cloud-sessions.jsonl`
(`at, id, url, repo, base, label, branch, login, by, task`). It adds one line to the task: push to exactly `claude/<label>`
(default label `c-<UTC time>`), and prints that branch and the hand-off command on stderr: left to choose, a session named its
own branch and codebox missed it (2026-11-28). Run it once per task for parallel agents. Interactive alternative: type
`claude --cloud "task"` in a terminal. From a phone or browser: claude.ai/code on the default login.

From the dashboard (owner 2026-11-30): **New session > cloud** (Claude only) starts the same thing for the chosen project and model; the first
message is the task (required; an attached text file goes inside the message, 60 KB over all files, here and on a cloud card; a picture is shrunk and goes in as base64 that one command saves from the session's transcript; other binaries are refused, `cloud-attach.js`), the name becomes the label, the project's current branch must be
pushed as is. `POST /api/cloud-sessions` (`cloud-launch.js`) runs `cloud-start` and logs `by: dialog`, and the dashboard opens the new
session's card. When the session ends `STATUS: done`, codebox files its lane request itself (`cloud-ship.js`, next section).

### In the dashboard (owner 2026-12-01: never redirected)

Every cloud session of the last 7 days that is not archived, on any of the configured logins, is a session card `cloud:<label>` in the same list
as the others (its repo is its project): chat view, working / waiting / done state, side panel, and a message box. The label is the one
`cloud-start` logged, else the session's title. Nothing on the dashboard links to claude.ai (the link opened "This session couldn't be found"
for anyone signed in to another of the logins).

- **No terminal.** The account cannot attach one to a cloud session, so the card is always the chat view and has no quick keys, rename,
  priority or pause. Same as a `mac:` card.
- **Text only, pictures as text.** A message goes to the session through `claude -p --cloud <id>` (stdin): the Claude program sends text only. The VM
  cannot read a file on codebox, so an attached text file goes inside the message (60 KB over all files). A picture is shrunk on codebox
  (ImageMagick `convert` to WebP: longest side 1600 px, then smaller steps down to 200 px) until its base64 is at most 24 KB
  (`CLOUD_PICTURE_MAX`, about 18 KB of picture), and goes in as one `PICTURE_<id>:<base64>` line. The message is in the session's own
  transcript on the VM, so it also carries one `grep ... ~/.claude/projects | base64 -d` command that cuts the picture out to
  `/tmp/<name>.webp`, to be opened with the Read tool. Until 2026-12-17 the session had to retype the block into a file: it skipped that
  and asked for the picture again. Codex Cloud has no such transcript and keeps the old way (JPEG, 8 KB, `CODEX_PICTURE_MAX`).
  Pictures share the 60 KB cap; one that does not fit at 200 px is refused with
  that reason. Nothing writes to the Claude account outside `claude` itself (no sign-in token use). Other binaries are refused. A long paste is sent as text, not as a file.
- **Card chips.** The line under a cloud card's input box ends with `login <name>` (the Claude login running it; on a phone that line is hidden, like for every session), and attaching a picture while a cloud card is the
  target shows a note that it is shrunk to about 18 KB (`public/cloud-note.js`). Larger pictures: options in `cloud-pictures-design.md`, none chosen.
- **Tokens.** The list's token chip and the usage line under the input are counted from the session's own records (`cloud-remote.js` scanUsage), read again
  only after a new event, at most every 30 s. They are not in the usage ledger: the Usage view's totals and costs cover local sessions only.
- **Remove** takes the card off this dashboard only; the session stays on the Claude account.
- **Files shared back to codebox.** Use `SendUserFile` for every file linked in a reply, and share it again after changing it. Codebox
  reads successful share results from the conversation and downloads the exact files through the owning login, including screenshots
  and files edited by shell commands. Copies stay outside git in `<state>/cloud-files/<session id>/`, with private directory/file modes.
  Pictures open in the reader, HTML/PDF/video links open a new tab, and shared text/code opens in the file panel. Relative paths resolve
  only among that session's shares; an ambiguous bare name needs its full path. Share an HTML page's CSS, scripts and images too, keeping
  their relative paths: relative links redirect to the page's full cloud path so assets resolve beside it. HTML and SVG have the same
  sandbox as local mockups. Up to 200 supported media/page/text files and 50 MB per session are copied; hidden paths and secret-looking
  names are refused. Every cloud-start task ends with this sharing rule (owner 2026-12-13), and opening an unshared output file sends the session one request to share it (once per file); the reader says so.
  Incoming pictures decoded from attachments (including PDF pages) are inputs, not outputs: loading their paths in the reader never sends a share request back to the session.
  Unshared files and failed transfers show an error, never a file from codebox's local filesystem. Reopen the file
  to retry a failed copy; a newer failed share does not serve the old bytes. Copies survive dashboard restarts; cloud cards still follow
  the seven-day listing window above. No public upload, repository commit, new credential or network access into codebox is needed.
- **Harness rules do not apply.** The done check, the manager, the send queue and the NEEDS YOU triage do not read or type into cloud cards.
  The only readings are `cloud-remote.js` scan: a `STATUS: needs-manager` becomes a manager item, and a `STATUS: done` files the lane request (`cloud-ship.js`).

Also listed: the **cloud group of History** (More menu > History, one group with a cloud badge, filter where = cloud; `/?cloud=1` opens it so: each session started with `cloud-start`, its task, its hand-off integration,
and "open" for one that has a card), the claude.ai/code sidebar of the login that started it, and `cloud-sessions.jsonl`. The hand-off shows
when the request used `--mac cloud-<label>` with the label given to `cloud-start -l`.
Follow-up message to a running one: `claude -p "<text>" --cloud <session-id>`; take it over locally:
`claude --teleport <session-id>`.

## Hand-off back to codebox

The cloud cannot reach the lane. **Automatic** (suggestion approved 2026-12-17 for session cloud-session-permissions): when a cloud
card's last `STATUS` is `done`, `cloud-remote.js` scan tells `cloud-ship.js`, which files the request itself:
`{ repo, branch, external: cloud-<label>, sha: head }` through the lane — the same request as the manual command below. It files
only when the repo is on the lane (`repoForUrl` from the API's source URL), the branch is a `claude/` branch pushed to GitHub with
at least one commit ahead of the target (the branch `cloud-start` told it to push is tried first, then the one the API reports: the VM's
local branch can have another name), and the lane has no queued or running request for that branch and no request for that
same head (`cloud-ship.jsonl` journal; a skip is written there with its reason). It works with no dashboard page open: for a day after a
`cloud-start`, codebox reads the list every minute. Nothing is filed while claude.ai holds the session for the owner (the card reads
`needs-owner`), nor for a session that ended on another `STATUS` or pushed nothing. When the session fixes a returned request
and ends `done` on a new head, it is filed again. Switch: `manager.json` `cloudAutoShip` `live` (default) | `dry` | `off`.
The session that started the cloud session (or the manager) can still queue the branch by hand:

```bash
integrate request claude/fix-foo --repo mycodebox --mac cloud-fix-foo      # or --repo virtualpytest
```

The lane does not hold it for being a cloud branch (owner 2026-12-05). A change that touches no sensitive path, no
critical path and no owner's floor merges on its own. A sensitive path (CI/deploy/infra, lane-control, guard/auth) or a
critical path is read by the AI approver chain; the owner is asked only when no step can pass. With the chain off, a
cloud branch that touches a sensitive path still waits for a manager. An owner floor (destructive migration, other
migrations, fingerprint, secrets, sudoers, systemd units) is read by the same chain; secret values are redacted first. Install and tests run in a sandbox (2026-11-30, `sandboxCmd` in `integration-lane.js`):
bubblewrap, home dir and `/tmp` hidden (python's user site-packages stay readable, read-only, on `PYTHONPATH`, so `python3 -m pytest` is the host's pytest, not the system 7.2), no network for the tests, `npm ci --ignore-scripts`; no sandbox on the host = not run (add `--deploy ...` when needed). The result is written to
`<state>/integration/external-results/<id>.txt` and sent into the cloud session's own conversation within about a minute
(`external-result.js` deliver, 2026-12-30); after three failed sends the owner is pushed at 10 min. On a return the session fixes it,
pushes the same branch and ends `done`, which files it again. A cancelled cloud request tells nobody. A Mac request still raises the manager event
`<id>:external-result` (acked with `integrate ack <id>`).

**No separate cloud reviewer (owner 2026-12-05).** The old cloud-branch reviewer (`cloudReview` in `manager.json`) is not a
gate: a plain cloud branch is not held, and a sensitive or critical change is read by the AI approver chain instead. A branch
that `cloud-start` logged (`cloud-sessions.jsonl` `branch`) is still a cloud branch whoever queues it, so its tests stay sandboxed.

## Proof (2026-11-28)

One cloud session per repo, Default environment, pushed `claude/cloud-proof-mycodebox-20261128` and
`claude/cloud-proof-virtualpytest-20261128` (a small doc with the VM facts). The VM: Ubuntu, Node 22, Python 3.13,
root, repo in `/home/user/<repo>`. Two mycodebox tests that only failed under Node 22 were fixed the same day.

## Codex Cloud (OpenAI's hosted agent, since 2026-12-05)

The New session dialog's **cloud** switch also works with the **codex** agent (owner 2026-12-05: "add the toggle … to
open in cloud"). With Codex it starts a task on **OpenAI's Codex Cloud**, not a Claude session: `POST
/api/cloud-sessions` with `agent: "codex"` runs `scripts/codex-cloud-start`, which calls `codex cloud exec`.

- **Environment**: a task runs in a Codex Cloud environment, a per-repository setup created once in the Codex web UI
  (ChatGPT → Codex → Environments; the CLI has no create command). This account has `mycodebox` for
  `angelstreet/mycodebox`. The script takes the name from `-e`, then `CODEX_CLOUD_ENV`, then the first line of
  `~/.codex/cloud-env`, else `mycodebox`.
- **Same push rule as `cloud-start`**: the task clones the checkout's current branch from GitHub as pushed; a branch
  with unpushed commits is refused.
- **Track it**: `codex cloud list --json`, `codex cloud status <task>`, `codex cloud diff <task>`, `codex cloud apply
  <task>` (apply writes the task's diff into a local checkout). The start logs one line in `cloud-sessions.jsonl` with
  `kind: "codex"`, so the **Cloud** view lists it (badge `codex · <env>`, no open button: there is no claude.ai link
  and no dashboard card).
- **Not Claude Code**: OpenAI's servers run the agent; the unified Claude Code seats (`codex:main`) are not involved,
  and neither is the Claude plan.
- **Quota**: tasks count against the ChatGPT plan's Codex Cloud usage. `429 Too Many Requests — Usage limit exceeded`
  at start means the plan's cloud tasks are used up, not that the environment is wrong.
