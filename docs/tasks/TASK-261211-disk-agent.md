# TASK-261211: disk agent from the hourly sweep (lane task T-261206-3e4989)

Goal: when the codebox disk reaches 85 %, the hourly sweep starts one cleanup agent (MiniMax first, Claude Sonnet at 90 % when
MiniMax is exhausted), since the paused manager no longer acts on a full disk. Rules: docs/DISK-CLEANUP.md ("Disk agent").

- Merged: fe64b904 (agent + quota gate + Sonnet fallback). Queued: int-1a24a8715db8bafee (numbered Done-when lines in the brief).
- Owner-triggered run 2026-12-06: `diskclean-owner-1206` (Sonnet), disk before 86 % (172.2 GB used, 30.3 GB free); result pending.
- Handover: ~/handovers/diskmonitoring-handover.md (2026-12-06).
