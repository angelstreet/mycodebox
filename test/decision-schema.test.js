// "typesafe jev" (owner 2026-12-03): one strict schema for an AI stop decision, checked before anything uses an answer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateDecision, parseDecisionText, decisionFromJev, DECISION_CASES } from '../decision-schema.js';

const OK = { case: 'continue', confidence: 0.9, reply: 'Yes, continue.', reason: 'planned step' };

test('valid decision: every case of the enum passes and comes back unchanged', () => {
  for (const c of DECISION_CASES) assert.deepEqual(validateDecision({ ...OK, case: c }), { ok: true, decision: { ...OK, case: c } });
  assert.equal(validateDecision({ ...OK, confidence: 0 }).ok, true); assert.equal(validateDecision({ ...OK, confidence: 1 }).ok, true);
  assert.equal(validateDecision({ ...OK, reply: '' }).ok, true);
  assert.deepEqual(parseDecisionText(JSON.stringify(OK)), { ok: true, decision: OK });
  assert.equal(parseDecisionText('```json\n' + JSON.stringify(OK) + '\n```').ok, true, 'one fence around the object only');
});

test('extra key, missing key, not an object: invalid with the reason', () => {
  assert.match(validateDecision({ ...OK, choice: 'continue' }).error, /unknown key: choice/);
  assert.match(validateDecision({ ...OK, probabilities: {}, extra: 1 }).error, /unknown keys: probabilities, extra/);
  assert.match(validateDecision({ case: 'continue', confidence: 0.5, reply: '' }).error, /missing key: reason/);
  for (const bad of [null, [], 'x', 3]) assert.equal(validateDecision(bad).ok, false);
});

test('wrong enum: a case outside the fixed list (or not a string) is invalid', () => {
  assert.match(validateDecision({ ...OK, case: 'merge' }).error, /case is not one of/);
  assert.match(validateDecision({ ...OK, case: 'Continue' }).error, /case is not one of/);
  assert.match(validateDecision({ ...OK, case: 7 }).error, /case is not one of/);
});

test('confidence out of range, NaN or a string is invalid, never clamped', () => {
  for (const c of [-0.1, 1.01, 85, NaN, Infinity, '0.9', null]) assert.match(validateDecision({ ...OK, confidence: c }).error, /confidence/, String(c));
});

test('reply and reason: strings with a length cap', () => {
  assert.match(validateDecision({ ...OK, reply: 'x'.repeat(501) }).error, /reply/);
  assert.match(validateDecision({ ...OK, reason: 'x'.repeat(501) }).error, /reason/);
  assert.match(validateDecision({ ...OK, reply: 5 }).error, /reply/);
  assert.equal(validateDecision({ ...OK, reply: 'x'.repeat(500) }).ok, true);
});

test('prose around the JSON, two objects, a think block or no JSON: invalid, the answer is not guessed out of the text', () => {
  const j = JSON.stringify(OK);
  assert.match(parseDecisionText(`Sure! ${j} Hope that helps.`).error, /text around the JSON/);
  assert.match(parseDecisionText(`${j}\n${j}`).error, /text around the JSON/);
  assert.match(parseDecisionText(`<think>hm</think>${j}`).error, /text around the JSON/);
  assert.match(parseDecisionText('Yes, continue.').error, /not JSON/);
  assert.match(parseDecisionText('').error, /empty/);
  assert.match(parseDecisionText('{"case":"continue"').error, /not valid JSON/);
});

test("Jev's own answer maps onto the same schema: choice -> case, a bad choice or confidence fails", () => {
  assert.equal(decisionFromJev({ choice: 'take_recommended', confidence: 0.8 }).decision.case, 'menu_recommended');
  assert.equal(decisionFromJev({ choice: 'ask_owner', confidence: 0.2, probabilities: { ask_owner: 0.7 } }).decision.confidence, 0.7);
  assert.match(decisionFromJev({ choice: 'merge', confidence: 0.9 }).error, /case is not one of/);
  assert.match(decisionFromJev({ choice: 'continue', confidence: 1.5 }).error, /confidence/);
  assert.match(decisionFromJev({ choice: 'continue', confidence: '0.9' }).error, /confidence/);
  assert.match(decisionFromJev({ choice: 'continue' }).error, /confidence/);
  assert.equal(decisionFromJev(null).ok, false);
});
