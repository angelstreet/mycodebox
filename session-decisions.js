// Every decision taken about a session, for the right panel of a single card (owner 2026-11-30: "i need to see every manager decision").
// They live in several records; this merges them into one list, newest first. Pure: the caller reads the files.
//   item: { id, at, session, result, who, q, a, why, undo, auto }   auto: a routine step (a lane merge / deploy, a "continue")
//   result: yes | no | approved | escalated | accepted | reopened | answered | noted
const ms = (v) => { const t = typeof v === 'number' ? v : Date.parse(v || ''); return Number.isFinite(t) ? t : null; };
const cut = (s, n = 900) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const NAMES = { opus: 'Opus', fable: 'Fable', manager: 'manager', 'manager-agent': 'manager' };
// the journal line the suggestion triage also writes: the per-item triage rows already say it
const TRIAGE_ECHO = /suggestions \(Opus triage\)|parked suggestions \((?:Opus|Fable)/i;
const sessionsOf = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean);

// actions: manager-actions.jsonl · asks: manager-asks.jsonl · ledger: suggestions.jsonl · finals: accepted-final.jsonl
// decided: decidedItems() · journal: readJournal()
export function allDecisions({ actions = [], asks = [], ledger = [], finals = [], decided = [], journal = [] } = {}) {
  const out = [];
  const add = (r) => {
    const at = ms(r.at);
    if (at == null || !(r.a || r.q)) return;
    out.push({ id: `${r.src}:${at}:${r.session || ''}:${out.length}`, at: new Date(at).toISOString(), session: r.session || '', result: r.result, who: r.who, q: cut(r.q, 600), a: cut(r.a), why: cut(r.why), undo: cut(r.undo, 400), auto: !!r.auto });
  };
  for (const r of actions) {
    if (!r?.decision) continue;
    const kind = r.kind && r.kind !== 'decision' ? String(r.kind) : '';
    for (const session of sessionsOf(r.session).length ? sessionsOf(r.session) : ['']) add({ src: 'm', at: r.at || r.ts, session, result: kind === 'answer' ? 'answered' : 'noted', who: 'manager', a: r.decision });
  }
  for (const r of asks) {
    if (r?.point === 'suggestion-triage' && r.verdict) {
      const verdict = String(r.verdict);
      add({ src: 's', at: r.at, session: r.session, result: verdict === 'yes' || verdict === 'no' ? verdict : 'escalated', who: r.fable ? 'Fable' : 'Opus',
        q: `Suggestion ${r.n ?? ''}: ${r.text || ''}`, a: verdict === 'yes' ? 'Approved.' : verdict === 'no' ? 'Not built.' : `Left to ${verdict}.`, why: r.why });
    } else if (r?.point === 'opus' && r.session && r.text) {
      add({ src: 'o', at: r.at, session: r.session, result: 'answered', who: NAMES[r.source] || 'Opus', q: r.question, a: r.text });
    }
  }
  // suggestions the manager answered itself (Opus and Fable verdicts are the triage rows above)
  const texts = new Map();
  for (const r of ledger) {
    for (const i of r?.listed || []) texts.set(`${r.session} ${i.n}`, i.text);
    if (!r?.answered || !/^manager/.test(String(r.by || ''))) continue;
    for (const i of r.answered) {
      if (i.answer !== 'yes' && i.answer !== 'no') continue;
      add({ src: 'a', at: r.at, session: r.session, result: i.answer, who: 'manager', q: `Suggestion ${i.n}: ${texts.get(`${r.session} ${i.n}`) || ''}`, a: i.answer === 'yes' ? 'Approved.' : 'Not built.' });
    }
  }
  for (const r of finals) {
    if (!/^manager/.test(String(r?.by || '')) || (r.type !== 'accepted' && r.type !== 'reopened')) continue;
    add({ src: 'f', at: r.at, session: r.session, result: r.type, who: 'manager', a: r.type === 'accepted' ? 'Result accepted as final.' : 'Sent back for more work.', why: r.why || r.note });
  }
  // answers typed for the owner, owner-floor questions the manager answered, and what the integration lane decided by its rules
  const seen = new Set();
  for (const d of decided) {
    if (TRIAGE_ECHO.test(d.what || '')) continue;
    seen.add(d.id);
    const lane = /^lane-/.test(d.id), merge = d.kind === 'merge' || d.kind === 'push' || d.kind === 'deploy';
    add({ src: 'd', at: d.at, session: d.session, result: merge ? 'approved' : 'answered', who: lane ? 'lane rules' : 'manager', auto: lane || d.kind === 'continue', a: d.what, why: d.why, undo: d.revert?.text });
  }
  // what the rules would not decide alone, and a manager's approval of a held merge
  for (const j of journal) {
    if (!j?.decision_id || seen.has(j.decision_id) || !['merge', 'push', 'deploy'].includes(j.kind)) continue;
    const approve = j.chosen === 'approve' && /manager/.test(String(j.approvedBy || ''));
    if (j.chosen !== 'escalate' && !approve) continue;
    const session = j.session || String(j.task_id || '').replace(/^manager:/, '');
    add({ src: 'j', at: j.ts, session, result: approve ? 'approved' : 'escalated', who: approve ? 'manager' : j.source === 'integration-lane' ? 'lane rules' : 'manager rules', q: j.question, a: approve ? 'Approved.' : 'Not decided alone: passed up.', why: j.rationale });
  }
  return out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

// -> { items, total, hidden }: one session's (all of them) or everyone's, the newest `limit`; the routine ones only when asked (`auto`)
export function pickDecisions(all, { session = '', limit = 100, auto = false } = {}) {
  const mine = session ? all.filter((d) => d.session === session) : all;
  const shown = auto ? mine : mine.filter((d) => !d.auto);
  const n = Math.max(1, Math.min(1000, Number(limit) || 100));
  return { items: shown.slice(0, n), total: shown.length, hidden: mine.length - shown.length };
}
