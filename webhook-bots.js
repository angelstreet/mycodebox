// Webhook bots (type "webhook" in <state>/bots.json): a bot that lives outside mycodebox (a Grok Bot agent, for one) and is
// reached over HTTP. The owner's message goes out as a signed POST to the bot's webhook URL; the bot answers later with
// POST /api/bots/<id>/reply carrying `Authorization: Bearer <callbackToken>`. Pure helpers + the delivery; bots-service.js
// owns the thread store and state.
//
// Secrets (never in bots.json, never in the repo): `secretRef: "<file>:<entry>"` names <state>/secrets/<file> (JSON, 0600),
// whose <entry> holds { "url": "<webhook URL>", "secret": "<HMAC signing secret>", "callbackToken": "<token>" }. A
// `callbackToken` at the top level of the same file is the shared fallback for every entry that has none.
//
// Outgoing body: {botId, threadId, messageId, text, callbackUrl, attachments?}; header X-Mycodebox-Signature: t=<unix s>,v1=<hex>, where
// v1 = HMAC-SHA256(secret, `${t}.${rawBody}`) (the Stripe scheme: the receiver recomputes it and checks t is recent).
import { createHmac, timingSafeEqual } from 'node:crypto';

export const SIGNATURE_HEADER = 'X-Mycodebox-Signature';
export const DELIVERY_TIMEOUT_MS = 15000;
export const REPLY_TIMEOUT_S = Number(process.env.GHOSTY_WEBHOOK_REPLY_TIMEOUT_S) || 1800;   // no reply by then: the turn fails
export const WEBHOOK_MAX_TURNS = 3;   // threads answering at once per webhook bot
export const MAX_REPLY = 200_000;
export const DEFAULT_BADGE = 'Grok Bot';

const httpErr = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });

// "<file>:<entry>" -> {file, entry}; null when malformed.
export function parseSecretRef(ref) {
  const m = /^([a-z0-9][a-z0-9._-]{0,63}):([A-Za-z0-9._-]{1,64})$/.exec(String(ref || ''));
  return m ? { file: m[1], entry: m[2] } : null;
}

// The bot's {url, secret, callbackToken} from the secrets store. Throws a 503 naming what is missing (never a value).
export function webhookSecrets(secrets, b) {
  const ref = parseSecretRef(b.secretRef);
  if (!ref) throw httpErr(503, `bot ${b.id}: secretRef must be "<file>:<entry>"`);
  const file = secrets.read(ref.file);
  if (!file || typeof file !== 'object') throw httpErr(503, `bot ${b.id}: secrets file ${ref.file} is missing`, { reason: 'webhook_secret_missing' });
  const e = file[ref.entry];
  if (!e || typeof e !== 'object') throw httpErr(503, `bot ${b.id}: entry ${ref.entry} is missing in secrets/${ref.file}`, { reason: 'webhook_secret_missing' });
  const callbackToken = typeof e.callbackToken === 'string' && e.callbackToken ? e.callbackToken : typeof file.callbackToken === 'string' ? file.callbackToken : '';
  return { url: typeof e.url === 'string' ? e.url : '', secret: typeof e.secret === 'string' ? e.secret : '', callbackToken };
}

// A URL that is set and is http(s) (a placeholder such as "<boss webhook url>" is not).
export function urlUsable(url) {
  try { const u = new URL(String(url || '')); return u.protocol === 'https:' || u.protocol === 'http:'; } catch { return false; }
}

// The URL the bot posts its reply to: the bot's own callbackUrl, else <public base>/api/bots/<id>/reply.
export function callbackUrlOf(b, base) {
  if (typeof b.callbackUrl === 'string' && b.callbackUrl) return b.callbackUrl;
  const root = String(base || '').replace(/\/+$/, '');
  return root ? `${root}/api/bots/${encodeURIComponent(b.id)}/reply` : `/api/bots/${encodeURIComponent(b.id)}/reply`;
}
// The history mirror's URL, derived like the reply URL (a callbackUrl override ending in /reply becomes /sync).
export function syncUrlOf(b, base) {
  return callbackUrlOf(b, base).replace(/\/reply$/, '/sync');
}
export const SYNC_COOLDOWN_MS = 30000;   // open/select: at most one sync request per bot per 30 s
export const SYNC_FORCE_GUARD_MS = 3000;   // the refresh button: a double click sends once
export const SYNC_LIMIT = 40;
export function syncRequestPayload({ botId, threadId, syncUrl, since, limit = SYNC_LIMIT }) {
  return { action: 'sync', botId, threadId, syncUrl, since: since || null, limit };
}

export function signatureOf(secret, rawBody, t) {
  return createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
}
// -> the header value `t=<unix s>,v1=<hex>`
export function signHeader(secret, rawBody, nowMs = Date.now()) {
  const t = Math.floor(nowMs / 1000);
  return `t=${t},v1=${signatureOf(secret, rawBody, t)}`;
}
// The receiver's side (used by tests and by anyone verifying): t within toleranceS and v1 matching.
export function verifySignature(header, secret, rawBody, { nowMs = Date.now(), toleranceS = 300 } = {}) {
  const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(String(header || ''));
  if (!m) return false;
  const t = Number(m[1]);
  if (Math.abs(Math.floor(nowMs / 1000) - t) > toleranceS) return false;
  return safeEqual(m[2], signatureOf(secret, rawBody, t));
}

export function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? ''), 'utf8'), y = Buffer.from(String(b ?? ''), 'utf8');
  if (!x.length || x.length !== y.length) return false;
  return timingSafeEqual(x, y);
}

// `Authorization: Bearer <token>` checked against the bot's callback token (constant time). Empty token: always refused.
export function bearerOk(authHeader, token) {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(String(authHeader || ''));
  if (!m || !token) return false;
  return safeEqual(m[1], token);
}

export function payloadOf({ botId, threadId, messageId, text, callbackUrl, attachments = [] }) {
  return { botId, threadId, messageId, text, callbackUrl, ...(attachments.length ? { attachments } : {}) };
}

// Attachments: the bot cannot read the codebox, so each file the message attaches is offered at
// GET <base>/api/bots/<id>/upload/<name> (same bearer token as /reply).
export function uploadUrlOf(b, base, name) {
  return callbackUrlOf(b, base).replace(/\/reply$/, '') + `/upload/${encodeURIComponent(name)}`;
}
const UPLOAD_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf', csv: 'text/csv', json: 'application/json', md: 'text/markdown', markdown: 'text/markdown' };
// Anything else is plain text: an .html upload is never served as a page of the dashboard's origin.
export const uploadMime = (name) => UPLOAD_MIME[String(name).split('.').pop().toLowerCase()] || 'text/plain';
// The text the bot gets: each `@<codebox path>` becomes `[attachment: <name>]`, and the lines at the end say how to download
// them, so a bot whose routine only passes `text` on can read them too.
export function textWithAttachments(text, uploads, attachments) {
  if (!attachments.length) return text;
  let out = text;
  for (const u of uploads) out = out.split(u.token).join(`[attachment: ${u.name}]`);
  return `${out}\n\nAttached files (download each with GET and the header "Authorization: Bearer <callback token>", the token you use for callbackUrl, then open it):\n${attachments.map((a) => `- ${a.name} (${a.type}, ${a.size} bytes): ${a.url}`).join('\n')}`;
}

// One signed POST. -> {ok:true, status} | {ok:false, reason} (the reason never holds the URL or a secret). Never throws.
export async function deliver({ url, secret, payload, fetchImpl = globalThis.fetch, timeoutMs = DELIVERY_TIMEOUT_MS, nowMs = Date.now() }) {
  if (!urlUsable(url)) return { ok: false, reason: 'the webhook URL is not set in the secrets file' };
  if (!secret) return { ok: false, reason: 'the webhook signing secret is not set in the secrets file' };
  const raw = JSON.stringify(payload);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json', [SIGNATURE_HEADER]: signHeader(secret, raw, nowMs) }, body: raw, signal: ctrl.signal });
    if (!r || !(r.status >= 200 && r.status < 300)) return { ok: false, status: r?.status, reason: `the webhook answered HTTP ${r?.status ?? '?'}` };
    return { ok: true, status: r.status };
  } catch (e) {
    return { ok: false, reason: ctrl.signal.aborted ? `the webhook did not answer in ${Math.round(timeoutMs / 1000)}s` : `the webhook could not be reached (${e?.cause?.code || e?.code || 'network error'})` };
  } finally { clearTimeout(timer); }
}

// The reply callback's body -> {ok, threadId, replyTo, text, error} | {ok:false, error}
export function replyBody(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return { ok: false, error: 'body must be a JSON object' };
  const text = typeof b.text === 'string' ? b.text : '';
  const error = typeof b.error === 'string' && b.error.trim() ? b.error.trim().slice(0, 2000) : null;
  if (!text.trim() && !error) return { ok: false, error: 'text (or error) is required' };
  if (text.length > MAX_REPLY) return { ok: false, error: `text over ${MAX_REPLY} characters` };
  const id = (v) => (typeof v === 'string' && /^[A-Za-z0-9._-]{1,80}$/.test(v) ? v : null);
  return { ok: true, threadId: id(b.threadId), replyTo: id(b.replyTo), text, error };
}

// The history mirror (POST /api/bots/:id/sync): the Grok Bot conversation copied into the thread `grokbot-mirror`.
export const MIRROR_THREAD = 'grokbot-mirror';
export const MIRROR_TITLE = 'Grok Bot chat';   // the old generic title of the mirror thread; older threads are renamed on their next sync
// The mirror thread's name: the bot's own name (its label) + " chat", so the chat card head names the bot (owner 2027-01-01).
export const mirrorTitle = (b) => `${String(b?.label || '').trim() || 'Grok Bot'} chat`;
export const MAX_SYNC_MESSAGES = 5000;
// The same message may arrive under two ids (gb-<project>-<pos> from a manual refresh, gbx-<entry_id> from the watcher):
// same role, same normalized text, timestamps within this window count as one message.
export const SYNC_DUPE_WINDOW_MS = 10 * 60 * 1000;
export const normalizeSyncText = (s) => String(s ?? '').trim().replace(/\s+/g, ' ');

// The watcher heartbeat (POST /api/bots/watcher/heartbeat): store the watcher's time, sequence and per-bot state; stale after 5 min.
export const WATCHER_STALE_MS = 5 * 60 * 1000;
export function heartbeatBody(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return { ok: false, error: 'body must be a JSON object' };
  const raw = b.at;
  let ts = NaN;
  if (typeof raw === 'number') ts = raw;
  else if (typeof raw === 'string' && raw.trim()) ts = Date.parse(raw);
  if (!Number.isFinite(ts) || ts < 0 || ts > 8.64e15) return { ok: false, error: 'at: ISO date (or unix milliseconds)' };
  if (b.lastSeq !== undefined && (typeof b.lastSeq !== 'number' || !Number.isFinite(b.lastSeq))) return { ok: false, error: 'lastSeq: a finite number' };
  if (b.bots !== undefined && (b.bots === null || typeof b.bots !== 'object')) return { ok: false, error: 'bots: an object or an array' };
  return { ok: true, at: new Date(ts).toISOString(), ...(b.lastSeq !== undefined ? { lastSeq: b.lastSeq } : {}), ...(b.bots !== undefined ? { bots: b.bots } : {}) };
}
// A stored heartbeat -> {at, receivedAt, lastSeq?, bots?, ageMs, stale}. Null when never received. staleness uses receivedAt
// (server clock, never the watcher's clock).
export function heartbeatView(stored, nowMs = Date.now()) {
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return null;
  const ref = Date.parse(stored.receivedAt || stored.at || '');
  if (!Number.isFinite(ref)) return { ...stored, ageMs: null, stale: true };
  const ageMs = Math.max(0, nowMs - ref);
  return { ...stored, ageMs, stale: ageMs > WATCHER_STALE_MS };
}
// -> {ok, threadId, title, messages:[{id, from:'owner'|'bot', text, at}]} | {ok:false, error}
export function syncBody(b, nowMs = Date.now()) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return { ok: false, error: 'body must be a JSON object' };
  const idOk = (v) => typeof v === 'string' && /^[A-Za-z0-9._-]{1,80}$/.test(v);
  if (b.threadId !== undefined && !idOk(b.threadId)) return { ok: false, error: 'threadId: 1 to 80 characters of A-Z a-z 0-9 . _ -' };
  if (b.title !== undefined && !(typeof b.title === 'string' && b.title.trim().length <= 80)) return { ok: false, error: 'title: a string of at most 80 characters' };
  if (!Array.isArray(b.messages)) return { ok: false, error: 'messages: must be an array' };
  if (b.messages.length > MAX_SYNC_MESSAGES) return { ok: false, error: `messages: at most ${MAX_SYNC_MESSAGES} per sync` };
  const seen = new Set(), out = [];
  for (const [i, m] of b.messages.entries()) {
    const at = `messages.${i}`;
    if (!m || typeof m !== 'object') return { ok: false, error: `${at}: must be an object` };
    if (!idOk(m.id)) return { ok: false, error: `${at}.id: 1 to 80 characters of A-Z a-z 0-9 . _ -` };
    if (m.role !== 'user' && m.role !== 'assistant') return { ok: false, error: `${at}.role: "user" or "assistant"` };
    if (typeof m.text !== 'string' || !m.text.trim()) return { ok: false, error: `${at}.text: required, a non-empty string` };
    if (m.text.length > MAX_REPLY) return { ok: false, error: `${at}.text: over ${MAX_REPLY} characters` };
    let ts = nowMs;
    if (m.ts !== undefined) {
      ts = typeof m.ts === 'number' ? m.ts : typeof m.ts === 'string' && !Number.isNaN(Date.parse(m.ts)) ? Date.parse(m.ts) : NaN;
      if (!Number.isFinite(ts) || ts < 0 || ts > 8.64e15) return { ok: false, error: `${at}.ts: unix milliseconds (or an ISO date)` };
    }
    if (seen.has(m.id)) continue;   // the same id twice in one body: the first one wins
    seen.add(m.id);
    out.push({ id: m.id, from: m.role === 'user' ? 'owner' : 'bot', text: m.text, at: new Date(ts).toISOString(), tsGiven: m.ts !== undefined });
  }
  return { ok: true, threadId: b.threadId || MIRROR_THREAD, title: typeof b.title === 'string' && b.title.trim() ? b.title.trim() : null, messages: out };
}

// The share of Grok Bot included usage of one webhook bot, from the pushed snapshot <state>/grokbot-usage.json (grokbot-usage.js).
// Matched by the bot's id without its `grokbot-` prefix, else its project, else its label without "(Grok Bot)": grokbot-boss -> "Boss".
// thisWeek when that share is above 0, else last7Days, else 0. -> {pct, window, text} (pct may be "<1"), or null with no snapshot.
export function usageShareOf(snapshot, b) {
  const w = snapshot?.windows;
  if (!w || typeof w !== 'object') return null;
  const norm = (s) => String(s || '').toLowerCase().replace(/\(grok bot\)/g, '').replace(/[^a-z0-9]+/g, '');
  const keys = [String(b.id || '').replace(/^grokbot-/, ''), b.project, b.label].map(norm).filter(Boolean);
  const find = (list) => (Array.isArray(list) ? list.find((e) => e && keys.includes(norm(e.bot))) : null);
  const pos = (v) => v === '<1' || (typeof v === 'number' && v > 0);
  const fmt = (v) => (v === '<1' ? '<1% wk' : `${Math.round(Number(v) * 10) / 10}% wk`);
  for (const win of ['thisWeek', 'last7Days']) {
    const e = find(w[win]);
    if (e && pos(e.sharePct)) return { pct: e.sharePct, window: win, text: fmt(e.sharePct) };
  }
  return { pct: 0, window: null, text: '0% wk' };
}
