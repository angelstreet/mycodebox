// Hard limits per session (owner 2026-12-15): 80M tokens and 10 subagents. Past either one the session stops until the owner approves more.
//
// A session is one conversation (the agent's own session id), so a tmux name reused for another job starts again at zero. Its tokens are
// every ledger row of that conversation over its whole life, subagents and cached reads included (what the dashboard counts).
//
// Who enforces it:
//   Claude      scripts/session-limit-hook.sh (PreToolUse, every tool). Over the token limit every tool call is refused; at the subagent
//               limit only a new subagent is (scripts/session-limit-spawn.js counts them).
//   the others  no hook there: the turn is interrupted with Escape, again at each tick while it keeps spending. No subagent limit for them.
// Who approves: the owner alone. The watcher files one question in the owner's list; "Allow" adds one more allowance (+80M / +10), "Stop"
// keeps the limit. `approve more` sent to the session from the owner's dashboard does the same at any time. An answer counts only when the
// server found that it came from the owner's screen (server.js fromOwnerUi), never by its `by` field.
//
// Files, in <stateDir>/session-limits/: state.json (totals, grants, open questions), caps.json (what the spawn hook reads), over/<id> (the
// refusal the hook prints; it exists only while the session is over), want/<id>.<kind> (a refused call: it asks for a question),
// spawns/<id> (one line per subagent start). manager.json `sessionLimits`: { tokens: 80000000, subagents: 10 } or "off".
import { promises as fsp, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fmtTokens } from './token-budget.js';

export const LIMIT_DEFAULTS = Object.freeze({ tokens: 80e6, subagents: 10 });
export const KINDS = ['tokens', 'subagents'];
const ACTIVE_MS = 10 * 60000;
const FORGET_MS = 30 * 86400000;   // a conversation under its limit and silent this long is dropped from the totals
const CHUNK = 4 * 1024 * 1024;
const SID = /^[\w-]+$/;

// manager.json `sessionLimits` -> { tokens, subagents } | null (off)
export function limitsConfig(raw) {
  if (raw === 'off' || raw === false || raw?.mode === 'off') return null;
  const pos = (v, d) => (Number(v) > 0 ? Number(v) : d);
  return { tokens: pos(raw?.tokens, LIMIT_DEFAULTS.tokens), subagents: Math.max(1, Math.round(pos(raw?.subagents, LIMIT_DEFAULTS.subagents))) };
}

const spent = (u = {}) => (u.input || 0) + (u.output || 0) + (u.cache_read || 0) + (u.cache_write_5m || 0) + (u.cache_write_1h || 0);

// What the hook prints while a session is over its token limit. The STATUS line names the spend, so the stop stays the owner's
// (owner-stop-triage.js) and no model answers it.
export function tokenRefusal(tokens, cap) {
  const why = `session-limit (tokens): this session used ${fmtTokens(tokens)} tokens and its limit is ${fmtTokens(cap)}. No tool runs until the owner approves more; the question is already in their list. `
    + 'Do not retry and do not look for a way around it. End the turn now: say in a few lines what is finished and what is left, then '
    + `\`STATUS: needs-owner: owner approval to spend more, this session reached its limit of ${fmtTokens(cap)} tokens\`.`;
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: why } });
}

// The question for the owner (owner-asks.js checkAsk). named = false leaves the session's name out: a name can look like an internal id.
export function limitAsk(kind, { name, used, cap, add }, named = true) {
  const who = named ? `The session "${name}"` : 'This session';
  const t = kind === 'tokens';
  const amount = t ? `${fmtTokens(used)} tokens` : `${cap} helper agents`, more = t ? `${fmtTokens(add)} more tokens` : `${add} more helper agents`;
  return {
    session: name, floor: 'money', recommend: '1', recommendation: '1',
    question: `${who} reached its limit (${amount}). Allow ${more}?`,
    what: `${who} used ${amount}, which is the most one session may use without your approval.`,
    options: [`1 - Allow ${more} and let it continue`, '2 - Stop it here and spend nothing more'],
    why: `Going on will spend more of the paid plan: up to ${more}.`,
    ifNothing: t ? 'the session stays stopped and its work is kept.' : 'the session goes on alone, with no new helper agents.',
  };
}

// The owner's words that raise the limit without a question on screen.
export const isApproveMore = (text) => /^\s*(?:Owner answer to Q\d+:\s*)?approve more\b/i.test(String(text ?? ''));

// IO is injected. file(ask) -> { ok, id, why }; openIds() -> Set of the open question ids; statusOf(name) -> the board row or null;
// interrupt(name, agent) stops the running turn.
// -> { tick, answered(id, option), approveMore(name), view }
export function createSessionLimits({ stateDir, ledgerFile, cfg = () => limitsConfig(), file, openIds, statusOf = () => null, interrupt = async () => {}, now = Date.now, log = () => {} }) {
  const dir = join(stateDir, 'session-limits'), at = (...p) => join(dir, ...p);
  const st = { ino: 0, offset: 0, sids: {}, grants: {}, asks: {}, stopped: {} };
  for (const d of ['over', 'want', 'spawns']) mkdirSync(at(d), { recursive: true });
  try { Object.assign(st, JSON.parse(readFileSync(at('state.json'), 'utf8'))); } catch { /* first run */ }
  let busy = false;

  const write = (f, text) => { writeFileSync(`${f}.tmp`, text); renameSync(`${f}.tmp`, f); };
  const ls = (d) => { try { return readdirSync(at(d)); } catch { return []; } };
  const capOf = (sid, kind, c) => Math.max(c[kind], st.grants[sid]?.[kind] || 0);
  const askOf = (sid, kind) => Object.keys(st.asks).find((id) => st.asks[id].sid === sid && st.asks[id].kind === kind);
  function save(c) {
    write(at('state.json'), JSON.stringify(st));
    const sids = Object.fromEntries(Object.entries(st.grants).filter(([, g]) => g.subagents).map(([s, g]) => [s, g.subagents]));
    write(at('caps.json'), JSON.stringify(c ? { subagents: c.subagents, sids } : { off: true }));
  }

  // The new complete lines of the ledger, in pieces: the first read is the whole file (250 MB) and must not block the server.
  async function readLedger() {
    let fh;
    try { fh = await fsp.open(ledgerFile, 'r'); } catch { return; }
    try {
      const s = await fh.stat();
      if (s.ino !== st.ino || s.size < st.offset) { st.ino = s.ino; st.offset = 0; st.sids = {}; }   // another file: count again
      let size = CHUNK;
      while (st.offset < s.size) {
        const buf = Buffer.alloc(Math.min(size, s.size - st.offset));
        const { bytesRead } = await fh.read(buf, 0, buf.length, st.offset);
        const end = buf.subarray(0, bytesRead).lastIndexOf(10);
        if (end < 0) { if (st.offset + bytesRead >= s.size) break; size *= 2; continue; }   // a torn last line, or one longer than a piece
        for (const line of buf.toString('utf8', 0, end).split('\n')) {
          let r; try { r = JSON.parse(line); } catch { continue; }
          if (!r?.session || !r.agent || r.agent === 'manager' || !SID.test(r.session)) continue;   // manager rows are the harness's own calls
          const e = st.sids[r.session] ||= { name: '', agent: r.agent, tokens: 0, last: 0 };
          e.tokens += spent(r.usage); e.last = Math.max(e.last, r.ts || 0); if (r.label) e.name = r.label;
        }
        st.offset += end + 1;
      }
    } finally { await fh.close(); }
  }

  async function ask(sid, kind, e, c) {
    const facts = { name: e.name, used: e.tokens, cap: capOf(sid, kind, c), add: c[kind] };
    let r = await file(limitAsk(kind, facts));
    if (!r.ok) r = await file(limitAsk(kind, facts, false));
    if (!r.ok) { log(`[session-limits] ${e.name}: question refused: ${r.why}`); return; }
    st.asks[r.id] = { sid, kind };
    log(`[session-limits] ${e.name}: over the ${kind} limit, question ${r.id}`);
  }

  async function tick() {
    if (busy) return;
    busy = true;
    try {
      const c = cfg(), t = now();
      if (!c) { for (const f of ls('over')) rmSync(at('over', f), { force: true }); save(null); return; }
      await readLedger();
      const open = await openIds();
      for (const id of Object.keys(st.asks)) if (!open.has(id)) delete st.asks[id];   // closed without an approval: a new refused call asks again
      const wants = new Set(ls('want')), marked = new Set(ls('over'));
      const newest = {};   // name -> the conversation it runs now
      for (const [sid, e] of Object.entries(st.sids)) if (e.name && !(st.sids[newest[e.name]]?.last > e.last)) newest[e.name] = sid;

      for (const [sid, e] of Object.entries(st.sids)) {
        const cap = capOf(sid, 'tokens', c);
        if (e.tokens < cap) {
          if (marked.has(sid)) rmSync(at('over', sid), { force: true });
          if (t - e.last > FORGET_MS) delete st.sids[sid];
          continue;
        }
        if (!marked.has(sid)) write(at('over', sid), tokenRefusal(e.tokens, cap));
        const working = newest[e.name] === sid && t - e.last < ACTIVE_MS && statusOf(e.name)?.state === 'working';
        // a finished session is not asked about: only one that is working, or whose call was just refused
        if ((working || wants.has(`${sid}.tokens`)) && !askOf(sid, 'tokens') && !st.stopped[`${sid}.tokens`]) await ask(sid, 'tokens', e, c);
        if (working && e.agent !== 'claude' && e.tokens >= capOf(sid, 'tokens', c)) await interrupt(e.name, e.agent).catch((x) => log(`[session-limits] ${e.name}: not interrupted: ${x.message}`));
      }
      for (const w of wants) {
        const [sid, kind] = w.split('.'), e = st.sids[sid];
        if (kind === 'subagents') {
          if (!e?.name) continue;   // its first usage row is not in the ledger yet: next tick
          if (!askOf(sid, kind) && !st.stopped[w]) await ask(sid, kind, e, c);
        }
        rmSync(at('want', w), { force: true });
      }
      save(c);
    } catch (e) { log(`[session-limits] tick failed: ${e?.message || e}`); } finally { busy = false; }
  }

  function grant(sid, kind) {
    const c = cfg();
    if (!c) return;
    const base = Math.max(capOf(sid, kind, c), kind === 'tokens' ? st.sids[sid]?.tokens || 0 : 0);   // a full new allowance from where it is
    (st.grants[sid] ||= {})[kind] = base + c[kind];
    delete st.stopped[`${sid}.${kind}`];
    if (kind === 'tokens') rmSync(at('over', sid), { force: true });
    rmSync(at('want', `${sid}.${kind}`), { force: true });
    save(c);
    log(`[session-limits] ${st.sids[sid]?.name || sid}: the owner approved more ${kind}, the limit is now ${st.grants[sid][kind]}`);
  }

  // The owner answered question `id` (from their own screen: the caller checked it). -> true when it was one of ours
  function answered(id, option) {
    const a = st.asks[id];
    if (!a) return false;
    delete st.asks[id];
    if (String(option) === '1') grant(a.sid, a.kind);
    else { st.stopped[`${a.sid}.${a.kind}`] = true; save(cfg()); }
    return true;
  }

  // `approve more` from the owner's screen: raises what this session is stopped on now. -> { kinds, asks: the questions it settles }
  function approveMore(name) {
    const c = cfg(), out = { kinds: [], asks: [] };
    const sid = Object.keys(st.sids).filter((s) => st.sids[s].name === name).sort((a, b) => st.sids[b].last - st.sids[a].last)[0];
    if (!c || !sid) return out;
    for (const kind of KINDS) {
      const id = askOf(sid, kind);
      if (!id && !st.stopped[`${sid}.${kind}`] && !(kind === 'tokens' && st.sids[sid].tokens >= capOf(sid, kind, c))) continue;
      if (id) { delete st.asks[id]; out.asks.push(id); }
      grant(sid, kind); out.kinds.push(kind);
    }
    return out;
  }

  return { tick, answered, approveMore, view: () => structuredClone(st) };
}
