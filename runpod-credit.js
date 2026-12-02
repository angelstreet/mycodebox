// RunPod credit for the top bar (owner 2026-12-01): the account's prepaid balance and current spend per hour, from RunPod's GraphQL API.
// The key is read from RUNPOD_API_KEY or from a RUNPOD_API_KEY= line in ~/.config/runpod/api.env or ~/.env (never printed, never in a response).
// No key = ok:false with noKey, and the bar shows nothing. Polled every 10 minutes; a failed refresh keeps the last good reading (stale).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MIN = 60e3;
const URL_GRAPHQL = 'https://api.runpod.io/graphql';
const num = (x) => (x === null || x === undefined || x === '' || !Number.isFinite(Number(x)) ? null : Number(x));

// Files tried in order: the runpod key file, then ~/.env (where the CoC training already keeps it, owner 2026-12-01)
const KEY_FILES = [path.join(os.homedir(), '.config', 'runpod', 'api.env'), path.join(os.homedir(), '.env')];
export function readKey(env = process.env, files = KEY_FILES) {
  if (env.RUNPOD_API_KEY) return String(env.RUNPOD_API_KEY).trim();
  for (const file of [].concat(files)) {
    try {
      const m = /^\s*(?:export\s+)?RUNPOD_API_KEY\s*=\s*["']?([^"'\s#]+)/m.exec(fs.readFileSync(file, 'utf8'));
      if (m) return m[1];
    } catch { /* next file */ }
  }
  return '';
}

// { ok:true, balance, spendPerHr, hoursLeft|null, at }
export function normalizeRunpod(j, at = null) {
  const me = j?.data?.myself;
  if (!me || num(me.clientBalance) == null) return { ok: false, error: String(j?.errors?.[0]?.message || 'no balance in the answer').slice(0, 200) };
  const balance = num(me.clientBalance), spendPerHr = num(me.currentSpendPerHr);
  return { ok: true, at, balance, spendPerHr, hoursLeft: spendPerHr > 0 ? balance / spendPerHr : null };
}

export function createRunpodCredit({ getKey = readKey, onChange = () => {}, fetchFn = (...a) => fetch(...a), now = () => Date.now(), ttlMs = 10 * MIN } = {}) {
  let cached = null, at = 0, inflight = null;
  async function load() {
    let res;
    const key = getKey();
    if (!key) res = { ok: false, noKey: true, error: 'no RunPod key' };
    else {
      try {
        const r = await fetchFn(URL_GRAPHQL, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify({ query: '{ myself { clientBalance currentSpendPerHr } }' }), signal: AbortSignal.timeout(10000) });
        const j = await r.json().catch(() => null);
        res = r.ok ? normalizeRunpod(j, new Date(now()).toISOString()) : { ok: false, status: r.status, error: `http ${r.status}` };
      } catch (e) { res = { ok: false, error: e.message }; }
    }
    at = now();
    const before = JSON.stringify(cached);
    cached = !res.ok && cached?.ok ? { ...cached, stale: res.error } : res;
    if (JSON.stringify(cached) !== before) onChange(cached);
    return cached;
  }
  const refresh = () => (inflight ||= load().finally(() => { inflight = null; }));
  return {
    peek: () => cached,
    async get() { if (!cached || now() - at > ttlMs) await refresh(); return cached; },
    refresh,
    start() { refresh().catch(() => {}); setInterval(() => refresh().catch(() => {}), ttlMs).unref?.(); },
  };
}
