// Files explicitly shared by a cloud session are downloaded through that session's login, never through git or a public host.
// Original VM paths are manifest keys only; local blobs have hashed names in private state storage.
import { constants, closeSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, extname, join, posix } from 'node:path';
import { FILE_TYPES } from './files-route.js';
import { isTextName, MAX_BYTES as TEXT_BYTES } from './file-view.js';
import { MAX_BYTES, MAX_FILES } from './pages.js';

const SESSION = /^cse_[A-Za-z0-9]{10,64}$/;
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const FILE_ID = new RegExp(`^${UUID}$`, 'i');
const RESULT = new RegExp(`^\\s*(/[^\\n]+?) → file_uuid: (${UUID})\\s*$`, 'gmi');
const SECRET = /secret|credential|token|passw|keystore|private[-_]?key|api[-_]?key|\.env(\.|$)|\.pem$|\.key$/i;
const blocks = (v) => Array.isArray(v) ? v : [];
const textOf = (v) => typeof v === 'string' ? v : blocks(v).filter((b) => b.type === 'text').map((b) => b.text || '').join('\n');
const fail = (status, error) => ({ status, error });
const blobName = (f) => createHash('sha256').update(f.path).digest('hex');
const typeOf = (p) => FILE_TYPES[extname(p).toLowerCase()] || (isTextName(p) ? 'text/plain; charset=utf-8' : null);

export function safeCloudPath(p) {
  return typeof p === 'string' && p.startsWith('/') && p.length < 2048 && !/[\\\x00-\x1f\x7f]/.test(p)
    && !p.slice(1).split('/').some((s) => !s || s.startsWith('.') || SECRET.test(s)) && !!typeOf(p);
}

// Only successful SendUserFile results tied to an assistant call may name a download. User prose and tool inputs alone do not.
export function sharedCloudFiles(records) {
  const calls = new Map(), files = new Map();
  for (const r of records) {
    if (!r || r.isSidechain || r.isMeta) continue;
    for (const b of blocks(r.message?.content)) {
      if (r.type === 'assistant' && b.type === 'tool_use' && b.name === 'SendUserFile' && Array.isArray(b.input?.files)) {
        calls.set(b.id, new Set(b.input.files.filter(safeCloudPath)));
      }
      if (r.type !== 'user' || b.type !== 'tool_result' || b.is_error || !calls.has(b.tool_use_id)) continue;
      for (const m of textOf(b.content).matchAll(RESULT)) {
        if (calls.get(b.tool_use_id).has(m[1])) files.set(m[1], { path: m[1], id: m[2].toLowerCase() });
      }
    }
  }
  return [...files.values()];
}

// Streaming cap applies even without Content-Length. A redirect is never followed with the account's login.
export async function downloadCloudFile(id, { bearer, fetchImpl = fetch, maxBytes = MAX_BYTES, timeoutMs = 30000 } = {}) {
  if (!FILE_ID.test(id)) throw new Error('invalid cloud file id');
  if (!bearer) throw new Error('the cloud login is unavailable');
  const response = await fetchImpl(`https://api.anthropic.com/api/oauth/files/${id}/content`, {
    headers: { Authorization: `Bearer ${bearer}`, 'anthropic-version': '2023-06-01', 'anthropic-beta': 'oauth-2025-04-20' },
    redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`cloud file download: HTTP ${response.status}`);
  if (Number(response.headers.get('content-length')) > maxBytes) { await response.body?.cancel(); throw new Error('cloud file exceeds the 50 MB session limit'); }
  const chunks = []; let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxBytes) throw new Error('cloud files exceed the 50 MB session limit');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

export function createCloudFiles({ stateDir, download = downloadCloudFile }) {
  const sessions = new Map();
  function state(id) {
    if (!SESSION.test(id)) throw new Error('invalid cloud session id');
    // Refuse links at every storage boundary; remote paths never enter these paths.
    const root = join(stateDir, 'cloud-files'), dir = join(root, id), blobs = join(dir, 'blobs');
    for (const p of [root, dir, blobs]) {
      mkdirSync(p, { recursive: true, mode: 0o700 });
      if (!lstatSync(p).isDirectory() || lstatSync(p).isSymbolicLink()) throw new Error('cloud file storage is not a plain directory');
    }
    if (!sessions.has(id)) {
      let files = [];
      try { files = JSON.parse(readFileSync(join(dir, 'manifest.json'), { encoding: 'utf8', flag: constants.O_RDONLY | constants.O_NOFOLLOW })); } catch { /* first read */ }
      sessions.set(id, { dir, blobs, files: new Map((Array.isArray(files) ? files : []).filter((f) => safeCloudPath(f.path) && FILE_ID.test(f.id)).map((f) => [f.path, f])), busy: Promise.resolve() });
    }
    return sessions.get(id);
  }
  function save(s) {
    const p = join(s.dir, 'manifest.json');
    writeFileSync(p + '.tmp', JSON.stringify([...s.files.values()]), { mode: 0o600, flag: constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW });
    renameSync(p + '.tmp', p);
  }
  function stored(s, f) {
    try { const p = join(s.blobs, blobName(f)), st = lstatSync(p); return f.ready && st.isFile() && !st.isSymbolicLink() && st.size === f.size ? p : null; } catch { return null; }
  }
  async function sync(id, records, auth) {
    const refs = sharedCloudFiles(records);
    if (!refs.length) return;
    const s = state(id);
    // Serialize refreshes of one session, including retries, so a failed update can never serve the old bytes as the new file.
    const run = s.busy.catch(() => {}).then(async () => {
      const deadline = Date.now() + 30000;
      for (const f of refs) {
        const old = s.files.get(f.path);
        if (old?.id !== f.id && (old || s.files.size < MAX_FILES)) s.files.set(f.path, f);
      }
      for (const ref of refs) {
        const f = s.files.get(ref.path);
        if (!f || stored(s, f)) continue;
        if (Date.now() >= deadline) break;   // a large share never holds a conversation refresh indefinitely
        const used = [...s.files.values()].filter((x) => x !== f).reduce((n, x) => {
          try { const st = lstatSync(join(s.blobs, blobName(x))); return n + (st.isFile() ? st.size : 0); } catch { return n; }
        }, 0);
        try {
          const bytes = await download(f.id, { ...auth, maxBytes: MAX_BYTES - used, timeoutMs: Math.max(1, deadline - Date.now()) });
          if (bytes.length > MAX_BYTES - used) throw new Error('cloud files exceed the 50 MB session limit');
          const p = join(s.blobs, blobName(f));
          writeFileSync(p + '.tmp', bytes, { mode: 0o600, flag: constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW });
          renameSync(p + '.tmp', p);
          f.size = bytes.length; f.ready = true; delete f.error;
        } catch { f.ready = false; f.error = 'This shared file could not be copied from the cloud. Reopen the conversation to retry.'; }
      }
      save(s);
    });
    s.busy = run;
    await run;
  }
  function resolveFile(id, path, base = '') {
    const s = state(id);
    let p = String(path || '');
    if (!p || /[\\\x00-\x1f\x7f]/.test(p)) return fail(400, 'bad cloud file path');
    let f = s.files.get(p);
    if (!f && !p.startsWith('/')) {
      if (base.startsWith('/')) f = s.files.get(posix.resolve(base, p));
      p = p.replace(/^(?:~\/|\.\/)/, '');
      const hits = [...s.files.values()].filter((x) => x.path.endsWith('/' + p));
      if (!f && hits.length > 1) return fail(409, 'Several shared files have that name. Open its full path.');
      f ||= hits[0];
    }
    if (!f) return s.files.size >= MAX_FILES ? fail(413, 'This cloud session has reached its 200-file copy limit.')
      : fail(404, 'This file has not been shared. Ask the cloud session to send it with SendUserFile, including any page assets.');
    const file = stored(s, f);
    if (!file) return fail(502, f.error || 'This shared file has not finished copying from the cloud.');
    return { file, path: f.path, type: typeOf(f.path), sandbox: /\.(html?|svg)$/i.test(f.path), size: f.size };
  }
  function readText(id, path, base = '') {
    const r = resolveFile(id, path, base);
    if (!r.file) return r;
    if (!isTextName(r.path)) return fail(415, 'not a text file this panel shows');
    const fd = openSync(r.file, constants.O_RDONLY | constants.O_NOFOLLOW);
    let buf;
    try { buf = Buffer.alloc(Math.min(r.size, TEXT_BYTES)); buf = buf.subarray(0, readSync(fd, buf, 0, buf.length, 0)); } finally { closeSync(fd); }
    if (buf.includes(0)) return fail(415, 'binary file');
    return { path: r.path, name: basename(r.path), text: buf.toString('utf8'), size: r.size, truncated: r.size > TEXT_BYTES };
  }
  return { sync, resolveFile, readText };
}
