// HTTP routes of Boss cover (/api/boss/*, docs/BOSS-COVER.md). Two callers:
//   - Boss: `Authorization: Bearer <boss-token>` (boss-cover.js). Any other Authorization header is refused.
//   - the owner's dashboard: no Authorization header (Tailscale is the gate); a write also needs a same-host Origin.
// The heartbeat is Boss's alone.
import { strictOriginOk } from './auth.js';

export const BOSS_API = '/api/boss/';
const MAX_BODY = 2 * 1024 * 1024;

const fail = (message, status) => Object.assign(new Error(message), { status });

function send(res, status, obj) {
  if (res.writableEnded) return;
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size <= MAX_BODY) chunks.push(c);
  }
  if (size > MAX_BODY) throw fail('body too large', 413);
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw fail('body is not valid JSON', 400); }
}

export function createBossCoverRoutes({ cover }) {
  // throws 401/403/503 unless the caller may use this route
  function gate(req, { bossOnly = false } = {}) {
    const write = req.method !== 'GET' && req.method !== 'HEAD';
    const auth = cover.auth(req.headers.authorization);
    if (auth === 'ok') return;
    if (auth === 'unconfigured') throw fail('the Boss token is not configured on this host', 503);
    if (auth === 'wrong' || bossOnly) throw fail('Boss bearer token required', 401);
    if (write && !strictOriginOk(req)) throw fail('Boss bearer token or this dashboard required', 403);
  }

  async function route(req, p, query) {
    const is = (method, path) => req.method === method && p === BOSS_API + path;
    if (is('POST', 'heartbeat')) { gate(req, { bossOnly: true }); return { ok: true, routine: cover.heartbeat(await readBody(req)) }; }
    gate(req);
    if (is('GET', 'status')) return cover.status();
    if (is('POST', 'status')) return cover.setStatus(await readBody(req));
    if (is('POST', 'mode')) return cover.setMode(await readBody(req));
    if (is('GET', 'ledger')) return cover.getLedger({ date: query.get('date'), limit: query.get('limit') });
    if (is('POST', 'ledger')) return cover.postLedger(await readBody(req));
    if (is('GET', 'queue')) return cover.getQueue();
    if (is('POST', 'queue')) return cover.addQueue(await readBody(req));
    if (is('POST', 'queue/pause')) return cover.pauseQueue(true);
    if (is('POST', 'queue/resume')) return cover.pauseQueue(false);
    if (is('GET', 'runs')) return cover.runs(query.get('limit'));
    if (is('POST', 'run')) {
      const body = await readBody(req);
      return cover.runJob(body?.job, { trigger: 'manual', force: body?.force === true });
    }
    throw fail('not found', 404);
  }

  return {
    async handle(req, res, p) {
      try {
        send(res, 200, await route(req, p, new URL(req.url, 'http://localhost').searchParams));
      } catch (err) {
        if (!err.status) console.error('[boss-cover]', err.message);
        send(res, err.status || 500, { ok: false, error: err.status ? err.message : 'internal error' });
      }
    },
  };
}
