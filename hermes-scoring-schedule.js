// The daily 19:00 Europe/Paris timer (DST-safe) and the start-up catch-up.
import { RUN_ZONE, RUN_HOUR, CATCH_UP_DELAY_MS } from './hermes-scoring-constants.js';

const parts = (ms) => Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: RUN_ZONE, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
  .formatToParts(new Date(ms)).filter((p) => p.type !== 'literal').map((p) => [p.type, Number(p.value)]));

// UTC ms of the next RUN_HOUR:00 wall time in RUN_ZONE strictly after `now`.
export function nextRunAt(now) {
  const today = parts(now);
  for (let add = 0; ; add++) {
    const wall = Date.UTC(today.year, today.month - 1, today.day + add, RUN_HOUR);
    const p = parts(wall);
    const offset = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - wall;
    if (wall - offset > now) return wall - offset;
  }
}

export function startHermesSchedule({ scoring, log = console, delayMs = CATCH_UP_DELAY_MS }) {
  const run = () => scoring.run().catch((e) => log.error('[hermes-scoring]', e.message));
  const arm = (after) => {
    const at = nextRunAt(after);
    setTimeout(() => { run(); arm(Math.max(at, Date.now())); }, at - Date.now()).unref();
  };
  arm(Date.now());
  setTimeout(() => scoring.hasToday().then((has) => (has ? null : run())).catch((e) => log.error('[hermes-scoring]', e.message)), delayMs).unref();
}
