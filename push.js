// Web Push (payload-less, VAPID ES256) + the notification feed + the generic alert() fan-out.
//
// Payload-less push: the push service gets an empty POST signed with our VAPID key; the service
// worker wakes up and fetches /api/push/feed to learn what to show. That avoids RFC 8291
// payload encryption entirely and keeps the feed behind the app's own (Tailscale) network.
//
// State (in stateDir): vapid.json (private key, chmod 600), push-subs.json, push-feed.json.

import { generateKeyPairSync, createPrivateKey, createSign, createPublicKey, verify } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, existsSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { eventSessions } from './check-guard.js';
import { dashboardText, DASH_PORT } from './public/dash-links.js';

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const FEED_MAX = 50;

// --- VAPID ------------------------------------------------------------------

export function loadOrCreateVapid(stateDir) {
  const file = join(stateDir, 'vapid.json');
  if (existsSync(file)) {
    try {
      const k = JSON.parse(readFileSync(file, 'utf8'));
      if (k.publicKey && k.privateJwk) return k;
    } catch { /* regenerate below */ }
  }
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pub = publicKey.export({ format: 'jwk' });
  const keys = {
    publicKey: b64u(Buffer.concat([Buffer.from([4]), Buffer.from(pub.x, 'base64url'), Buffer.from(pub.y, 'base64url')])),
    privateJwk: privateKey.export({ format: 'jwk' }),
  };
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(file, JSON.stringify(keys), { mode: 0o600 });
  try { chmodSync(file, 0o600); } catch {}
  return keys;
}

const PUSH_HOSTS = /^(?:fcm\.googleapis\.com|android\.googleapis\.com|updates\.push\.services\.mozilla\.com|[\w.-]+\.notify\.windows\.com|web\.push\.apple\.com)$/;

export function vapidJwt(keys, endpoint, { sub = 'mailto:admin@codebox.local', nowSec = Math.floor(Date.now() / 1000), ttlSec = 12 * 3600 - 60 } = {}) {
  const aud = new URL(endpoint).origin;
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const body = b64u(JSON.stringify({ aud, exp: nowSec + ttlSec, sub }));
  const signer = createSign('SHA256');
  signer.update(`${head}.${body}`);
  const sig = signer.sign({ key: createPrivateKey({ key: keys.privateJwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' });
  return `${head}.${body}.${b64u(sig)}`;
}

export function verifyVapidJwt(jwt, publicKeyB64u) {
  const [h, b, s] = jwt.split('.');
  const raw = Buffer.from(publicKeyB64u, 'base64url');
  const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(raw.subarray(1, 33)), y: b64u(raw.subarray(33, 65)) }, format: 'jwk' });
  return verify('SHA256', Buffer.from(`${h}.${b}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'));
}

// --- push hub: subscriptions + feed + send ---------------------------------

// hidden(item) -> true for a notice that must not reach the owner (check-guard.js noticeSkip). It is judged at every read: a hidden
// notice stays in the feed, is never sent, and is served again once it is no longer hidden.
export function createPush({ stateDir, fetchImpl = fetch, log = console, hidden = () => false } = {}) {
  mkdirSync(stateDir, { recursive: true });
  const keys = loadOrCreateVapid(stateDir);
  const subsFile = join(stateDir, 'push-subs.json');
  const feedFile = join(stateDir, 'push-feed.json');
  const readJson = (f, d) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return d; } };
  const saveJson = (f, v) => { try { writeFileSync(f, JSON.stringify(v)); } catch (e) { log.error('[push] save', e.message); } };

  let subs = readJson(subsFile, []);
  let feed = readJson(feedFile, []);
  let nextId = feed.reduce((m, i) => Math.max(m, i.id), 0) + 1;

  function validSub(s) {
    if (!s || typeof s.endpoint !== 'string') return false;
    try {
      const u = new URL(s.endpoint);
      if (u.protocol === 'http:') return process.env.GHOSTY_PUSH_ALLOW_HTTP === '1';   // http only for tests
      // Only real browser push services: the server POSTs to this URL, so it must not be arbitrary.
      return u.protocol === 'https:' && PUSH_HOSTS.test(u.hostname);
    } catch { return false; }
  }
  function subscribe(sub) {
    if (!validSub(sub)) throw Object.assign(new Error('invalid subscription'), { status: 400 });
    subs = subs.filter((s) => s.endpoint !== sub.endpoint);
    subs.push({ endpoint: sub.endpoint, keys: sub.keys || null, at: Date.now() });
    saveJson(subsFile, subs);
  }
  function unsubscribe(endpoint) {
    const n = subs.length;
    subs = subs.filter((s) => s.endpoint !== endpoint);
    if (subs.length !== n) saveJson(subsFile, subs);
    return subs.length !== n;
  }

  // voiceId / actions (round 8): a needs-you stop the owner can answer by voice or from the notification buttons (voice.js); only set when present.
  // silent (owner 2026-12-04): a token ask is recorded but never served to the phone (the hidden() predicate reads this flag).
  function record({ title, body = '', url = '/', tag = '', priority = 'default', voiceId, actions, kind, mockupId, deadlineAt, session, silent }) {
    const item = { id: nextId++, at: Date.now(), title, body: String(body).slice(0, 500), url, tag, priority, ...(session ? { session: String(session) } : {}), ...(silent ? { silent: true } : {}), ...(voiceId ? { voiceId: String(voiceId) } : {}), ...(Array.isArray(actions) && actions.length ? { actions } : {}),
      ...(kind === 'mockup' ? { kind, ...(mockupId ? { mockupId: String(mockupId) } : {}), ...(Number.isFinite(deadlineAt) ? { deadlineAt } : {}) } : {}) };   // a mockup for the owner to object to (mockups.js)
    feed.push(item);
    // hidden and shown notices are capped apart, so the hidden ones never push a shown one out of the feed
    if (feed.length > FEED_MAX) {
      const left = new Map();
      feed = feed.slice().reverse().filter((i) => { const h = !!hidden(i); left.set(h, (left.get(h) || 0) + 1); return left.get(h) <= FEED_MAX; }).reverse();
    }
    saveJson(feedFile, feed);
    return item;
  }
  // since=undefined -> only the newest item (a fresh SW has no cursor and must not replay history).
  function feedSince(since) {
    const shown = feed.filter((i) => !hidden(i));
    if (since === undefined || since === null || Number.isNaN(Number(since))) return shown.slice(-1);
    return shown.filter((i) => i.id > Number(since));
  }

  async function sendOne(sub, urgency) {
    try {
      const r = await fetchImpl(sub.endpoint, {
        method: 'POST',
        headers: {
          Authorization: `vapid t=${vapidJwt(keys, sub.endpoint)}, k=${keys.publicKey}`,
          TTL: '3600',
          Urgency: urgency,
          'Content-Length': '0',
        },
        signal: AbortSignal.timeout(10000),
      });
      if (r.status === 404 || r.status === 410) { unsubscribe(sub.endpoint); return 'gone'; }
      if (!r.ok) { log.error('[push]', r.status, new URL(sub.endpoint).host); return 'error'; }
      return 'ok';
    } catch (e) { log.error('[push]', e.message); return 'error'; }
  }
  // Record then wake every subscription. Resolves with per-subscription results.
  async function notify(item) {
    const it = record(item);
    if (hidden(it)) return { item: it, results: [] };
    const urgency = item.priority === 'high' || item.priority === 'urgent' ? 'high' : 'normal';
    const results = await Promise.all(subs.map((s) => sendOne(s, urgency)));
    return { item: it, results };
  }

  return { publicKey: keys.publicKey, keys, subscribe, unsubscribe, notify, record, feedSince, count: () => subs.length, subs: () => subs.slice() };
}

// --- two-tier escalation (TASK-58 C7, MANAGER.md section 6) -----------------------
// interrupt tier: pushed at once (still debounced per key). digest tier: collected, ONE push per
// digestMs while the owner is awake, nothing in quiet hours (held for the first digest after they end).

export const TIER_DEFAULTS = { digestMinutes: 30, awakeFrom: '07:00', awakeTo: '23:00', timezone: 'Europe/Zurich', interruptPct: 95 };

// Pure. cfg = TIER_DEFAULTS merged with manager.json keys pushDigestMinutes/pushAwakeFrom/pushAwakeTo/pushTimezone/pushInterruptPct.
export function tierConfig(j = {}) {
  const c = { ...TIER_DEFAULTS };
  if (Number(j.pushDigestMinutes) > 0) c.digestMinutes = Number(j.pushDigestMinutes);
  if (/^\d{1,2}:\d{2}$/.test(j.pushAwakeFrom || '')) c.awakeFrom = j.pushAwakeFrom;
  if (/^\d{1,2}:\d{2}$/.test(j.pushAwakeTo || '')) c.awakeTo = j.pushAwakeTo;
  if (typeof j.pushTimezone === 'string' && j.pushTimezone) c.timezone = j.pushTimezone;
  if (Number(j.pushInterruptPct) > 0) c.interruptPct = Number(j.pushInterruptPct);
  return c;
}

const toMin = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };

// Pure. Minutes since midnight in cfg.timezone at epoch ms `t`.
export function localMinutes(t, timezone) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(t));
  const g = (type) => Number(parts.find((p) => p.type === type).value);
  return g('hour') * 60 + g('minute');
}

// Pure. True while the owner is asleep: outside [awakeFrom, awakeTo).
export function isQuietHours(t, cfg = TIER_DEFAULTS) {
  const m = localMinutes(t, cfg.timezone);
  const from = toMin(cfg.awakeFrom), to = toMin(cfg.awakeTo);
  return from <= to ? !(m >= from && m < to) : !(m >= from || m < to);
}

const P0_RE = /\bP0\b|\bblocked\b|credential|secret|api[ _-]?key|password|customer/i;

// Pure. 'interrupt' | 'digest' for an alert. An explicit opts.tier wins; otherwise by key:
// disk:* and deploy failed/approve are interrupts, a stop that names P0 / blocked / credentials / customer is,
// urgent priority is, everything else (done, holds, plain asks, quota < interruptPct, credits) is digest.
// An owner question (ask-Q<n>, the tag ask-guard.js and manager-ask.js use) is always an interrupt: the owner
// must see it alone, never buried in a digest (2026-10-23: real questions drowned in merge notices).
export function defaultTier(key, opts = {}, cfg = TIER_DEFAULTS) {
  if (opts.tier === 'interrupt' || opts.tier === 'digest') return opts.tier;
  if (opts.priority === 'urgent') return 'interrupt';
  const head = String(key).split(':')[0];
  const rest = String(key).slice(head.length + 1);
  if (head === 'disk') return 'interrupt';
  if (head === 'deploy') return /^(failed|orphan|approve)/.test(String(key).split(':')[2] || '') ? 'interrupt' : 'digest';
  if (head === 'quota') return Number(opts.pct) >= cfg.interruptPct ? 'interrupt' : 'digest';
  if (/^ask-Q\d+$/.test(rest)) return 'interrupt';
  if (/^(asks|waiting)$/.test(rest)) return P0_RE.test(`${opts.title || ''}\n${opts.body || ''}`) ? 'interrupt' : 'digest';
  return 'digest';
}

// Pure. One digest line: `session · case · question · proposed answer`.
export function digestLine(item) {
  const first = (s) => String(s || '').split('\n')[0].trim();
  const session = item.session || String(item.key).split(':')[0];
  const kase = item.case || String(item.key).slice(session.length + 1) || 'event';
  const question = first(item.question || item.body || item.title).slice(0, 140);
  const answer = first(item.answer).slice(0, 80) || '-';
  return [session, kase, question, answer].join(' \u00b7 ');
}

// Optional onFired(event) is called once per actually-fired alert (debounced calls do not call it), for both tiers, when the
// alert happens (a digest item is "fired" when queued). `event` = { at, key, title, body (<=300 chars), url, priority }.
// tiering = { config: () => tierConfig, managerSessions: () => [names], file?: path } turns the two tiers on; without it every alert is an interrupt.
export function createAlerts({ push, ntfyTopic = '', ntfyUrl = 'https://ntfy.sh', publicUrl = '', dashPort = DASH_PORT, fetchImpl = fetch, now = Date.now, defaultDebounceMs = 60000, log = console, onFired = null, tiering = null, hidden = () => false } = {}) {
  const last = new Map();
  const ascii = (s) => String(s).replace(/[^\x20-\x7e]/g, '').slice(0, 200);
  let pending = [];                 // digest items, newest key wins
  let lastDigestAt = 0;
  const digestFile = tiering?.file || null;
  if (digestFile) { try { const j = JSON.parse(readFileSync(digestFile, 'utf8')); pending = j.pending || []; lastDigestAt = j.lastDigestAt || 0; } catch {} }
  const saveDigest = () => { if (digestFile) { try { writeFileSync(digestFile, JSON.stringify({ pending, lastDigestAt })); } catch (e) { log.error('[digest] save', e.message); } } };
  const cfg = () => (tiering?.config ? tiering.config() : TIER_DEFAULTS);

  function deliver({ title, text, url, tag, priority, ntfyTags, voiceId, actions }) {
    if (push) push.notify({ title, body: text, url, tag, priority, ...(voiceId ? { voiceId, ...(actions ? { actions } : {}) } : {}) }).catch((e) => log.error('[push]', e.message));
    if (ntfyTopic) {
      const headers = { Title: ascii(title), Priority: priority };
      if (ntfyTags) headers.Tags = ntfyTags;
      if (publicUrl) headers.Click = `${publicUrl}${url.startsWith('/') ? '' : '/'}${url}`;
      try {
        fetchImpl(`${ntfyUrl}/${encodeURIComponent(ntfyTopic)}`, { method: 'POST', headers, body: text, signal: AbortSignal.timeout(8000) })
          .catch((e) => log.error('[ntfy]', e.message));
      } catch (e) { log.error('[ntfy]', e.message); }
    }
  }

  // a hidden notice is recorded with the session it is about, so it is judged the same way when read back
  const sessionOf = (n) => n.session || (/^ask-Q\d+$/.test(n.tag || '') || /[?&]s=/.test(n.url || '') ? undefined : eventSessions({ key: n.key })[0]);
  const keep = (item) => { try { push?.record(item); } catch (e) { log.error('[push] keep', e.message); } };

  function alert(key, { title, body = '', url = '/', tag = '', priority = 'default', ntfyTags = '', tier, pct, meta, blockedBy = null, turn = null, voiceId, actions, what, silent = false } = {}, debounceMs = defaultDebounceMs) {
    if (tiering) {
      const head = String(key).split(':')[0];
      if ((tiering.managerSessions?.() || []).includes(head)) return false;   // the manager's own session never pushes the owner
    }
    const t = now();
    // With `what` (the question of a session stop) only a repeat of it is held back: another question under the same key goes out (2026-11-30).
    // Each one is remembered for the window, so two prompts taking turns do not repeat. Without `what` the key alone decides (disk, quota ...).
    const said = what === undefined ? '' : String(what).replace(/\s+/g, ' ').trim();
    const recent = [...(last.get(key) || [])].filter(([, at]) => t - at < debounceMs);
    if (recent.some(([w]) => what === undefined || w === said)) return false;
    last.set(key, new Map([...recent, [said, t]]));
    // a dashboard link written as a loopback URL is dead on the owner's phone: it is rewritten to the tailnet
    // base URL (publicUrl) before it leaves (public/dash-links.js).
    const text = dashboardText(String(body || title), publicUrl, dashPort).slice(0, 500);
    const which = tiering ? defaultTier(key, { tier, priority, title, body, pct }, cfg()) : 'interrupt';
    const notice = { key, url, tag, ...(meta?.session ? { session: meta.session } : {}) };
    // A silent notice (a token ask, owner 2026-12-04) is recorded and never sent: no phone push, no ntfy, no digest slot.
    // The manager event still fires below: the harness must know the session waits for the owner.
    if (silent) keep({ title, body: text, url, tag, priority, session: sessionOf(notice), silent: true });
    else if (hidden(notice)) keep({ title, body: text, url, tag, priority, session: sessionOf(notice) });
    else if (which === 'interrupt') deliver({ title, text, url, tag, priority, ntfyTags, voiceId, actions });
    else {
      pending = pending.filter((p) => p.key !== key);
      pending.push({ key, at: t, title, body: text, url, ...(meta || {}), ...(voiceId ? { voiceId, ...(actions ? { actions } : {}) } : {}) });
      saveDigest();
    }
    if (onFired) {
      try { onFired({ at: new Date(t).toISOString(), key, title, body: text.slice(0, 300), url, priority, ...(blockedBy ? { blockedBy } : {}), ...(turn ? { turn } : {}), ...(meta?.bug ? { bug: meta.bug } : {}) }); }
      catch (e) { log.error(`[alerts] onFired: ${e.message}`); }
    }
    return true;
  }

  // Queue an item for the next digest WITHOUT firing an alert: no owner push now, no manager event
  // (the caller already reported it where it belongs). Used by the integration lane: a merge or a deploy
  // notice is routine and must not take a slot in the owner's feed (2026-10-23).
  function queueDigest(key, { title, body = '', url = '/', meta = null } = {}) {
    const t = now();
    const notice = { key, url, ...(meta?.session ? { session: meta.session } : {}) };
    const text = dashboardText(String(body || title || ''), publicUrl, dashPort).slice(0, 500);
    if (hidden(notice)) { keep({ title: String(title || ''), body: text, url, session: sessionOf(notice) }); return true; }
    pending = pending.filter((p) => p.key !== key);
    pending.push({ key, at: t, title: String(title || ''), body: text, url, ...(meta || {}) });
    saveDigest();
    return true;
  }

  // Called on a timer. Sends ONE push with every pending item when awake and digestMs has passed since the last one.
  function digestTick() {
    if (!tiering || !pending.length) return false;
    const t = now(), c = cfg();
    if (isQuietHours(t, c) || t - lastDigestAt < c.digestMinutes * 60000) return false;
    // an item that became hidden while it waited goes to the feed, unsent
    const items = pending.filter((p) => !hidden(p));
    for (const p of pending) if (!items.includes(p)) keep({ title: p.title, body: p.body, url: p.url, session: sessionOf(p) });
    pending = [];
    if (!items.length) { saveDigest(); return false; }
    lastDigestAt = t; saveDigest();
    const n = items.length;
    // a digest of exactly one voice-answerable stop keeps its buttons
    const one = n === 1 && items[0].voiceId ? { voiceId: items[0].voiceId, actions: items[0].actions } : {};
    deliver({ title: `${n} item${n === 1 ? '' : 's'} for you`, text: items.map(digestLine).join('\n'), url: '/', tag: 'ghosty-digest', priority: 'default', ntfyTags: 'inbox_tray', ...one });
    return true;
  }
  return { alert, queueDigest, resetDebounce: (key) => last.delete(key), digestTick, pendingDigest: () => pending.slice() };
}
