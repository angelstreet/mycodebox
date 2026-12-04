// The cheap conflict resolver (owner 2026-12-04: "the merge should be a script and automatic, not AI driven"; "a light inexpensive
// agent woken with a small context to merge the conflict").
//
// A merge conflict the lane cannot resolve deterministically (convention files, union lists, regenerated files) is offered to a chain
// of cheap models: MiniMax M3 (mcode), OpenCode's free model, Claude Haiku. Only the CONFLICTING REGIONS go into the prompt (a few
// hundred bytes): never the file, never the repository, never the session. A full session round trip costs ~150k cached tokens; this
// costs a few thousand.
//
// The answer is never trusted. It is verified by script (no conflict marker left, one answer per conflict, the file still parses) and
// the merge only goes on when every check passes. A failure is today's behaviour: the request returns to the session that asked for it.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseExecOutput, parseOpencodeOutput } from './minimax-fallback.js';
import { usableAccounts, onAccounts } from './claude-accounts.js';

export const MAX_FILES = 3;             // a merge with more conflicts than this goes back to the session
export const MAX_BLOCK_CHARS = 6000;    // the prompt carries the conflicting regions only, capped
export const CONTEXT_LINES = 6;         // unchanged lines around a conflict, for the model to place the resolution
const MARKERS = /(^|\n)(<{7}[ \n]|={7}\s*\n|>{7}[ \n]|\|{7}[ \n])/;   // a conflict marker anywhere in the result

// The cheap models, in the order they are tried. The first one that answers with a usable resolution wins; the others are the fallback
// the owner asked for ("minimax M3.1 or opencode deepseek or haiku ... a fallback to cost less").
// Claude comes before OpenCode: `opencode run` does not exit on a provider error, it retries until the timeout (measured 2026-12-04:
// 90 s with no answer), so it is the last resort.
export const CHEAP_CHAIN = [
  { name: 'minimax', model: 'minimax/MiniMax-M3.1-Flash' },
  { name: 'claude', model: 'claude-haiku-5-5' },
  { name: 'opencode', model: 'opencode/nemotron-3.5-lightning-free' },
];

// The conflicting regions of a file with git's markers. -> { blocks: [{ start, end, ours, base, theirs }], bad }
// `start` / `end` are line indexes: the block is lines [start, end) of the file.
export function parseConflicts(text) {
  const lines = String(text ?? '').split('\n');
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    if (!/^<{7} /.test(lines[i])) { i++; continue; }
    const start = i;
    i++;
    const ours = [], base = [], theirs = [];
    while (i < lines.length && !/^={7}\s*$/.test(lines[i]) && !/^\|{7} /.test(lines[i])) { ours.push(lines[i]); i++; }
    if (i >= lines.length) return { blocks: [], bad: 'the conflict is not closed' };
    if (/^\|{7} /.test(lines[i])) {          // diff3 style: the common ancestor between ours and the separator
      i++;
      while (i < lines.length && !/^={7}\s*$/.test(lines[i])) { base.push(lines[i]); i++; }
      if (i >= lines.length) return { blocks: [], bad: 'the conflict is not closed' };
    }
    i++;                                     // the ======= separator
    while (i < lines.length && !/^>{7} /.test(lines[i])) { theirs.push(lines[i]); i++; }
    if (i >= lines.length) return { blocks: [], bad: 'the conflict is not closed' };
    i++;                                     // the >>>>>>> line
    blocks.push({ start, end: i, ours, base, theirs });
  }
  return { blocks, bad: null };
}

// The prompt: the conflicting regions only, never the file. The answer format is a delimiter per conflict, so a model that writes
// prose around it still parses.
export function buildPrompt({ file, lines, blocks, subjects = [] }) {
  const out = [];
  out.push('You resolve a git merge conflict in one file.');
  out.push('Write the lines that must be in the final file: keep what both sides agree on, combine what is complementary, and when the two sides do different things, write the version that keeps the code working.');
  out.push('Never leave a conflict marker in your answer, and never explain: answer with the resolved lines only.');
  out.push('Answer in exactly this form, one block per conflict:');
  out.push('<<<RESOLVED 1>>>');
  out.push('<the resolved lines of the first conflict>');
  out.push('<<<RESOLVED 2>>>');
  out.push('<the resolved lines of the second conflict>');
  if (subjects.length) out.push(`The two sides come from: ${subjects.join('  |  ')}`);
  out.push(`FILE: ${file}`);
  blocks.forEach((b, n) => {
    out.push(`BLOCK ${n + 1} of ${blocks.length}`);
    const before = lines.slice(Math.max(0, b.start - CONTEXT_LINES), b.start);
    const after = lines.slice(b.end, b.end + CONTEXT_LINES);
    if (before.length) out.push('--- CONTEXT BEFORE ---', ...before);
    out.push('<<<OURS (the target branch)>>>', ...b.ours);
    if (b.base.length) out.push('<<<BASE (the common ancestor)>>>', ...b.base);
    out.push('<<<THEIRS (the branch being merged)>>>', ...b.theirs);
    if (after.length) out.push('--- CONTEXT AFTER ---', ...after);
  });
  return out.join('\n');
}

// The answer: one block per conflict, in order. -> [text] | null
export function parseAnswer(answer, count) {
  const text = String(answer ?? '');
  const re = /^[ \t]*<{3}\s*RESOLVED\s+(\d+)\s*>{3}[ \t]*$/gim;
  const marks = [...text.matchAll(re)];
  if (!marks.length) return null;
  const out = new Array(count).fill(null);
  for (let i = 0; i < marks.length; i++) {
    const n = Number(marks[i][1]) - 1;
    if (!Number.isInteger(n) || n < 0 || n >= count) continue;
    const from = marks[i].index + marks[i][0].length;
    const to = i + 1 < marks.length ? marks[i + 1].index : text.length;
    const body = text.slice(from, to).replace(/^\n+/, '').replace(/\s+$/, '');
    out[n] = body;
  }
  return out.every((x) => x !== null) ? out : null;
}

// The file with every conflict replaced by its resolution. -> string
export function applyBlocks(lines, blocks, resolutions) {
  const out = [];
  let cursor = 0;
  for (let i = 0; i < blocks.length; i++) {
    out.push(...lines.slice(cursor, blocks[i].start));
    out.push(...String(resolutions[i] ?? '').split('\n'));
    cursor = blocks[i].end;
  }
  out.push(...lines.slice(cursor));
  return out.join('\n');
}

// Does the file still parse? A resolution that breaks the syntax is worse than no resolution. -> { ok, why }
export function parses(file, text) {
  const ext = path.extname(String(file || '')).toLowerCase();
  try {
    if (ext === '.json') { JSON.parse(text); return { ok: true }; }
    if (ext === '.py') {
      const r = spawnSync('python3', ['-c', 'import ast,sys; ast.parse(sys.stdin.read())'], { input: text, encoding: 'utf8' });
      return r.status === 0 ? { ok: true } : { ok: false, why: 'the file does not parse as python' };
    }
    if (ext === '.js' || ext === '.mjs' || ext === '.cjs') {
      // node --check reads a .js file as CommonJS: an ES module file fails there and passes as .mjs, so both are tried. Two failures mean broken syntax.
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conflict-resolver-'));
      try {
        for (const cand of ['.cjs', '.mjs']) {
          const f = path.join(dir, `check${cand}`);
          fs.writeFileSync(f, text);
          const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
          if (r.status === 0) return { ok: true };
        }
      } finally { fs.rmSync(dir, { recursive: true, force: true }); }
      return { ok: false, why: 'the file does not parse' };
    }
  } catch (e) { return { ok: false, why: String(e?.message || e) }; }
  return { ok: true };   // no parser for this kind of file: the marker check is the whole verification
}

// The whole check on a resolved file: no marker left, and the file still parses. -> { ok, why }
export function verifyResolved(file, resolved) {
  if (MARKERS.test(resolved)) return { ok: false, why: 'a conflict marker is left in the file' };
  if (!resolved.trim()) return { ok: false, why: 'the resolution is empty' };
  return parses(file, resolved);
}

export const cacheKey = (file, text) => createHash('sha1').update(`${file}\0${text}`).digest('hex');

// ---- the cheap model calls -------------------------------------------------------------------------------------------
// One runtime, one call, the prompt on stdin (no argv length limit, no leading-dash trouble). -> { text } | { error }
function capture(cmd, args, { cwd, env, stdin, timeoutMs }) {
  return new Promise((resolve) => {
    let out = '', err = '', done = false, child = null;
    const finish = (r) => { if (done) return; done = true; if (child?.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* group already gone */ } } resolve(r); };
    try {
      child = spawn(cmd, args, { cwd, env, stdio: [stdin == null ? 'ignore' : 'pipe', 'pipe', 'pipe'], detached: true });
    } catch (e) { resolve({ error: `cannot run ${cmd}: ${e.message}` }); return; }
    if (stdin != null) { child.stdin?.on('error', () => {}); child.stdin?.end(stdin); }
    const timer = setTimeout(() => finish({ error: `${cmd} timed out after ${Math.round(timeoutMs / 1000)}s` }), timeoutMs);
    child.stdout.on('data', (d) => { if (out.length < 200000) out += d; });
    child.stderr.on('data', (d) => { if (err.length < 4000) err += d; });
    child.on('error', (e) => { clearTimeout(timer); finish({ error: `cannot run ${cmd}: ${e.code || e.message}` }); });
    child.on('close', (code) => { clearTimeout(timer); finish({ code, out, err }); });
  });
}

// The runtime of one chain step. -> { text } | { error }
export async function askCheap(step, prompt, { env = process.env, timeoutMs = 60_000 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conflict-ask-'));
  try {
    if (step.name === 'minimax') {
      const args = ['exec', '--cwd', dir, '--output-format', 'stream-json', '--permission', 'smart', '--max-steps', '1',
        '--model', step.model.includes('/') ? step.model : `minimax/${step.model}`, '--timeout', `${Math.max(1, Math.ceil(timeoutMs / 1000))}s`];
      const cfg = minimaxConfigCopy(dir, env);
      if (cfg) args.splice(1, 0, '--config', cfg);   // an exec option: before `exec` the CLI stops on "unknown option '--config'" (measured 2026-12-04)   // the owner's config asks for a working window the headless run refuses (see the helper)
      if (step.promptMode !== false) args.push('--prompt-mode', 'work');   // an unknown flag is not fatal: the run fails and the chain moves on
      if (prompt.startsWith('-')) args.push('--');
      args.push(prompt);
      const r = await capture(env.MCODE_BIN || 'mcode', args, { cwd: dir, env: { PATH: pathEnv(env), HOME: env.HOME || '', ...pickAll(env, /^(?:MINIMAX_|MCODE_)/) }, stdin: null, timeoutMs });
      const p = parseExecOutput(r.out);
      const errLine = String(r.err || '').split('\n').map((l) => l.trim()).find(Boolean);
      return p.text ? { text: p.text } : { error: (r.error || (p.error === 'no answer from mcode' && errLine ? errLine.slice(0, 200) : p.error) || `mcode exit ${r.code}`) };
    }
    if (step.name === 'opencode') {
      const e = { PATH: env.PATH || '', HOME: env.HOME || '', ...pickNoSecret(env, /^(?:XDG_|OPENCODE_)[A-Z_]*$/) };
      e.OPENCODE_CONFIG_CONTENT = JSON.stringify({ permission: { bash: 'deny', edit: 'deny', webfetch: 'deny', task: 'deny' }, share: 'disabled', autoupdate: false });
      const r = await capture(env.OPENCODE_BIN || 'opencode', ['run', '--pure', '--format', 'json', '-m', step.model, '--dir', dir], { cwd: dir, env: e, stdin: prompt, timeoutMs });
      const p = parseOpencodeOutput(r.out, r.err);
      return p.text ? { text: p.text } : { error: p.error || `opencode exit ${r.code}` };
    }
    // Claude is asked on the account rotation, not on the default account: the default one may be out of credits (measured 2026-12-04:
    // "you have hit your weekly limit" on team1's default), and a dead account would waste the whole chain.
    const stateDir = env.GHOSTY_STATE_DIR || path.join(os.homedir(), '.local', 'state', 'ghosty');
    const accts = usableAccounts(stateDir);
    const r = await onAccounts(accts, async (e) => {
      const c = await capture(env.CLAUDE_BIN || 'claude', ['-p', '--model', step.model, '--tools', '', '--no-session-persistence', '--disable-slash-commands',
        '--strict-mcp-config', '--setting-sources', '', '--output-format', 'text'], { cwd: dir, env: { PATH: e.PATH || '', HOME: e.HOME || '', ...pickAll(e, /^CLAUDE_CONFIG_DIR$/) }, stdin: prompt, timeoutMs });
      if (c.error) return { ok: false, error: c.error };
      const text = String(c.out || '').trim();
      if (!text) return { ok: false, error: String(c.err || '').trim().split('\n').pop() || `claude exit ${c.code}` };
      return { ok: true, text };
    }, { base: { PATH: env.PATH || '', HOME: env.HOME || '' } });
    return r?.ok ? { text: r.text } : { error: r?.error || 'claude gave no answer' };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// The PATH a child gets: the MiniMax runtime's own node directory first (the mcode next to it is the one that works).
const pathEnv = (env) => {
  const nodeDir = env.MCODE_NODE_DIR || '';
  return [nodeDir && path.isAbsolute(nodeDir) ? nodeDir : null, env.PATH].filter(Boolean).join(path.delimiter);
};

// The MiniMax runtime's config with the owner's working-window line dropped, as a copy: the headless run refuses a window the
// model does not offer ("Invalid model context_limit", measured 2026-12-04 on this box: the config asks for 200k, the model's
// catalog offers 512k and 1M). The owner's config is never touched: the copy lives in the temp dir of the call and goes with it.
// -> the path of the copy | null (no config, or no such line: the runtime's own config is used)
export function minimaxConfigCopy(dir, env = process.env) {
  const file = env.MINIMAX_CONFIG_FILE || path.join(os.homedir(), '.minimax', 'config.yaml');
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return null; }
  const lines = text.split('\n');
  if (!lines.some((l) => /^defaultModelContextWindow:/.test(l))) return null;
  const out = path.join(dir, 'mcode-config.yaml');
  try { fs.writeFileSync(out, lines.filter((l) => !/^defaultModelContextWindow:/.test(l)).join('\n')); } catch { return null; }
  return out;
}

// The variables a child runtime gets. The minimax one keeps its key (the CLI authenticates with it: dropping it makes every call fail);
// the opencode one drops the secret-looking names (its auth lives in its own config file).
const pickAll = (env, re) => Object.fromEntries(Object.entries(env).filter(([k]) => re.test(k)));
const pickNoSecret = (env, re) => Object.fromEntries(Object.entries(env).filter(([k]) => re.test(k) && !/KEY|TOKEN|SECRET|PASSWORD/.test(k)));

// The chain of cheap models. -> [{ name, model, ask(prompt) -> { text } | { error } }]
export function createCheapChain({ env = process.env, timeoutMs = 60_000, chain = CHEAP_CHAIN } = {}) {
  return chain.map((step) => ({ ...step, ask: (prompt) => askCheap(step, prompt, { env, timeoutMs }) }));
}

// ---- the resolution --------------------------------------------------------------------------------------------------
// Every conflicted file, one cheap model at a time. A file that no model resolves stops the whole resolution: the request then
// returns to the session, as today. -> { ok, files: [{ file, text, model }] } | { ok: false, why }
export async function resolveConflicts({ files = [], steps = [], subjects = [], cache = null, maxFiles = MAX_FILES } = {}) {
  const list = files.slice(0, maxFiles);
  if (!list.length) return { ok: false, why: 'no conflicted file' };
  if (!steps.length) return { ok: false, why: 'no cheap model is configured' };
  const done = [];
  for (const f of list) {
    const text = String(f.text ?? '');
    const parsed = parseConflicts(text);
    if (!parsed.blocks.length) return { ok: false, why: `${f.file}: ${parsed.bad || 'no conflict in the file'}` };
    const key = cacheKey(f.file, text);
    const cached = cache ? cache.get(key) : null;
    if (cached) { done.push({ file: f.file, text: cached, model: 'cache' }); continue; }
    const lines = text.split('\n');
    const prompt = buildPrompt({ file: f.file, lines, blocks: parsed.blocks, subjects });
    const whys = [];   // every step's failure is kept: the log says what each model answered
    let ok = false;
    for (const step of steps) {
      const a = await step.ask(prompt);
      if (!a || !a.text) { whys.push(`${step.name}: ${a?.error || 'no answer'}`); continue; }
      const res = parseAnswer(a.text, parsed.blocks.length);
      if (!res) { whys.push(`${step.name}: the answer does not have one block per conflict`); continue; }
      const merged = applyBlocks(lines, parsed.blocks, res);
      const v = verifyResolved(f.file, merged);
      if (!v.ok) { whys.push(`${step.name}: ${v.why}`); continue; }
      done.push({ file: f.file, text: merged, model: step.name });
      if (cache) cache.set(key, merged);
      ok = true;
      break;
    }
    if (!ok) return { ok: false, why: `${f.file}: ${whys.join('; ') || 'no model answered'}` };
  }
  return { ok: true, files: done, model: done.map((d) => d.model).join('+') };
}
