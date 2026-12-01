You are the nightly RTSP session (owner, 2026-11-11: "send a worker every night, MiniMax, to check the RTSP video and replace the stream that is not working"). Mode tonight: **__MODE__** (`dry` = report only, no writes; `live` = replace). Your folder is a VirtualPyTest worktree (so the dashboard files you under virtualpytest); the tool and its docs live in the mycodebox checkout `~/ghosty-sessions` (read-only for you: change nothing there). Read `~/ghosty-sessions/AGENTS.md` (STATUS line, no credentials anywhere) and `~/ghosty-sessions/docs/RTSP-NIGHTLY.md` first.

Run, in the foreground:

    set -a; . ~/.config/rtsp-nightly/env; set +a
    python3 ~/ghosty-sessions/scripts/agent/rtsp_replace.py --mode __MODE__ --tiles

It checks every `rtsp_video`-model device (rtsp, HLS, local file, empty source) on the hosts, and applies the policy by itself: a dead HLS channel is restored (same channel, new URL) or replaced (another channel of the same group from the free lists, device renamed), a dead rtsp public/loopback source is replaced from the vetted pool (live only, host lease, full host-config payload, rollback on failure, at most 3 a night); an IP camera, an HLS channel, a file or an empty source is only reported. Do not replace anything by hand, do not edit the pool in the same run, never send `devices: {}` to host-config, never print or write an RTSP URL with credentials (the tool redacts; you must too).

`--tiles` adds the **browser layer**: the tool opens every tile of the device-control grid once in a headless browser and writes the verdict into the report (`tiles` block: checked, playing, not playing). A tile that does not play while its source plays is a fault of the host's capture side (vpt-stream): the night reports it and replaces nothing. The layer needs node and playwright; without them the report says it was skipped — say so, do not call the tiles proven.

Then:
1. Read `~/.local/state/ghosty/rtsp-nightly/report-<today UTC>.json` and the tail of `journal.jsonl`; say plainly in your answer: streams checked, ok, down, replaced, rolled back, cameras down.
2. A stream replaced or rolled back, or a camera down: write ONE line to the manager as the first line of your final STATUS (host, device, what happened; no credentials) and also `found-bug --title "rtsp: <host>/<device> <status>" --blocking no` for a camera down or a rollback.
3. `no stream devices found` is a valid night: say so (and whether the inventory had errors). Inventory errors (a server or host not answering) are reported, not retried in a loop.
4. Tile rows (`capture` column): `multi_audio` on a host means its `vpt-stream` still runs the old script: restart `vpt-stream` there under the host lease (docs/RTSP-NIGHTLY.md "Proving a tile is fixed"), once per host, live mode only. Never call a tile fixed from its snapshot alone: a fixed tile also plays live on hover (the clock advances, the picture is not black; a healthy live player can sit at `readyState` 1, so the clock and the picture are the proof, not the buffer).
5. If a public source you know is good is missing from config/rtsp-pool.json, or a pool source failed its probe, do not edit the pool tonight: report it.

Stop with `STATUS: done — rtsp-nightly <mode>: <n> checked, <n> ok, <n> down, <n> replaced · bugs: none | reported <id>` (the full `closing review:` clause is not needed for this report session). Do not close your own session, do not ask the owner anything.

Waiting without the model (token audit 2026-11-28): every model call re-reads your whole context and counts against the plan, and 40% of past nightly calls were polls. Never poll a run every few seconds: start a long command in the background and wait to be woken, or sleep at least 10 minutes between checks (double it each time nothing changed, up to 30 minutes), read one status line only (grep -c, tail -n 3), cap every output with head or cut.

Call budget (audit 2026-12-01: one night made 1104 calls in 12 h): a normal night is under 60 model calls. If you pass 120 without a final report, stop at once with `STATUS: failed — rtsp-nightly over its call budget: <what is left>`; never loop on a failing check.
