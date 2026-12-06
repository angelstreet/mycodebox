import test from 'node:test';
import assert from 'node:assert/strict';
import { RULE_SWITCHES, RULE_LINES, rulesOffOf, ruleOnIn, switchValue, switchesView, applyRuleSwitches, switchesHtml } from '../public/rule-switches.js';
import { checkPlainAsk } from '../public/plain-ask.js';
import { finding } from '../done-check.js';

const bad = (m) => Object.assign(new Error(m), { status: 400 });
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

test('every switch has a unique key, its default among its values, and a plain line', () => {
  const keys = RULE_SWITCHES.map((s) => s.key);
  assert.equal(new Set(keys).size, keys.length);
  for (const s of RULE_SWITCHES) { assert.ok(s.values.includes(s.def), s.key); assert.ok(s.what.length > 10, s.key); }
  assert.ok(keys.includes('plainWords'), 'the plain-words check can be turned off (owner 2026-12-06)');
});

test('a missing or unknown value reads as the default; a known one as itself', () => {
  const s = RULE_SWITCHES.find((x) => x.key === 'proofRisk');
  assert.equal(switchValue(s, {}), 'off');
  assert.equal(switchValue(s, { proofRisk: 'nonsense' }), 'off');
  assert.equal(switchValue(s, { proofRisk: 'dry' }), 'dry');
  assert.equal(switchesView({ plainWords: 'off' }).find((x) => x.key === 'plainWords').value, 'off');
});

test('applying a body sets only the named switches and refuses a value outside the list', () => {
  const cfg = { enabled: true };
  applyRuleSwitches({ plainWords: 'off', goalCheck: 'dry', enabled: false }, cfg, bad);
  assert.deepEqual(cfg, { enabled: true, plainWords: 'off', goalCheck: 'dry' });
  assert.throws(() => applyRuleSwitches({ plainWords: 'dry' }, cfg, bad), /plainWords must be one of: live, off/);
  assert.equal(cfg.plainWords, 'off', 'a refused value changes nothing');
});

test('the sheet marks the current value of each switch', () => {
  const html = switchesHtml(switchesView({ plainWords: 'off' }), esc);
  assert.match(html, /data-rs="plainWords" data-v="off" aria-pressed="true"/);
  assert.match(html, /data-rs="plainWords" data-v="live" aria-pressed="false"/);
});

test('POST /api/manager body: setManagerConfig writes a switch to manager.json and keeps the other keys', async () => {
  const { tmp } = await import('./helpers-tmp.js');
  const { readFileSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const dir = tmp('ghosty-rule-switches-');
  process.env.GHOSTY_STATE_DIR = dir;
  writeFileSync(join(dir, 'manager.json'), JSON.stringify({ doneCheck: 'live', rulesJudgePerHour: 12 }));
  const m = await import('../manager.js');
  await m.initManager({});
  await m.setManagerConfig({ plainWords: 'off' });
  await m.setManagerConfig({ ruleOff: { id: 'donecheck.releaseNote', off: true } });
  const disk = JSON.parse(readFileSync(join(dir, 'manager.json'), 'utf8'));
  assert.equal(disk.plainWords, 'off');
  assert.equal(disk.rulesJudgePerHour, 12);
  assert.deepEqual(disk.rulesOff, ['donecheck.releaseNote']);
  await assert.rejects(m.setManagerConfig({ goalCheck: 'maybe' }), /goalCheck must be one of/);
});

test('a single rule line turns off and back on; an unknown id or value is refused (owner 2026-12-06: "disable per line")', () => {
  const cfg = {};
  applyRuleSwitches({ ruleOff: { id: 'plain.ids', off: true } }, cfg, bad);
  applyRuleSwitches({ ruleOff: { id: 'donecheck.uncommitted', off: true } }, cfg, bad);
  assert.deepEqual(rulesOffOf(cfg), ['plain.ids', 'donecheck.uncommitted']);
  applyRuleSwitches({ ruleOff: { id: 'plain.ids', off: false } }, cfg, bad);
  assert.deepEqual(rulesOffOf(cfg), ['donecheck.uncommitted']);
  assert.throws(() => applyRuleSwitches({ ruleOff: { id: 'plain.nope', off: true } }, cfg, bad), /ruleOff must be/);
  assert.throws(() => applyRuleSwitches({ ruleOff: { id: 'plain.ids', off: 'yes' } }, cfg, bad), /ruleOff must be/);
  assert.deepEqual(rulesOffOf({ rulesOff: ['plain.ids', 'gone.rule'] }), ['plain.ids'], 'a removed id is ignored');
  assert.ok(Object.keys(RULE_LINES).every((id) => /^(plain|donecheck)\./.test(id)));
});

test('Plain words obeys its line switches: ids off lets a file name through, the others still apply', () => {
  const text = 'Summary:\n- Should I keep the old page in server.js or remove it?\nSTATUS: needs-owner: keep or remove';
  assert.equal(checkPlainAsk(text).ok, false);
  const on = ruleOnIn({ rulesOff: ['plain.ids'] });
  assert.equal(checkPlainAsk(text, { ruleOn: on }).ok, true);
  assert.equal(checkPlainAsk('no block here', { ruleOn: on }).ok, false, 'the Summary line is still on');
  assert.equal(checkPlainAsk('no block here', { ruleOn: ruleOnIn({ rulesOff: ['plain.summary'] }) }).ok, true);
});

test('Done check obeys its line switches: uncommitted off judges only the commits', () => {
  const facts = { branch: 'feat/x', notOnMain: [], uncommitted: ['a.js'] };
  assert.ok(finding(facts));
  assert.equal(finding(facts, ruleOnIn({ rulesOff: ['donecheck.uncommitted'] })), null);
  const both = { branch: 'feat/x', notOnMain: [{ sha: 'abc1234', subject: 's' }], uncommitted: ['a.js'] };
  assert.doesNotMatch(finding(both, ruleOnIn({ rulesOff: ['donecheck.uncommitted'] })).text, /uncommitted/);
});
