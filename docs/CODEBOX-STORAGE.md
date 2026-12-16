# Codebox storage: what fills the disk and how to clean it

Read this first when the codebox disk is filling up. It records the 2026-11-30 analysis and cleanup, plus causes seen in earlier incidents.
**Sizes are snapshots, not current facts: measure again before you act.** Nothing here authorizes deleting data.

- Disk guard: warning banner at 85 %, new sessions refused at 90 %. The disk is 197 GB (grown 128 → 150 GB on 11-18, → 200 GB on 11-28).
- What the timers remove, with every guard: [DISK-CLEANUP](DISK-CLEANUP.md). Incident log: `~/CODEBOX_TROUBLESHOOTING.md` on the host.
- Keeping original logs and screenshots: [retention review and storage plan](LOG-RETENTION-PLAN.md) (2026-12-02; external network-storage proposal for Langfuse and measured capacity, not an installed archive).

## First 10 minutes next time

All of these only read. `du` over large folders takes a few minutes: run it with `nice`.

```sh
df -h /; df -i /                                  # space AND inodes: "no space left" has happened with 13 GB free
sudo du -xh -d1 / | sort -rh | head               # without sudo, system folders are missed
nice du -xsm ~/* ~/.[!.]* /tmp | sort -rn | head -20
cd ~ && wt=(); for d in */; do [ -f "$d.git" ] && wt+=("$d"); done; echo ${#wt[@]}; nice du -scm "${wt[@]}" | tail -1   # top-level worktrees
sudo docker system df                             # can show far less than the files occupy: check du too
node ~/ghosty-sessions/scripts/disk-cleanup.js --dry-run --no-fetch    # what the timer would free, and why it skips the rest
tail ~/.local/state/ghosty/integration/worktree-cleanup.jsonl         # why a worktree was kept
```

| You see | Likely cause | Look at |
|---|---|---|
| Slow climb, about a point an hour | Finished sessions' worktrees and their `node_modules` | worktree count; also trees that belong to other clones (see below) |
| Jump of several GB in minutes | A build or install (Gradle, TV SDKs, Rust, `pip` pulling GPU packages), a docker image pull | newest large folders, `/tmp`, `~/.cache` |
| "No space left" but `df -h` shows room | Out of inodes (leftover test folders), or a short peak that has passed | `df -i /`, top level of `/tmp` |
| Large `/tmp` | Test folders, unpacked app packages, temporary checkouts | the dry run's `tmp` step and skip reasons |
| Large trash | Agents that may not delete move files there instead | `~/.local/share/Trash` |
| Cleanup "freed 0" | Everything eligible is in use, too new, protected or dirty | the dry run's skipped list |

## What we found on 2026-11-30

At about 18:00: **159 GB used, 31 GB free (84 %)**. The question was why a coding VM was this full. Answer: mostly by-products of many agents
working in parallel that nothing removed, plus recordings, datasets and services' data that had stayed on the VM.

| What | GB | Contents |
|---|---:|---|
| Git copies at the top level of home | 34 | 193 worktrees (27.5) and 34 full clones (6.1) |
| Recordings and datasets | 24 | bot videos and deliverables 9.9, private game data 7.9, app-mapping logs and screenshots 6.1 |
| Dev tools and system | 19 | `/usr`, TV, embedded and Android SDKs, Gradle, Rust, Blender |
| `/tmp` | 15 | test folders, unpacked app packages, temporary worktrees |
| AI agent data and tools | 13 | `~/.claude` 6.3, `~/.minimax` 5.0 (3.1 database), `~/.codex` 1.4 |
| Docker and containerd | 12 | old Langfuse data 7, images 4.9 |
| Dashboard state | 9 | lane merge trees 4.2, UI review files 3.3 |
| Caches and trash | 6.5 | `~/.cache` 5.1, trash 1.4 |
| Swap file | 6 | reserved, not clutter |
| One desktop release folder | 5.5 | 5.1 of it Rust build output |
| Everything else | 15 | clones under `~/.local/share`, Python packages, smaller folders |

About 59 GB of files had been written or changed in the previous three days. That shows activity, not 59 GB of growth.

### Root causes

1. **Closing a session did not remove its worktree.** Only the lane (after a merge), the 04:30 run and the sweep above 85 % did.
2. **The after-merge cleanup refused merged trees because of a build cache file** (`*.tsbuildinfo`): 51 of the last 400 log rows.
3. **`/tmp` was only emptied at boot.** No age limit existed for the whole of it.
4. **The trash only grew.** MiniMax blocks delete commands in bypass mode and tells its agents to use `mavis-trash`; nothing emptied it.
5. **MiniMax keeps one folder per background command** (80,022 were older than 30 days) and its database does not shrink by itself.
6. **Moved or retired services left data behind:** Langfuse volumes after its move, a test database stopped three weeks earlier and its images.
7. **Copies kept "for now" had no end date:** the local game data store stayed after its services were disabled.
8. **Build output stays in release folders.**

## What we removed

| Item | Freed (about) | Checked before deleting | What it costs |
|---|---:|---|---|
| Rust build output | 5.0 GiB | no open file, no running build; installer packages found nowhere else were copied out and compared | next desktop build is slower (not tried) |
| Unused `/tmp` entries (3,803) | 7 GB | not used by a process, not changed for 6 h, no unsaved git work, generally not named by an open or parked session (exception: unpacked app folders only listed by a disk report) | none known |
| Local copy of the game data store | 7 GB | all 3,793 files equal by checksum on the storage server | that server now holds the only file copy; its backup was **not** checked. A pointer file left in place has the restore command: restore before enabling its timers |
| Old Langfuse volumes (5) | 7 GB | the 11-22 move had recorded identical counts | no local rollback. For data up to the move the new server shows 7 fewer scores than recorded then (cause not proven). Its nightly backup leaves out stored event files |
| Stopped test database and all unused docker images | 5.1 GB | database held only migrations, seed rows and scheduler logs | images are pulled again when needed |
| Trash | 1.4 GB | contents looked at | none known |
| MiniMax task folders older than 30 days | 1.0 GB | age | their logs |
| Codex cache and leftover downloads | about 0.16 GB | cache only | downloaded again |
| MiniMax database compaction | 0.7 GB | no process held it; integrity check ok, row counts equal in 83 tables | none known |
| UI review export copies (7) | 1.14 GB | idle over 24 h; the daily step's own rule | none (removed by an unplanned live step during a test, see Traps) |

Result: **84 % → 66 %, 125 GB used, 65 GB free** at about 19:50. Other work ran meanwhile, so the rows do not add up exactly.
Along the way: 84 → 82 % (Rust), → 79 % (`/tmp`), → 68 % (approved list), → 66 % (database).

## What changed in the harness

- A merged worktree is no longer kept just for a build cache file.
- **Closing a session removes its worktree** when merged, clean and unused by a process, session, lease, open request or unit file. Parking does not.
  The first version kept every worktree of the dashboard's own repository; fixed the same day.
- The 04:30 run also removes **unused `/tmp` entries** (unchanged 24 h, was 48 h until 2026-12-16), **trash** older than 14 days and **MiniMax task folders** older than 30 days.
  Rules: [DISK-CLEANUP](DISK-CLEANUP.md).

## Still open: check these first next time

Measured at about 20:00 on 11-30, after the cleanup.

- **Git copies are still the biggest item and were still growing:** 220 top-level worktrees (28.6 GB, was 193 / 27.5 at 18:00) and 33 clones (6.4 GB).
  Cleanup on close only acts on sessions closed from now on. Whether it keeps the count down is **not yet known**.
- At 18:00, 94 worktrees (10.9 GB) were merged and clean, but 79 had a commit under a day old. Merged and clean does **not** prove idle.
  Another 100 held uncommitted changes or commits not on main: their owners decide.
- The lane's after-merge cleanup now removes worktrees of the dashboard's own repository too (fixed 2026-12-03: the lane's call to the cleanup never said the worktree was a linked one of the live checkout, so every merge kept its tree with the reason "is the live checkout"). Closing the session removes them as well.
- **The pile was pruned once on 2026-12-03** (the reviewed plan of `scripts/worktree-prune.js`, over both repositories): 33 worktrees removed (7.74 GB, 29 merged local branches with them), 103 kept with their reason, 0 refused. The disk went from 84% to 79%. Every removal is a line in `<state>/worktree-prune.jsonl` (path, branch, tip sha); the plan and its sha are in `<state>/worktree-prune/`. Nothing was removed that was dirty, unmerged, in use by a pane or a process, named by a live session, a lease or an open request, or younger than 12 h.
- A worktree can belong to another clone (for example under `~/.local/share`), so one repository's `git worktree list` does not show it. Audit every repo.
- Temporary files named by a conversation of the last 72 h, or by a parked session, are kept. On 11-30 that held all 90 old entries the new step looked at.
- Bot videos and deliverables (about 10 GB) and app-mapping files (about 6 GB) are still local. No timer removes them. One app-mapping run had
  data that was not in object storage, and the stored copies are resized or compressed, not exact originals: compare before removing.
- `/tmp` was 7.2 GB, `~/.claude` 6.4 GB (transcripts; resume needs them), `~/.cache` 5.0 GB.
- The MiniMax database (2.6 GB) will gather free space again. No timer compacts it.
- Dev tools showed recent reads or changes, which does not prove they are needed. Older test browser versions were not checked.

## How to remove things safely

- **Data, recordings, volumes, databases: ask the owner.** Compare copies by checksum before deleting an original; equal size and date is not enough.
- **Worktrees:** `git worktree remove` without `--force`. It still deletes ignored files, so read `git status --ignored` first (keystores, renders and
  `data/` folders have been found there). Check for processes, sessions and leases.
- **`/tmp`:** other sessions work there. Use the script's guards, not an `rm` by name pattern or age alone.
- **MiniMax database:** stop every MiniMax session first (only the owner or whoever started a session may close it). Confirm no process holds the file,
  then run `VACUUM` with temporary space on `/` (about the database's size), with an integrity check and table row counts before and after.
- **Docker:** look inside stopped containers and unattached volumes before pruning. A volume that looks unused may be a rollback copy.
- **Large installs:** keep several GB free first. For Python on this GPU-less host use CPU-only wheels; a default install has pulled 6 GB.

## Traps met on 2026-11-30

- `disk-cleanup.js` with a test policy but the real state folder still ran the live lane and review steps. For an isolated test set
  `GHOSTY_STATE_DIR` to a temporary folder, and use `--dry-run` on real data.
- A live-checkout guard that compares only the main repository also protects every linked worktree of it. Test a cleanup on the deployed
  dashboard with a throwaway session, not only in unit tests.
- Test closes with `curl` must not carry `by=owner`: the audit log records what the caller says.

## Related

[DISK-CLEANUP](DISK-CLEANUP.md) (timer rules and install) · [REFERENCE](REFERENCE.md) (cleanup after merge and on close). Earlier incidents, 10-18 to
11-28, are in the host's troubleshooting log; they repeat the causes above: worktree sprawl, leftover test folders, large installs and image pulls.
