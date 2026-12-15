#!/usr/bin/env node
// PostToolUse(Bash) hook (owner suggestion grok-bot-limit-leaks, 2026-12-15): a large command output is capped at about 8,000
// characters before it reaches the model, and the full output is saved to a file to be read by line range (Read offset/limit).
// A session review found 39 large outputs (up to 29,857 chars) in one session and 5 compactions: the context was mostly command
// output the model read once. The hook returns hookSpecificOutput.updatedToolOutput with the same Bash response shape.
//   - kept: the first whole lines up to CAP characters of stdout, then of stderr;
//   - saved: the full output (stdout + stderr) under <state>/bash-output/<stamp>-<tool_use_id>.txt (7-day retention), or the file
//     Claude Code already persisted (persistedOutputPath) when there was one (the tool result itself is capped at 30,000 chars by
//     Claude Code, which saves the raw output and sets that field);
//   - notice: one line appended with the total size and the file path, so the model reads a narrow line range instead of re-running.
// Small outputs pass untouched; images and empty results are skipped; any error fails open (the output is left as it was).
// Installed by scripts/install-guard-hooks.js (scripts/bash-output-cap-hook.sh is the sh entry with the small-input fast path).
// Switch off: GHOSTY_OUTPUT_CAP=off (or 0); another cap: GHOSTY_OUTPUT_CAP=<characters> in the session's environment.
import { readdirSync, statSync, unlinkSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { isEntry } from './is-entry.js';

export const CAP = 8000;
export const KEEP_MS = 7 * 24 * 60 * 60 * 1000;

// Pure. The cap from the environment: a positive integer (at least 200) or CAP; off/0 handled by the caller.
export function capFromEnv(v = process.env.GHOSTY_OUTPUT_CAP) {
  const n = Number(String(v ?? '').trim());
  return Number.isFinite(n) && n >= 200 ? Math.floor(n) : CAP;
}

const textOf = (s) => (typeof s === 'string' ? s : '');
export const lineCount = (s) => (!s ? 0 : s.split('\n').length - (s.endsWith('\n') ? 1 : 0));

// Pure. At most n characters, cut at the last newline when it keeps at least half of the budget (whole lines); one huge line is cut at n.
export function cutAt(s, n) {
  if (n <= 0) return '';
  if (s.length <= n) return s;
  const slice = s.slice(0, n);
  const nl = slice.lastIndexOf('\n');
  return nl >= n * 0.5 ? slice.slice(0, nl + 1) : slice;
}

// Pure. { stdout, stderr, total, stdoutCut, stderrCut } with at most `cap` characters kept across both streams (stdout first), or null.
export function capStreams(stdout, stderr, cap = CAP) {
  const out = textOf(stdout), err = textOf(stderr);
  const total = out.length + err.length;
  if (total <= cap) return null;
  let left = cap;
  const take = (s) => { if (!s || left <= 0) return ''; const k = cutAt(s, left); left -= k.length; return k; };
  const o = take(out), e = take(err);
  return { stdout: o, stderr: e, total, stdoutCut: o.length < out.length, stderrCut: e.length < err.length };
}

// The full output as one text: stdout, then stderr on a new line when both exist.
export function fullText(stdout, stderr) {
  const out = textOf(stdout), err = textOf(stderr);
  return err ? out + (out && !out.endsWith('\n') ? '\n' : '') + err : out;
}

export function outputDir(env = process.env) {
  const state = env.GHOSTY_STATE_DIR || join(homedir(), '.local', 'state', 'ghosty');
  return join(state, 'bash-output');
}

// Delete .txt files older than keepMs in dir. -> number removed
export function pruneOld(dir, now = Date.now(), keepMs = KEEP_MS) {
  let n = 0;
  try {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.txt')) continue;
      const p = join(dir, name);
      try { const st = statSync(p); if (st.isFile() && st.mtimeMs < now - keepMs) { unlinkSync(p); n++; } } catch { /* gone */ }
    }
  } catch { /* missing folder */ }
  return n;
}

// Save text under <state>/bash-output/. -> the path
export function saveOutput(text, { stateDir, env = process.env, now = Date.now(), toolUseId = '', keepMs = KEEP_MS } = {}) {
  const dir = stateDir ? join(stateDir, 'bash-output') : outputDir(env);
  mkdirSync(dir, { recursive: true });
  pruneOld(dir, now, keepMs);
  const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
  const tag = String(toolUseId || '').replace(/[^\w-]/g, '').slice(-24) || randomBytes(4).toString('hex');
  const file = join(dir, `${stamp}-${tag}.txt`);
  writeFileSync(file, text);
  return file;
}

export function capNotice({ cap, total, lines, path }) {
  const size = `${total} characters${lines ? `, ${lines} lines` : ''}`;
  return `[output capped at ${cap} characters; full output (${size}) saved to ${path}. Read a line range with the Read tool (offset/limit) instead of printing it again.]`;
}

const addNotice = (s, notice) => (s ? (s.endsWith('\n') ? s : `${s}\n`) : '') + `${notice}\n`;

// Pure except for the save callback. Hook input -> { output, saved, total, lines } or null when the output is small or skipped.
export function capBashResponse(j, { cap = CAP, save, now = Date.now(), stateDir } = {}) {
  const tr = j?.tool_response;
  if (!tr || typeof tr !== 'object' || tr.isImage || tr.noOutputExpected) return null;
  const stdout = textOf(tr.stdout), stderr = textOf(tr.stderr);
  const c = capStreams(stdout, stderr, cap);
  if (!c) return null;
  const persisted = typeof tr.persistedOutputPath === 'string' && tr.persistedOutputPath ? tr.persistedOutputPath : '';
  const text = fullText(stdout, stderr);
  let saved, total = c.total, lines = lineCount(text);
  if (persisted) {
    saved = persisted;
    if (Number(tr.persistedOutputSize) > total) total = Number(tr.persistedOutputSize);
    lines = 0;   // the persisted file is longer than the text seen here: its line count is not known without reading it
  } else {
    saved = (save || ((t) => saveOutput(t, { stateDir, now, toolUseId: j?.tool_use_id })))(text);
  }
  if (!saved) return null;
  const notice = capNotice({ cap, total, lines, path: saved });
  let nout = c.stdout, nerr = c.stderr;
  if (stdout || !stderr) nout = addNotice(nout, notice);
  else nerr = addNotice(nerr, notice);
  // Claude Code's updatedToolOutput schema holds stdout/stderr/interrupted/isImage/noOutputExpected; the persisted* fields of the
  // input response are not part of it (a returned persistedOutputPath made Claude Code reject the rewrite and keep the original).
  const output = { ...tr, stdout: nout, stderr: nerr };
  delete output.persistedOutputPath;
  delete output.persistedOutputSize;
  return { output, saved, total, lines };
}

if (isEntry(import.meta.url, process.argv[1])) {
  // Fail open: any parse or save error prints nothing and the tool keeps its output.
  if (/^(?:off|0)$/i.test(String(process.env.GHOSTY_OUTPUT_CAP ?? '').trim())) process.exit(0);
  const cap = capFromEnv();
  let raw = '';
  process.stdin.on('data', (d) => { raw += d; }).on('end', () => {
    try {
      const j = JSON.parse(raw);
      if (j?.hook_event_name && j.hook_event_name !== 'PostToolUse') return;
      if (j?.tool_name && j.tool_name !== 'Bash') return;
      const r = capBashResponse(j, { cap });
      if (r) process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: r.output } })}\n`);
    } catch { /* fail open */ }
  });
}
