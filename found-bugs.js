// Found-bugs channel (owner, 2026-10-28): a session that hits a bug outside its scope fixes it or files it here; the
// manager sends a worker. Store: <stateDir>/found-bugs.jsonl (untracked). Pure helpers (redact, detector) + a small store.
import { appendFile, mkdir } from 'node:fs/promises';
import { createJsonFileCache } from './json-file-cache.js';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { TESTER_PREFIX } from './tester-worker.js';

export const FILE_NAME = 'found-bugs.jsonl';
export const STATES = ['fixed', 'wontfix', 'doc-only', 'duplicate'];   // duplicate: the note names the original id (bug-6829b74a)
export const DEDUPE_MS = 24 * 3600 * 1000;
export const REPORTED_MS = 3600 * 1000;   // a session that filed a bug in the last hour is not asked again
// Fix claim (owner 2026-11-11, bug-e1c49ec8: a Mac session and a worker fixed the same bug in parallel, lane conflict on the same test file).
// `found-bug --claim <id>` marks "I am fixing it"; a second claimant is refused until the claim is released, the bug is resolved or 2 h pass.
export const CLAIM_MS = 2 * 3600 * 1000;

// Obvious secrets only: key=value pairs, bearer tokens, well-known token shapes, PEM blocks, URL credentials.
const SECRETS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[redacted-key]'],
  [/\b(authorization|x-[a-z-]*token|bearer)\s*[:=]?\s*(?:bearer\s+)?[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]'],
  [/\b((?:api[_-]?key|secret|token|password|passwd|pwd|private[_-]?key|vapid[_-]?[a-z]*|ntfy[_-]?topic|access[_-]?key)[a-z_-]*)\s*[:=]\s*["']?[^\s"',;]{4,}/gi, '$1=[redacted]'],
  [/\b(?:sk|pk|ghp|gho|github_pat|xox[abp]|AKIA|AIza)[-_A-Za-z0-9]{12,}/g, '[redacted-token]'],
  [/\b(https?:\/\/)[^\s/:@]+:[^\s/@]+@/gi, '$1[redacted]@'],
  [/\b[A-Za-z0-9_-]{40,}\b/g, '[redacted-long]'],
];
export function redact(s) {
  let t = String(s ?? '');
  for (const [re, to] of SECRETS) t = t.replace(re, to);
  return t;
}

// Why a bug was filed instead of fixed (owner, 2026-11-11: fix-first). Missing = an old client that does not send it.
export const WHY = ['large', 'other-area', 'host-or-device', 'credentials', 'owner-floor', 'live-session-task', 'fixing-now'];
// `fixing-now` (2026-11-29): a number for a fix the filer is making on the spot. While the filer is live it gets no send-back and no
// drain worker, for this long at most; after it, or once the filer's session has ended, it is handled like any filed bug.
export const FIXING_NOW_MS = 4 * 3600 * 1000;
export const fixingNow = (b, now = Date.now()) => b?.why === 'fixing-now' && !b.resolved && now - Date.parse(b.at) < FIXING_NOW_MS;
const FIELDS = { title: 200, endpoint: 300, repro: 1200, error: 1200, workaround: 600 };
const yes = (v) => v === true || /^(?:y|yes|true|1|blocking)$/i.test(String(v ?? ''));

// Pure. -> clean report or { error }
// Live-tuning send-back (owner, 2026-11-16, bug-171d2ca9): "needs live tuning / runs on device50" is no reason to file; the finder claims
// the device (vpt-lease claim --any <group> --wait) and fixes it. A reason that names a real blocker (busy, down, absent, physical, creds) passes.
const LIVE_TUNING = /\b(live[- ]tun\w*|tun(?:e|ing) (?:live|on|against|with) (?:the |a )?(?:real |live )?(?:device|host|box|stb|phone|tv)\w*|needs? (?:a |the )?(?:live |real )?(?:device|hardware|host) (?:run|runs|test|tests|access|iteration)s?|(?:run|runs|tests?|iterat\w+) on (?:the )?(?:real |live )?(?:device|host)\s*\w*\d*)/i;
const REAL_BLOCKER = /\b(unreachable|offline|down|dead|absent|unplugged|no free|none free|busy|held by|credential|password|login|sms|physical|replug|power|broken hardware|no such device)\b/i;
export const liveTuningRule = 'Needing live tuning or runs on a device is not a reason to file: claim the device with `vpt-lease claim <env> --any <group> --wait` (groups: `vpt-lease inventory <env>`), tune and fix it yourself, then `integrate request`. Re-file only if the claim cannot be had (host down, device absent, credentials) and say which in --reason.';
export const liveTuningOf = (r) => ['large', 'host-or-device', 'other-area'].includes(r.why) && LIVE_TUNING.test(r.reason || '') && !REAL_BLOCKER.test(r.reason || '');

// Proof gate (owner, 2026-11-16): filing must be harder than fixing. A bug is filed only with proof it still reproduces on current main
// (--checked-main <sha> of origin/main when you ran the repro + the exact error) and one line of what the filer tried. "idea:" entries are not bugs.
export const proofRule = 'A bug is filed only with proof it is real on current main and that you could not fix it: --checked-main <sha of origin/main where you reproduced it> (git rev-parse origin/main), --error "<the exact error text>" and --tried "<one line: what you tried to fix it>". Re-run the repro on current origin/main first; if it no longer fails, it is fixed: do not file. If it is small, fix it yourself now.';
export const IDEA = /^\s*idea\s*:/i;
// Pure. -> error text | ''. proofOf(r) checks only what the report itself carries; sha freshness is the injected `proof` option of createFoundBugs.
export function proofMissing(r) {
  if (IDEA.test(r.title)) return '';
  if (!r.checkedMain) return `--checked-main <sha> is missing or not a git sha. ${proofRule}`;
  if (r.error.length < 5) return `--error with the exact error text is required. ${proofRule}`;
  if (r.why !== 'fixing-now' && r.tried.length < 10) return `--tried "one line: what you tried" is required. ${proofRule}`;
  return '';
}
// Effort / time wording is no reason to file (owner, 2026-11-16): sent back once to a live filer.
const EFFORT = /\b(too (?:long|big|much|large|complex)|takes? (?:too )?long|(?:no|not enough|out of) time|not worth|(?:a )?lot of (?:work|effort)|big refactor|large refactor|(?:would|will) take (?:hours|days|a while)|effort|time[- ]consuming|later|someone else|another session|not my (?:task|area))\b/i;
export const effortOf = (b) => ['large', 'other-area', 'host-or-device'].includes(b.why) && EFFORT.test(b.reason || '') && !REAL_BLOCKER.test(b.reason || '');

// `vpt-lease inventory <env>` ("group: host[/device] (state)  host (UNHEALTHY: ...)") + `vpt-lease list` (held resources). A bug that names a
// host or device that sits in a group with another healthy, unheld member has a claimable equivalent: claim it and fix it. Pure.
export function equivalentFreeOf(b, inventoryText, listText = '') {
  const t = [b.title, b.endpoint, b.repro, b.error, b.reason].join(' ').toLowerCase();
  for (const line of String(inventoryText || '').split('\n')) {
    const g = line.match(/^\s*([\w.-]+)\s*:\s*(.*)$/); if (!g) continue;
    const members = [...g[2].matchAll(/([a-z][\w.-]*(?:\/device\d+)?)\s+\(([^)]*)\)/gi)].map((m) => ({ id: m[1].toLowerCase(), state: m[2] }));
    const named = members.filter((m) => t.includes(m.id) || t.includes(m.id.split('/')[0]));
    if (!named.length) continue;
    const free = members.find((m) => !named.includes(m) && !/^UNHEALTHY/i.test(m.state) && !/held|leased|busy|in use/i.test(m.state) && !String(listText).toLowerCase().includes(m.id));
    if (free) return free.id;
  }
  return '';
}

// A bug filed before a commit on main that names it (bug id) or shares >= 4 (or half, min 3) of its title words was possibly fixed already; no worker takes it until checked.
// commits: [{ sha, at (ISO), subject }]. Pure. -> { sha, subject } | null
const STOP = new Set(['with', 'from', 'that', 'this', 'when', 'after', 'before', 'fix', 'fixes', 'bug', 'error', 'returns', 'merge', 'into', 'main', 'integration', 'test', 'tests', 'feat', 'idea']);
const words = (s) => new Set(String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !STOP.has(w) && !/^\d+$/.test(w)));
// What a commit contributes, worked out once per commit object: redone for every open bug it blocked the server for 0.4 s a list (538 open
// bugs x 400 commits, bug-1c1220ef).
const commitFacts = new WeakMap();
function factsOfCommit(c) {
  let f = commitFacts.get(c);
  if (!f || f.subject !== c.subject || f.when !== c.at) commitFacts.set(c, f = { subject: c.subject, when: c.at, at: Date.parse(c.at), low: String(c.subject).toLowerCase(), words: words(c.subject) });
  return f;
}
// The same for a bug's title: each open one is compared again on every list. The words depend on the text alone and are only read.
// Emptied when full, so titles no longer listed go.
const TITLES_MAX = 20000;
const titles = new Map();
function titleWords(title) {
  let w = titles.get(title);
  if (!w) { if (titles.size >= TITLES_MAX) titles.clear(); titles.set(title, w = words(title)); }
  return w;
}
export function possiblyFixedOf(b, commits) {
  if (IDEA.test(b.title)) return null;
  const since = Date.parse(b.at), tw = titleWords(b.title);
  for (const c of commits || []) {
    const f = factsOfCommit(c);
    if (!(f.at > since)) continue;
    if (f.low.includes(b.id)) return { sha: c.sha, subject: c.subject };
    if (tw.size >= 3) { const cw = f.words; let n = 0; for (const w of tw) if (cw.has(w)) n++; if (n >= 4 || (n >= 3 && n >= tw.size / 2)) return { sha: c.sha, subject: c.subject }; }
  }
  return null;
}

// Which repo a bug belongs to (owner, 2026-11-16): the proof (--checked-main) and the possibly-fixed marks are checked against that repo's origin/main.
// Order: explicit --repo, then the endpoint names a repo, then the filer's cwd repo (found-bug sends `cwdRepo`), else the dashboard (mycodebox). Pure.
export const REPOS = ['mycodebox', 'virtualpytest'];
export const repoName = (v) => { const t = String(v ?? '').toLowerCase(); return /virtualpytest|^vpt$/.test(t) ? 'virtualpytest' : /mycodebox|ghosty|dashboard/.test(t) ? 'mycodebox' : ''; };
export function repoOf(o) {
  const x = o && typeof o === 'object' ? o : {};
  return repoName(x.repo) || repoName(/virtualpytest|ghosty-sessions|mycodebox/i.exec(String(x.endpoint ?? ''))?.[0]) || repoName(x.cwdRepo) || 'mycodebox';
}

// The session a /api/bugs file or claim request acts as: a remote client acts as `mac-<client>`, or `<name>@mac-<client>` when it
// names one of its own sessions (so two sessions of one client stay distinct); a local caller keeps the body's session
// (`unknown` counts as none). `@` is not a valid local session name character, so the two never collide.
export const sessionOfRequest = (remoteClient, bodySession) => {
  const s = String(bodySession || '').replace(/^unknown$/, '');
  if (!remoteClient) return s;
  const own = `mac-${remoteClient}`, name = s.replace(/[^\w.-]/g, '').slice(0, 40);
  return !name || name === own ? own : `${name}@${own}`;
};

export function normalize(input, { now = Date.now() } = {}) {
  const o = input && typeof input === 'object' ? input : {};
  const title = redact(o.title).replace(/\s+/g, ' ').trim().slice(0, FIELDS.title);
  if (!title) return { invalid: 'title required' };
  const r = { at: new Date(now).toISOString(), session: String(o.session || 'unknown').replace(/[^\w.@-]/g, '').slice(0, 80) || 'unknown', title };
  for (const k of ['endpoint', 'repro', 'error', 'workaround']) r[k] = redact(o[k]).trim().slice(0, FIELDS[k]);
  r.blocking = yes(o.blocking);
  const why = String(o.why ?? o.whyNotFixed ?? '').trim().toLowerCase();
  r.why = WHY.includes(why) ? why : 'missing';
  r.reason = redact(o.reason).replace(/\s+/g, ' ').trim().slice(0, 300);
  const sha = String(o.checkedMain ?? '').trim().toLowerCase();
  r.checkedMain = /^[0-9a-f]{7,40}$/.test(sha) ? sha : '';
  r.tried = redact(o.tried).replace(/\s+/g, ' ').trim().slice(0, 300);
  r.repo = repoOf(o);
  if (o.test) r.test = true;
  r.id = 'bug-' + createHash('sha1').update(r.session + '\0' + r.title.toLowerCase() + '\0' + r.at).digest('hex').slice(0, 8);
  return r;
}

export const NOTE_MAX = 1500, NOTES_PER_BUG = 20;
// `found-bug list`: one line per bug, its notes indented under it (a note's own line breaks are indented further).
export const bugsText = (bugs) => bugs.map((b) => `${b.id}  ${b.resolved ? `[${b.state}] ` : ''}${b.claim ? `[claimed by ${b.claim.by} until ${b.claim.until.slice(11, 16)} UTC] ` : ''}${b.blocking ? 'BLOCKING ' : ''}${b.session}: ${b.title}\n`
  + (b.resolved ? [] : b.notes || []).map((n) => `    note ${n.at.slice(0, 16).replace('T', ' ')} UTC by ${n.by}: ${n.text.replace(/\n/g, '\n      ')}\n`).join('')).join('');

// proof(sha, repo) -> '' | error: when given, the proof gate is on (the server passes it; sha must be a recent commit of origin/main). commits(repo) -> recent main commits of that repo.
export function createFoundBugs({ stateDir, onNew = async () => {}, now = Date.now, proof = null, commits = null } = {}) {
  const file = join(stateDir, FILE_NAME);
  const parse = (text) => text.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  // Parsed again only when the file changes (2026-11-30: the dashboard read this 1.3 MB file in full several times a minute).
  // Callers get shallow copies of the rows, never the cached objects.
  const cache = createJsonFileCache(file, { clone: false, parse });
  const rowsNow = () => { try { return cache.peek().map((r) => ({ ...r })); } catch { return []; } };
  async function all() { return rowsNow(); }
  // The live claims, read now: for the checks that cannot wait (a stop is classified synchronously; handoff.js).
  function claimsNow() { return claimsOf(rowsNow()); }
  let chain = Promise.resolve();
  // add(input) -> { ok, duplicate?, bug } | { ok: false, error }. Same title + session inside 24 h is a duplicate (not stored again).
  function add(input) {
    const p = chain.then(async () => {
      const r = normalize(input, { now: now() });
      if (r.invalid) return { ok: false, error: r.invalid };
      if (liveTuningOf(r) && !input?.test) return { ok: false, error: liveTuningRule };
      if (proof && !input?.test) {
        const miss = proofMissing(r) || (!IDEA.test(r.title) && (await proof(r.checkedMain, r.repo))) || '';
        if (miss) return { ok: false, error: miss, rule: 'proof' };
      }
      const key = (b) => b.session + '\0' + String(b.title ?? '').toLowerCase();
      // tombstone lines ({ id, removed, at }) have no title: only real reports that were not removed dedupe
      const rows = await all(), gone = new Set(rows.filter((b) => b.removed).map((b) => b.id));
      const prev = rows.find((b) => b.title && !b.removed && !gone.has(b.id) && key(b) === key(r) && now() - Date.parse(b.at) < DEDUPE_MS);
      if (prev) return { ok: true, duplicate: true, bug: prev, ...(testerFiled(prev) ? { tester: true } : {}) };
      await mkdir(stateDir, { recursive: true });
      await appendFile(file, JSON.stringify(r) + '\n');
      try { await onNew(r); } catch (e) { console.error('[found-bugs] onNew', e.message); }
      return { ok: true, duplicate: false, bug: r, ...(testerFiled(r) ? { tester: true } : {}) };
    });
    chain = p.catch(() => {});
    return p;
  }
  // remove(id): test reports only are removed by the tool; a tombstone line keeps the file append-only.
  async function remove(id) {
    const b = (await all()).find((x) => x.id === id);
    if (!b) return { ok: false, error: 'no such bug' };
    if (!b.test) return { ok: false, error: 'only test reports can be removed' };
    await appendFile(file, JSON.stringify({ id, removed: true, at: new Date(now()).toISOString() }) + '\n');
    return { ok: true };
  }
  // fixed(id, note): marks a report fixed (a marker line; the report stays listed with fixed: true and leaves the open counts).
  async function fixed(id, note = '') {
    const b = (await all()).find((x) => x.id === id && x.title);
    if (!b) return { ok: false, error: 'no such bug' };
    await appendFile(file, JSON.stringify({ id, fixed: true, note: redact(note).slice(0, 300), at: new Date(now()).toISOString() }) + '\n');
    return { ok: true };
  }
  // resolve(id, { state, commit, note, by }): state fixed | wontfix | doc-only | duplicate. Marker line; the last one wins.
  async function resolve(id, { state = 'fixed', commit = '', note = '', by = '' } = {}) {
    if (!STATES.includes(state)) return { ok: false, error: `state must be one of ${STATES.join(', ')}` };
    const b = (await all()).find((x) => x.id === id && x.title);
    if (!b) return { ok: false, error: 'no such bug' };
    const clean = (v, n) => redact(v).replace(/\s+/g, ' ').trim().slice(0, n);
    if (state === 'fixed' && !clean(commit, 80)) return { ok: false, error: 'commit (sha or integration id) required for state fixed' };
    await appendFile(file, JSON.stringify({ id, resolved: true, state, commit: clean(commit, 80), note: clean(note, 300), by: clean(by, 80) || 'unknown', at: new Date(now()).toISOString() }) + '\n');
    return { ok: true };
  }
  // checked(id, by): the drain (or anyone) checked a possibly-fixed bug against main and it still reproduces: it may go to a worker.
  async function checked(id, by = '') {
    if (!(await all()).find((x) => x.id === id && x.title)) return { ok: false, error: 'no such bug' };
    await appendFile(file, JSON.stringify({ id, checked: true, by: redact(by).slice(0, 80) || 'unknown', at: new Date(now()).toISOString() }) + '\n');
    return { ok: true };
  }
  // followedUp(id): the one send-back of a lapsed `fixing-now` report was queued (a marker line, so a restart does not repeat it).
  async function followedUp(id) {
    await appendFile(file, JSON.stringify({ id, followedUp: true, at: new Date(now()).toISOString() }) + '\n');
  }
  // note(id, { text, by }) (owner 2026-11-30): what was learned about an OPEN bug, such as manual steps, without resolving it. Marker lines keyed
  // `comment`; line breaks are kept. Too long or too many is refused, never cut. The same text twice is stored once.
  function note(id, { text = '', by = '' } = {}) {
    const p = chain.then(async () => {
      const body = redact(String(text ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')).trim();
      if (!body) return { ok: false, error: 'note text required' };
      if (body.length > NOTE_MAX) return { ok: false, error: `note is ${body.length} characters, the limit is ${NOTE_MAX}: shorten it or add two notes` };
      const b = (await list({ limit: 5000 })).find((x) => x.id === id);
      if (!b) return { ok: false, error: 'no such bug' };
      if (b.resolved) return { ok: false, error: `already resolved (${b.state}${b.commit ? ` in ${b.commit}` : ''}): notes are for open bugs` };
      const have = b.notes || [];
      if (have.some((n) => n.text === body)) return { ok: true, duplicate: true, count: have.length };
      if (have.length >= NOTES_PER_BUG) return { ok: false, error: `${id} already has ${NOTES_PER_BUG} notes` };
      await appendFile(file, JSON.stringify({ id, comment: body, by: redact(by).replace(/[^\w.@:-]/g, '').slice(0, 80) || 'unknown', at: new Date(now()).toISOString() }) + '\n');
      return { ok: true, count: have.length + 1 };
    });
    chain = p.catch(() => {});
    return p;
  }
  // claim(id, { session, release }) -> { ok, claim } | { ok: false, error, claimedBy?, until? }. Marker lines; the last claim / release wins.
  // The same session may renew its own claim (a new 2 h window). A resolved bug cannot be claimed.
  function claim(id, { session = '', release = false } = {}) {
    const p = chain.then(async () => {
      const who = String(session || '').replace(/[^\w.@:-]/g, '').slice(0, 80);
      if (!who || who === 'unknown') return { ok: false, error: 'session required (found-bug --claim <id> --session NAME, or run it inside the tmux session)' };
      const b = (await list({ limit: 5000 })).find((x) => x.id === id);
      if (!b) return { ok: false, error: 'no such bug' };
      const c = b.claim;
      if (release) {
        if (!c || c.by !== who) return { ok: false, error: c ? `claimed by ${c.by}, not by ${who}` : 'not claimed' };
        await appendFile(file, JSON.stringify({ id, claim: false, by: who, at: new Date(now()).toISOString() }) + '\n');
        return { ok: true, released: true };
      }
      if (b.resolved) return { ok: false, error: `already resolved (${b.state}${b.commit ? ` in ${b.commit}` : ''})` };
      if (c && c.by !== who) return { ok: false, error: `claimed by ${c.by} until ${c.until}: they are fixing it, do not fix it in parallel`, claimedBy: c.by, until: c.until };
      const at = new Date(now()).toISOString(), until = new Date(now() + CLAIM_MS).toISOString();
      await appendFile(file, JSON.stringify({ id, claim: true, by: who, at, until }) + '\n');
      return { ok: true, claim: { by: who, at, until }, renewed: !!c };
    });
    chain = p.catch(() => {});
    return p;
  }
  // The live claim of each bug: the last claim marker, unless released, expired or the bug was resolved.
  function claimsOf(rows) {
    const out = new Map();
    for (const r of rows) {
      if (r.claim === true) out.set(r.id, { by: r.by, at: r.at, until: r.until });
      else if (r.claim === false && out.get(r.id)?.by === r.by) out.delete(r.id);
    }
    for (const [id, c] of out) if (!(Date.parse(c.until) > now())) out.delete(id);
    return out;
  }
  async function list({ limit = 100, unresolved = false, state = '', offset = 0 } = {}) {
    const rows = await all(), gone = new Set(rows.filter((r) => r.removed).map((r) => r.id));
    const claims = claimsOf(rows), seen = new Set(rows.filter((r) => r.checked).map((r) => r.id));
    const sent = new Set(rows.filter((r) => r.followedUp).map((r) => r.id));
    let recent = {}; try { recent = {}; if (commits) for (const rp of REPOS) recent[rp] = await commits(rp); } catch { /* no git: nothing is marked */ }
    const done = new Map(rows.filter((r) => r.fixed).map((r) => [r.id, r])), res = new Map(rows.filter((r) => r.resolved).map((r) => [r.id, r]));
    const notes = new Map();
    for (const r of rows) if (r.comment) notes.set(r.id, [...(notes.get(r.id) || []), { by: r.by, at: r.at, text: r.comment }]);
    const out = rows.filter((r) => r.title && !r.removed && !gone.has(r.id)).map((raw) => {
      const r = notes.has(raw.id) ? { ...raw, notes: notes.get(raw.id) } : raw;
      const v = res.get(r.id), f = done.get(r.id);
      if (v) return { ...r, state: v.state, resolved: true, ...(v.state === 'fixed' ? { fixed: true } : {}), commit: v.commit, resolvedNote: v.note, resolvedBy: v.by, resolvedAt: v.at };
      if (f) return { ...r, state: 'fixed', resolved: true, fixed: true, fixedNote: f.note, fixedAt: f.at };
      const pf = !seen.has(r.id) && !r.test ? possiblyFixedOf(r, recent[r.repo || 'mycodebox']) : null;
      return { ...r, state: 'open', ...(sent.has(r.id) ? { followedUp: true } : {}), ...(claims.has(r.id) ? { claim: claims.get(r.id) } : {}), ...(pf ? { possiblyFixed: pf } : {}) };
    });
    // newest `limit` of the (filtered) rows; offset skips that many of the newest first, so a client pages back through 340+ reports
    const rows2 = state ? out.filter((r) => r.state === state) : unresolved ? out.filter((r) => !r.resolved) : out;
    const lim = Math.max(1, Math.min(5000, limit)), off = Math.max(0, offset | 0), end = rows2.length - off;
    return rows2.slice(Math.max(0, end - lim), Math.max(0, end));
  }
  async function counts() {
    const rows = await list({ limit: 5000 }), day = now() - DEDUPE_MS;
    const real = rows.filter((b) => !b.test && !b.resolved);
    return { total: real.length, blocking: real.filter((b) => b.blocking).length, last24h: real.filter((b) => Date.parse(b.at) >= day).length };
  }
  // week(days): filed vs fixed by their finder vs fixed by someone else (a worker), real reports filed in the window (scorecard)
  async function week(days = 7) {
    const since = now() - days * DEDUPE_MS, rows = (await list({ limit: 5000 })).filter((b) => !b.test && Date.parse(b.at) >= since);
    const fixed = rows.filter((b) => b.resolved && b.state === 'fixed'), mine = fixed.filter((b) => b.resolvedBy === b.session);
    const missing = rows.filter((b) => !b.why || b.why === 'missing').length;
    // per day (UTC): filed, share fixed by the filer, share closed as already-fixed / stale (duplicate, wontfix, or a note saying so)
    const STALE = /already fixed|fixed (?:on|in) main|stale|no longer (?:repro|fail|happen)|cannot reproduce|not reproducible|fixed by/i;
    const stale = (b) => b.resolved && (b.state === 'duplicate' || b.state === 'wontfix' || (b.state !== 'fixed' && STALE.test(b.resolvedNote || '')) || (b.state === 'fixed' && !b.commit && STALE.test(b.resolvedNote || '')));
    const byDay = new Map();
    for (const b of rows) byDay.set(b.at.slice(0, 10), [...(byDay.get(b.at.slice(0, 10)) || []), b]);
    const pct = (n, d) => (d ? Math.round((100 * n) / d) : 0);
    const daily = [...byDay].sort().map(([day, l]) => ({ day, filed: l.length, fixedByFinderPct: pct(l.filter((b) => b.resolved && b.state === 'fixed' && b.resolvedBy === b.session).length, l.length), staleClosedPct: pct(l.filter(stale).length, l.length) }));
    return { days, daily, staleClosed: rows.filter(stale).length, filed: rows.length, fixed: fixed.length, fixedByFinder: mine.length, fixedByWorker: fixed.length - mine.length, open: rows.filter((b) => !b.resolved).length, whyMissing: missing };
  }
  async function recentBy(session, ms = REPORTED_MS) {
    return (await list({ limit: 5000 })).some((b) => b.session === session && now() - Date.parse(b.at) < ms);
  }
  return { add, remove, fixed, resolve, checked, followedUp, note, claim, claimsNow, list, counts, week, recentBy, file };
}

// Detector: closing text that mentions a failure, an unrelated/pre-existing problem or a workaround but never filed it.
const PHRASE = /\b(?:could not|couldn'?t|returned an error|returns an error|unrelated|outside (?:of )?my (?:scope|perimeter)|out of (?:my )?scope|pre-?existing|not caused by me|work-?around)\b/i;
const FILED = /\bfound-bug\b|\/api\/bugs\b|\bbug-[0-9a-f]{8}\b/i;
const STATUS_LINE = /^\W*STATUS:/i;
// Pure. -> { sentence } | null. A text that already mentions found-bug / a bug id is clean.
export function unreportedBugOf(text) {
  const t = String(text || '');
  if (!t.trim() || FILED.test(t)) return null;
  for (const raw of t.replace(/[*_`]+/g, '').split(/(?<=[.!?])\s+|\n+/)) {
    const s = raw.replace(/\s+/g, ' ').trim();
    if (!s || STATUS_LINE.test(s)) continue;
    if (PHRASE.test(s)) return { sentence: s.length > 240 ? s.slice(0, 239) + '…' : s };
  }
  return null;
}

// Send-back (owner, 2026-11-11): a bug filed with no reason or as large/other-area, with a repro and not blocking, by a live session, goes back to
// its finder once: it knows the repro. Hard-floor topics never. Pure.
const FLOOR = /\b(?:credentials?|secrets?|tokens?|passwords?|api[- ]?keys?|sudoers?|delet(?:e|ion)s? of data|data loss|force-?push|money|payment|invoice|billing|customers?|production|prod host|migration)\b/i;
// A tester never gets its own bug back (owner-approved 2026-11-30: its brief forbids code): server.js sends it through the bug drain, to another session.
export const testerFiled = (b) => String(b?.session || '').startsWith(TESTER_PREFIX);
// opts.equivalent: a claimable equivalent device id (equivalentFreeOf) for a host-or-device report. Effort / time wording and a claimable equivalent
// send a live filer's bug back even when it is blocking or has no repro (owner, 2026-11-16): the reason given is not a blocker.
export function sendBackOf(b, { equivalent = '', now = Date.now() } = {}) {
  if (!b || b.test || testerFiled(b) || fixingNow(b, now) || FLOOR.test([b.title, b.repro, b.error, b.reason].join(' '))) return false;
  if (effortOf(b) || (b.why === 'host-or-device' && equivalent)) return true;
  if (b.blocking || !String(b.repro || '').trim()) return false;
  return ['missing', 'large', 'other-area', 'fixing-now'].includes(b.why || 'missing');   // a report stored before the field existed has no why: missing
}
export const sendBackText = (b, { equivalent = '' } = {}) => `You filed ${b.id}.${equivalent ? ` A free equivalent device exists (${equivalent}): claim it (vpt-lease claim <env> --any <group> --wait) and fix it yourself.` : effortOf(b) ? ' Effort or time is not a reason to file: do the fix.' : ''} If it is small, claim it (found-bug --claim ${b.id}), fix it now in your own worktree and resolve it (found-bug --resolve ${b.id} --commit <sha|integration id>); otherwise reply with the reason (found-bug --why-not-fixed large|other-area|host-or-device|credentials|owner-floor|live-session-task).`;

// The follow-up a `fixing-now` report was spared comes once its time is over, if it is still open and its filer is still live.
// store: createFoundBugs(); live: session names; wake({ session, key, text }) queues one message. -> the ids told
export async function followUpLapsed(store, { live, wake, now = Date.now() }) {
  const names = new Set(live), told = [];
  for (const b of await store.list({ limit: 5000, unresolved: true })) {
    if (b.why !== 'fixing-now' || b.followedUp || !names.has(b.session) || !sendBackOf(b, { now })) continue;
    wake({ session: b.session, key: `bugback:${b.id}`, text: `${b.id} was filed as a fix you were making on the spot and is still open after ${FIXING_NOW_MS / 3600000} h. ${sendBackText(b)}` });
    await store.followedUp(b.id);
    told.push(b.id);
  }
  return told;
}

// Sweep (owner, 2026-11-11): open reports from sessions that are still live, grouped per session: one kept wake each listing the ids. Pure.
export function sweepGroups(bugs, liveSessions, { perSession = 8 } = {}) {
  const live = liveSessions instanceof Set ? liveSessions : new Set(liveSessions), by = new Map();
  for (const b of bugs) if (!b.resolved && live.has(b.session) && sendBackOf(b)) by.set(b.session, [...(by.get(b.session) || []), b]);
  return [...by].map(([session, list]) => ({ session, count: list.length, text:
    `You have ${list.length} open bug report(s) you filed: ${list.slice(0, perSession).map((b) => `${b.id} (${b.title.slice(0, 70)})`).join('; ')}${list.length > perSession ? '; ...' : ''}. If any is small, fix it now in your own worktree and resolve it (found-bug --resolve <id> --commit <sha|integration id>); otherwise reply with the reason per bug.` }));
}
