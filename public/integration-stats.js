// Integration time statistics (owner 2026-11-29: "the integrations time statistics should be shown somewhere to see if our min max
// average integration is good"). Pure: the server computes them from the lane's requests (GET /api/integration/stats), the
// Integration view renders them. Times in minutes. A cancelled request did no lane work: it is left out.
import { icon } from './icons.js';

const toMs = (s) => { const n = Date.parse(String(s || '')); return Number.isFinite(n) ? n : null; };
const OK = new Set(['merged', 'deployed', 'merged_ci_superseded']);
const round1 = (x) => Math.round(x * 10) / 10;

// nearest-rank percentile of a sorted array
const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];

export function summarize(mins) {
  const v = mins.filter((x) => Number.isFinite(x) && x >= 0).sort((a, b) => a - b);
  if (!v.length) return null;
  return { n: v.length, min: round1(v[0]), median: round1(pct(v, 0.5)), avg: round1(v.reduce((a, b) => a + b, 0) / v.length), p90: round1(pct(v, 0.9)), max: round1(v.at(-1)) };
}

// requests: lane records ({ repo, state, createdAt, startedAt, endedAt }). Counts the requests that ENDED inside the window.
export function integrationStats(requests, { now = Date.now(), windows = [1, 7] } = {}) {
  const out = { at: new Date(now).toISOString(), windows: [] };
  for (const days of windows) {
    const from = now - days * 86_400_000;
    const byRepo = new Map();
    for (const r of requests || []) {
      const end = toMs(r?.endedAt);
      if (end == null || end < from || end > now || r.state === 'cancelled' || !r.repo) continue;
      const g = byRepo.get(r.repo) || { repo: r.repo, n: 0, ok: 0, queue: [], work: [], total: [] };
      const c = toMs(r.createdAt), s = toMs(r.startedAt);
      g.n += 1; if (OK.has(r.state)) g.ok += 1;
      if (c != null && s != null) g.queue.push((s - c) / 60000);
      if (s != null) g.work.push((end - s) / 60000);
      if (c != null) g.total.push((end - c) / 60000);
      byRepo.set(r.repo, g);
    }
    out.windows.push({ days, repos: [...byRepo.values()].sort((a, b) => a.repo.localeCompare(b.repo))
      .map((g) => ({ repo: g.repo, n: g.n, merged: g.ok, queue: summarize(g.queue), work: summarize(g.work), total: summarize(g.total) })) });
  }
  return out;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const m = (x) => (x == null ? '—' : x < 60 ? `${x}m` : `${Math.floor(x / 60)}h${String(Math.round(x % 60)).padStart(2, '0')}`);

// One compact block, folded by default (owner 2026-12-04: "more compact, to see if we have a bottleneck, collapsed by default so
// the approvals stay fast"). The folded line already answers the question: per window, "ok" or where the time goes (queue wait or
// lane work, from the averages). Open: ONE table, a row per window and repo, wait and work side by side (median / 90%).
// `collapsed` is the set (or array) of keys the caller remembers; the caller seeds it with 'stats' so the block starts folded.
const BIG = 1;   // minutes of average wait or work below which a window is "ok" (nothing to chase)
export function bottleneck(w) {
  let worst = null;
  for (const g of w.repos) {
    const q = g.queue?.avg ?? 0, k = g.work?.avg ?? 0, t = Math.max(q, k);
    if (t >= BIG && (!worst || t > worst.t)) worst = { repo: g.repo, kind: q >= k ? 'queue' : 'work', q, k, t };
  }
  return worst;
}
export function statsHtml(stats, { collapsed = null } = {}) {
  if (!stats?.windows?.length) return '';
  const folded = collapsed instanceof Set ? collapsed.has('stats') : Array.isArray(collapsed) ? collapsed.includes('stats') : false;
  const label = (w) => (w.days === 1 ? '24h' : `${w.days}d`);
  const chips = stats.windows.map((w) => {
    if (!w.repos.length) return `<span class="iv-chip dim">${label(w)} none</span>`;
    const b = bottleneck(w);
    return b ? `<span class="iv-chip is-warn" title="${esc(b.repo)}: average wait ${b.q}m, lane work ${b.k}m">${label(w)} ${b.kind === 'queue' ? 'queue-bound' : 'work-bound'} ${esc(b.repo)} ${b.kind === 'queue' ? b.q : b.k}m</span>`
      : `<span class="iv-chip is-ok">${label(w)} ok</span>`;
  }).join('');
  const rows = stats.windows.flatMap((w) => w.repos.map((g, i) =>
    `<tr${i ? '' : ' class="is-first"'}><td>${i ? '' : label(w)}</td><td>${esc(g.repo)}<br><span class="dim">${g.n} done, ${g.n ? Math.round((100 * g.merged) / g.n) : 0}% merged</span></td>`
    + `<td>${m(g.queue?.median)} / ${m(g.queue?.p90)}</td><td>${m(g.work?.median)} / ${m(g.work?.p90)}</td><td>${m(g.total?.avg)}</td><td>${m(g.total?.max)}</td></tr>`)).join('');
  const body = rows ? `<div class="iv-stats-wrap"><table class="iv-stats"><thead><tr><th></th><th>repo</th><th>wait med / 90%</th><th>work med / 90%</th><th>avg</th><th>max</th></tr></thead><tbody>${rows}</tbody></table></div>`
    : '<div class="sheet-empty">no integration ended in these windows</div>';
  return `<details class="lv-env is-stats iv-fold" data-iv-fold="stats"${folded ? '' : ' open'}><summary class="iv-fold-sum"><h3 class="lv-h">${icon('timer', 13)} integration time</h3>${chips}</summary><div class="iv-fold-body">${body}</div></details>`;
}
