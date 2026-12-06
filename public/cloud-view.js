// Cloud rows of History (cloud group with a cloud badge, where filter; /?cloud=1 opens History on cloud, owner 2026-12-06): read-only list of the Claude Code cloud sessions started with scripts/cloud-start
// and the Codex Cloud tasks started with scripts/codex-cloud-start (docs/CLOUD.md). Pure HTML builders for
// GET /api/cloud-sessions; no DOM, no fetch (unit tested). One row per session: label,
// repo and base branch, who started it, when, the task's first line, "open" for one that has a card here (never a link to claude.ai,
// owner 2026-12-01), and the hand-off (the integration request queued with --mac cloud-<label>) when there is one.
import { icon } from './icons.js';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const BAD = ['returned', 'returned_after_deploy', 'merged_ci_red', 'deploy_failed', 'cancelled'];

export function fmtAgo(iso, now) {
  const t = Date.parse(String(iso || ''));
  if (!Number.isFinite(t)) return '—';
  const m = Math.max(0, (now - t) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${Math.round(m)}m ago`;
  if (m < 48 * 60) return `${Math.floor(m / 60)}h${String(Math.round(m % 60)).padStart(2, '0')} ago`;
  return `${Math.round(m / 1440)}d ago`;
}

export function handoffHtml(h) {
  if (!h) return '<span class="lv-c cv-meta" title="No integrate request with --mac cloud-&lt;label&gt; yet">not handed back yet</span>';
  const bad = BAD.includes(h.state);
  return `<span class="lv-c${bad ? ' lv-amber' : ''}" title="${esc(h.branch || '')}">${esc(h.id)} · ${esc(String(h.state || '').replace(/_/g, ' '))}</span>`;
}

export function rowHtml(c, { now = Date.now(), cardOf = () => null } = {}) {
  const card = c.url ? cardOf(c.url) : null;   // the card's name; none: archived, older than the list window or on another login
  const link = card ? `<button class="sbtn cv-open" data-cv-open="${esc(card)}">${icon('cloud', 13)} open</button>` : '';
  const codex = c.kind === 'codex';   // a task on OpenAI's Codex Cloud: no card and no lane hand-off, tracked with the CLI
  return `<div class="lv-row cv-row" data-cv="${esc(c.id)}">`
    + `<div class="lv-res"><b class="lv-c">${esc(c.label)}</b><span class="lv-badge">${esc(codex ? `codex · ${c.env || 'env'}` : (c.repo || '?'))}</span><span class="grow"></span>${link}</div>`
    + `<div class="lv-c">${esc(c.task || '')}</div>`
    + `<div class="lv-c cv-meta">${esc(fmtAgo(c.at, now))} · by ${esc(c.by || '?')} · from ${esc(c.base || '?')}</div>`
    + (codex
      ? `<div class="lv-res"><span class="lv-k">track</span><span class="lv-c">codex cloud status ${esc(c.id)}</span></div>`
      : `<div class="lv-res"><span class="lv-k">hand-off</span>${handoffHtml(c.handoff)}</div>`)
    + '</div>';
}

export function viewHtml(data, { now = Date.now(), cardOf } = {}) {
  if (!data || data.ok === false) return `<div class="sheet-empty">${esc(data?.error || 'cloud sessions unavailable')}</div>`;
  const items = data.sessions || [];
  const head = '<div class="lv-auth cv-meta">Claude Code sessions on Anthropic VMs (cloud-start) and Codex Cloud tasks (codex-cloud-start). Open a Claude one to read and answer it here.</div>';
  if (!items.length) return `${head}<div class="sheet-empty">No cloud session started yet.</div>`;
  return head + items.map((c) => rowHtml(c, { now, cardOf })).join('');
}
