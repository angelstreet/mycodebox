// integrate request on a docs-only branch waits for the lane's merge in the same call (owner 2026-12-05: "we should never require
// integration for a docs-only merge, it should be done directly"): the session never ends a turn on STATUS: waiting for a doc.
// A real throwaway repo with a bare origin; the lane is a fake HTTP service.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmp as makeTmpDir } from './helpers-tmp.js';
import { git, commit } from './helpers-git.js';

const SCRIPT = resolve(fileURLToPath(import.meta.url), '../../scripts/integrate');

async function lane() {
  const seen = [];
  const srv = http.createServer((req, res) => {
    seen.push(req.url);
    res.writeHead(200, { 'content-type': 'text/plain' });
    if (req.method === 'POST') return res.end('id=int-d\nposition=1\nrepo=r\n');
    res.end('id=int-d\nstate=merged\nfinal=true\nexit=0\ntext=Integration int-d: merged into main\n');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}`;
  const home = makeTmpDir('intdocs-');
  mkdirSync(join(home, 'cfg')); writeFileSync(join(home, 'cfg', 'token'), 'fake-token-0123456789abcdef', { mode: 0o600 });
  const env = { ...process.env, HOME: home, MYCODEBOX_URL: url, GHOSTY_URL: url, MYCODEBOX_CONFIG_DIR: join(home, 'cfg'), GHOSTY_STATE_DIR: join(home, 'st'),
    MYCODEBOX_SESSION: 'caller-test', TMUX: '', TMUX_PANE: '', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  return { env, seen, close: () => { srv.closeAllConnections?.(); srv.close(); } };
}
const run = (args, env, cwd) => new Promise((r) => { const p = spawn('sh', [SCRIPT, ...args], { env, cwd }); let out = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; }); p.on('close', (code) => r({ code, out })); });

// a clone of a bare origin, on `branch` carrying `files`, pushed
function repoWith(branch, files) {
  const root = makeTmpDir('intdocs-git-'), origin = join(root, 'origin.git'), work = join(root, 'work');
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  git(root, 'clone', '-q', origin, work);
  git(work, 'checkout', '-q', '-b', 'main');
  commit(work, { 'src.js': 'export const a = 0;\n', 'VERSION.txt': '1\n', 'docs/a.md': '# a\n' }, 'base');
  git(work, 'push', '-q', 'origin', 'main');
  git(work, 'remote', 'set-head', 'origin', 'main');
  git(work, 'checkout', '-q', '-b', branch);
  commit(work, files, 'change');
  git(work, 'push', '-q', '-u', 'origin', branch);
  return work;
}

const cases = [
  ['docs only (with the VERSION.txt stamp)', { 'docs/a.md': '# a2\n', 'README.md': 'r\n', 'docs/img/x.png': 'p', 'VERSION.txt': '2\n' }, true],
  ['a README of a runtime skill folder', { 'backend_server/src/agent/skills/definitions/README.md': 'r\n' }, true],
  ['a code file next to the docs', { 'docs/a.md': '# a2\n', 'src.js': 'export const a = 1;\n' }, false],
  ['a runtime skill markdown', { 'backend_server/src/agent/skills/definitions/ops/SKILL.md': 's\n' }, false],
  ['a script under docs/', { 'docs/tool.py': 'print(1)\n' }, false],
  ['VERSION.txt alone', { 'VERSION.txt': '2\n' }, false],
];
for (const [name, files, docs] of cases) {
  test(`integrate request, ${name}: ${docs ? 'waits for the merge in the same call' : 'queues and returns'}`, async () => {
    const work = repoWith('feat/x', files), l = await lane();
    try {
      const r = await run(['request', 'feat/x'], l.env, work);
      assert.equal(r.code, 0, r.out);
      if (docs) {
        assert.match(r.out, /Docs-only branch: the lane merges it now/, r.out);
        assert.match(r.out, /Integration int-d: merged into main/, r.out);
        assert.match(r.out, /No STATUS: waiting for it/, r.out);
        assert.doesNotMatch(r.out, /end the turn with STATUS: waiting/, r.out);
        assert.ok(l.seen.some((u) => u.includes('/wait')), 'the merge was awaited');
      } else {
        assert.doesNotMatch(r.out, /Docs-only/, r.out);
        assert.match(r.out, /end the turn with STATUS: waiting: integration int-d only when nothing else is left/, r.out);
        assert.ok(!l.seen.some((u) => u.includes('/wait')), 'a code branch is not awaited');
      }
    } finally { l.close(); }
  });
}

test('integrate request, docs only but INTEGRATE_DOCS_INLINE=0: queues and returns', async () => {
  const work = repoWith('docs/y', { 'docs/b.md': '# b\n' }), l = await lane();
  try {
    const r = await run(['request', 'docs/y'], { ...l.env, INTEGRATE_DOCS_INLINE: '0' }, work);
    assert.equal(r.code, 0, r.out); assert.doesNotMatch(r.out, /Docs-only/, r.out);
  } finally { l.close(); }
});

// The release note is asked for at request time, not by the done check after the merge (2026-12-11: one line of text cost a second request).
function repoWithNote(files) {
  const work = repoWith('feat/base', { 'docs/release_note/README.md': '# notes\n' });
  git(work, 'checkout', '-q', 'main'); git(work, 'merge', '-q', '--ff-only', 'feat/base'); git(work, 'push', '-q', 'origin', 'main');
  git(work, 'checkout', '-q', '-b', 'feat/n');
  commit(work, files, 'change');
  git(work, 'push', '-q', '-u', 'origin', 'feat/n');
  return work;
}
const NOTE = /Release note: this branch changes code and adds no entry to docs\/release_note\/README\.md/;
for (const [name, files, said] of [
  ['code without a release note entry', { 'src.js': 'export const a = 1;\n', 'VERSION.txt': '2\n' }, true],
  ['code with its release note entry', { 'src.js': 'export const a = 1;\n', 'docs/release_note/README.md': '# notes\n- a\n' }, false],
  ['docs only', { 'docs/a.md': '# a3\n' }, false],
]) {
  test(`integrate request, ${name}: the release note line is ${said ? 'printed and the request is still queued' : 'not printed'}`, async () => {
    const work = repoWithNote(files), l = await lane();
    try {
      const r = await run(['request', 'feat/n'], l.env, work);
      assert.equal(r.code, 0, r.out);
      assert.match(r.out, /Integration int-d queued/, r.out);
      if (said) assert.match(r.out, NOTE, r.out); else assert.doesNotMatch(r.out, NOTE, r.out);
    } finally { l.close(); }
  });
}
test('integrate request in a repo with no release note file: no release note line', async () => {
  const work = repoWith('feat/x', { 'src.js': 'export const a = 1;\n' }), l = await lane();
  try { const r = await run(['request', 'feat/x'], l.env, work); assert.equal(r.code, 0, r.out); assert.doesNotMatch(r.out, NOTE, r.out); } finally { l.close(); }
});
