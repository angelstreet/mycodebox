import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmp } from './helpers-tmp.js';
import { chooseOpencodeFallback } from '../seat-fallback.js';

const NOW = 1780000000000;
const plan = (name, pct) => ({ plan: name, at: NOW, stale: false, windows: [{ name: '5h', usedPercent: pct, resetsAt: Math.floor(NOW / 1000) + 3600 }] });

test('opencode has room: the opencode seat', () => {
  assert.equal(chooseOpencodeFallback({ plans: [plan('opencode', 40), plan('minimax', 10)], now: NOW }).seat, 'opencode-go:main');
});
test('opencode full: DeepSeek Flash on MiniMax', () => {
  const r = chooseOpencodeFallback({ plans: [plan('opencode', 97), plan('minimax', 10)], now: NOW });
  assert.equal(r.seat, 'minimax:main'); assert.equal(r.model, 'DeepSeek-Flash');
});
test('opencode and minimax full, or the minimax seat not ready: Sonnet', () => {
  let r = chooseOpencodeFallback({ plans: [plan('opencode', 100), plan('minimax', 99)], now: NOW });
  assert.equal(r.seat, null); assert.equal(r.model, 'sonnet');
  r = chooseOpencodeFallback({ plans: [plan('opencode', 100), plan('minimax', 1)], now: NOW, minimaxReady: false });
  assert.equal(r.seat, null);
});
test('no or stale reading never blocks a start; an expired window is open', () => {
  assert.equal(chooseOpencodeFallback({ plans: [], now: NOW }).seat, 'opencode-go:main');
  assert.equal(chooseOpencodeFallback({ plans: [{ ...plan('opencode', 100), at: NOW - 3600e3 }], now: NOW }).seat, 'opencode-go:main');
  assert.equal(chooseOpencodeFallback({ plans: [{ plan: 'opencode', at: NOW, windows: [{ name: '5h', usedPercent: 0, resetsAt: null, expired: true }] }], now: NOW }).seat, 'opencode-go:main');
});

test('cbsession -p opencode follows the chain from quota-windows.json', () => {
  const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'cbsession');
  const h = tmp('cbs-fb-');
  const w = path.join(h, 'work'); fs.mkdirSync(w);
  const state = path.join(h, 'state'); fs.mkdirSync(state);
  const authDir = path.join(h, '.minimax', 'auth', 'prod', 'en', 'mcode-public'); fs.mkdirSync(authDir, { recursive: true });
  fs.writeFileSync(path.join(authDir, 'auth-state.json'), JSON.stringify({ status: 'authenticated' }));
  fs.writeFileSync(path.join(state, 'unified-sessions.json'), JSON.stringify({ enabled: true, seats: { 'minimax:main': { enabled: true }, 'opencode-go:main': { enabled: true } } }));
  const snap = (oc, mm) => fs.writeFileSync(path.join(state, 'quota-windows.json'), JSON.stringify({ at: Date.now(), plans: [plan('opencode', oc), plan('minimax', mm)].map((p) => ({ ...p, windows: [{ ...p.windows[0], resetsAt: Math.floor(Date.now() / 1000) + 3600 }] })) }));
  const go = (n) => spawnSync('bash', [SCRIPT, '-x', '-n', n, '-d', w, '-p', 'opencode', '-m', 'deepseek/deepseek-v4.1-flash', '-t', 'x'], { encoding: 'utf8', env: { CBSESSION_BY: 'owner', PATH: process.env.PATH, HOME: h, GHOSTY_STATE_DIR: state, CBSESSION_LEGACY_PROVIDER: '1' } });
  const launch = (n) => fs.readFileSync(path.join(h, 'handovers', `${n}.launch.sh`), 'utf8');
  snap(50, 10);
  let r = go('fb1'); assert.equal(r.status, 0, r.stderr); assert.match(launch('fb1'), /bin\/opencode -m deepseek\/deepseek-v4\.1-flash/);
  snap(98, 10);
  r = go('fb2'); assert.equal(r.status, 0, r.stderr); assert.match(r.stderr, /opencode is full: DeepSeek Flash on MiniMax/);
  assert.match(launch('fb2'), /GHOSTY_UNIFIED_SEAT='minimax:main'/); assert.match(launch('fb2'), /DeepSeek-Flash/); assert.doesNotMatch(launch('fb2'), /deepseek/);
  snap(98, 99);
  r = go('fb3'); assert.equal(r.status, 0, r.stderr); assert.match(r.stderr, /Sonnet/);
  assert.match(launch('fb3'), /claude .*--model sonnet /); assert.doesNotMatch(launch('fb3'), /GHOSTY_UNIFIED_SEAT/);
});
