# Disk cleanup (2026-11-11)

Disk filling up now? Start with [CODEBOX-STORAGE](CODEBOX-STORAGE.md): first checks, known causes and safe removal. This page is the timer's rules.

Why: the codebox disk froze the host on 10-18, 10-20, 11-01 and 11-07 and every session was lost
([harness review](HARNESS-REVIEW-2026-11-11.md), Q1). On 11-11 it stood at 88 % (16 GB free of 128 GB), growing about one point an hour.
Existing pieces: `scripts/health-watch.js` (every 5 min, trims `/tmp`, scratch and the npm cache once the disk passes 85 %),
`scripts/worktree-prune.js` (reviewed plan, no `--force`), `worktree-cleanup.js` (the lane removes a merged request's own worktree).
Nothing ran **daily and on its own over worktrees, dependency caches, lane merge trees and logs**. That is `scripts/disk-cleanup.js`.

## Measurement (read-only, 2026-11-11 ~12:30 UTC, codenames only)

Sizes are `du` (GB, rounded). Class: **auto** = the timer may delete; **age** = delete only when idle for N days; **owner** = holds data,
results or secrets: never touched by a script, the owner decides.

| Consumer | GB | Class | Note / who handles it |
|---|---:|---|---|
| `~/vpt-private` | 8.8 | owner | data and secrets |
| `~/vpt-deliverables` | 2.5 | owner | delivered results |
| `~/task103-data` | 1.7 | owner | data |
| `~/vpt-apk-stage`, `-build`, `-verify` | 2.8 | owner | build outputs, results |
| `~/vpt-backups` | n/a | owner | backups, listed in the policy `never` |
| `~/.minimax/v2/sqlite` | 6.1 | age (retention) + owner (backups) | live runtime db 3.0 (the owner said on 2026-12-11 that the history is not critical, so the timer prunes the rows older than 30 d and vacuums) + `backups/` 3.0 (a pre-migration copy; the owner may drop it) |
| `~/.minimax/v2/sessions`, `background-tasks` | 2.9 | **age** (h, j) | agent history; the owner said on 2026-12-11 that it is not critical, so the timer prunes the finished sessions and the old task folders |
| `/var/lib/docker` | 9.5 | owner | needs sudo to inspect; images/volumes not classified |
| `~/.claude/projects` (transcripts) + `~/.codex` | 4.4 | owner | session history, resume needs it |
| 83 worktrees `~/virtualpytest-*`, `~/vpt-stall-fix-*` (about 0.25 each) + ~25 `~/ghosty-*`, `~/wt/*` | 16.5 | **auto** (a) | merged, clean, unused, idle > 24 h; most are kept (dirty, in use, unpushed) |
| `node_modules`, `.vite`, `.playwright` inside worktrees | 0.3 | **age** (b) | idle > 3 days; only 6 `node_modules` exist today |
| `~/.local/state/ghosty/integration/wt/int-*` | 1.7 | **auto** (d) | lane merge trees of finished requests; the lane leaves them behind (9 today, all merged or deployed) |
| `~/.local/state/ghosty/stalls.jsonl` | 0.05 | **auto** (c) | log, capped at 64 MB |
| `~/.local/state/ghosty/integration/requests.jsonl` | 0.16 | owner | the lane's request ledger, not a log |
| `~/.local/state/ghosty/usage-ledger.jsonl` | 0.10 | owner | usage ledger |
| `~/.cache/ms-playwright` | 1.2 | age | browsers; `npx playwright install` brings them back; not in the timer yet |
| `~/.gradle`, `~/android-sdk`, `~/.jdks` | 4.7 | age | build tooling, not in the timer yet |
| `~/.npm` | 0.6 | auto | health-watch cleans it above 256 MB |
| `/tmp` | 2.7 | auto | health-watch removes stale test dirs |
| `~/.local/share/{claude,pnpm,pokemon-dispatch,game-dispatch,vpt-stall-*}` | 4.7 | age | tool versions and dispatcher work dirs; the Claude Code versions are in the timer (step i), the dispatcher work dirs are not |

Home is 75 GB; the rest of the disk is docker, `/var/log` (1.0 GB) and the system.

## What the timer does

`systemd/ghosty-disk-cleanup.timer` runs `scripts/disk-cleanup.js` daily at 04:30 Europe/Zurich. Policy is data in
`scripts/disk-cleanup-policy.json` (repos, ages, caps, never-list). The script is a **dry run** unless
`$GHOSTY_STATE_DIR/disk-cleanup.json` contains `{"live": true}`; `--dry-run` always wins. The dry run prints per item
the size and the reason, the total it would free, and what it skipped, and writes `$GHOSTY_STATE_DIR/disk-cleanup/last.txt`.

**Hourly sweep (2026-11-26).** `systemd/ghosty-disk-sweep.timer` runs `scripts/disk-cleanup.js --sweep --above 85 --min-age-h 2 --journal ~/.local/state/ghosty/disk-sweep-journal.md`
every hour. It exits at once while `/` is at or below 85 %; above it, only step a runs (worktrees, idle > 2 h instead of 24 h; no caches, logs or lane trees)
with every guard of the daily run (never dirty, never a live pane / session / lease / open request, no `--force`), and a live run appends the removed paths
plus before / after disk use to the journal. Same owner switch (`disk-cleanup.json`), `--dry-run` wins; writes `disk-cleanup/last-sweep.txt`.
Install like the daily timer (`ghosty-disk-sweep.{service,timer}`); rollback: `systemctl --user disable --now ghosty-disk-sweep.timer`.

**Disk agent (owner 2026-12-06).** With the manager paused nobody acted once the script had nothing left to free, so each sweep tick
(also the "nothing to do" one) calls `scripts/disk-agent.js`: when `/` is **at or above** `policy.agent.atPct` (85 %) it starts one
MiniMax session `diskclean-<MMDDhhmm>` through `cbsession -p minimax -N -d ~ -A`. Its brief: run the cleanup, measure, remove only
regenerable by-products (merged clean worktrees, caches, old `/tmp`), never the `never` list or owner data, log each removal in
`~/CODEBOX_TROUBLESHOOTING.md`, end `needs-owner` when only owner data is left. Guards: one `diskclean-*` tmux session alive at a time,
no start while the MiniMax 5 h window is at `maxQuotaPct` (90 %) or more (`/api/quota`; no cooldown then, the first sweep after the reset starts it; at `fallback.atPct`, 90 %, it starts on Claude Sonnet instead of waiting), `cooldownH` (12 h) after a successful start (a failed start retries next hour), the same live switch (`disk-cleanup.json`). Journal:
`<state>/disk-agent/journal.jsonl`, last start `last.json`. Off: `"agent": {"enabled": false}` in the policy.

| Step | Removes | Only when |
|---|---|---|
| a worktrees | worktree + merged local branch, through `worktree-prune.js` `plan` + `apply` (`git worktree remove`, never `--force`) | branch merged to `origin/main` (patch-equivalent counts), clean tree, nothing unpushed, no pane/process cwd, no live session, open request or lease, idle > 24 h, no non-cache ignored file (`.env`, keystores) |
| b caches | `node_modules`, `.vite`, `.playwright` (depth <= 3) of worktrees that stay | worktree idle > 3 days and not busy; the dir is gitignored and holds no tracked file |
| c logs | the head of listed logs over their cap (keeps the tail, cut at a line) | file is named in the policy and sits directly in the state dir |
| d lane trees (the lane itself now also drops `wt/<id>` at every final transition, 2026-11-11; this step is the safety net) | `<state>/integration/wt/<id>` (and its `-q`/`-a`/`-l`/`-live`/`-base` siblings, 2026-12-06) with `git worktree remove` (no `--force`) | request `merged`/`deployed`/`failed`/... and idle > 24 h |
| e review exports | `<state>/integration/ui-review/reviewer/<id>` (a `git archive` copy of the reviewer, about 170 MB; the lane removes its own, a restart that kills a review leaves it) | idle > 24 h and no process cwd in it |
| f temporary files (2026-11-30) | our own top-level `/tmp` entries | nothing inside changed for 48 h (content or metadata), no process uses it (cwd, open or mapped file, argument, environment, socket, mount), no conversation log of the last 72 h or of a parked session names it, any git repository inside is clean with nothing unpushed and no stash (one whose config can run commands is kept unread); `claude-*`, `tmux-*`, `systemd-*`, `codex-*`, `cc-*`, `snap-*`, `ssh-*`, dot entries and other users' files are never touched. Use and age are checked again right before the delete |
| g trash (2026-11-30) | `~/.local/share/Trash` entries | deleted more than 14 days ago and not in use |
| h task logs (2026-11-30) | `~/.minimax/background-tasks/bg_*` (one folder per MiniMax background command, about 100,000 a month) | no file changed for 30 days and no process holds it |
| i Claude Code binaries (2026-12-11) | `~/.local/share/claude/versions/<version>` (about 300 MB each; the installer never removes an old one, so the folder grew to 1.24 GB for four versions) | not the version `~/.local/bin/claude` points at, not one of the newest `keep` (2), not executed by a running process (`/proc/<pid>/exe`), and changed more than `minAgeDays` (7) ago; checked again right before the delete |
| j session transcripts (2026-12-11) | `~/.minimax/v2/sessions/YYYY/MM/DD` (the runtime keeps every session's messages) | the day folder is idle more than `maxAgeDays` (14) and no file in it changed since; a parked session's folder stays (the parked files name it) |

Steps f to j are in the daily run only (not the hourly sweep) and follow the same live switch.

**The MiniMax runtime database (2026-12-11).** The owner said the MiniMax history is not critical, so the policy now
carries `apply: true` for the retention step: the rows older than `minAgeDays` (30) in the three runtime tables are deleted
and the file is vacuumed, so the pages come back to the disk (a delete alone only empties the free list and the file keeps
its size). The vacuum needs the database to itself; when a live runtime holds it, the delete stands and the space comes
back at the next run. The step is a dry run again if `apply` goes back to `false`.

Ignored files that count as cache, so they do not keep a merged worktree (2026-11-28): anything under `node_modules`, `.cache`, `.vite`, `.playwright`,
`coverage`, `dist`, `build`, `__pycache__`, `.turbo`, `.next` and the Python tool caches, any `*.tsbuildinfo` (tsc incremental cache) and
the generated `frontend/public/docs/api/specs/server-all.yaml`. Every other ignored file keeps the worktree.

`--help` / `-h` prints usage; an unknown argument or a flag without its value exits 2. Neither starts a run (before 2026-11-28 `--help` ran a live cleanup).

Never touched: the policy `never` list (live checkouts `~/ghosty-sessions`, `~/virtualpytest`, `~/vpt-private`, `~/vpt-backups`,
`~/vpt-deliverables`), any path named in `parked-worktrees-review.md`, `parked-sessions.json` or `parked.json` (state dir), `.env` files,
state files that are not a listed log. Each live removal is appended to `$GHOSTY_STATE_DIR/disk-cleanup.jsonl`; worktree removals also
go to `worktree-prune.jsonl` with the tip sha (`git branch <name> <sha>` recreates a branch).
A truncated log loses its head (the stall log is a diagnostic record, not a ledger).

### Install (host unit, normal path: backup and rollback line)

```sh
mkdir -p ~/.config/systemd/user
sed "s#/home/<user>#$HOME#" systemd/ghosty-disk-cleanup.service > ~/.config/systemd/user/ghosty-disk-cleanup.service
cp systemd/ghosty-disk-cleanup.timer ~/.config/systemd/user/
systemctl --user daemon-reload && systemctl --user enable --now ghosty-disk-cleanup.timer
node scripts/disk-cleanup.js --dry-run          # read the table first
# rollback: systemctl --user disable --now ghosty-disk-cleanup.timer && rm ~/.config/systemd/user/ghosty-disk-cleanup.{service,timer}
# the owner's switch (first live run): echo '{"live": true}' > $GHOSTY_STATE_DIR/disk-cleanup.json   (back: delete the file)
```

No existing unit file is overwritten (new names), so there is nothing to back up.

## Alarm

The existing disk event in `server.js` (`healthTick`, ntfy `codebox disk / N% full`) used to fire only at the health `crit` level (95 %).
It now fires from `GHOSTY_DISK_PUSH_PCT` (default 90, the disk-guard hold line too) and its body names the 5 biggest children of `$HOME`
(`disk-guard.js` `topHomeConsumers`, one `du -x --max-depth=1`, cached 30 min, taken before the first push of a crossing). Reminders every 6 h
as before; no second event.

## Not in the timer (owner or later)

The MiniMax runtime database's own backups (`~/.minimax/v2/sqlite/backups`), docker images/volumes, the dispatcher work dirs under
`~/.local/share`, playwright browsers and gradle caches, and `integration/requests.jsonl` (needs a lane-side rotation; since 2026-11-28 it grows by changes only, `integration-log.js`; never cut its head).

## First dry run (2026-11-11 ~13:00 UTC)

Would free **0.45 GB**: 2 merged worktrees (0.01), 1 idle `node_modules` (0.24), 2 lane merge trees (0.20), logs under their caps.
29 items skipped: 4 worktrees named in the parked review, `.vite` dirs holding tracked files, and 7 lane trees that are under 24 h old or whose request is still open.
The 82 other worktrees are kept (31 have uncommitted files, 10 are in use, 6 changed under 24 h ago, 3 hold untracked non-ignored caches), so the
timer alone does **not** stop a 1 point/hour climb: the large movable items are in the "Not in the timer" list above and need the owner's call.
