// The "done 5:58 PM" stamp in an agent pane is the agent's wall clock (agents run with TZ=Europe/Paris on codebox; the server
// runs in UTC). Read it in that zone, else a done an hour ago reads as in the future, slips back a day and looks older than the
// verdict it follows (2026-11-30: idle done testers were never closed). GHOSTY_PANE_TZ overrides the zone.
export const PANE_TZ = process.env.GHOSTY_PANE_TZ || 'Europe/Paris';

function offsetMs(zone, at) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(at));
  const g = (t) => Number(p.find((x) => x.type === t).value);
  return Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second')) - Math.floor(at / 1000) * 1000;
}

// h:m on the pane clock -> the latest instant at or before now (+1 min of slack) with that wall time in `zone`
export function paneClockMs(h, m, now, zone = PANE_TZ) {
  let off;
  try { off = offsetMs(zone, now); } catch { off = 0; }
  const d = new Date(now + off);
  d.setUTCHours(h, m, 0, 0);
  let ms = d.getTime() - off;
  if (ms > now + 60000) ms -= 86400000;
  return ms;
}
