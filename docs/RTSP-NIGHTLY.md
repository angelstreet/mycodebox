# Nightly RTSP check and replacement (owner, 2026-11-11)

**Scope (2026-11-11, after the app showed 92 `rtsp_video` devices):** every device of model `rtsp_video` is checked, not only literal `rtsp://` sources. The model is the generic stream model: today about 66 looping local files, 25 HLS internet-TV channels, 8 with no source, 0 rtsp://. Kinds: `loopback`, `public`, `ip_camera` (rtsp), `hls`, `file`, `no_source`, `youtube`. **Decision (owner, 2026-11-11: "we want to identify those streams every night and fix them"):** a dead HLS channel is repaired from the free channel lists (below), only after it fails again on a re-probe 20 s later (a TV channel can blink). Files, empty sources and IP cameras are reported by name, never changed.

Owner: "send a worker every night, MiniMax, to check the RTSP video and replace the stream that is not working."

| Piece | Where |
|---|---|
| Check one or all streams | `scripts/agent/rtsp_check.py` |
| Policy, replacement, journal | `scripts/agent/rtsp_replace.py`, data `config/rtsp-pool.json` |
| The nightly job | `systemd/rtsp-nightly.timer` + `.service` -> `scripts/rtsp-nightly/run.sh` -> `cbsession -p minimax` (Claude Code on the `minimax:main` seat, see `docs/UNIFIED-CLAUDE-CODE.md`) with `scripts/rtsp-nightly/prompt.md` |
| Tests | `test/rtsp-check.test.js` (fake ffprobe/ffmpeg, fake lease, fake host-config server) |

## The check (`rtsp_check.py`)

Per stream: `ffprobe` (10 s timeout, TCP) connects and finds a video stream (codec, resolution), then `ffmpeg` decodes 12 frames
as `framemd5`: the md5s must differ and the pts must advance, otherwise the stream is `frozen`. A **file** source that opens
on a black leader (seconds of identical frames, e.g. Plan 9 on `lenovo-local-hd`) is probed again 60 s in, so a film that plays
is not called frozen (found and fixed 2026-11-11). Statuses: `ok`, `no_connect`,
`no_video`, `frozen`, `timeout`, `unverified` (a loopback source on a host with no ssh alias: only the host can reach it),
`not_managed` (a YouTube device: its source is in `DEVICE_YOUTUBE_URL`, so the nightly has no source to probe),
`flaky` (it failed once and played on the confirming re-probe: it plays, so it is not a down stream).
`rtsp_check.py URL...` checks URLs, `--inventory` checks every `DEVICE<n>_VIDEO=rtsp(s)://` of the hosts of the configured servers
(read through `GET /server/settings/host-config`). `--json` for JSON. Exit 0 all ok, 1 not ok, 2 nothing checked. Every printed
or journaled string goes through `redact()` (`user:pass@` becomes `***@`).

The probe runs from the host when an ssh alias is configured for it (the host's network is the one that matters, and a loopback
source is only reachable there). Not `ffmpeg -t 3`: an RTSP stream's first pts is the publisher's uptime, so `-t` cut every frame on
the live mediamtx smoke stream (found while building this).

An inventory error (a server, or one of its hosts, that does not answer the host-config GET) skips that host for the night and is
reported, never retried in a loop: it is in the run's stdout (`ERROR <server>/<host>: <Error>`) and in the report's `errors` array.
An HTTP answer carries its status (`ERROR pi4/vpt-lenovo4: HTTPError 503`): a 503 is a blip the night retries, a 404 or a 403 is a
refusal, and the bare name said nothing about which (2026-11-27: a host read that failed once and answered fine the next night).
The journal keeps the per-stream check events, not the inventory errors, so a night's report file is where the errors are read.

## Policy (`rtsp_replace.py`, data in `config/rtsp-pool.json`)

| Source kind | Not ok |
|---|---|
| `loopback` (127.0.0.1 / localhost: the mediamtx `smoke` loop) | replaced from the pool |
| `public` (host is in the pool file) | replaced from the pool |
| `hls` (http/https source) | **restore** the same channel from a new URL, else **replace** it with another channel of the same group (see "Dead HLS channels"), after a confirming re-probe |
| `ip_camera` (anything else: owner hardware) | **reported only, never replaced** |
| `youtube` (the source is in `DEVICE_YOUTUBE_URL`, not `DEVICE_VIDEO`) | **reported only**: the nightly does not manage it, and it is **not a down stream** (2026-11-22) |

- Only pool entries with a `vetted` date are replacement candidates, and a candidate is probed again right before use. A
  `loopback` entry is valid only on the hosts listed in the env var its `hostsEnv` names (`RTSP_LOOPBACK_HOSTS`, private config: the hosts running `vpt-rtsp`).
- Every change (restore or replace) goes through the same steps below. At most `maxReplacementsPerNight` (3) per UTC day (counted from the journal), and only in `live` mode. `dry` (the default) probes
  and reports what it would do and writes nothing.
- Replacement, all inside `vpt-lease run <env> <host> --kind host --max-wait 5 -- ...` (`RTSP_LEASE_MAX_WAIT`; the host's one `vpt-stream` unit serves every device, so it is a host claim) (BUSY: the command never runs, nothing is
  touched, journaled `lease_not_granted`). The wait is short on purpose: a busy host must not hold the whole night. A repair the
  lease blocked is **retried at the end of the night** with the long wait (`RTSP_LEASE_RETRY_MAX_WAIT`, 20 min), when the other
  work is done and the host is more likely free. Without that retry a busy lease cost the night a stream (2026-11-11: the dead
  Euronews FR channel on `vpt-nipogi/DEVICE2` was repaired on the second pass, bug-241e5753).
  The three ways a replacement can fail are **not** the same thing, and the journal keeps them apart:
  - `lease_not_granted`: the claim was refused (BUSY, fenced, `E_NOT_AUTHORITY`): the command never ran, nothing was touched.
    Only this one is retried at the end of the night.
  - `lease_not_available`: the `vpt-lease` CLI itself is missing (nothing ran).
  - `apply_failed`: the lease **was** granted but the apply step died (the host may be half-changed: the payload backup is in
    `backups/`). The apply step always leaves a result behind, and the run also reads the lease CLI's own "lease … held,
    running …" line, so a failed apply is never reported as a refused lease.
  1. GET the full current host-config; refuse unless the device exists and is an rtsp source.
  2. Payload backup `<state>/rtsp-nightly/backups/<host>-<device>-<ts>.json` (mode 0600: it holds camera credentials, never the journal). The
     host also writes its own `.env.backup.<ts>` on every save.
  3. POST `/server/settings/host-config` with **all** `devices` of the GET, one `DEVICE<n>_VIDEO` (and on a replace its `DEVICE<n>_NAME`) changed. Never `devices:{}` or a
     partial set: the host deletes every `DEVICE<n>` it is not sent (bug-591e8166). Read back and diff: same devices, same other fields.
  4. `POST /server/system/controlHostService {service: vpt-stream, action: restart}` (the allowlisted routine path).
  5. After 15 s `rtsp_check` the new source. Any failure: POST the backup devices back, restart, journal `rolled_back`.
- **What the night installed is verified again before the night ends** (`RTSP_INSTALL_VERIFY_SECONDS`, 5 min): a source can die
  minutes after it was put in place (a CDN whose signed segments expire), and the channel would then stay dead until the next
  night (2026-11-15: `vpt-nipogi/DEVICE31` was repaired with "RMC Decouverte", which answered HTTP 200 for the playlist while
  every playback probe failed 6/6 ten minutes later, bug-80678895). The night re-probes what it installed from the host: a source
  that still plays is left alone (the row says "the new source still plays"), a source that is dead is **replaced again** with the
  next candidate that plays (the dead one is never taken again), and the budget still bounds the night. The journal keeps a
  `verify` event per installed source (`plays`, `died_again_replaced`, `died_again`).
- **The title the app shows is checked too** (`RTSP_TITLE_CHECK_SECONDS`, 90 s): the app's device list comes from the host's
  heartbeat (the host reports its devices with their names every 30 s), so a device the night renamed shows under its new name
  only once the host has reported it. After the install check the night reads the title the app shows for the device it renamed
  and says so in the row ("the app shows the new title …" / "the app still shows the title …"), the report carries it as
  `app_title` and the journal keeps a `verify` event (`title_updated`, `title_stale`). A device the night did not rename is not
  checked: its title did not change (bug-ee21b77c, 2026-11-19).
- **The host side follows too**: since BUG-4417 (VirtualPyTest, 2026-11-19) the host re-reads its own `.env` on a slow tick
  (`HOST_CONFIG_RELOAD_INTERVAL_SECONDS`, 2 min), so a name written straight into the host's file is picked up without a restart
  and the tile title follows about a minute later. That is the title the night's check reads.
- Journal `<state>/rtsp-nightly/journal.jsonl` (redacted), daily `report-<date>.json`; `<state>` is `$GHOSTY_STATE_DIR` (default
  `~/.local/state/ghosty`). The report carries `hosts` (`walked`: hosts the servers listed, `read`: hosts whose config
  answered) next to `streams` and `errors`, so a night with no rtsp device says how much was looked at instead of
  looking like an empty inventory. The report carries a `summary` block too (`streams`, `down`, `no_source`,
  `not_managed`, `unverified`, `by_kind`): **a device without a source is not a down stream** (there is no stream to
  repair) and a device the nightly does not manage (a YouTube device) is not one either, so "N down" means N streams
  that were checked and are not playing. The exit code follows it: 0 when no stream is down, 1 when one is or when the
  inventory had an error (2026-11-22: the night read its 8 empty slots as "8 down" every night, which reads like 8
  broken streams and asks why the job did not fix them). A **dry** run writes `report-<date>-dry.json` when the day's live report already exists:
  a read-only run never destroys the night's evidence, and `rtsp_replace.py` now parses its flags (`--help` prints the usage
  and exits, an unknown flag is an error and nothing runs).
- Adding a pool source: probe it from a host that will use it, then set `vetted` to the date. The probe must run on that host: a
  loopback source is only reachable there, so `rtsp_check.py --host <host> <url>` (its ssh alias comes from `RTSP_CHECK_SSH`;
  `--ssh <alias>` names the alias directly) plays it where the host plays it. Without an alias the answer is `unverified`, never `ok`.
  On 2026-11-11 the public candidates (`rtsp.stream`, the Wowza demo) were not reachable from codebox or three lab hosts (port 554
  blocked or the streams gone), so none is vetted: only `smoke` (on the one lab host that runs `vpt-rtsp`) is. Until a public source is vetted, a dead public
  stream is reported as "no vetted pool source plays now" on every host without `vpt-rtsp`.
  Re-probed on the night of 2026-11-11 from `vpt-pi4` (the host that runs `vpt-rtsp`, so the best possible vantage): all three
  public candidates still time out on port 554, `smoke` still plays (h264 640x360). **The pool is not edited by the nightly**: a
  candidate that is not reachable from the host that would play it stays unvetted.

**Pool (2026-11-11): rtsp = loopback smoke only.** Public RTSP on 554 is blocked from codebox and three lab hosts, so no public rtsp source is vetted; a dead public rtsp stream is reported. HLS devices never use this pool.

**The night probes the pool itself (bug-c64fb86c, 2026-11-17).** The pool used to be read only when a stream was down and a replacement was chosen, so a broken pool source showed up nowhere in the night's evidence and every night session re-probed the pool by hand. The run now probes each pool entry on every night and writes it into the report: a `pool` block (`id`, `kind`, `vetted`, `status`, `from`, `url`) next to `streams` and `errors`, and one stdout line (`pool: smoke ok (from vpt-pi4), wowza-bbb timeout (from codebox)`). A loopback entry is probed from the host that runs it (through that host's ssh alias, `RTSP_LOOPBACK_HOSTS`); without an alias it reads `unverified`, never `ok`. The public entries are probed from codebox. The entries are probed **in parallel** (bug-5473cd69): the public ones time out, and one after the other they added about 35 s to every night. **The pool file is still never edited by the nightly**: a candidate that is not reachable from the host that would play it stays unvetted, and a probe that fails is reported, not acted on.

**An entry the owner marked is not probed any more (owner, 2026-11-27).** A pool entry can carry `"probe": false` and a `skipReason`: the night does not probe it, the report says `skipped` with the reason, and the pool block stops repeating a failure that is already known (the three public candidates: port 554 to them was blocked from codebox and 3 lab hosts on 2026-11-11 and they timed out every night since — 13 nights to 2026-11-27 — so probing them cost the night its timeout every night for nothing). They stay unvetted and stay in the file: the flag is the owner's to set and to clear.

## Dead HLS channels: restore, else replace from the free lists (owner, 2026-11-11)

`scripts/agent/stream_catalog.py`. The lists (`RTSP_CHANNEL_LISTS`, comma-separated paths or URLs) default to:

1. the iptv-org upstream playlist `https://iptv-org.github.io/iptv/countries/fr.m3u` (freshest URLs);
2. our verified copy, virtualpytest `docs/agent/iptv-france-streams/fr.m3u` (137 channels that played on 2026-10-16, see its
   `STREAMS.md`), read from `~/virtualpytest`.

For a dead channel, in this order, and every candidate is probed from the host before it is used (at most 8 per device):

1. **Restore**: the same channel (same `tvg-id`, else same name) under a different URL. The device keeps its name.
   Example 2026-11-11: Euronews FR, whose old `/manifest/` URL died, is listed upstream under a new `/master/.../playlist.m3u8`.
2. **Replace**: a channel of the same `group-title` (News, Music, ...), not already used on that host, not needing a special
   user agent, same resolution tag first, our verified list first. The device is renamed, its prefix kept:
   `FR Regional 3 — Littoral FM TV` (404, gone from both lists) becomes `FR Regional 3 — P2M TV (720p)`.
3. Nothing plays: reported.

Guards (found on the first real dry run, 2026-11-11):

- **Confirm before acting**: every stream that is not ok is probed again 20 s later with 3x the timeout (30 s), in dry and
  live mode alike. Pluto channels that played an hour before timed out at 10 s under load; without the re-probe the job would
  have "replaced" working channels.
- **Frozen is reported, never changed**: identical frames over ~3 s can be a still, slate or radio channel.
- **Reads retry**: a GET that gets a 5xx or a network error is retried 3 times (10, 20 s); a 502 blip from the slow pi4 server had skipped all of its hosts for the night. Writes are never retried.
- **One channel per host**: a channel picked tonight counts as used on that host, so two dead devices never get the same one.

The channel a device plays is found by its URL in the lists, else by a stream id shared with a list URL (Euronews FR's
`/manifest/<id>/...` became `/master/<id>/playlist.m3u8`), else by the part of its name after `—`, exact or as a prefix. A device whose channel
is in no list cannot be repaired (no group known) and is reported. The verified copy should be re-probed about monthly
(`STREAMS.md`); the nightly does not edit it.

### The empty slots: a channel suggested, never applied (owner, 2026-11-27)

Seven slots of the fleet carry no source at all (`no_source`: `vpt-nipogi/DEVICE4`, `5`, `6`, `17`, `22`, `23`, `24` on
2026-11-27). The night has never touched them — an empty source is the owner's call — but the owner was picking the same
slots by hand every night, so the night now **proposes**: for each empty slot it takes the free lists (our verified copy
first, so the proposal is the same from one night to the next), skips the channels already used on that host and the ones
needing a special user agent, **probes the candidates from the host** and proposes the first that plays. The proposal is
written in the report (the row's `suggestion` field, and the report's `suggestions` array) and printed as its own line
(`suggestion: vpt-nipogi/DEVICE4 - <channel> (<url>), probed from vpt-nipogi: plays`), never applied: the night writes
nothing for an empty slot, and the owner decides. A slot with no candidate that plays gets no suggestion.

**The proposal rotates (owner, 2026-12-01).** The proposal of the last night used to be tried first and kept (owner,
2026-11-27), and from then on the same five channels were proposed every night: the owner read the same list every
morning and stopped reading it. The proposal now **walks over the free list**: the night counts how often each candidate
was proposed in the last seven nights (`RTSP_SUGGESTION_HISTORY_NIGHTS`) and the candidates nobody has been offered come
first (our verified copy first inside each group, so the order stays stable). The channel of the last night is still
there — it is probed even when the limit of tried candidates is spent, so a slot never loses its proposal because the list
rotated — but it comes last, and the row says how many nights it was offered (`offered_nights`). The row also says
how many consecutive nights that slot held the same channel (`held_nights`), so a proposal that never moves is seen at
a glance. The **printed line** carries it too (*"suggestion: vpt-nipogi/DEVICE4 - <channel> (<url>), probed from
vpt-nipogi: plays (not applied: an empty source is the owner's call), the same channel for 3 night(s)"*), so a stuck
proposal is seen without opening the report. Nothing is applied
either way: an empty source is the owner's call.

## What the app shows: the tile snapshot and black pictures (owner, 2026-11-11)

The owner still saw a black BFM2 tile while its source played. A source check alone cannot see that, so every device is
also checked where the app looks: the tile's snapshot `/host/<host>/stream/<captureN>/thumbnails/latest.jpg`, read
through the device's own server (the same path the browser uses, the auto-sign token as header). Per device, column `capture`:

| capture | Meaning | What the job does |
|---|---|---|
| `ok` | fresh (≤ `RTSP_STALE_SECONDS`, 120 s) and **not** black (at least one of the two pictures is bright) | nothing; it also turns an `unverified` file device into a checked one |
| `black` | **both** pictures are dark: the thumbnail (90th-percentile luma, ffmpeg `signalstats` YHIGH, under `RTSP_BLACK_LUMA` 32, on **three snapshots 10 s apart**) **and** the live video (the host's newest HLS segment, what the browser plays — and, when that segment is dark, the **window of the host's recent segments** (`RTSP_TILE_LIVE_WINDOW_SECONDS`, 30 s): one dark segment does not call the tile black, bug-37646a38). Not the mean: a dark, letterboxed Sintel scene averaged under 24 and was called black | the source is measured too, **for an HLS channel**, over a **window** of frames (2 a second for 6 s, sampled again 10 s later if the window is dark — the first frame of a channel says nothing about the channel: a Pluto TV ad break opens on 17/255, bug-5ab9d8b4): source bright = the host's capture is wrong, **reported**; source black too = the channel itself is black, **repaired from the lists** like a dead channel (only when `capture-mode` is `live`). A **file** is measured too (bug-59664715): the clip's own picture, over a window and past its black leader, so the line says what was seen instead of assuming a cause. A file is still only reported, never changed and never blamed on the capture side: a dark frame of a looping clip is not a dead stream (2026-11-13) |
| `stale` | older than 120 s | reported: the host stopped writing it (capture side) |
| `multi_audio` | the host stream's newest segment (`segments/output.m3u8`, what the live player loads) carries more than one audio track | reported: hls.js buffers nothing, the live tile is black while the snapshot is fine. Fixed on the host 2026-11-12 (bug-ea31641c, virtualpytest 0d73213: `run_ffmpeg.sh` maps one usable audio track); a host still showing it runs the old script: restart `vpt-stream` there under the host lease (a host deploy does not restart it) |
| `missing` / `unreachable` | 404, or the server did not answer after 3 tries | reported |
| `unknown` | the tile has no capture path (an empty source), **or** the live video could not be read: a dark thumbnail whose live layer could not be fetched or measured is **no signal**, not a dark live video (bug-4f69009f) | reported: "the tile's snapshot is dark and its live video could not be read: the tile is not proven broken". Never repaired from this: a black verdict needs the three signals to agree |

A live layer that could not be **read** is never read as a dark one (bug-4f69009f, 2026-11-17). On the night of 2026-11-17 the
closing review's dry run read `vpt-nipogi/DEVICE21` as `black` while the live layer was `null` — the fetch or the ffmpeg
measurement had timed out under load — and the host's newest segment measured **196/255** (bright) when it was fetched by
hand. A tile that is not proven broken is not blamed on the capture side either: the line says the live video could not be
read, and the night changes nothing.

The measurement of that live segment is tried **twice** before the layer counts as unreadable (bug-c27e2c95): a slow host
under load can lose the first ffprobe/ffmpeg pass, and one lost pass is not a lost reading. The GETs already retried three
times; the measurement now gets a second chance too.

The `capture` column reads **both** pictures of a tile (2026-11-13, bug-6b227d92): the thumbnail and the live video. The
thumbnail alone cannot judge a tile, because a looping clip moves: the thumbnail is one moment of the clip and the live video
another. So a dark thumbnail alone is reported as a **note** ("the tile's snapshot was dark but the live video plays"), not as a
broken tile; `black` means both are dark. The note carries the two numbers that prove it — the thumbnail's luma and the live
layer's ("snapshot luma 27, live luma 94"), so the line the night prints is its own evidence and the reader does not have to
open the report for them (bug-6c8bbe31). Since 2026-11-27 the note has its **own field** (`note`) in the report and in the
journal's check event, and the night prints it under the table: the action column stays a column of actions
(`ok -> none`), not a column of paragraphs. The live layer is read from the host's newest HLS segment (`segments/output.m3u8`),
the same bytes the browser's player loads; they are fetched once per device and the audio-track count comes from them too.
Its luma is the **brightest** picture that segment holds (the 90th percentile over its frames), not its first frame: a
segment's first frame can be a transition frame and read black while the tile plays. When that segment is dark, the live
layer is read over a **window of the host's recent segments** (30 s, `RTSP_TILE_LIVE_WINDOW_SECONDS`): the host keeps
375 of them (2.5 min), so a tile that played a moment ago is seen, and a tile that is really black stays dark in all of
them (bug-37646a38: `vpt-nipogi/DEVICE10` read black at 05:48 on 2026-11-15 and played again minutes later).
The report carries both luma's per device (`luma` = the thumbnail, `live_luma` = the live video).

The capture-driven repair has its own switch, `<state>/rtsp-nightly/capture-mode` (`dry` unless it holds `live`), so it
runs report-only until one clean night has been read (manager, 2026-11-11). The report ends with a
`tile snapshots (what the app shows): {...}` count.

**The switch is `live` since 2026-11-15** (the nightly session of 2026-11-11 flipped it, after four clean nights with the
safety checks in place: three dark snapshots 10 s apart, the live video of the tile, and the source's own frames over a
window — a channel must be dark in all of them). It replaces a channel whose **own** picture is black, the same way it
replaces a dead one: same channel under a new URL, else another channel of the same group, renamed. A file is never
replaced, and a host capture that is dark while the source plays is only reported. Back to report-only with
`echo dry > ~/.local/state/ghosty/rtsp-nightly/capture-mode`.

What this still does not see: a tile that is black only in the browser for a reason outside the host (session cookie, CORS,
the page itself). The 2026-11-11 BFM2 case had two layers: first, the snapshot was bright and fresh, but the browser could not mint the host-session cookie on the
other server (CORS refused the new `X-Control-Session` header), virtualpytest BUG-8e34e51d, fixed and deployed the same night (the snapshot now shows); second, its live player stayed black
because of the 4 audio tracks (`multi_audio` above, bug-ea31641c), fixed 2026-11-12. A browser check of the
device page is the only proof for that layer (`vpt-headless-verify` skill, section 2c) — and since 2026-11-27 the night
runs that check itself (`--tiles`, see "The browser layer" above), so the layer is no longer the one thing it cannot see.

### The A/V offset of the host's segment (owner, 2026-11-27)

The `capture` column reads the **segment**; the browser reads the **player**. A segment can be bright and still leave the
tile black, because its audio and its video do not sit on the same timeline: the host's republished segment carries
each elementary stream with its own PTS base, and the browser's player cannot sync two streams that are minutes apart.
Measured on BFM2 (`vpt-lenovo5/DEVICE1`) on 2026-11-27: the newest segment held the **video at 5018.367 s and the audio
at 10590.840 s** — 5572.473 s apart — while the tile was black in the app and the source played (bug-c54ea30f).

The night now reads that offset for every capture (one ffprobe on the segment it already downloads:
`-show_entries stream=index,codec_type,start_time`) and puts it in the report per device (`av`: `audio`, `video`,
`offset` = audio − video). An offset beyond `RTSP_AV_DRIFT_SECONDS` (1 s) is reported as a **capture-side** fault, the
same class as a black snapshot: *"the source plays but the host's republished segment carries the audio N s behind the
video: the browser's player cannot sync the two: host capture side (vpt-stream), not changed"*. A channel that plays is
never replaced because of it. Below the threshold the offset is mux jitter and says nothing (TV3V measured +0.016 s on
2026-11-27 while it played): the number stays in the report, the night does not cry wolf.

**The offset grows, and the report says how fast (owner, 2026-11-27).** The offset alone says how far the two streams
sit apart, not how fast that distance grows: BFM2's was 5572.473 s at 05:48 and 6591.384 s at 17:22 the same day. The
night therefore reads the offsets of the **last night's report** (the same file the delta uses) and writes the rate next
to the offset (`av.rate`, in s/h): the row's action says *"the offset grows 42.5 s/h since the last night"* and the night
prints a line per device (`a/v drift: vpt-lenovo5/DEVICE1 - the offset is 6591.384 s and grows 42.5 s/h since the last
night`). A rate needs two measurements, so there is none on the first night, and a device whose offset was not read
last night has none either. A growing rate points at the capture side: it republishes with a delay that grows.

**The warning before the tile goes black (owner, 2026-12-01).** The offset was read for every capture, but the night
only spoke about it once the tile was already black. The report now carries a **`drift` block** that names the devices
whose drift is heading for a black tile: an offset above `RTSP_AV_WARN_SECONDS` (0.5 s, well above the +0.016 s of mux
jitter) or a distance that grows faster than `RTSP_AV_WARN_RATE_SPH` (5 s/h, so it crosses the 1 s drift line inside the
night). Such a row carries the warning in its `note` field (*"warn: the host's republished segment carries the audio
0.600 s behind the video: the tile reads black once the two are more than 1 s apart"*) and the night prints it
(`a/v drift warning: 1 device(s) drift before their tile goes black`). The fault is still the capture side's and
nothing is still changed: the warning says it early, it does not repair it.

**A distance that shrinks is not a drift (bug-32b978da, 2026-12-02).** The rate is the change of the **distance** (how
far the audio and the video sit apart), not of the signed offset, and only a distance that grows is warned about: a host
that recovers (BFM2: 890.113 s on 2026-12-01, 0.003 s on 2026-12-02, the tile playing) moves away from the black line,
so it is not warned about. The rule used to take the magnitude of the change, so a recovering host was warned about on
the night it recovered, with the sentence "the distance shrinks" and the warning "the tile reads black once the two are
more than 1 s apart" in the same line.

**The line follows the host (owner, 2026-12-01).** A fixed line cried wolf on the hosts whose clock is noisy and said
too late on the clean ones. The line of a host is now **its own noise floor** — the median of the absolute offsets its
devices showed the night before — times `RTSP_AV_NOISE_FACTOR` (6), held between `RTSP_AV_WARN_MIN` (0.1 s) and
`RTSP_AV_WARN_MAX` (2 s). A host that normally jitters 0.4 s is not warned about at 0.6 s; a host that jitters 0.016 s
is warned about from 0.1 s. The report carries the floor and the line of every host (`drift.floors`, `drift.lines`),
so a warning is read against the host it comes from, and the row's note says which line it was compared with. A host
with no history keeps the fixed line.

**The floor is read over several nights (owner, 2026-12-01).** One night is a small sample: a host whose jitter moves
from night to night got a floor that moved with it, so the warning was early on one night and late on the next. The floor
is now the **median of the offsets of the last seven nights** (`RTSP_AV_NOISE_NIGHTS`), the devices of the host together.
It is a median, so one noisy night does not move the floor and one drifting device does not raise it. The nights read
are the ones **before** the night being judged: a device cannot raise the line of the night it is judged in. The report
says how many nights were read (`drift.noise_nights`), next to the floors and the lines.

### The browser layer: what the app really shows (owner, 2026-11-27)

`rtsp_replace.py --tiles` (or `RTSP_TILE_SWEEP=on`) opens every tile of the device-control grid **once** in a headless
browser and writes the verdict into the report as a `tiles` block: `checked`, `playing`, `not_playing`, `no_video`, and the
verdict per tile (`readyState`, how far the clock moved, the brightest pixel of the picture, whether the picture
changes). A tile plays when all hold: a
`<video>` inside the card, `readyState >= 1`, its picture is not black, **something about it moves**, and no failed HLS
request of its own — the conditions of the `vpt-headless-verify` skill, section 2c, with two differences measured on
2026-11-27:

- **`readyState 2` is not the bar.** A healthy live player can sit at `readyState 1` while it shows a bright picture and
  its clock moves (FR Kids 2: alone, `readyState 1` at 4 s and `4` at 6 s; inside the grid, which keeps the other cards'
  pictures loading, it never passed 1 in 15 s). The clock and the picture decide, so the night reads the tiles it sees,
  not the state of a buffer.
- **The clock of the last two seconds is not the bar either.** A live tile at the live edge nudges its clock backward
  when it re-syncs (FireTV −0.05 s, ILTV −0.54 s on 2026-11-27; both are healthy, their clocks run on: FireTV went
  from 119 s to 141 s over 24 s, ILTV from 148 s to 170 s). So the tile is watched over the **whole** time it was read
  (`dt_total`: the clock from the first position the player had to the last one) and its **picture** is hashed twice
  (`picture_changed`): a tile lives when its clock runs, when it ran over the time it was watched, or when its picture
  changes. A frozen slate has none of the three.

A tile that reads broken **inside** the sweep is probed again **on its own** before it is called broken: the sweep's load
can read a playing tile as black (three tiles of the pi4 grid read broken and played at once on 2026-11-27). A tile that
still does not play while its source plays is reported as a capture-side fault (`vpt-stream`), exactly like the A/V
drift: the night **replaces nothing** for it. The frame of a tile that does not play is written in the night's evidence
folder (`<state>/rtsp-nightly/evidence-<day>/tile-<host>-<capture>.png`).

**A tile the night itself saw play is flaky, not a fault of the capture side (owner, 2026-12-02).** The night can read
the same tile twice in one night: the re-check of the tiles that were black the night before opens those cards on their
own, and the sweep of the whole grid opens every card. When the two disagree (on 2026-12-02 `vpt-nipogi/DEVICE7` played
at the re-check and did not play again in the sweep), the tile is **flaky**: the row says so instead of blaming the
host's capture side, the report carries `tile_flaky`, and the night's history lists those tiles apart from the ones that
do not play every time. The night still replaces nothing for either.

**Not every card of the grid is a stream tile.** The grid also shows the drones and the PC screens, and those cards
carry no live player at all: the sweep has no verdict for them, so they are neither playing nor broken (the first whole
night counted a drone card and a PC screen as broken tiles, 2026-11-27). They are counted apart in the report
(`no_video`) and in the night's summary line, and they never become a device's fault.

**The evidence folder holds both sides of the rule.** The frame of a tile that **does not play** is the night's evidence
(`tile-<host>-<capture>.png`), and the frame of a tile that **plays** is kept for the rows that need the proof — a dark
snapshot with a live video, the note (`tile-<host>-<capture>-plays.png`). So "a fixed tile also plays live on hover, and
its picture is not black" has a picture next to it, not only the two numbers of the note.

**Nothing the layer writes carries the token.** The auto-sign token travels in the URL of the page (never in argv,
where the process list would show it), and Playwright quotes that URL in its own error text. The night's report is read
by the owner and pasted into the docs, so every message the sweep leaves (`why`, `not_checked`, a tile's `error`) is
masked: the value of `auto_signed` — and of any other secret query parameter — becomes `***`. The Python masks it again
before the text reaches the report.

**The page load is retried once (owner, 2026-11-27).** One slow page cost the night its whole browser layer: at 17:26
the device-control page did not answer within 30 s, the sweep reported `skipped` and the night said nothing about the
tiles, while the same code had swept the full grid at 17:03 (101 tiles, 99 playing). The page is therefore opened **once
more** before the layer gives up — the navigation and the wait for the cards are the retried unit, so a page that answers
but does not render the grid is retried too (5 s between the tries). A dead browser is not retried on the same page: it
is relaunched, as before. After the second try the layer says what happened (`the tile sweep failed on page 1: … (after
one retry)`), and it is still `skipped` or `partial` — never a false `ok`.

The layer needs `node` and playwright (the VirtualPyTest checkout's, `RTSP_PLAYWRIGHT_PATH`, default
`~/virtualpytest/tests/e2e/playwright/node_modules/playwright`); without them the report says the layer was **skipped**,
never that the tiles played. A sweep that read some tiles and could not finish (the browser died and the relaunched
one could not load the grid) is **partial**: what it read stands, the rest is named in `not_checked`. It is bounded
(`RTSP_TILE_SWEEP_MAX_SECONDS`, 1800 s; `RTSP_TILE_SWEEP_CARD_MS`, 15 s per card) and it runs **after** the probes, so
the probes are not slowed by the browser's own load. The nightly prompt runs the job with `--tiles`.

The tile's identity comes from the stream the player asks for **after the hover**
(`/host/<host>/stream/<capture>/segments/output.m3u8`): hls.js plays through a blob URL, so the card's DOM carries no
stream path and the tile is matched to its device by that request (the previous tile's player is stopped by moving the
mouse off the grid before the next hover, so each tile's request is its own).

**What it costs the night.** Measured on 2026-11-27: 108 cards in about 13 min (~7 s a card: the hover, the player, a
2 s playback window, the picture, and a second picture read to see whether it moves). It runs after the probes, so the
night's length is the probes' plus that. The probes
are the slower half on a night with black channels: the night re-measures a black tile's live layer 120 s later and
reads a channel's own picture over a window before it blames the capture side (that cost is older than this layer).
The card budget is a ceiling, not a cost: the sweep moves on as soon as the player has the picture or its clock moves
(a healthy live player often sits at `readyState 1`, and waiting for `2` cost 15 s a card for nothing).



A tile has **two pictures**, and "fixed" needs both, each with a screenshot looked at:

1. **Snapshot** (`<img>`, `thumbnails/latest.jpg`): what a page with more than 16 tiles shows. Proven by the report's
   `luma` per device and by a headless screenshot of the card (the `capture` column reads both pictures, so `ok` alone
   does not say the snapshot is bright).
2. **Live video** (`<video>`, `segments/output.m3u8`): what a page with 16 tiles or fewer shows, and any tile on hover.
   Proven only by hovering the card (`page.mouse.move` to its centre, 15 s), then a clock that advances and a
   screenshot that is not black. `readyState` 1 with **nothing** buffered (no picture, no clock) is the `multi_audio`
   signature; `readyState` 1 with a bright picture and a moving clock is a playing tile. The nightly reads this layer
   too (`live_luma`), but a segment's first frame can be a transition frame: the browser proof is the one that counts.

The 2026-11-11 close checked the snapshot only and called BFM2 fixed; the owner's view (a filtered page, live video) was
still black. Check the view the owner screenshot shows, not the default one.

After a host-side fix: the host deploy installs the script but does **not** restart `vpt-stream`; until it restarts, the
old ffmpeg command keeps running. Check `journalctl -u vpt-stream` for the new log line (`Audio map for deviceN: -map 0:1?`),
else restart it under the lease: `vpt-lease run node1-vpt <host> --kind host -- ...` with `systemctl restart vpt-stream`
over ssh, or the server's `/server/system/controlHostService` (what `rtsp_replace.py` uses) for a host ssh does not reach.

**The re-check of the tiles that were black the night before (owner, 2026-12-01).** A black tile that plays again the next
night is a fact the night should read, not guess: on 2026-12-01 one of the two black tiles had recovered while two
others had gone black. The night now reads the black and broken tiles of the **last night's report** and opens those
cards again in the browser (a second, short sweep of those cards only). The report carries a `recheck` block — the tiles
it re-checked (`plan`), how many of them play now (`recovered`) and how many are still black (`still_black`) — and the
row of a device that was black last night carries the new verdict (`tile_recheck`).

**It runs on every night (owner, 2026-12-01).** A recovery was read on no night at all, because the re-check waited
for the full sweep. It is a handful of cards, so it now runs even when the night does not sweep the whole grid, and
without a browser it says why instead of staying silent. The card is opened by its title, and the title is not always
the device's name (a device named "PD Movie 12 — The Golem (1920)" shows as "Samsung TV"), so the plan carries both the
device's name and the title of last night's card.

**The night writes its own history section (owner, 2026-12-01).** The history was missing four nights in a row
(2026-11-28 to 2026-12-01): the numbers were in the reports, and writing them into the doc was left to the session
that ran the night. The night now writes its own section — the format this doc uses — to `night-<day>.md` in its state
folder. The numbers of a night are never re-typed by hand again.

**And the night ships it into this doc (owner, 2026-12-01).** The paste was the last manual step, so **the tool** does it
too (`scripts/agent/rtsp_replace.py`, not the session): it opens a worktree of the docs repo (`worktree-night-<day>` in
its state folder), writes its section after the last night of this doc, commits it on `feat/rtsp-nightly-history-<day>`,
pushes it and asks the integration lane to merge it (`integrate request <branch> --repo mycodebox`). The checkout of the
session is never written to, and the worktree is removed again when the night is done. The report says what happened
(`history.shipped`, `history.branch`, `history.request`) and the night prints one line about it.

- a **dry run ships nothing** (the section is still written in the state folder);
- `RTSP_NIGHTLY_SHIP_HISTORY=off` turns the shipping off entirely: a night of a lab must not push;
- `RTSP_NIGHTLY_SHIP_HISTORY=doc` prepares the branch and the commit only, without the push and without the lane: a hand
  merges it;
- `RTSP_NIGHTLY_DOCS_REPO` says which repo the doc is in (by default the repo the tool itself lives in).

Anything that goes wrong is said and never hidden: the section stays in the state folder and the night goes on.

**The sweep says how much of the grid it read (bug-81def50d, owner 2026-12-01).** On 2026-12-01 the sweep opened **70 of
the pi4 grid's 113 cards** and the report still said `status ok` with an empty `not_checked`: a short sweep was
indistinguishable from a full one, so the night's numbers looked like a fleet that plays while most of the grid was
never opened. The grid itself says how many pages it has (MUI's pagination: the numbered buttons "Go to page N"), so the
sweep now compares the pages it walked with the pages the grid shows: a walk that ends early is a **partial** sweep, the
tiles block says why, and the pages it did not read are named. The block also carries the coverage itself
(`coverage`: `pages_walked`, `pages_total`, `cards_seen`), so the report says how much it read: *"113 card(s) of 5 page(s)
walked"*. The same walk that lost its way (the next-page button gone before the page it expected) is named too.



## Schedule and mode

`rtsp-nightly.timer`: **05:45 UTC** daily (`Persistent=true`). After the nightly fleet validation (leases 23:58, runs from 00:30, morning
report 05:15), clear of the 00:30 host cron windows and of the CoC hourly tail (`:00` to about `:38`), 45 min before the Pokemon
review (06:30) and the CoC review (07:30). Mode comes from `<state>/rtsp-nightly/mode` (`dry` unless it holds `live`). The first live
night is the manager's switch after reading one dry report: `echo live > ~/.local/state/ghosty/rtsp-nightly/mode`; back with `echo dry >`.

### What changed since the last night (owner, 2026-11-27)

The report is a table of a hundred rows, and the nightly session was diffing it against yesterday by hand. The run now
compares the night with the **last night's report** (`<state>/rtsp-nightly/report-<day>.json`, the most recent one before
today; a dry report of a day is never the night another one is compared to) and writes a `delta` block:

- `newly_black` / `recovered` / `still_black`: the devices whose tile the capture column reads black, and the ones that play
  again;
- `newly_broken` / `still_broken` / `recovered_broken`: the same for the browser layer (the app's own player does not play);
- `changed_rows`: how many rows moved at all.

One stdout line names it (`since report-2026-11-26.json: 1 newly black, 1 recovered, 2 still black, 0 newly broken in the
app, 0 recovered, 2 row(s) changed`). With no earlier report, the block is empty and the run says so.
The mode file held `live` on 2026-11-11 (first live night, done by hand from the `feat/rtsp-nightly-*` worktree) and again on
2026-11-12, the first night the session ran the job end to end (99 checked, 90 ok, 0 replaced).

### Night of 2026-11-11 (the first live one)

99 streams checked, **2 replaced**, 0 rolled back, 0 cameras down. Three passes, because two things needed a second look:

1. First pass: 99 checked, 28 ok, 11 down, 1 replaced (`vpt-nipogi/DEVICE34`, a dead HLS channel, replaced by another channel of
   the same group and renamed). The 60 file streams of `lenovo-local-hd` and `lenovo-local-low` were `unverified` (no ssh alias
   for them in `RTSP_CHECK_SSH`): they are the boxes `vpt-lenovo-2` and `vpt-lenovo-3` (hostname and machine-id checked on
   2026-11-11), and with the aliases added the night covers all 99.
2. The dead Euronews FR channel (`vpt-nipogi/DEVICE2`) was **not** repaired in the first pass: the host lease was held by another
   session for the whole 20 min wait, so the run gave up and reported it. **A busy lease cost the night one stream**: the run
   waits for the lease, then reports without touching anything, and the stream stays down until the next pass. A second pass
   with `RTSP_LEASE_MAX_WAIT=5` took the lease and restored the same channel under its new upstream URL (the device kept its name).
   The lease wait is now short by default and the blocked repair is retried at the end of the night, so this no longer needs a
   second pass (bug-241e5753, bug-b7f346c7, fixed the same night).
3. Last pass (with the fixes): 99 checked, **89 ok, 0 unverified**, 10 down (8 empty sources + 2 live channels that were frozen
   for a moment and played on the re-probe). Nothing left to repair: both replaced streams play.

The night's budget is `maxReplacementsPerNight` (3) **for the day, not for the run**: the count comes from the journal, so two
passes share it.

`lenovo-local-hd/DEVICE7` (Plan 9) was the one `frozen` file: the film opens on a black leader of 8 identical seconds and the
probe only looked at the first 3, so a file that plays fine was reported as frozen (fixed in `rtsp_check.py` the same night, with
a test). A live picture that does not move is still reported as frozen and never changed.

The run also left its scratch file (the chosen source) in the state dir, one per replacement and per night; it is now deleted
after the apply step (test asserts the state dir holds no `apply-*` file).

The session is MiniMax started by `cbsession` from the `~/virtualpytest` checkout (it makes its own worktree; owner 2026-11-20, so the dashboard groups it under virtualpytest, not mycodebox). It runs
`~/ghosty-sessions/scripts/agent/rtsp_replace.py` (absolute path),
`rtsp_replace.py`, reads the report, writes one line to the manager as the first line of its STATUS when a stream was replaced,
rolled back or a camera is down, and files `found-bug` for a camera down or a rollback.

### Night of 2026-11-12 (live, run by the nightly session)

99 streams checked, **90 ok, 9 down**, **0 replaced**, 0 rolled back, 0 cameras down, 0 unverified. 15 hosts walked, 15 read,
**no inventory error** (every server and every host answered the host-config GET).

- The 9 down: 8 devices with an empty source (`vpt-nipogi` DEVICE4, 5, 6, 17, 22, 23, 24 and `vpt-pi4` DEVICE2; reported by
  name, never changed) and `vpt-lenovo5/DEVICE1`, frozen on the first probe and playing on the confirming re-probe (a slow
  channel, nothing touched). No stream was really down, so nothing had to be replaced and the pool was never used.
- What the app shows (tile snapshots): 79 ok, 3 black, 10 multi_audio, 6 unknown, 1 missing.
  - The 10 `multi_audio` tiles are the known host-side bug (bug-ea31641c): the host stream carries every audio track of a
    multi-rendition HLS master, so the browser's live player can show a black tile while the source plays. All 10 were opened
    in the browser: 9 render a live picture (tile brightest pixel 66-222, the video advances), and **BFM2** (`vpt-lenovo5/DEVICE1`,
    4 tracks) is black in the browser (tile brightest pixel 16/255) while its host snapshot is bright (157): the bug reproduces
    tonight, the browser layer is not fixed.
  - `vpt-nipogi/DEVICE31` (`FR Series — MDL`) is black for good: the channel's own picture is black (host snapshot and source
    frame, luma 16 under 32; still black on a re-check after the run). A headless browser check of the app confirms it: the
    tile renders a black video area (brightest pixel 16/255) while the card chrome is white; the `<video>` inside the tile
    decodes (readyState 4, 320x180) but shows nothing. With `capture-mode` still `dry` the nightly reports it and changes
    nothing; the manager can switch `capture-mode` to `live` (tonight was a clean night) and the channel is then replaced from
    the free lists (bug-de449145).
  - `lenovo-local-low/DEVICE23` and `DEVICE36` were black at 05:48 and fresh and bright (luma 113 and 85) on a re-check 17 min
    later: a transient dark frame on the host capture side, not a dead channel (idea filed, bug-9b0cd7b5).
- The pool was not touched: re-probed from `vpt-pi4` (the host that runs `vpt-rtsp`), `smoke` plays (h264 640x360), and the three
  public candidates still time out on port 554 from `vpt-pi4` and from codebox, so nothing new is vetted (bug-c7c2bb0e,
  bug-6b79b048).

### Night of 2026-11-13 (live, run by the nightly session)

103 streams checked, **93 ok, 10 down**, **0 replaced**, 0 rolled back, 0 cameras down, 0 unverified. 16 hosts walked, 16 read,
**no inventory error** (every server and every host answered the host-config GET).

- The 10 down: 8 devices with an empty source (`vpt-nipogi` DEVICE4, 5, 6, 17, 22, 23, 24 and `vpt-pi4` DEVICE2; reported by
  name, never changed) and 2 live channels that timed out once and played on the confirming re-probe (`vpt-nipogi` DEVICE10 and
  DEVICE27, both `jmp2.uk`; nothing touched). Nothing was really down, so nothing had to be replaced and the pool was never used.
- 103 streams and 16 hosts instead of 99 and 15: `vpt-lenovo1` now carries 3 file devices (`eggs_loop`, `cars_loop`,
  `tennis_analytics_loop`).
- What the app shows (tile snapshots): 94 ok, 2 black, 6 unknown, 1 missing.
  - **No `multi_audio` tile left**: the 10 tiles of 2026-11-12 (`vpt-lenovo5`, `vpt-lenovo6`, `vpt-nipogi`) all read `ok`, and no
    device carries more than one audio track any more. The host-side fix of bug-ea31641c has landed everywhere, so no
    `vpt-stream` restart was needed tonight.
  - The 2 black, opened in the browser (hover, live layer):
    - `vpt-nipogi/DEVICE31` (`FR Series — MDL`) is black for good: the host snapshot and the source frame are black (luma 0)
      and the browser shows the same black picture with the station logo. bug-de449145 is still open, `capture-mode` is still
      `dry`, so the nightly reports it and changes nothing.
    - `lenovo-local-low/DEVICE36` was black at 05:48 (luma 14) and bright again a few minutes later (luma 85), the black
      reading having moved to `lenovo-local-low/DEVICE23` (luma 31): a dark frame of a looping clip, not a dead stream
      (bug-9b0cd7b5). Both tiles play live on hover in the browser (`readyState` 4, the clock advances ~3 s) and show the
      clip's own content (a film frame, then its dark credits). The nightly judges "black" on the thumbnail alone, and a
      looping clip moves: the thumbnail is one moment of it, the live tile another.
    - `BFM2` (`vpt-lenovo5/DEVICE1`) plays its source and its snapshot is bright, but its live tile is still black in the
      browser (`readyState` 1, the clock runs): the known audio/video drift of bug-c54ea30f, not the multi_audio of
      bug-ea31641c (the host segment now carries one audio track).
- The nightly now reads **both** pictures of a tile before calling one black (bug-6b227d92, fixed and merged the same
  night): a dry validation run against the fleet turned `lenovo-local-hd/DEVICE9` (thumbnail luma 19, live video 33) into a
  note instead of a false alarm, while `lenovo-local-low/DEVICE36` (12 / 19) and `vpt-nipogi/DEVICE31` (0 / 16) stayed black,
  which is what they are. The browser confirms the note: on hover `PD Movie 9 — Häxan (1922)` plays (`readyState` 4, the clock
  advances ~3.2 s) and shows the film (22.7% of the picture above the luma threshold), so the dark thumbnail was a dark moment
  of the clip. A black verdict now needs three signals to agree (dark thumbnail, dark live video, black source frame), so the
  capture-driven repair is more conservative than before, never less.
- The pool was not touched: re-probed from `vpt-pi4` (the host that runs `vpt-rtsp`), `smoke` still plays (h264 640x360) and the
  three public candidates still time out on port 554, so nothing new is vetted (bug-c7c2bb0e, still `wontfix`).

Two things the night of 2026-11-11 left open were closed on 2026-11-12 (both with tests):

- The **end-of-night retry** of a repair the first lease wait did not get was verified for real: the real `vpt-lease` CLI against
  the real registry (a short host claim on `vpt-pi4`), the host busy for the first wait, then the retry took the lease and replaced
  the stream. The journal shows `lease_not_granted` and then `replaced`.
- A **refused lease** and a **failed apply step** are now two different outcomes in the report and the journal
  (`lease_not_granted` / `apply_failed`): before, both said "host lease not granted", which sent the reader (and the end-of-night
  retry) after the wrong cause. The apply step always leaves a result behind, and the run also reads the lease CLI's own
  "lease … held, running …" line, so a failed apply is never reported as a refused lease. The lease CLI prints that line **before**
  the command runs, so the run reads its whole output, not the tail of it.

### Night of 2026-11-14 (live, run by the nightly session)

103 streams checked, **94 ok, 9 down**, **0 replaced**, 0 rolled back, 0 cameras down, 0 unverified. 15 hosts walked, 15 read,
**no inventory error** (every server and every host answered the host-config GET). The journal holds 103 `check` events for
this night and nothing else: no `replace`, no `rolled_back`, no `lease_not_granted`, no `apply_failed`.

- The 9 down: 8 devices with an empty source (`vpt-nipogi` DEVICE4, 5, 6, 17, 22, 23, 24 and `vpt-pi4` DEVICE2; reported by
  name, never changed) and `vpt-nipogi/DEVICE27`, which timed out once and played on the confirming re-probe (nothing touched).
  Nothing was really down, so nothing had to be replaced and the pool was never used.
- What the app shows (tile snapshots): 93 ok, 2 black, 6 unknown, 1 stale, 1 missing.
  - The 1 stale tile, `vpt-nipogi/DEVICE21`, was a **host-side stall**, and it was repaired live. The capture's ffmpeg was wedged
    at `frame= 2 fps=0.0`, its log kept moving (so the stale-log watchdog was blind) and its folder held **0 `.ts` segments**; the
    tile's snapshot was 28 739 s old. `vpt-stream` was restarted on that host under its lease
    (`vpt-lease run node1-vpt vpt-nipogi --kind host`), the capture wrote segments again (723 `.ts`, thumbnail age 0 s) and the tile
    plays in the browser (`readyState` 4, the clock advances 84.5 s → 88.5 s, no failed HLS request, a live frame on the
    screenshot). The watchdog that should have done this never fired: see bug-555e3c05 below.
  - The 2 black tiles:
    - `vpt-nipogi/DEVICE7` (Pluto TV) was a **false black**. The nightly judged the channel on its **first frame** only, and that
      frame was the dark start of an ad break (the report reads `source_luma` 27; the nightly's own three probes of that source
      read 144.0 / 17.0 / 116.0). The channel itself is bright: over a window its brightest frame reads 103-119 (windows of
      1-30 s), and 140-194 on the re-check after the fix. The browser confirms the channel plays: `readyState` 4, the clock
      advances 149 s → 152 s, and the tile shows a movie frame. The nightly called the channel black because of that one frame —
      bug-5ab9d8b4, fixed the same night (the channel is now judged over a window; a channel that is really black stays black,
      see `DEVICE31`).
    - `vpt-nipogi/DEVICE31` (`FR Series — MDL`) is black for good: host snapshot 0, live layer 16, source 16 — and 16 over every
      window (1, 3, 6, 12 and 30 s), so the window does not hide it. bug-de449145 is still open and `capture-mode` is still `dry`,
      so the nightly reports it and changes nothing. This device has no device-control card, so there is no browser proof for it.
- The pool was not touched: re-probed from `vpt-pi4` (the host that runs `vpt-rtsp`), `smoke` plays (h264 640x360) and the three
  public candidates still time out on port 554, so nothing new is vetted (bug-c7c2bb0e, still `wontfix`).
- Two defects the night turned up, each fixed on its own branch with a test:
  - **bug-555e3c05** (VirtualPyTest): the capture watchdog compared the age of the newest `.ts` segment only when there *was* a
    segment, so a grabber that wrote none was never restarted — exactly the `DEVICE21` case above, which stayed stale for 8 h
    until a human restarted the service. The grabber's own start is now the clock for that case.
  - **bug-5ab9d8b4** (mycodebox): the nightly judged a live channel on its first frame only — the `DEVICE7` case above. The
    channel is now judged over a window of frames, so an ad break no longer reads as a dead channel.

### Night of 2026-11-15 (live, run by the nightly session)

103 streams checked, **95 ok, 8 down**, **0 replaced**, 0 rolled back, 0 cameras down, 0 unverified. 15 hosts walked, 15 read,
**no inventory error** (every server and every host answered the host-config GET). The journal holds 103 `check` events for
this night and nothing else: no `replace`, no `rolled_back`, no `lease_not_granted`, no `apply_failed`.

- The 8 down: 8 devices with an empty source (`vpt-nipogi` DEVICE4, 5, 6, 17, 22, 23, 24 and `vpt-pi4` DEVICE2; reported by
  name, never changed). Nothing was really down, so nothing had to be replaced and the pool was never used.
- What the app shows (tile snapshots): 93 ok, 3 black, 6 unknown, 1 missing.
  - **No `multi_audio` tile**: no host runs the old `run_ffmpeg.sh` any more, so no `vpt-stream` restart was needed tonight.
  - `vpt-nipogi/DEVICE10` ("FR Movie 7 — Pluto TV Dating") read **black** at 05:48 (thumbnail luma 16, live layer 27) while the
    channel itself was bright (source luma 169 over the window): the blackness was on the host capture side at that moment.
    The host was healthy and was **not touched** — fresh segments and a fresh thumbnail every second, the grabber running since
    the service started. The tile **plays again** minutes later, and the browser proves it (readyState 4, the clock advances, the
    screenshot shows the picture): a dark moment of a Pluto channel, not a fault.
  - `lenovo-local-low/DEVICE35` ("Low 360p Clip 35") read black (thumbnail 0, live layer 15) while the file itself plays
    (h264 640x360 from the host). The browser shows the clip's own **credits frame** (on hover: readyState 4, the clock advances
    to 152 s): the dark frame of the looping clip, not a dead stream.
  - `vpt-nipogi/DEVICE31` ("FR Series — MDL") is black for good: host snapshot 0, live layer 16, source 16 over every window.
    bug-de449145 is still open and `capture-mode` is still `dry`, so the nightly reports it and changes nothing. This device has
    no device-control card, so there is no browser proof for it. (Switched on later the same day: see the next section.)
- The pool was not touched: re-probed from `vpt-pi4` (the host that runs `vpt-rtsp`), `smoke` plays (h264 640x360) and the three
  public candidates still time out on port 554, so nothing new is vetted (bug-c7c2bb0e, still `wontfix`).
- Two ideas the night turned up, both **fixed the same morning on this branch** (the night's report was truthful when it
  was written, so neither cost the night a stream):
  - **bug-37646a38**: the tile's live layer was read from the single newest segment, so one dark segment decided the
    verdict for the whole night — the `DEVICE10` case above, where the tile played again minutes later. The live layer is
    now judged over a window of the host's recent segments (30 s): a tile that plays shows it there, a tile that is really
    black stays dark in all of it (`DEVICE31` stays black).
  - **bug-59664715**: for a file tile the report said "a dark frame of the looping clip itself" without comparing the
    clip's own picture. The clip's own picture is now measured (over a window, past a black leader), so the line says what
    was seen; a file is still only reported, never changed and never blamed on the capture side.

### Later on the night of 2026-11-15 (the nightly session of 2026-11-11, live)

The capture-driven repair was switched on (`<state>/rtsp-nightly/capture-mode` = `live`) after four clean nights with the
safety checks in place, and the nightly repaired the one channel that is black for good. Three passes, because the first
replacement died again minutes later:

1. `vpt-nipogi/DEVICE31` ("FR Series — MDL", black on every night since 2026-11-12: host snapshot 0, live layer 16, source
   16 over every window) was replaced under the host lease at 20:01 UTC with the full host-config payload, a 0600 backup
   and a read-back diff, and renamed "FR Series — RMC Decouverte (1080p)". The first pass could not get the host lease (a
   deployment held it: the 5-min wait ran out and the end-of-night retry's ticket was cancelled by the registry), so the
   next pass took the lease and did the repair.
2. **The new URL was dead 10 minutes later**: the CloudFront master from the upstream channel list still answered HTTP 200,
   but every playback probe failed (no_connect, 6/6 from the host and from codebox): the signed segments inside the
   playlist had expired. It had played at the selection *and* after the `vpt-stream` restart, so no single probe could have
   caught it → **bug-80678895** (the candidate's lifetime, filed with the repro).
3. The same night replaced it again (20:12 UTC) with **"FR Series — TFX (1080p)"**, verified after the run: the tile's
   picture is fresh and bright (luma 169, live layer 155, one audio track) and the source plays from the host (h264
   960x540). **bug-de449145** is closed.
- The switch's safety held: only `DEVICE31` was a candidate. The other dark tiles of the night were left alone — a Pluto
  channel whose own source was bright (a dark moment on the host capture side) and a looping clip's own dark frame.
- The two bugs the 2026-11-15 night had still open are closed: **bug-9b0cd7b5** (a black tile is judged over three dark
  snapshots 10 s apart, so a transient dark moment is no longer reported as a dead channel: `int-1a1ccd263728b7d8b`) and
  **bug-de449145** (the capture-driven repair is live and repaired the channel).
- **bug-80678895** (the candidate that died 10 min after it was installed) is fixed by the **post-install verification**: the
  night re-probes what it installed before it ends and replaces it again when it is dead (the policy bullet above). On
  2026-11-15 it was worked around by hand (a second pass put "FR Series — TFX (1080p)" in place); the tool now does it itself.

### Night of 2026-11-16 (live, run by the nightly session)

103 streams checked, **93 ok, 10 down**, **0 replaced**, 0 rolled back, 0 cameras down, 0 unverified. 15 hosts walked, 15 read,
**no inventory error** (every server and every host answered the host-config GET). The journal holds 103 `check` events for
this night and nothing else: no `replace`, no `rolled_back`, no `lease_not_granted`, no `apply_failed`.

- The 10 down: 8 devices with an empty source (`vpt-nipogi` DEVICE4, 5, 6, 17, 22, 23, 24 and `vpt-pi4` DEVICE2; reported by
  name, never changed) and 2 channels that failed once and played on the confirming re-probe (`vpt-nipogi` DEVICE10 frozen
  once, DEVICE26 timed out once; nothing touched). Nothing was really down, so nothing had to be replaced and the pool was
  never used.
- What the app shows (tile snapshots): 96 ok, 6 unknown, 1 missing.
  - **No `multi_audio` tile**: no host runs the old `run_ffmpeg.sh` any more, so no `vpt-stream` restart was needed tonight.
  - The 2 "dark snapshot but the live video plays" notes, opened in the browser on the pi4 server (hover, live layer), are
    real pictures and not dead tiles: `vpt-nipogi/DEVICE27` ("FR Travel — Voyages & Saveurs") plays (readyState 4, the clock
    advances 128.5 s → 130.9 s, the screenshot shows the channel's own picture) and `lenovo-local-low/DEVICE35`
    ("Low 360p Clip 35") plays (readyState 4, 149.5 s → 151.9 s, 640x360, the screenshot shows the clip's own frame). A dark
    thumbnail of a moving picture, not a dead stream (bug-6b227d92).
  - The 1 `missing` tile is `vpt-nipogi/DEVICE5`, one of the devices with an empty source: there is no snapshot of a stream
    that was never set up. The 6 `unknown` tiles are the other empty-source devices.
- The pool was not touched: re-probed from `vpt-pi4` (the host that runs `vpt-rtsp`), `smoke` plays (h264) and the three
  public candidates still time out on port 554, so nothing new is vetted (bug-c7c2bb0e, still `wontfix`).
- The pi4 server answered a 502 to codebox once, right after the run (200 on the next try): the same slow-origin blip as
  2026-11-12. The run's own inventory reads had no error, so no host was skipped.

### Night of 2026-11-17 (live, run by the nightly session)

103 streams checked, **95 ok, 8 down**, **0 replaced**, 0 rolled back, 0 cameras down, 0 unverified. 15 hosts walked, 15 read,
**no inventory error** (every server and every host answered the host-config GET). The journal holds 103 `check` events for
this night and nothing else: no `replace`, no `rolled_back`, no `lease_not_granted`, no `apply_failed`.

- The 8 down: 8 devices with an empty source (`vpt-nipogi` DEVICE4, 5, 6, 17, 22, 23, 24 and `vpt-pi4` DEVICE2; reported by
  name, never changed). Nothing was really down, so nothing had to be replaced and the pool was never used.
- What the app shows (tile snapshots): 96 ok, 6 unknown, 1 missing.
  - **No `multi_audio` tile**: no host runs the old `run_ffmpeg.sh` any more, so no `vpt-stream` restart was needed tonight.
  - The 2 "dark snapshot but the live video plays" notes, opened in the browser on the pi4 server (hover, live layer), are
    real pictures and not dead tiles: `vpt-nipogi/DEVICE10` ("FR Movie 7 — Pluto TV Dating") plays (readyState 4, the clock
    advances 149.3 s → 159.7 s, 320x180, no failed HLS request, brightest pixel 235/255) and `vpt-nipogi/DEVICE26` ("FR Kids 2 —
    Pluto TV Teen FR") plays (readyState 4, 149.3 s → 160.0 s, 320x180, brightest pixel 235/255). A dark thumbnail of a moving
    picture, not a dead stream (bug-6b227d92). Both clocks run slightly behind wall time (10.4 s and 10.6 s over 12 s): the
    live edge of these Pluto channels, not a frozen tile.
  - The 1 `missing` tile is `vpt-nipogi/DEVICE5`, one of the devices with an empty source: there is no snapshot of a stream
    that was never set up. The 6 `unknown` tiles are the other empty-source devices.
- The pool was not touched: re-probed from `vpt-pi4` (the host that runs `vpt-rtsp`), `smoke` plays (h264 640x360) and the
  three public candidates still time out on port 554 from `vpt-pi4` and from codebox, so nothing new is vetted
  (bug-c7c2bb0e, still `wontfix`).

### Night of 2026-11-18 (live, run by the nightly session)

103 streams checked, **93 ok, 10 down**, **0 replaced**, 0 rolled back, 0 cameras down, 0 unverified. 15 hosts walked, 15 read,
**no inventory error** (every server and every host answered the host-config GET). The journal holds 103 `check` events for
this night and nothing else: no `replace`, no `rolled_back`, no `lease_not_granted`, no `apply_failed`, no `verify`.

- The 10 down: 8 devices with an empty source (`vpt-nipogi` DEVICE4, 5, 6, 17, 22, 23, 24 and `vpt-pi4` DEVICE2; reported by
  name, never changed) and 2 channels that failed once and played on the confirming re-probe (`vpt-nipogi` DEVICE10 timed out
  once, DEVICE27 frozen once; nothing touched). Nothing was really down, so nothing had to be replaced and the pool was never used.
- What the app shows (tile snapshots): 96 ok, 6 unknown, 1 missing.
  - **No `multi_audio` tile**: no host runs the old `run_ffmpeg.sh` any more, so no `vpt-stream` restart was needed tonight.
  - The 2 "dark snapshot but the live video plays" notes, opened in the browser on the pi4 server (hover, live layer), are
    real pictures and not dead tiles: `lenovo-local-hd/DEVICE9` ("PD Movie 9 — Häxan (1922)") plays (readyState 4, the clock
    advances 149.3 s → 151.7 s, 1280x949, no failed HLS request, the screenshot shows the film's own picture, brightest pixel
    255/255) and `lenovo-local-low/DEVICE35` ("Low 360p Clip 35") plays (readyState 4, 149.4 s → 151.9 s, 640x360, brightest
    pixel 255/255, the screenshot shows the clip's own frame). A dark thumbnail of a moving picture, not a dead stream
    (bug-6b227d92).
  - The 1 `missing` tile is `vpt-nipogi/DEVICE5`, one of the devices with an empty source: there is no snapshot of a stream
    that was never set up. The 6 `unknown` tiles are the other empty-source devices.
- The pool was not touched: re-probed from `vpt-pi4` (the host that runs `vpt-rtsp`), `smoke` plays (the only vetted entry) and
  the three public candidates still time out on port 554 from codebox, so nothing new is vetted (bug-c7c2bb0e, still `wontfix`).

### Night of 2026-11-19 (live, run by the nightly session)

103 streams checked, **95 ok, 8 down**, **1 replaced**, 0 rolled back, 0 cameras down, 0 unverified. 15 hosts walked, 15 read,
**no inventory error** (every server and every host answered the host-config GET). The journal holds 207 `check` events for
this night (two passes, see below), 1 `replace` and 1 `verify`.

- The 8 down: 8 devices with an empty source (`vpt-nipogi` DEVICE4, 5, 6, 17, 22, 23, 24 and `vpt-pi4` DEVICE2; reported by
  name, never changed). Nothing else was really down.
- The 1 replaced: `vpt-nipogi/DEVICE7` ("FR Movie 1 — Cine Thriller by Pluto TV"), a dead HLS channel, was replaced by
  another channel of the same group and renamed ("FR Movie 1 — Cine 666 by Pluto TV"): full host-config payload, a 0600
  backup, a read-back diff and a `vpt-stream` restart, all under the host lease. The night verified what it installed 5 min
  later: the new source still plays.
- **Two passes, because the first pass's report file was destroyed by a tooling bug of the session's own making.** The first
  live pass (05:49-05:55 UTC) did the replacement above and wrote the report; a later `rtsp_replace.py --help` call then ran
  the night **again** in dry mode and overwrote the day's live report with an empty one, because the script looked only for
  `--mode` and `--apply` and ignored every other flag. The night was therefore run a second time (06:00-06:06 UTC) to write
  the report again; the second pass changed nothing (the same 8 empty sources, every other stream ok, the replaced channel
  `ok` with a live tile). The report on disk is the second pass. The script now parses its flags (`--help` prints the usage
  and exits, an unknown flag is an error and nothing runs) and a **dry** run writes `report-<day>-dry.json` beside the day's
  live report instead of replacing it.
- What the app shows (tile snapshots): 95 ok, 1 black, 6 unknown, 1 missing.
  - **No `multi_audio` tile**: no host runs the old `run_ffmpeg.sh` any more, so no `vpt-stream` restart was needed tonight.
  - The 1 black is `lenovo-local-low/DEVICE36` ("Low 360p Clip 36"): the tile's snapshot and its live video are dark **and**
    the clip's own picture is dark too (luma 22), so the black frame is the clip's own, not a dead stream (bug-59664715). The
    browser confirms it: on hover the tile plays (`readyState` 4, the clock advances 149.2 s → 151.6 s, 640x360, no failed
    HLS request) and the screenshot shows the clip's own credits frame.
  - The replaced channel's tile plays in the browser too: `readyState` 4, the clock advances 9.1 s → 13.1 s, 320x180, no
    failed HLS request; the tile shows the Pluto logo slate the channel plays at that moment (its own picture, a logo card
    on a dark background — the night read it as a note, "the tile's snapshot was dark but the live video plays (snapshot
    luma 13, live luma 46)").
  - The 1 `missing` tile is `vpt-nipogi/DEVICE5`, one of the devices with an empty source; the 6 `unknown` tiles are the other
    empty-source devices.
- The pool was not touched: re-probed from `vpt-pi4`, `smoke` plays (the only vetted entry) and the three public candidates
  still time out on port 554 from codebox, so nothing new is vetted (bug-c7c2bb0e, still `wontfix`).
- **One observation, not a repair**: the app's tile still shows the *old* title for the renamed device
  ("FR Movie 1 — Cine Thriller by Pluto TV") while the host's own config (what the nightly writes, and what the UI writes)
  already holds the new one ("FR Movie 1 — Cine 666 by Pluto TV"). The app's device list comes from the host's heartbeat
  inventory, not from that config; the rename of 2026-11-15 (`DEVICE31` → "FR Series — TFX (1080p)") did reach the app, so
  this looks like a refresh lag in the host's device inventory. The tile itself plays (proof above). Filed as an idea for
  the VirtualPyTest side: bug-b1938328 — **fixed since** (the host now refreshes the devices it knows after a config save, so
  the next ping carries the new name; VirtualPyTest main `9c29d008c2be`, merged 2026-11-19). **Verified live** on the host
  where the rename happened: it was deployed with the fix, a rename through the host config reached the app 25 s later (the
  next ping), and the restore came back with it. The other hosts pick the fix up at their next deploy.
- **The nightly now checks the title the app shows** (idea bug-ee21b77c, shipped after that night): when the night renames a
  device it reads back the title the app shows for it and says so in the row ("the app shows the new title …" or "the app still
  shows the title …"), with `app_title` in the report and a `verify` event (`title_updated` / `title_stale`) in the journal. The
  night of 2026-11-19 ran before the check existed, so the title of the renamed device was read by hand instead: the app shows
  "FR Movie 1 — Cine 666 by Pluto TV" for `vpt-nipogi/device7` (the new title), which is what the check reads today.

### Night of 2026-11-20 (live, run by the nightly session)

103 streams checked, **94 ok, 9 down**, **1 replaced**, 0 rolled back, 0 cameras down, 0 unverified. 15 hosts walked, 15 read,
**no inventory error** (every server and every host answered the host-config GET). The journal holds 104 `check` events for
this night (the source the night installed is checked again at the end of the night), 1 `replace` and 2 `verify`. **One pass.**

- The 9 down: 8 devices with an empty source (`vpt-nipogi` DEVICE4, 5, 6, 17, 22, 23, 24 and `vpt-pi4` DEVICE2; reported by
  name, never changed) and 1 dead HLS channel (`vpt-nipogi/DEVICE3`), which the night replaced. The fleet carries **no IP camera
  device** tonight (the kinds are `file` 67, `hls` 28, `no_source` 8), so no camera is down.
- The 1 replaced: `vpt-nipogi/DEVICE3` ("FR News 3 — CNEWS PRIME"), a dead HLS channel, was replaced by another channel of the
  same group and renamed ("FR News 3 — Africa 24 English (1080p)"): full host-config payload, a 0600 backup, a read-back diff and
  a `vpt-stream` restart, all under the host lease. The night verified what it installed 5 min later (`verify` event `plays`: the
  new source still plays) and read the title the app shows (`verify` event `title_updated`: the app shows the new title).
  - The tile is proven in the browser, not from its snapshot: on hover `readyState` 4, the clock advances 149.3 s → 151.7 s,
    320x180, no failed HLS request, and the screenshot shows the channel's own picture (Africa 24 on air).
  - The tile read `stale` **during** the run: the host rewrites its thumbnail about once a second and the `vpt-stream` restart had
    just happened. A re-check a few minutes later reads `ok`, age 1 s, luma 250, live layer 231, one audio track: the stale
    reading was the restart gap, not a stopped host.
- What the app shows (tile snapshots): 95 ok, 6 unknown, 1 stale, 1 missing.
  - **No `multi_audio` tile**: no host runs the old `run_ffmpeg.sh` any more, so no `vpt-stream` restart was needed tonight.
  - The 1 "dark snapshot but the live video plays" note, `vpt-nipogi/DEVICE10` ("FR Movie 7 — Pluto TV Dating"), is a real picture:
    the browser proves it (`readyState` 4, the clock advances 149.3 s → 151.7 s, 320x180, no failed HLS request, the screenshot
    shows the film's own frame). A dark thumbnail of a moving picture, not a dead stream (bug-6b227d92). The re-check after the
    run reads `ok` (luma 213, live layer 199).
  - The 1 `missing` tile is `vpt-nipogi/DEVICE5`, one of the devices with an empty source; the 6 `unknown` tiles are the other
    empty-source devices.
- **Every tile was opened in the browser too, not only the one the night replaced.** All 103 devices are accounted for: 96 tiles
  hovered one by one (the host and the capture read from the stream URL inside the tile's own `<video>`, so no tile is guessed
  from its title), 1 device with no tile at all (`vpt-nipogi/DEVICE5`: an empty source, no name, no snapshot) and 6 without a
  capture path (no tile by definition). **95 of the 96 play in the browser**: `readyState` 4, the clock advancing, no failed HLS
  request, and a picture that is not black (the picture area reads 19-164; the darkest are a looping clip's own dark frame, the
  clip's own picture as the night measures it).
  - **The 1 that does not is `vpt-lenovo5/DEVICE1` (BFM2)**: `readyState` 1 and a black picture area while the clock runs, with
    the host snapshot bright and the source playing. That is **bug-c54ea30f** (the audio drifts minutes ahead of the video, still
    `open`, filed 2026-11-12 as `large`: the drift mechanism is not identified, and a fix needs a `run_ffmpeg.sh` change plus a
    soak across ad breaks). The nightly changes nothing here: the source plays and the fault is in the browser layer. A
    `vpt-stream` restart under the host lease realigns the A/V for a while (the gap regrows about 60 s/h), but that would mask
    the filed bug instead of fixing it, so it is left to the bug's owner.
- The pool was not touched: re-probed, `smoke` plays (the only vetted entry, from `vpt-pi4`) and the three public candidates still
  time out on port 554 from codebox, so nothing new is vetted (bug-c7c2bb0e, still `wontfix`).

### Night of 2026-11-22 (live, run by the nightly session)

103 streams checked, **95 ok, 8 down**, **0 replaced**, 0 rolled back, 0 cameras down, 0 unverified. 16 hosts walked, 16 read,
**no inventory error** (every server and every host answered the host-config GET). The journal holds 103 `check` events for
the live pass and nothing else: no `replace`, no `rolled_back`, no `lease_not_granted`, no `apply_failed`, no `verify`.

- The 8 "down" of that report were **8 devices with no source at all** (`DEVICE_VIDEO` empty): `vpt-nipogi` DEVICE4, 5, 6, 17,
  22, 23, 24 (six of them hold nothing but `DEVICE_MODEL`) and `vpt-pi4` DEVICE2. They are reported by name and never
  changed: there is no stream to repair, and which channel an empty slot should show is the owner's call (2026-11-11).
  **No stream was really down**, so nothing had to be replaced and the pool was never used.
- **One of the 8 was not even an empty slot**: `vpt-pi4/DEVICE2` ("YouTube live") is modelled as `rtsp_video` but keeps its
  source in `DEVICE_YOUTUBE_URL`, so the night read an empty `DEVICE_VIDEO` and counted a **working device as a down stream**
  (its tile is fresh and bright: luma 181, live layer 172, age 1 s; it has no device-control card, so there is no browser
  proof, like `DEVICE31` on 2026-11-15). It is now the kind `youtube` with the status `not_managed` (fixed the same day).
- What the app shows (tile snapshots): 95 ok, 7 unknown, 1 missing, **0 black, 0 multi_audio** — no host runs the old
  `run_ffmpeg.sh`, so no `vpt-stream` restart was needed tonight.
  - The 1 `unknown` that is not an empty slot, `vpt-nipogi/DEVICE25` ("FR Kids 1 — Pluto TV Kids Classics FR"), is proven in the
    browser: on hover the tile plays (`readyState` 4, the clock 90.7 s → 93.1 s → 96.1 s, 320x180, not paused, no failed HLS
    request) and the screenshot shows the channel's own picture. The night's `unknown` (a dark snapshot, luma 2, and a live
    layer it could not read) was a dark moment of the channel, not a dead tile.
  - The 6 others are the empty slots (no capture path) and the 1 `missing` is `vpt-nipogi/DEVICE5` (an empty source: there is
    no snapshot of a stream that was never set up).
  - The 1 note, `vpt-nipogi/DEVICE7` ("FR Movie 1 — Cine 666 by Pluto TV"): a dark snapshot but the live video plays (snapshot
    luma 13, live luma 205) — a dark moment of the channel, not changed.
- The pool was not touched: re-probed, `smoke` plays (the only vetted entry, from `vpt-pi4`) and the three public candidates
  still time out on port 554 from codebox, so nothing new is vetted (bug-c7c2bb0e, still `wontfix`).
- **The summary now separates the three cases** (fixed the same day, 2026-11-22): a device without a source and a device the
  nightly does not manage are not down streams, so the line reads "103 streams, 0 down, 7 without a source, 1 not managed"
  instead of "8 down" (which read like 8 broken streams, and asked why the job did not fix them). A dry validation run against
  the fleet with the patched tool confirms it (`report-2026-11-22-dry.json`, written beside the day's live report, which it
  does not touch).
  - That dry run read `vpt-nipogi/DEVICE10` ("FR Movie 7 — Pluto TV Dating") as a timeout that **played on the confirming
    re-probe** (nothing touched, its tile is ok) and read the pool's `smoke` as `frozen` under the parallel load of 103 probes;
    re-probed alone from `vpt-pi4` it plays (h264 640x360). Both are transients of a loaded host, not dead sources. Such a
    channel now reads the status `flaky` (it plays), so it is not counted as down (2026-11-22).

### Night of 2026-11-24 (live, run by the nightly session)

103 streams checked, **95 ok, 0 down**, **0 replaced**, 0 rolled back, 0 cameras down, 0 unverified. 16 hosts walked, 16 read,
**no inventory error** (every server and every host answered the host-config GET). The journal holds 103 `check` events for
this night and nothing else: no `replace`, no `rolled_back`, no `lease_not_granted`, no `apply_failed`, no `verify`.

- **Nothing was really down**, so nothing had to be replaced and the pool was never used. The 103 devices are 67 files, 28 HLS
  channels, 7 devices with an empty source (`vpt-nipogi` DEVICE4, 5, 6, 17, 22, 23, 24) and 1 YouTube device
  (`vpt-pi4/DEVICE2`, not managed, not down). The fleet carries **no IP camera device** tonight, so no camera is down.
- What the app shows (tile snapshots): 93 ok, 3 black, 6 unknown, 1 missing.
  - **No `multi_audio` tile**: no host runs the old `run_ffmpeg.sh`, so no `vpt-stream` restart was needed tonight.
  - The 3 black, each opened in the browser (hover, live layer): **all three play**.
    - `lenovo-local-low/DEVICE23` ("Low 360p Clip 23") and `lenovo-local-low/DEVICE36` ("Low 360p Clip 36") are files: the
      clip's own picture is what the tile shows (the browser sees the film's credits frame, brightest 227, and the clip's own
      dark credits frame, mean luma 2.8). A file is only reported, never changed (bug-59664715).
    - `vpt-nipogi/DEVICE13` ("FR Movie 4 — Cine Romance by Pluto TV") is the interesting one: the source plays (luma 151) while
      the tile's snapshot (0) and its live layer (16) are dark at the time of the check, and **the browser plays the channel
      bright** 4 min later (`readyState` 4, the clock advances, brightest 253/255). A dark scene can outlast the 30 s window
      the live layer is judged over, so the night called a playing tile black. **bug-9a0cd4c9**: the night now reads the
      tile's live layer once more (`RTSP_TILE_RECHECK_SECONDS`, 120 s) before it blames the capture side, and writes a tile
      that plays then as the note it is. Fixed the same day (see the commit below).
  - The 1 note, `vpt-nipogi/DEVICE10` ("FR Movie 7 — Pluto TV Dating"): the snapshot was dark but the live video plays
    (snapshot luma 14, live luma 204); the browser confirms it (`readyState` 4, brightest 255/255).
  - The 6 `unknown` are the empty slots (no capture path) and the 1 `missing` is `vpt-nipogi/DEVICE5` (an empty source: there
    is no snapshot of a stream that was never set up).
- **Every tile of the grid was opened in the browser**, one by one (the pi4 server's device-control grid: 108 cards, 5 pages
  of 24), so the night's numbers are not the night's own opinion. All **96** tiles of the night's stream devices were
  matched and measured: **92 play** (the clock advances and the picture is not black), **2 are black** and **2 show the clip's
  own dark frame** while they advance.
  - The 2 that are black are browser-layer faults, not dead streams (the nightly read both as `ok`, and their sources play):
    **BFM2** (`vpt-lenovo5/DEVICE1`: `readyState` 1, a black picture, a clock that advances while the host snapshot is
    bright) is bug-c54ea30f (the audio drifts ahead of the video), and **`vpt-nipogi/DEVICE36`** ("FR Regional 5 — TV3V")
    shows the same signature (`readyState` 1, a black picture, a clock that does not move) while the host serves the
    playlist and the segments with HTTP 200.
    - The host's own segment says why: probed with ffprobe, `capture36`'s newest segment has the **video at 83321.047 and
      the audio at 83300.903 — the audio 20 s ahead of the video**, while the healthy captures of the same host
      (`capture13`, `capture31`) carry the audio and the video on the same start time. The browser cannot sync them, so the
      video never starts: a black tile with a clock that does not move. Filed as **bug-3954b7de** (the A/V drift of
      bug-c54ea30f on a second channel, with the measured offset).
  - The 2 that advance on a dark picture are files: the clip's own frame (`lenovo-local-low/DEVICE12` and `DEVICE35`).
  - The 12 other cards of the grid are not the night's stream devices: 7 have no video at all (the PC hosts, the two
    drones) and 5 play. The proof is in the evidence folder of the night
    (`~/.local/state/ghosty/rtsp-nightly/evidence-2026-11-24/`), with a screenshot per tile that did not show a picture.
- The pool was not touched: re-probed, `smoke` plays (the only vetted entry, from `vpt-pi4`) and the three public candidates
  still time out on port 554 from codebox, so nothing new is vetted (bug-c7c2bb0e, still `wontfix`).
- **A trap the night's own browser proof walked into** (fixed the same day): the device-control grid appears only after the
  auth round trip and the host fetch — 0 cards while the page reads "Checking authentication…", the grid after ~24 s on the
  pi4 server — and it is paginated (24 cards per page, 5 pages). A probe that lists the card titles after a fixed 6 s wait
  reads an empty grid and reports a present device as absent. The recipe is in the `vpt-headless-verify` skill and in
  `docs/agent/validation/TESTING.md` of the VirtualPyTest repo.

### Night of 2026-11-27 (live, run by the nightly session) — and the two layers the owner added that day

**The night.** 103 checked, 95 ok, 0 down, **0 replaced**, 0 rolled back, 0 cameras down; 16 hosts walked and read, no
inventory error. Nothing was really down, so nothing had to be replaced and the pool was never used (the 103 devices:
67 files, 28 HLS channels, 7 empty slots, 1 YouTube device; no IP camera device in the fleet). Tile snapshots: 95 ok,
1 black, 6 unknown, 1 missing; two notes (a dark thumbnail with a live video: `lenovo-local-low/DEVICE36` and
`vpt-nipogi/DEVICE21`). No `multi_audio` tile, so no `vpt-stream` restart was needed.

**The two layers the owner said yes to the same day** (the improvement suggestions of the nightly session, triaged by
Opus for the owner: build the A/V offset and the browser layer, the note out of the action column; the empty-slot
suggestion and the pool-candidate skip stay with the owner).

- **The A/V offset** of the host's republished segment (one ffprobe on the segment the job already downloads): BFM2
  (`vpt-lenovo5/DEVICE1`) carries its audio at 10590.840 s and its video at 5018.367 s — **6171.358 s apart** at 13:20
  (5572.473 s at 05:48: the drift grows), which is why the tile is black while the source plays (bug-c54ea30f).
  `FR Kids 1` (`vpt-nipogi/DEVICE25`) reads +5.13 s, **`FR Movie 1 — Cine 666`** (`vpt-nipogi/DEVICE7`) **+10.163 s** (the
  drift of bug-16d06d74 reproduced: the tile shows the channel's own slate and its clock does not move), and
  `FR Regional 5 — TV3V` (`vpt-nipogi/DEVICE36`) **+0.016 s** — in sync, and it plays in the browser tonight.
- **The browser layer**: every tile of the grid opened once (`scripts/agent/rtsp_tiles.mjs`). Measured live at 16:18,
  a whole capped night end to end (`exit=0`, 16 hosts walked and read, no inventory error): **101 stream tiles checked,
  99 play, 2 do not** — BFM2 (the black tile of the drift above) and `Samsung TV` (`vpt-nipogi/DEVICE50`: a black
  picture, brightest pixel 14, while the clock runs) — and **7 cards carry no live player at all** (the Windows PC, the
  two drones, three Lenovo hosts and the pi4): they are not stream tiles, so they are counted apart, never judged and
  never a fault of a device.
- **The empty slots** (owner, 2026-11-27): the seven slots of `vpt-nipogi` (`DEVICE4`, `5`, `6`, `17`, `22`, `23`,
  `24`) each got a **suggestion** from the free lists, probed from the host: 20 Minutes TV, ADN TV+, Africa 24 Sport,
  Alerte a Malibu, BFM2 (the CloudFront source, not the host's republished one), Canal+ Sport, Cine Action by Pluto TV —
  every one of them "plays" when probed from `vpt-nipogi`, and **nothing was applied** (dry run; an empty source is the
  owner's call). The proposal is taken from our verified copy first, so it is the same from one night to the next
  unless a candidate stops playing.
- **The pool** (owner, 2026-11-27): the three public candidates read `skipped` with their reason instead of timing out
  for 13 nights running: `pool: smoke ok (from vpt-pi4), wowza-bbb skipped (port 554 to it was blocked from codebox and
  3 lab hosts on 2026-11-11 and it timed out every night since (13 nights to 2026-11-27): the night does not probe it any
  more and it stays unvetted), rtsp-stream-pattern skipped (…), rtsp-stream-movie skipped (…)`.
- **The delta** (owner, 2026-11-27): the report says what changed since the last night's report: at 17:03
  `newly_broken: [lenovo-local-hd/DEVICE12, vpt-lenovo5/DEVICE1]` (the browser's own player stopped on the two
  devices the sweep read broken), 0 newly black, 0 recovered.

**The traps of the new layer, all found and fixed on the day it was written:**

- The HLS failures of a tile are **its own**: the first version counted them over the whole sweep, and one broken tile
  condemned every tile after it.
- The browser **dies with a grid of a hundred players**: the layer relaunches it per page of the grid and whenever the
  page dies, and it keeps the tiles it already read.
- hls.js plays through a **blob URL**: the card's DOM carries no stream path, so a tile is matched by the stream its
  player asks for **after the hover** (the previous tile's player is stopped by moving the mouse off the grid first).
- A **file's own dark frame reads as a black tile**: a file is measured against its own picture, never blamed on the
  capture side.
- The **grid loads late** (0 cards while the page reads "Checking authentication…") and is paginated (24 cards a page,
  5 pages): the layer waits for the cards and walks the pages.
- **Not every card of the grid is a stream tile**: the drones and the PC screens carry no `<video>` at all, and the
  first whole night counted them as broken tiles. They are seen and counted apart (`no_video`), never judged.
- **A healthy live player can sit at `readyState 1`** while it shows a bright picture and its clock moves (FR Kids 2),
  and a live tile at the live edge **nudges its clock backward** when it re-syncs (FireTV −0.05 s, ILTV −0.54 s: both
  healthy). Waiting for `readyState 2` and reading the last two seconds of the clock read healthy tiles as broken, so
  the tile is watched over the whole time it was read and its picture is hashed twice (see the browser layer above).

### Night of 2026-11-28 (live, run by the nightly session)

103 streams checked, **95 ok, 0 down**, 0 replaced, 0 rolled back, 0 cameras down, 0 unverified. 16 hosts walked, 16 read,
**no inventory error**. The journal holds 103 `check` events for this night and nothing else.

- **Nothing was really down**, so nothing had to be replaced and the pool was never used. The 103 devices are 67 files,
  28 HLS channels, 7 devices with an empty source (`vpt-nipogi` DEVICE4, 5, 6, 17, 22, 23, 24) and 1 YouTube device
  (`vpt-pi4/DEVICE2`, not managed, not down). The fleet carries **no IP camera device** tonight, so no camera is down.
- What the app shows (tile snapshots): 96 ok, 6 unknown, 1 missing — the 6 `unknown` are the empty slots (no capture
  path) and the 1 `missing` is an empty slot with no snapshot at all.
- **The browser layer**: 108 cards read, 101 stream tiles checked, **99 play**, 2 do not, and 7 cards carry no live player
  at all (the PC hosts, the two drones): they are counted apart, never judged, never a fault of a device.
  - The 2 that do not play are browser-layer faults, not dead streams (the nightly read both as `ok`, and their sources
    play): **`vpt-nipogi/DEVICE33`** ("FR Regional 2 — ILTV": `readyState` 1, a black picture, the clock moves) — the
    host's republished segment carries the audio **89569.581 s** away from the video, the drift family of bug-c54ea30f
    (an offset read every night: this one would have been warned about days before it went black, see the drift warning
    above) — and **`lenovo-local-hd/DEVICE12`** ("PD Movie 12 — The Golem (1920)", whose card shows as "Samsung TV":
    `readyState` 4, the clock moves, the picture changes but its brightest pixel is 24), which is a **file**: its own dark
    frame, never blamed on the capture side (bug-59664715).
- **The empty slots**: the same seven proposals as the night before (20 Minutes TV, ADN TV+, Africa 24 Sport, Alerte a
  Malibu, BFM2, Canal+ Sport, Cine Action by Pluto TV), each probed from the host, **nothing applied**. The same five
  channels every night is what made the owner ask for the rotation (owner, 2026-12-01).
- **The pool**: the loopback source read `frozen` that night (its picture does not move), the three public candidates
  stay `skipped` with their reason (they are not probed any more).
- **The delta** (since the report of 2026-11-27): `newly_broken: [lenovo-local-hd/DEVICE12, vpt-nipogi/DEVICE33]`
  (the browser's own player stopped on the two devices the sweep read broken), 0 newly black, 0 recovered, 2 rows changed.

### Night of 2026-11-29 (live, run by the nightly session)

103 streams checked, **95 ok, 1 down**, **1 replaced**, 0 rolled back, 0 cameras down, 0 unverified. 17 hosts walked, 17
read, **no inventory error**. The journal holds 103 `check` events, 1 `replace` and 2 `verify` for this night.

- **The 1 down, replaced**: `vpt-nipogi/DEVICE20` ("FR Anime 2 — viaTelePaese"), an HLS channel that did not answer
  (`no_connect`), was replaced by another channel of the same group, "France 3 Cote d'Azur" (720p), and the device was
  renamed: full host-config payload, a 0600 backup, a read-back diff and a `vpt-stream` restart, all under the host
  lease. The night verified what it installed before it ended (`verify`: the new source still plays) and read the title
  the app shows for the renamed device ("FR Anime 2 — France 3 Cote d'Azur (720p)").
- What the app shows (tile snapshots): 95 ok, 6 unknown, 1 stale, 1 missing. The 1 `stale` is the device that was
  replaced: its host had not written a new snapshot yet.
- **The browser layer**: 109 cards read, 102 stream tiles checked, **99 play**, 3 do not, 7 cards with no live player.
  - The 2 that belong to the night's devices: **BFM2** (`vpt-lenovo5/DEVICE1`: `readyState` 1, a black picture, the clock
    moves; the offset 651.1 s and **shrinking** 284.8 s/h) and the device that was replaced, whose tile had not come back
    yet (`readyState` 0, no clock). The third broken card ("Fire TV Vega .53") belongs to a device the night does not
    manage.
  - **The drift moves**: BFM2's offset was 5572.473 s on 2026-11-27, 651.1 s tonight and 2623.697 s on 2026-11-30 — the
    distance grows and shrinks, and the tile stays black.
- The 1 note: `lenovo-local-low/DEVICE36` ("Low 360p Clip 36"): the snapshot was dark but the live video plays (snapshot
  luma 11, live luma 127), not changed.
- **The pool**: the loopback source plays (`ok`, from `vpt-pi4`), the three public candidates stay `skipped`.
- **The delta** (since the report of 2026-11-28): `newly_broken: [vpt-lenovo5/DEVICE1, vpt-nipogi/DEVICE20]`,
  `recovered_broken: [lenovo-local-hd/DEVICE12, vpt-nipogi/DEVICE33]` — the two tiles of the night before play again.

### Night of 2026-11-30 (live, run by the nightly session)

103 streams checked, **95 ok, 0 down**, 0 replaced, 0 rolled back, 0 cameras down, 0 unverified. 16 hosts walked, 16 read,
**no inventory error**. The journal holds 103 `check` events for this night and nothing else.

- **Nothing was really down**, so nothing had to be replaced and the pool was never used: 67 files, 28 HLS channels,
  7 empty slots, 1 YouTube device; no IP camera device in the fleet.
- What the app shows (tile snapshots): 95 ok, 7 unknown, 1 missing.
- **The browser layer**: the whole grid that night (**113 cards**), 101 stream tiles checked, **99 play**, 2 do not, and
  12 cards carry no live player (the PC hosts, the two drones, the Lenovo hosts and the pi4).
  - The 2 that do not play: **BFM2** (`vpt-lenovo5/DEVICE1`: `readyState` 1, a black picture, the clock moves; the offset
    2623.697 s, **growing** 82.4 s/h) and **`vpt-nipogi/DEVICE7`** ("FR Movie 1 — Cine 666 by Pluto TV": `readyState` 1,
    the brightest pixel 238, the clock does not move): the host capture side, and the night replaces nothing.
- The 1 note: `lenovo-local-low/DEVICE36` ("Low 360p Clip 36"): the snapshot was dark, the live video plays (snapshot
  luma 9, live luma 127).
- **The pool**: the loopback source read `frozen` again, the three public candidates stay `skipped`.
- **The delta** (since the report of 2026-11-29): `newly_broken: [vpt-nipogi/DEVICE7]`, `still_broken:
  [vpt-lenovo5/DEVICE1]`, `recovered_broken: [vpt-nipogi/DEVICE20]` (the replaced device's tile plays again).

### Night of 2026-12-01 (live, run by the nightly session) — and the sweep that read half the grid

### Night of 2026-12-02 (live, run by the nightly session)

103 streams checked, **95 ok, 0 down**, 0 replaced, 0 rolled back, 0 cameras down, 0 unverified. 16 hosts walked, 16 read, **no inventory error**.

- What the app shows (tile snapshots): {"ok": 96, "unknown": 6, "missing": 1}.

- The browser layer: 113 card(s) of 5 page(s) walked, 101 tiles checked, 100 play, 1 do not, 12 card(s) without a live player (never judged).

- The tiles that do not play: vpt-nipogi/DEVICE7 (FR Movie 1 — Cine 666 by Pluto TV) (the capture side's fault, nothing replaced).

- The notes:
  - lenovo-local-low/DEVICE36: the tile's snapshot was dark but the live video plays (a dark moment of the clip), not changed (snapshot luma 22, live luma 55)
  - vpt-lenovo5/DEVICE1: warn: the host's republished segment carries the audio 0.003 s behind the video, and the distance shrinks 37.0 s/h since the last night (the line of that host is 0.1 s): the tile reads black once the two are more than 1 s apart (the browser's player cannot sync them)
  - vpt-nipogi/DEVICE10: the tile's snapshot was dark but the live video plays (a dark moment of the channel), not changed (snapshot luma 16, live luma 72)
  - vpt-nipogi/DEVICE21: the tile's snapshot was dark but the live video plays (a dark moment of the channel), not changed (snapshot luma 20, live luma 186)

- The drift warning: 1 device(s) drift before their tile goes black (vpt-lenovo5/DEVICE1).

- The re-check of the tiles that were black on report-2026-12-01.json: 2 checked, 2 play now, 0 still black.

- The empty slots (proposed, nothing applied):
  - vpt-nipogi/DEVICE17: Cine d'Asie by Pluto TV (held for 1 night(s))
  - vpt-nipogi/DEVICE22: Cine Horreur by Pluto TV (held for 1 night(s))
  - vpt-nipogi/DEVICE23: Cine Nanar (held for 1 night(s))
  - vpt-nipogi/DEVICE24: Cine Retro by Pluto TV (held for 1 night(s))
  - vpt-nipogi/DEVICE4: Cine Thrillers by Pluto TV (held for 1 night(s))
  - vpt-nipogi/DEVICE5: Cine Western by Pluto TV (held for 1 night(s))
  - vpt-nipogi/DEVICE6: DBM TV (held for 1 night(s))

- The delta: since report-2026-12-01.json: 0 newly broken, 0 recovered, 1 still black.

103 streams checked, **95 ok, 0 down**, 0 replaced, 0 rolled back, 0 cameras down, 0 unverified. 16 hosts walked, 16 read,
**no inventory error**. The journal holds 103 `check` events for this night and nothing else.

- **Nothing was really down**, so nothing had to be replaced and the pool was never used: 67 files, 28 HLS channels, 7
  empty slots, 1 YouTube device; no IP camera device in the fleet.
- What the app shows (tile snapshots): 96 ok, 6 unknown, 1 missing. **No `multi_audio` tile**, so no `vpt-stream` restart
  was needed tonight.
- **The browser layer read only part of the grid, and did not say so** (bug-81def50d): the report says `status ok`,
  58 checked, 56 playing, 2 not playing, 12 cards without a live player — but the sweep opened **70 of the pi4 grid's
  113 cards** and stopped there, with an empty `not_checked`. A full sweep of the same code path at 07:18 read **113
  rows, 101 checked, 98 playing, 3 not playing**: the grid is fully readable, the night stopped early. Until the sweep
  says how much of the grid it read (owner, 2026-12-01), the tile numbers of that night are read with that in mind.
  - The 2 the night itself read broken: **BFM2** (`vpt-lenovo5/DEVICE1`: `readyState` 1, a black picture, the clock
    moves; the offset 890.113 s, shrinking 72.4 s/h) and **`vpt-nipogi/DEVICE7`** ("FR Movie 1 — Cine 666 by Pluto TV":
    `readyState` 1, a black picture, the clock moves). Both were already broken the night before (`still_broken`, 0
    changed rows), both are the capture side's fault, and neither was changed.
  - The full sweep at 07:18 read two more as broken: **`vpt-nipogi/DEVICE25`** and **`vpt-nipogi/DEVICE26`** — the same
    drift family, and the set moves from night to night (DEVICE7 had recovered by then). The evidence was added to the
    known records (bug-3954b7de, bug-16d06d74).
- The 1 note: `lenovo-local-low/DEVICE23` ("Low 360p Clip 23"): the snapshot was dark but the live video plays (snapshot
  luma 0, live luma 113), not changed.
- **The pool**: the loopback source plays (`ok`, from `vpt-pi4`), the three public candidates stay `skipped` with their
  reason.
- **The delta** (since the report of 2026-11-30): `still_broken: [vpt-lenovo5/DEVICE1, vpt-nipogi/DEVICE7]`, 0 newly
  broken, 0 recovered, 0 changed rows.



`~/.config/rtsp-nightly/env`, sourced by the session: `RTSP_CHECK_SERVERS="<label>=<server url>,..."` (one per backend server), `RTSP_LEASE_ENV` (the `vpt-lease` environment of the hosts, default
`node1-vpt`: it lists the hosts of every server), `RTSP_CHECK_SSH="<host>=<ssh alias>,..."`, `RTSP_LOOPBACK_HOSTS="<host>,..."` (where the `smoke` source exists), optional `RTSP_CHECK_TOKEN_CMD`
(default `~/virtualpytest/scripts/agent/auto_sign_token.sh`), `RTSP_POOL_FILE`, `RTSP_SETTLE_SECONDS`, `RTSP_LEASE_MAX_WAIT` (5 min: the first wait for a
host lease), `RTSP_LEASE_RETRY_MAX_WAIT` (20 min: the end-of-night retry of a repair the first wait did not get), `RTSP_INSTALL_VERIFY_SECONDS` (5 min: the wait before the night verifies what it installed),
`RTSP_TITLE_CHECK_SECONDS` (90 s: the wait for the host to report the new name of a renamed device).

`RTSP_CHECK_SSH` is what makes the pool usable: a loopback candidate is skipped without an ssh alias to the host that runs it
(`unverified`, never `ok`), so with it unset every down stream is only reported. The live path also needs `vpt-lease` on the PATH of
the session: `~/.local/bin` is where `cbsession` puts the agent tools, and the night otherwise reports "the lease command could not
be run" and touches nothing.

**Every host with a file or loopback source needs an ssh alias here**, or its streams are `unverified` (not checked at all, which
looks like "fine" in the report). The host name on the server and the ssh alias are not always the same string: on 2026-11-11 the
server's `lenovo-local-hd` and `lenovo-local-low` are the boxes `vpt-lenovo-2` and `vpt-lenovo-3` (hostname and machine-id checked).
`RTSP_LOOPBACK_HOSTS` names the hosts that run `vpt-rtsp` (where the `smoke` source exists). A host that is missing from
`RTSP_CHECK_SSH` is worth a look after every night: the report counts them as `unverified`.

## Install (user timer, host-unit routine path: reviewed and merged repo change, nothing replaced)

    ln -s ~/ghosty-sessions/systemd/rtsp-nightly.service ~/.config/systemd/user/   # after replacing /home/<user> in a copy, or copy instead of link
    ln -s ~/ghosty-sessions/systemd/rtsp-nightly.timer ~/.config/systemd/user/
    systemctl --user daemon-reload && systemctl --user enable --now rtsp-nightly.timer
    systemctl --user list-timers rtsp-nightly.timer

Rollback: `systemctl --user disable --now rtsp-nightly.timer && rm ~/.config/systemd/user/rtsp-nightly.{service,timer} && systemctl --user daemon-reload`.
The service file in the repo carries `<user>` placeholders (public repo): install a copy with them filled in.
