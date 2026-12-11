// Grok Bot usage snapshot: ONE reading of the owner's chat-bot platform, pushed on demand by its coordinator bot.
//   Grok Bot cannot be read by an API here: the coordinator reads its own usage report and POSTs one snapshot. The numbers are
//   shares of the Grok Bot *included usage* (a weekly limit, in %), NOT tokens or dollars, so nothing here is priced.
//   The file (<stateDir>/grokbot-usage.json) keeps the latest snapshot only; a push replaces it. Nothing polls: no timer, no cron.
//   A snapshot is at most 64 KB; a bad type, a non-https pageUrl or a bigger body is refused with status 400 (the route's own
//   body reader refuses a >64 KB body with 413 before this module sees it).
import { mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { writeFileAtomic } from './config-write.js';

export const MAX_BYTES = 64 * 1024;
export const WINDOWS = ['thisWeek', 'last7Days', 'last30Days'];

const fail = (message) => { throw Object.assign(new Error(message), { status: 400 }); };
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const iso = (v) => typeof v === 'string' && Number.isFinite(Date.parse(v));

// sharePct is a number in 0..100, or the string "<1" (Grok Bot reports a tiny share that way).
const shareOk = (v) => v === '<1' || (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100);
const share = (v, where) => { if (!shareOk(v)) fail(`${where}: sharePct must be 0..100 or "<1"`); return v; };

function entries(list, where) {
  if (!Array.isArray(list)) fail(`${where} must be an array`);
  return list.map((e, i) => {
    if (!isObj(e)) fail(`${where}[${i}] must be an object`);
    if (typeof e.bot !== 'string' || !e.bot.trim()) fail(`${where}[${i}].bot must be a non-empty string`);
    const out = { bot: e.bot, sharePct: share(e.sharePct, `${where}[${i}]`) };
    if (e.detail != null) { if (typeof e.detail !== 'string') fail(`${where}[${i}].detail must be a string`); out.detail = e.detail; }
    return out;
  });
}

// Validate and normalise one pushed snapshot. Unknown fields are dropped: the file holds only what the card renders.
export function validateSnapshot(body) {
  if (!isObj(body)) fail('snapshot must be a JSON object');
  if (Buffer.byteLength(JSON.stringify(body)) > MAX_BYTES) fail(`snapshot is larger than ${MAX_BYTES / 1024} KB`);
  if (!iso(body.updatedAt)) fail('updatedAt must be an ISO date string');
  if (typeof body.plan !== 'string' || !body.plan.trim()) fail('plan must be a non-empty string');
  if (typeof body.weeklyLimitUsedPct !== 'number' || !Number.isFinite(body.weeklyLimitUsedPct) || body.weeklyLimitUsedPct < 0 || body.weeklyLimitUsedPct > 100) {
    fail('weeklyLimitUsedPct must be a number 0..100');
  }
  if (typeof body.sharedWithOtherApps !== 'boolean') fail('sharedWithOtherApps must be a boolean');
  if (!iso(body.resetsAt)) fail('resetsAt must be an ISO date string');
  if (typeof body.additionalCreditsUsd !== 'number' || !Number.isFinite(body.additionalCreditsUsd) || body.additionalCreditsUsd < 0) {
    fail('additionalCreditsUsd must be a number >= 0');
  }
  if (typeof body.onDemandNote !== 'string') fail('onDemandNote must be a string');
  if (typeof body.pageUrl !== 'string') fail('pageUrl must be a string');
  let url;
  try { url = new URL(body.pageUrl); } catch { fail('pageUrl must be a valid https URL'); }
  if (url.protocol !== 'https:') fail('pageUrl must be an https URL');
  if (!isObj(body.windows)) fail('windows must be an object');
  const windows = {};
  for (const k of WINDOWS) windows[k] = entries(body.windows[k], `windows.${k}`);
  if (!Array.isArray(body.byDayLast30Days)) fail('byDayLast30Days must be an array');
  const byDayLast30Days = body.byDayLast30Days.map((d, i) => {
    if (!isObj(d)) fail(`byDayLast30Days[${i}] must be an object`);
    if (typeof d.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d.date)) fail(`byDayLast30Days[${i}].date must be YYYY-MM-DD`);
    return { date: d.date, sharePct: share(d.sharePct, `byDayLast30Days[${i}]`) };
  });
  return { updatedAt: body.updatedAt, plan: body.plan, weeklyLimitUsedPct: body.weeklyLimitUsedPct, sharedWithOtherApps: body.sharedWithOtherApps,
    resetsAt: body.resetsAt, additionalCreditsUsd: body.additionalCreditsUsd, onDemandNote: body.onDemandNote, pageUrl: body.pageUrl,
    windows, byDayLast30Days };
}

export function createGrokbotUsage({ file, now = () => Date.now() } = {}) {
  return {
    // the latest snapshot, or null when none was pushed (or the file is unreadable)
    async get() {
      let text;
      try { text = await readFile(file, 'utf8'); } catch { return null; }
      try { const j = JSON.parse(text); return isObj(j) ? j : null; } catch { return null; }
    },
    // validate, stamp receivedAt and replace the file atomically; throws status 400 on a bad snapshot
    async put(body) {
      const snapshot = validateSnapshot(body);
      const receivedAt = new Date(now()).toISOString();
      snapshot.receivedAt = receivedAt;
      await mkdir(dirname(file), { recursive: true });
      await writeFileAtomic(file, `${JSON.stringify(snapshot, null, 2)}\n`);
      return { receivedAt, snapshot };
    },
  };
}
