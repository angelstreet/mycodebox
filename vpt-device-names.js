// VPT device names, read-only: a lease only knows "<host>/<deviceN>". Each VPT server lists its own hosts (GET
// /server/system/getAllHosts), so every configured origin is asked with the X-API-Key ghosty already uses (vpt-locks.js).
// peek() never waits: it returns what is known and refreshes behind. A server that fails keeps the names it gave before.
export function namesFrom(body) {
  const out = {};
  for (const h of body?.hosts || []) for (const d of h?.devices || []) {
    const name = String(d?.device_name || '').trim();
    if (h.host_name && d.device_id && d.device_id !== 'host' && name) out[`${h.host_name}/${d.device_id}`] = name.slice(0, 40);
  }
  return out;
}

export function createDeviceNameStore({ origins = [], apiKey = '', fetchFn = (...a) => fetch(...a), now = Date.now, ttlMs = 10 * 60000, errorTtlMs = 60000, timeoutMs = 15000 } = {}) {
  const bases = [...new Set(origins.map((o) => { try { return new URL(String(o).trim()).origin; } catch { return ''; } }).filter(Boolean))];
  const byBase = new Map();
  let next = 0, inflight = null;
  async function fetchOne(base) {
    try {
      const r = await fetchFn(`${base}/server/system/getAllHosts`, { method: 'GET', headers: { 'X-API-Key': apiKey, 'User-Agent': 'vpt-run/1.0' }, signal: AbortSignal.timeout(timeoutMs) });
      const j = await r.json();
      if (!r.ok || !Array.isArray(j?.hosts)) return false;
      byBase.set(base, namesFrom(j));
      return true;
    } catch { return false; }
  }
  function refresh() {
    if (!bases.length || !apiKey) return Promise.resolve();
    if (!inflight && now() >= next) inflight = Promise.all(bases.map(fetchOne)).then((ok) => { next = now() + (ok.every(Boolean) ? ttlMs : errorTtlMs); }).finally(() => { inflight = null; });
    return inflight || Promise.resolve();
  }
  const peek = () => { refresh(); return Object.assign({}, ...byBase.values()); };
  return { peek, refresh };
}
