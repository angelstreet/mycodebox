// Rule (f) of scripts/session-guard-hook.js: typing into ANOTHER agent session with raw tmux (send-keys, paste-buffer).
// 2026-11-30: notes typed this way reached the receiving transcript as the owner's own typing (origin human), and could answer an owner
// question. POST /api/send/<session> with `by` records the sender and is never counted as the owner.
// Allowed: the session's own pane, a private tmux server (-L / -S / TMUX_TMPDIR), `zz-` throwaway sessions, and a pane that runs no agent
// (a helper shell, a game, a REPL). A target the command line does not spell out is refused. Not a sandbox: it reads the Bash command
// (also `bash -c`, `eval`, `ssh` to this box, `$(...)`, a heredoc / here-string / echo fed to a shell), not what a script file, a shell
// function or another program runs.
import { execFileSync } from 'node:child_process';
import { hostname } from 'node:os';
import { basename } from 'node:path';
import { agentFromArgs } from '../api-extras.js';
import { shellSegments } from './live-checkout-guard.js';

const VERB = /^(?:send|send-k(?:e(?:ys?)?)?|pasteb|paste(?:-b(?:u(?:f(?:f(?:er?)?)?)?)?)?)$/;
const LEAD = /^(?:if|then|else|elif|do|while|until|!|\{|time|command|exec|nohup|env|nice|-n|\d+(?:\.\d+)?[smh]?|stdbuf|-[ioe](?:[LN]|\d+[KMGkmg]?B?)|--(?:input|output|error)=\S+)$/;   // stdbuf -o0 / -i0 / -oL / -o1M (bug-0dfb42e0)
// wrappers whose own options come before the command: the short letters and long names that take a value, and the words after the options
const WRAPPER = {
  sudo: { short: 'ugpCDhrtTRU', long: /^--(?:user|group|prompt|close-from|chdir|host|role|type|command-timeout|chroot|other-user)$/, operands: 0 },
  timeout: { short: 'ks', long: /^--(?:kill-after|signal)$/, operands: 1 },   // the duration
};
export const SHELL = /^(?:ba|z|da)?sh$/;
const LOCAL = new Set(['codebox', 'localhost', '127.0.0.1', '::1', hostname().toLowerCase()]);
const NEW_AGENT = /\b(?:claude|codex|mcode)\b/;
const ZZ = /^=?zz-/;

// the words of one `tmux ...` call -> [{ target, verb }] for the parts that type into a pane
function typingCalls(args, expand) {
  let i = 0, isPrivate = false;
  for (; i < args.length && args[i].startsWith('-') && args[i] !== '-'; i++) {
    const m = /^-([LSfcT])(.*)$/s.exec(args[i]);
    if (!m) continue;
    const v = m[2] || args[++i] || '';
    if (m[1] !== 'L' && m[1] !== 'S') continue;
    const x = expand(v);   // a socket held in a variable is a private one; the default socket is written out or left out
    isPrivate = x === null || !(m[1] === 'L' ? x === 'default' : /\/tmux-\d+\/default$/.test(x));
  }
  const parts = [[]];
  for (const w of args.slice(i)) {
    if (w === ';') parts.push([]);
    else if (w.endsWith(';') && !w.endsWith('\\;')) { parts.at(-1).push(w.slice(0, -1)); parts.push([]); }
    else parts.at(-1).push(w);
  }
  const out = [];
  for (const [verb, ...rest] of parts) {
    if (!verb || !VERB.test(verb)) continue;
    const takesValue = verb.startsWith('paste') ? 'bst' : 'cNt';
    let target = '', copyMode = false;
    for (let j = 0; j < rest.length && /^-./.test(rest[j]) && rest[j] !== '--'; j++) {
      for (let k = 1; k < rest[j].length; k++) {
        const f = rest[j][k];
        if (takesValue.includes(f)) { const v = rest[j].slice(k + 1) || rest[++j] || ''; if (f === 't') target = v; break; }
        if (f === 'X' && !verb.startsWith('paste')) copyMode = true;   // a copy-mode command types nothing into the program
      }
    }
    if (!copyMode && !isPrivate) out.push({ verb, target });
  }
  return out;
}

// `sudo -u bob -- tmux ...`, `timeout -k 2 5 tmux ...` -> the words of the command behind the wrapper
function behindWrapper(words, { short, long, operands }) {
  let i = 1;
  for (; i < words.length && /^-./.test(words[i]); i++) {
    if (words[i] === '--') { i++; break; }
    if (words[i].startsWith('--')) { if (long.test(words[i])) i++; continue; }
    const at = [...words[i]].findIndex((f, k) => k > 0 && short.includes(f));
    if (at === words[i].length - 1) i++;   // `-nu bob`; in `-ubob` the value is already there
  }
  return words.slice(i + operands);
}

// the command without what stands in front of it: assignments (passed to onAssign), keywords and wrappers
export function unwrap(words, onAssign = () => {}) {
  for (;;) {
    if (/^(?:\w+=)?\$\(./.test(words[0] || '')) words = [words[0].replace(/^(?:\w+=)?\$\(/, ''), ...words.slice(1)];   // out=$(tmux send-keys ...)
    const a = /^(\w+)=(.*)$/s.exec(words[0] || ''), wrapper = basename(words[0] || '');
    if (a) { onAssign(a[1], a[2]); words = words.slice(1); }
    else if (Object.hasOwn(WRAPPER, wrapper)) words = behindWrapper(words, WRAPPER[wrapper]);
    else if (LEAD.test(words[0] || '') || words[0] === 'export') words = words.slice(1);
    else return words;
  }
}

// what `ssh <args>` runs on this box -> its words ([] = a shell that reads stdin) | null (another box)
export function sshHere(args) {
  let j = 0;
  for (; j < args.length && args[j].startsWith('-'); j++) if (/^-[bcDEeFIiJLlmOopQRSWw]$/.test(args[j])) j++;
  const host = String(args[j] || '').replace(/^.*@/, '').toLowerCase();
  return LOCAL.has(host) ? args.slice(j + 1) : null;   // another box's tmux holds none of this box's sessions
}

export const noRedirects = (words) => words.filter((w, i) => !/^\d*[<>]|^&>/.test(w) && !/^(?:\d*(?:>>?|<{1,3})|&>>?)$/.test(words[i - 1] || ''));

// does this simple command run what arrives on its stdin as a shell script? (`bash`, `sh -s a b`, `ssh codebox`, `sudo -u x bash`)
function readsScript(words, depth = 0) {
  const [first, ...args] = noRedirects(unwrap(words));
  const bin = basename(first || '');
  if (bin === 'ssh') {
    const there = sshHere(args);
    return !!there && depth < 3 && (!there.length || readsScript(there.join(' ').split(/\s+/), depth + 1));
  }
  if (!SHELL.test(bin)) return false;
  for (let i = 0; i < args.length; i++) {
    if (/^-[a-zA-Z]*c/.test(args[i])) return false;   // the script is the -c word
    if (/^-[a-zA-Z]*s/.test(args[i])) return true;
    if (/^[-+][a-zA-Z]*[oO]$/.test(args[i])) i++;
    else if (!/^[-+]/.test(args[i])) return false;   // a script file: its stdin is data
  }
  return true;
}

// is the segment at `i`, or a later one of its pipe, a shell that runs what is passed along?
function feedsShell(segs, i) {
  if (readsScript(segs[i].words)) return true;
  if (!/^(?:cat|tee|echo|printf)$/.test(basename(unwrap(segs[i].words)[0] || ''))) return false;
  for (let j = i; segs[j]?.op === '|' && segs[j + 1]; j++) if (readsScript(segs[j + 1].words)) return true;
  return false;
}

// -> { outer: the command without heredoc bodies, scripts: the bodies a shell runs }. Other bodies are data (a file being written).
export function splitHeredocs(cmd) {
  const lines = String(cmd).split('\n'), outer = [], scripts = [];
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n];
    outer.push(line);
    const marks = [...line.matchAll(/(?<!<)<<(?!<)-?[ \t]*(['"]?)\\?(\w+)\1/g)];
    for (const [k, m] of marks.entries()) {
      let end = n + 1;
      while (end < lines.length && lines[end].replace(/^\t+/, '').trimEnd() !== m[2]) end++;
      if (end >= lines.length) break;   // no end line (`$((1<<n))`, a mention in quotes): the next lines stay commands
      const marked = marks.reduceRight((l, x, j) => `${l.slice(0, x.index)} \x01${j} ${l.slice(x.index + x[0].length)}`, line);
      const segs = shellSegments(marked), at = segs.findIndex((s) => s.words.includes(`\x01${k}`));
      if (at >= 0) {
        const clean = segs.map((s) => ({ ...s, words: s.words.filter((w) => !w.startsWith('\x01')) }));
        if (feedsShell(clean, at)) scripts.push(lines.slice(n + 1, end).join('\n'));
      }
      n = end;
    }
  }
  return { outer: outer.join('\n'), scripts };
}

// the bodies of `$(...)` and backticks the shell runs, also inside double quotes; not in single quotes, comments or after a backslash.
// `procs` (kill-search only): the unquoted `<(...)` / `>(...)` bodies are collected there
export function substitutions(cmd, procs = null) {
  const out = [];
  let q = '';
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (q === "'") { if (ch === "'") q = ''; }
    else if (ch === '\\') i++;
    else if (ch === '"') q = q ? '' : '"';
    else if (!q && ch === "'") q = "'";
    else if (!q && ch === '#' && (i === 0 || /[\s;&|(]/.test(cmd[i - 1]))) { while (i + 1 < cmd.length && cmd[i + 1] !== '\n') i++; }
    else if (ch === '`') {
      let j = i + 1;
      while (j < cmd.length && cmd[j] !== '`') j += cmd[j] === '\\' ? 2 : 1;
      if (j < cmd.length) { out.push(cmd.slice(i + 1, j)); i = j; }
    } else if (cmd[i + 1] === '(' && (ch === '$' || (procs && !q && (ch === '<' || ch === '>')))) {
      let j = i + 2, open = 1, iq = '';
      for (; j < cmd.length; j++) {
        const c = cmd[j];
        if (iq) { if (c === iq) iq = ''; else if (c === '\\' && iq === '"') j++; }
        else if (c === '\\') j++;
        else if (c === "'" || c === '"') iq = c;
        else if (c === '(') open++;
        else if (c === ')' && !--open) break;
      }
      if (j < cmd.length) { (ch === '$' ? out : procs).push(cmd.slice(i + 2, j)); i = j; }
    }
  }
  return out;
}

// -> every raw typing call on the default tmux server that the command line shows: { verb, target (null = not readable), text }
export function rawTyping(cmd, { env = {}, depth = 0, known = {} } = {}) {
  const vars = { HOME: env.HOME, TMUX_PANE: env.TMUX_PANE, ...known };
  const { outer, scripts } = splitHeredocs(cmd);
  const expand = (v) => {
    let unknown = false;
    const x = String(v).replace(/\$\{(\w+)\}|\$(\w+)/g, (m, a, b) => { const k = a || b; if (vars[k] == null) { unknown = true; return m; } return vars[k]; });
    return unknown || /\$[({]|`|\{\}/.test(x) ? null : x.replace(/\0/g, '$');
  };
  const found = [];
  const inner = (text, seen = {}) => { if (depth < 3) found.push(...rawTyping(String(text).replace(/\0/g, '$'), { env, depth: depth + 1, known: seen })); };
  const segs = shellSegments(outer.replace(/\b((?:ba|z|da)?sh)<<</g, '$1 <<<'));
  for (const [i, segment] of segs.entries()) {
    let privateEnv = false;
    let words = unwrap(segment.words, (name, value) => { if (name === 'TMUX_TMPDIR') privateEnv = true; vars[name] = expand(value) ?? (ZZ.test(value) ? value : null); });
    if (!words.length) continue;
    if (/^\$\{?\w+\}?$/.test(words[0])) { const x = expand(words[0]); if (x) words = [...x.split(/\s+/).filter(Boolean), ...words.slice(1)]; }   // T="tmux -L x"; $T send-keys
    let bin = basename(words[0] || ''), args = words.slice(1);
    if (bin === 'xargs') { const at = args.findIndex((w) => basename(w) === 'tmux'); if (at >= 0) { bin = 'tmux'; args = [...args.slice(at + 1), '{}']; } }
    const here = words.findIndex((w) => w.startsWith('<<<'));
    if (here >= 0 && readsScript(words)) inner(words[here].slice(3) || words[here + 1] || '');   // bash <<< '...'
    if ((bin === 'echo' || bin === 'printf') && segment.op === '|' && feedsShell(segs, i)) {
      const said = args.filter((w) => !/^(?:-[neE]+|--)$/.test(w));
      inner(bin === 'printf' && said[0]?.includes('%') ? said.slice(1).join('\n') : said.join(' '));
    }
    if (SHELL.test(bin)) { const at = args.findIndex((w) => /^-\w*c$/.test(w)); if (at >= 0 && args[at + 1]) inner(args[at + 1]); }
    else if (bin === 'eval') inner(args.join(' '));
    else if (bin === 'ssh') {
      const there = sshHere(args);
      if (there) inner(there.join(' '));
    } else if (bin === 'tmux' && !privateEnv) {
      for (const c of typingCalls(args, expand)) {
        // `-t "$S:0"` with S unknown, `-t $(...)`: the pane cannot be known before the command runs
        const target = expand(c.target) ?? (ZZ.test(c.target) ? c.target : null);   // `zz-x-$RANDOM`: a throwaway whatever the suffix
        found.push({ verb: c.verb, target, text: `tmux ${c.verb}${c.target ? ` -t ${c.target.replace(/\0/g, '$')}` : ''}` });
      }
    }
  }
  for (const script of scripts) inner(script);   // a script of its own: it does not see this line's shell variables
  for (const text of substitutions(outer)) inner(text, vars);
  return found;
}

// The panes a target names on the default server -> [{ session, paneId, agent }] | null (no such target)
export function panesOfTarget(target, { exec = (bin, args) => execFileSync(bin, args, { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }) } = {}) {
  let listed;
  try { listed = exec('tmux', ['list-panes', '-t', target, '-F', '#{pane_id} #{pane_pid} #{session_name}']); } catch { return null; }
  const children = new Map(), argsOf = new Map();
  for (const line of String(exec('ps', ['-eo', 'pid=,ppid=,args='])).split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    argsOf.set(m[1], m[3]);
    if (!children.has(m[2])) children.set(m[2], []);
    children.get(m[2]).push(m[1]);
  }
  const runsAgent = (root) => {
    for (let level = [root], d = 0; level.length && d < 8; d++) {
      if (level.some((p) => agentFromArgs(argsOf.get(p) || ''))) return true;
      level = level.flatMap((p) => children.get(p) || []);
    }
    return false;
  };
  // spaces, not a tab: a client without a UTF-8 locale prints a tab as `_`; the name comes last as it may hold spaces
  return String(listed).split('\n').filter(Boolean).map((l) => { const [paneId, pid, ...name] = l.split(' '); return { session: name.join(' '), paneId, agent: runsAgent(pid) }; });
}

// -> { text, target, why: 'agent'|'unreadable' } | null
export function agentPaneTyping(cmd, { self = '', env = {}, panesOf = panesOfTarget } = {}) {
  if (!/\b(?:send|send-k\w*|paste\w*)\b/.test(cmd)) return null;
  const me = String(self || '').toLowerCase();
  const { outer } = splitHeredocs(cmd);
  for (const c of rawTyping(cmd, { env })) {
    if (c.target === null) return { text: c.text, target: null, why: 'unreadable' };
    if (!c.target || (env.TMUX_PANE && c.target === env.TMUX_PANE)) continue;   // no target: the session's own pane
    const name = c.target.replace(/^=/, '').split(':')[0];
    if (name.startsWith('zz-') || (me && name.toLowerCase() === me)) continue;
    const panes = panesOf(c.target);
    if (!panes) {   // no such pane yet: refused only when this same command starts an agent for it to type into
      if (/\bnew(?:-s(?:ession)?)?\b/.test(outer) && NEW_AGENT.test(outer)) return { text: c.text, target: c.target, why: 'agent' };
      continue;
    }
    if (env.TMUX_PANE && panes.some((p) => p.paneId === env.TMUX_PANE)) continue;   // its own window, under any name
    const other = panes.find((p) => p.agent && !p.session.startsWith('zz-') && !(me && p.session.toLowerCase() === me));
    if (other) return { text: c.text, target: other.session, why: 'agent' };
  }
  return null;
}
