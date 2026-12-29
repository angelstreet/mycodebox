// Discovery page (public/discovery.html): the owner's proposal queue, approval rate, pool budget
// and subscriptions-only seat order. Pure view models are exported for the unit tests; the DOM
// bootstrap at the bottom runs only in a browser. Every API value is rendered as text
// (textContent / text nodes), never as injected HTML.

export const DEFAULT_FILL_ORDER = Object.freeze(['minimax', 'codex', 'claude:team1', 'claude:team2', 'opencode-go']);
export const DEFAULT_RESERVED = Object.freeze(['claude:default']);
export const MAX_REASON = 160;
const DASH = '—';

const SEAT_NAMES = Object.freeze({
  minimax: 'MiniMax',
  codex: 'Codex',
  'claude:team1': 'Claude Team1',
  'claude:team2': 'Claude Team2',
  'claude:default': 'Claude Max',
  'opencode-go': 'OpenCode Go',
  'ai-gateway': 'AI Gateway',
});

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v) => (v == null ? '' : String(v));

export function fmtPct(v) {
  const n = num(v);
  if (n == null) return DASH;
  return String(Math.round(n * 10) / 10);
}

// Subscriptions-only fill order: MiniMax -> Codex -> Team1/2 -> OpenCode <85%.
export function fillOrderLabels(fillOrder) {
  const list = Array.isArray(fillOrder) && fillOrder.length ? fillOrder : DEFAULT_FILL_ORDER;
  const hasTeam1 = list.includes('claude:team1');
  const hasTeam2 = list.includes('claude:team2');
  const out = [];
  for (const raw of list) {
    const seat = str(raw).trim();
    if (!seat) continue;
    if (seat === 'claude:team1') { out.push(hasTeam2 ? 'Team1/2' : 'Team1'); continue; }
    if (seat === 'claude:team2') { if (hasTeam1) continue; out.push('Team2'); continue; }
    if (seat === 'minimax') out.push('MiniMax');
    else if (seat === 'codex') out.push('Codex');
    else if (seat === 'ai-gateway') out.push('AI Gateway');
    else if (seat === 'opencode-go') out.push('OpenCode <85%');
  }
  return out;
}

export function reservedLabels(reservedForOwner) {
  const list = Array.isArray(reservedForOwner) && reservedForOwner.length ? reservedForOwner : DEFAULT_RESERVED;
  return list
    .map((raw) => str(raw).trim())
    .filter(Boolean)
    .map((seat) => (seat.startsWith('claude:') ? seat.slice('claude:'.length) : seat));
}

// Prepaid Vercel AI Gateway seat: two pools tracked separately, the Token Pass (pass model first) and the prepaid
// credit balance (Sonnet 5.6). Each shows its own remaining, margin/eligibility and why when excluded.
function gatewayPoolModel(raw, name, grantedFallback = null) {
  const o = raw && typeof raw === 'object' ? raw : {};
  const remaining = num(o.remaining);
  const granted = num(o.granted) ?? grantedFallback;
  const margin = num(o.margin);
  const eligible = o.eligible === true;
  const why = eligible ? '' : str(o.why).trim();
  const fmtCredit = (n) => String(Math.round(n * 100) / 100);
  const credit = remaining == null ? DASH : `${fmtCredit(remaining)}${granted == null ? '' : ` / ${fmtCredit(granted)}`} credits`;
  const win = o.window && typeof o.window === 'object' ? o.window : null;
  const window = win ? { limit: num(win.limit), used: num(win.used), exhausted: win.exhausted === true } : null;
  return { pool: name, label: name === 'pass' ? 'Token Pass' : 'Balance', remaining, granted, margin, eligible, why, window, credit, text: credit };
}

export function aiGatewayModel(gw) {
  if (!gw || typeof gw !== 'object') {
    return {
      available: false, eligible: false, text: DASH, detail: '', why: '', remaining: null, granted: null, combined: null, resetsAt: null, expiry: null,
      pass: gatewayPoolModel(null, 'pass'), balance: gatewayPoolModel(null, 'balance'),
    };
  }
  const topGranted = num(gw.granted);
  const resetsAt = str(gw.resetsAt).trim();
  const at = Date.parse(resetsAt);
  const expiry = Number.isFinite(at) ? new Date(at).toISOString().slice(0, 10) : null;
  const detail = expiry ? `until ${expiry}` : '';
  const pools = gw.pools && typeof gw.pools === 'object' ? gw.pools : null;
  // The API top-level granted is the combined total (2x the per-pool granted); fall back to a legacy single-pool value.
  const singleGranted = pools
    ? (num(pools.pass?.granted) ?? num(pools.balance?.granted) ?? (topGranted !== null ? topGranted / 2 : null))
    : topGranted;
  const pass = gatewayPoolModel(pools?.pass || {
    remaining: num(gw.passRemaining), granted: singleGranted, eligible: gw.eligible === true, margin: num(gw.margin), why: gw.why,
  }, 'pass', singleGranted);
  const balance = gatewayPoolModel(pools?.balance || {
    remaining: num(gw.remaining), granted: singleGranted, eligible: gw.eligible === true, margin: num(gw.margin), why: gw.why,
  }, 'balance', singleGranted);
  pass.text = detail ? `${pass.credit} · ${detail}` : pass.credit;
  const eligible = gw.eligible === true || pass.eligible || balance.eligible;
  const why = eligible ? '' : str(gw.why).trim() || [pass.why, balance.why].filter(Boolean).join('; ');
  // Combined total across both pools: clearly labelled, with the matching combined granted total.
  const combinedRemaining = pass.remaining !== null && balance.remaining !== null
    ? Math.round((pass.remaining + balance.remaining) * 1e6) / 1e6
    : num(gw.remaining);
  const combinedGranted = pass.granted !== null && balance.granted !== null
    ? Math.round((pass.granted + balance.granted) * 1e6) / 1e6
    : (topGranted !== null && singleGranted !== null ? Math.round(singleGranted * 2 * 1e6) / 1e6 : null);
  const fmt = (n) => String(Math.round(n * 100) / 100);
  const combinedText = combinedRemaining === null ? DASH
    : `${fmt(combinedRemaining)}${combinedGranted === null ? '' : ` / ${fmt(combinedGranted)}`} credits`;
  const combined = {
    label: 'Combined',
    remaining: combinedRemaining,
    granted: combinedGranted,
    text: combinedText,
  };
  return {
    available: true,
    eligible,
    text: `${pass.label}: ${pass.text} · ${balance.label}: ${balance.text}`,
    detail,
    why,
    remaining: combinedRemaining,
    granted: combinedGranted,
    combined,
    resetsAt: resetsAt || null,
    expiry,
    pass,
    balance,
  };
}

export function stripModel(data) {
  const q = data && typeof data.queue === 'object' && data.queue ? data.queue : {};
  const a = data && typeof data.approval === 'object' && data.approval ? data.approval : {};
  const b = data && typeof data.budget === 'object' && data.budget ? data.budget : {};
  const cards = Array.isArray(q.cards) ? q.cards.slice(0, 2) : [];
  const cap = num(q.cap) ?? 2;
  const floorPct = num(a.floorPct) ?? 60;
  const ratePct = num(a.ratePct);
  const approved = num(a.approved) ?? 0;
  const refused = num(a.refused) ?? 0;
  const poolPct = num(b.poolPct) ?? 0;
  const capPct = num(b.capPct) ?? 15;
  return {
    cards,
    queue: { count: cards.length, cap, text: `${cards.length}/${cap}` },
    approval: {
      floorPct,
      ratePct,
      text: ratePct == null ? DASH : `${Math.round(ratePct)}%`,
      counts: `${approved}+ ${refused}-`,
      ok: ratePct != null && ratePct >= floorPct,
      barPct: ratePct == null ? 0 : clamp(ratePct, 0, 100),
      throttled: a.throttled === true,
    },
    pool: {
      poolPct,
      capPct,
      text: `${fmtPct(poolPct)}%`,
      capText: `/ ${fmtPct(capPct)}%`,
      barPct: clamp(capPct > 0 ? (poolPct / capPct) * 100 : 0, 0, 100),
    },
    fillOrder: fillOrderLabels(data?.fillOrder),
    reserved: reservedLabels(data?.reservedForOwner),
    aiGateway: aiGatewayModel(data?.aiGateway),
  };
}

export function proposerLabel(proposer) {
  const p = proposer && typeof proposer === 'object' ? proposer : {};
  const label = str(p.label).trim() || str(p.id).trim();
  const kind = str(p.kind).toLowerCase();
  const prefix = kind === 'grokbot' ? 'GROK BOT' : kind === 'hermes' ? 'HERMES' : kind === 'boss' ? 'BOSS' : kind.toUpperCase();
  if (prefix && label) return `${prefix} · ${label}`;
  return prefix || label || DASH;
}

export function goalLabel(goal) {
  const g = goal && typeof goal === 'object' ? goal : {};
  const bullet = str(g.bullet).trim();
  const text = str(g.text).trim();
  if (bullet && text) return `${bullet} · ${text}`;
  return bullet || text || str(g.file).trim() || DASH;
}

// Quota cost: seat label and pool share only (discovery is subscriptions only).
export function costLabel(cost) {
  const c = cost && typeof cost === 'object' ? cost : {};
  const seat = str(c.label).trim() || SEAT_NAMES[str(c.seat)] || str(c.seat).trim();
  const pct = num(c.poolPct);
  const pool = pct == null ? '' : `${fmtPct(pct)}% pool`;
  if (seat && pool) return `${seat} · ${pool}`;
  return seat || pool || DASH;
}

export function safeHref(url) {
  const s = str(url).trim();
  if (/^\/(?!\/)/.test(s)) return s;
  if (/^https?:\/\//i.test(s)) return s;
  return '';
}

const tok = (text) => ({ type: 'text', text });
const codeTok = (text) => ({ type: 'code', text });
const goodTok = (text) => ({ type: 'g', text });
const badTok = (text) => ({ type: 'r', text });

// Proof Card rows: DRY-RUN, CONTRACT, BLAST, ROLLBACK, SAFETY (5 lines max).
export function proofRows(proofCard) {
  const p = proofCard && typeof proofCard === 'object' ? proofCard : {};
  const rows = [];
  const dry = p.dryRun && typeof p.dryRun === 'object' ? p.dryRun : null;
  if (dry) {
    const tokens = [];
    const before = str(dry.before).trim();
    const after = str(dry.after).trim();
    if (before) tokens.push(tok(`Before ${before}`));
    if (before && after) tokens.push(tok(' · '));
    if (after) tokens.push(tok(`After ${after}`));
    const d = num(dry.deltaPct);
    if (d != null) {
      if (tokens.length) tokens.push(tok(' '));
      tokens.push(goodTok(`(${d < 0 ? '−' : '+'}${Math.abs(d)}%)`));
    }
    rows.push({ key: 'DRY-RUN', tokens });
  }
  const contract = str(p.contract).trim();
  if (contract) rows.push({ key: 'CONTRACT', tokens: [tok(contract)] });
  const blast = p.blast && typeof p.blast === 'object' ? p.blast : null;
  if (blast) {
    const files = Array.isArray(blast.files) ? blast.files.map((f) => str(f).trim()).filter(Boolean) : [];
    const schema = num(blast.schemaChanges) ?? 0;
    const tokens = [];
    files.forEach((f, i) => {
      if (i) tokens.push(tok(', '));
      tokens.push(codeTok(f));
    });
    if (files.length === 1) tokens.push(tok(' only'));
    if (files.length) tokens.push(tok(' '));
    tokens.push(tok(`(${files.length} file${files.length === 1 ? '' : 's'}, ${schema} schema change${schema === 1 ? '' : 's'})`));
    rows.push({ key: 'BLAST', tokens });
  }
  const rollback = str(p.rollback).trim();
  if (rollback) rows.push({ key: 'ROLLBACK', tokens: [tok(rollback)] });
  const safety = p.safety && typeof p.safety === 'object' ? p.safety : null;
  if (safety) {
    const ok = safety.readOnlyOrIsolated === true;
    rows.push({ key: 'SAFETY', tokens: [ok ? goodTok('Read-only or isolated run verified') : badTok('Read-only or isolation not verified')] });
  }
  return rows;
}

export function proofPill(proofCard) {
  return `${proofRows(proofCard).length}/5`;
}

export function cardModel(card) {
  const c = card && typeof card === 'object' ? card : {};
  const artifact = c.artifact && typeof c.artifact === 'object' ? c.artifact : null;
  const kind = str(c.kind).toLowerCase();
  let artifactView = null;
  if (artifact && (artifact.type === 'mockup' || artifact.mockup)) {
    const page = str(artifact.mockup?.page).trim();
    artifactView = { type: 'mockup', page, href: safeHref(page) };
  } else if (artifact && (artifact.type === 'proof_card' || artifact.proofCard)) {
    const pc = artifact.proofCard && typeof artifact.proofCard === 'object' ? artifact.proofCard : {};
    artifactView = { type: 'proof_card', rows: proofRows(pc), pill: proofPill(pc) };
  }
  return {
    id: str(c.id),
    title: str(c.title).trim() || DASH,
    kindLabel: kind ? kind.toUpperCase() : '',
    project: str(c.project).trim(),
    proposer: proposerLabel(c.proposer),
    bossOk: c.bossReview?.action === 'promote',
    cost: costLabel(c.cost),
    goal: goalLabel(c.goal),
    artifact: artifactView,
    status: str(c.status),
  };
}

export function decideUrl(id) {
  return `/api/discovery/proposals/${encodeURIComponent(str(id))}/decide`;
}

export function decisionBody(decision, reason = '') {
  const out = { decision };
  const r = str(reason).trim().slice(0, MAX_REASON);
  if (r) out.reason = r;
  return out;
}

export function decisionView(result, fallbackReason = '') {
  const d = result?.proposal?.decision;
  const value = typeof d === 'string' ? d : (d && typeof d === 'object' ? d.decision : '');
  const yes = value === 'yes';
  const apiReason = d && typeof d === 'object' ? str(d.reason).trim() : '';
  return {
    yes,
    value: yes ? 'yes' : 'no',
    stateText: yes ? 'YES' : 'NO',
    stateClass: `pill state ${yes ? 'g' : 'r'}`,
    reason: apiReason || str(fallbackReason).trim(),
    status: str(result?.proposal?.status),
    taskId: str(result?.proposal?.taskId),
  };
}

export function shortError(err, fallback = 'decision failed') {
  const msg = err && err.message ? String(err.message) : '';
  return (msg.trim() || fallback).slice(0, 160);
}

// ----- DOM (browser only) -----

function el(tag, className = '', text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined && text !== null) e.textContent = String(text);
  return e;
}

function appendTokens(container, tokens) {
  for (const t of tokens || []) {
    if (t.type === 'code') container.appendChild(el('code', '', t.text));
    else if (t.type === 'g') container.appendChild(el('span', 'g', t.text));
    else if (t.type === 'r') container.appendChild(el('span', 'r', t.text));
    else container.appendChild(document.createTextNode(t.text));
  }
}

function renderStrip(data) {
  const strip = document.getElementById('strip');
  if (!strip) return;
  const m = stripModel(data);
  strip.textContent = '';

  const q = el('div', 'kpi');
  q.appendChild(el('span', 'kpi-label', 'Queue'));
  const qv = el('span', 'kpi-val', m.queue.text);
  qv.appendChild(el('span', '', 'today'));
  q.appendChild(qv);
  strip.appendChild(q);

  const ap = el('div', 'kpi');
  ap.appendChild(el('span', 'kpi-label', `Approval · floor ${m.approval.floorPct}%`));
  const av = el('span', `kpi-val${m.approval.ok ? ' ok' : ''}`, m.approval.text);
  av.appendChild(el('span', '', m.approval.counts));
  ap.appendChild(av);
  const at = el('div', 'bar-track');
  const af = el('div', `bar-fill${m.approval.ok ? ' ok' : ''}`);
  af.style.width = `${m.approval.barPct}%`;
  at.appendChild(af);
  ap.appendChild(at);
  strip.appendChild(ap);

  const pool = el('div', 'kpi');
  pool.appendChild(el('span', 'kpi-label', `Pool · cap ${fmtPct(m.pool.capPct)}%`));
  const pv = el('span', 'kpi-val accent', m.pool.text);
  pv.appendChild(el('span', '', m.pool.capText));
  pool.appendChild(pv);
  const pt = el('div', 'bar-track');
  const pf = el('div', 'bar-fill');
  pf.style.width = `${m.pool.barPct}%`;
  pt.appendChild(pf);
  pool.appendChild(pt);
  strip.appendChild(pool);

  if (m.aiGateway.available) {
    const gw = el('div', 'kpi');
    gw.appendChild(el('span', 'kpi-label', 'AI Gateway · prepaid'));
    for (const pool of [m.aiGateway.pass, m.aiGateway.balance]) {
      const line = el('span', `kpi-val small${pool.eligible ? ' ok' : ' accent'}`);
      line.appendChild(document.createTextNode(`${pool.label}: ${pool.text}`));
      if (!pool.eligible && pool.why) line.appendChild(document.createTextNode(` · ${pool.why}`));
      gw.appendChild(line);
    }
    if (m.aiGateway.combined && m.aiGateway.combined.remaining !== null) {
      gw.appendChild(el('span', 'kpi-val small', `Combined (both pools): ${m.aiGateway.combined.text}`));
    }
    strip.appendChild(gw);
  }

  const fill = el('div', 'kpi');
  fill.style.gridColumn = 'span 2';
  fill.appendChild(el('span', 'kpi-label', 'Fill order'));
  const fv = el('span', 'kpi-val small');
  m.fillOrder.forEach((label, i) => {
    if (i) {
      fv.appendChild(document.createTextNode(' '));
      fv.appendChild(el('span', 'arrow', '→'));
      fv.appendChild(document.createTextNode(' '));
    }
    fv.appendChild(document.createTextNode(label));
  });
  fill.appendChild(fv);
  strip.appendChild(fill);

  const res = el('div', 'kpi');
  res.appendChild(el('span', 'kpi-label', 'Claude Max reserved'));
  res.appendChild(el('span', 'kpi-val small accent', `${m.reserved.join(', ')} · owner only`));
  strip.appendChild(res);

  const badge = document.getElementById('navCount');
  if (badge) badge.textContent = String(m.queue.count);
}

function renderPreview() {
  const wrap = el('div', 'preview');
  wrap.setAttribute('aria-label', 'mockup preview');
  const list = el('div', 'pv-list');
  const dots = ['w', '', '', 'w', ''];
  dots.forEach((d, i) => {
    const item = el('div', `pv-item${i === 0 ? ' on' : ''}`);
    item.appendChild(el('i', d));
    item.appendChild(el('b'));
    list.appendChild(item);
  });
  wrap.appendChild(list);
  const main = el('div', 'pv-main');
  const top = el('div', 'pv-top');
  for (let i = 0; i < 4; i++) top.appendChild(el('span', `pv-chip${i === 0 ? ' a' : ''}`));
  main.appendChild(top);
  const body = el('div', 'pv-body');
  for (const w of ['80%', '62%', '71%', '45%']) {
    const line = el('div', 'pv-line');
    line.style.width = w;
    body.appendChild(line);
  }
  main.appendChild(body);
  const bottom = el('div', 'pv-bottom');
  bottom.appendChild(el('span', 'pv-btn y', 'Yes'));
  bottom.appendChild(el('span', 'pv-btn n', 'No'));
  bottom.appendChild(el('span', 'pv-btn', 'Reply'));
  main.appendChild(bottom);
  wrap.appendChild(main);
  return wrap;
}

const pending = new Set();

function setBusy(article, busy) {
  article.classList.toggle('pending', busy);
  for (const b of article.querySelectorAll('.btn')) b.disabled = busy;
  const input = article.querySelector('.reason');
  if (input) input.disabled = busy;
}

function setError(article, message) {
  const e = article.querySelector('.err');
  if (e) e.textContent = message || '';
}

function markDecided(article, view) {
  article.classList.add('decided');
  const state = article.querySelector('.decision .state');
  const why = article.querySelector('.decision .why');
  if (state) {
    state.textContent = view.stateText;
    state.className = view.stateClass;
  }
  if (why) why.textContent = view.reason || '';
}

async function refreshStrip() {
  try {
    const res = await fetch('/api/discovery', { headers: { accept: 'application/json' } });
    const json = await res.json();
    if (res.ok && json && json.ok === true) renderStrip(json);
  } catch { /* the strip keeps its last values */ }
}

async function submitDecision(article, id, decision) {
  if (!id || pending.has(id) || article.classList.contains('decided')) return;
  pending.add(id);
  setBusy(article, true);
  setError(article, '');
  const input = article.querySelector('.reason');
  const reason = input ? input.value : '';
  try {
    const res = await fetch(decideUrl(id), {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(decisionBody(decision, reason)),
    });
    let json = null;
    try { json = await res.json(); } catch { json = null; }
    if (!res.ok || !json || json.ok !== true) {
      throw new Error((json && (json.error || json.code)) || `HTTP ${res.status}`);
    }
    markDecided(article, decisionView(json, reason));
    pending.delete(id);
    setBusy(article, false);
    refreshStrip();
  } catch (err) {
    pending.delete(id);
    setBusy(article, false);
    setError(article, shortError(err));
  }
}

function renderCard(card) {
  const m = cardModel(card);
  const article = el('article', 'pcard');
  article.dataset.id = m.id;

  const head = el('div', 'phead');
  const tr = el('div', 'ptitle-row');
  tr.appendChild(el('div', 'ptitle', m.title));
  if (m.kindLabel) tr.appendChild(el('span', 'pill', m.kindLabel));
  head.appendChild(tr);
  const badges = el('div', 'badges');
  if (m.project) badges.appendChild(el('span', 'pill', m.project));
  badges.appendChild(el('span', 'pill accent', m.proposer));
  if (m.bossOk) badges.appendChild(el('span', 'pill g', 'BOSS OK'));
  if (m.cost && m.cost !== DASH) badges.appendChild(el('span', 'pill', m.cost));
  head.appendChild(badges);
  const goal = el('div', 'goal');
  goal.appendChild(el('span', 'k', 'Goal'));
  goal.appendChild(el('span', '', m.goal));
  head.appendChild(goal);
  article.appendChild(head);

  const art = el('div', 'artifact');
  if (m.artifact && m.artifact.type === 'mockup') {
    const ah = el('div', 'artifact-head');
    ah.appendChild(el('span', 'k', 'Mockup'));
    const page = m.artifact.page || DASH;
    if (m.artifact.href) {
      const a = el('a', 'link-pill', `${page} ↗`);
      a.href = m.artifact.href;
      a.target = '_blank';
      a.rel = 'noopener';
      ah.appendChild(a);
    } else {
      ah.appendChild(el('span', 'pill', page));
    }
    art.appendChild(ah);
    art.appendChild(renderPreview());
  } else if (m.artifact && m.artifact.type === 'proof_card') {
    const ah = el('div', 'artifact-head');
    ah.appendChild(el('span', 'k', 'Proof card'));
    ah.appendChild(el('span', 'pill', m.artifact.pill));
    art.appendChild(ah);
    const proof = el('div', 'proof');
    for (const row of m.artifact.rows) {
      const r = el('div', 'proof-row');
      r.appendChild(el('span', 'k', row.key));
      const v = el('span', 'v');
      appendTokens(v, row.tokens);
      r.appendChild(v);
      proof.appendChild(r);
    }
    art.appendChild(proof);
  } else {
    const ah = el('div', 'artifact-head');
    ah.appendChild(el('span', 'k', 'Artifact'));
    ah.appendChild(el('span', 'pill', DASH));
    art.appendChild(ah);
  }
  article.appendChild(art);

  const actions = el('div', 'actions');
  const yes = el('button', 'btn yes', 'Yes');
  yes.type = 'button';
  yes.dataset.act = 'yes';
  const no = el('button', 'btn no', 'No');
  no.type = 'button';
  no.dataset.act = 'no';
  const reason = el('input', 'reason');
  reason.type = 'text';
  reason.maxLength = MAX_REASON;
  reason.placeholder = 'Reason (optional)';
  const err = el('span', 'err');
  err.setAttribute('role', 'alert');
  const decision = el('div', 'decision');
  decision.appendChild(el('span', 'pill state'));
  decision.appendChild(el('span', 'why'));
  actions.appendChild(yes);
  actions.appendChild(no);
  actions.appendChild(reason);
  actions.appendChild(err);
  actions.appendChild(decision);
  article.appendChild(actions);

  yes.addEventListener('click', () => submitDecision(article, m.id, 'yes'));
  no.addEventListener('click', () => submitDecision(article, m.id, 'no'));
  return article;
}

function renderQueue(data) {
  const queue = document.getElementById('queue');
  if (!queue) return;
  queue.textContent = '';
  const cards = Array.isArray(data?.queue?.cards) ? data.queue.cards.slice(0, 2) : [];
  if (!cards.length) {
    queue.appendChild(el('div', 'empty', 'No proposals queued'));
    return;
  }
  for (const card of cards) queue.appendChild(renderCard(card));
}

async function load() {
  renderStrip(null);
  try {
    const res = await fetch('/api/discovery', { headers: { accept: 'application/json' } });
    let json = null;
    try { json = await res.json(); } catch { json = null; }
    if (!res.ok || !json || json.ok !== true) {
      throw new Error((json && json.error) || `HTTP ${res.status}`);
    }
    renderStrip(json);
    renderQueue(json);
  } catch (err) {
    renderStrip(null);
    const queue = document.getElementById('queue');
    if (queue) {
      queue.textContent = '';
      queue.appendChild(el('div', 'empty error', `Discovery unavailable: ${shortError(err, 'load failed')}`));
    }
  }
}

function boot() {
  const shell = document.getElementById('shell');
  const toggle = document.getElementById('menuToggle');
  const close = document.getElementById('closeNav');
  if (shell && typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(max-width: 700px)').matches) {
    shell.classList.add('nav-closed');
  }
  if (toggle) toggle.addEventListener('click', () => shell && shell.classList.toggle('nav-closed'));
  if (close) close.addEventListener('click', () => shell && shell.classList.add('nav-closed'));
  load();
}

if (typeof document !== 'undefined') boot();
