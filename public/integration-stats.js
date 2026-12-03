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

// One compact table per window: a row per repo and measure. "90%" = nine in ten took at most that long.
// Every section folds away (owner 2026-12-03: "all sections must be collapsible"): the whole block, then each window;
// `collapsed` is the set (or array) of folded keys the caller remembers across repaints.
export function statsHtml(stats, { collapsed = null } = {}) {
  if (!stats?.windows?.length) return '';
  const isFolded = (key) => (collapsed instanceof Set ? collapsed.has(key) : Array.isArray(collapsed) ? collapsed.includes(key) : false);
  const fold = (key, cls, head, body) => `<details class="${cls} iv-fold" data-iv-fold="${esc(key)}"${isFolded(key) ? '' : ' open'}><summary class="iv-fold-sum">${head}</summary><div class="iv-fold-body">${body}</div></details>`;
  const rows = (w) => w.repos.flatMap((g) => [['total', g.total], ['queue wait', g.queue], ['lane work', g.work]].map(([label, s], i) =>
    `<tr${i ? '' : ' class="is-first"'}><td>${i ? '' : `${esc(g.repo)}<br><span class="dim">${g.n} done, ${g.n ? Math.round((100 * g.merged) / g.n) : 0}% merged</span>`}</td>`
    + `<td>${label}</td><td>${m(s?.min)}</td><td>${m(s?.median)}</td><td>${m(s?.avg)}</td><td>${m(s?.p90)}</td><td>${m(s?.max)}</td></tr>`)).join('');
  return fold('stats', 'lv-env is-stats', `<h3 class="lv-h">${icon('timer', 13)} integration time</h3>`,
    stats.windows.map((w) => fold(`stats:${w.days}`, 'lv-sub', `<h4 class="lv-h">last ${w.days === 1 ? '24 h' : `${w.days} days`}</h4>`,
      w.repos.length ? `<div class="iv-stats-wrap"><table class="iv-stats"><thead><tr><th>repo</th><th></th><th>min</th><th>median</th><th>avg</th><th>90%</th><th>max</th></tr></thead><tbody>${rows(w)}</tbody></table></div>`
        : '<div class="sheet-empty">no integration ended in this window</div>')).join(''));
}
