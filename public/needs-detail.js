// The Needs you list, a stopped session with no filed question (owner 2026-12-01: "this is too empty for me to understand and take any decision").
// One block of labelled lines from what the page already holds about the session: where it stopped, why it needs you, and what the AI would answer.
// Pure; returns [{ label, text }] with the empty ones left out.
import { laneDetail } from './lane-note.js';
import { offerItems } from './suggestion-offer.js';

const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

export function needsDetail(st, { name = (x) => x } = {}) {
  if (!st) return [];
  const ai = st.triage?.ai || null;
  const rows = [];
  if (st.ownerAsk) rows.push({ label: 'Asks', text: clip(st.ownerAsk, 400) });
  else if (st.lastMessage) rows.push({ label: 'Its last message', text: clip(st.lastMessage, 300) });
  if (st.waitReason && !st.ownerAsk) rows.push({ label: 'Waiting for', text: clip(st.waitReason, 200) });
  // The suggestions the session offers, one line each (owner 2026-12-04): the ask says "improvement suggestions above", so the
  // owner has to scroll up in the closing text to know what 1, 2, 3 are. Here they are, under the ask.
  for (const i of offerItems(st)) rows.push({ label: `Suggestion ${i.n}`, text: clip(i.text, 300) });
  // the lane truth beside a claim that names an integration (2026-12-03, suggestion 1)
  const lane = laneDetail(st);
  if (lane) rows.push(lane);
  if (ai) {
    if (ai.owner_needed_why) rows.push({ label: 'Why you', text: clip(ai.owner_needed_why, 300) });
    else if (ai.reasoning) rows.push({ label: 'Why it stopped', text: clip(ai.reasoning, 300) });
    rows.push({ label: 'AI would answer', text: ai.proposed_reply ? `“${clip(ai.proposed_reply, 200)}”` : 'nothing, this needs you' });
    for (const o of (ai.options || []).slice(0, 4)) rows.push({ label: `Option ${o.id}`, text: clip(o.summary, 200) });
  }
  if (st.starter && st.starter !== 'owner') rows.push({ label: 'Started by', text: name(st.starter) });
  return rows.filter((r) => r.text);
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export function needsDetailHtml(rows, fallback = 'Stopped: needs your answer in the session') {
  if (!rows?.length) return `<div class="qrow1 nlstop">${esc(fallback)}</div>`;
  return `<div class="qrow1 nlstop nldetail">${rows.map((r) => `<div class="nld"><b>${esc(r.label)}</b> <span>${esc(r.text)}</span></div>`).join('')}</div>`;
}
