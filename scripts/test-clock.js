// A test-only time scale (owner 2026-12-03, the lane-speed round's suggestion 1). It lives outside test/ on purpose: a changed file
// under test/ that is not a test file sends the changed-only run to the full suite (scripts/test-run.js FULL_IF). The routing tests waited on wall-clock minutes:
// a 65 s quiet window, a 30 s starter time out, 40 s and 100 s poll budgets. That family was 40-56 % of every changed-only run
// (a post-deploy test took 8 min for 243 files). Their proof is about the ORDER of the events - the stop reaches the starter, the
// owner hears nothing while the starter is alive, the fall back happens after the time out and only once - and not about the length
// of a minute. So the test runs on a scaled clock: every wait, every server timer it configures and every elapsed-time assertion
// scale together, and the ratios the assertions check are the same at every scale.
//
// The scale is 1 on request (TEST_TIME_SCALE=1): a full-length run stays possible for a developer who wants to watch the real
// timing. TEST_TIME_SCALE=0.5 halves the waits.
//
// What is scaled: the long waits (the quiet window, the starter time out, the poll budgets) and the server's observation windows.
// The server's windows are its own delays, and the test cannot go faster than the server it watches: without them a scaled test
// simply waits for the real clock (a pane that changed recently reads as working for 4 s, so every step cost 4 s).

export const DEFAULT_SCALE = 0.1;

// The scale of the clock this run uses. A scale is a fraction: 1 is the real clock, 0.1 a tenth of it.
export const scaleOf = (env = process.env) => {
  const n = Number(env.TEST_TIME_SCALE);
  return Number.isFinite(n) && n > 0 && n <= 1 ? n : DEFAULT_SCALE;
};

export const SCALE = scaleOf();

// A wait on the scaled clock. Never 0: a wait of 0 is a busy loop.
export const ms = (v) => Math.max(1, Math.round(v * SCALE));

// The interval of a wait loop: scaled, but never under 50 ms (a busy loop on a loaded host).
export const pollMs = (v = 500) => Math.max(50, Math.round(v * SCALE));

// The server's observation windows, on the scaled clock.
// - the tick: how often the server looks at the panes.
// - the working hold (pane-state.js): how long a pane that changed recently still reads as working. It is the biggest delay on the
//   path a stop takes to its starter.
// - the stall settle: how long the pane must be still before the stop is read as a stop.
// - the digest: its window and its tick. The digest is the only path that delivers a notice late: every other notice is written to
//   the feed at once.
// - the repeat-alert window: it holds back a repeat of the same question; it never delays a notice, so the test does not depend on it.
export const TICK_MS = Math.max(pollMs(500), 100);
export const WORKING_HOLD_MS = Math.max(ms(4000), 200);
export const STALL_SETTLE_MS = Math.max(ms(1000), 100);
export const DIGEST_TICK_MS = Math.max(pollMs(2000), 50);
export const ALERT_DEBOUNCE_MS = Math.max(ms(60_000), 1000);

// The starter's time out: manager.json `starterTimeoutMin` (in minutes). The real clock of this test: 30 s. The floor (6 s) keeps
// the fall back of a failed delivery clearly apart from the fall back after the time out on a loaded host (the "at once" path is
// one tick).
export const STARTER_TIMEOUT_MS = Math.max(ms(30_000), 6_000);
export const STARTER_TIMEOUT_MIN = STARTER_TIMEOUT_MS / 60_000;
export const DIGEST_MINUTES = ms(3_000) / 60_000;

// How long the digest may hold a notice: its window plus a tick. The longest a notice can be late.
export const DIGEST_LEAVE_MS = DIGEST_MINUTES * 60_000 + DIGEST_TICK_MS;

// The quiet window: how long the owner must hear nothing after the last ask, with the starter still alive. The digest is the only
// late path, so the window outlasts it with a margin (the real 65 s covers it 13 times over).
export const QUIET_MS = Math.max(ms(65_000), DIGEST_LEAVE_MS + 2_000);

// The budget of a wait loop that polls until a condition holds. -> { tries, pollMs }
export const budget = (msWanted, poll = pollMs(500)) => ({ tries: Math.max(1, Math.ceil(msWanted / poll)), pollMs: poll });

// The environment of a server started on the scaled clock.
export const serverEnv = (extra = {}) => ({
  TICK_MS: String(TICK_MS), WORKING_HOLD_MS: String(WORKING_HOLD_MS), STALL_SETTLE_MS: String(STALL_SETTLE_MS),
  DIGEST_TICK_MS: String(DIGEST_TICK_MS), GHOSTY_ALERT_DEBOUNCE_MS: String(ALERT_DEBOUNCE_MS), ...extra,
});

// The manager config of a server started on the scaled clock (the parts that are timers).
export const serverConfig = (extra = {}) => ({ starterTimeoutMin: STARTER_TIMEOUT_MIN, pushDigestMinutes: DIGEST_MINUTES, ...extra });
