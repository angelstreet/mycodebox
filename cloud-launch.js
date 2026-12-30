// New-session dialog "cloud" switch (owner 2026-11-30: "add a parameter in new to toggle cloud so that i can test progressively"):
// POST /api/cloud-sessions starts one Claude Code cloud session through scripts/cloud-start (docs/CLOUD.md) instead of a tmux card.
// The VM clones the project's current branch as pushed; cloud-start refuses a branch that is not pushed as is.
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { makeTmp } from './scripts/tmp-mark.js';
import { inlineAttachments } from './cloud-attach.js';
import { envFor } from './claude-accounts.js';

const MODEL = /^[A-Za-z0-9._-]{1,40}$/;
const CODEX_ENV = /^[A-Za-z0-9._-]{1,80}$/;
export const cloudLabel = (s) => String(s || '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);

// -> { ok: true, cwd, prompt, model, label } | { ok: false, status, error }
export function checkCloudStart(b = {}, { home = homedir(), exists = existsSync } = {}) {
  const cwd = typeof b.cwd === 'string' ? b.cwd.trim() : '';
  if (!cwd || !isAbsolute(cwd) || resolve(cwd) !== cwd || !(cwd === home || cwd.startsWith(`${home}/`))) return { ok: false, status: 400, error: 'pick a project under the home folder' };
  if (!exists(join(cwd, '.git'))) return { ok: false, status: 400, error: 'the project is not a git checkout' };
  let prompt = typeof b.prompt === 'string' ? b.prompt.trim() : '';
  if (!prompt) return { ok: false, status: 400, error: 'a cloud session needs a first message (the task)' };
  if (prompt.startsWith('-')) return { ok: false, status: 400, error: 'the task must not start with -' };
  const att = inlineAttachments(prompt, { home });
  if (!att.ok) return { ok: false, status: 400, error: att.error };
  prompt = att.text;
  // any other path mention is a file on codebox
  if (/(^|\s)@\//.test(prompt.split('\n\n----- attached ')[0])) return { ok: false, status: 400, error: 'attached files stay on codebox: the cloud session cannot read them' };
  const model = b.model == null || b.model === '' ? 'sonnet' : String(b.model);
  if (!MODEL.test(model)) return { ok: false, status: 400, error: 'bad model name' };
  const label = cloudLabel(b.label);
  return { ok: true, cwd, prompt, model, label };
}

// Codex Cloud (docs/CLOUD.md): the same dialog switch with agent=codex starts one task on OpenAI's hosted Codex through
// scripts/codex-cloud-start. The environment is optional here: the script picks -e, then CODEX_CLOUD_ENV, then
// ~/.codex/cloud-env, else mycodebox.
// -> { ok: true, cwd, prompt, env, label } | { ok: false, status, error }
export function checkCodexCloudStart(b = {}, { home = homedir(), exists = existsSync } = {}) {
  const cwd = typeof b.cwd === 'string' ? b.cwd.trim() : '';
  if (!cwd || !isAbsolute(cwd) || resolve(cwd) !== cwd || !(cwd === home || cwd.startsWith(`${home}/`))) return { ok: false, status: 400, error: 'pick a project under the home folder' };
  if (!exists(join(cwd, '.git'))) return { ok: false, status: 400, error: 'the project is not a git checkout' };
  let prompt = typeof b.prompt === 'string' ? b.prompt.trim() : '';
  if (!prompt) return { ok: false, status: 400, error: 'a cloud session needs a first message (the task)' };
  if (prompt.startsWith('-')) return { ok: false, status: 400, error: 'the task must not start with -' };
  const att = inlineAttachments(prompt, { home, transcript: false });
  if (!att.ok) return { ok: false, status: 400, error: att.error };
  prompt = att.text;
  if (/(^|\s)@\//.test(prompt.split('\n\n----- attached ')[0])) return { ok: false, status: 400, error: 'attached files stay on codebox: the cloud session cannot read them' };
  if (b.env != null && b.env !== '' && !CODEX_ENV.test(String(b.env))) return { ok: false, status: 400, error: 'bad environment name' };
  const env = b.env == null || b.env === '' ? null : String(b.env);
  const label = cloudLabel(b.label);
  return { ok: true, cwd, prompt, env, label };
}

// run(file, args, opts) -> Promise<{ stdout, stderr }> (promisified execFile). accounts: the logins to try, best first (claude-accounts.js
// usableAccounts: the active one with headroom first); none given = the service's own login. A start that fails goes on to the next login (two tries).
// -> { ok, url, branch, login } | { ok: false, status, error }. `login` is the account id (default: 'default').
export async function startCloud(c, { script, run, accounts = [], onFail = () => {} }) {
  const dir = makeTmp('cloud-launch-');   // marked: the health watch removes one a crash left behind
  try {
    const f = join(dir, 'task');
    writeFileSync(f, c.prompt, { mode: 0o600 });
    const args = ['-C', c.cwd, '-m', c.model, '-f', f, ...(c.label ? ['-l', c.label] : [])];
    const list = accounts.length ? accounts.slice(0, 2) : [null];
    let last = null;
    for (const a of list) {
      const login = a?.id || 'default';
      // by=dialog in cloud-sessions.jsonl: the left panel lists the cloud sessions started from the dialog (not probes or scripted starts)
      const env = { ...(a ? envFor(a) : process.env), MYCODEBOX_SESSION: 'dialog', MYCODEBOX_BOT: c.bot || '', GHOSTY_CLAUDE_ACCOUNT: login };
      try {
        const { stdout, stderr } = await run(script, args, { timeout: 180_000, maxBuffer: 1 << 20, env });
        const url = (String(stdout).match(/https:\/\/claude\.ai\/code\/session_[A-Za-z0-9]+/) || [])[0];
        if (!url) { last = { ok: false, status: 502, error: 'cloud-start printed no session link' }; onFail(a, last.error); continue; }
        const branch = (String(stderr).match(/pushes (claude\/[A-Za-z0-9._\/-]+)/) || [])[1] || null;
        return { ok: true, url, branch, login };
      } catch (e) {
        const msg = String(e.stderr || e.message || 'cloud-start failed').trim().split('\n').filter(Boolean).at(-1) || 'cloud-start failed';
        last = { ok: false, status: 502, error: `${msg.replace(/^cloud-start: /, '')}${a ? ` (login ${login})` : ''}`.slice(0, 300) };
        onFail(a, last.error);
      }
    }
    return last;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// -> { ok, id, env, branch } | { ok: false, status, error }. scripts/codex-cloud-start prints one JSON line on stdout;
// anything else it said is an error (the last stderr line, as for cloud-start).
export async function startCodexCloud(c, { script, run }) {
  const dir = makeTmp('codex-cloud-');
  try {
    const f = join(dir, 'task');
    writeFileSync(f, c.prompt, { mode: 0o600 });
    const args = ['-C', c.cwd, '-f', f, ...(c.env ? ['-e', c.env] : []), ...(c.label ? ['-l', c.label] : [])];
    let stdout, stderr;
    try { ({ stdout, stderr } = await run(script, args, { timeout: 180_000, maxBuffer: 1 << 20, env: { ...process.env, MYCODEBOX_SESSION: 'dialog', MYCODEBOX_BOT: c.bot || '' } })); }
    catch (e) {
      const msg = String(e.stderr || e.message || 'codex-cloud-start failed').trim().split('\n').filter(Boolean).at(-1) || 'codex-cloud-start failed';
      return { ok: false, status: 502, error: msg.replace(/^codex-cloud-start: /, '').slice(0, 300) };
    }
    const last = String(stdout || '').trim().split('\n').filter(Boolean).at(-1) || '';
    let j = null; try { j = JSON.parse(last); } catch { /* not JSON */ }
    if (!j) return { ok: false, status: 502, error: (last || String(stderr || '').trim().split('\n').at(-1) || 'codex-cloud-start printed no answer').slice(0, 300) };
    if (!j.ok) return { ok: false, status: 502, error: String(j.error || 'codex cloud start failed').slice(0, 300) };
    return { ok: true, id: String(j.id), env: j.env || null, branch: j.branch || null, kind: 'codex' };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
