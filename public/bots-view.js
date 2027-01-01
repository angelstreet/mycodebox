// Bots tab (TASK-280, DEV plan §6.4, mockup bots.html): a grouped bot list with status dots and unread badges, the chat
// with thread chips, and the side panel (General, Goals, Memory, Skills, Tools, Connectors). Hermes bots chat; Native and Linked rows
// show disabled until their backends are built. The pure builders are exported for tests; mountBots() owns the DOM.
// No login (owner request 2026-12-05): the browser sends its own Origin on writes, which the server checks (auth.js).
import { renderMd } from './md.js';
import { linkFilePaths, linkUrls } from './file-links.js';
import { lastStatus, isStatusWord } from './status-line.js';
import { copyText } from './copy-prompt.js';
import { icon } from './icons.js';
import { esc } from './escape.js';
import { readJson } from './http.js';
import { choicesOf, choicesHtml, answerOf, sendsOnClick } from './bot-choices.js';
export { esc };

const GROUPS = [['hermes', 'Hermes'], ['native', 'Native'], ['linked', 'Linked']];
export const groupOf = (b) => (b.type === 'hermes' ? 'hermes' : b.type === 'native' ? 'native' : 'linked');
// Only a Hermes bot has the settings panel (memory, skills, tools, health): a webhook bot is set up where it lives.
export const hasPanel = (b) => !!b && !b.disabled && b.type === 'hermes';
const hhmm = (iso) => { const d = new Date(iso); return Number.isNaN(+d) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); };
export const modelLabel = (models, id) => (models || []).find((m) => m.id === id)?.label || id || '';
export const totalUnread = (bots) => (bots || []).reduce((n, b) => n + (b.disabled ? 0 : b.unread || 0), 0);

// Bots whose status moved to done/failed since the last poll (they get a toast unless the owner is looking at them).
export function newlyFinished(prev, next) {
  const was = new Map((prev || []).map((b) => [b.id, b]));
  return (next || []).filter((b) => {
    const a = was.get(b.id);
    if (!a || a.status !== 'working') return false;
    // a bot still working has finished one of its parallel threads when its unread count grew
    return b.status === 'done' || b.status === 'failed' || (b.status === 'working' && b.unread > a.unread);
  });
}

// Subtle watcher health mark near a Grok Bot row: a small amber dot when the watcher's heartbeat is stale (or never sent).
export function watcherDotHtml(b) {
  if (!b || b.type !== 'webhook' || !b.watcherStale) return '';
  return '<span class="bt-watch stale" role="img" aria-label="Chat watcher stale" title="Chat watcher: no heartbeat for 5+ minutes"></span>';
}
export function listHtml(bots, sel, { creating = false, newOpen = false } = {}) {
  const rows = (g) => bots.filter((b) => groupOf(b) === g).map((b) => `<button class="bt-row${b.id === sel ? ' on' : ''}${b.disabled ? ' off' : ''}" data-bot="${esc(b.id)}"
      title="${esc(b.disabled ? b.reason : `${b.label}: ${b.status}${b.error ? ` (${b.error})` : ''}`)}" aria-label="${esc(`${b.label}, ${b.status}${b.unread ? `, ${b.unread} unread` : ''}`)}">
      <span class="dot ${esc(b.status)}"></span><span class="bt-name">${esc(b.label)}</span><span class="bt-proj">${esc(b.project || '—')}</span>${watcherDotHtml(b)}${b.unread ? `<span class="bt-badge">${b.unread}</span>` : ''}</button>`).join('');
  const groups = GROUPS.map(([g, label]) => { const r = rows(g); return r || g === 'hermes' ? `<div class="bt-grp">${label}</div>${r || '<div class="bt-none">No Hermes bot yet.</div>'}` : ''; }).join('');
  const form = newOpen ? `<form class="bt-newform" data-new-form>
      <input name="label" maxlength="60" placeholder="Bot name" required ${creating ? 'disabled' : ''}>
      <input name="project" maxlength="60" placeholder="Project (optional)" ${creating ? 'disabled' : ''}>
      <div class="bt-newbtns"><button type="button" class="bt-ghost" data-new-cancel ${creating ? 'disabled' : ''}>Cancel</button><button class="bt-btn" ${creating ? 'disabled' : ''}>${creating ? 'Creating…' : 'Create'}</button></div>
    </form>` : '<button class="bt-new" data-new>+ New Hermes bot</button>';
  return groups + form;
}

const HEALTH_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12h4l2.5-7 5 14 2.5-7h4"/></svg>';
export const HEALTH_LABEL = { ok: 'Healthy', warn: 'Needs attention', down: 'Down' };

export function healthBtnHtml(h) {
  const bad = (h?.checks || []).filter((c) => !c.ok).map((c) => `${c.label}: ${c.detail}`).join(' · ');
  const title = h ? `${HEALTH_LABEL[h.status] || h.status}${bad ? ` · ${bad}` : ''}` : 'Checking health…';
  return `<button class="bt-ico bt-health s-${esc(h?.status || 'unknown')}" data-health aria-label="Bot health: ${esc(title)}" title="${esc(title)}">${HEALTH_SVG}</button>`;
}

const when = (iso) => { const t = new Date(iso || ''); return Number.isNaN(t.getTime()) ? '' : t.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); };

export function routinesHtml(h) {
  if (!h) return '<div class="bt-dim">Loading…</div>';
  const checks = `<div class="bt-checks s-${esc(h.status)}"><b>${esc(HEALTH_LABEL[h.status] || h.status)}</b>${(h.checks || []).map((c) => `<div class="bt-check${c.ok ? '' : ' bad'}"><span>${esc(c.label)}</span><span>${esc(c.detail)}</span></div>`).join('')}</div>`;
  if (!h.routines) return checks;
  const rows = h.routines.map((r) => {
    const facts = [r.schedule, r.enabled ? (r.nextRunAt && `next ${when(r.nextRunAt)}`) : 'paused', r.lastRunAt ? `last ${when(r.lastRunAt)}${r.lastStatus ? ` (${r.lastStatus})` : ''}` : 'never run'].filter(Boolean);
    return `<div class="bt-routine"><b>${esc(r.name)}</b><div class="bt-dim">${esc(facts.join(' · '))}</div>${r.lastError ? `<div class="bt-rerr">${esc(r.lastError)}</div>` : ''}</div>`;
  }).join('');
  return checks + (rows || '<div class="bt-dim">No routine yet.</div>');
}

// ---- Grok Bot right panel (type "webhook" only): Goals, Score, Routines, Needs you --------------------------------
// The same visual grammar as the session side panel (.sp-*): open 320px beside the chat, folded to a 46px icon rail with
// count badges; shown on a computer window (>= 1200px), one section at a time. Hermes bots keep their settings panel.
export const GROK_PANEL_TABS = [['goals', 'Goals', 'list'], ['score', 'Score', 'scale'], ['routines', 'Routines', 'timer'], ['needs', 'Needs you', 'bell']];
export const hasGrokPanel = (b) => !!b && !b.disabled && b.type === 'webhook';
export function grokPanelPrefs() {
  let s = {};
  try { if (typeof localStorage !== 'undefined') s = JSON.parse(localStorage.getItem('ghosty.grokPanel') || '{}') || {}; } catch { /* fresh browser */ }
  return { open: s.open !== false, tab: GROK_PANEL_TABS.some(([k]) => k === s.tab) ? s.tab : 'goals', wide: false };
}
const gnone = (t) => `<div class="sp-none">${esc(t)}</div>`;
const gtitle = (g) => (typeof g === 'string' ? { title: g } : (g || {}));

const GOAL_DONE_STATUS = /^(?:done|achieved|complete|completed|shipped)$/i;
const goalAchieved = (g) => !!g && (g.done === true || GOAL_DONE_STATUS.test(String(g.status || '').trim()));

export function grokGoalsHtml(goals) {
  const pg = (goals?.projectGoals || []).map(gtitle).filter((g) => g.title);
  const bg = (goals?.botGoals || []).map(gtitle).filter((g) => g.title);
  if (!pg.length && !bg.length) return gnone('No goals yet.');
  // A goal is a goal: no status badge; an achieved goal gets a green tick. When the goal has a description, hovering
  // shows it as a tooltip and a click expands the detail inline; no description, no expander.
  const row = (g) => {
    const done = goalAchieved(g);
    const desc = typeof g.description === 'string' ? g.description.trim() : '';
    const tick = done ? ' <span class="sp-goal-ok" title="Achieved" aria-label="Achieved">✓</span>' : '';
    const note = g.id || g.note ? `<small>${g.id ? esc(g.id) : ''}${g.id && g.note ? ' · ' : ''}${g.note ? esc(g.note) : ''}</small>` : '';
    if (!desc) return `<div class="sp-it sp-goal${done ? ' done' : ''}"><b>${esc(g.title)}</b>${tick}${note}</div>`;
    return `<details class="sp-it sp-goal sp-goal-exp${done ? ' done' : ''}"><summary class="sp-goal-sum" title="${esc(desc)}"><b>${esc(g.title)}</b>${tick} <span class="sp-goal-caret" aria-hidden="true">▸</span>${note}</summary><div class="sp-goal-desc">${esc(desc)}</div></details>`;
  };
  return `${pg.length ? `<div class="sp-group">Project goals</div>${pg.map(row).join('')}` : ''}${bg.length ? `<div class="sp-group">This bot</div>${bg.map(row).join('')}` : ''}`;
}

export function grokScoreHtml(score) {
  if (!score) return gnone('No score yet.');
  const w = score.weekly || {}, p = w.pillars || {};
  const val = (v) => (v == null ? '—' : String(v));
  const d = w.delta;
  const delta = d == null ? '' : `<span class="sp-delta ${d > 0 ? 'up' : d < 0 ? 'down' : ''}">${d > 0 ? '+' : ''}${esc(String(d))}</span>`;
  const pillars = [['Delivery', 'delivery'], ['Usage', 'usage'], ['Autonomy', 'autonomy'], ['Alignment', 'alignment']]
    .map(([label, k]) => `<div class="sp-pillar"><span>${label}</span><b>${esc(val(p[k]))}</b></div>`).join('');
  return `<div class="sp-score-head"><b class="sp-score-val">${esc(val(w.score))}</b>${delta}<span class="sp-score-name">${esc(score.name || score.id || '')} · weekly</span></div>
    <div class="sp-pillars">${pillars}</div>
    <a class="sp-it sp-link" href="/bot-scoring.html" target="_blank" rel="noopener noreferrer"><span>Open bot scoring</span></a>`;
}

export function grokRoutinesHtml(routines) {
  const list = Array.isArray(routines) ? routines : [];
  if (!list.length) return gnone('No routines synced yet.');
  return list.map((r) => {
    const whenText = r.schedule || r.trigger || '';
    const state = r.enabled === false ? '<i class="sp-tag paused">paused</i>' : '<i class="sp-tag enabled">enabled</i>';
    const facts = [r.nextRun ? `next ${r.nextRun}` : '', r.note || ''].filter(Boolean).join(' · ');
    return `<div class="sp-it sp-routine"><b>${esc(r.name)}</b>${state}${whenText ? `<small>${esc(whenText)}</small>` : ''}${facts ? `<small>${esc(facts)}</small>` : ''}</div>`;
  }).join('');
}

export function grokNeedsHtml(needsYou) {
  const list = Array.isArray(needsYou) ? needsYou : [];
  if (!list.length) return gnone('Nothing waiting on you.');
  return list.map((n) => {
    const kind = n.kind || 'input';
    return `<div class="sp-it sp-need"><b>${esc(n.title)}</b><i class="sp-tag kind-${esc(kind)}">${esc(kind)}</i>${n.detail ? `<small>${esc(n.detail)}</small>` : ''}${n.since ? `<small>since ${esc(n.since)}</small>` : ''}</div>`;
  }).join('');
}

export function grokPanelCounts(panel) {
  if (!panel) return { goals: '', score: '', routines: '', needs: '' };
  const goals = (panel.goals?.projectGoals?.length || 0) + (panel.goals?.botGoals?.length || 0);
  return { goals, score: '', routines: Array.isArray(panel.routines) ? panel.routines.length : 0, needs: Array.isArray(panel.needsYou) ? panel.needsYou.length : 0 };
}

export function grokPanelBodyHtml(panel, tab) {
  if (!panel) return gnone('Loading…');
  if (tab === 'goals') return grokGoalsHtml(panel.goals);
  if (tab === 'score') return grokScoreHtml(panel.score);
  if (tab === 'routines') return grokRoutinesHtml(panel.routines);
  return grokNeedsHtml(panel.needsYou);
}

export function grokRailHtml(tab, wide = false, counts = {}) {
  const tog = `<button type="button" class="sp-ri sp-rtog" data-gact="names" title="${wide ? 'Collapse' : 'Show names'}" aria-label="${wide ? 'Collapse' : 'Show names'}" aria-expanded="${wide}">${icon('chevron-left', 17)}<span>Collapse</span></button>`;
  const items = GROK_PANEL_TABS.map(([k, title, ico]) => {
    const c = counts[k];
    const hot = k === 'needs' && Number(c) > 0 ? ' class="hot"' : '';
    return `<button type="button" class="sp-ri${tab === k ? ' on' : ''}" data-ggo="${k}" title="${title}" aria-label="${title}"${tab === k ? ' aria-current="page"' : ''}>${icon(ico, 17)}<span>${title}</span><small${hot}>${c === '' || c == null ? '' : esc(String(c))}</small></button>`;
  }).join('');
  return tog + items;
}

export function grokPanelShellHtml() {
  return `<div class="sp-full"><div class="sp-head"><span class="sp-title"></span><b class="sp-count"></b><button type="button" class="sp-btn" data-gact="close" title="Collapse the panel" aria-label="Collapse the panel">${icon('chevron-right', 15)}</button></div>
    <div class="sp-scroll">${GROK_PANEL_TABS.map(([k]) => `<section data-gsec="${k}" hidden><div class="sp-body"></div></section>`).join('')}</div></div>
    <button type="button" class="sp-rshade" data-gact="names" tabindex="-1" aria-hidden="true"></button>
    <nav class="sp-rail" data-grail aria-label="Grok Bot panel sections"></nav>`;
}

export function chatHeadHtml(b, models, { asCard = false, health = null } = {}) {
  if (!b) return '';
  // a bot opened from the session list is a card (TASK-280): bot icon, status dot, chips, a gear for the panel and a close
  // card head (owner 2026-12-06): no bot icon, no Hermes chip; the thread chips sit in the slot on this same row
  // no model or project chip (owner 2026-12-07): the bot row in the session list already shows both
  // no bot name (owner 2026-12-07): the selected bot row in the session list already names it
  // a webhook bot (a Grok Bot agent) has no Hermes setup: its name chip instead of the health and settings buttons (owner 2027-01-01: the bot's name, not "Grok Bot")
  if (asCard && b.type === 'webhook') return `<span class="dot ${esc(b.status)}"></span>
    <span class="bt-thslot" data-thslot></span>${watcherDotHtml(b)}<span class="bt-chip grok" title="${esc(b.warn || `${b.label} answers through its webhook`)}">${esc(b.label || b.badge || 'Grok Bot')}${b.ready === false ? ' · not set up' : ''}</span><button class="bt-ico bt-gsync" data-gb-sync aria-label="Refresh the Grok Bot conversation" title="Refresh the Grok Bot conversation">↻</button><button class="bt-ico bt-x" data-close aria-label="Close the bot card" title="Close">×</button>`;
  if (asCard) return `<span class="dot ${esc(b.status)}"></span>
    <span class="bt-thslot" data-thslot></span>${healthBtnHtml(health)}<button class="bt-ico" data-panel-toggle aria-label="Bot settings" title="Settings, memory, skills and tools">${GEAR_SVG}</button><button class="bt-ico" data-close aria-label="Close the bot card" title="Close">×</button>`;
  return `<button class="bt-back" data-back aria-label="Back to the bot list">‹</button><span class="dot ${esc(b.status)}"></span><b>${esc(b.label)}</b>
    ${b.type === 'hermes' ? '<span class="bt-chip h">Hermes</span>' : b.type === 'webhook' ? `<span class="bt-chip">${esc(b.badge || 'Grok Bot')}</span>` : ''}${b.model ? `<span class="bt-chip">${esc(modelLabel(models, b.activeModel || b.model))}</span>` : ''}${b.project ? `<span class="bt-chip">${esc(b.project)}</span>` : ''}
    <span class="grow"></span><button class="bt-ghost bt-panelbtn" data-panel-toggle aria-label="Bot settings">Settings</button>`;
}

export function threadsHtml(threads, cur, { single = false } = {}) {
  // single (a webhook bot has one conversation): no close button and no "New thread"
  // the chip is its name and only the rename pencil (owner 2026-12-06: no token count on it)
  return (threads || []).map((t) => `<span class="bt-th${t.id === cur ? ' on' : ''}" data-thwrap="${esc(t.id)}"><button class="bt-th-t" data-thread="${esc(t.id)}" title="${esc(t.title)}">${esc(t.title)}</button><button class="bt-th-e" data-th-edit="${esc(t.id)}" aria-label="Rename thread ${esc(t.title)}" title="Rename thread">${icon('pencil', 12)}</button>${single ? '' : `<button class="bt-th-e" data-th-close="${esc(t.id)}" aria-label="Close thread ${esc(t.title)}" title="Close thread">${icon('x', 12)}</button>`}</span>`).join('')
    + (single ? '' : `<button class="bt-th bt-th-new${cur ? '' : ' on'}" data-thread="">+ New thread</button>`);
}

// The stats row VPT's AI chat shows under each answer (owner 2026-12-06): one time chip, the tokens in / out, the cached
// part, and the copy button. Hermes reports no per-call timing, so the wall clock of the turn is the one time chip.
export const fmtSecs = (ms) => {
  const s = Number(ms) / 1000;
  if (!Number.isFinite(s) || s < 0 || s === 0) return '';
  return s < 10 ? `${s.toFixed(1)}s` : s < 60 ? `${Math.round(s)}s` : `${Math.floor(s / 60)}m ${String(Math.round(s % 60)).padStart(2, '0')}s`;
};
export const fmtCount = (n) => Number(n).toLocaleString('en-US');
// The working bubble's clock: 42s, 7m 12s, 1h 04m.
export const fmtClock = (s) => {
  const n = Math.max(0, Math.round(Number(s) || 0));
  if (n < 60) return `${n}s`;
  const m = Math.floor(n / 60);
  return m < 60 ? `${m}m ${String(n % 60).padStart(2, '0')}s` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
};
// What a running turn is doing right now (GET /api/bots/:id/progress): the tool count, the last tool and how long ago,
// and the margin left before the host's timeout. A quiet turn (no tool call for 2 min) and an unreachable host are said
// in the waiting colour, not silently shown as progress.
// The last calls are a collapsible list (owner 2026-12-08): the line is its summary, with the last command under it, so
// the collapsed bubble still says what the bot is doing. A tap opens the history; paintChat keeps that open state
// across the 4 s polls. No step yet: the plain line alone, no empty list.
export function progressHtml(p) {
  if (!p || !p.running) return '';
  const bits = [];
  if (Number.isFinite(p.toolCount) && p.toolCount > 0) bits.push(`${p.toolCount} tool call${p.toolCount === 1 ? '' : 's'}`);
  if (p.lastTool) bits.push(`${p.lastTool}${Number.isFinite(p.idleS) ? `, ${p.idleS < 5 ? 'just now' : `${fmtClock(p.idleS)} ago`}` : ''}`);
  else if (p.started === false) bits.push('preparing the turn');
  else if (p.hostOk === false) bits.push('the Hermes host is not answering');
  else bits.push('no tool call yet');
  if (Number.isFinite(p.leftS)) bits.push(`${fmtClock(p.leftS)} left`);
  const quiet = (Number.isFinite(p.idleS) && p.idleS >= 120) || p.hostOk === false;
  const steps = Array.isArray(p?.steps) ? p.steps : [];
  const lastStep = steps.at(-1);
  if (lastStep?.status && lastStep.status !== 'ok' && !lastStep.err) bits.push(lastStep.status);
  const lastCmd = lastStep?.cmd;   // the call in flight; no command for a tool that ran no shell
  const lastErr = lastStep?.err;
  const line = `${esc(bits.join(' · '))}${lastCmd ? `<span class="bt-prog-c">$ ${esc(String(lastCmd))}</span>` : ''}${lastErr ? `<span class="bt-prog-e">${esc(String(lastErr))}</span>` : ''}`;
  if (!steps.length) return `<div class="bt-prog${quiet ? ' quiet' : ''}">${line}</div>`;
  return `<details class="bt-steps-wrap"><summary class="bt-prog${quiet ? ' quiet' : ''}">${line}</summary>${stepsHtml(p)}</details>`;
}
// The turn's last tool calls, oldest first (owner 2026-12-08: see the progression, not only a clock): number, name, time
// taken, how long ago, and (owner 2026-12-08) the run_command line and the error it returned, so a failed call says why.
// Only the command field and the error text leave the host; the other arguments stay there.
// "Ago" counts from the server's idleS for the last call, so a client clock off from the host's changes nothing.
export function stepsHtml(p) {
  const steps = Array.isArray(p?.steps) ? p.steps : [];
  if (!steps.length) return '';
  const ref = steps.filter((x) => Number.isFinite(x.at)).at(-1)?.at;
  const first = (Number(p.toolCount) || steps.length) - steps.length + 1;
  const rows = steps.map((x, i) => {
    const bad = x.status && x.status !== 'ok';
    const ago = Number.isFinite(x.at) && Number.isFinite(p.idleS) ? Math.max(0, Math.round(p.idleS + (ref - x.at) / 1000)) : null;
    const bits = [fmtSecs(x.ms), ago === null ? '' : ago < 5 ? 'just now' : `${fmtClock(ago)} ago`, bad ? x.status : ''].filter(Boolean);
    const cmd = x.cmd ? `<span class="c">$ ${esc(String(x.cmd))}</span>` : '';
    const err = x.err ? `<span class="e">${esc(String(x.err))}</span>` : '';
    return `<li class="${bad ? 'bad' : ''}"><span class="n">${first + i}</span>${esc(String(x.tool || '?').replace(/^mcp_+codebox_+/, 'codebox.'))}${bits.length ? ` <span class="t">${esc(bits.join(' · '))}</span>` : ''}${cmd}${err}</li>`;
  });
  return `<ol class="bt-steps">${rows.join('')}</ol>`;
}
const svg = (inner) => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
const ICON = {
  clock: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  tok: svg('<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6"/><path d="M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6"/>'),
  cache: svg('<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 12l9 5 9-5"/><path d="M3 16l9 5 9-5"/>'),
  copy: svg('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>'),
};
export function statsHtml(m, at = null, extra = '') {
  const u = m.usage || {}, parts = [], secs = fmtSecs(m.ms);
  if (secs) parts.push(`<span class="bt-s" title="Processing time: from your message to the reply, tool calls included">${ICON.clock}${secs}</span>`);
  const inp = Number(u.input) || 0, out = Number(u.output) || 0;
  if (inp > 0 || out > 0) {
    parts.push(`<span class="bt-s" title="Input: ${fmtCount(inp)} new tokens (billed) / Output: ${fmtCount(out)} tokens (generated)">${ICON.tok}↓${fmtCount(inp)} ↑${fmtCount(out)}</span>`);
  }
  if (Number(u.cacheRead) > 0) parts.push(`<span class="bt-s" title="${fmtCount(u.cacheRead)} tokens served from the prompt cache instead of being re-sent or rebilled as input">${ICON.cache}${fmtCount(u.cacheRead)} cached</span>`);
  const t = at ? hhmm(at) : '';
  if (t) parts.push(`<span class="bt-s bt-t">${t}</span>`);   // the reply's time, on the stats line (owner 2026-12-06: no bot name under it)
  return `<div class="bt-stats">${parts.join('')}<span class="bt-end">${extra}<button class="bt-copy" data-copy-msg="${esc(m.id || '')}" title="Copy the reply" aria-label="Copy the reply">${ICON.copy}</button></span></div>`;
}

// A reply's closing STATUS line is shown apart, coloured by its word (Phase A step 4); the rest is the reply's text.
export function splitStatus(text) {
  const st = lastStatus(text);
  if (!st || !isStatusWord(st.kind)) return { body: text, status: null };
  const lines = String(text).split('\n');
  const at = lines.map((l) => /^\W*STATUS:/i.test(l.trim())).lastIndexOf(true);
  let end = at + 1;
  while (end < lines.length && /^\s{2,}\S/.test(lines[end])) end += 1;
  return { body: [...lines.slice(0, at), ...lines.slice(end)].join('\n').trim(), status: st };
}
const statusHtml = (st) => (st ? `<div class="bt-status s-${esc(st.kind.split(' ')[0])}">STATUS: ${esc(st.kind)}${st.text ? ` · ${esc(st.text)}` : ''}</div>` : '');

// chip(text) -> the play button of a bot reply (app.js passes the session reader's audio chip; none in the tests)
// bot: the bot's id. Its reply links the way a session's reader does (owner 2026-12-07): a URL opens in a new tab, a file path
// opens the file panel (session `bot:<id>`: GET /api/file reads it on the Hermes host, bots-service.js readFile).
// queued: the thread's messages still waiting (GET thread .queued), shown under the working bubble with a Cancel each.
export function messagesHtml(msgs, { working = false, chip = null, progress = null, bot = '', queued = [], empty = '' } = {}) {
  const links = (html) => (bot ? linkFilePaths(linkUrls(html), `bot:${bot}`) : linkUrls(html));
  const list = msgs || [];
  let lastOwner = null;
  const out = list.map((m, i) => {
    if (m.from === 'owner') { lastOwner = m; return `<div class="bt-m me">${linkUrls(esc(m.text))}<div class="bt-meta">You · ${hhmm(m.at)}</div></div>`; }
    if (m.from === 'system') {
      // A turn the server lost: the bubble still on screen offers the owner's message again in one tap (owner 2026-12-07).
      // An older restart bubble (one already resent) shows no button: only the last bubble is a turn still to send.
      const retry = !working && m.error === 'restart' && i === list.length - 1 && lastOwner?.id
        ? `<div class="bt-retry-row"><button class="bt-retry" data-retry="${esc(lastOwner.id)}">Retry</button></div>` : '';
      return `<div class="bt-m ${m.error ? 'err' : 'note'}">${esc(m.text)}${retry}<div class="bt-meta">${hhmm(m.at)}</div></div>`;
    }
    const { body: text, status } = splitStatus(m.text);
    // a question with choices is a dialog (owner 2026-12-08): live on the last reply while the bot waits, past on older ones
    const { body, questions } = choicesOf(text);
    const ask = choicesHtml(questions, { msgId: m.id || '', live: !working && i === list.length - 1 });
    return `<div class="bt-m"><div class="mdbody">${links(renderMd(body))}</div>${ask}${statusHtml(status)}${statsHtml(m, m.at, chip ? chip(m.text) : '')}</div>`;
  });
  if (working) out.push(`<div class="bt-m working">Working…${Number.isFinite(progress?.elapsedS) ? ` <span class="bt-elapsed">${fmtClock(progress.elapsedS)}</span>` : ''}${progressHtml(progress)}<div class="bt-meta"><button class="bt-stop" data-stop title="Stop this reply (Esc)">Stop</button></div></div>`);
  for (const q of queued || []) out.push(`<div class="bt-m me queued">${linkUrls(esc(q.text))}<div class="bt-meta">Queued · ${hhmm(q.at)}<button class="bt-link" data-unqueue="${esc(q.id)}">Cancel</button></div></div>`);
  if (!out.length) out.push(`<div class="bt-empty">${esc(empty || 'A new thread starts a new Hermes session. Write the first message in the bar below.')}</div>`);
  return out.join('');
}

// Phase S: every item of a bot's panel says where it comes from. shared = the Shared row decides; own = this bot's
// switch; blocked = a write tool while the shared setup is read-only (off for every bot).
const SRC = { shared: ['s', 'Shared'], own: ['a', 'own'], blocked: ['x', 'blocked'] };
export const srcTag = (src) => { const [c, l] = SRC[src] || SRC.shared; return `<span class="bt-src ${c}">${l}</span>`; };
const SHARED_LINK = '<button class="bt-link" data-open-shared>Edit the shared setup</button>';

// rows: GET /api/bots/:id/effective .toolsets -> [{id, label, risky, on, source}]
export function toolsHtml(rows) {
  if (!rows) return '<div class="bt-dim">loading…</div>';
  return `<p class="bt-note">Only these toolsets are passed to Hermes (<code>-t</code>). A switch here is this bot's own; the rest follows the shared list. ${SHARED_LINK}</p>`
    + rows.map((t) => `<label class="bt-sw${t.risky ? ' risky' : ''}"><span>${esc(t.label)} <span class="bt-dim">${esc(t.id)}</span></span><span class="bt-sw-r">${srcTag(t.source)}<input type="checkbox" data-tool="${esc(t.id)}" ${t.on ? 'checked' : ''} ${t.source === 'blocked' ? 'disabled' : ''}></span></label>`).join('');
}

const OFF_WHY = { disabled: 'off for every bot', bot: 'off for this bot', repo: 'needs this bot\'s repo', clone: 'needs its repo copy on the Hermes host' };
// rows: .connectors -> [{id, label, kind, source, on, off?, note?, warn?}]. A shared one can be switched off for this bot.
// warnings: the prerequisites /effective checked (a missing lane, a missing repo copy), shown above the list.
// A read token lives only on the VM (the profile's .env); the panel says whether the last sync found its name set.
export function authLine(c) {
  if (!c.auth) return '';
  const open = (c.allow || []).join(', ') || 'nothing';
  const paths = (c.auth.allow || []).join(', ');
  if (c.authSet === true) return `<span class="bt-dim bt-cnote">Token ${esc(c.auth.env)} is on the VM: ${esc(paths)} read with it.</span>`;
  const why = c.authSet === false ? 'is not set on the VM' : 'not checked yet (save or sync)';
  return `<span class="bt-cnote bt-warn">${esc(c.auth.env)} ${why}: only ${esc(open)} for now; ${esc(paths)} need it.</span>`;
}
export function connectorsHtml(rows, warnings = []) {
  if (!rows) return '<div class="bt-dim">loading…</div>';
  const warn = (warnings || []).filter((w) => w?.message).map((w) => `<p class="bt-note bt-warn">${esc(w.message)}</p>`).join('');
  return `<p class="bt-note">Connectors read (files, GitHub, API); only the codebox one acts, behind its guards. A bot reaches one only while it is on here. ${SHARED_LINK}</p>${warn}`
    + (rows.length ? rows.map((c) => `<label class="bt-sw"><span>${esc(c.label)} <span class="bt-dim">${esc(c.kind)}${c.off ? ` · ${esc(OFF_WHY[c.off] || c.off)}` : ''}</span>${c.uploads ? '<span class="bt-dim bt-cnote">also reads this bot\'s uploaded files</span>' : ''}${c.inert === 'gate' ? '<span class="bt-cnote bt-warn">does nothing until this bot is listed in bots-gate.json</span>' : ''}${c.note ? `<span class="bt-dim bt-cnote">${esc(c.note)}</span>` : ''}${c.warn ? `<span class="bt-cnote bt-warn">${esc(c.warn)}</span>` : ''}${authLine(c)}</span>`
      + `<span class="bt-sw-r">${srcTag(c.source)}<input type="checkbox" data-conn="${esc(c.id)}" ${c.on ? 'checked' : ''} ${c.source === 'own' || c.off === 'disabled' || c.off === 'repo' || c.off === 'clone' ? 'disabled' : ''}></span></label>`).join('')
      : '<div class="bt-dim">No connectors.</div>');
}

// skills: [{name, category, source:'own'|'shared', shadowed?}] — own first; a shared one the bot overrides is struck out.
export function skillsHtml(skills, { shared = false } = {}) {
  if (!skills) return '<div class="bt-dim">loading…</div>';
  const note = shared ? '<p class="bt-note">Every bot reads this folder (<code>~/hermes/shared/skills</code> on the Hermes host) on its next message. A bot\'s own skill with the same name wins.</p>' : '';
  if (!skills.length) return `${note}<div class="bt-dim">No skills${shared ? ' in the shared folder' : ''}.</div>`;
  const own = skills.filter((x) => x.source !== 'shared').length;
  const head = shared ? `<div class="bt-dim">${skills.length} shared skills.</div>` : `<div class="bt-dim">${skills.length} skills: ${own} own, ${skills.length - own} shared.</div>`;
  const by = new Map();
  for (const x of skills) { const k = `${x.source || 'own'}\u0000${x.category}`; if (!by.has(k)) by.set(k, []); by.get(k).push(x); }
  return note + head + [...by].map(([k, list]) => {
    const [src, cat] = k.split('\u0000');
    return `<div class="bt-skcat">${shared ? '' : `${srcTag(src)} `}${esc(cat || 'other')}</div><div class="bt-sk">${list.map((x) => `<span class="bt-chip${x.shadowed ? ' shadowed' : ''}"${x.shadowed ? ' title="this bot has its own skill with this name: its own wins"' : ''}>${esc(x.name)}</span>`).join('')}</div>`;
  }).join('');
}

export function memoryHtml(mem) {
  if (!mem) return '<div class="bt-dim">loading…</div>';
  const block = (t, empty) => `<div class="bt-mem">${t ? esc(t).replace(/\n/g, '<br>') : `<span class="bt-dim">${empty}</span>`}</div>`;
  return `<div class="bt-f"><label>Memory (MEMORY.md)</label>${block(mem.memory, 'empty')}</div>
    <div class="bt-f"><label>About you (USER.md)</label>${block(mem.user, 'empty')}</div>
    <p class="bt-note">Read-only: the bot writes its own memory with the memory tool.</p>
    <button class="bt-danger" data-mem-clear>Clear memory</button>`;
}

// soul: {soul, shared, own} from GET /soul (null while loading); chain: .models of /effective ({main, source, fallbacks}).
// The colour picker (owner 2026-12-06): one swatch per offered colour; the bot's colour marks its icon and its reply bubbles.
export function colorsHtml(colors, cur) {
  if (!colors?.length) return '';
  return `<div class="bt-f"><label>Colour</label><div class="bt-colors">${colors.map((c) => `<label class="bt-cs" style="--c:${esc(c)}" title="${esc(c)}"><input type="radio" name="color" value="${esc(c)}" ${c === cur ? 'checked' : ''} aria-label="Colour ${esc(c)}"><span></span></label>`).join('')}</div></div>`;
}
export function settingsHtml(b, models, soul, chain = null, colors = null) {
  // only the fallbacks that are on (owner 2026-12-06: no "(off: …)" helper)
  const fb = (chain?.fallbacks || []).filter((f) => f.enabled).map((f) => esc(modelLabel(models, f.model))).join(' · ');
  // one form, one Save (owner 2026-12-06)
  return `<form class="bt-settings" data-settings>
    <div class="bt-f"><label>Name</label><input name="label" maxlength="60" value="${esc(b.label)}"></div>
    <div class="bt-f"><label>Project</label><input name="project" maxlength="60" value="${esc(b.project || '')}" placeholder="none"></div>
    <div class="bt-f"><label>Model ${chain ? srcTag(chain.source) : ''}</label><select name="model">${(models || []).map((m) => `<option value="${esc(m.id)}" ${m.id === b.model ? 'selected' : ''}>${esc(m.label)}</option>`).join('')}</select></div>
    ${colorsHtml(colors, b.color)}
    ${chain ? `<div class="bt-dim bt-chain">Fallbacks ${srcTag('shared')} ${fb || 'none'}</div>` : ''}
    ${soul?.shared ? `<details class="bt-base" data-k="base"><summary>Base personality ${srcTag('shared')}</summary><div class="bt-mem">${esc(soul.shared).replace(/\n/g, '<br>')}</div></details>` : ''}
    <details class="bt-base bt-own" data-k="own"><summary>This bot's personality ${srcTag('own')}</summary><textarea name="soul" rows="10" maxlength="20000" aria-label="This bot's personality" placeholder="${soul == null ? 'loading…' : 'Added after the base personality'}" ${soul == null ? 'disabled' : ''}>${esc(soul?.own ?? '')}</textarea></details>
    <button class="bt-btn">Save</button></form>
    <button class="bt-danger" data-delete>Delete bot</button>`;
}

// The bot's own goals as a shopping list: one row per goal, an × to remove it and "+ Add a goal" for another
// (at most 10; the server checks).
export const MAX_GOALS = 10;
export function goalRowHtml(g, num = 1) {
  return `<div class="bt-goal" data-goal-row><input name="goal" value="${esc(g)}" maxlength="200" placeholder="Write a goal" aria-label="Goal ${num}"><button type="button" class="bt-ico" data-goal-del aria-label="Remove goal ${num}" title="Remove">×</button></div>`;
}
export function goalsHtml(b) {
  const goals = b.goals || [];
  const rows = (goals.length ? goals : ['']).map((g, i) => goalRowHtml(g, i + 1)).join('');
  return `<form class="bt-settings" data-goals>
    <div class="bt-f"><label>Goals</label><div class="bt-glist" data-goal-rows>${rows}</div>
    <button type="button" class="bt-ghost bt-goal-add" data-goal-add ${goals.length >= MAX_GOALS ? 'disabled' : ''}>+ Add a goal</button></div>
    <button class="bt-btn">Save</button></form>`;
}

// One fallback row of the shared chain: the model picker, the on switch and a remove button. A model already in the
// chain but not in the catalog (Sonnet, say) stays selectable, so turning its slot off and on never loses it.
export function fallbackRowHtml(fb, models, { num = 1 } = {}) {
  const list = models || [];
  const opts = [...list, ...(fb?.model && !list.some((m) => m.id === fb.model) ? [{ id: fb.model, label: fb.model }] : [])]
    .map((m) => `<option value="${esc(m.id)}" ${m.id === fb?.model ? 'selected' : ''}>${esc(m.label || m.id)}</option>`).join('');
  return `<div class="bt-sw bt-fbrow" data-fb-row data-fb-orig="${esc(fb?.model || '')}"${fb?.note ? ` data-fb-note="${esc(fb.note)}"` : ''}>
    <span class="bt-fbnum">${num}</span>
    <select data-fb-model aria-label="Fallback ${num} model">${opts}</select>
    <span class="bt-sw-r"><label class="bt-fb-on"><input type="checkbox" data-fb-on ${fb?.enabled !== false ? 'checked' : ''}> on</label>
    <button type="button" class="bt-ico" data-fb-del aria-label="Remove fallback ${num}" title="Remove">×</button></span>
    ${fb?.note ? `<span class="bt-dim bt-cnote bt-fbnote">${esc(fb.note)}</span>` : ''}</div>`;
}
export const fallbackRowsHtml = (fallbacks, models) => (fallbacks || []).map((f, i) => fallbackRowHtml(f, models, { num: i + 1 })).join('');

// ---- the Shared row: one setup every bot uses (GET /api/bots/shared) ----
export const SHARED_TABS = [['settings', 'Personality'], ['skills', 'Skills'], ['tools', 'Tools'], ['connectors', 'Connectors']];
export function syncNote(sync) {
  if (!sync) return '';
  const bad = sync.filter((x) => !x.ok);
  return bad.length ? `<p class="bt-note bt-warn">Not applied to ${bad.map((x) => `${esc(x.id)} (${esc(x.error)})`).join(', ')}.</p>` : `<p class="bt-note">Applied to ${sync.length} bot${sync.length === 1 ? '' : 's'}.</p>`;
}
export function sharedHtml(d, { tab = 'settings', skills = null, sync = null } = {}) {
  const tabs = `<div class="bt-ptabs bt-stabs">${SHARED_TABS.map(([k, l]) => `<button class="bt-pt${tab === k ? ' on' : ''}" data-stab="${k}">${l}</button>`).join('')}</div>`;
  if (!d) return `${tabs}<div class="bt-dim">loading…</div>`;
  const sh = d.shared;
  let body;
  if (tab === 'settings') {
    const opt = (sel) => (d.models || []).map((m) => `<option value="${esc(m.id)}" ${m.id === sel ? 'selected' : ''}>${esc(m.label)}</option>`).join('');
    body = `<form class="bt-settings" data-shared-soul>
      <div class="bt-f"><label>Base personality (every bot)</label><textarea name="soul" rows="10" maxlength="20000">${esc(sh.soul)}</textarea></div>
      <button class="bt-btn">Save personality</button></form>
      <form class="bt-settings" data-shared-models>
      <div class="bt-f"><label>Main model</label><select name="main">${opt(sh.models.main.model)}</select></div>
      <div class="bt-f"><label>Fallbacks, in order (at most 5)</label><div data-fb-rows>${fallbackRowsHtml(sh.models.fallbacks, d.models)}</div>
      <button type="button" class="bt-ghost" data-fb-add ${sh.models.fallbacks.length >= 5 ? 'disabled' : ''}>+ Add a fallback</button></div>
      <button class="bt-btn">Save models</button></form>
      <p class="bt-note">A bot's own model replaces the main one; the fallbacks are the same for every bot.</p>`;
  } else if (tab === 'tools') {
    const on = new Set(sh.toolsets);
    body = `<p class="bt-note">The tools every bot has unless its own switch says otherwise.</p>
      <label class="bt-sw"><span>Read-only setup <span class="bt-dim">write tools off for every bot</span></span><input type="checkbox" data-readonly ${sh.readOnly ? 'checked' : ''}></label>`
      + (d.toolsets || []).map((t) => { const blocked = sh.readOnly && (d.blocked || []).includes(t.id); return `<label class="bt-sw${t.risky ? ' risky' : ''}"><span>${esc(t.label)} <span class="bt-dim">${esc(t.id)}</span></span><span class="bt-sw-r">${blocked ? srcTag('blocked') : ''}<input type="checkbox" data-stool="${esc(t.id)}" ${on.has(t.id) && !blocked ? 'checked' : ''} ${blocked ? 'disabled' : ''}></span></label>`; }).join('');
  } else if (tab === 'connectors') {
    body = `<p class="bt-note">Read-only connectors every bot gets (a bot can switch one off, or add its own). <code>{repo}</code> and <code>{clone}</code> are the bot's own repo. A connector that needs a key stays off until the key is on the Hermes host.</p>`
      + sh.connectors.map((c) => `<label class="bt-sw"><span>${esc(c.label)} <span class="bt-dim">${esc(c.kind)} · ${esc(c.id)}</span>${c.note ? `<span class="bt-dim bt-cnote">${esc(c.note)}</span>` : ''}</span><input type="checkbox" data-sconn="${esc(c.id)}" ${c.enabled !== false ? 'checked' : ''}></label>`).join('')
      + `<details class="bt-base"><summary>Edit as JSON</summary><form class="bt-settings" data-shared-conn><textarea name="json" rows="12" spellcheck="false">${esc(JSON.stringify(sh.connectors, null, 2))}</textarea><button class="bt-btn">Save connectors</button></form></details>`;
  } else body = skillsHtml(skills, { shared: true });
  return `${tabs}<div class="bt-shared-b">${syncNote(sync)}${body}</div>`;
}

const BOT_SVG = svg('<rect x="4" y="8" width="16" height="12" rx="2"/><path d="M12 8V4"/><circle cx="12" cy="3.5" r="1"/><line x1="9" y1="14" x2="9" y2="14.01"/><line x1="15" y1="14" x2="15" y2="14.01"/><line x1="9" y1="17" x2="15" y2="17"/>');
const GEAR_SVG = svg('<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>');

export const PANEL_TABS = [['settings', 'General'], ['goals', 'Goals'], ['routines', 'Routines'], ['memory', 'Memory'], ['skills', 'Skills'], ['tools', 'Tools'], ['connectors', 'Connectors']];
// The panel's sections as an icon rail on its right edge (owner 2026-12-07: seven top tabs crushed into 340px). Hover names an
// icon (title); the chevron at the top (owner 2026-12-07: at the foot nobody found it) widens the rail over the form with the full words, and picking a section folds it back.
const PANEL_ICONS = {
  settings: GEAR_SVG,
  goals: svg('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>'),
  routines: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  memory: svg('<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/>'),
  skills: svg('<path d="M13 2 3 14h9l-1 8 10-12h-9z"/>'),
  tools: svg('<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z"/>'),
  connectors: svg('<path d="M9 7V2M15 7V2M6 7h12v4a6 6 0 0 1-12 0zM12 17v5"/>'),
};
const CHEV_L = svg('<path d="M15 6l-6 6 6 6"/>'), CHEV_R = svg('<path d="M9 6l6 6-6 6"/>');
// -> the rail's buttons; wide shows the labels beside the icons
export function railHtml(tab, wide = false) {
  const items = PANEL_TABS.map(([k, l]) => `<button class="bt-ri${tab === k ? ' on' : ''}" data-ptab="${k}" title="${l}" aria-label="${l}"${tab === k ? ' aria-current="page"' : ''}>${PANEL_ICONS[k]}<span>${l}</span></button>`).join('');
  return `<button class="bt-ri bt-rtog" data-rail-toggle title="${wide ? 'Collapse' : 'Show names'}" aria-label="${wide ? 'Collapse' : 'Show names'}" aria-expanded="${wide}">${wide ? CHEV_R : CHEV_L}<span>Collapse</span></button>${items}`;
}
export const SHARED_ID = 'shared';

// ---------------------------------------------------------------------------------------------------------------
// DOM
// ---------------------------------------------------------------------------------------------------------------
// asCard (TASK-280): the bot opened from the session list, as a card over the board (parent = the board's main area):
// no bot list, the gear opens the panel, × closes. Without it: the old full-screen view (kept for the tests).
// No input of its own (owner 2026-12-06): the dashboard's message bar sends through handle.send(); focusInput puts the
// cursor there; chip / wireChips are the reader's play button for each reply.
export function mountBots({ toast = () => {}, onClose = () => {}, onUnread = () => {}, onBots = () => {}, onSelect = () => {}, initialBot = null, asCard = false, parent = null, panel = false,
  focusInput = () => {}, chip = null, wireChips = () => {}, onUsage = () => {}, onThread = () => {} } = {}) {
  const root = document.createElement('div');
  root.className = asCard ? 'bots-view as-card' : 'bots-view';
  const SHELL = `<aside class="bt-side" data-side></aside>
    <section class="bt-chat"><div class="bt-ch" data-head></div><div class="bt-threads" data-threads></div><div class="bt-msgs" data-msgs></div></section>
    <aside class="sp-panel" data-gpanel hidden aria-label="Grok Bot panel"></aside>
    <aside class="bt-panel" data-panel><div class="bt-pmain"><div class="bt-phead" data-phead></div><div class="bt-pb" data-pb></div></div><button class="bt-rshade" data-rail-toggle tabindex="-1" aria-hidden="true"></button><nav class="bt-rail" data-ptabs aria-label="Bot settings sections"></nav></aside>`;
  root.innerHTML = SHELL;
  (parent || document.body).appendChild(root);
  const $ = (s) => root.querySelector(s);
  const v = { bots: [], models: [], toolsets: [], sel: initialBot, threads: [], thread: undefined, msgs: [], usage: null, tab: 'settings', mem: null, skills: null, soul: undefined,
    eff: null, sh: null, stab: 'settings', sskills: null, sync: null, shSig: '',
    health: null, healthAt: 0, creating: false, newOpen: false, panelOpen: !!panel, railWide: false, timer: null, sig: '', dead: false, renaming: false,
    progress: null, progressAt: 0, loaded: false,
    gpanel: null, gpanelId: null, gpanelAt: 0, gwide: false, gprefs: grokPanelPrefs() };
  const mqWide = () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(min-width: 1200px)') : { matches: false });
  const mq = mqWide();
  const keepGrok = () => { try { localStorage.setItem('ghosty.grokPanel', JSON.stringify(v.gprefs)); } catch { /* private mode */ } };
  const grokOpen = (b) => hasGrokPanel(b) && !!mq.matches;

  async function api(path, { method = 'GET', body } = {}) {
    const r = await fetch(path, { method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}), credentials: 'same-origin' });
    const j = await readJson(r, { ok: false, error: `HTTP ${r.status}` });
    if (!r.ok || j.ok === false) throw Object.assign(new Error(j.error || `HTTP ${r.status}`), { status: r.status, code: j.code });
    return j;
  }

  const bot = () => v.bots.find((b) => b.id === v.sel) || null;
  const isShared = () => v.sel === SHARED_ID;

  // the thread box lives in the card head's slot: park it back before a head repaint wipes the slot
  function setHead(html) { const th = $('[data-threads]'); if (th && th.parentNode.hasAttribute('data-head')) $('[data-head]').after(th); else if (th && th.parentNode.hasAttribute('data-thslot')) $('[data-head]').after(th); $('[data-head]').innerHTML = html; }
  function paintList() { if (asCard) return; $('[data-side]').innerHTML = '<div class="bt-tabs"><button class="bt-tab" data-close>Sessions</button><button class="bt-tab on">Bots</button></div>' + listHtml(v.bots, v.sel, { creating: v.creating, newOpen: v.newOpen }); }
  function paintShared() {
    root.classList.add('has-bot');
    setHead(`<span class="bt-shico">${BOT_SVG}</span><b>Shared</b><span class="bt-dim">the setup every bot uses</span><span class="grow"></span><button class="bt-ico" data-close aria-label="Close the shared setup">×</button>`);
    $('[data-threads]').innerHTML = '';
    v.msgsHtml = null;
    const box = $('[data-msgs]');
    const sig = JSON.stringify([v.sh, v.stab, v.sskills, v.sync]);
    if (sig === v.shSig) return;                                                            // a poll repaints only on a change
    if (box.contains(document.activeElement) && document.activeElement.matches('input, textarea, select')) return;   // never under the cursor
    v.shSig = sig;
    box.innerHTML = `<div class="bt-shared">${sharedHtml(v.sh, { tab: v.stab, skills: v.sskills, sync: v.sync })}</div>`;
  }
  function paintChat() {
    if (isShared()) return paintShared();
    v.shSig = '';
    const b = bot();
    root.classList.toggle('has-bot', !!b);
    root.classList.toggle('is-webhook', b?.type === 'webhook');   // the Grok Bot look (style.css, scoped to .is-webhook)
    if (b?.type === 'webhook') root.style.setProperty('--gb-accent', b.accent || '#d81b75'); else root.style.removeProperty('--gb-accent');
    if (b?.color) root.style.setProperty('--bot', b.color); else root.style.removeProperty('--bot');
    // before the first /api/bots answer the selected bot is not "gone", only not loaded yet (a slow or failed first load
    // used to leave "This bot is gone" on a Grok Bot card, and its sync-on-open never ran)
    setHead(b ? chatHeadHtml(b, v.models, { asCard, health: v.health }) : asCard && v.sel && !v.loaded ? '<span class="bt-dim">Loading…</span><span class="grow"></span><button class="bt-ico" data-close aria-label="Close the bot card" title="Close">×</button>' : asCard ? '<span class="bt-dim">This bot is gone. Pick a bot in the session list.</span><span class="grow"></span><button class="bt-ico" data-close aria-label="Close the bot card">×</button>' : '<span class="bt-dim">Pick a bot, or create a Hermes bot.</span>');
    const thBox = $('[data-threads]');
    const slot = asCard && b ? $('[data-thslot]') : null;
    if (slot && thBox.parentNode !== slot) slot.appendChild(thBox);       // same node: a rename input survives the head repaint
    const thHtml = b && !b.disabled ? threadsHtml(v.threads, v.thread, { single: b.type === 'webhook' }) : '';
    if (!v.renaming || !thHtml) thBox.innerHTML = thHtml;                 // never repaint under the rename input
    const working = !!b && !!v.thread && (b.runningThreads || []).includes(v.thread);
    const progress = working && v.progress?.running && (!v.thread || v.progress.thread === v.thread) ? v.progress : null;
    const barKey = `${v.thread || ''}|${(b?.runningThreads || []).join()}`;   // what the bar's Send depends on
    if (barKey !== v.barKey) { v.barKey = barKey; onThread(); }
    const box = $('[data-msgs]');
    const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    const wasOpen = box.querySelector('.bt-steps-wrap')?.open;   // the owner's choice, kept across the poll
    const html = !b ? '' : b.disabled ? `<div class="bt-empty">${esc(b.reason)}</div>` : messagesHtml(v.msgs, { working, chip, progress, bot: b.id, queued: v.queued, empty: b.type === 'webhook' ? `Write a message below to chat with ${b.label}.` : '' });
    if (html === v.msgsHtml) return;                     // a poll repaints only on a change: a playing reply keeps its audio
    v.msgsHtml = html;
    box.innerHTML = html;
    // the working bubble's call list is collapsible (owner 2026-12-08): a 4 s repaint must not reopen it under the owner
    const stepsBox = box.querySelector('.bt-steps-wrap');
    if (stepsBox && wasOpen !== undefined) stepsBox.open = wasOpen;
    wireChips(box);
    if (atEnd) box.scrollTop = box.scrollHeight;
  }
  function paintPanel() {
    const b = bot();
    root.classList.toggle('panel-open', v.panelOpen);
    const panel = $('[data-panel]');
    panel.classList.toggle('hidden', !hasPanel(b));
    if (isShared()) { panel.classList.add('hidden'); return; }
    if (!hasPanel(b)) return;
    panel.classList.toggle('rail-wide', !!v.railWide);
    $('[data-ptabs]').innerHTML = railHtml(v.tab, v.railWide);
    $('[data-phead]').innerHTML = `<b>${esc((PANEL_TABS.find(([k]) => k === v.tab) || PANEL_TABS[0])[1])}</b><button class="bt-pclose" data-panel-toggle aria-label="Close settings">×</button>`;
    const pb = $('[data-pb]');
    if (pb.contains(document.activeElement) && document.activeElement.matches('input, textarea, select')) return;   // never repaint under the cursor
    const html = v.tab === 'routines' ? routinesHtml(v.health) : v.tab === 'settings' ? settingsHtml(b, v.models, v.soul, v.eff?.models, v.colors) : v.tab === 'goals' ? goalsHtml(b) : v.tab === 'memory' ? memoryHtml(v.mem) : v.tab === 'skills' ? skillsHtml(v.skills)
      : v.tab === 'connectors' ? connectorsHtml(v.eff?.connectors, v.eff?.warnings) : toolsHtml(v.eff?.toolsets);
    if (html === v.pbHtml) return;                       // a poll repaints only on a change: unsaved edits stay
    v.pbHtml = html;
    const open = [...pb.querySelectorAll('details[data-k][open]')].map((d) => d.dataset.k);
    pb.innerHTML = html;
    for (const k of open) pb.querySelector(`details[data-k="${k}"]`)?.setAttribute('open', '');
  }
  // The Grok Bot right panel: open beside the chat or folded to its 46px rail, one section at a time; on a desktop-width
  // window only. Hermes bots keep their own settings panel (hasPanel above) and never get this one.
  function paintGrok() {
    const b = bot(), el = $('[data-gpanel]');
    const show = !isShared() && grokOpen(b);
    root.classList.toggle('gpanel-open', show && v.gprefs.open);
    root.classList.toggle('gpanel-closed', show && !v.gprefs.open);
    el.hidden = !show;
    if (!show) return;
    const open = !!v.gprefs.open, wide = !!v.gprefs.wide;
    el.classList.toggle('closed', !open);
    el.classList.toggle('rail-wide', wide);
    if (!el.querySelector('.sp-full')) el.innerHTML = grokPanelShellHtml();
    const counts = grokPanelCounts(v.gpanel);
    const rail = el.querySelector('[data-grail]');
    const railHtml = grokRailHtml(v.gprefs.tab, wide, counts);
    if (rail._h !== railHtml) { rail._h = railHtml; rail.innerHTML = railHtml; }
    const title = (GROK_PANEL_TABS.find(([k]) => k === v.gprefs.tab) || GROK_PANEL_TABS[0])[1];
    el.querySelector('.sp-title').textContent = title;
    el.querySelector('.sp-count').textContent = counts[v.gprefs.tab] === '' || counts[v.gprefs.tab] == null ? '' : String(counts[v.gprefs.tab]);
    for (const [k] of GROK_PANEL_TABS) {
      const sec = el.querySelector(`section[data-gsec="${k}"]`);
      sec.hidden = k !== v.gprefs.tab;
      if (k !== v.gprefs.tab) continue;
      const body = sec.querySelector('.sp-body');
      const html = grokPanelBodyHtml(v.gpanel, k);
      const key = `${v.sel}|${html}`;
      if (body._k !== key) { body._k = key; body.innerHTML = html; }
    }
  }
  async function loadGrok(force = false) {
    const b = bot();
    if (!grokOpen(b)) return;
    if (!force && v.gpanelId === b.id && Date.now() - v.gpanelAt < 7000) return;
    v.gpanelAt = Date.now();
    try {
      const j = await api(`/api/bots/${b.id}/panel`);
      if (v.dead || v.sel !== b.id) return;
      v.gpanelId = b.id; v.gpanel = j; paintGrok();
    } catch {
      if (v.dead || v.sel !== b.id) return;
      if (v.gpanelId !== b.id) { v.gpanelId = b.id; v.gpanel = { goals: { projectGoals: [], botGoals: [] }, score: null, routines: [], needsYou: [] }; paintGrok(); }
    }
  }
  const paint = () => { if (v.dead) return; paintList(); paintChat(); paintPanel(); paintGrok(); };

  async function loadBots() {
    const j = await api('/api/bots');
    const prev = v.bots;
    v.bots = j.bots; v.models = j.models; v.colors = j.colors || null; v.toolsets = j.toolsets;
    v.loaded = true;
    onBots(v.bots);
    for (const b of newlyFinished(prev, v.bots)) if (b.id !== v.sel || document.hidden) toast(b.status === 'done' ? `${b.label} bot replied` : `${b.label} bot failed`, 4000);
    onUnread(totalUnread(v.bots));
    if (v.sel && !bot() && !isShared()) v.sel = null;
  }
  // The thread's usage line (context window, tokens, cache): the dock shows it for a bot target as it does for a session.
  // onUsage fires only when it changes, so an idle poll costs no repaint of the bar.
  const setUsage = (u) => {
    const next = u || null, sig = JSON.stringify(next);
    if (sig === JSON.stringify(v.usage)) return;
    v.usage = next;
    onUsage();
  };
  async function loadThreads() {
    const b = bot();
    if (!b || b.disabled) { v.threads = []; v.msgs = []; setUsage(null); return; }
    v.threads = (await api(`/api/bots/${b.id}/threads`)).threads;
    if (v.thread && !v.threads.some((t) => t.id === v.thread)) v.thread = null;
    if (v.thread === undefined || (v.thread === null && (v.autoPick || b.type === 'webhook'))) v.thread = v.threads[0]?.id || null;
    v.autoPick = false;
    if (!v.thread) { v.msgs = []; v.queued = []; setUsage(null); return; }
    const j = await api(`/api/bots/${b.id}/thread?thread=${encodeURIComponent(v.thread)}`);
    v.msgs = j.messages; v.queued = j.queued || [];
    setUsage(j.usage);
  }
  async function markSeen() {
    const b = bot();
    if (b && !b.disabled && (b.unread || b.status === 'failed') && !document.hidden) { const j = await api(`/api/bots/${b.id}/seen`, { method: 'POST', body: {} }); Object.assign(b, j.bot); onUnread(totalUnread(v.bots)); }
  }
  async function loadShared(force = false) {
    try {
      if (force || !v.sh) v.sh = await api('/api/bots/shared');
      if (v.stab === 'skills' && (force || !v.sskills)) { v.sskills = null; paintChat(); v.sskills = (await api('/api/bots/shared/skills')).skills; }
    } catch (e) { toast(e.message, 4000); if (v.stab === 'skills' && !v.sskills) v.sskills = []; }
    paintChat();
  }
  async function putShared(body) {
    try { const j = await api('/api/bots/shared', { method: 'PUT', body }); v.sh = j; v.sync = j.sync; toast('shared setup saved', 1500); document.activeElement?.blur(); }
    catch (er) { toast(er.message, 5000); }
    v.shSig = ''; paintChat();
  }
  // Health + routines of the open bot: one ssh call on the server, so at most once a minute unless asked for.
  async function loadHealth(force = false) {
    const b = bot();
    if (!hasPanel(b) || (!force && Date.now() - v.healthAt < 60000)) return;
    v.healthAt = Date.now();
    let h;
    try { h = await api(`/api/bots/${b.id}/health`); }
    catch (e) { h = { status: 'down', checks: [{ label: 'Health check', ok: false, detail: e.message }], routines: null }; }
    if (v.dead || v.sel !== b.id) return;
    v.health = h;
    paintChat(); paintPanel();
  }
  const loadEff = async (b) => { v.eff = await api(`/api/bots/${b.id}/effective`); };
  async function loadPanel(force = false) {
    if (isShared()) return loadShared(force);
    const b = bot();
    if (!hasPanel(b)) return;
    if (v.tab === 'routines') return loadHealth(force);
    try {
      if (['settings', 'tools', 'connectors'].includes(v.tab) && (force || !v.eff)) await loadEff(b);
      if (v.tab === 'memory' && (force || !v.mem)) { v.mem = null; paintPanel(); v.mem = await api(`/api/bots/${b.id}/memory`); }
      if (v.tab === 'skills' && (force || !v.skills)) { v.skills = null; paintPanel(); v.skills = (await api(`/api/bots/${b.id}/skills`)).skills; }
      if (v.tab === 'settings' && (force || v.soul === undefined)) { v.soul = null; paintPanel(); v.soul = await api(`/api/bots/${b.id}/soul`); }
    } catch (e) { toast(e.message, 4000); if (v.tab === 'settings' && !v.soul) v.soul = { own: '' }; }
    paintPanel();
  }
  // The working bubble's live line: at most every 4 s (the server caches the host read for the same span), only for the
  // bot and thread on screen. A failed read leaves the plain "Working…" bubble; the turn itself is unaffected.
  async function loadProgress() {
    const b = bot();
    const working = !!b && !!v.thread && (b.runningThreads || []).includes(v.thread);
    if (!working) { if (v.progress) { v.progress = null; paintChat(); } return; }
    if (Date.now() - v.progressAt < 4000) return;
    v.progressAt = Date.now();
    try {
      const thread = v.thread;
      const p = await api(`/api/bots/${b.id}/progress?thread=${encodeURIComponent(thread)}`);
      if (v.dead || v.sel !== b.id || v.thread !== thread) return;
      v.progress = p;
      paintChat();
    } catch { /* the bubble keeps "Working…" */ }
  }
  async function refresh() {
    try { await loadBots(); await loadThreads(); await markSeen(); paint(); loadHealth(); loadGrok(); loadProgress(); }
    catch (e) { toast(e.message, 3000); }
  }
  async function select(id, { panel: openPanel = false } = {}) {
    if (id === v.sel && v.bots.length) { if (openPanel) { v.panelOpen = true; paintPanel(); } return; }
    v.sel = id; v.thread = undefined; v.autoPick = true; v.mem = null; v.skills = null; v.soul = undefined; v.eff = null; v.health = null; v.healthAt = 0; v.sh = null; v.sskills = null; v.sync = null; v.pbHtml = null; v.panelOpen = !!openPanel; v.renaming = false;
    v.progress = null; v.progressAt = 0; v.wantNew = false;
    v.gpanel = null; v.gpanelId = null; v.gpanelAt = 0;
    onSelect(id);
    history.replaceState(null, '', `/?bots=1${id ? `&bot=${encodeURIComponent(id)}` : ''}`);
    paint(); await refresh(); loadPanel();
  }
  // The manual refresh button asks the webhook bot to push its history (POST /api/bots/:id/sync-request). Nothing asks
  // automatically on open or select: the watcher feeds the mirror on its own (zero tokens), the button is the only request.
  async function requestSync(force) {
    const b = bot();
    if (!b || b.type !== 'webhook') return;
    const btn = $('[data-gb-sync]');
    if (force) btn?.classList.add('spin');
    clearTimeout(v.syncSpin);
    try {
      const j = await api(`/api/bots/${b.id}/sync-request`, { method: 'POST', body: force ? { force: true } : {} });
      if (force && j.status === 'failed') toast(j.error || 'sync request failed', 4000);
      if (force && j.status === 'throttled') btn?.classList.remove('spin');
      else if (force) v.syncSpin = setTimeout(() => btn?.classList.remove('spin'), j.status === 'requested' ? 15000 : 0);   // cleared sooner by the /ws/status bots update
    } catch (e) { if (force) { toast(e.message, 4000); btn?.classList.remove('spin'); } }
  }
  const syncArrived = () => { clearTimeout(v.syncSpin); $('[data-gb-sync]')?.classList.remove('spin'); };

  // Rename in place: the pencil turns the chip into an input; Enter saves, Escape or an empty name keeps the old title.
  function startThreadRename(id) {
    const th = v.threads.find((x) => x.id === id);
    const wrap = th && root.querySelector(`[data-thwrap="${CSS.escape(id)}"]`);
    if (!wrap) return;
    wrap.innerHTML = `<input class="bt-th-in" maxlength="80" value="${esc(th.title)}" aria-label="Thread name">`;
    const inp = wrap.querySelector('input');
    let done = false;
    v.renaming = true;
    const finish = async (save) => {
      if (done) return; done = true;
      const title = inp.value.trim();
      if (save && title && title !== th.title) {
        try {
          const j = await api(`/api/bots/${v.sel}/thread`, { method: 'POST', body: { thread: id, title } });
          v.threads = v.threads.map((x) => (x.id === id ? { ...x, title: j.thread.title } : x));
          toast('thread renamed', 1500);
        } catch (er) { toast(er.message, 4000); }
      }
      v.renaming = false;
      paint();
    };
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    inp.addEventListener('blur', () => finish(true));
    inp.focus(); inp.select();
  }

  // The message bar's Send and the lost-turn Retry: the text goes to the thread on screen (none = a new thread).
  async function sendText(text) {
    const b = bot();
    if (!b || b.disabled) throw new Error('no bot to send to');
    let thread = v.thread;
    if (!thread && b.type === 'webhook' && !v.wantNew && v.threads.length) thread = v.threads[0].id;   // not when "+ New thread" was picked
    const j = await api(`/api/bots/${b.id}/send`, { method: 'POST', body: { text, ...(thread ? { thread } : {}) } });
    v.thread = j.thread; v.autoPick = false; v.wantNew = false;
    clearTimeout(v.timer); tick();                    // poll fast from now on: the bot is working
    return j;
  }

  // Stop the turn of the thread on screen (the bubble's Stop, Escape in the bar); its queued messages run next.
  async function stopTurn() {
    const b = bot();
    if (!b || !v.thread || !(b.runningThreads || []).includes(v.thread)) return false;
    await api(`/api/bots/${b.id}/stop`, { method: 'POST', body: { thread: v.thread } });
    clearTimeout(v.timer); tick();
    return true;
  }

  // the picks of a choice dialog, read from its buttons and Other fields; Send is on once every question has an answer
  function askPicks(card, questions) {
    return questions.map((_, i) => ({
      picked: [...card.querySelectorAll(`[data-q="${i}"] [data-opt][aria-pressed="true"]`)].map((o) => Number(o.dataset.opt.split(':')[1])),
      other: card.querySelector(`[data-other="${i}"]`)?.value || '',
    }));
  }
  function askReady(card, questions) {
    const send = card.querySelector('[data-ask-send]');
    if (send) send.disabled = !answerOf(questions, askPicks(card, questions));
  }
  root.addEventListener('input', (e) => {
    const card = e.target.closest?.('[data-ask]');
    const m = card && v.msgs.find((x) => x.id === card.dataset.ask);
    if (m) askReady(card, choicesOf(splitStatus(m.text).body).questions);
  });
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !e.target.matches?.('[data-other]')) return;
    e.preventDefault();
    e.target.closest('[data-ask]')?.querySelector('[data-ask-send]:not(:disabled)')?.click();
  });
  root.addEventListener('click', async (e) => {
    if (e.target.closest('[data-gb-sync]')) { requestSync(true); return; }
    const t = e.target.closest('button'); if (!t) return;
    const b = bot();
    // the shared fallback chain: add a row, remove one, keep the numbers and the 5-row cap right (values are read on Save)
    if (isShared() && ('fbAdd' in t.dataset || 'fbDel' in t.dataset)) {
      const box = t.closest('[data-shared-models]'); if (!box) return;
      const rows = () => [...box.querySelectorAll('[data-fb-row]')];
      if ('fbAdd' in t.dataset) {
        if (rows().length >= 5) return toast('at most 5 fallbacks', 2500);
        const first = (v.models || [])[0] || { id: 'MiniMax-M3' };
        box.querySelector('[data-fb-rows]').insertAdjacentHTML('beforeend', fallbackRowHtml({ model: first.id, enabled: true }, v.models, { num: rows().length + 1 }));
      } else t.closest('[data-fb-row]')?.remove();
      const left = rows();
      left.forEach((r, i) => {
        r.querySelector('.bt-fbnum').textContent = i + 1;
        r.querySelector('[data-fb-model]')?.setAttribute('aria-label', `Fallback ${i + 1} model`);
        r.querySelector('[data-fb-del]')?.setAttribute('aria-label', `Remove fallback ${i + 1}`);
      });
      const add = box.querySelector('[data-fb-add]'); if (add) add.disabled = left.length >= 5;
      return;
    }
    // the goals list: add an empty row, or remove one, keeping at least one row (values are read on Save)
    if (!isShared() && ('goalAdd' in t.dataset || 'goalDel' in t.dataset)) {
      const box = t.closest('[data-goals]'); if (!box) return;
      const rows = () => [...box.querySelectorAll('[data-goal-row]')];
      if ('goalAdd' in t.dataset) {
        if (rows().length >= MAX_GOALS) return toast(`at most ${MAX_GOALS} goals`, 2500);
        box.querySelector('[data-goal-rows]').insertAdjacentHTML('beforeend', goalRowHtml('', rows().length + 1));
        rows().at(-1)?.querySelector('input')?.focus();
      } else {
        t.closest('[data-goal-row]')?.remove();
        if (!rows().length) box.querySelector('[data-goal-rows]').insertAdjacentHTML('beforeend', goalRowHtml('', 1));
      }
      rows().forEach((r, i) => {
        r.querySelector('input')?.setAttribute('aria-label', `Goal ${i + 1}`);
        r.querySelector('[data-goal-del]')?.setAttribute('aria-label', `Remove goal ${i + 1}`);
      });
      const add = box.querySelector('[data-goal-add]'); if (add) add.disabled = rows().length >= MAX_GOALS;
      return;
    }
    if (t.dataset.gact) {
      const a = t.dataset.gact;
      if (a === 'close') { v.gprefs.open = false; v.gprefs.wide = false; }
      else if (a === 'names') { v.gprefs.wide = !v.gprefs.wide; }
      else if (a === 'open') { v.gprefs.open = true; }
      keepGrok();
      return paintGrok();
    }
    if (t.dataset.ggo) {
      const k = t.dataset.ggo, same = k === v.gprefs.tab;
      v.gprefs.tab = k; v.gprefs.wide = false; v.gprefs.open = true;
      keepGrok();
      if (!same) { const sc = $('[data-gpanel] .sp-scroll'); if (sc) sc.scrollTop = 0; }
      return paintGrok();
    }
    if (t.dataset.bot !== undefined) return select(t.dataset.bot);
    if ('close' in t.dataset) return handle.close();
    if ('back' in t.dataset && asCard) return handle.close();
    if ('back' in t.dataset) { v.sel = null; history.replaceState(null, '', '/?bots=1'); return paint(); }
    if ('new' in t.dataset) { v.newOpen = true; paintList(); return root.querySelector('[data-new-form] input')?.focus(); }
    if ('newCancel' in t.dataset) { v.newOpen = false; return paintList(); }
    if ('health' in t.dataset) { v.tab = 'routines'; v.panelOpen = true; paintPanel(); return loadHealth(true); }
    if ('panelToggle' in t.dataset) { v.panelOpen = !v.panelOpen; return paintPanel(); }
    if (t.dataset.thClose !== undefined) {
      try {
        await api(`/api/bots/${v.sel}/thread`, { method: 'POST', body: { thread: t.dataset.thClose, closed: true } });
        if (v.thread === t.dataset.thClose) { v.thread = null; v.autoPick = true; }
        toast('thread closed', 1500); await refresh();
      } catch (er) { toast(er.message, 4000); }
      return;
    }
    if (t.dataset.thEdit !== undefined) return startThreadRename(t.dataset.thEdit);
    if (t.dataset.thread !== undefined) { v.thread = t.dataset.thread || null; v.autoPick = false; v.wantNew = !v.thread; v.progress = null; v.progressAt = 0; await refresh(); return focusInput(); }
    if (t.dataset.copyMsg !== undefined) {
      const m = v.msgs.find((x) => x.id === t.dataset.copyMsg);
      if (m) toast((await copyText(m.text)) ? 'reply copied' : 'could not copy the reply', 1600);
      return;
    }
    // a choice dialog (bot-choices.js): a pick toggles; one single-pick question sends on the click, like a bot's buttons
    if (t.dataset.opt !== undefined || 'askSend' in t.dataset) {
      const card = t.closest('[data-ask]'); if (!card || !b) return;
      const m = v.msgs.find((x) => x.id === card.dataset.ask); if (!m) return;
      const { questions } = choicesOf(splitStatus(m.text).body);
      if (t.dataset.opt !== undefined) {
        const [qi] = t.dataset.opt.split(':').map(Number);
        const q = questions[qi]; if (!q) return;
        if (!q.multi) card.querySelectorAll(`[data-q="${qi}"] [data-opt]`).forEach((o) => { if (o !== t) o.setAttribute('aria-pressed', 'false'); });
        t.setAttribute('aria-pressed', String(t.getAttribute('aria-pressed') !== 'true'));
        if (!sendsOnClick(questions)) return askReady(card, questions);
      }
      const text = answerOf(questions, askPicks(card, questions));
      if (!text) return askReady(card, questions);
      card.querySelectorAll('button, input').forEach((x) => { x.disabled = true; });
      try { await sendText(text); }
      catch (er) { toast(er.message, 4000); card.querySelectorAll('button, input').forEach((x) => { x.disabled = false; }); askReady(card, questions); }
      return;
    }
    if ('stop' in t.dataset) { t.disabled = true; t.textContent = 'Stopping…'; try { await stopTurn(); } catch (er) { toast(er.message, 4000); } return; }
    if (t.dataset.unqueue !== undefined && b) {
      try { await api(`/api/bots/${b.id}/queue`, { method: 'POST', body: { thread: v.thread, remove: t.dataset.unqueue } }); await refresh(); }
      catch (er) { toast(er.message, 4000); }
      return;
    }
    // the lost-turn bubble: send the owner's message to the thread again, without retyping it (owner 2026-12-07)
    if (t.dataset.retry !== undefined) {
      const m = v.msgs.find((x) => x.id === t.dataset.retry);
      if (!m) return;
      t.disabled = true; t.textContent = 'Sending…';
      try { await sendText(m.text); toast('sent again', 1500); }
      catch (er) { toast(er.message, 4000); t.disabled = false; t.textContent = 'Retry'; }
      return;
    }
    if ('railToggle' in t.dataset) { v.railWide = !v.railWide; return paintPanel(); }
    if (t.dataset.ptab) { v.tab = t.dataset.ptab; v.railWide = false; paintPanel(); return loadPanel(); }
    if (t.dataset.stab) { v.stab = t.dataset.stab; paintChat(); return loadShared(); }
    if ('openShared' in t.dataset) return select(SHARED_ID);
    if ('memClear' in t.dataset && b) {
      if (!confirm(`Clear the memory of ${b.label}? It forgets what it saved (MEMORY.md and USER.md). This cannot be undone.`)) return;
      try { v.mem = await api(`/api/bots/${b.id}/memory/clear`, { method: 'POST', body: { confirm: b.id } }); toast('memory cleared', 2000); } catch (er) { toast(er.message, 4000); }
      return paintPanel();
    }
    if ('delete' in t.dataset && b) {
      if (!confirm(`Delete ${b.label}? Its Hermes profile (memory, skills, sessions) and its threads here are removed. This cannot be undone.`)) return;
      t.disabled = true;
      try { await api(`/api/bots/${b.id}`, { method: 'DELETE', body: { confirm: b.id } }); toast(`${b.label} deleted`, 2500); v.sel = null; history.replaceState(null, '', '/?bots=1'); await refresh(); }
      catch (er) { toast(er.message, 5000); t.disabled = false; }
    }
  });
  root.addEventListener('change', async (e) => {
    const x = e.target;
    if (isShared() && v.sh) {
      const sh = v.sh.shared;
      if (x.matches('[data-stool]')) return putShared({ toolsets: [...root.querySelectorAll('[data-stool]')].filter((i) => i.checked).map((i) => i.dataset.stool) });
      if (x.matches('[data-readonly]')) {
        if (!x.checked && !confirm('Lift read-only? Each bot\'s own switches can then turn on write tools (files, terminal, browser) on the Hermes host.')) { x.checked = true; return; }
        return putShared({ readOnly: x.checked });
      }
      if (x.matches('[data-sconn]')) return putShared({ connectors: sh.connectors.map((c) => (c.id === x.dataset.sconn ? { ...c, enabled: x.checked } : c)) });
      return;
    }
    const b = bot(); if (!b) return;
    if (x.matches('[data-conn]')) {
      const off = new Set((v.eff?.connectors || []).filter((c) => c.off === 'bot').map((c) => c.id));
      if (x.checked) off.delete(x.dataset.conn); else off.add(x.dataset.conn);
      try { Object.assign(b, (await api(`/api/bots/${b.id}/settings`, { method: 'POST', body: { connectorsOff: [...off] } })).bot); await loadEff(b); toast('connectors saved: used from the next message', 2000); }
      catch (er) { toast(er.message, 4000); x.checked = !x.checked; }
      return paintPanel();
    }
    const c = x.closest('[data-tool]'); if (!c) return;
    const on = [...root.querySelectorAll('[data-tool]')].filter((x) => x.checked).map((x) => x.dataset.tool);
    if (!on.length) { c.checked = true; return toast('keep at least one toolset', 2500); }
    try { Object.assign(b, (await api(`/api/bots/${b.id}/settings`, { method: 'POST', body: { toolsets: on } })).bot); await loadEff(b); toast('tools saved: used from the next message', 2000); }
    catch (er) { toast(er.message, 4000); c.checked = !c.checked; }
    paintPanel();
  });
  root.addEventListener('submit', async (e) => {
    const f = e.target; const b = bot();
    e.preventDefault();
    if ('newForm' in f.dataset) {
      const label = f.label.value.trim(), project = f.project.value.trim();
      if (!label) return;
      v.creating = true; paintList();
      try { const j = await api('/api/bots', { method: 'POST', body: { label, ...(project ? { project } : {}) } }); v.creating = false; v.newOpen = false; toast(`${j.bot.label} created`, 2000); return select(j.bot.id); }
      catch (er) { v.creating = false; paintList(); return toast(er.message, 6000); }
    }
    if (isShared() && v.sh) {
      const sh = v.sh.shared;
      if ('sharedSoul' in f.dataset) return putShared({ soul: f.soul.value });
      if ('sharedModels' in f.dataset) {
        const m = (v.models || []).find((x) => x.id === f.main.value);
        const fallbacks = [...f.querySelectorAll('[data-fb-row]')].map((r) => {
          const model = r.querySelector('[data-fb-model]')?.value || '';
          const same = model === r.dataset.fbOrig;
          const orig = (sh.models.fallbacks || []).find((x) => x.model === r.dataset.fbOrig) || {};
          const cat = (v.models || []).find((x) => x.id === model);
          const fb = { provider: cat?.provider || (same ? orig.provider : null) || sh.models.main.provider || 'minimax', model, enabled: !!r.querySelector('[data-fb-on]')?.checked };
          if (r.dataset.fbNote && same) fb.note = r.dataset.fbNote;   // the note belongs to that model's slot
          return fb;
        });
        return putShared({ models: { main: { provider: m?.provider || sh.models.main.provider, model: f.main.value }, fallbacks } });
      }
      if ('sharedConn' in f.dataset) {
        let list; try { list = JSON.parse(f.json.value); } catch (er) { return toast(`not valid JSON: ${er.message}`, 5000); }
        return putShared({ connectors: list });
      }
      return;
    }
    if ('settings' in f.dataset && b) {
      const soul = v.soul && f.soul.value.trim() !== (v.soul.own || '') ? f.soul.value : null;
      try {
        Object.assign(b, (await api(`/api/bots/${b.id}/settings`, { method: 'POST', body: { label: f.label.value, project: f.project.value, model: f.model.value, ...(f.color?.value ? { color: f.color.value } : {}) } })).bot);
        if (soul !== null) v.soul = await api(`/api/bots/${b.id}/soul`, { method: 'PUT', body: { soul } });
        await loadEff(b); toast('saved', 1500); document.activeElement?.blur(); paint();
      } catch (er) { toast(er.message, 4000); }
      return;
    }
    if ('goals' in f.dataset && b) {
      const goals = [...f.querySelectorAll('[data-goal-row] input')].map((i) => i.value);
      try { Object.assign(b, (await api(`/api/bots/${b.id}/settings`, { method: 'POST', body: { goals } })).bot); toast('goals saved', 1500); document.activeElement?.blur(); v.pbHtml = null; paint(); }
      catch (er) { toast(er.message, 4000); }
    }
  });
  // poll: fast while a turn runs, slower otherwise
  const tick = async () => { if (v.dead) return; await refresh(); v.timer = setTimeout(tick, v.bots.some((b) => b.status === 'working') ? 2500 : 8000); };
  function stop() { clearTimeout(v.timer); }
  const onVis = () => { if (!document.hidden) refresh(); };
  document.addEventListener('visibilitychange', onVis);
  const onMq = () => { paintGrok(); loadGrok(true); };
  if (mq.addEventListener) mq.addEventListener('change', onMq);
  const handle = {
    el: root,
    close() { v.dead = true; stop(); document.removeEventListener('visibilitychange', onVis); if (mq.removeEventListener) mq.removeEventListener('change', onMq); root.remove(); if (/[?&]bots=1/.test(location.search)) history.replaceState(null, '', '/'); onClose(); },
    select,
    selected: () => v.sel,
    usage: () => v.usage,
    thread: () => v.thread || null,
    // the message bar's Send: the text goes to the thread on screen (none = a new thread); throws the server's reason
    async send(text) { return sendText(text); },
    stop: () => stopTurn(),
    // a pushed change (a webhook bot's reply over /ws/status): repaint now instead of at the next poll
    refresh: () => { syncArrived(); return v.dead ? null : refresh(); },
  };
  (async () => {
    paint(); await tick(); loadPanel();
  })();
  return handle;
}
