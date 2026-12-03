// One strict schema for an AI stop decision (owner 2026-12-03, "typesafe jev"): what Jev and every fallback (MiniMax, Claude, OpenCode) may
// answer for an ambiguous stop. Every answer is validated here before anything uses it; a failed validation counts as NO answer (the rules
// path decides) and the error is logged. No coercion, no clamping, no "best effort" extraction from prose.
//   { case: one of DECISION_CASES, confidence: number 0..1, reply: string <= 500 chars, reason: string <= 500 chars }   no other keys
// `case` is the stall.js case the answer leads to (applyJev): continue | menu_recommended | owner_decision | done. Jev's own wire answer
// ({ choice, confidence }) maps onto it with decisionFromJev().
export const DECISION_CASES = ['continue', 'menu_recommended', 'owner_decision', 'done'];
export const DECISION_KEYS = ['case', 'confidence', 'reply', 'reason'];
export const MAX_REPLY = 500;
export const MAX_REASON = 500;

// A JSON Schema of the same shape (handed to runtimes that accept one, e.g. mcode --output-schema).
export const DECISION_JSON_SCHEMA = {
  type: 'object', additionalProperties: false, required: DECISION_KEYS,
  properties: { case: { type: 'string', enum: DECISION_CASES }, confidence: { type: 'number', minimum: 0, maximum: 1 }, reply: { type: 'string', maxLength: MAX_REPLY }, reason: { type: 'string', maxLength: MAX_REASON } },
};

// An object -> { ok: true, decision } | { ok: false, error }. Never throws.
export function validateDecision(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return { ok: false, error: 'decision is not an object' };
  const extra = Object.keys(o).filter((k) => !DECISION_KEYS.includes(k));
  if (extra.length) return { ok: false, error: `unknown key${extra.length > 1 ? 's' : ''}: ${extra.slice(0, 3).join(', ')}` };
  const missing = DECISION_KEYS.filter((k) => !(k in o));
  if (missing.length) return { ok: false, error: `missing key: ${missing.join(', ')}` };
  if (typeof o.case !== 'string' || !DECISION_CASES.includes(o.case)) return { ok: false, error: `case is not one of ${DECISION_CASES.join('|')}` };
  if (typeof o.confidence !== 'number' || !Number.isFinite(o.confidence) || o.confidence < 0 || o.confidence > 1) return { ok: false, error: 'confidence is not a number between 0 and 1' };
  if (typeof o.reply !== 'string' || o.reply.length > MAX_REPLY) return { ok: false, error: `reply is not a string of at most ${MAX_REPLY} characters` };
  if (typeof o.reason !== 'string' || o.reason.length > MAX_REASON) return { ok: false, error: `reason is not a string of at most ${MAX_REASON} characters` };
  return { ok: true, decision: { case: o.case, confidence: o.confidence, reply: o.reply, reason: o.reason } };
}

// A model's raw text -> validateDecision. The text must BE the JSON object (one optional ``` fence around it is allowed): prose around the
// JSON, two objects or a <think> block make it invalid, the answer is not guessed out of the text.
export function parseDecisionText(text) {
  let t = String(text ?? '').trim();
  const fence = t.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i);
  if (fence) t = fence[1].trim();
  if (!t) return { ok: false, error: 'empty answer' };
  let o;
  try { o = JSON.parse(t); } catch { return { ok: false, error: t.includes('{') ? 'answer has text around the JSON or is not valid JSON' : 'answer is not JSON' }; }
  return validateDecision(o);
}

// Jev's wire choice <-> a decision case.
const CASE_OF_CHOICE = { continue: 'continue', take_recommended: 'menu_recommended', ask_owner: 'owner_decision' };
export const CHOICE_OF_CASE = { continue: 'continue', menu_recommended: 'take_recommended', owner_decision: 'ask_owner', done: 'ask_owner' };

// The server's answer ({ choice, confidence, probabilities }) -> { ok, decision } | { ok: false, error }. The server envelope (cost, model, probabilities)
// is not model text, so only the decision part is checked: a choice outside the three, a confidence outside 0..1 or a non-number fails.
export function decisionFromJev(a) {
  if (!a || typeof a !== 'object') return { ok: false, error: 'no answer object' };
  const c = a.probabilities && typeof a.probabilities === 'object' && a.probabilities[a.choice] !== undefined ? a.probabilities[a.choice] : a.confidence;
  return validateDecision({ case: CASE_OF_CHOICE[a.choice], confidence: typeof c === 'string' && c.trim() !== '' ? NaN : c, reply: '', reason: '' });
}
