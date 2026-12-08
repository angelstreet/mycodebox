// Clickable choices in a bot reply (owner 2026-12-08: "a question with choices is a dialog I click, like any bot does").
// Not a new format: the block is Claude Code's AskUserQuestion input, written by the bot as a fenced ```choices block:
//
//   ```choices
//   {"questions":[{"question":"Who owns the repo?","header":"Owner","multiSelect":false,
//     "options":[{"label":"My account","description":"private first"},{"label":"An org"}]}]}
//   ```
//
// Like Claude Code (and Telegram/Slack buttons): every question also takes a free answer ("Other"), one question with
// one pick sends on the click, several questions or a multi-select send with one Send button. A reply without the block
// falls back to the sessions' own question list (open-questions.js) when its questions carry options.
// Pure, no DOM: the browser renders the result, the tests read it.
import { openQuestionsOf } from './open-questions.js';
import { esc } from './escape.js';

const FENCE = /```choices[ \t]*\n([\s\S]*?)\n[ \t]*```[ \t]*(?:\n|$)/;
const MAX_Q = 6, MAX_OPT = 8;
const str = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

function cleanQuestions(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, MAX_Q).map((q) => ({
    question: str(q?.question, 400),
    header: str(q?.header, 40),
    multi: q?.multiSelect === true,
    options: (Array.isArray(q?.options) ? q.options : []).slice(0, MAX_OPT)
      .map((o) => (typeof o === 'string' ? { label: str(o, 200), description: '' } : { label: str(o?.label, 200), description: str(o?.description, 300) }))
      .filter((o) => o.label),
  })).filter((q) => q.question && q.options.length >= 2);
}

// text -> { body, questions: [{ question, header, multi, options: [{ label, description }] }] }   (questions [] = none)
// body: the text without the block (a broken block stays in the text, shown as code, so nothing is lost).
export function choicesOf(text) {
  const t = String(text || '');
  const m = FENCE.exec(t);
  if (m) {
    let parsed = null;
    try { parsed = JSON.parse(m[1]); } catch { parsed = null; }
    const questions = cleanQuestions(Array.isArray(parsed) ? parsed : parsed?.questions);
    if (questions.length) return { body: (t.slice(0, m.index) + t.slice(m.index + m[0].length)).trim(), questions };
    return { body: t, questions: [] };
  }
  const oq = openQuestionsOf(t);
  const questions = (oq?.items || []).filter((q) => q.options.length >= 2).slice(0, MAX_Q).map((q) => ({
    question: q.what, header: q.n ? `Q${String(q.n).replace(/^Q/i, '')}` : '', multi: false,
    options: q.options.slice(0, MAX_OPT).map((o) => ({ label: o.label, description: '', rec: o.rec })),
  }));
  return { body: t, questions };
}

// picks: [{ picked: [optionIndex...], other: 'free text' }] per question -> the message sent back, or '' when incomplete.
// One question: the answer alone ("My account"). Several: one line each, "<header or question>: <answer>".
export function answerOf(questions, picks) {
  const parts = questions.map((q, i) => {
    const p = picks?.[i] || {};
    const chosen = (p.picked || []).filter((j) => q.options[j]).map((j) => q.options[j].label);
    const other = String(p.other || '').trim();
    if (other) chosen.push(other);
    return chosen.join(', ');
  });
  if (parts.some((a) => !a)) return '';
  if (questions.length === 1) return parts[0];
  return questions.map((q, i) => `${q.header || q.question}: ${parts[i]}`).join('\n');
}

// One question, one pick, no free text: the click itself is the answer (no Send button).
export const sendsOnClick = (questions) => questions.length === 1 && !questions[0].multi;

// The dialog under a reply. live = false: an older reply's questions, shown answered-or-past (no buttons to press).
export function choicesHtml(questions, { msgId = '', live = true } = {}) {
  if (!questions?.length) return '';
  const dis = live ? '' : ' disabled';
  const qs = questions.map((q, i) => {
    const opts = q.options.map((o, j) => `<button class="bt-opt${o.rec ? ' rec' : ''}" data-opt="${i}:${j}" aria-pressed="false"${dis}>`
      + `<span class="bt-opt-l">${esc(o.label)}${o.rec ? ' <em>recommended</em>' : ''}</span>${o.description ? `<span class="bt-opt-d">${esc(o.description)}</span>` : ''}</button>`).join('');
    const other = live ? `<input class="bt-other" data-other="${i}" placeholder="Other…" aria-label="Another answer to: ${esc(q.question)}" maxlength="500">` : '';
    return `<div class="bt-askq" data-q="${i}" data-multi="${q.multi ? 1 : 0}"><div class="bt-askt">${q.header ? `<span class="bt-askh">${esc(q.header)}</span>` : ''}${esc(q.question)}${q.multi ? ' <span class="bt-dim">(pick any)</span>' : ''}</div><div class="bt-opts">${opts}</div>${other}</div>`;
  }).join('');
  // the Send button: several questions or a multi-select; with one single-pick question it sends a typed "Other" answer
  const foot = live ? `<div class="bt-ask-foot"><button class="bt-ask-send" data-ask-send disabled>${sendsOnClick(questions) ? 'Send' : 'Send answers'}</button></div>` : '';
  return `<div class="bt-ask${live ? '' : ' past'}" data-ask="${esc(msgId)}">${qs}${foot}</div>`;
}
