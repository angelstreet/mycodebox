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
