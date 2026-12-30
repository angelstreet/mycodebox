// Cloud sessions as dashboard cards (owner 2026-12-01: "see all in our codebox app, not be redirected"; docs/CLOUD.md).
// A cloud session runs on an Anthropic VM: there is no tmux pane, and the account cannot attach a terminal to it. So, like a Mac
// session, it gets a reader-only card: the list and the conversation are read from the sessions API with each account's own token
// (GET only, in memory: never logged, stored or refreshed), and a message goes through the Claude program (`claude -p --cloud <id>`,
// text on stdin). These rows go to the page only (/ws/status, /api/sessions?cloud=1): never into the poll's status, so no check,
// queue or manager rule can act on one.
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join, posix } from 'node:path';
import { homedir } from 'node:os';
import { readToken } from './archive-sync.js';
import { renderConversation, lastReplyOf } from './conversation.js';
import { readCloudSessions } from './cloud-sessions.js';
import { envFor } from './claude-accounts.js';
import { titleSlug } from './remote-stops.js';
import { managerSilent, silentReason, statusOfText } from './manager-silent.js';
import { messagesOf, chipUsageOf, totalsOf, withShares } from './session-usage.js';
import { createCloudFiles, safeCloudPath } from './cloud-files.js';

export const PREFIX = 'cloud:';
export const HIDDEN_FILE = 'cloud-hidden.json';
const BASE = 'https://api.anthropic.com/v1/code/sessions';
const ID_RE = /^cse_[A-Za-z0-9]{10,64}$/;
const SCAN_AGE_MS = 6 * 3600e3, SCAN_MAX = 3;   // a cloud session's last STATUS is read for the ones that moved in the last 6 h, three per refresh
const USAGE_MS = 30e3, USAGE_MAX = 3;   // token figures: a moving session is read again at most every 30 s, three sessions per refresh
const DAYS = 7, LIST_MS = 8000, CONVO_MS = 6000, PAGES = 30, SEND_MS = 120e3, SENT_HOLD_MS = 20e3;

export const urlOf = (id) => `https://claude.ai/code/${id.replace(/^cse_/, 'session_')}`;

export function stateOfItem(x) {
  if (x.worker_status === 'running') return 'working';
  if (x.worker_status === 'requires_action' || x.status_bucket === 'blocked' || x.requires_action_details_list?.length) return 'waiting';
  if (x.status_bucket === 'working') return 'working';
  return x.status_bucket === 'completed' ? 'done' : 'idle';
}

// A card that reads "needs you" never shows `STATUS: done` (owner 2026-12-17). The cloud agent wrote done while claude.ai holds the session
// for the owner (a migration to apply), and no harness check can push a cloud session back: the last done line is served as needs-owner.
const DONE_LINE = /^([ \t]*(?:[●⏺•-][ \t]*)?(?:\*\*)?STATUS:(?:\*\*)?[ \t]*(?:\*\*)?)done(?![A-Za-z-])/gim;
export function needsOwnerText(text) {
  const last = [...String(text).matchAll(DONE_LINE)].pop();
  if (!last) return String(text);
  return `${text.slice(0, last.index)}${last[1]}needs-owner${text.slice(last.index + last[0].length)}`;
}

const str = (v, n = 300) => (typeof v === 'string' && v ? v.slice(0, n) : null);

// cloud-attach.js decodes incoming pictures (including PDF pages) into /tmp on the VM. These are inputs,
// not assistant output: rendering a Read call or an echoed path must never ask the session to send them back.
function incomingPicturePaths(records) {
  const paths = new Set();
  for (const r of records) {
    if (r?.type !== 'user' || r.isSidechain || r.isMeta) continue;
    const content = r.message?.content;
    const text = typeof content === 'string' ? content : Array.isArray(content)
      ? content.filter((b) => b.type === 'text').map((b) => b.text || '').join('\n') : '';
    if (!/^----- attached picture:/m.test(text)) continue;
    for (const m of text.matchAll(/\bbase64 -d > (\/tmp\/[A-Za-z0-9._-]+\.(?:webp|jpg))(?=\s|$)/g)) paths.add(m[1]);
  }
  return paths;
}

// The prompt a cloud session waits on (a permission or an AskUserQuestion), from `external_metadata.pending_actions`. There is no terminal
// to show it (owner 2026-12-19: "I cannot see the interactive action, I am blocked"), so the card draws it and answers it (answer() below).
// `input` stays on the server: an allow sends it back unchanged; the page gets `fields` (short text) and the questions.
const REQ_RE = /^[A-Za-z0-9_-]{1,100}$/;
const shortValue = (v) => { const t = typeof v === 'string' ? v : JSON.stringify(v); return String(t ?? '').slice(0, 400); };
export function pendingOf(meta) {
  const list = Array.isArray(meta?.pending_actions) ? meta.pending_actions : meta?.pending_action ? [meta.pending_action] : [];
  return list.filter((a) => a && REQ_RE.test(String(a.request_id || ''))).slice(0, 5).map((a) => {
    const input = a.input && typeof a.input === 'object' ? a.input : {};
    const ask = a.tool_name === 'AskUserQuestion' && Array.isArray(input.questions);
    const questions = ask ? input.questions.slice(0, 6).map((q) => ({
      question: str(q?.question, 500) || '', header: str(q?.header, 40), multi: q?.multiSelect === true,
      options: (Array.isArray(q?.options) ? q.options : []).slice(0, 8).map((o) => ({ label: str(o?.label, 120) || '', description: str(o?.description, 300) })),
    })) : null;
    return {
      requestId: a.request_id, tool: str(a.tool_name, 120) || 'tool', display: str(a.display_tool_name, 120), server: str(a.mcp_server?.name, 80),
      description: str(a.action_description, 500), fields: ask ? [] : Object.entries(input).slice(0, 12).map(([k, v]) => [k.slice(0, 60), shortValue(v)]),
      questions, input,
    };
  });
}
// The reply a can_use_tool prompt takes (the Agent SDK's permission result): allow with the input (and the AskUserQuestion answers), or deny.
export function controlResponse(p, { behavior, answers } = {}) {
  const response = behavior === 'allow'
    ? { behavior: 'allow', updatedInput: p.questions ? { ...p.input, answers } : p.input }
    : { behavior: 'deny', message: 'The owner denied this from the codebox dashboard.' };
  return { event_type: 'control_response', payload: { type: 'control_response', response: { subtype: 'success', request_id: p.requestId, response } } };
}

// One API item -> what a card needs, or null (not a cloud VM session, archived, or older than the window).
export function parseItem(x, now = Date.now()) {
  if (!x || !ID_RE.test(String(x.id || '')) || x.environment_kind !== 'anthropic_cloud' || x.status === 'archived') return null;
  const at = Date.parse(x.last_event_at || x.updated_at || x.created_at) || 0;
  if (now - at > DAYS * 864e5) return null;
  const meta = x.external_metadata || {}, source = x.config?.sources?.[0] || {};
  const used = meta.context_usage?.used_tokens, max = meta.context_usage?.max_tokens;
  return {
    id: x.id, title: str(x.title, 120) || '', state: stateOfItem(x), at, createdAt: Date.parse(x.created_at) || at,
    model: str(x.config?.model, 60), repo: str(String(source.url || '').replace(/\.git$/, '').split('/').pop(), 80), sourceUrl: str(source.url, 300), label: null,
    branch: str(Object.values(meta.current_branches || {})[0], 120) || str(source.revision, 120),
    contextLeft: Number.isFinite(used) && max > 0 ? Math.max(0, Math.round(100 - (used / max) * 100)) : null,
    contextMax: Number.isFinite(max) && max > 0 ? max : null,
    line: str(x.status_line), needs: str(meta.post_turn_summary?.needs_action), pending: pendingOf(meta),
  };
}

// The Claude program sends the message: it signs in itself (and renews its own login). The text goes on stdin, so it is never an option.
export function sendWithCli({ id, text, account, bin = process.env.CLAUDE_BIN || join(homedir(), '.local', 'bin', 'claude'), spawnImpl = spawn, timeoutMs = SEND_MS }) {
  const env = envFor(account);
  delete env.ANTHROPIC_API_KEY; delete env.ANTHROPIC_AUTH_TOKEN;   // an API key cannot reach a cloud session
  return new Promise((resolve, reject) => {
    const child = spawnImpl(bin, ['-p', '--cloud', id.replace(/^cse_/, 'session_')], { env, cwd: homedir(), stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    const take = (d) => { out = (out + d).slice(-4000); };
    child.stdout.on('data', take); child.stderr.on('data', take);
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('the cloud did not confirm the message in time: check the conversation before sending it again')); }, timeoutMs);
    child.on('error', (e) => { clearTimeout(timer); reject(new Error(`claude did not start: ${e.message}`)); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0 && /Sent to cloud session/.test(out)) return resolve();
      reject(new Error(out.trim().split('\n').filter(Boolean).pop()?.slice(0, 200) || `claude exited with ${code}`));
    });
    child.stdin.on('error', () => {});
    child.stdin.end(text);
  });
}

export function createCloudRemote({ stateDir, accounts, fetchImpl = fetch, send = sendWithCli, token = readToken, now = Date.now, log = console.error, onNeedsManager = () => {}, onDone = () => {} }) {
  const files = createCloudFiles({ stateDir });
  const fileAuth = (i) => ({ bearer: token(i.account.configDir, now()), fetchImpl });
  let items = new Map();         // name -> item (+ account)
  let listAt = 0, listing = null;
  const perAccount = new Map();  // account id -> last good items: a failed or signed-out account keeps its cards
  const names = new Map();       // cse id -> card name, fixed once given
  const convos = new Map();      // cse id -> { key, at, jsonl, text, busy }
  const sends = new Map();       // cse id -> promise chain, so two messages arrive in order
  const sent = new Map();        // cse id -> ms of the last message from here
  let hidden = null;
  const hiddenIds = () => { if (!hidden) { try { hidden = new Set(JSON.parse(readFileSync(join(stateDir, HIDDEN_FILE), 'utf8'))); } catch { hidden = new Set(); } } return hidden; };

  async function get(account, path, body) {
    const t = token(account.configDir, now());
    if (!t) throw new Error('no current login');
    const r = await fetchImpl(`${BASE}${path}`, { headers: { Authorization: `Bearer ${t}`, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(15000),
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  }

  // cloud:<label>: the label cloud-start logged for the session, else its title; a second one with the same words gets the id's tail.
  function nameFor(item, labels) {
    let n = names.get(item.id);
    if (n) return n;
    const base = PREFIX + (titleSlug(labels.get(item.id)?.label || item.title).slice(0, 40) || item.id.slice(-8).toLowerCase());
    const taken = new Set(names.values());
    n = taken.has(base) ? `${base}-${item.id.slice(-6).toLowerCase()}` : base;
    names.set(item.id, n);
    return n;
  }

  async function list() {
    const t = now();
    await Promise.all(accounts().map(async (a) => {
      try { perAccount.set(a.id, { account: a, rows: ((await get(a, '?limit=100')).data || []).map((x) => parseItem(x, t)).filter(Boolean) }); }
      catch (e) { if (e.message !== 'no current login') log(`[cloud] list ${a.id}: ${String(e.message).slice(0, 120)}`); }
    }));
    const labels = new Map(readCloudSessions(stateDir, { limit: 500 }).map((c) => [String(c.id).replace(/^session_/, 'cse_'), c]));
    const found = new Map();
    for (const { account, rows } of perAccount.values()) for (const r of rows) if (!found.has(r.id) && !hiddenIds().has(r.id)) found.set(r.id, { ...r, account, label: labels.get(r.id)?.label || null, pushBranch: labels.get(r.id)?.branch || null });
    const next = new Map();
    for (const item of [...found.values()].sort((a, b) => a.createdAt - b.createdAt)) next.set(nameFor(item, labels), item);   // oldest first: it keeps the plain name
    items = next;
  }

  // Fetches at most every LIST_MS, and only when someone asks: nothing polls while no page is open.
  function refresh({ force = false } = {}) {
    if (listing) return listing;
    if (!force && now() - listAt < LIST_MS) return Promise.resolve();
    listing = list().catch((e) => log(`[cloud] list: ${e.message}`)).finally(() => { listAt = now(); listing = null; });
    listing.then(scan).then(scanUsage).catch((e) => log(`[cloud] scan: ${e.message}`));   // not awaited: the cards show first
    return listing;
  }

  // A cloud card has no pane, so no harness check reads its stop. Its last STATUS line is read here, once per new event: a `needs-manager` one
  // raises the manager's item (the same feed event a local session raises) and rows() carries it as the card's stop (manager-silent.js).
  // A `done` one (not held for the owner: that reads needs-owner on the card) asks codebox to file its integration request (cloud-ship.js).
  const statusSeen = new Map();   // cse id -> { at, text, running, done }: the needs-manager text and the running / done line of the event `at`
  const told = new Map();         // cse id -> the `at` already raised for needs-manager
  const toldDone = new Map();     // cse id -> the `at` already handed off to cloud-ship
  let scanning = false;
  async function scan() {
    if (scanning) return;
    scanning = true;
    try {
      let fetched = 0;
      for (const [name, i] of items) {
        if (i.state === 'working' || now() - i.at > SCAN_AGE_MS) continue;
        let s = statusSeen.get(i.id);
        if (!s || s.at !== i.at) {
          if (fetched >= SCAN_MAX) continue;
          fetched++;
          let line = null;
          try { line = statusOfText(lastReplyOf((await records(name)).jsonl)); } catch (e) { log(`[cloud] status ${name}: ${String(e.message).slice(0, 100)}`); continue; }
          statusSeen.set(i.id, s = { at: i.at, text: line?.kind === 'needs-manager' ? line.text : null, running: line?.kind === 'running', done: line?.kind === 'done' });
        }
        if (s.text && told.get(i.id) !== i.at) {
          told.set(i.id, i.at);
          try { onNeedsManager({ session: name, id: i.id, at: i.at, text: s.text }); } catch (e) { log(`[cloud] needs-manager item: ${e.message}`); }
        }
        // A session claude.ai holds for the owner (state waiting: the card reads needs-owner, the reply is served rewritten) is not ended:
        // no hand-off until it finishes. `s.at` must still be this event; the record reader is cached per `at`.
        if (s.done && s.at === i.at && stateNow(i) !== 'waiting' && toldDone.get(i.id) !== i.at) {
          toldDone.set(i.id, i.at);
          try {
            const p = onDone({ session: name, id: i.id, at: i.at, repo: i.repo, sourceUrl: i.sourceUrl, pushBranch: i.pushBranch, branch: i.branch, label: i.label, title: i.title });
            if (p && typeof p.catch === 'function') p.catch((e) => log(`[cloud] done hand-off: ${String(e?.message || e).slice(0, 120)}`));
          } catch (e) { log(`[cloud] done hand-off: ${e.message}`); }
        }
      }
    } finally { scanning = false; }
  }
  // Token figures. The usage tailer reads conversation files, and a cloud session has none on this machine: its messages carry the
  // same usage numbers, so they are counted here, once per new event. Only the numbers are kept, not the conversation.
  const usages = new Map();   // cse id -> { at: the event counted, triedAt, msgs, chip, chipDay }
  function countUsage(id, at, records) { usages.set(id, { at, triedAt: now(), msgs: messagesOf(records), chip: null, chipDay: null }); }
  let counting = false;
  async function scanUsage() {
    if (counting) return;
    counting = true;
    try {
      const due = [...items.values()].filter((i) => { const u = usages.get(i.id); return !u || (u.at !== i.at && now() - u.triedAt >= USAGE_MS); });
      for (const i of due.sort((a, b) => b.at - a.at).slice(0, USAGE_MAX)) {
        try { countUsage(i.id, i.at, await fetchRecords(i)); }
        catch (e) {   // the last good figures stay; tried again after USAGE_MS
          usages.set(i.id, { msgs: new Map(), chip: null, chipDay: null, ...usages.get(i.id), at: null, triedAt: now() });
          log(`[cloud] usage ${i.id}: ${String(e.message).slice(0, 100)}`);
        }
      }
    } finally { counting = false; }
  }
  function chipOf(i) {
    const u = usages.get(i.id);
    if (!u) return null;
    const day = Math.floor(now() / 864e5);
    if (u.chipDay !== day) { u.chip = chipUsageOf(u.msgs, now()); u.chipDay = day; }   // "today" moves at midnight UTC
    return u.chip;
  }

  // the card's stop when its last STATUS asks the manager: hidden from the owner until the manager has been silent for 5 minutes
  function stopOf(i) {
    const s = statusSeen.get(i.id);
    if (!s || !s.text || s.at !== i.at || i.state === 'working') return null;
    const silent = managerSilent({ stopAt: i.at, now: now(), answeredAt: sent.get(i.id) || 0 });
    return { id: `cloud:${i.id}:${i.at}`, case: 'needs_manager', status: 'needs-manager', question: silent ? silentReason(s.text) : s.text, at: new Date(i.at).toISOString(),
      escalated: true, escalatedTo: silent ? 'owner' : 'manager', ...(silent ? { managerSilent: true } : {}) };
  }

  const stateNow = (item) => (now() - (sent.get(item.id) || 0) < SENT_HOLD_MS && item.at < (sent.get(item.id) || 0) ? 'working' : item.state);

  // The same fields as a tmux or Mac row, so every page control reads them.
  function rows() {
    const out = {};
    for (const [name, i] of items) {
      const raw = stateNow(i), seen = statusSeen.get(i.id), sentAt = sent.get(i.id) || null;
      // A cloud session whose last STATUS says running is working (green), not grey idle: its worker_status reads idle / review_ready after the turn.
      const state = (raw === 'idle' || raw === 'done') && seen?.running && seen.at === i.at ? 'working' : raw;
      out[name] = {
        state, agent: 'claude', agentCmd: 'claude', waitReason: state === 'waiting' ? i.needs || i.line : null, stall: stopOf(i), triage: null, auto: null, handoffs: [],
        lastActivitySec: Math.max(0, Math.round((now() - i.at) / 1000)), lastActivity: i.at, lastSendAt: sentAt, lastSendAck: sentAt, workingSinceMs: null, doneAt: state === 'done' ? i.at : null,
        activity: null, lastMessage: i.line, lastTurn: null, replyHash: String(i.at),   // a new event -> the reader loads again
        cwd: null, repo: i.repo, branch: i.branch, dirty: null, project: i.repo, github: false, worktree: null, contextLeft: i.contextLeft, model: i.model, usage: chipOf(i),
        lease: null, deployWait: null, cols: 0, rows: 0, attached: false, windows: 0, cmd: 'claude', priority: 'P2', paused: false, held: null, ready: null,
        cloud: { id: i.id, url: urlOf(i.id), account: i.account.id, title: i.title,
          pending: state === 'waiting' ? (i.pending || []).map(({ input, ...shown }) => shown) : [] },
      };
    }
    return out;
  }

  const owns = (name) => String(name).startsWith(PREFIX);
  async function need(name) {
    if (!items.has(name)) await refresh({ force: true });
    const i = items.get(name);
    if (!i) throw Object.assign(new Error('no such cloud session'), { status: 404 });
    return i;
  }

  async function fetchRecords(i) {
    const out = [];
    let cursor = '';
    for (let n = 0; n < PAGES; n++) {
      const j = await get(i.account, `/${i.id}/teleport-events?limit=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      for (const e of j.data || []) if (e?.payload) out.push(e.payload);
      if (!(cursor = j.next_cursor)) break;
    }
    return out;
  }

  // The conversation's records (the same JSONL a local session writes), read again only when the session has a new event.
  async function records(name) {
    const i = await need(name);
    let c = convos.get(i.id);
    if (!c) convos.set(i.id, c = { key: null, at: 0, jsonl: null, text: '', busy: null });
    const key = `${i.at}|${sent.get(i.id) || 0}`;
    const live = stateNow(i) === 'working';
    if (c.jsonl !== null && c.key === key && !(live && now() - c.at > CONVO_MS)) return c;
    if (!c.busy) {
      c.busy = (async () => {
        const records = await fetchRecords(i);
        countUsage(i.id, i.at, records);
        c.incomingPictures = incomingPicturePaths(records);
        c.jsonl = records.map((r) => JSON.stringify(r)).join('\n'); c.text = renderConversation(c.jsonl); c.key = key; c.at = now(); c.records = records;
        c.copies = files.sync(i.id, records, fileAuth(i)).catch(() => { log('[cloud] shared files could not be stored'); });
      })().finally(() => { c.busy = null; });
    }
    try { await c.busy; } catch (e) { if (c.jsonl === null) throw e; log(`[cloud] conversation: ${String(e.message).slice(0, 120)}`); }   // keep the last good text
    return c;
  }

  // Only when the reply of the current turn ended done: an older turn's line stays as written (a permission prompt mid-turn).
  async function served(name, pick) {
    const c = await records(name), text = pick(c), i = items.get(name);
    return i && stateNow(i) === 'waiting' && statusOfText(lastReplyOf(c.jsonl))?.kind === 'done' ? needsOwnerText(text) : text;
  }

  // Enforcement (owner 2026-12-13): opening a file the session linked but never shared asks the session, once per file, to share it.
  // Fire and forget: the reply comes later, so the reader says so instead of waiting on the cloud.
  const asked = new Set();
  function askToShare(i, path, base, incoming) {
    const full = path.startsWith('/') ? path : base.startsWith('/') ? posix.resolve(base, path) : path;
    if ([...incoming].some((p) => p === full || (!full.startsWith('/') && p.endsWith('/' + full.replace(/^\.\//, ''))))) {
      return { status: 404, error: 'This is an uploaded input picture, not a shared output. No share request was sent to the cloud session.' };
    }
    if (full.length > 500 || /[`]/.test(full) || !safeCloudPath(full.startsWith('/') ? full : '/' + full)) return null;   // never ask for a hidden or secret-looking file
    const key = `${i.id}|${full}`;
    if (!asked.has(key)) {
      asked.add(key);
      const text = `Codebox shows only files you share. Send ${full} with SendUserFile now (an HTML page with its CSS, scripts and images), then share every file you link the same way.`;
      const run = (sends.get(i.id) || Promise.resolve()).catch(() => {}).then(() => send({ id: i.id, text, account: i.account }));
      sends.set(i.id, run);
      run.then(() => { sent.set(i.id, now()); listAt = 0; }, (e) => { asked.delete(key); log(`[cloud] share request failed: ${String(e.message).slice(0, 120)}`); });
    }
    return { status: 404, error: 'This file was not shared yet. Codebox asked the cloud session to send it: reopen it once the session replies.' };
  }

  return {
    owns, refresh, rows, records,
    async file(name, path, { text = false, base = '' } = {}) {
      const i = await need(name), c = await records(name);
      await c.copies;
      await files.sync(i.id, c.records || [], fileAuth(i));
      const r = text ? files.readText(i.id, path, base) : files.resolveFile(i.id, path, base);
      return r.status === 404 ? askToShare(i, path, base, c.incomingPictures) || r : r;
    },
    names: () => [...items.keys()],
    // The card a lane request `--mac cloud-<label>` belongs to: the label cloud-start logged, else the branch word (cloud-ship.js cloudLabelOf).
    async nameOfLabel(label) {
      await refresh({ force: true });
      for (const [name, i] of items) if (i.label ? i.label === label : i.branch === `claude/${label}`) return name;
      return null;
    },
    // the usage line under the dock input, the shape session-usage.js gives a local session; null before the first reply
    async usage(name) {
      const i = await need(name);
      await records(name);
      const t = totalsOf([usages.get(i.id)?.msgs || new Map()]);
      return t.total.tokens ? withShares('claude', t.used, t.used <= i.contextMax ? i.contextMax : null, t.total, t.subagents) : null;
    },
    async transcript(name, maxChars = 0) {
      const text = await served(name, (c) => c.text);
      if (!maxChars || text.length <= maxChars) return { text, partial: false };
      const cut = text.slice(-maxChars);
      return { text: cut.slice(cut.indexOf('\n') + 1), partial: true };
    },
    async lastReply(name) { return served(name, (c) => lastReplyOf(c.jsonl)); },
    async send(name, text) {
      const i = await need(name);
      const run = (sends.get(i.id) || Promise.resolve()).catch(() => {}).then(() => send({ id: i.id, text, account: i.account }));
      sends.set(i.id, run);
      try { await run; } catch (e) { throw Object.assign(new Error(`cloud send failed: ${e.message}`), { status: 502 }); }
      sent.set(i.id, now());
      listAt = 0;
    },
    // The owner's answer to the prompt the session waits on (pendingOf): one control_response event, the same a claude.ai client posts.
    // Only a request the session still lists is answered; the card leaves it at once, the next list shows what the session does.
    async answer(name, { requestId, behavior, answers } = {}) {
      const i = await need(name);
      const p = (i.pending || []).find((x) => x.requestId === requestId);
      if (!p) throw Object.assign(new Error('this prompt is no longer open: it was answered or the session moved on'), { status: 409 });
      if (behavior !== 'allow' && behavior !== 'deny') throw Object.assign(new Error('behavior must be allow or deny'), { status: 400 });
      let picked;
      if (behavior === 'allow' && p.questions) {
        picked = {};
        for (const q of p.questions) {
          const a = answers && typeof answers === 'object' ? answers[q.question] : null;
          const whole = String(a ?? ''), known = (l) => q.options.some((o) => o.label === l);
          const labels = known(whole) ? [whole] : q.multi ? whole.split(', ').filter(known) : [];   // a label may itself hold a comma
          if (!labels.length || (!q.multi && labels.length > 1)) throw Object.assign(new Error(`pick an answer for: ${q.question.slice(0, 80)}`), { status: 400 });
          picked[q.question] = labels.join(', ');
        }
      }
      try { await get(i.account, `/${i.id}/events`, { events: [controlResponse(p, { behavior, answers: picked })] }); }
      catch (e) { throw Object.assign(new Error(`cloud answer failed: ${e.message}`), { status: 502 }); }
      i.pending = i.pending.filter((x) => x !== p);
      sent.set(i.id, now());
      listAt = 0;
      return { tool: p.tool, behavior };
    },
    // Off the dashboard only: the session and its conversation stay on the Claude account.
    async hide(name) {
      const i = await need(name);
      hiddenIds().add(i.id);
      const file = join(stateDir, HIDDEN_FILE);
      writeFileSync(`${file}.tmp`, JSON.stringify([...hidden].slice(-500)));
      renameSync(`${file}.tmp`, file);
      items.delete(name);
    },
    // What the card shows where a terminal would be (the page only shows it if the reader is switched off).
    paneText(name) {
      const i = items.get(name);
      return i ? ['Cloud session: it has no terminal. Read and answer it in the chat view.', i.line || ''].join('\r\n') : '';
    },
  };
}
