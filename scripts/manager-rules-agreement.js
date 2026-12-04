#!/usr/bin/env node
// Rules vs. manager agreement (evaluation report, owner 2026-12-04: "the replay is the evaluation, not a gate").
// For every feed line of the window, decideEvent (line alone, like the shadow field) is compared with what the AI manager
// actually did: its own lines in manager-actions.jsonl (not by rules / judge / harness) about the same session within
// `windowMin` after the event. The manager's free-text decision is sorted into a class:
//   none     no line, or "nothing to send / no alert / superseded / already / not woken / holding ..."
//   owner    left to or raised to the owner
//   accept   accepted final / closed / archived
//   approve  approved a merge, deploy or prompt
//   send     sent / told / asked / answered the session
// A rule agrees when the classes match: drop and keep-open expect none, an owner rule expects owner or none (the manager left
// it to the owner without a word), send expects send, accept-close expects accept, approve expects approve.
// Heuristic by nature: the manager's text is free; the report lists every disagreement so a person can check them.
//   node scripts/manager-rules-agreement.js [--days 7] [--state DIR] [--window-min 60] [--json] [--md]
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { decideEvent } from '../manager-rules.js';
import { parseFeed, pickDay } from './manager-rules-replay.js';

const NONE_RE = /nothing (?:to |was )?(?:send|sent|do|answer|new)|no (?:alert|action|message|reply|wake|send)\b|not woken|superseded|already (?:handled|done|answered|merged|told|sent|delivered|reported)|no-op|left (?:it )?(?:to|for)|holding|nothing sent|not answered|ignored|noise|stale|no owner action|nothing open|waits? (?:for|on)|nothing pending/i;
const ACCEPT_RE = /\baccept(?:ed)?\b|\bclosed\b|archiv/i;
const APPROVE_RE = /\bapprov(?:ed|e|al given)\b/i;
const OWNER_RE = /\bowner\b|escalat|\balert(?:ed)?\b/i;
const SEND_RE = /\b(?:sent|send|told|asked|answered|forwarded|nudged|woke|replied|typed|reply|granted|started|pushed back|gave)\b/i;

export function classOf(text) {
  const t = String(text || '');
  if (!t) return 'none';
  if (APPROVE_RE.test(t) && !/not approved|approval held/i.test(t)) return 'approve';
  if (ACCEPT_RE.test(t) && !/not accept/i.test(t)) return 'accept';
  if (NONE_RE.test(t)) return OWNER_RE.test(t) && /owner (?:answers|decides|archives|'s call)|to the owner|for the owner/i.test(t) ? 'owner' : 'none';
  if (SEND_RE.test(t)) return 'send';
  if (OWNER_RE.test(t)) return 'owner';
  return 'other';
}

export function expectedOf(d) {
  if (d.route === 'drop') return ['none'];
  if (d.route !== 'rule') return null;
  const t = d.action?.type;
  if (t === 'owner') return ['owner', 'none'];
  if (t === 'keep-open') return ['none', 'owner'];
  if (t === 'send') return ['send'];
  if (t === 'accept-close') return ['accept'];
  if (t === 'approve') return ['approve'];
  return null;
}

const sessionOfEvent = (e) => {
  const k = String(e.key || '');
  if (k.startsWith('mac:')) return `mac:${k.split(':')[1]}`;
  return e.session && !['health', 'suggestions-owner', 'unseen', 'unowned'].includes(e.session) ? e.session : null;
};
// A line with no session matches a manager line only when that line names the event's own distinctive words (a host, a device,
// a provider): a sweep that mentions "lease" or "quota" in passing is not an answer to that one event.
const STOP = new Set(['released', 'narrowed', 'expired', 'lease', 'agent', 'quota', 'codebox', 'health', 'deploy', 'session', 'closed', 'manager', 'while', 'waiting', 'system', 'resolves', 'holds', 'node1-vpt', 'deployment', 'almost', 'plan', 'used']);
export const tokensOfTitle = (title) => [...new Set(String(title || '').toLowerCase().split(/[^a-z0-9._-]+/).filter((w) => w.length >= 5 && !STOP.has(w) && !/^\d+%?$/.test(w)))];
// Two distinctive words always (one shared host name matched every deploy and sweep line), and never a periodic sweep line:
// a sweep reports on everything at once and answers no single event.
const SWEEP_RE = /\b(?:hourly |daily )?sweep\b/i;
const namesEvent = (toks, text) => { if (toks.length < 2 || SWEEP_RE.test(String(text || ''))) return false; const t = String(text || '').toLowerCase(); return toks.filter((w) => t.includes(w)).length >= 2; };

// Pure. events + manager actions -> { window, total, byRule: { id: { n, agree, pct, classes } }, byKind: {...}, disagreements: [...] }
export function agreement(events, actions, { windowMin = 60 } = {}) {
  const mine = actions.filter((a) => a && a.at && !['rules', 'judge', 'harness'].includes(a.by)).map((a) => ({ ...a, t: Date.parse(a.at), sessions: String(a.session || '').split(/[,\s]+/).filter(Boolean) }));
  mine.sort((a, b) => a.t - b.t);
  const out = { total: events.length, from: events[0]?.at || null, to: events.at(-1)?.at || null, byRule: {}, byKind: {}, byRoute: {}, disagreements: [] };
  const W = windowMin * 60e3;
  for (const e of events) {
    const d = decideEvent(e, {});
    const t = Date.parse(e.at);
    const s = sessionOfEvent(e);
    const toks = s ? null : tokensOfTitle(e.title);
    // a manager line naming other integration ids than the event's is about another request
    const ids = String(`${e.title || ''} ${e.body || ''}`).match(/int-[0-9a-f]{12,}/g) || [];
    // an event about an integration matches a manager line naming that integration, or naming none within 10 minutes (a line on
    // the same session an hour later about something else, "APK scan gate merged", is not the answer)
    const otherInt = (a) => { if (!ids.length) return false; const theirs = String(a.decision || '').match(/int-[0-9a-f]{12,}/g) || []; return theirs.length ? !theirs.some((x) => ids.includes(x)) : a.t - t > 10 * 60e3; };
    const hits = mine.filter((a) => a.t >= t && a.t - t <= W && !otherInt(a) && (s ? a.sessions.includes(s) || a.sessions.includes(s.replace(/^mac:/, '')) : namesEvent(toks, a.decision)));
    const cls = hits.length ? classOf(hits[0].decision) : 'none';
    const id = d.rule || d.kind || d.route;
    const exp = expectedOf(d);
    const bucket = d.route === 'ai' ? out.byKind : d.route === 'manager' ? out.byRoute : out.byRule;
    const b = bucket[id] ||= { n: 0, agree: 0, classes: {} };
    b.n++; b.classes[cls] = (b.classes[cls] || 0) + 1;
    if (exp) {
      if (exp.includes(cls)) b.agree++;
      else out.disagreements.push({ at: e.at, rule: id, kind: e.kind, session: s, title: String(e.title || '').slice(0, 90), expected: exp[0], manager: cls, decision: String(hits[0]?.decision || '').slice(0, 160) });
    }
  }
  for (const b of Object.values(out.byRule)) b.pct = b.n ? +(100 * b.agree / b.n).toFixed(1) : null;
  return out;
}

export function toMarkdown(r) {
  const L = [];
  L.push(`Window: ${r.from} to ${r.to}, ${r.total} feed lines.`, '');
  L.push('| Rule id | Events | Agree | Agreement | Manager did (class: count) |', '|---|---:|---:|---:|---|');
  for (const [id, b] of Object.entries(r.byRule).sort((a, b) => b[1].n - a[1].n)) L.push(`| \`${id}\` | ${b.n} | ${b.agree} | ${b.pct} % | ${Object.entries(b.classes).map(([k, v]) => `${k}: ${v}`).join(', ')} |`);
  L.push('', '| Judgement kind (no agreement %, the manager judged too) | Events | Manager did |', '|---|---:|---|');
  for (const [id, b] of Object.entries(r.byKind).sort((a, b) => b[1].n - a[1].n)) L.push(`| \`${id}\` | ${b.n} | ${Object.entries(b.classes).map(([k, v]) => `${k}: ${v}`).join(', ')} |`);
  const m = r.byRoute.manager;
  if (m) L.push('', `No rule matched (digest now): ${m.n} events; the manager: ${Object.entries(m.classes).map(([k, v]) => `${k}: ${v}`).join(', ')}.`);
  return L.join('\n');
}

const readLines = (f) => (existsSync(f) ? readFileSync(f, 'utf8') : '');

async function main(argv) {
  const arg = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
  const state = arg('--state', process.env.GHOSTY_STATE_DIR || join(homedir(), '.local', 'state', 'ghosty'));
  const days = Number(arg('--days', 7)), windowMin = Number(arg('--window-min', 60));
  const since = new Date(Date.now() - days * 86400e3).toISOString();
  const events = pickDay(parseFeed(readLines(join(state, 'manager-events.jsonl.1')) + '\n' + readLines(join(state, 'manager-events.jsonl'))), 'all').filter((e) => e.at >= since);
  const actions = parseFeed(readLines(join(state, 'manager-actions.jsonl'))).filter((a) => a.at >= since);
  const r = agreement(events, actions, { windowMin });
  if (argv.includes('--json')) console.log(JSON.stringify(r, null, 1));
  else {
    console.log(toMarkdown(r));
    if (argv.includes('--md')) { console.log('\nDisagreements:'); for (const x of r.disagreements) console.log(`- ${x.at.slice(0, 16)} \`${x.rule}\` ${x.session || x.kind}: expected ${x.expected}, manager ${x.manager} — ${x.title}${x.decision ? ` → "${x.decision}"` : ''}`); }
  }
}
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) main(process.argv.slice(2));
