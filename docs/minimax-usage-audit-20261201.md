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
