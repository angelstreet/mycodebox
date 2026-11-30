// The manager's ledger of questions for the owner (~/.local/state/ghosty/manager-owner-asks.jsonl, see TASK-44-MANAGER.md):
// one line per question {at,id,session,question,options,recommendation,floor,what,why,state:"open"}, later lines per resolution
// {id,state:"answered|superseded|partial|amended"} or {action:"ledger-close|ledger-amend|log_intent"}. The open ones are what
// the owner still has to answer; the page shows them in the NEEDS YOU strip.
import { jargonIn } from './public/plain-ask.js';
import { PLAIN_FILE } from './owner-stop-triage.js';
import { appendFile, mkdir } from 'node:fs/promises';
import { createTextCache } from './json-file-cache.js';
import { dirname, join, resolve } from 'node:path';
import { routineChange } from './host-unit-routine.js';

const CLOSED = new Set(['answered', 'superseded', 'closed', 'resolved', 'withdrawn']);

// ---- tolerant ledger reads ----
// The ledger is the evidence of which owner questions are still open, so one damaged line must never hide the
// rest of the file: a line that does not parse is skipped, never allowed to abort the read, and never passed on
// silently. Damage is counted and located (line numbers only, never the text: a ledger line is owner wording).
export function openAsksFromRecords(records) {
  const byId = new Map();
  for (const r of records) {
    if (!r || typeof r !== 'object' || Array.isArray(r) || !r.id) continue;
    const prev = byId.get(r.id) || { id: r.id, open: false };
    if (r.action === 'ledger-close' || CLOSED.has(r.state)) { prev.open = false; byId.set(r.id, prev); continue; }
    if (r.state === 'open' || r.action === 'log_intent' || r.action === 'ledger-amend' || r.state === 'partial' || r.state === 'amended') {
      prev.open = true;
      // floor, what and why travel with the ask: the floor is the evidence that the ask passed the gate
      // (a record without one is a defect, never shown to the owner) and the owner reads what and why.
      for (const k of ['at', 'session', 'source', 'question', 'recommendation', 'floor', 'what', 'why', 'jev']) if (r[k]) prev[k] = r[k];
      if (Array.isArray(r.options) && r.options.length) prev.options = r.options;
    }
    // the owner wrote something about it that did not close it (ask-reply.js): the card says so
    if (r.state === 'owner-replied') prev.reply = { at: r.replied_at, text: r.reply };
    byId.set(r.id, prev);
  }
  return [...byId.values()].filter((a) => a.open && a.question).map(({ open, ...a }) => a)
    .sort((x, y) => String(y.at || '').localeCompare(String(x.at || '')));
}

// A row of the ledger that is itself a question: it carries the owner's wording. A resolution, a supersede
// record or a stop id is not a question and must never stand in for one: a question may only be closed by
// another question that really exists (E22: a stop closed the session's questions and named a stop id as the
// replacement, so the question was gone with nothing in its place).
const isAskRow = (r) => !!(r && typeof r === 'object' && !Array.isArray(r) && r.id && typeof r.question === 'string' && r.question.trim());

// ---- the floor is the evidence that the ask passed the gate ----
// Every route into the ledger runs checkAsk (owner-asks.js) before it writes, and only a record that passed
// gets a floor. A record without a valid floor reached the ledger some other way - a hand-written line, an
// older writer, a script that skipped the gate - so it is never shown to the owner (Q231 reached the owner
// exactly that way, 2026-10-25). It is reported to the manager as a defect instead.
export function floorOf(record) {
  const f = String((record && record.floor) || '').trim();
  return FLOORS.includes(f) ? f : null;
}

// A record the owner may see: it has a question and a valid floor, so it passed the gate.
export function showable(record) {
  return !!(record && typeof record.question === 'string' && record.question.trim() && floorOf(record));
}

// The open asks the owner may see, newest first.
export function showableAsks(records) {
  return openAsksFromRecords(records).filter(showable);
}

// The open asks that never passed the gate: never shown to the owner, reported to the manager instead.
export function defectAsks(records) {
  return openAsksFromRecords(records).filter((a) => !showable(a))
    .map((a) => ({ id: a.id, session: a.session || '', at: a.at || '', why: 'no valid floor: this ask never passed the gate (owner-ask.js)' }));
}

// One view of the ledger, for everything that has to see more than the open set: the open asks, the ids that
// are questions, the ids the owner answered, and every superseded ask with the id that replaced it.
// The safety net needs the last part: a dropped question is closed, so the open set cannot show it (E24).
export function ledgerView(records) {
  const askRows = new Map(), answeredIds = new Set(), superseded = [];
  for (const r of records) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) continue;
    if (isAskRow(r)) askRows.set(r.id, { session: String(r.session || ''), question: String(r.question) });
    if (r.state === 'answered') answeredIds.add(r.id);
    if (r.state === 'superseded' && r.by) superseded.push({ id: String(r.id), by: String(r.by), at: String(r.at || '') });
  }
  const open = openAsksFromRecords(records);
  return {
    open, openIds: new Set(open.map((a) => a.id)), askRows, askIds: new Set(askRows.keys()), answeredIds, superseded,
    supersededBy: new Map(superseded.map((s) => [s.id, s.by])),
  };
}

// What a superseded ask means for the owner: the replacement is still open (the older question is still
// waiting), the replacement was answered (the owner answered it, nothing is lost), or the replacement is not a
// question in the ledger (the question was dropped with no replacement: the E22 case).
export function supersededState(s, view) {
  if (view.openIds.has(s.by)) return 'open';
  if (view.answeredIds.has(s.by)) return 'answered';
  return 'dropped';
}

// One open ask per session (round 9, item 5): the newest of a session stands, the older ones are shown no more.
// `asks` is newest first; `supersededBy` maps an ask id to the id that replaced it.
// An older ask is hidden only when its replacement is itself listed: a question whose replacement is missing or
// closed is still waiting for the owner and must stay visible (E22: a stop closed the question and named no
// replacement, so the question was gone from the owner's list with nothing in its place).
export function newestPerSession(asks, supersededBy = new Map()) {
  const listed = new Set(asks.map((a) => a.id));
  const seen = new Set();
  const out = [];
  for (const a of asks) {
    if (!a.session) { out.push(a); continue; }
    if (!seen.has(a.session)) { seen.add(a.session); out.push(a); continue; }   // the newest of the session stands
    const by = supersededBy.get(a.id);
    if (by && listed.has(by)) continue;    // replaced by a question the owner can see
    out.push(a);                            // no visible replacement: the question stays visible
  }
  return out;
}

// A line that holds two appended records on one line (two objects written back to back, no newline between them)
// is split and both objects are recovered, in order. The split is brace-depth and string aware, so a `}` inside a
// quoted value does not cut a record in half. -> { parts, dangling }: the complete objects, and whatever text
// after them does not close into one (a truncated tail, or leading garbage) - content that cannot be recovered.
function splitConcatenated(line) {
  const parts = [];
  let depth = 0, start = -1, end = 0, inStr = false, esc = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; continue; }
    if (c === '{') { if (depth === 0) start = i; depth++; continue; }
    if (c === '}') { depth = Math.max(0, depth - 1); if (depth === 0 && start >= 0) { parts.push(line.slice(start, i + 1)); start = -1; end = i + 1; } }
  }
  return { parts, dangling: line.slice(end).trim() };
}

// Parse the whole ledger text, line by line. -> { records, damaged }.
// `records` are the objects that could be read, in file order. `damaged` describes every line that was not one
// clean JSON record, with its 1-based line number and length only - never its content. A missing, empty or
// unreadable file is handled by the caller (readLedger); this never throws.
export function parseLedgerText(text) {
  const records = [], damaged = [];
  const lines = String(text == null ? '' : text).replace(/^\uFEFF/, '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    let r = null;
    try { r = JSON.parse(line); } catch { r = null; }
    if (r && typeof r === 'object' && !Array.isArray(r)) { records.push(r); continue; }
    // Not one whole record: either two records written back to back on the line, or a truncated fragment.
    const { parts, dangling } = splitConcatenated(line);
    const good = [];
    let lost = dangling ? 1 : 0;
    for (const p of parts) {
      let o = null;
      try { o = JSON.parse(p); } catch { o = null; }
      if (o && typeof o === 'object' && !Array.isArray(o)) good.push(o); else lost++;
    }
    if (good.length) { records.push(...good); damaged.push({ line: i + 1, chars: line.length, recovered: good.length, lost, why: 'concatenated' }); }
    else damaged.push({ line: i + 1, chars: line.length, recovered: 0, lost: Math.max(1, lost), why: 'unparseable' });
  }
  return { records, damaged };
}

// One appendFile per record, serialised per file path (the promise chain, as session-history.js does it): a record
// that the kernel splits across writes can then not interleave with another writer's record in this process.
// Two *processes* writing the same ledger are still only as safe as the filesystem's O_APPEND: cross-process
// serialisation is not guaranteed here, and is not claimed.
const writeChains = new Map();
export function withFileLock(file, fn) {
  const key = resolve(file);
  const prev = writeChains.get(key) || Promise.resolve();
  const run = prev.then(async () => { await mkdir(dirname(file), { recursive: true }); return fn(); });
  const chain = run.then(() => {}, () => {});
  writeChains.set(key, chain);
  // drop the entry once this writer is the last one, so a long-lived process does not keep a chain per file
  chain.then(() => { if (writeChains.get(key) === chain) writeChains.delete(key); });
  return run;
}

export function appendRecord(file, record) {
  return withFileLock(file, () => appendFile(file, JSON.stringify(record) + '\n'));
}

// reportDamage: one line per distinct damage signature, so a polled dashboard does not repeat itself, and never
// the ledger text itself.
const damageSeen = new Map();
export function reportDamage(file, damaged, readError = null) {
  const key = resolve(file);
  const sig = readError ? `err:${readError}` : `${damaged.length}:${damaged.map((d) => `${d.line}x${d.lost}`).join(',')}`;
  if (damageSeen.get(key) === sig) return;
  damageSeen.set(key, sig);
  if (readError) { console.error(`[owner-asks] ledger unreadable (${readError}): ${key} - open asks reported as none`); return; }
  if (!damaged.length) return;
  const where = damaged.map((d) => d.line).join(',');
  const lost = damaged.reduce((n, d) => n + (d.lost || 0), 0);
  console.error(`[owner-asks] ledger damaged: ${damaged.length} unusable line(s) at line ${where}, ${lost} record(s) lost - the file needs repair`);
}

// readLedger: the whole file, damage included. -> { records, damaged, readError }. Never throws: a missing file
// and a read failure both degrade to an empty read, but a read failure is reported as readError so it is not
// mistaken for "no questions are open".
const ledgerTexts = new Map();   // file -> its text cache
export async function readLedger(file) {
  let text;
  try {
    if (!ledgerTexts.has(file)) ledgerTexts.set(file, createTextCache(file));
    text = ledgerTexts.get(file)();
  } catch (e) {
    const code = e && e.code === 'ENOENT' ? null : String((e && e.code) || (e && e.message) || e);
    return { records: [], damaged: [], readError: code };
  }
  const { records, damaged } = parseLedgerText(text);
  return { records, damaged, readError: null };
}

// The open asks plus what was unreadable, for a caller (or a test) that must see the damage.
// -> { asks, defects, damaged, readError }. The damage is logged once per distinct signature.
// `asks` holds only the asks the owner may see: a record with no valid floor never passed the gate, so it is
// a defect (reported to the manager) and never reaches the owner (owner, 2026-10-25).
export async function readOpenAsksReport(file) {
  const { records, damaged, readError } = await readLedger(file);
  reportDamage(file, damaged, readError);
  const view = ledgerView(records);
  const asks = newestPerSession(view.open.filter(showable), view.supersededBy);
  return { asks, defects: defectAsks(records), damaged, readError };
}

export async function readOpenAsks(file) {
  return (await readOpenAsksReport(file)).asks;
}

// openAsks(lines): the open asks of a ledger already split into lines. Damaged lines are skipped, never fatal.
// Only the asks the owner may see: a record with no valid floor is a defect, not a question for the owner.
export function openAsks(lines) {
  const list = Array.isArray(lines) ? lines : String(lines == null ? '' : lines).split('\n');
  return showableAsks(parseLedgerText(list.join('\n')).records);
}

// A refused supersede says so: one line on stderr (ids only, never owner wording) and the caller's report.
const refuse = (report, msg) => {
  console.error(`[owner-asks] ${msg}`);
  if (typeof report === 'function') { try { report(msg); } catch { /* a broken reporter must not break the ledger */ } }
  return [];
};

// A session filed a second question: every older open ask of that session is marked superseded by it (appended to the ledger, never edited).
// -> the superseded ids. A missing ledger is not created.
// The replacement must be a question that exists in the ledger, for the same session: a stop id is not a
// question, so a stop that carries no owner question closes nothing (E22). A missing ledger, an unknown id or
// an id that is not a question closes nothing and is reported.
export async function supersedeOlder(file, session, newId, { now = new Date(), before = null, report = null, match = null } = {}) {
  if (!session || !newId) return [];
  const { records, readError } = await readLedger(file);
  if (readError) return refuse(report, `ledger unreadable (${readError}): nothing superseded`);
  const replacement = records.find((r) => r && typeof r === 'object' && !Array.isArray(r) && r.id === newId);
  if (!replacement) return refuse(report, `${newId} is not in the ledger: nothing superseded`);
  if (!isAskRow(replacement)) return refuse(report, `${newId} is not a question in the ledger: nothing superseded`);
  // a question that never passed the gate (no valid floor) closes nothing: the owner never saw it, so it must
  // not hide a question the owner is still waiting for (owner, 2026-10-25)
  if (!showable(replacement)) return refuse(report, `${newId} never passed the ask gate: nothing superseded`);
  if (String(replacement.session || '').trim() !== String(session).trim()) return refuse(report, `${newId} is a question of another session: nothing superseded`);
  // `before` (ms): only asks written before that moment; an ask with no readable time is left alone
  let older = openAsksFromRecords(records).filter((a) => a.session === session && a.id !== newId && (before == null || Date.parse(a.at) < before) && (!match || match(a)));
  // an owner_fact may be closed on inference: replacing a permission by one would open that door, so both stay
  if (floorOf(replacement) === 'owner_fact') {
    const kept = older.filter((a) => APPROVAL_FLOORS.has(floorOf(a)));
    if (kept.length) refuse(report, `${newId} is an owner_fact question: ${kept.map((a) => a.id).join(', ')} (a permission) stays open`);
    older = older.filter((a) => !kept.includes(a));
  }
  if (!older.length) return [];
  // one appendFile per record: a single write of N lines can be chunked by the kernel, and a chunk boundary inside
  // one write is how a line ends up half-written. One record per write keeps the damage to one record.
  for (const a of older) await appendRecord(file, { at: now.toISOString(), id: a.id, state: 'superseded', by: newId });
  return older.map((a) => a.id);
}

// ---- the ask gate (owner rule 2026-10-20): a question reaches the owner only when it touches the hard floor ----
// The manager files owner questions through scripts/owner-ask.js only; this is the check it runs, so a script call, a
// hand-written ledger line and a test all agree on what counts as a floor question.
// floors a routine change may be filed under by mistake (a unit install, a migration made re-runnable, a permission fix)
const ROUTINE_FLOORS = ['host_units', 'production_migration', 'credentials', 'deleting_data'];
export const FLOORS = ['money', 'credentials', 'customers', 'deleting_data', 'host_units', 'production_migration', 'history_rewrite', 'owner_fact'];
// every floor but owner_fact is a permission: never closed by inference
const APPROVAL_FLOORS = new Set(FLOORS.filter((f) => f !== 'owner_fact'));

// A bare internal identifier in the owner's wording: a session/integration id (int-a1b2c3d4), a commit sha
// (7-40 hex, word-bounded so "added" is not a sha) or an ask reference (Q12). These mean nothing to the owner, so the
// text must explain the thing next to the id ("the integration request int-a1b2c3d4 that stalled") to pass. Kept
// deliberately simple: three patterns, one documented escape (the explanation in the same text).
const BARE_ID_RES = [
  /\bint-[a-z0-9]{8,}\b/i,
  /\b[0-9a-f]{7,40}\b/i,
  /\bQ\d+\b/,
];
export function bareInternalIds(text) {
  const s = String(text || '');
  const hits = [];
  for (const re of BARE_ID_RES) { const m = s.match(re); if (m) hits.push(m[0]); }
  return [...new Set(hits)];
}

// Why the floor applies, per floor: the words that make it a real hard-floor item (AGENTS.md autonomy by default).
const FLOOR_HINT = {
  money: /\b(?:pay|payment|money|bill|invoice|budget|credit card|charge|cost|spend|subscription|refund|funds?)\b/i,
  credentials: /\b(?:credential|secret|password|passphrase|api[_ -]?key|token|key|cert|certificate|login|sudoers?)\b/i,
  customers: /\b(?:customer|client|user account|tenant|subscriber|paying)\b/i,
  deleting_data: /\b(?:delete|deleting|remove|destroy|drop|wipe|purge|erase|prune|truncate|shared data|database|table)\b/i,
  host_units: /\b(?:sudoers?|systemd|units?|service|daemon|crontab|sudo|root|host)\b/i,
  production_migration: /\b(?:migration|migrate|schema change|production database|prod db)\b/i,
  history_rewrite: /\b(?:force[- ]?push|history rewrite|rebase|amend|rewrit|tag|tags|publish|package)\b/i,
  owner_fact: /\b(?:owner|only you|nobody else|you decided|your decision|preference|personal)\b/i,
};

// The risk each floor carries, per floor: what could be lost, exposed or restarted (owner, 2026-10-25). The
// "Why you" line must name one of them: a why that only repeats the floor's name ("it is a credentials
// question") tells the owner nothing about what is at stake, so it is refused.
const FLOOR_RISK = {
  money: /\b(?:pay|paid|paying|payment|spend|spent|spends|charge|charged|bill|billed|billing|invoice|subscription|lapse|lapsed|suspend|suspended|cost|money|funds|refund|price|pricing)\b/i,
  credentials: /\b(?:credential|credentials|secret|secrets|password|passphrase|api[_ -]?key|token|tokens|key|keys|cert|certificate|login|sudoers?|expose|exposed|exposes|leak|leaked|leaks|stolen|revoked|rotated|readable|published)\b/i,
  customers: /\b(?:customer|customers|client|clients|user account|tenant|subscriber|subscribers|paying|data|lost|gone|deleted|affected|visible|exposed|notified|down)\b/i,
  deleting_data: /\b(?:delete|deleting|deleted|remove|removed|destroy|destroyed|drop|dropped|wipe|wiped|purge|purged|erase|erased|prune|pruned|truncate|truncated|shared data|database|db|table|row|rows|record|records|lost|gone|unrecoverable|permanent|permanently)\b/i,
  host_units: /\b(?:sudoers?|systemd|units?|service|services|daemon|crontab|sudo|root|host|restart|restarted|reboot|rebooted|stopped|down|offline|unreachable|removed|disabled)\b/i,
  production_migration: /\b(?:migration|migrate|migrating|schema change|production database|prod db|locked|broken|rolled back|unrecoverable|lost|down)\b/i,
  history_rewrite: /\b(?:force[- ]?push|history rewrite|rewritten|rewriting|rebase|amend|rewrit\w*|tag|tags|publish|published|package|lost|unreachable|irrecoverable)\b/i,
  owner_fact: /\b(?:owner|only you|nobody else|you decided|your decision|preference|personal)\b/i,
};

// A recommended option that changes nothing is not a decision: there is nothing for the owner to answer
// (Q226, 2026-10-25: the recommended option was "keep as is / change nothing"). Such an ask must be decided by
// the manager itself and journaled with `owner-ask.js decide`.
const NOOP_RES = [
  /^(?:change nothing|do nothing|do not change|don't change|nothing changes|no changes?|no-op|status quo|nothing to decide)\b/i,
  /\b(?:keep|leave|stay|remain)\b[^.;|]{0,40}\b(?:as is|as it is|as-is|the same|unchanged|untouched)\b/i,
  /^\s*(?:keep|leave it|leave things|stay)\b\s*[.!]?\s*$/i,
];
// The option text without its number ("1 keep as is" -> "keep as is").
const optionLabel = (o) => String(o || '').replace(/^\s*\d+\s*[.):\-]?\s+/, '').trim();
export function isNoopOption(text) {
  const s = optionLabel(text);
  if (!s) return false;
  return NOOP_RES.some((re) => re.test(s));
}

// The words that name a consequence: what could be lost, exposed, restarted, paid or stopped.
const CONSEQUENCE_RE = /\b(?:could|would|might|may|lose|loses|lost|expose|exposed|exposes|leak|leaked|leaks|restart|restarted|reboot|delete|deleted|deleting|wipe|wiped|remove|removed|paid|pay|spend|spends|spent|charge|charged|bill|billed|suspend|suspended|revoke|revoked|rotate|rotated|publish|published|push|pushed|stop|stopped|down|offline|unreachable|irrecoverable|permanent|permanently|gone|break|breaks|broken|blocked|visible|readable)\b/i;

// A "Why you" that is only a list of technical words ("credentials, production migration, customer data")
// names no risk at all, so the owner cannot tell why the question is his (owner, 2026-10-25). Such a why is
// refused: the line must say in plain words what could be lost, exposed or restarted.
export function isBareTermList(text) {
  const s = String(text || '').trim();
  if (!s) return false;
  const parts = s.split(/[,;/|]|\band\b|\bor\b/i).map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return false;                                  // one phrase is a sentence, not a list
  return parts.every((p) => p.split(/\s+/).length <= 4 && !CONSEQUENCE_RE.test(p));
}

// The recommendation: an option number ("2") or a text that starts with one ("2 - pay it now, because ...").
// The text after the number is the manager's own view, the owner sees it as the recommendation.
export function recommendOf(recommend) {
  const s = String(recommend == null ? '' : recommend).trim();
  if (!s) return { n: null, text: '' };
  const m = /^(\d+)\b/.exec(s);
  if (!m) return { n: null, text: s };
  return { n: Number(m[1]), text: s.slice(m[0].length).replace(/^[\s\-–—:.)]+/, '').trim() };
}

// ---- a value we may already hold is never asked for blind (2026-11-30, Q340) ----
// Q340 asked the owner to type two CI secrets into GitHub because "GitHub never shows them"; our own server settings held
// them, and the session waited about 8 h. An ask that has the owner hand over a secret (any floor) must say where an existing
// copy was searched for and why it cannot be used. Names and places only: a value in either line is refused, never echoed.
// A one-time code is not a stored value: there is no copy to find.
const ONE_TIME_CODE_RE = /\b(?:(?:sms|one[- ]time|verification|2fa|otp|\d[- ]digit)\s+(?:code|password|passcode)s?(?:\s+(?:for|to)\s+(?:the\s+)?(?:log ?in|sign[- ]?in))?|\d\s+digits)\b/gi;
const HANDOVER_RE = /\b(?:add(?:s|ed|ing)?|enter(?:s|ed|ing)?|types?(?!\s+of\b)|pastes?|provid(?:e|es|ed|ing)|suppl(?:y|ies|ied)|giv(?:e|es|en|ing)|fill(?:s|ed)?|input|puts?|send(?:s|ing)?|sets?(?!\s+of\b)|creat(?:e|es)|generat(?:e|es)|shares?|copy|copies|uploads?|saves?|updates?|stores?)\b/gi;
// moving a value we hold: "I copy ..." is the asker describing its own work, not a request to the owner
const OWN_WORK_VERB_RE = /^(?:copy|copies|uploads?|saves?|updates?|stores?)$/i;
// Any "key" is a secret unless it is one of these: a list of secret kinds is never complete (Stripe, OpenAI, signing ... got
// through one), a list of keys that are not secrets errs toward asking for the two lines.
const PLAIN_KEY_BEFORE = '(?:remote|remote[- ]control|ir|infrared|keyboard|arrow|number|digit|colou?r|channel|volume|power|home|back|menu|media|hot|shortcut|function|primary|foreign|unique|sort|cache|config|dictionary|translation|i18n|map|object|json|idempotency)';
const PLAIN_KEY_AFTER = '(?:press(?:es)?|strokes?|events?|bindings?|codes?|frames?|names?|metrics?|points?|findings?|steps?|features?|reasons?|questions?|facts?|results?|items?|things?|differences?|lines?)';
const SECRET_KEY = `(?<!\\b${PLAIN_KEY_BEFORE}[ _-])keys?\\b(?![ -]${PLAIN_KEY_AFTER}\\b)`;
const SECRET_WORDS = `(?:secrets?|passwords?|passphrases?|passcodes?|(?:iphone|ipad|phone|sim|bank(?: card)?)[ -]pins?|tokens?|api[ _-]?keys?|${SECRET_KEY}|credentials?|certificates?|certs?|logins?(?!\\s+page)`
  + '|(?:database|db|webhook|connection)[ _-](?:urls?|strings?)|(?:recovery|seed)[ _-](?:phrases?|codes?)|service[- ]account (?:file|json))';
// a *_URL setting is a secret only where such a URL carries a password or token
const SECRET_NAME = '(?:[A-Z0-9_]*_(?:SECRET|TOKEN|KEY|PASSWORD|PASSPHRASE|PASS|PWD|PIN|PAT|COOKIE|LOGIN|CREDENTIALS?|DSN)S?'
  + '|(?:[A-Z0-9_]*_)?(?:DATABASE|DB|POSTGRES|PG|MYSQL|MONGO|MONGODB|REDIS|AMQP|SMTP|WEBHOOK|CONNECTION)_(?:URL|URI|STRING)S?)';
// Under the credentials floor any "key", "value" or *_URL setting counts too; under another floor only what names a secret
// does (a remote's key or a value in a price list is not one).
function valueWords(secretOnly) {
  const words = secretOnly ? SECRET_WORDS : `(?:${SECRET_WORDS}|keys?|certs?|values?)`;
  const name = secretOnly ? SECRET_NAME : `(?:${SECRET_NAME}|[A-Z0-9_]*_URLS?)`;
  return {
    word: new RegExp(`\\b${words}\\b`, 'i'),
    name: new RegExp(`\\b${name}\\b`),
    // these verbs count only when the secret directly follows ("reply with yes if the token ..." is not a handover),
    // and "drop" only with a place to put it ("drop the token column" deletes)
    direct: new RegExp(`\\b(?:(?:reply|respond|answer)\\s+with|write\\s+(?:down|out)|(drop))\\s+(?:(?:the|your|a|an)\\s+)?`
      + `(?:(?!(?:for|of|about|if|on|in|to|that|whether|and|or)\\b)[\\w-]+\\s+){0,3}?(?:${words}|${name})\\b`
      + `(?!\\s+(?:policy|rule|rotation|screen|page)\\b)`, 'gi'),
    fromOwner: new RegExp(`\\b${words}\\b[^.;|]{0,40}\\bfrom you\\b|\\bneeds?\\s+your\\s+(?:[\\w-]+\\s+){0,3}${words}\\b`
      + `|\\b(?:what(?:'s| is| are)|tell (?:me|us))\\s+(?:the|your)\\s+(?:[\\w-]+\\s+){0,2}${SECRET_WORDS}\\b(?!\\s+(?:policy|rule|file|rotation|screen|page)|\\s+for\\s*(?:[?.|]|$))`, 'i'),
  };
}
// "Text me your Mac password", "read your PIN out to me": telling us a secret needs none of the handover verbs (bug-f4395afe)
const TOLD_RE = new RegExp(`\\b(?:(?:text|message|dm|e-?mail|whats ?app|show|ping|tell|whisper)\\s+(?:me|us)(?:\\s+with)?|dictate(?:\\s+to\\s+(?:me|us))?|whisper|(?:forward|slack|sms|msg|mail)\\s+(?:me|us)|(?:hand|pass)\\s+(?:me|us|over)|read(?:\\s+(?:me|us))?(?:\\s+out)?(?:\\s+to\\s+(?:me|us))?)`
  + `\\s+(?:your|the)\\s+(?:(?!(?:for|of|about|if|on|in|to|that|whether|and|or)\\b)[\\w-]+\\s+){0,3}?(?:${SECRET_WORDS}|pins?)\\b(?!\\s+(?:policy|rule|file|rotation|screen|page))`, 'i');
// the other word orders: "text your Mac password to me", and the secret first, "your password: text it to me"
const NOUN_THEN_US_RE = new RegExp(`\\b(?:text|message|dm|e-?mail|whats ?app|forward|dictate|read|whisper)\\s+(?:your|the)\\s+(?:[\\w-]+\\s+){0,3}?(?:${SECRET_WORDS}|pins?)(?:\\s+(?:out|aloud))?\\s+(?:to|with)\\s+(?:me|us)\\b`, 'i');
const NAMED_SECRET_RE = new RegExp(`\\byour\\s+(?:[\\w-]+\\s+){0,3}?(?:${SECRET_WORDS}|pins?)\\b`, 'i');
const TELL_IT_RE = /\b(?:(?:text|message|dm|e-?mail|whats ?app|forward|dictate|read|whisper|tell)\s+(?:it|them|that)(?:\s+(?:out|aloud))?(?:\s+(?:to|with)\s+(?:me|us)\b|\s*:\s*your\b)|(?:text|message|dm|e-?mail|whats ?app|tell)\s+(?:me|us)\s+(?:it|them|that)\b)/i;
// the other word order: "read your PIN out to me"
const READ_OUT_RE = new RegExp(`\\bread\\s+your\\s+(?:[\\w-]+\\s+){0,3}?(?:${SECRET_WORDS}|pins?)\\s+(?:out|aloud)\\b`, 'i');
const DROP_PLACE_RE = /^\s+(?:in|into|here|to (?:me|us))\b/i;
const ANY_VALUE = valueWords(false), SECRET_VALUE = valueWords(true);
const NOT_THE_OWNER_RE = /(?:\b(?:may|can|should|shall)\s+(?:i|we|a session|an agent|the (?:session|manager))\b[^,;:]{0,40}|\bwe(?:\s+will)?\s+|\b(?:a|the) session(?:\s+(?:would|will|then))?\s+|\byes,\s+(?:and\s+)?|\b(?:controller|dongle|blaster|emitter)\s+(?:(?:now|still)\s+)?|\b(?:do not|don't|never|no need to)\s+)$/i;
// The owner typing their OWN device or account password where their device asks for it hands nothing over: there is no value to
// search for or reuse (2026-11-30: an Xcode install was refused twice for "type your Mac password"). The exemption is closed: it
// applies only when EVERY clause of the whole ask is one listed here. A list of forbidden follow-ups was tried first and "DM it
// over", "Pass it on" and "press Send" walked through it (tester, same day): anything unknown now keeps the refusal.
const OWN_THING = '(?:mac(?:book)?|pc|computer|windows|iphone|ipad|phone|tablet|apple id|apple account|google account|microsoft account)';
const OWN_SIGN_IN = `(?:type|enter)\\s+your\\s+(?:own\\s+)?${OWN_THING}(?:\\s+(?:account|admin|login|user))?(?:\\s+and)?\\s+(?:password|passcode|pin)(?:\\s+yourself)?`
  + '(?:\\s+when\\s+(?:asked|prompted|(?:xcode|the installer|the (?:mac|phone|device)|it)\\s+(?:asks|prompts)(?:\\s+(?:you|for it))?))?'
  + `(?:\\s+on\\s+your\\s+(?:own\\s+)?${OWN_THING})?`;
const APP = '(?:it|xcode(?:\\s+\\d+(?:\\.\\d+)*)?|the (?:installer|app|update))';
const BUTTON = '(?:tvos|ios|watchos|visionos|trust|allow|ok|yes|continue|agree|accept|install|finish|next|done)';
const OWN_CREDENTIAL = `your\\s+(?:own\\s+)?${OWN_THING}\\s+(?:sign-in|login|password|passcode)`;
// whole sentences: how long it takes, why this version, and why it is the owner's
const OWN_STEP_SENTENCE_RE = new RegExp(`^(?:about \\d+ (?:minutes?|hours?)|your mac cannot run the newest xcode without a macos update; xcode \\d+(?:\\.\\d+)* runs as is|it needs ${OWN_CREDENTIAL}(?: and ${OWN_CREDENTIAL})?(?:; agents (?:must not|may not|never|cannot) use (?:either|them|it))?)$`, 'i');
// single clauses: local install steps and plain done / later answers
const OWN_STEP_CLAUSE_RE = new RegExp('^(?:(?:please|then|and|or)\\s+)*(?:' + [
  OWN_SIGN_IN,
  `on your ${OWN_THING}`,
  `(?:open|launch|install|download|update|unlock) (?:${APP}|your ${OWN_THING})(?: from (?:developer\\.apple\\.com(?:/[\\w./-]*)?|the (?:mac )?app store))?(?: with your (?:free )?apple id)?(?: once)?(?: on your ${OWN_THING})?(?: so we can (?:build|test|run) the (?:(?:apple )?tv )?app(?: in the (?:free )?simulator)?)?`,
  '(?:put|move|drag) it (?:in|into|to) (?:the )?applications(?: folder)?',
  'accept the (?:terms|licen[cs]e|agreement)',
  `(?:select|tick|click|tap|choose|press) (?:the )?${BUTTON}(?: to (?:finish|install))?`,
  'wait(?: for it)?(?: to finish)?',
  '(?:\\d\\s*[-.):]?\\s*)?(?:done|later|not now|i installed it|i did it|i will do it later)',
].join('|') + ')$', 'i');
const isOwnSignInOnly = (text) => new RegExp(`\\b${OWN_SIGN_IN}\\b`, 'i').test(text)
  // "reply" is a step only when what to reply is "done": a bare "then reply" could mean "with it"
  && text.replace(/\breply:?\s+(?=done\b)/gi, '').split(/[.?!](?=\s|$)|\||\n| \/ /).map((x) => x.trim()).filter(Boolean).every((sentence) => OWN_STEP_SENTENCE_RE.test(sentence)
    // "your Apple ID and password" is one sign-in: it must not be cut at its "and"
    || sentence.replace(new RegExp(OWN_SIGN_IN, 'gi'), (m) => m.replace(/\s+and\s+/gi, '\u0000'))
      .split(/[,;:]|\s+(?=(?:and|then|or)\s)/i).map((c) => c.replace(/\u0000/g, ' and ').trim()).filter(Boolean)
      .every((c) => OWN_STEP_CLAUSE_RE.test(c)));
export function asksOwnerForValue(text, { secretOnly = false } = {}) {
  const s = String(text || '').replace(ONE_TIME_CODE_RE, 'one-time code');
  if (isOwnSignInOnly(s)) return false;
  const re = secretOnly ? SECRET_VALUE : ANY_VALUE;
  if (re.fromOwner.test(s) || TOLD_RE.test(s) || READ_OUT_RE.test(s) || NOUN_THEN_US_RE.test(s) || (TELL_IT_RE.test(s) && NAMED_SECRET_RE.test(s))) return true;
  for (const m of s.matchAll(re.direct)) {
    const before = s.slice(Math.max(0, m.index - 70), m.index);
    if (NOT_THE_OWNER_RE.test(before) || /\bI(?:\s+will)?\s+$/.test(before)) continue;
    if (!m[1] || DROP_PLACE_RE.test(s.slice(m.index + m[0].length))) return true;
  }
  for (const m of s.matchAll(HANDOVER_RE)) {
    const before = s.slice(Math.max(0, m.index - 70), m.index);
    if (NOT_THE_OWNER_RE.test(before) || (OWN_WORK_VERB_RE.test(m[0]) && /\bI(?:\s+will)?\s+$/.test(before))) continue;
    // the rest of the same sentence or option, so a verb never borrows a noun from the next one (".env" ends nothing);
    // what follows a one-time code ("type the 6 digits, and the login lasts ...") is not what is handed over
    const rest = s.slice(m.index + m[0].length).split(/[.?!](?=\s|$)|[;|\n]|one-time code/)[0].slice(0, 80);
    if (re.word.test(rest) || re.name.test(rest)) return true;
  }
  return false;
}

// What a value looks like: an assignment, a short one written after a setting name, a URL with a password, a known key
// prefix, or a long random string. A plain word after a name ("FAKE_TOKEN: absent") cannot be told from prose.
const AFTER_NAME_RE = /(?:\b[A-Z][A-Z0-9]*_[A-Z0-9_]+|`[^`]+`)\s*(?::|->|\bis\b|\bwas\b|\bequals\b|\bset to\b)\s*["']?([^\s"',;()<>]+)/g;
const isShortValue = (t) => {
  const w = t.replace(/[.:]+$/, '');
  if (w.length < 5 || /[\/\\]|\.(?:env|json|ya?ml|toml|conf|ini|txt|pem|p12)$|^[a-z]+(?:-[a-z0-9]+)+$|^[A-Z0-9_]+$/.test(w)) return false;
  return (/[A-Za-z]/.test(w) && /\d/.test(w)) || /[@#$%^&*]/.test(w);
};
export function looksLikeValue(text) {
  const s = String(text || '');
  if ([...s.matchAll(AFTER_NAME_RE)].some((m) => isShortValue(m[1]))) return true;
  if (/\b[A-Z][A-Z0-9]*_[A-Z0-9_]+=["']?[^\s"',;)<]{4,}/.test(s)) return true;
  if (/:\/\/[^\s/:@]+:[^\s/@]+@/.test(s) || /\b(?:sk-|ghp_|gho_|github_pat_|xox[abp]-|eyJ)[A-Za-z0-9._-]{12,}/.test(s)) return true;
  return (s.match(/[A-Za-z0-9+_=-]{24,}/g) || []).some((t) => /^[0-9a-f]{32,}$/i.test(t) || (/\d/.test(t) && /[a-z]/.test(t) && /[A-Z]/.test(t)));
}

const SETTING_NAME_RE = /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b|`[^`]+`/;
const SEARCH_PLACE_RE = /\.env\b|(?:^|[\s(])~?\/[\w.-]+|\b[\w-]+\.(?:json|ya?ml|toml|conf|ini|txt|pem|p12)\b|\b(?:settings|environment|env file|vault|secret store|secrets list|gh secret list|keychain|password manager|state dir|config)\b/i;
const REUSE_HELP = 'First look for a copy we already hold (our .env files, service settings, the state dir, other stores; compare names, never print a value). '
  + 'A usable copy: use it yourself, no question. None usable: file again with --searched "<setting names> looked for in <places>" '
  + 'and --why-not-reuse "<why no existing copy can be used>" (names and places only, never a value)';
export function checkExistingCopy({ searched, whyNotReuse } = {}) {
  const s = String(searched || '').trim(), r = String(whyNotReuse || '').trim();
  const no = (what) => ({ ok: false, why: `this question asks the owner to add, enter or provide a value, and ${what}. ${REUSE_HELP}` });
  if (looksLikeValue(s) || looksLikeValue(r)) return no('--searched or --why-not-reuse holds what looks like a value (not repeated here)');
  if (!s) return no('--searched is empty: it does not say where an existing copy was searched for');
  if (!SETTING_NAME_RE.test(s)) return no('--searched names no setting (an UPPER_CASE name, or the name in `backticks`)');
  if (!SEARCH_PLACE_RE.test(s)) return no('--searched names no place that was looked in (.env, a file path, settings, a secret store)');
  if (r.split(/\s+/).filter(Boolean).length < 4) return no('--why-not-reuse does not say why the existing copy cannot be used');
  return { ok: true };
}

// checkAsk: the gate. -> { ok: true } | { ok: false, why }. Pure, so the CLI, a test and any future caller share it.
// Requires: a question, a plain "what it is / where / what each option does", the options and a recommendation, a floor
// from FLOORS, and a one-line "why you" in plain words that names the floor's risk. Refuses bare internal ids in the
// owner's wording and a recommendation that changes nothing (owner, 2026-10-25).
export function checkAsk({ question, what, options, recommend, floor, why, searched, whyNotReuse, ifNothing } = {}) {
  const q = String(question || '').trim(), w = String(what || '').trim(), y = String(why || '').trim();
  const opts = Array.isArray(options) ? options.map((o) => String(o).trim()).filter(Boolean) : [];
  if (!q) return { ok: false, why: '--question is empty: write the question in plain words' };
  if (!w) return { ok: false, why: '--what is empty: 2-4 lines saying what it is, where, and what each option does' };
  if (!y) return { ok: false, why: '--why is empty: say why the floor applies to the chosen action' };
  if (!floor) return { ok: false, why: `--floor is required: one of ${FLOORS.join(', ')}` };
  if (!FLOORS.includes(floor)) return { ok: false, why: `--floor must be one of ${FLOORS.join(', ')} (got "${floor}")` };
  if (opts.length < 2) return { ok: false, why: '--options needs at least two options: "1 what it does|2 what it does"' };
  const rec = recommendOf(recommend);
  if (rec.n === null || !Number.isInteger(rec.n) || rec.n < 1 || rec.n > opts.length) {
    return { ok: false, why: `--recommend must be an option number 1-${opts.length} (got "${recommend}")` };
  }
  // a recommendation that changes nothing is not a question for the owner: decide it yourself (owner, 2026-10-25)
  const noopLabel = isNoopOption(opts[rec.n - 1]);
  const noopText = !noopLabel && rec.text ? isNoopOption(rec.text) : false;
  if (noopLabel || noopText) {
    const what = noopLabel ? `"${optionLabel(opts[rec.n - 1])}"` : `the recommendation "${rec.text}"`;
    return { ok: false, why: `the recommended option (${rec.n}) changes nothing (${what}): there is nothing for the owner to decide - decide it yourself and journal it with "owner-ask.js decide"` };
  }
  const ids = [...bareInternalIds(q), ...bareInternalIds(w), ...bareInternalIds(String(ifNothing || ''))];
  if (ids.length) return { ok: false, why: `internal id without an explanation (${ids.join(', ')}): name the thing in plain words, and quote the id only where you explain it` };
  // the routine-change exceptions (owner 2026-10-25 / 2026-10-26): a reviewed unit / timer install, a change that only makes
  // something safer, a permission fix on a settings file are decided and journaled by the manager, whatever floor was named
  if (ROUTINE_FLOORS.includes(floor)) {
    const r = routineChange(`${q} ${w} ${y} ${opts.join(' ')}`);
    if (r.routine) return { ok: false, why: `a routine ${r.kind} change is not a floor item (owner 2026-10-25 / 2026-10-26): decide it yourself and journal it with "owner-ask.js decide" (${r.why})` };
  }
  // the "why you" is one line, in plain words, and it names the risk of this floor (owner, 2026-10-25)
  if (/[\r\n]/.test(y)) return { ok: false, why: '--why must be one line: the "why you" line says in plain words what could be lost, exposed or restarted' };
  if (isBareTermList(y)) return { ok: false, why: '--why is a list of technical terms: say in one plain line what could be lost, exposed or restarted (why it is yours)' };
  if (!FLOOR_RISK[floor].test(y)) return { ok: false, why: `--why does not name the "${floor}" risk: say in one plain line what could be lost, exposed or restarted` };
  if (!FLOOR_HINT[floor].test(`${q} ${w} ${y}`)) return { ok: false, why: `--why does not show why the "${floor}" floor applies: say in one line what makes this a hard-floor item` };
  // whatever floor is named, so another floor is no way around it; the two lines are checked whenever they are given,
  // because they are stored
  if (asksOwnerForValue([q, w, ...opts].join(' | '), { secretOnly: floor !== 'credentials' })) {
    const copy = checkExistingCopy({ searched, whyNotReuse });
    if (!copy.ok) return copy;
  } else if (looksLikeValue(searched) || looksLikeValue(whyNotReuse)) return { ok: false, why: '--searched or --why-not-reuse holds what looks like a value (not repeated here): names and places only' };
  return checkPlainWording({ q, w, y, opts, ifNothing });
}

// Plain words the owner can answer (owner 2026-11-30, the same rule as a session's stop, plain-ask.js). Checked last, so an ask that
// fails an older rule is told that rule first.
// The card shows only the first line of `what` (askSummary), so that line must be a whole sentence that needs nothing around it.
// "This week the invoice is overdue" names its subject; "This is overdue", "This replaces ..." and "It ..." do not.
const POINTS_BACK = /^(?:(?:it|they|also|and|but|so|same|as (?:said|above|below)|see)\b|(?:this|that|these|those)(?!\s+is about (?:the|a|an) (?!same\b))(?:\s+(?:is|are|was|were|has|have|will|would|can|could|may|must|should|replaces?|supersedes?|updates?|adds?|follows?|asks?|concerns?|comes?|means?|needs?|question|ask|one)\b|['’]|[,.:;]))/i;
function firstLineGap(what) {
  const line = what.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';
  if (line.split(/\s+/).length < 4) return 'is too short to say what happened';
  if (!/[.!?]["')\]]*$/.test(line)) return 'is not a whole sentence (it must end on that line)';
  if (POINTS_BACK.test(line)) return 'starts by pointing at something the card does not show';
  return '';
}
function checkPlainWording({ q, w, y, opts, ifNothing }) {
  const gap = firstLineGap(w);
  const refused = (why) => ({ ok: false, why, plain: true });   // counted by scripts/plain-words-count.js
  const idle = String(ifNothing || '').trim();
  if (!idle) return refused('--if-nothing is empty: say in plain words what happens if the owner does not answer');
  const bare = opts.map((o, i) => [i + 1, o.replace(/^\s*\d+\s*[.):-]?\s*/, '').split(/\s+/).filter((x) => /[a-z0-9]/i.test(x)).length]).filter(([, n]) => n < 3).map(([i]) => i);
  if (bare.length) return refused(`option ${bare.join(', ')} does not say what it does: write what happens if the owner picks it`);
  // every line the owner reads, the choices and "why you" too: no code word and no internal id in any of them
  const code = jargonIn([q, w, y, idle, ...opts.map((o) => o.replace(/^\s*\d+\s*[.):-]?\s*/, ''))].join('\n'));
  if (code.length) return refused(`technical words the owner cannot read (${code.slice(0, 6).join(', ')}): say what each thing is, in everyday words`);
  if (gap) return refused(`the first line of --what ${gap}: the owner's card shows only that line, so write one full sentence there that says what happened`);
  return { ok: true };
}

// The ledger id of the next ask: Q<n> after the highest one already in the ledger (the strip's own numbering).
// Read tolerantly: a damaged line must not make the numbering reuse an id that the ledger already holds.
async function nextAskId(file) {
  const { records, readError } = await readLedger(file);
  if (readError) return 'Q1';
  let max = 0;
  for (const r of records) { const m = /^Q(\d+)$/.exec(String(r?.id || '')); if (m) max = Math.max(max, Number(m[1])); }
  return `Q${max + 1}`;
}

// fileAsk: the gate, then one ledger line {at,id,session,question,options,recommendation,floor,what,why,state:"open"}.
// -> { ok: true, id, record } | { ok: false, why } (nothing is written when refused).
// The floor in the line is the evidence that the ask passed the gate: a record without one never reaches the
// owner (owner-asks.js showable()).
export async function fileAsk(file, ask, { now = new Date() } = {}) {
  const check = checkAsk(ask);
  if (!check.ok) {
    // a manager question sent back for its wording is part of the count of the plain-words rule (scripts/plain-words-count.js)
    if (check.plain) await appendFile(join(dirname(file), PLAIN_FILE), JSON.stringify({ at: now.toISOString(), session: String(ask.session || '').trim(), outcome: 'refused', why: check.why.slice(0, 200) }) + '\n').catch(() => {});
    return check;
  }
  // the next id is read and the record written under one lock: two asks in flight at once must not both read the
  // same "next" id and write two records under it, which would drop one of the questions from the open set
  const written = await withFileLock(file, async () => {
    const id = await nextAskId(file);
    const record = {
      at: now.toISOString(), id, session: String(ask.session || '').trim(), question: String(ask.question).trim(),
      options: ask.options.map((o) => String(o).trim()), recommendation: String(ask.recommendation || ask.recommend),
      // the screen shows `what`, so the do-nothing line is its last line
      floor: ask.floor, what: `${String(ask.what).trim()}\nIf you do nothing: ${String(ask.ifNothing).trim()}`, why: String(ask.why).trim(),
      ifNothing: String(ask.ifNothing).trim(), state: 'open',
    };
    if (ask.source) record.source = String(ask.source).trim();   // the manager asks for a session it started (manager-owned.js)
    if (ask.searched) record.searched = String(ask.searched).trim().slice(0, 600);
    if (ask.whyNotReuse) record.whyNotReuse = String(ask.whyNotReuse).trim().slice(0, 600);
    if (ask.jev) record.jev = String(ask.jev).slice(0, 400);
    await appendFile(file, JSON.stringify(record) + '\n');
    return { id, record };
  });
  // A new question closes an older open one of the same session only when it is the same question reworded or the caller
  // names it (ask.supersedes: ids). A different question stays open (owner, 2026-10-26: Q237 had closed Q236). The older
  // ones are closed by this question, never by a stop id (E22). The lock is released before this runs.
  const ids = [].concat(ask.supersedes || []).flatMap((x) => String(x).split(',')).map((x) => x.trim()).filter(Boolean);
  const norm = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const sameQuestion = (a) => norm(a.question) === norm(written.record.question);
  await supersedeOlder(file, written.record.session, written.id, { now, match: (a) => ids.includes(a.id) || sameQuestion(a) });
  return { ok: true, id: written.id, record: written.record };
}

// The "Decided for you" journal record (manager-decisions.jsonl, the file manager.js appendJournal writes and
// decided.js reads): the shape of decide-policy.js menuRecord, so the owner sees one item with what / why / undo.
export function ownerDecisionRecord({ id, session = '', decision, why, undo, at = new Date() } = {}) {
  const ts = at instanceof Date ? at.toISOString() : typeof at === 'number' ? new Date(at).toISOString() : String(at);
  return {
    decision_id: `owner-ask-${id}`, task_id: `manager:${session || 'unknown'}`, kind: 'menu', ts,
    question: decision, chosen: String(decision || '').slice(0, 80), expected_effect: decision, rationale: why,
    evidence: [`decided: ${decision}`, `undo: ${undo}`], actor: { role: 'manager', runtime: null, model: null },
    confidence: 1, policy_ref: 'OWNER_DECISIONS §15', reversible: !!undo, rollback: undo,
    session, source: 'owner-ask', what: decision, undo,
  };
}

// fileDecision: one journal line through the decided mechanism. -> { ok: true, id, record } | { ok: false, why }.
export async function fileDecision(file, { session = '', decision, why, undo, at = new Date(), id = null } = {}) {
  const d = String(decision || '').trim(), y = String(why || '').trim(), u = String(undo || '').trim();
  if (!d) return { ok: false, why: '--decision is empty: say what was decided' };
  if (!y) return { ok: false, why: '--why is empty: give the reason the owner sees' };
  if (!u) return { ok: false, why: '--undo is empty: say how to revert it, one line' };
  const record = ownerDecisionRecord({ id: id || `d${Date.parse(at) || Date.now()}`, session, decision: d, why: y, undo: u, at });
  await appendRecord(file, record);
  return { ok: true, id: record.decision_id, record };
}

// ---- an owner tap closes its ask (owner, 2026-10-31) ----
// The popup types "Owner answer to Q<n> — option <k>: <label>" (public/manager-ask.js answerText) into a session, but
// nothing closed the ledger line: Q245 (answered 10-29) and Q262 (answered 10-31) stayed open until the manager noticed by
// hand, and an open ask folds that session's alerts (ask-fold.js). The send itself now records the answer. Only the exact
// popup wording counts; a relayed "Owner answer to Q21 (relayed by the manager)" is the manager's text, not a tap.
// `by` is whatever the request says: curl with by "owner" closed a money ask (tester, 2026-11-30). Tapped and typed answers close only with
// ownerScreen, the server's own finding that the send came from the dashboard in the owner's browser (server.js fromOwnerUi). Default: no.
const OWNER_ANSWER = /^Owner answer to (Q\d+) [—-] option (\S+?): ([\s\S]*)$/;
export function ownerAnswerOf(text) {
  const m = OWNER_ANSWER.exec(String(text ?? '').trim());
  return m ? { id: m[1], option: m[2], label: m[3].trim().slice(0, 300) } : null;
}

// -> the id it closed, or null (not an owner tap, not the popup wording, or the ask is no longer open).
export async function recordOwnerAnswer(file, { session = '', by = 'owner', ownerScreen = false, text, now = new Date() } = {}) {
  if (by !== 'owner' || ownerScreen !== true) return null;
  const a = ownerAnswerOf(text);
  if (!a) return null;
  return withFileLock(file, async () => {
    const { records } = await readLedger(file);
    if (!openAsksFromRecords(records).some((x) => x.id === a.id)) return null;
    await appendFile(file, JSON.stringify({ at: now.toISOString(), id: a.id, state: 'answered', answer: `option ${a.option}: ${a.label}`, via: 'owner-tap', session: String(session) }) + '\n');
    return a.id;
  });
}

// ---- an answer typed on the session card (manager 2026-11-29) ----
// Q334: the owner typed a bare "1" on the session's card; only the popup wording above closes a line, so the ask stayed open.
// A bare option number closes an ask only when nothing is guessed: the send is the owner's, exactly one open ask belongs to
// that session (filed by it, or by the manager for it: "manager:<s>" / source), the number is one of its options, and the
// session's stop at the send still points at that ask (its text names the Q id, or it is the needs-owner stop the ask was
// filed during; a needs-manager stop shows the session's own options, which may differ from the ask's, so it must name the id). Anything else closes nothing and returns `unmatched` for the manager. -> null | { id, option, label }
// | { unmatched, ids }. `stop`: { status, excerpt, at } of the session at the send (manager.js stallOf), or null.
const BARE_OPTION = /^\s*(?:option\s*)?(\d{1,2})\s*[.)]?\s*$/i;
export async function recordOwnerTyped(file, { session = '', by = 'owner', ownerScreen = false, text, stop = null, now = new Date() } = {}) {
  if (by !== 'owner' || ownerScreen !== true || !session) return null;
  const m = BARE_OPTION.exec(String(text ?? ''));
  if (!m) return null;
  const k = Number(m[1]);
  return withFileLock(file, async () => {
    const { records } = await readLedger(file);
    const mine = openAsksFromRecords(records).filter((a) => a.session === session || a.session === `manager:${session}` || a.source === session);
    if (!mine.length) return null;   // a bare number for the session's own question, not an owner ask
    const ids = mine.map((a) => a.id);
    if (mine.length > 1) return { unmatched: `${mine.length} open asks for this session: which one "${k}" answers is not known`, ids };
    const a = mine[0];
    const opts = Array.isArray(a.options) ? a.options : [];
    if (k < 1 || k > opts.length) return { unmatched: `"${k}" is not one of the ${opts.length} options of ${a.id}`, ids };
    const words = String(stop?.excerpt || '');
    const names = new RegExp(`\\b${a.id}\\b`).test(words);
    const filedDuring = /^needs-owner$/i.test(String(stop?.status || '').trim()) && Number.isFinite(Date.parse(stop?.at)) && Date.parse(a.at) >= Date.parse(stop.at);
    if (!names && !filedDuring) return { unmatched: `the session's stop at the send does not point at ${a.id} (it asked something else since, or no stop is known)`, ids };
    const label = String(opts[k - 1]).trim().slice(0, 300);
    await appendFile(file, JSON.stringify({ at: now.toISOString(), id: a.id, state: 'answered', answer: `option ${k}: ${label}`, via: 'owner-typed', session: String(session) }) + '\n');
    return { id: a.id, option: k, label };
  });
}

// ---- a stopped or archived session asks nothing any more (owner 2026-11-30) ----
// "When we archive or stop a session the need you associated must be removed": its open asks are closed, whether it filed them or
// the manager filed them about it ("manager:<s>" / source). The record says why and approves nothing. -> [{ id, floor }]
export async function closeAsksOfStopped(file, session, { how = 'stopped', now = new Date() } = {}) {
  if (!session) return [];
  return withFileLock(file, async () => {
    const { records } = await readLedger(file);
    const out = [];
    for (const a of openAsksFromRecords(records)) {
      if (a.session !== session && a.session !== `manager:${session}` && a.source !== session) continue;
      await appendFile(file, JSON.stringify({ at: now.toISOString(), id: a.id, state: 'resolved', via: `session-${how}`, session, reason: `session ${session} was ${how}: not answered, nothing approved` }) + '\n');
      out.push({ id: a.id, floor: floorOf(a) });
    }
    return out;
  });
}

// ---- stale asks (owner, 2026-10-31) ----
// Q245 and Q246 stayed "open" for 4 days while the world moved on (the login was done, the routes were moved back). An open
// ask older than `hours` is listed for the manager's sweep to re-verify: still true -> keep or narrow (--supersedes), gone ->
// manager-ask --resolve with the evidence. -> [{ id, session, ageH, question }], oldest first.
export const STALE_ASK_HOURS = 48;
export function staleAsks(records, { now = Date.now(), hours = STALE_ASK_HOURS } = {}) {
  const t = now instanceof Date ? now.getTime() : now;
  return openAsksFromRecords(records).filter(showable)
    .map((a) => ({ id: a.id, session: a.session || '-', ageH: Math.floor((t - Date.parse(a.at)) / 3600_000), question: a.question }))
    .filter((a) => Number.isFinite(a.ageH) && a.ageH >= hours)
    .sort((x, y) => y.ageH - x.ageH);
}

// ---- a session that moved past its ask closes it (bug-71b3ff6a, 2026-11-22) ----
// The owner answers in the session pane and nothing told the ledger: four asks stayed "waiting for you" for 3+ hours after the
// sessions had built, merged and closed. The stop record already carries the turn's STATUS word, so a later turn whose STATUS
// is done / running / waiting (not needs-owner, needs-manager, blocked, failed) proves the session is no longer waiting on the
// owner: its open asks, written before that turn, are resolved with the reason. A `waiting` that names the ask id (or says it
// waits for the owner) is the ask itself, so it keeps the ask open.
const MOVED_ON = /^(?:done|ok|complete|completed|finished|running|waiting|merged)$/i;   // `merged`: the session's integration request reached the target (integration-notify onMerged)
// A permission (every floor but owner_fact: money, credentials, publishing, deletion, host units, ...) is given in words, never
// inferred: Q335 (a driver restart on the owner's PC, 2026-11-29) was closed because the Mac session's next turn said
// `running`. Such an ask stays open, gets one `moved-on-unconfirmed` line, and onHeld tells the manager to check it.
export async function resolveMovedOn(file, session, { status = '', text = '', now = new Date(), minAgeMs = 30_000, onHeld = () => {} } = {}) {
  if (!session || !MOVED_ON.test(String(status).trim())) return [];
  const t = now instanceof Date ? now.getTime() : Number(now);
  return withFileLock(file, async () => {
    const { records } = await readLedger(file);
    const out = [];
    for (const a of openAsksFromRecords(records)) {
      if (a.session !== session) continue;
      const at = Date.parse(a.at);
      if (!Number.isFinite(at) || t - at < minAgeMs) continue;   // the turn that raised the ask is not a later turn
      if (/^waiting$/i.test(String(status).trim()) && (String(text).includes(a.id) || /\b(?:owner|answer|jev)\b/i.test(String(text)))) continue;
      if (APPROVAL_FLOORS.has(floorOf(a))) {
        if (records.some((r) => r && r.id === a.id && r.state === 'moved-on-unconfirmed')) continue;   // told once
        const reason = `session ${session} moved on (${String(status).toLowerCase()}) without an owner answer on record: a ${floorOf(a)} ask is never closed by inference`;
        await appendFile(file, JSON.stringify({ at: new Date(t).toISOString(), id: a.id, state: 'moved-on-unconfirmed', session, reason }) + '\n');
        try { onHeld({ id: a.id, session, floor: floorOf(a), status: String(status).toLowerCase(), reason }); } catch {}
        continue;
      }
      await appendFile(file, JSON.stringify({ at: new Date(t).toISOString(), id: a.id, state: 'resolved', via: 'session-moved-on', session,
        reason: /^merged$/i.test(status) ? `session ${session} acted on it: its branch ${String(text).slice(0, 80) || '?'} was merged` : `session ${session} moved past it: a later turn's STATUS is ${String(status).toLowerCase()}` }) + '\n');
      out.push(a.id);
    }
    return out;
  });
}
