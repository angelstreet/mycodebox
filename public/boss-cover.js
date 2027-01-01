// Boss cover in the browser (boss-cover.js on the server): the "Hermes is covering for Boss" banner of the dashboard
// (#bossBanner) and the Hermes Cover panel of the Discovery page (#boss-cover). Every API value is rendered as text.

export const REFRESH_MS = 30_000;

const when = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
};

// What ran. A queue preview shows its planned model as planned, never as run.
export function modelLabel(run) {
  if (run?.model) return run.model;
  const planned = [...new Set((run?.planned || []).map((p) => p.model).filter(Boolean))];
  return planned.length ? `no model (planned: ${planned.join(', ')})` : 'no model';
}

// '' = no banner
export function bannerText(s) {
  if (!s?.covering) return '';
  const why = [];
  const late = (s.routines || []).filter((r) => r.overdue).map((r) => r.routine);
  if (late.length) why.push(`overdue: ${late.join(', ')}`);
  if (s.outOfUsage) why.push(s.outOfUsageReason || 'Grok Bot is out of usage');
  return `Hermes is covering for Boss since ${when(s.coveringSince)} — ${why.join(' · ')}`;
}

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

async function call(path, body) {
  const res = await fetch(`/api/boss/${path}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : { headers: { accept: 'application/json' } });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.ok) throw new Error(json?.error || `HTTP ${res.status}`);
  return json;
}

function paintPanel(root, s, runs, error, act) {
  const open = new Set([...root.querySelectorAll('details[open]')].map((d) => d.dataset.id));
  root.textContent = '';
  root.appendChild(el('h2', null, 'Hermes Cover'));
  if (error) root.appendChild(el('div', 'err', error));
  if (!s) return;

  const modes = el('div', 'boss-row');
  for (const m of ['off', 'shadow', 'takeover']) {
    const b = el('button', `btn${s.mode === m ? ' on' : ''}`, m);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(s.mode === m));
    b.addEventListener('click', () => act('mode', { hermesCover: m }));
    modes.appendChild(b);
  }
  const pause = el('button', 'btn', s.queue.paused ? 'resume queue' : 'pause queue');
  pause.type = 'button';
  pause.addEventListener('click', () => act(s.queue.paused ? 'queue/resume' : 'queue/pause', {}));
  modes.append(pause, el('span', 'pill', `${s.queue.itemsCount} queued`), el('span', 'pill', `${s.ledger.count} ledger entries`));
  root.appendChild(modes);

  const usage = el('div', 'boss-row');
  usage.appendChild(el('span', `pill ${s.outOfUsage ? 'r' : 'g'}`, s.outOfUsage ? 'Grok Bot out of usage' : 'Grok Bot usage ok'));
  if (s.outOfUsage) usage.appendChild(el('span', null, `${s.outOfUsageReason || ''} (since ${when(s.outOfUsageAt)})`));
  root.appendChild(usage);

  root.appendChild(el('h3', null, `Boss routines (grace ${Math.round(s.graceSec / 60)} min)`));
  if (!s.routines.length) root.appendChild(el('div', null, 'No heartbeat received yet.'));
  for (const r of s.routines) {
    const row = el('div', 'boss-row');
    row.append(el('span', `pill ${r.overdue ? 'r' : 'g'}`, r.overdue ? 'overdue' : 'ok'), el('b', null, r.routine),
      el('span', null, `last ${when(r.lastAt)} · expected ${r.nextExpectedAt ? when(r.nextExpectedAt) : '—'}`));
    root.appendChild(row);
  }

  root.appendChild(el('h3', null, 'Latest by job: shadow / takeover'));
  for (const [job, out] of Object.entries(s.recentOutputs || {})) {
    const row = el('div', 'boss-row');
    const last = (x) => (x ? `${when(x.at)} · ${modelLabel(x)}` : '—');
    row.append(el('b', null, job), el('span', null, `shadow ${last(out.shadow)}`), el('span', null, `takeover ${last(out.takeover)}`));
    const run = el('button', 'btn', 'run now');
    run.type = 'button';
    run.disabled = s.mode === 'off';
    run.addEventListener('click', () => act('run', { job, force: true }));
    row.appendChild(run);
    root.appendChild(row);
  }

  root.appendChild(el('h3', null, 'Hermes outputs, newest first'));
  if (!runs.length) root.appendChild(el('div', null, 'No output yet.'));
  for (const r of runs) {
    const d = el('details');
    d.dataset.id = r.id;
    d.open = open.has(r.id);
    const sum = el('summary');
    sum.append(el('b', null, r.job), el('span', `pill ${r.mode === 'takeover' ? 'accent' : ''}`, r.mode), el('span', 'pill', r.seat || 'no seat'), el('span', 'pill', modelLabel(r)), el('span', null, when(r.at)));
    d.append(sum, el('pre', null, r.output || ''));
    root.appendChild(d);
  }
}

function boot() {
  const banner = document.getElementById('bossBanner');
  const panel = document.getElementById('boss-cover');
  if (!banner && !panel) return;
  let status = null, runs = [], error = '';
  const paint = () => {
    if (banner) {
      const line = bannerText(status);
      banner.textContent = line;
      banner.classList.toggle('hidden', !line);
    }
    if (panel) paintPanel(panel, status, runs, error, act);
  };
  const load = async () => {
    try {
      status = await call('status');
      if (panel) runs = (await call('runs?limit=30')).runs;
      error = '';
    } catch (err) { error = `Boss cover unavailable: ${err.message}`; }
    paint();
  };
  async function act(path, body) {
    let failed = '';
    try { await call(path, body); } catch (err) { failed = err.message; }
    await load();
    if (failed) { error = failed; paint(); }
  }
  load();
  setInterval(() => { if (!document.hidden) load(); }, REFRESH_MS);
}

if (typeof document !== 'undefined') boot();
