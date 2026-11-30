// found-bug --note (owner 2026-11-30): add what was learned to an OPEN bug without resolving it. Store, CLI and drain brief.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { createFoundBugs, bugsText, NOTE_MAX, NOTES_PER_BUG } from '../found-bugs.js';
import { brief, fullText } from '../scripts/bug-drain-tick.js';
import { tmp } from './helpers-tmp.js';

const BIN = join(resolve(dirname(new URL(import.meta.url).pathname), '..'), 'scripts', 'found-bug');
const run = (args, env) => new Promise((res) => execFile('sh', [BIN, ...args], { env: { PATH: process.env.PATH, ...env }, timeout: 30000 }, (e, stdout, stderr) => res({ code: e ? e.code : 0, stdout, stderr })));
async function file(bugs, title = 'device needs a replug') { return (await bugs.add({ title, session: 'filer', why: 'other-area', reason: 'r' })).bug.id; }

test('a note is added to an open bug, listed with it, and does not resolve or change it', async () => {
  const bugs = createFoundBugs({ stateDir: tmp('fbn-') }), id = await file(bugs);
  assert.deepEqual(await bugs.note(id, { text: 'step 1: unplug\nstep 2: wait 10 s', by: 'helper' }), { ok: true, count: 1 });
  assert.deepEqual(await bugs.note(id, { text: 'step 1: unplug\nstep 2: wait 10 s', by: 'other' }), { ok: true, duplicate: true, count: 1 });
  const [b] = await bugs.list();
  assert.equal(b.state, 'open'); assert.ok(!b.resolved && !b.fixed);
  assert.equal(b.notes.length, 1); assert.equal(b.notes[0].by, 'helper'); assert.equal(b.notes[0].text, 'step 1: unplug\nstep 2: wait 10 s');
  assert.match(bugsText([b]), /^bug-\w+ {2}filer: device needs a replug\n {4}note .* UTC by helper: step 1: unplug\n {6}step 2: wait 10 s\n$/);
  assert.equal((await bugs.counts()).total, 1);
});

test('a note is refused when empty, too long, too many, unknown or resolved; secrets are redacted', async () => {
  const bugs = createFoundBugs({ stateDir: tmp('fbn-') }), id = await file(bugs);
  assert.match((await bugs.note(id, { text: '   ' })).error, /required/);
  assert.match((await bugs.note(id, { text: 'x '.repeat(NOTE_MAX) })).error, /limit/);
  assert.equal((await bugs.note('bug-00000000', { text: 'hello' })).error, 'no such bug');
  assert.equal((await bugs.note(id, { text: 'password=hunter2fake99 worked' })).ok, true);
  assert.ok(!readFileSync(bugs.file, 'utf8').includes('hunter2fake99'));
  for (let i = 1; i < NOTES_PER_BUG; i++) assert.equal((await bugs.note(id, { text: `note ${i}` })).ok, true);
  assert.match((await bugs.note(id, { text: 'one more' })).error, /already has/);
  await bugs.resolve(id, { commit: 'abc1234', by: 'x' });
  assert.match((await bugs.note(id, { text: 'late' })).error, /already resolved \(fixed in abc1234\)/);
  assert.doesNotMatch(bugsText(await bugs.list()), /note /);
});

test('the bug-drain worker reads the notes', async () => {
  const bugs = createFoundBugs({ stateDir: tmp('fbn-') }), id = await file(bugs);
  await bugs.note(id, { text: 'the replug needs a person at the rack', by: 'helper' });
  const [b] = await bugs.list();
  assert.match(brief(b, { provider: 'claude' }), /- note by helper at .*: the replug needs a person at the rack\n/);
  assert.match(fullText(b), /person at the rack/);
});

test('found-bug --note posts the text and session, says when it is a duplicate, and shows refusals', async () => {
  const bugs = createFoundBugs({ stateDir: tmp('fbn-') }), id = await file(bugs), seen = [];
  const srv = http.createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    const m = /^\/api\/bugs\/([^/]+)\/note$/.exec(req.url);
    seen.push(`${req.method} ${req.url}`);
    if (req.method === 'POST' && m) { const b = JSON.parse(body); const r = await bugs.note(m[1], { text: b.text, by: b.session }); res.writeHead(r.ok ? 200 : r.error === 'no such bug' ? 404 : 400); return res.end(JSON.stringify(r)); }
    res.writeHead(404); res.end('{"ok":false}');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const home = tmp('fbn-home-'), env = { HOME: home, GHOSTY_URL: `http://127.0.0.1:${srv.address().port}`, GHOSTY_STATE_DIR: tmp('fbn-state-'), MYCODEBOX_CONFIG_DIR: join(home, 'none'), FOUND_BUG_SESSION: 'noter' };
  try {
    const text = 'press "reset"\nthen C:\\path';
    const r = await run(['--note', id, text], env);
    assert.equal(r.code, 0, r.stderr); assert.equal(r.stdout, `note added to ${id}\n`);
    const [b] = await bugs.list(); assert.equal(b.notes[0].text, text); assert.equal(b.notes[0].by, 'noter');
    assert.match((await run(['--note', id, text, '--session', 'two'], env)).stdout, /already has this note/);
    const no = await run(['--note', 'bug-00000000', 'x'], env); assert.equal(no.code, 1); assert.match(no.stderr, /no such bug/);
    const n = seen.length;
    for (const args of [['--note'], ['--note', id], ['--note', id, 'a', 'b'], ['--note', id, '--commit', 'x']]) assert.equal((await run(args, env)).code, 1, args.join(' '));
    assert.equal(seen.length, n);
    const down = await run(['--note', id, 'later'], { ...env, GHOSTY_URL: 'http://127.0.0.1:1' });
    assert.equal(down.code, 5); assert.match(down.stderr, /NOT saved/);
    const help = await run(['--help'], env); assert.match(help.stdout, /found-bug --note <id>/); assert.match(help.stdout, /Exit: 0 filed/);
  } finally { await new Promise((r) => srv.close(r)); }
});

test('the server routes a note, and lets a Mac client add one', () => {
  const src = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(src, /\(claim\|note\)\$\//);
  assert.match(src, /foundBugs\.note\([^;]*sessionOfRequest\(remoteClient, b\?\.session\)/);
});
