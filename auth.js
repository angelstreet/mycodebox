// Owner login + CSRF/origin gate for the Boards, Bots and Pages routes (DEV plan §8, criteria A1-A3).
// Only the NEW routes (/api/boards*, /api/bots*, /api/pages/refresh-ops, /api/auth/*) are gated; existing routes keep their
// behaviour (agents and scripts call them from loopback). Exception: the bot reply callback is server-to-server and uses a
// per-bot callback token instead of the cookie + CSRF (AMENDMENT 2 item 6; built in Phase 4B).
//
//   owner token   <state>/secrets/owner-token (0600, 256-bit, created on first run; `node scripts/owner-token.js` prints it)
//   cookie        ghosty_auth=<session id>.<hmac>; HttpOnly; SameSite=Strict; Path=/; Max-Age=30d (+ Secure when PUBLIC_URL is https)
//   sessions      <state>/auth-sessions.json, keyed by sha256(session id): a stolen file holds no usable cookie
//   CSRF          non-GET needs Origin whose host equals Host (a MISSING Origin is refused, unlike server.js originOk())
//                 and X-Ghosty-CSRF equal to the session's csrf (GET /api/auth/me returns it)
//   rate limit    5 failed logins per client per 10 minutes; the next attempt is 429 until the window passes
import fs from 'node:fs';
import path from 'node:path';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const COOKIE = 'ghosty_auth';
export const CSRF_HEADER = 'x-ghosty-csrf';
const MAX_AGE_S = 30 * 24 * 3600;
const FAIL_LIMIT = 5, FAIL_WINDOW_MS = 10 * 60 * 1000;

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  if (x.length !== y.length) { timingSafeEqual(x, x); return false; }   // same work either way
  return timingSafeEqual(x, y);
}
function isLoopbackAddr(a) { return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1'; }

export function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// The client a login failure is counted against: the socket peer, or X-Forwarded-For when the peer is the local proxy
// (Tailscale Serve connects from loopback, so without this every tailnet client would share one counter).
export function clientOf(req) {
  const peer = req.socket?.remoteAddress || '';
  const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return isLoopbackAddr(peer) && xff ? xff : peer;
}

// Non-GET requests on gated routes: Origin present and same host as Host.
export function strictOriginOk(req) {
  const o = req.headers.origin;
  if (!o || o === 'null') return false;
  try { return new URL(o).host === req.headers.host; } catch { return false; }
}

export function createAuth({ stateDir, secrets, publicUrl = '', now = () => Date.now() }) {
  const sessionsFile = path.join(stateDir, 'auth-sessions.json');
  const failures = new Map();   // client -> [timestamps]
  const secure = /^https:/i.test(publicUrl);

  // Owner token and the cookie signing key: created on first use, 0600 in the secrets folder.
  function ensureOwnerToken() {
    let t = secrets.readRaw('owner-token');
    if (!t || !t.trim()) { t = randomBytes(32).toString('hex'); secrets.writeRaw('owner-token', t + '\n'); }
    return t.trim();
  }
  function signingKey() {
    let k = secrets.readRaw('auth-signing-key');
    if (!k || !k.trim()) { k = randomBytes(32).toString('hex'); secrets.writeRaw('auth-signing-key', k + '\n'); }
    return k.trim();
  }
  const sign = (id) => createHmac('sha256', signingKey()).update(id).digest('base64url');

  function loadSessions() {
    try { return JSON.parse(fs.readFileSync(sessionsFile, 'utf8')); } catch { return {}; }
  }
  function saveSessions(all) {
    const t = now();
    for (const [k, s] of Object.entries(all)) if (!(s.expires > t)) delete all[k];
    const tmp = `${sessionsFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(all), { mode: 0o600 });
    fs.renameSync(tmp, sessionsFile);
  }

  function recentFailures(client) {
    const t = now();
    const list = (failures.get(client) || []).filter((x) => t - x < FAIL_WINDOW_MS);
    if (list.length) failures.set(client, list); else failures.delete(client);
    return list;
  }

  function cookieHeader(value, maxAge) {
    return `${COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
  }

  // -> {status, body, cookie?}
  function login(req, body) {
    const client = clientOf(req);
    if (recentFailures(client).length >= FAIL_LIMIT) return { status: 429, body: { ok: false, error: 'too many failed logins; wait 10 minutes' } };
    const given = typeof body?.token === 'string' ? body.token.trim() : '';
    if (!given || !safeEqual(given, ensureOwnerToken())) {
      failures.set(client, [...recentFailures(client), now()]);
      return { status: 401, body: { ok: false, error: 'wrong owner token' } };
    }
    failures.delete(client);
    const id = randomBytes(32).toString('base64url');
    const csrf = randomBytes(24).toString('base64url');
    const all = loadSessions();
    all[sha256(id)] = { created: now(), expires: now() + MAX_AGE_S * 1000, csrf };
    saveSessions(all);
    return { status: 200, body: { ok: true, csrf }, cookie: cookieHeader(`${id}.${sign(id)}`, MAX_AGE_S) };
  }

  // The session of this request, or null. Never throws on a malformed cookie.
  function sessionOf(req) {
    const raw = parseCookies(req.headers.cookie)[COOKIE];
    if (!raw) return null;
    const dot = raw.lastIndexOf('.');
    if (dot <= 0) return null;
    const id = raw.slice(0, dot), mac = raw.slice(dot + 1);
    if (!safeEqual(mac, sign(id))) return null;
    const key = sha256(id), s = loadSessions()[key];
    if (!s || !(s.expires > now())) return null;
    return { key, ...s };
  }

  function logout(req) {
    const s = sessionOf(req);
    if (s) { const all = loadSessions(); delete all[s.key]; saveSessions(all); }
    return { status: 200, body: { ok: true }, cookie: cookieHeader('', 0) };
  }

  // Gate for a request to a new route. -> null when allowed, else {status, body}.
  // GET/HEAD: valid session. Anything else: strict Origin + valid session + matching CSRF header.
  function gate(req, { allowAnonymous = false } = {}) {
    const write = req.method !== 'GET' && req.method !== 'HEAD';
    if (write && !strictOriginOk(req)) return { status: 403, body: { ok: false, error: 'origin missing or not this dashboard' } };
    if (allowAnonymous) return null;
    const s = sessionOf(req);
    if (!s) return { status: 401, body: { ok: false, error: 'login required', login: '/api/auth/login' } };
    if (write && !safeEqual(req.headers[CSRF_HEADER] || '', s.csrf)) return { status: 403, body: { ok: false, error: 'CSRF header missing or wrong' } };
    return null;
  }

  // WebSocket upgrades on new channels (none in Phase 0): strict Origin + session.
  function wsAllowed(req) { return strictOriginOk(req) && !!sessionOf(req); }

  return { ensureOwnerToken, login, logout, sessionOf, gate, wsAllowed };
}
