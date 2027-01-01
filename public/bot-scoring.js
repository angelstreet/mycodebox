// Bot scoring page (public/bot-scoring.html): layout and labels match the approved Bot scoring mockup.
// Pure render functions are exported for the unit tests; the DOM bootstrap at the bottom runs only in a browser.
const DASH = '—';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const show = (v) => (v == null ? DASH : esc(v));
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const fresh = (v) => { const n = num(v); return n == null ? null : Math.max(0, n); };
const count = (v) => fresh(v) ?? 0;
const pctText = (v) => { const n = fresh(v); return n == null ? DASH : `${Math.round(n)}%`; };
const tone = (s) => (s == null ? 'm' : s >= 80 ? 'g' : s >= 70 ? 'y' : 'r');
const barColor = (s) => (s == null ? 'var(--dim)' : s >= 80 ? 'var(--green)' : s >= 70 ? 'var(--accent)' : 'var(--red)');
const deltaText = (v) => { const n = num(v); return n == null ? DASH : n >= 0 ? `+${n}` : String(n); };
const deltaClass = (v) => { const n = num(v); return n == null ? 'muted' : n >= 0 ? 'delta pos' : 'delta neg'; };
const latestFinite = (arr) => { for (let i = arr.length - 1; i >= 0; i--) { const n = num(arr[i]); if (n != null) return n; } return null; };
const scoreOf = (b, mode) => {
  if (mode === 'daily') return num(b?.daily?.score) ?? num(b?.weekly?.score);
  if (mode === 'monthly') return latestFinite(Array.isArray(b?.monthly?.weeks) ? b.monthly.weeks : []);
  return num(b?.weekly?.score);
};

const SOURCE_LABELS = { hermes: 'Hermes', boss: 'Boss' };
const sourceTag = (s) => (SOURCE_LABELS[s?.source] ? `<em class="src"${s.computedAt ? ` title="${esc(s.computedAt)}"` : ''}>${SOURCE_LABELS[s.source]}</em>` : '');

export function sparkline(vals) {
  const nums = Array.isArray(vals) ? vals.map((v) => num(v)) : [];
  const present = nums.map((v, i) => ({ v, i })).filter((p) => p.v != null);
  if (present.length < 2) return '';
  const w = 72, h = 18, pad = 2, min = 55, max = 95;
  const x = (i) => pad + (i * (w - pad * 2)) / (nums.length - 1);
  const y = (v) => h - pad - ((Math.max(min, Math.min(max, v)) - min) / (max - min)) * (h - pad * 2);
  const pts = present.map((p) => `${x(p.i).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ');
  const col = present[present.length - 1].v >= present[0].v ? '#22c55e' : '#ef4444';
  return `<svg class="spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><polyline fill="none" stroke="${col}" stroke-width="1.6" points="${pts}"/></svg>`;
}

export function renderKpis(kpis = {}) {
  const app = count(kpis?.alignment?.approved), ref = count(kpis?.alignment?.refused);
  const fleet = num(kpis?.fleetAvg);
  const quota = num(kpis?.quotaFillPct);
  const align = num(kpis?.alignment?.pct);
  return `
    <div class="kpi"><span class="kpi-label">Fleet</span><span class="kpi-val">${fleet == null ? DASH : Math.round(fleet)}<span>/100</span></span></div>
    <div class="kpi"><span class="kpi-label">Quota fill</span><span class="kpi-val">${quota == null ? DASH : `${Math.round(quota)}%`}<span>${count(kpis?.bgPausable)} bg</span></span></div>
    <div class="kpi"><span class="kpi-label">User bugs</span><span class="kpi-val">${count(kpis?.userBugsWeek)}<span>/wk</span></span></div>
    <div class="kpi"><span class="kpi-label">Alignment</span><span class="kpi-val">${align == null ? DASH : `${Math.round(align)}%`}<span>${app}+ ${ref}-</span></span></div>
  `;
}

export function renderQuotas(quotas = []) {
  return (Array.isArray(quotas) ? quotas : []).map((q) => {
    const p = fresh(q?.pct);
    const extra = [q?.resetsIn ? String(q.resetsIn) : '', count(q?.bg) > 0 ? `${count(q.bg)} bg` : ''].filter(Boolean).join(' · ');
    return `
    <div class="quota">
      <div class="quota-head">
        <span class="quota-name">${show(q?.name)}</span>
        <span class="quota-meta">${p == null ? DASH : `${Math.round(Math.min(100, p))}%`}${extra ? `<em>${esc(extra)}</em>` : ''}</span>
      </div>
      <div class="bar-track">${p == null ? '' : `<div class="bar-fill ${esc(q?.cls || '')}" style="width:${Math.min(100, p)}%"></div>`}</div>
    </div>
  `;
  }).join('');
}

export function renderTable(data, mode = 'weekly', selectedId = '') {
  const bots = [...(Array.isArray(data?.bots) ? data.bots : [])].sort((a, b) => {
    const sa = scoreOf(a, mode), sb = scoreOf(b, mode);
    return (sb ?? -Infinity) - (sa ?? -Infinity);
  });
  const rowCls = (b) => `bot-row${b.id === selectedId ? ' selected' : ''}`;
  const botCell = (b, tn) => `<td><span class="bot-cell"><i class="status-dot ${tn}"></i>${esc(b.name)}${sourceTag(b[mode])}</span></td>`;
  const idAttr = (b) => `data-id="${esc(b.id)}"`;

  if (mode === 'daily') {
    const rows = bots.map((b) => {
      const d = b.daily || {};
      const s = num(d.score);
      const tn = tone(s);
      const pulse = d.pulse === 'ok' || d.pulse === 'watch' || d.pulse === 'alert' ? d.pulse : null;
      const pCls = pulse === 'ok' ? 'g' : pulse === 'watch' ? 'accent' : pulse === 'alert' ? 'r' : '';
      const bugs = count(d.userBugs);
      const bg = count(d.bg);
      return `
            <tr class="${rowCls(b)}" ${idAttr(b)}>
              ${botCell(b, tn)}
              <td><span class="score-num ${tn}">${s == null ? DASH : s}</span></td>
              <td>${count(d.goals)}</td>
              <td>${pctText(d.quota)}</td>
              <td><span class="pill ${bg > 0 ? 'accent' : ''}">${bg}</span></td>
              <td>${pctText(d.archivedPct)}</td>
              <td class="${bugs > 1 ? 'delta neg' : ''}">${bugs}</td>
              <td>${pulse ? `<span class="pill ${pCls}">${esc(pulse)}</span>` : `<span class="pill">${DASH}</span>`}</td>
            </tr>`;
    }).join('');
    return `
      <thead>
        <tr>
          <th>Bot</th>
          <th>Score</th>
          <th>Goals</th>
          <th>Quota</th>
          <th>bg-pausable</th>
          <th>Archived</th>
          <th>User bugs</th>
          <th>Status</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>`;
  }

  if (mode === 'monthly') {
    const rows = bots.map((b) => {
      const m = b.monthly || {};
      const w = Array.isArray(m.weeks) ? [0, 1, 2, 3].map((i) => num(m.weeks[i])) : [null, null, null, null];
      const tn = tone(latestFinite(w));
      const d30 = num(m.delta);
      return `
            <tr class="${rowCls(b)}" ${idAttr(b)}>
              ${botCell(b, tn)}
              <td class="muted">${show(w[0])}</td>
              <td class="muted">${show(w[1])}</td>
              <td class="muted">${show(w[2])}</td>
              <td><span class="score-num ${tn}">${show(w[3])}</span></td>
              <td>${sparkline(w) || `<span class="muted">${DASH}</span>`}</td>
              <td class="${deltaClass(d30)}">${deltaText(d30)}</td>
            </tr>`;
    }).join('');
    return `
      <thead>
        <tr>
          <th>Bot</th>
          <th>W1</th>
          <th>W2</th>
          <th>W3</th>
          <th>W4</th>
          <th>Trend</th>
          <th>Δ 30d</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>`;
  }

  const rows = bots.map((b) => {
    const wk = b.weekly || {};
    const p = wk.pillars || {};
    const s = num(wk.score);
    const tn = tone(s);
    const delta = num(wk.delta);
    return `
            <tr class="${rowCls(b)}" ${idAttr(b)}>
              ${botCell(b, tn)}
              <td>
                <span class="score-wrap">
                  <span class="mini-bar"><i style="width:${s == null ? 0 : Math.max(0, Math.min(100, s))}%;background:${barColor(s)}"></i></span>
                  <span class="score-num ${tn}">${s == null ? DASH : s}</span>
                </span>
              </td>
              <td>${show(num(p.delivery))}</td>
              <td>${show(num(p.usage))}</td>
              <td>${show(num(p.autonomy))}</td>
              <td>${show(num(p.alignment))}</td>
              <td class="${deltaClass(delta)}">${deltaText(delta)}</td>
            </tr>`;
  }).join('');
  return `
      <thead>
        <tr>
          <th>Bot</th>
          <th>Score</th>
          <th>Delivery /35</th>
          <th>Usage /25</th>
          <th>Autonomy /20</th>
          <th>Alignment /20</th>
          <th>Δ</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>`;
}

export function renderDetail(data, selectedId = '') {
  const bots = Array.isArray(data?.bots) ? data.bots : [];
  const b = bots.find((x) => x?.id === selectedId) || bots[0];
  if (!b) return '';
  const wk = b.weekly || {};
  const p = wk.pillars || {};
  const d = wk.detail || {};
  const s = num(wk.score);
  const pillar = (v, max) => `<b>${v == null ? DASH : esc(v)}/${max}</b>`;
  const share = d.cloudShare;
  const claimed = d.cloudFirst === true ? 'yes' : d.cloudFirst === false ? 'no' : DASH;
  const cloud = num(share?.pct) == null ? claimed : `${esc(share.pct)}% (${esc(share.cloud)}/${esc(share.total)})`;
  return `
    <div class="detail-head">
      <div class="detail-name">${esc(b.name)}</div>
      <div class="detail-score">${s == null ? DASH : s}<span style="font-size:12px;color:var(--muted);font-weight:400"> /100</span></div>
    </div>
    <div class="detail-col">
      <div class="detail-col-head"><span>Delivery</span>${pillar(num(p.delivery), 35)}</div>
      <div class="kv"><span>Goals</span><b>${count(d.goals)}</b></div>
      <div class="kv"><span>Post-done bugs</span><b>${count(d.postBugs)}</b></div>
      <div class="kv"><span>User bug fixes</span><b>${count(d.userBugs)}</b></div>
    </div>
    <div class="detail-col">
      <div class="detail-col-head"><span>Usage</span>${pillar(num(p.usage), 25)}</div>
      <div class="kv"><span>Per task</span><b>${num(d.perTask) == null ? DASH : `${esc(d.perTask)}x`}</b></div>
      <div class="kv"><span>Quota fill</span><b>${pctText(d.quota)}</b></div>
      <div class="kv"><span>bg-pausable</span><b>${count(d.bg)}</b></div>
    </div>
    <div class="detail-col">
      <div class="detail-col-head"><span>Autonomy</span>${pillar(num(p.autonomy), 20)}</div>
      <div class="kv"><span>Overrides</span><b>${count(d.overrides)}</b></div>
      <div class="kv"><span>Archived</span><b>${pctText(d.archivedPct)}</b></div>
      <div class="kv"><span>Cloud-first</span><b>${cloud}</b></div>
    </div>
    <div class="detail-col">
      <div class="detail-col-head"><span>Alignment</span>${pillar(num(p.alignment), 20)}</div>
      <div class="kv"><span>Approved</span><b>+${count(d.approved)}</b></div>
      <div class="kv"><span>Refused</span><b>-${count(d.refused)}</b></div>
      <div class="kv"><span>Log</span><b>${d.refusalReason ? esc(d.refusalReason) : DASH}</b></div>
    </div>
  `;
}

if (typeof document !== 'undefined') {
  const $ = (s) => document.querySelector(s);
  const queryMode = new URLSearchParams(location.search).get('mode');
  let mode = ['daily', 'weekly', 'monthly'].includes(queryMode) ? queryMode : 'weekly';
  let selectedId = 'virtualpytest';
  let data = { bots: [], quotas: [], kpis: {} };

  const paintTable = () => { const t = $('#scoreTable'); if (t) t.innerHTML = renderTable(data, mode, selectedId); };
  const paintDetail = () => { const d = $('#detail'); if (d) d.innerHTML = renderDetail(data, selectedId); };
  const paint = () => {
    const k = $('#kpis'); if (k) k.innerHTML = renderKpis(data.kpis || {});
    const q = $('#quotas'); if (q) q.innerHTML = renderQuotas(data.quotas || []);
    paintTable();
    paintDetail();
    document.querySelectorAll('#cadenceTabs button').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  };

  $('#cadenceTabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-mode]');
    if (!btn) return;
    mode = btn.dataset.mode;
    document.querySelectorAll('#cadenceTabs button').forEach((b) => b.classList.toggle('active', b === btn));
    paintTable();
  });
  $('#scoreTable')?.addEventListener('click', (e) => {
    const row = e.target.closest('tr.bot-row');
    if (!row) return;
    selectedId = row.dataset.id;
    paintTable();
    paintDetail();
  });

  paint();
  const load = async () => {
    try {
      const r = await fetch('/api/bot-scoring', { credentials: 'same-origin' });
      const j = await r.json();
      if (j?.ok) { data = j; paint(); }
    } catch { /* keep the last view */ }
  };
  load();
  setInterval(() => { if (!document.hidden) load(); }, 15000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
}
