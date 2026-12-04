// aiFallback "opencode" (owner 2026-12-03): while Jev is down an ambiguous stop gets a free OpenCode model's call instead of rules-only + manager escalation.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs, { readFileSync, writeFileSync, existsSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFallbackDecider, parseOpencodeOutput, FALLBACK_MODES, OPENCODE_FALLBACK_MODEL } from '../minimax-fallback.js';
import { tmp } from './helpers-tmp.js';

const work = tmp('ocfb-');
const LOG = join(work, 'calls.jsonl');
const FAKE = join(work, 'opencode');
// A fake `opencode`: logs argv, cwd, the stdin prompt and its secret-looking env, then prints `run --format json` events by OPENCODE_FAKE_MODE.
writeFileSync(FAKE, `#!${process.execPath}
const fs = require('fs');
let inp = ''; process.stdin.on('data', (c) => (inp += c));
process.stdin.on('end', () => {
  const mode = process.env.OPENCODE_FAKE_MODE || 'ok';
  fs.appendFileSync(process.env.OPENCODE_FAKE_LOG, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), cwdFiles: fs.readdirSync(process.cwd()), stdin: inp, mode, cfg: process.env.OPENCODE_CONFIG_CONTENT, leaked: Object.keys(process.env).filter((k) => /KEY|TOKEN|SECRET/.test(k)) }) + '\\n');
  const out = (o) => console.log(JSON.stringify(o));
  const text = (t) => { out({ type: 'step_start', part: { type: 'step-start' } }); out({ type: 'text', part: { type: 'text', text: t } }); out({ type: 'step_finish', part: { type: 'step-finish', reason: 'stop', cost: 0 } }); };
  const D = (o) => JSON.stringify({ case: 'owner_decision', confidence: 0.8, reply: '', reason: 'needs the owner', ...o });
  if (mode === 'hang') { setInterval(() => {}, 1000); return; }
  if (mode === 'tool') { out({ type: 'tool_use', part: { type: 'tool', tool: 'bash' } }); text(D({})); }
  else if (mode === 'error') { out({ type: 'error', error: { name: 'APIError', data: { message: 'Free usage limit reached' } } }); process.exit(1); }
  else if (mode === 'prose') text('Sure: ' + D({}) + ' ok');
  else if (mode === 'extra') text(D({ choice: 'continue' }));
  else if (mode === 'enum') text(D({ case: 'merge' }));
  else if (mode === 'range') text(D({ confidence: 1.4 }));
  else if (mode === 'continue') text(D({ case: 'continue', confidence: 0.99, reason: 'planned step' }));
  else text(D({}));
});
`);
chmodSync(FAKE, 0o755);
const calls = () => (existsSync(LOG) ? readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const decider = (mode, o = {}) => createFallbackDecider({ provider: 'opencode', bin: FAKE, env: { PATH: process.env.PATH, HOME: work, OPENCODE_FAKE_MODE: mode, OPENCODE_FAKE_LOG: LOG, JEV_API_KEY: 'must-not-leak', OPENROUTER_TOKEN: 'x' }, tmpRoot: work, ...o });   // leak-scan: allow (fake values)
const BODY = { state: 'All good.\nNext is the cleanup of the cache code.', questions: { choice: { type: 'choice', instructions: 'What next?', criteria: { continue: 'carry on', take_recommended: 'take it', ask_owner: 'owner decides' } } } };
const FACTS = { session: 's', agent: 'claude', project: 'p', priority: 'P2', state: 'done', case: 'owner_decision', source: 'rule', flags: [], text: 'Redis or Postgres for the cache?' };

test('aiFallback "opencode" is a mode; the default model is a free OpenCode one', () => {
  assert.ok(FALLBACK_MODES.includes('opencode') && FALLBACK_MODES.includes('minimax') && FALLBACK_MODES.includes('claude') && FALLBACK_MODES.includes('off'));
  assert.match(OPENCODE_FALLBACK_MODEL, /^opencode\/.*-free$/);
});

test('parseOpencodeOutput: text parts joined, errors, tool parts refused', () => {
  const t = (s) => JSON.stringify({ type: 'text', part: { type: 'text', text: s } });
  assert.equal(parseOpencodeOutput(`${t('{"a":')}\n${t('1}')}\n`).text, '{"a":1}');
  assert.match(parseOpencodeOutput('{"type":"error","error":{"data":{"message":"Free usage limit reached"}}}\n').error, /Free usage limit/);
  assert.match(parseOpencodeOutput('', 'boom\nlast line').error, /last line/);
  assert.match(parseOpencodeOutput('garbage').error, /no answer/);
  assert.match(parseOpencodeOutput('{"type":"tool_use","part":{"type":"tool"}}\n' + t('x')).error, /tool call/);
});

test('choice(): a valid decision becomes a Jev-shaped reply, source opencode-fallback, cost 0; headless, sandboxed, prompt on stdin', async () => {
  const r = await decider('ok').choice(BODY);
  assert.equal(r.success, true); assert.equal(r.answers.choice.choice, 'ask_owner'); assert.equal(r.answers.choice.decision.case, 'owner_decision');
  assert.equal(r.cost, 0); assert.equal(r.source, 'opencode-fallback'); assert.equal(r.model, OPENCODE_FALLBACK_MODEL);
  const c = calls().at(-1);
  assert.equal(c.args[0], 'run'); assert.equal(c.args[c.args.indexOf('-m') + 1], OPENCODE_FALLBACK_MODEL); assert.equal(c.args[c.args.indexOf('--format') + 1], 'json');
  assert.match(c.stdin, /cleanup of the cache code/); assert.ok(!c.args.some((a) => /cleanup of the cache/.test(a)), 'the prompt is on stdin, not in argv');
  assert.deepEqual(c.cwdFiles, [], 'an empty directory'); assert.ok(c.cwd.startsWith(tmpdir()) || c.cwd.startsWith('/tmp'), 'not the repo');
  assert.equal(c.args[c.args.indexOf('--dir') + 1], c.cwd);
  assert.deepEqual(JSON.parse(c.cfg).permission, { bash: 'deny', edit: 'deny', webfetch: 'deny', task: 'deny' }, 'no command, write, network or sub-agent');
  assert.ok(!('*' in JSON.parse(c.cfg).permission) && !('read' in JSON.parse(c.cfg).permission), 'a blanket or read deny hangs opencode run');
  assert.deepEqual(c.leaked, [], 'no secrets in the environment');
});

test('choice(): the model is configurable, a confidence of 0.99 is capped below certainty', async () => {
  const r = await decider('continue', { model: 'opencode/other-free' }).choice(BODY);
  assert.equal(r.answers.choice.choice, 'continue'); assert.ok(r.answers.choice.confidence <= 0.95); assert.equal(r.model, 'opencode/other-free');
  assert.equal(calls().at(-1).args[calls().at(-1).args.indexOf('-m') + 1], 'opencode/other-free');
});

test('choice(): prose around the JSON, an extra key, a wrong case, a confidence out of range are all "no answer" with the validation error (one retry each)', async () => {
  for (const [mode, re] of [['prose', /text around the JSON/], ['extra', /unknown key: choice/], ['enum', /case is not one of/], ['range', /confidence/]]) {
    const n0 = calls().length;
    const r = await decider(mode).choice(BODY);
    assert.ok(!r.success && !r.answers, mode); assert.match(r.error, /^invalid decision/, mode); assert.match(r.validation, re, mode);
    assert.equal(calls().length - n0, 2, `${mode}: one retry`);
  }
});

test('timeout kills the run (it never exits on a provider error), a provider error and a tool call are errors, no retry', async () => {
  const n0 = calls().length;
  const h = await decider('hang', { timeoutMs: 400 }).choice(BODY);
  assert.match(h.error, /timeout/); assert.equal(calls().length - n0, 1);
  assert.match((await decider('error').choice(BODY)).error, /Free usage limit/);
  assert.match((await decider('tool').choice(BODY)).error, /tool call/);
  assert.match((await createFallbackDecider({ provider: 'opencode', bin: join(work, 'nope'), env: { PATH: '' } }).choice(BODY)).error, /cannot run/);
});

test('three failures in a row pause the opencode fallback', async () => {
  const d = decider('error');
  for (let i = 0; i < 3; i++) await d.choice(BODY);
  const n0 = calls().length;
  assert.match((await d.choice(BODY)).error, /paused/); assert.equal(calls().length, n0);
});

test('reviewer(): the AI triage path works through opencode too (source opencode-fallback)', async () => {
  const d = createFallbackDecider({ provider: 'opencode', bin: FAKE, env: { PATH: process.env.PATH, HOME: work, OPENCODE_FAKE_MODE: 'ok', OPENCODE_FAKE_LOG: LOG }, tmpRoot: work });
  const r = await d.reviewer({ facts: FACTS });
  assert.equal(r.source, 'opencode-fallback');   // the fake answers a decision, not a reviewer reply: an error, but with the right source
  assert.ok(r.ai || r.error);
});

// ---- through the manager: stalls.jsonl record, the daily cap, Jev answers validated, merge / push / deploy never use it ----
process.env.OPENCODE_BIN = FAKE; process.env.OPENCODE_FAKE_LOG = LOG; process.env.OPENCODE_FAKE_MODE = 'ok';
let primaryMode = '402';
const srv = http.createServer((req, res) => {
  req.on('data', () => {}); req.on('end', () => {
    res.setHeader('content-type', 'application/json');
    if (primaryMode === '402') return res.end(JSON.stringify({ success: false, error: 'OpenRouter 402: insufficient credits' }));
    if (primaryMode === 'badchoice') return res.end(JSON.stringify({ success: true, cost: 0, ms: 1, answers: { choice: { choice: 'merge_now', confidence: 0.99, probabilities: { merge_now: 0.99 } } } }));
    if (primaryMode === 'badconf') return res.end(JSON.stringify({ success: true, cost: 0, ms: 1, answers: { choice: { choice: 'continue', confidence: 7 } } }));
    res.end(JSON.stringify({ success: true, cost: 0, ms: 1, answers: { choice: { choice: 'continue', confidence: 0.9, probabilities: { continue: 0.9, take_recommended: 0.05, ask_owner: 0.05 } } } }));
  });
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const dir = tmp('ghosty-ocfb-');
Object.assign(process.env, { GHOSTY_STATE_DIR: dir, STALL_SETTLE_MS: '1000', JEV_URL: `http://127.0.0.1:${srv.address().port}/server/ai/decide`, JEV_API_KEY: 'test-key' });
const m = await import('../manager.js');
let balance = 0;
await m.initManager({ onOwnerNeeded: () => {}, credits: () => ({ ok: true, balance }) });
await m.setManagerConfig({ aiTriage: 'simulate', autoSend: false, routerShadow: false, wakeShadow: false, aiFallback: 'opencode' });
test.after(() => srv.close());
const RULE = '─'.repeat(40);
const pane = (body) => [...body.split('\n'), '✻ Baked for 1m · done 3:59 PM', RULE, '❯ ', RULE, '  ⏵⏵ bypass permissions on'];
const records = () => (existsSync(m.LOG_FILE) ? readFileSync(m.LOG_FILE, 'utf8').split('\n').flatMap((l) => { try { return l ? [JSON.parse(l)] : []; } catch { return []; } }) : []);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tick = (name, state, plain, now) => m.observe({ name, state, agent: 'claude', plain, raw: plain, changed: true, realWork: state === 'working', project: 'p', now });
async function stall(name, text) {
  tick(name, 'working', ['busy'], 0); tick(name, 'done', pane(text), 1000); tick(name, 'done', pane(text), 2500);
  for (let i = 0; i < 120 && !records().some((r) => r.session === name && r.type === 'stall'); i++) await sleep(25);
  await sleep(40);
}
const AMBIG = 'All good.\nNext is the cleanup of the cache code.';

test('manager: Jev down (402) + aiFallback opencode: the ambiguous stop is decided by OpenCode and logged as opencode-fallback, cost 0', async () => {
  await stall('oc1', AMBIG);
  const s = records().find((r) => r.type === 'stall' && r.session === 'oc1');
  assert.equal(s.jev.choice, 'ask_owner'); assert.equal(s.jev.source, 'opencode-fallback');
  const f = records().find((r) => r.type === 'fallback' && r.session === 'oc1');
  assert.equal(f.source, 'opencode-fallback'); assert.equal(f.for, 'jev'); assert.equal(f.ok, true); assert.equal(f.cost, 0); assert.equal(f.cap, 300);
});

test('manager: the daily cap stops opencode calls; "off" runs nothing', async () => {
  await m.setManagerConfig({ aiFallbackDailyCalls: 0 });
  const n0 = calls().length;
  await stall('oc2', AMBIG);
  assert.match(records().find((r) => r.type === 'stall' && r.session === 'oc2').jev.skipped, /credit used up/);
  await m.setManagerConfig({ aiFallbackDailyCalls: 300, aiFallback: 'off' });
  await stall('oc3', AMBIG);
  assert.equal(calls().length, n0, 'no opencode process');
  await m.setManagerConfig({ aiFallback: 'opencode' });
});

test('manager: an invalid model answer is no answer: the stop is not decided by it and the validation error is in the log', async () => {
  process.env.OPENCODE_FAKE_MODE = 'prose';
  await m.setManagerConfig({ aiFallback: 'off' }); await m.setManagerConfig({ aiFallback: 'opencode' });
  await stall('oc4', AMBIG);
  const s = records().find((r) => r.type === 'stall' && r.session === 'oc4');
  assert.ok(!s.jev.choice); assert.notEqual(s.source, 'jev');
  const f = records().find((r) => r.type === 'fallback' && r.session === 'oc4');
  assert.equal(f.ok, false); assert.match(f.validation, /text around the JSON/);
  process.env.OPENCODE_FAKE_MODE = 'ok';
});

test('manager: Jev itself is validated too: an unknown choice or a confidence of 7 is no answer, logged as decision_invalid', async () => {
  balance = 5; m.resetJevCooldown();
  for (const [mode, name, re] of [['badchoice', 'oc5', /case is not one of/], ['badconf', 'oc6', /confidence/]]) {
    primaryMode = mode;
    await stall(name, AMBIG);
    const s = records().find((r) => r.type === 'stall' && r.session === name);
    assert.ok(!s.jev.choice, name); assert.match(s.jev.error, /^invalid decision/); assert.notEqual(s.source, 'jev');
    assert.match(records().find((r) => r.type === 'decision_invalid' && r.session === name).validation, re);
  }
  primaryMode = 'ok'; await stall('oc7', AMBIG);
  assert.equal(records().find((r) => r.type === 'stall' && r.session === 'oc7').source, 'jev', 'a valid Jev answer still decides');
});

test('merge / push / deploy evaluations never reach the fallback: it is called for "jev" and "triage" only (the full no-fallback run is in minimax-fallback.test.js)', () => {
  const src = readFileSync(new URL('../manager.js', import.meta.url), 'utf8');
  const kinds = [...src.matchAll(/fallbackRun\('([a-z]+)'/g)].map((x) => x[1]);
  assert.ok(kinds.length >= 2); assert.deepEqual([...new Set(kinds)].sort(), ['jev', 'triage']);
});
