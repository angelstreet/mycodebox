# Bot scoring by Hermes

mycodebox computes the bot scores itself (no LLM, no metered API) and stores them with `source: "hermes"` and `computedAt`.
It replaces Boss's posting. A stored snapshot without a source is Boss's; a POST on top of a Hermes snapshot makes it Boss's again.

## Schedule and trigger

- Daily at 19:00 Europe/Paris (DST-safe).
- Catch-up: 2 minutes after a server start, if today's (UTC day) Hermes snapshot is missing.
- By hand: `POST /api/bot-scoring/hermes/run` (same access as the other scoring writes; send `content-type: application/json`, body `{}`).
- Dry run: add `?dryRun=1` (or body `{"dryRun":true}`). Nothing is written; `stored` holds the current values to compare.

A run replaces the Hermes values of its day, week and month; it never appends.

## Model

Bots: boss, mycodebox, virtualpytest, konto, voicebox, kozy, qualiai, losingqueue (not hermes). Periods are UTC, as on the page.

| Pillar | Rule |
| --- | --- |
| usage /25 | `round(8 + 10 * quotaFill/100)`, quotaFill = mean quota fill at run time. No reading: last stored usage. bg-pausable adds nothing yet. |
| autonomy /20 | `round(2 + 16 * archivedPct/100)` from this week's sessions; no data: 18. |
| alignment /20 | No decision in the last 28 days: 10. Else `round(20 * approved / (approved + refused))` over those 28 days. |
| delivery /35 | Carried: the last stored delivery minus 1 per new user-opened bug session (see below). Never stored before: no delivery, no score. |

- score = sum of the four; daily pulse = `ok` from 60, else `watch`.
- Delivery base: the current week's non-Hermes value (its `userBugs` are already in it), else the last earlier week's value
  (all of this week's bug sessions count). The base is saved as `deliveryBase`, so re-runs do not subtract twice.
  Delivery only goes down until someone posts a new value; post-done bugs have no automatic source and are not counted.
- monthly: stored under the UTC calendar month (the key the page reads); 4 slots = that month's last 4 ISO weeks (by their
  Thursday). Values already stored are kept, only the current week's slot is rewritten; a week without a score is `null`.
  A current week outside the slots goes in the nearest end slot: the first one in the first days of a month (e.g. 1-3
  January 2027, week 2026-W53), the last one in the last days of a month whose week belongs to the next one.
