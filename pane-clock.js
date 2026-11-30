// The "done 5:58 PM" stamp in an agent pane is the agent's wall clock: Claude Code takes the `env.TZ` of ~/.claude/settings.json
// (Europe/Paris on codebox; the server runs in UTC). Read it in that zone, else a done an hour ago reads as in the future, slips back
// a day and looks older than the verdict it follows (2026-11-30: idle done testers were never closed). Zone: GHOSTY_PANE_TZ, else that
// setting (re-read when the file changes), else the server's own TZ, else UTC.
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

let cache = { file: null, mtime: -1, zone: null };
export function paneZone({ env = process.env, file = join(env.HOME || homedir(), '.claude', 'settings.json') } = {}) {
  if (env.GHOSTY_PANE_TZ) return env.GHOSTY_PANE_TZ;
  let zone = null;
  try {
    const m = statSync(file).mtimeMs;
    if (cache.file === file && cache.mtime === m) zone = cache.zone;
    else { zone = JSON.parse(readFileSync(file, 'utf8'))?.env?.TZ || null; cache = { file, mtime: m, zone }; }
  } catch { /* no settings file: fall through */ }
  return zone || env.TZ || 'UTC';
}

function offsetMs(zone, at) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(at));
  const g = (t) => Number(p.find((x) => x.type === t).value);
  return Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second')) - Math.floor(at / 1000) * 1000;
}

// h:m on the pane clock -> the latest instant at or before now (+1 min of slack) with that wall time in `zone`
export function paneClockMs(h, m, now, zone = paneZone()) {
  let off;
  try { off = offsetMs(zone, now); } catch { off = 0; }
  const d = new Date(now + off);
  d.setUTCHours(h, m, 0, 0);
  let ms = d.getTime() - off;
  if (ms > now + 60000) ms -= 86400000;
  return ms;
}
