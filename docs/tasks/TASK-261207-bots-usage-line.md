# TASK-261207 — Bots usage line

Status: done 2026-12-06. Owner ask: a bot should show the same context / session / in / out information that a
session shows under the message bar.

## Goal

When the message bar targets a Hermes bot, its line under the input shows the open thread's usage (context over the
model's window, the thread's tokens, in/out, cache) and `Hermes · <model>`, like a session target.

## Done when

1. `GET /api/bots/:id/thread?thread=` returns the thread's `usage` in the `GET /api/session-usage` shape.
2. The bar renders that line for a bot target; it hides when the thread has no token figure.
3. Touched tests pass; docs name the route and the code path.

## State (2026-12-06, handover)

- Implemented and pushed on `feat/usage-bot`: `bots-model.js` (`usageDetail`, `contextWindowOf`, `apiCalls` on a turn),
  `bots-service.js` (`threadUsage`), `boards-bots-routes.js` (thread GET `usage`), `public/bots-view.js` (`usage()`),
  `public/app.js` (`botDockInfo` + bot branch of `syncDockModel`).
- Fix after self-review: `usageDetail` crashed on a message without a parsable `at` (`last.at` while `last` was null);
  now `-Infinity`, test added. Latest commit `c7942d33`.
- Integration request `int-1a2489ac66bcfc3a1` (`--deploy server`) queued; nothing left to do until the lane answers.
  Do not re-request the same branch unless a new commit is pushed.
- Verified before pushing: `npm test -- test/bots-model.test.js test/bots-service.test.js` 27/27, `node --check` clean.
- Not yet seen live: the bot-target dock line on the deployed dashboard (cosmetic/feature, headless check optional
  by owner rule 2026-12-05).

## Notes

- Hermes reports a turn's counters summed over its API calls, so a multi-call turn is divided by `api_calls`: the
  context shown is the average prompt that turn read.
- The window is shown only for the models whose size is known (`MODELS[*].context`); otherwise the used tokens alone.
