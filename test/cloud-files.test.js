import test from 'node:test';
import assert from 'node:assert/strict';
import { lstatSync, readFileSync, readdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from './helpers-tmp.js';
import { createCloudFiles, downloadCloudFile, sharedCloudFiles, safeCloudPath } from '../cloud-files.js';
import { createCloudRemote } from '../cloud-remote.js';
import { fileUrl } from '../public/media-links.js';
import { renderRecord } from '../conversation.js';

const SESSION = 'cse_FAKE0000000001', OTHER = 'cse_FAKE0000000002';
const ID = '00000000-0000-4000-8000-000000000001', NEXT = '00000000-0000-4000-8000-000000000002';
const rec = (type, content) => ({ type, message: { content } });
function shared(path = '/home/user/demo/out/index.html', id = ID, tool = id) {
  return [rec('assistant', [{ type: 'tool_use', name: 'SendUserFile', id: tool, input: { files: [path] } }]),
    rec('user', [{ type: 'tool_result', tool_use_id: tool, content: `1 file delivered to user.\n  ${path} → file_uuid: ${id}` }])];
}

function cloudForRecords(records, sentTexts) {
  return createCloudRemote({ stateDir: tmp('cloud-files-ask-'), accounts: () => [{ id: 'one', configDir: '/fake/one' }], token: () => 'fake-one', log: () => {},
    send: async ({ text }) => { sentTexts.push(text); },
    fetchImpl: async (url) => {
      if (url.includes('/api/oauth/files/')) return new Response('shared picture');
      return { ok: true, json: async () => url.includes('teleport-events')
        ? { data: records.map((payload) => ({ payload })) }
        : { data: [{ id: SESSION, title: 'Demo', environment_kind: 'anthropic_cloud', status: 'active', worker_status: 'idle', last_event_at: new Date().toISOString() }] } };
    } });
}

test('only successful shared-file results tied to an assistant call are imported; latest share wins', () => {
  const path = '/home/user/demo/out/index.html';
  const rows = [...shared(path), ...shared(path, NEXT)];
  assert.deepEqual(sharedCloudFiles(rows), [{ path, id: NEXT }]);
  assert.deepEqual(sharedCloudFiles([rows[1]]), [], 'unmatched result');
  rows[1].message.content[0].is_error = true;
  assert.deepEqual(sharedCloudFiles(rows.slice(0, 2)), [], 'failed share');
  for (const path of ['/home/user/.ssh/key.txt', '/home/user/demo/../out/x.html', '/home/user/api-token.txt', '/tmp/credentials.json', '/tmp/x.exe', '/tmp/x\0.html', '/tmp/secret/x.png']) {
    assert.equal(safeCloudPath(path), false, path);
    assert.deepEqual(sharedCloudFiles(shared(path)), []);
  }
  assert.deepEqual(sharedCloudFiles(shared(path, '../../outside')), [], 'file id is a UUID');
  assert.deepEqual(sharedCloudFiles(shared(path).map((r) => ({ ...r, isSidechain: true }))), []);
});

test('downloads are GET-only, bound to the owning login and exact host, with redirects and streaming size bounded', async () => {
  let seen;
  const bytes = await downloadCloudFile(ID, { bearer: 'fake-login', fetchImpl: async (url, opts) => { seen = { url, opts }; return new Response('hello'); } });
  assert.equal(bytes.toString(), 'hello');
  assert.equal(seen.url, `https://api.anthropic.com/api/oauth/files/${ID}/content`);
  assert.equal(seen.opts.headers.Authorization, 'Bearer fake-login');
  assert.equal(seen.opts.redirect, 'error');
  assert.equal(seen.opts.method, undefined);
  await assert.rejects(downloadCloudFile('../x', { bearer: 'fake' }), /invalid cloud file/);
  await assert.rejects(downloadCloudFile(ID), /login/);
  await assert.rejects(downloadCloudFile(ID, { bearer: 'fake', fetchImpl: async () => new Response('denied', { status: 403 }) }), /HTTP 403/);
  await assert.rejects(downloadCloudFile(ID, { bearer: 'fake', maxBytes: 2, fetchImpl: async () => new Response('hello', { headers: { 'content-length': '5' } }) }), /limit/);
  await assert.rejects(downloadCloudFile(ID, { bearer: 'fake', maxBytes: 2, fetchImpl: async () => new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(3)); c.close(); } })) }), /limit/);
});

test('private copies persist across restarts, resolve page assets and relative text links, and stay isolated by session', async () => {
  const stateDir = tmp('cloud-files-'), contents = new Map([[ID, '<html>one</html>'], [NEXT, '# Report\n']]);
  let count = 0;
  const download = async (id) => { count++; return Buffer.from(contents.get(id)); };
  const files = createCloudFiles({ stateDir, download });
  const html = '/home/user/demo/out/index.html', md = '/home/user/demo/out/report.md';
  await files.sync(SESSION, [...shared(html), ...shared(md, NEXT)], { bearer: 'fake' });
  const page = files.resolveFile(SESSION, html);
  assert.equal(page.sandbox, true);
  assert.equal(page.type, 'text/html; charset=utf-8');
  assert.equal(readFileSync(page.file, 'utf8'), '<html>one</html>');
  assert.equal(lstatSync(page.file).mode & 0o777, 0o600);
  assert.equal(lstatSync(join(stateDir, 'cloud-files', SESSION)).mode & 0o777, 0o700);
  assert.equal(files.resolveFile(SESSION, 'out/index.html').path, html);
  assert.equal(files.readText(SESSION, 'report.md', '/home/user/demo/out').text, '# Report\n');
  assert.equal(files.readText(SESSION, html).status, 415);
  assert.equal(files.resolveFile(OTHER, html).status, 404);
  assert.equal(files.resolveFile(SESSION, '/etc/passwd').status, 404);
  assert.equal(files.resolveFile(SESSION, '/home/user/demo/out/absent.png').status, 404);
  const again = createCloudFiles({ stateDir, download });
  await again.sync(SESSION, shared(html));
  assert.equal(count, 2, 'already copied, no download after restart');
  assert.equal(readFileSync(again.resolveFile(SESSION, html).file, 'utf8'), '<html>one</html>');
  const manifest = readFileSync(join(stateDir, 'cloud-files', SESSION, 'manifest.json'), 'utf8');
  assert.ok(!manifest.includes('fake'), 'login never stored');
});

test('an updated share replaces bytes at the same link; a failed replacement never serves the stale copy and can retry', async () => {
  const stateDir = tmp('cloud-files-update-');
  let broken = true;
  const files = createCloudFiles({ stateDir, download: async (id) => { if (id === NEXT && broken) throw new Error('network'); return Buffer.from(id === ID ? 'one' : 'two'); } });
  const path = '/tmp/page.html';
  await files.sync(SESSION, shared(path));
  const url = fileUrl(path, 'cloud:demo');
  await files.sync(SESSION, [...shared(path), ...shared(path, NEXT)]);
  assert.equal(files.resolveFile(SESSION, path).status, 502);
  broken = false;
  await files.sync(SESSION, [...shared(path), ...shared(path, NEXT)]);
  assert.equal(fileUrl(path, 'cloud:demo'), url);
  assert.equal(readFileSync(files.resolveFile(SESSION, path).file, 'utf8'), 'two');
  assert.equal(readdirSync(join(stateDir, 'cloud-files', SESSION, 'blobs')).length, 1, 'replaced files do not accumulate');
});

test('same-name relative files are refused as ambiguous; explicit and beside-document paths work', async () => {
  const files = createCloudFiles({ stateDir: tmp('cloud-files-ambiguous-'), download: async () => Buffer.from('ok') });
  await files.sync(SESSION, [...shared('/tmp/a/report.md'), ...shared('/tmp/b/report.md', NEXT)]);
  assert.equal(files.resolveFile(SESSION, 'report.md').status, 409);
  assert.equal(files.resolveFile(SESSION, 'report.md', '/tmp/b').path, '/tmp/b/report.md');
  assert.equal(files.resolveFile(SESSION, '/tmp/a/report.md').path, '/tmp/a/report.md');
});

test('relative page assets stay beside their page and session storage stops at the file and byte limits', async () => {
  const stateDir = tmp('cloud-files-limits-');
  let remaining;
  const files = createCloudFiles({ stateDir, download: async (id, opts) => { remaining = opts.maxBytes; return Buffer.from('asset'); } });
  await files.sync(SESSION, [...shared('/tmp/site/index.html'), ...shared('/tmp/site/assets/main.css', NEXT)]);
  assert.equal(files.resolveFile(SESSION, 'assets/main.css', '/tmp/site').path, '/tmp/site/assets/main.css');
  assert.equal(files.resolveFile(SESSION, 'assets/main.css', '/tmp/site').type, 'text/css; charset=utf-8');
  assert.equal(remaining, 50 * 1024 * 1024 - 5, 'budget includes previously copied bytes');
  const overflow = createCloudFiles({ stateDir: tmp('cloud-files-too-large-'), download: async (_, opts) => ({ length: opts.maxBytes + 1 }) });
  await overflow.sync(SESSION, shared());
  assert.equal(overflow.resolveFile(SESSION, '/home/user/demo/out/index.html').status, 502);
  const refs = Array.from({ length: 201 }, (_, n) => shared(`/tmp/page-${n}.txt`, ID, `tool-${n}`)).flat();
  await files.sync(OTHER, refs);
  assert.equal(files.resolveFile(OTHER, '/tmp/page-200.txt').status, 413);
  assert.equal(readdirSync(join(stateDir, 'cloud-files', OTHER, 'blobs')).length, 200);
  await files.sync(OTHER, [...refs, ...shared('/tmp/page-0.txt', NEXT)]);
  assert.equal(files.resolveFile(OTHER, '/tmp/page-0.txt').size, 5, 'an existing path can still update at the file limit');
});

test('symlink storage boundaries and blobs are refused', async () => {
  const stateDir = tmp('cloud-files-link-'), outside = tmp('cloud-files-outside-');
  symlinkSync(outside, join(stateDir, 'cloud-files'));
  const files = createCloudFiles({ stateDir, download: async () => Buffer.from('ok') });
  await assert.rejects(files.sync(SESSION, shared()), /plain directory/);
  assert.deepEqual(readdirSync(outside), [], 'did not make a session directory through the link');
});

test('cloud links address cloud copies for absolute and relative paths, including encoded spaces; local links are unchanged', () => {
  assert.equal(fileUrl('/home/user/out/a%20b.png', 'cloud:demo'), '/cloud-files/cloud%3Ademo/absolute/home/user/out/a%20b.png');
  assert.equal(fileUrl('out/a.png', 'cloud:demo'), '/cloud-files/cloud%3Ademo/relative/out/a.png');
  assert.equal(fileUrl('/home/user/a.png', 'local'), '/files/home/user/a.png');
  const lines = renderRecord(shared('/tmp/report.md')[0]);
  assert.ok(lines.includes('/tmp/report.md'), 'shared text remains visible as a file-panel link, not an empty image tile');
});

test('cloud remote imports shared files from later event pages, retries copies, and uses the owning account', async () => {
  const stateDir = tmp('cloud-files-remote-'), path = '/home/user/demo/report.md';
  const records = shared(path);
  let downloads = 0;
  const cloud = createCloudRemote({ stateDir, accounts: () => [{ id: 'one', configDir: '/fake/one' }], token: (dir) => dir === '/fake/one' ? 'fake-one' : null, log: () => {},
    fetchImpl: async (url, opts) => {
      assert.equal(opts.headers.Authorization, 'Bearer fake-one');
      if (url.includes('/api/oauth/files/')) { downloads++; return new Response('# Shared\n'); }
      if (url.includes('teleport-events')) return { ok: true, json: async () => url.includes('cursor=next') ? { data: [{ payload: records[1] }] } : { data: [{ payload: records[0] }], next_cursor: 'next' } };
      return { ok: true, json: async () => ({ data: [{ id: SESSION, title: 'Demo', environment_kind: 'anthropic_cloud', status: 'active', worker_status: 'idle', last_event_at: new Date().toISOString() }] }) };
    } });
  await cloud.refresh();
  const [name] = cloud.names();
  const text = await cloud.file(name, path, { text: true });
  assert.equal(text.text, '# Shared\n');
  assert.equal(downloads, 1);
  assert.match((await cloud.transcript(name)).text, /report.md/);
});

test('opening an unshared cloud file asks the session once to share it', async () => {
  const stateDir = tmp('cloud-files-ask-'), path = '/home/user/demo/report.md', sentTexts = [];
  const records = shared(path);
  const cloud = createCloudRemote({ stateDir, accounts: () => [{ id: 'one', configDir: '/fake/one' }], token: () => 'fake-one', log: () => {},
    send: async ({ text }) => { sentTexts.push(text); },
    fetchImpl: async (url) => {
      if (url.includes('/api/oauth/files/')) return new Response('# Shared\n');
      if (url.includes('teleport-events')) return { ok: true, json: async () => ({ data: records.map((payload) => ({ payload })) }) };
      return { ok: true, json: async () => ({ data: [{ id: SESSION, title: 'Demo', environment_kind: 'anthropic_cloud', status: 'active', worker_status: 'idle', last_event_at: new Date().toISOString() }] }) };
    } });
  await cloud.refresh();
  const [name] = cloud.names();
  const miss = await cloud.file(name, 'docs/tasks/HANDOVER.md', { text: true, base: '/home/user/demo' });
  assert.equal(miss.status, 404);
  assert.match(miss.error, /asked the cloud session/);
  await cloud.file(name, '/home/user/demo/docs/tasks/HANDOVER.md');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sentTexts.length, 1, 'one request per file');
  assert.match(sentTexts[0], /Send \/home\/user\/demo\/docs\/tasks\/HANDOVER\.md with SendUserFile/);
  assert.equal((await cloud.file(name, '/home/user/demo/.env.md')).status, 404);
  assert.equal((await cloud.file(name, path, { text: true })).text, '# Shared\n', 'a shared file sends nothing');
  assert.equal(sentTexts.length, 1);
});

test('incoming cloud pictures do not send share requests when the reader loads their decoded paths', async (t) => {
  const prompt = `Look at [attached picture: upload.png].
The attached pictures are in this message. Before anything else, run this, then open /tmp/upload.webp and /tmp/report-p1.webp with your Read tool:
grep -rhoE 'PICTURE_fake:[A-Za-z0-9+/=]{60,}' "$HOME/.claude/projects" | base64 -d > /tmp/upload.webp
grep -rhoE 'PICTURE_page:[A-Za-z0-9+/=]{60,}' "$HOME/.claude/projects" | base64 -d > /tmp/report-p1.webp
----- attached picture: upload.png (data for the command above, nothing to retype) -----
PICTURE_fake:AAAA
----- end of upload.png -----
----- attached picture: report.pdf page 1 (data for the command above, nothing to retype) -----
PICTURE_page:AAAA
----- end of report.pdf page 1 -----`;
  const legacy = `----- attached picture: upload.png (shrunk to a JPEG, base64) -----
Save this block to /tmp/upload.jpg with: base64 -d > /tmp/upload.jpg <<'EOF_PICTURE'
AAAA
EOF_PICTURE
then open /tmp/upload.jpg with your Read tool`;
  for (const [label, content, paths] of [
    ['string prompt', prompt, ['/tmp/upload.webp', '/tmp/report-p1.webp', 'upload.webp', './report-p1.webp']],
    ['text blocks', [{ type: 'text', text: prompt }], ['/tmp/upload.webp']],
    ['legacy picture', legacy, ['/tmp/upload.jpg']],
  ]) await t.test(label, async () => {
    const sentTexts = [], records = [rec('user', content),
      rec('assistant', [{ type: 'tool_use', name: 'Read', input: { file_path: paths[0] } }])];
    const cloud = cloudForRecords(records, sentTexts);
    await cloud.refresh();
    const [name] = cloud.names();
    for (const path of paths) {
      const missing = await cloud.file(name, path);
      assert.equal(missing.status, 404);
      assert.doesNotMatch(missing.error, /asked the cloud session/);
    }
    await cloud.file(name, paths[0].slice('/tmp/'.length), { base: '/tmp' });
    await new Promise(setImmediate);
    assert.deepEqual(sentTexts, [], 'loading an input picture must not interrupt the session');
    await cloud.file(name, '/tmp/result.webp');
    await new Promise(setImmediate);
    assert.equal(sentTexts.length, 1, 'a new output picture still gets a share request');
    assert.match(sentTexts[0], /Send \/tmp\/result.webp with SendUserFile/);
  });
});

test('only incoming attachment prompts suppress requests; explicitly shared inputs still open', async (t) => {
  const path = '/tmp/upload.webp', command = `base64 -d > ${path}`;
  const prompt = `----- attached picture: upload.png -----\n${command}`;
  for (const [label, record] of [
    ['assistant text', rec('assistant', [{ type: 'text', text: prompt }])],
    ['tool result', rec('user', [{ type: 'tool_result', content: prompt }])],
    ['sidechain', { ...rec('user', prompt), isSidechain: true }],
    ['metadata', { ...rec('user', prompt), isMeta: true }],
    ['ordinary user command', rec('user', command)],
  ]) await t.test(label, async () => {
    const sentTexts = [], cloud = cloudForRecords([record], sentTexts);
    await cloud.refresh();
    const [name] = cloud.names();
    assert.match((await cloud.file(name, path)).error, /asked the cloud session/);
    await new Promise(setImmediate);
    assert.equal(sentTexts.length, 1);
  });
  await t.test('shared input', async () => {
    const sentTexts = [], cloud = cloudForRecords([rec('user', prompt), ...shared(path)], sentTexts);
    await cloud.refresh();
    const [name] = cloud.names(), result = await cloud.file(name, path);
    assert.equal(result.path, path);
    assert.equal(readFileSync(result.file, 'utf8'), 'shared picture');
    assert.deepEqual(sentTexts, []);
  });
});
