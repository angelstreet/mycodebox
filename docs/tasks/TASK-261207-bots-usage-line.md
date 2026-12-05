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

## Notes

- Hermes reports a turn's counters summed over its API calls, so a multi-call turn is divided by `api_calls`: the
  context shown is the average prompt that turn read.
- The window is shown only for the models whose size is known (`MODELS[*].context`); otherwise the used tokens alone.
