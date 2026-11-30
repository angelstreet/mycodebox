// Code review trial (code-review-trial.js, owner 2026-11-29): one row per merged request, never a block; dry sends nothing, report sends
// the findings to the developer; risky paths mark wouldBlock; a cap per day; an unreadable reply is a row with an error.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCodeReviewTrial, parseFindings, riskyOf } from '../code-review-trial.js';
import { tmp } from './helpers-tmp.js';

const req = (x = {}) => ({ id: `int-${Math.random().toString(16).slice(2, 10)}`, repo: 'virtualpytest', branch: 'fix/x', state: 'merged', pushed: true, mergeSha: 'b'.repeat(40), session: 'dev-1', ...x });
const FINAL = { final: true };
const mk = ({ mode = 'dry', reply = 'NO FINDINGS', files = ['src/a.py'], extra = {} } = {}) => {
  const sent = [], asked = [];
  const t = createCodeReviewTrial({ stateDir: tmp('crt-'), cfg: () => ({ mode, ...extra }),
    diffOf: async () => ({ files, stat: files.join('\n'), diff: 'diff --git a/x b/x\n+ok\n' }),
    ask: async (prompt, o) => { asked.push({ prompt, ...o }); return typeof reply === 'function' ? reply() : { ok: true, text: reply }; },
    send: async (n, text) => { sent.push([n, text]); } });
  return { t, sent, asked };
};

test('parse: findings, NO FINDINGS, unreadable', () => {
  assert.deepEqual(parseFindings('FINDING high src/a.py:12 a None crashes the loop\n- FINDING low `b.js` typo in a log'), [
    { sev: 'high', file: 'src/a.py:12', text: 'a None crashes the loop' }, { sev: 'low', file: 'b.js', text: 'typo in a log' }]);
  assert.deepEqual(parseFindings('NO FINDINGS'), []);
  assert.equal(parseFindings('looks good to me'), null);
});

test('risky: migrations, auth, infra, deploy scripts, workflows; ordinary code is not', () => {
  assert.deepEqual(riskyOf(['backend/migrations/0042_add.sql', 'src/auth_service.py', 'scripts/deploy_host.sh', '.github/workflows/ci.yml', 'infra/main.tf', 'src/page.tsx', 'docs/deploy.md']),
    ['backend/migrations/0042_add.sql', 'src/auth_service.py', 'scripts/deploy_host.sh', '.github/workflows/ci.yml', 'infra/main.tf']);
});

test('dry: one row per merged request with findings and the cost proxy; nothing sent; a non-final, unpushed, docs-only or revert request is skipped', async () => {
  const { t, sent, asked } = mk({ reply: 'FINDING medium src/a.py:3 the retry never stops' });
  const r = req();
  await t.onLane(r, FINAL); await t.onLane(r, FINAL);
  for (const x of [req({ pushed: false }), req({ docsOnly: true }), req({ revertOf: 'int-1' })]) await t.onLane(x, FINAL);
  await t.onLane(req(), { final: false });
  const rows = t.read().filter((x) => !x.pending);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].model, 'fable'); assert.equal(rows[0].mode, 'dry');
  assert.equal(rows[0].findings[0].sev, 'medium'); assert.equal(rows[0].wouldBlock, false);
  assert.ok(rows[0].promptChars > 0 && rows[0].replyChars > 0 && rows[0].ms >= 0);
  assert.equal(asked[0].model, 'fable'); assert.match(asked[0].system, /You are not its author/);
  assert.equal(sent.length, 0);
});

test('report: the findings go to the developer; a medium finding on a risky path is wouldBlock (still not blocked)', async () => {
  const { t, sent } = mk({ mode: 'report', files: ['backend/migrations/0042_add.sql'], reply: 'FINDING high backend/migrations/0042_add.sql:1 drops a column without a backup' });
  const row = await t.onLane(req(), FINAL);
  assert.equal(row.wouldBlock, true); assert.deepEqual(row.risky, ['backend/migrations/0042_add.sql']);
  assert.equal(sent.length, 1); assert.equal(sent[0][0], 'dev-1'); assert.match(sent[0][1], /report only, nothing is blocked/);
});

test('off by default, repos filter, a cap per day, an unreadable reply or a model error is a row with the error', async () => {
  assert.equal(await mk({ mode: null }).t.onLane(req(), FINAL), null);
  assert.equal(await mk({ extra: { repos: ['mycodebox'] } }).t.onLane(req(), FINAL), null);
  const capped = mk({ extra: { maxPerDay: 1 } });
  await capped.t.onLane(req(), FINAL);
  assert.match((await capped.t.onLane(req(), FINAL)).skipped, /over 1 reads today/);
  assert.equal((await mk({ reply: 'fine' }).t.onLane(req(), FINAL)).error, 'unreadable reply');
  assert.match((await mk({ reply: () => ({ ok: false, error: 'exit 1: limit' }) }).t.onLane(req(), FINAL)).error, /limit/);
});

test('a restart that cuts the read leaves a pending row; resume reads that request again once (bug-0a5458a7)', async () => {
  const stateDir = tmp('crt-cut-');
  const r = req();
  const cfg = () => ({ mode: 'dry' }), diffOf = async () => ({ files: ['src/a.py'], diff: 'diff --git a/x b/x\n+ok\n' });
  // the first process dies while the model reads
  const first = createCodeReviewTrial({ stateDir, cfg, diffOf, ask: () => new Promise(() => {}) });
  first.onLane(r, FINAL);
  await new Promise((x) => setTimeout(x, 5));
  assert.deepEqual(first.read().map((x) => !!x.pending), [true]);
  // the next process: the final notice is not sent again, resume() reads it; a second resume does nothing
  const next = createCodeReviewTrial({ stateDir, cfg, diffOf, ask: async () => ({ ok: true, text: 'NO FINDINGS' }) });
  const out = await next.resume((id) => (id === r.id ? r : null));
  assert.equal(out.length, 1); assert.deepEqual(out[0].findings, []);
  assert.deepEqual(await next.resume(() => r), []);
  assert.equal(next.read().filter((x) => !x.pending).length, 1);
  // the cap counts results, not pending rows
  assert.equal(next.read().filter((x) => x.pending).length, 1);
});
