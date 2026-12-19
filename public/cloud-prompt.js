// The prompt a cloud session waits on, drawn in its card's reader (owner 2026-12-19: a cloud session has no terminal, so a permission
// prompt or a question was invisible and the owner was blocked). `pending` is the row's `cloud.pending` (cloud-remote.js pendingOf);
// `picks` maps requestId -> { question: [labels] } for questions picked but not sent yet. Pure HTML: app.js wires the buttons.
import { esc } from './escape.js';

const attr = (s) => esc(s);

function questionHtml(p, q, qi, picked) {
  const chosen = new Set(picked?.[q.question] || []);
  const opts = q.options.map((o) => `<button type="button" class="cpa-opt${chosen.has(o.label) ? ' on' : ''}" data-cpa="pick" data-req="${attr(p.requestId)}" data-q="${qi}" data-label="${attr(o.label)}">`
    + `<span class="cpa-ol">${esc(o.label)}</span>${o.description ? `<span class="cpa-od">${esc(o.description)}</span>` : ''}</button>`).join('');
  return `<div class="cpa-qb">${q.header ? `<div class="cpa-h">${esc(q.header)}</div>` : ''}<div class="cpa-q">${esc(q.question)}${q.multi ? ' <span class="cpa-m">(several)</span>' : ''}</div><div class="cpa-opts">${opts}</div></div>`;
}

// every question has a pick (one, or at least one when several are allowed)
export function picksComplete(p, picked) {
  return !!p.questions && p.questions.every((q) => (picked?.[q.question] || []).length > 0);
}

// One answer map for the server: { question: "label" } or "a, b" for a several-answer question.
export function answersOf(p, picked) {
  const out = {};
  for (const q of p.questions || []) out[q.question] = (picked?.[q.question] || []).join(', ');
  return out;
}

export function cloudPromptHtml(pending, picks = new Map()) {
  if (!Array.isArray(pending) || !pending.length) return '';
  return pending.map((p) => {
    const name = p.display || p.tool;
    const req = attr(p.requestId);
    if (p.questions) {
      const picked = picks.get(p.requestId);
      const one = p.questions.length === 1 && !p.questions[0].multi;   // a single plain question sends on the tap
      const send = one ? '' : `<button type="button" class="sbtn primary cpa-go" data-cpa="allow" data-req="${req}"${picksComplete(p, picked) ? '' : ' disabled'}>Send answer</button>`;
      return `<div class="rdq cpa" data-req="${req}"><div class="rdq-tab">Question from the session</div>${p.questions.map((q, i) => questionHtml(p, q, i, picked)).join('')}`
        + `<div class="cpa-row">${send}<button type="button" class="sbtn cpa-no" data-cpa="deny" data-req="${req}">Dismiss</button></div></div>`;
    }
    const fields = (p.fields || []).map(([k, v]) => `<div class="cpa-f"><span class="cpa-k">${esc(k)}</span><span class="cpa-v">${esc(v)}</span></div>`).join('');
    return `<div class="rdq cpa" data-req="${req}"><div class="rdq-tab">Permission: ${esc(p.server ? `${p.server} — ${name}` : name)}</div>`
      + `${p.description ? `<div class="rdq-q"><div class="rdq-ql">${esc(p.description)}</div></div>` : ''}${fields ? `<div class="cpa-fields">${fields}</div>` : ''}`
      + `<div class="cpa-row"><button type="button" class="sbtn primary cpa-go" data-cpa="allow" data-req="${req}">Allow</button>`
      + `<button type="button" class="sbtn cpa-no" data-cpa="deny" data-req="${req}">Deny</button></div></div>`;
  }).join('');
}
