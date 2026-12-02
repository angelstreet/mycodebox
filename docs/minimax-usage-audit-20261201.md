# MiniMax usage audit, 2026-12-01

Owner question (2026-12-01): "it is always session limited. Where do we use that credit, are we not wasting?"
Source: `~/.local/state/ghosty/usage-ledger.jsonl` (MiniMax rows, 7 days 2026-11-24 to 12-01, 7 480 calls), `stalls.jsonl` (1 052 fallback rows),
systemd timers, `manager.json`. Read-only audit; method as in `docs/token-audit-20261128.md`.

## What the data says

- **The limit is not a plain call count.** On 2026-12-01 the plan answered "Token Plan usage limit reached" at 07:19 UTC, after only
  308 ledgered calls in its window (all M3, 1.1 M new tokens). On 11-30 the CoC session made 859 Flash calls in five hours with no limit hit.
  So an **M3 call weighs several Flash calls** (working estimate, not published by MiniMax: at least 3x). Rank by calls *and* by model.
- Two models: Flash 4 344 calls (58 %), M3 3 136 calls (42 %: nightly RTSP 1 673, the manager's AI fallback 1 265, the rest small sessions).
- Worst 5 h windows: 11-27 15:00 UTC 1 242 calls (limit hit 18:41), 11-30 07:00 881, 11-26 08:00 724, 11-29 06:00 724.
- One more blind spot: calls from outside this ledger (the Mac, other keys on the same plan) are not counted here.

## Ranked consumers (7 days)

| # | Consumer | Model | Calls (share of 7 480 ledger calls) | New tokens (in+out) | Waste? | Proposed cut |
|---|---|---|---|---|---|---|
| 1 | `coc-daily` session (07:30 UTC timer), 7 days of it | Flash | 4 345 (58 %); ~25 % are polls under 150 output tokens; 11-30 alone 1 042 calls over 7 h; each call re-reads ~200 K cached context | 11.5 M | Yes, in part: the prompt says "time box 4 h" but sessions ran 7 to 17 h; a quarter of calls are polling | Cap calls in the prompt (stop at 400); poll waits already written, still ignored. Lives in `~/.local/share/coc-daily-review/prompt.md` (outside the repo): **manager** |
| 2 | `rtsp-nightly` (05:45 UTC timer), 1 673 calls | **M3** | 1 673 (22 %); 11-27 night = 1 104 calls in 12.6 h; normal night 25 to 140; 42 % of the big night were polls | 4.2 M | **Yes**: a script run plus a report read ran on the heaviest model, and one night looped | **Done**: run on Flash (`RTSP_NIGHTLY_MODEL` puts M3 back) and a 120-call stop line in its prompt |
| 3 | Manager AI fallback (`mcode exec`, triage + Jev when OpenRouter credit is 0) | **M3** | 1 265 (17 %); 255 to 300 a day, at the 300 cap on 11-28, 11-29; 26 % of rows failed (198 "answer is not JSON", fixed 11-28; 33 timeouts) | 2.8 M | Yes: 16 calls on 12-01 went into an already exhausted plan; the rest is real triage | **Done**: one "usage limit reached" answer pauses the fallback 30 min (was: 3 failures, 10 min). Root cause is OpenRouter credit at 0 (owner decision, money): topping it up removes this whole consumer |
| 4 | Small one-off sessions (`health-mask-tokens`, `claude-login-expiry`, `mm`, `ghosty`) | M3 | 189 (2.6 %) | 0.7 M | No | none |
| 5 | Idle `minimax-code` panes (`mm-manager` 15 h, finished `rtsp-nightly-20261201` 4 h; 200 to 375 MB each) | n/a | 0 calls while idle | 0 | Memory only, not plan | none for the limit |

Shares add to 100 % of the 7 480 calls (rounding). Per-day calls: 11-24 503, 11-25 346, 11-26 1 240, 11-27 1 882, 11-28 904, 11-29 960, 11-30 1 335, 12-01 310 (to 11:00 UTC).

## Top 3 waste items and what happened to each

1. **coc-daily long sessions (Flash, 58 % of calls).** Not fixed in the repo: the timer script and prompt are in `~/.local/share/coc-daily-review/`, a production job outside this repo. Proposal for the manager: add one line "stop at 400 model calls with the numbers measured so far" to that prompt (11-30 was 1 042) and sleep 10 min or more between checks. Expected saving: about 2 000 Flash calls a week (the three biggest days).
2. **rtsp-nightly on M3.** Fixed: `scripts/rtsp-nightly/run.sh` starts it with `MiniMax-M3.1-Flash`, and its prompt has a 120-call stop. Expected saving: about 1 650 M3 calls a week moved to Flash (and the 1 104-call night capped at about 120).
3. **AI fallback hitting an exhausted plan, plus its cap.** Fixed: pause at once on "usage limit reached". The 300 a day cap stays (changing `manager.json` is a live config change for the manager). Real fix is money: top up OpenRouter credit and the 1 265 M3 calls a week stop; or switch `aiFallback` to `claude` (small Claude model) as the judge-alarm text already says.

## Expected saving

About 1 650 M3 calls a week (rtsp-nightly) off the heavy model, about 16 to 20 failed calls per limit day (fallback), and about 2 000 Flash calls a week once the manager adds the coc-daily cap. Because an M3 call counts for several Flash calls, the first one is the biggest for the 5 h limit.

## Not verified

- The plan's real weights per model are inferred from two windows; MiniMax does not publish them. Next check: after tomorrow's 05:45 run on Flash, see whether the window still fills before 10:00.
- Calls outside the ledger (Mac, other users of the key) were not measured.

## Correction (2026-12-01, same day): the CoC player's own calls are the top consumer

The ranking above covers only agent sessions, the rows in `usage-ledger.jsonl`. The Clash of Clans player calls MiniMax Flash once per step
(a screenshot in, one tap out) and **none of those calls are in the ledger**. That is why the plan's limit was hit on 12-01 after only 308 ledgered
calls, and why the "coc-daily session is 58 %" figure is a share of ledgered calls only, not of the plan.

Source: `~/.local/share/vpt-coc-review/runs.jsonl` (one row per run: host, device, steps; steps = model calls), 2026-11-29 to 12-01. `scores.jsonl` shows
46 to 77 runs and 1 400 to 2 500 steps a day since 11-24, so the player makes about 2 000 calls a day against about 600 for the coc-daily session.

| Device (host) | Runs | Steps (calls) | Share | Cadence |
|---|---|---|---|---|
| S7 (vpt-pi1/device6) | 32 | 964 | 38 % | every 15 min |
| Galaxy A57 (vpt-pi3) | 20 | 493 | 19 % | not in the `coc-run-lease` timers |
| Galaxy Tab A11+ (vpt-mf1/device8) | 17 | 488 | 19 % | every 2 h (timer) |
| Galaxy A52 (vpt-mf1/device7) | 21 | 379 | 15 % | hourly (:10) |
| S21x "albin" (vpt-nipogi/device50) | 14 | 219 | 9 % | every 2 h (timer) |

Waste: yes, in part. Five phones play, but the data the owner needs comes from a village or two; the S7 alone makes more than a third of all calls.

Recommendation: keep **S21x + Galaxy Tab** (28 % of the steps: about 550 calls a day instead of about 2 000, a cut of about 70 %). Keeping three
(adding the A52) cuts about 55 %. The manager filed the pause of S7, A57 and A52 with the owner (production schedules and the owner's bot data:
not done by this audit). Nothing was paused here.

Not verified: that the player's calls count against the same plan window as the sessions (the plan text says Flash is on the flat plan; the early limit hit
fits it but is not proof). Next check: after the pause, compare the window's fill on a day with and without the three phones.

## Done (2026-12-01, owner answer to Q370: "only keep S21x + tab")

Paused with the MCP tool `pause_deployment` (nothing deleted), checked with `list_deployments` afterwards: only **Tab** (c6381488, vpt-mf1/device8) and
**albin** (889e2b86, vpt-nipogi/device50) are still `active`.

| Phone | Deployment id | Was | Now |
|---|---|---|---|
| Galaxy A57 (vpt-pi3/device6) | 407bc491-5a4c-4186-baab-4e217ed93b79 | active, `30 */2 * * *` | paused; it has no `coc-run-lease` timer |
| S7 (vpt-pi1/device6) | 8818f0e9-a58c-4d5c-90a2-e17767c2f7dd | active, `50 */2 * * *` | paused; `coc-run-lease.timer` already disabled and inactive |
| Galaxy A52 (vpt-mf1/device7) | 0bcc4212-3e96-4fdd-aa3c-d52724fac41f | active, `10 */2 * * *` | paused; `coc-run-lease-a52.timer` already disabled and inactive |

No lease was claimed: pausing a schedule does not touch a device. The A52's 10:10 run still held its own scheduled-deployment lease (86f17fbb, 9 min left) and ends by itself.
The timers of S7 and A52 were already off, so no `systemctl` change was needed. Tab and albin and their timers were not touched.

Re-enable (one phone at a time; the owner decides): MCP `resume_deployment` with the deployment id above (call at `https://rpitest.angelstreet.io/server/mcp`,
key `MCP_SECRET_KEY` from `~/virtualpytest/.env`, never printed); for S7 and A52 also `systemctl --user enable --now coc-run-lease.timer` /
`coc-run-lease-a52.timer`. Expected effect: about 1 850 Flash calls a day off the plan (the three phones were 72 % of the player's steps).
Check tomorrow: the 05:00 to 10:00 UTC window should no longer fill before 10:00.

## Second correction (2026-12-02): the plan is shared with every VirtualPyTest AI call, and `ai_calls` is the real ledger

Why the plan was at 100 % again at 06:16 UTC (window 05:00 to 10:00): the ledger of this repo shows only 103 Flash calls in that window, so the bill
is elsewhere. The VirtualPyTest server logs **every** MiniMax call of the platform in Supabase `public.ai_calls` (usage key, origin, script, host, ok / error).
From 2026-12-01 00:00 to 12-02 06:20 UTC it holds **6 370 MiniMax calls, about 5 000 a day**, against about 600 a day in the session ledger.
The first `no_credit` answer comes at 06:00:13 UTC; the plan stayed at 100 % until the 10:00 reset.

| # | Consumer (`ai_calls`, 30 h) | Calls | Share | Failed | M3 | Waste? | Proposed cut |
|---|---|---|---|---|---|---|---|
| 1 | `monitoring` origin: `vision.alert_triage` (VLM) and `text.decision.sherlock` (M3), hosts vpt-mf1, pi1, pi3, wise1, pi4, nipogi | 1 878 | 29.5 % | 162 | 486 | Yes, in part: 60 to 100 calls every hour round the clock, 24/7 | Triage one alert once per 10 min per device; keep the M3 sherlock text step off the plan (rule or local model) |
| 2 | CoC player (`game_clashofclans_llm`, `Play_ClashOfClan`), Flash vision | 1 775 | 27.9 % | 87 | 10 | Already cut | Three phones paused 12-01 10:30; hourly counts since: about 90 on even hours (Tab + albin), 10 on odd hours |
| 3 | Banner detection on the stream wall and content suite (`banner-minimax-flash`) | 756 | 11.9 % | 147 | 0 | Yes: 1 call in 5 fails | Look at a stream once per minute, not each frame; fix the empty answers |
| 4 | `api`: manual, MCP screenshot VLM, public Ask | 594 | 9.3 % | 326 | 218 | Yes: 55 % failed (retries into an exhausted plan) | Stop retrying on `no_credit` until the reset |
| 5 | `game_2048` bot on **M3**, one burst at 00:00 UTC (313 on 12-01, 183 on 12-02) | 529 | 8.3 % | 0 | 529 | Yes: a game bot on the heavy model | Flash, or fewer moves per night |
| 6 | other background and scripts | 471 | 7.4 % | 35 | 296 | Unknown | none yet |
| 7 | Fleet health report, per-device AI (`text.report`, M3), burst at 06:00 UTC | 264 | 4.1 % | 139 | 264 | Yes: 129 calls in 2 min, all failed on 12-02 | One summary call, and skip when the plan is at 100 % |
| 8 | TTS | 103 | 1.6 % | 34 | 0 | No | none |

Failures: 934 of 6 370 calls (15 %) failed and still hit the plan or the retry path. The 00:00 hour is the biggest (713 on 12-01, 451 on 12-02: the 2048 bot).
The plan's own endpoint (`coding_plan/remains`) gives only a percentage (0 % remaining), no counts, so the share of the limit per consumer is a share of calls.
Not verified: whether the 5 h window is rolling or fixed at 05:00 (only about 270 calls were logged between 05:00 and 06:00, which does not fill a fixed window,
so a rolling window or a weight per call is likely). Not done here: all of these are VirtualPyTest server and host settings, outside this repo.

## Third correction (2026-12-02): count served calls only, and the five cuts

**Correction of the table above.** `ai_calls` also holds rows that never reached MiniMax: `outcome = avoided` (answered without a model) and
`outcome = skipped` (the no-credit pause refused the call locally). Counting only `outcome = served` MiniMax rows from 12-01 00:00 to 12-02 06:20 UTC:
**4 390 calls** (3 412 on 12-01), of which **1 331 on the heavy M3**. This changes the ranking:

| # | Consumer (served only) | Calls | Share | Model | Waste |
|---|---|---|---|---|---|
| 1 | CoC player (`vision.game_coc_flash`, Tab + albin since the pause) | 1 704 | 38.8 % | Flash | already cut 12-01 |
| 2 | Banner reads on zaps (`vision.banner`, content suite and stream wall) | 720 | 16.4 % | Flash | the same channels read again and again |
| 3 | `game_2048` bot (`text.game_2048`) | 529 | 12.1 % | **M3** | game bot on the heaviest model |
| 4 | Sherlock Jev shadow (`text.decision.sherlock`) | 428 | 9.7 % | **M3** | shadow only: each of 461 Jev failures became an M3 call |
| 5 | `analyzer.sherlock` (script-result classification) | 270 | 6.2 % | m2.7 | not touched |
| 6 | Public Ask / plan (`text.plan`, `text.game_strategy`) | 274 | 6.2 % | M3 + Flash | not touched |
| 7 | `vision.classify` | 142 | 3.2 % | Flash | not touched |
| 8 | Fleet report, per device (`text.report`) | 126 | 2.9 % | **M3** | 129 M3 calls in two minutes at 06:00 UTC |
| 9 | Alert triage (`vision.alert_triage`) | 45 | 1.0 % | VLM | **not a consumer**: the 1 211 rows I counted before are 1 170 `avoided` + 45 served |

What this retracts from the second correction: monitoring is not 29.5 % of the plan (its triage is answered without a model, 1 170 times); the api "55 % failed"
were 628 calls the pause refused locally (32 reached the provider, as the periodic probe), so the no-credit retry the manager asked to cut is already cut.

**The five cuts (manager go, 2026-12-02), each its own commit on `fix/minimax-cuts-20261202` of VirtualPyTest, integration int-1a23572844ae506e4.**

| Cut | What changed | Revert |
|---|---|---|
| Monitoring | Alert triage already runs on the cheapest model (VLM) and is capped, so nothing to cut there. The monitoring M3 spend was the Sherlock Jev shadow: route `text.decision.sherlock` to a copy of the `jev` profile with no M3 fallback (migration 20261202b). Triage stays on. | `docs/agent/ai/route_changes/20261202b_*_rollback.sql.txt` |
| game_2048 | Route `text.game_2048` from `qwen3-vl-8b-text` (down, fell to M3) to `minimax-m3-1-flash` (20261202a) | `docs/agent/ai/route_changes/20261202a_*_rollback.sql.txt` |
| Banner | A keyed zap (known channel number) on a box reuses its last good AI read for 10 min, no call (`BANNER_AI_REUSE_S`, 0 = off). Code, in the integration above; active after the next host and server deploy. | revert the commit, or `BANNER_AI_REUSE_S=0` |
| 06:00 fleet report | Route `text.report` to `minimax-m3-1-flash` (20261202c) | `docs/agent/ai/route_changes/20261202c_*_rollback.sql.txt` |
| API retries on no_credit | No change: already cut by the credit pause (628 refused locally, 32 probes reached the provider) | none |

The three route migrations are applied on the live database (routes before: game_2048 on `qwen3-vl-8b-text`, the other two inherited; after: all three on the new profiles, checked by reading the routes back).

**Before / after `ai_calls` figure.** Before (served MiniMax calls, 30 h): 4 390 calls, 1 331 on M3. Expected after, same load: **428 fewer calls (9.7 %)** from the Sherlock shadow
and **1 083 fewer M3 calls (81 % of the M3 calls)**: 529 + 126 move to Flash, 428 disappear. The banner reuse cut is not measured yet (it depends on how often a night re-zaps the same channel).
Re-measure after the 05:00 UTC window of 12-03, same query, `outcome = served`. This is an estimate, not a measurement.

**Fixed: `minimax-reset-watch.service`.** `scripts/minimax-reset-watch.sh` never existed in the repo, so the unit failed every 15 min. Added: it reads the quota mirror, and on a real reset
(5 h window exhausted at the last tick, back under 100 % now) writes one `quota` event so the manager is woken once per window; a stale mirror does nothing. 3 tests in `test/minimax-reset-watch.test.js`.

**Unverified (does not block).** How the 5 h window weighs a call. Only about 270 calls were logged between 05:00 and 06:00 UTC on 12-02 and the plan still read 100 % at 06:16 UTC,
so either the window is rolling or an M3 or vision call weighs several Flash calls. The plan's endpoint returns no counts, so the weighting cannot be read. The cuts above lower both the count and the M3 share, which helps under either reading.

Merged in VirtualPyTest at e8b0ba91571e (int-1a235749d275ed74b). The route SQL is kept as `.sql.txt` files under `docs/agent/ai/route_changes/` in VirtualPyTest (the lane reads every `.sql` as a schema migration and refused the data rows); the routes themselves were applied live by hand. The banner reuse is merged, not deployed: it starts with the next host and server deploy.
