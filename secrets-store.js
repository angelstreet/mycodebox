// Secrets store for Boards, Bots and Pages (DEV plan §8.3, criteria A4/A5).
// <state>/secrets/ is 0700 and every file in it 0600. Wider permissions disable the features that need a secret, with a
// reason the UI can show; this module never logs a value and never returns one to a client. `redact(text)` replaces every
// stored value and every token-shaped string with [redacted]: apply it to every error, log line, thread message and API body.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
// Token shapes redacted even when not stored here (GitHub classic/fine-grained, Anthropic/OpenAI style, Slack, AWS, bearer headers).
export const TOKEN_PATTERNS = [
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bsk-(?:ant-)?[A-Za-z0-9_-]{16,}\b/g,
  /\bxox[abp]-[A-Za-z0-9-]{10,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\b(Bearer|Basic|token)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
];
const MIN_SECRET = 8;   // shorter stored strings are not redacted by value (they would blank ordinary words)

function modeOf(st) { return st.mode & 0o777; }
function octal(m) { return '0' + m.toString(8); }

// Every string leaf of a JSON value (the secret values inside {"boss":{"url":"...","key":"..."}}).
function leaves(v, out = []) {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => leaves(x, out));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => leaves(x, out));
  return out;
}

export function createSecretsStore(stateDir) {
  const dir = path.join(stateDir, 'secrets');
  let values = null;   // cache of stored values for redact(); reset on every write/remove

  function fileOf(name) {
    if (!NAME_RE.test(name)) throw new Error(`bad secret name "${name}"`);
    return path.join(dir, name);
  }

  // Create the directory 0700 if it is missing; never chmod an existing one wider or narrower behind the owner's back.
  function ensureDir() {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  // {ok:true} or {ok:false, reason} when the directory or a file in it is readable by anyone but the owner (A4).
  function check() {
    try {
      ensureDir();
      const st = fs.statSync(dir);
      if (!st.isDirectory()) return { ok: false, reason: `${dir} is not a directory` };
      if (modeOf(st) & 0o077) return { ok: false, reason: `secrets folder is ${octal(modeOf(st))}, must be 0700 (chmod 700 ${dir})` };
      for (const f of fs.readdirSync(dir)) {
        const fst = fs.lstatSync(path.join(dir, f));
        if (fst.isSymbolicLink()) return { ok: false, reason: `secrets/${f} is a symlink; secrets must be plain files` };
        if (fst.isFile() && (modeOf(fst) & 0o077)) return { ok: false, reason: `secrets/${f} is ${octal(modeOf(fst))}, must be 0600 (chmod 600 ${path.join(dir, f)})` };
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, reason: `secrets folder unreadable: ${err.code || 'error'}` };
    }
  }

  function assertOk() {
    const c = check();
    if (!c.ok) { const e = new Error(c.reason); e.status = 503; e.reason = 'secrets_permissions'; throw e; }
  }

  function readRaw(name) {
    assertOk();
    try { return fs.readFileSync(fileOf(name), 'utf8'); } catch (err) { if (err.code === 'ENOENT') return null; throw new Error(`secret ${name} unreadable: ${err.code}`); }
  }

  // Atomic write, 0600 from creation (no window where the file is wider).
  function writeRaw(name, text) {
    assertOk();
    const f = fileOf(name), tmp = `${f}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    const fd = fs.openSync(tmp, 'wx', 0o600);
    try { fs.writeSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, f);
    values = null;
  }

  function read(name) {
    const t = readRaw(name);
    if (t == null) return null;
    try { return JSON.parse(t); } catch { throw new Error(`secret ${name} is not valid JSON`); }
  }
  function write(name, obj) { writeRaw(name, JSON.stringify(obj, null, 2) + '\n'); }
  function has(name) { try { return fs.statSync(fileOf(name)).isFile(); } catch { return false; } }
  function remove(name) { try { fs.unlinkSync(fileOf(name)); } catch (err) { if (err.code !== 'ENOENT') throw err; } values = null; }

  // Values to redact by content: every string leaf of every stored file (JSON) or the whole file (raw).
  function storedValues() {
    if (values) return values;
    const out = new Set();
    try {
      for (const f of fs.readdirSync(dir)) {
        if (f.endsWith('.tmp')) continue;
        let t; try { t = fs.readFileSync(path.join(dir, f), 'utf8'); } catch { continue; }
        let parsed; try { parsed = JSON.parse(t); } catch { parsed = t.trim(); }
        for (const v of leaves(parsed)) if (v.length >= MIN_SECRET) out.add(v);
      }
    } catch { /* no folder yet: nothing stored */ }
    values = [...out].sort((a, b) => b.length - a.length);   // longest first: a value containing another is replaced whole
    return values;
  }

  function redact(text) { return redactWith(text, storedValues()); }

  return { dir, check, assertOk, read, write, readRaw, writeRaw, has, remove, redact };
}

// Pure redaction (tested on its own): stored values first, then token shapes.
export function redactWith(text, stored = []) {
  if (text == null) return text;
  let s = String(text);
  for (const v of stored) if (v) s = s.split(v).join('[redacted]');
  for (const re of TOKEN_PATTERNS) s = s.replace(re, (m, scheme) => (scheme ? `${scheme} [redacted]` : '[redacted]'));
  return s;
}
