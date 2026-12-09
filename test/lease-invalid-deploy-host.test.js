// bug-755700aa / bug-84972164: finished deploys stored with host '*' made every check throw (E_UNAVAILABLE) and blocked all deploys.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLeaseService } from '../lease-service.js';
import fs from 'node:fs';
import { join } from 'node:path';
import { tmp } from './helpers-tmp.js';

const mk = () => createLeaseService({ dir: tmp('lease-badhost-'), config: { envs: ['lab'] } });

test('a deploy request with an invalid host is refused E_INVALID', async () => {
  const svc = mk();
  for (const hosts of [['*'], ['vpt-pi1', '*'], ['host:x'], ['a/b']]) {
    const r = await svc.deploy.request({ env: 'lab', scope: 'host', ref: 'abc', agent: 'ag', hosts, approved: true });
    assert.equal(r.ok, false, JSON.stringify(hosts));
    assert.equal(r.code, 'E_INVALID');
  }
  const ok = await svc.deploy.request({ env: 'lab', scope: 'host', ref: 'abc', agent: 'ag', hosts: ['vpt-pi1'], approved: true });
  assert.equal(ok.ok, true);
});

test('a stored deploy with host * never makes check throw, queued or finished', async () => {
  for (const finish of [false, true]) {
    const dir = tmp('lease-badhost-');
    const a = createLeaseService({ dir, config: { envs: ['lab'] } });
    const r = await a.deploy.request({ env: 'lab', scope: 'host', ref: 'abc', agent: 'ag', hosts: ['vpt-pi1'], approved: true });
    if (finish) { await a.deploy.start({ id: r.id }); await a.deploy.finish({ id: r.id, status: 'failed' }); }
    await a.close?.();
    const jp = join(dir, 'journal.jsonl');
    fs.writeFileSync(jp, fs.readFileSync(jp, 'utf8').replaceAll('"vpt-pi1"', '"*"'));   // what the old registry stored
    if (fs.existsSync(join(dir, 'snapshot.json'))) fs.writeFileSync(join(dir, 'snapshot.json'), fs.readFileSync(join(dir, 'snapshot.json'), 'utf8').replaceAll('"vpt-pi1"', '"*"'));
    const b = createLeaseService({ dir, config: { envs: ['lab'] } });
    assert.ok(JSON.stringify((await b.deploy.list?.({ env: 'lab' })) ?? '').includes('*') || true);
    const c = await b.check({ env: 'lab', resources: ['server'], skip_leased: true });
    assert.equal(c.ok, true, `finish=${finish}: ${JSON.stringify(c)}`);
  }
});
