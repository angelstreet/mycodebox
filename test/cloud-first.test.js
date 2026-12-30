// Cloud-first launch (owner 2026-12-30): routing, the cbsession dry run, the launching bot, the cloudFirst share.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmp } from './helpers-tmp.js';
import { decideRoute, isOwnerLaunch } from '../launch-route.js';
import { launchingBot } from '../launching-bot.js';
import { cloudShare, readCloudStarts } from '../cloud-first.js';
import { matchBot, buildScoringView } from '../bot-scoring.js';
import { createSessionHistory } from '../session-history.js';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'cbsession');
const home = tmp('cf-'), work = path.join(home, 'work'), state = path.join(home, 'state');
fs.mkdirSync(work); fs.mkdirSync(state);
const fake = path.join(home, 'fake-cloud-start'), seen = path.join(home, 'seen');
fs.writeFileSync(fake, `#!/bin/sh\necho "$MYCODEBOX_SESSION $MYCODEBOX_BOT $*" > "${seen}"\n`, { mode: 0o755 });
const run = (args, extra = {}) => spawnSync('bash', [SCRIPT, '-d', work, ...args], { encoding: 'utf8',
  env: { PATH: process.env.PATH, HOME: home, GHOSTY_STATE_DIR: state, CBSESSION_LEGACY_PROVIDER: '1', CBSESSION_BY: 'bot:kozy', CBSESSION_CLOUD_START: fake, ...extra } });

test('route: a bot goes to the cloud; this host needs a reason; the owner stays local', () => {
  assert.deepEqual(decideRoute({ model: 'MiniMax-M3', provider: 'minimax' }), { route: 'cloud', agent: 'claude', model: 'sonnet' });
  assert.equal(decideRoute({ provider: 'codex' }).agent, 'codex');
  assert.match(decideRoute({ local: true, reason: '  ' }).error, /needs a reason/);
  assert.equal(decideRoute({ local: true, reason: 'USB device' }).route, 'local');
  assert.match(decideRoute({ localOnly: ['-S'] }).error, /-S exists only on codebox/);
  assert.equal(decideRoute({ owner: true }).route, 'local');
  assert.equal(isOwnerLaunch({ startedBy: 'cbsession' }), false);
  assert.equal(isOwnerLaunch({ startedBy: 'cbsession', ownerFlag: true }), true);
  assert.equal(isOwnerLaunch({ startedBy: 'dashboard' }), true);
  assert.equal(isOwnerLaunch({ startedBy: 'cbsession', automation: true }), false);
});

test('cbsession: -x shows the cloud path; a local start without a reason is refused; with one it shows local', () => {
  let r = run(['-x', '-n', 'cf-dry', '-t', 'fix it']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^route: cloud \(claude sonnet\) for bot kozy\ncommand: \S+fake-cloud-start -C \S+ -l cf-dry -m sonnet -f <task>/);
  assert.match(r.stdout, /Done when:\n1\. /);
  assert.ok(!fs.existsSync(seen), 'a dry run starts nothing');
  r = run(['-x', '-n', 'cf-no', '-t', 'x', '--local']);
  assert.equal(r.status, 2); assert.match(r.stderr, /needs a reason/);
  r = run(['-x', '-n', 'cf-yes', '-t', 'x', '--local', '--local-reason', 'needs the USB board']);
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /^route: local \(needs the USB board\)$/m);
  r = run(['-x', '-n', 'cf-own', '-t', 'x', '-O']);
  assert.match(r.stdout, /^route: local \(owner\)$/m);
});

test('cbsession: outside tmux without CBSESSION_BY is a bot start; -O and --owner stay local', () => {
  const bare = (...args) => run(['-x', '-t', 'x', ...args], { CBSESSION_BY: '' });
  let r = bare('-n', 'cf-un');
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /^route: cloud /);
  r = bare('-n', 'cf-un-local', '--local');
  assert.equal(r.status, 2); assert.match(r.stderr, /needs a reason/);
  for (const flag of ['-O', '--owner']) {
    r = bare('-n', 'cf-un-own', flag);
    assert.match(r.stdout, /^route: local \(owner\)$/m, flag + r.stderr);
  }
});

test('cbsession: a real cloud start hands cloud-start the label, the starter and the bot; a brief with no Done when is refused', () => {
  let r = run(['-n', 'cf-go', '-t', 'fix it']);
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /started: cf-go in the cloud/);
  assert.match(fs.readFileSync(seen, 'utf8'), /^bot:kozy kozy -C \S+ -l cf-go -m sonnet -f /);
  const f = path.join(home, 'bare.md'); fs.writeFileSync(f, 'Goal: x.\n');
  r = run(['-n', 'cf-bare', '-f', f]);
  assert.equal(r.status, 2); assert.match(r.stderr, /Done when/);
});

test('the history keeps the launching bot and the local reason; a tick-adopted child inherits the bot', async () => {
  assert.equal(launchingBot({ startedBy: 'bot:kozy', owner: true }), 'kozy');
  assert.equal(launchingBot({ startedBy: 'cbsession', owner: true }), 'owner');
  assert.equal(launchingBot({ startedBy: 'worker', parentBot: 'konto' }), 'konto');
  const file = path.join(home, 'history.jsonl');
  const h = createSessionHistory({ file });
  await h.append({ kind: 'session.started', name: 'p', started_by: 'cbsession', bot: 'konto', local_reason: 'db on codebox' });
  await h.sync(new Map([['p', {}], ['child', { parent: 'p' }]]));
  const [p, child] = createSessionHistory({ file }).instances();
  assert.equal(p.local_reason, 'db on codebox');
  assert.equal(child.bot, 'konto');
});

test('cloudFirst is the share of a bot\'s sessions this week that ran in the cloud; owner starts do not count', () => {
  const now = Date.now(), at = new Date(now).toISOString();
  const instances = [{ name: 'a', bot: 'kozy', start: now }, { name: 'a', bot: 'kozy', start: now }, { name: 'kozy-mine', bot: 'owner', start: now }];
  fs.writeFileSync(path.join(state, 'cloud-sessions.jsonl'), [{ id: '1', at, bot: 'kozy' }, { id: '2', at, by: 'bot:kozy' }, { id: '3', at, by: 'dialog', label: 'kozy-x' }, { id: '4', at, bot: 'kozy' }].map((r) => JSON.stringify(r)).join('\n'));
  const cloudStarts = readCloudStarts(state);
  assert.deepEqual(cloudShare({ instances, cloudStarts, match: matchBot }).kozy, { cloud: 3, total: 4, pct: 75 });
  const view = buildScoringView({ instances, cloudStarts, now });
  assert.equal(view.bots.find((b) => b.id === 'kozy').weekly.detail.cloudShare.pct, 75);
  assert.equal(view.bots.find((b) => b.id === 'konto').weekly.detail.cloudShare, null);
});
