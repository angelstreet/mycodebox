// Rule (f) of scripts/session-guard-hook.js: typing into ANOTHER agent session with raw tmux (send-keys, paste-buffer).
// 2026-11-30: notes typed this way reached the receiving transcript as the owner's own typing (origin human), and could answer an owner
// question. POST /api/send/<session> with `by` records the sender and is never counted as the owner.
// Allowed: the session's own pane, a private tmux server (-L / -S / TMUX_TMPDIR), `zz-` throwaway sessions, and a pane that runs no agent
// (a helper shell, a game, a REPL). A target the command line does not spell out is refused. Not a sandbox: it reads the Bash command
// (also `bash -c`, `eval`, `ssh` to this box), not what a script, a shell function or another program runs.
import { execFileSync } from 'node:child_process';
import { hostname } from 'node:os';
import { basename } from 'node:path';
import { agentFromArgs } from '../api-extras.js';
import { shellSegments } from './live-checkout-guard.js';

const VERB = /^(?:send|send-k(?:e(?:ys?)?)?|pasteb|paste(?:-b(?:u(?:f(?:f(?:er?)?)?)?)?)?)$/;
const LEAD = /^(?:if|then|else|elif|do|while|until|!|\{|time|command|exec|nohup|sudo|env|nice|-n|\d+(?:\.\d+)?[smh]?|timeout|stdbuf|-o[LN]|-e[LN])$/;
const SHELL = /^(?:ba|z|da)?sh$/;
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

// -> every raw typing call on the default tmux server that the command line shows: { verb, target (null = not readable), text }
export function rawTyping(cmd, { env = {}, depth = 0 } = {}) {
  const vars = { HOME: env.HOME, TMUX_PANE: env.TMUX_PANE };
  const expand = (v) => {
    let unknown = false;
    const x = String(v).replace(/\$\{(\w+)\}|\$(\w+)/g, (m, a, b) => { const k = a || b; if (vars[k] == null) { unknown = true; return m; } return vars[k]; });
    return unknown || /\$[({]|`|\{\}/.test(x) ? null : x.replace(/\0/g, '$');
  };
  const found = [];
  const inner = (text) => { if (depth < 3) found.push(...rawTyping(String(text).replace(/\0/g, '$'), { env, depth: depth + 1 })); };
  for (let { words } of shellSegments(cmd)) {
    let privateEnv = false;
    for (;;) {
      if (/^(?:\w+=)?\$\(./.test(words[0] || '')) words = [words[0].replace(/^(?:\w+=)?\$\(/, ''), ...words.slice(1)];   // out=$(tmux send-keys ...)
      const a = /^(\w+)=(.*)$/s.exec(words[0] || '');
      if (a) { if (a[1] === 'TMUX_TMPDIR') privateEnv = true; vars[a[1]] = expand(a[2]) ?? (ZZ.test(a[2]) ? a[2] : null); words = words.slice(1); }
      else if (LEAD.test(words[0] || '') || words[0] === 'export') words = words.slice(1);
      else break;
    }
    if (!words.length) continue;
    if (/^\$\{?\w+\}?$/.test(words[0])) { const x = expand(words[0]); if (x) words = [...x.split(/\s+/).filter(Boolean), ...words.slice(1)]; }   // T="tmux -L x"; $T send-keys
    let bin = basename(words[0] || ''), args = words.slice(1);
    if (bin === 'xargs') { const at = args.findIndex((w) => basename(w) === 'tmux'); if (at >= 0) { bin = 'tmux'; args = [...args.slice(at + 1), '{}']; } }
    if (SHELL.test(bin)) { const at = args.findIndex((w) => /^-\w*c$/.test(w)); if (at >= 0 && args[at + 1]) inner(args[at + 1]); }
    else if (bin === 'eval') inner(args.join(' '));
    else if (bin === 'ssh') {
      let j = 0;
      for (; j < args.length && args[j].startsWith('-'); j++) if (/^-[bcDEeFIiJLlmOopQRSWw]$/.test(args[j])) j++;
      const host = String(args[j] || '').replace(/^.*@/, '').toLowerCase();
      if (LOCAL.has(host)) inner(args.slice(j + 1).join(' '));   // another box's tmux holds none of this box's sessions
    } else if (bin === 'tmux' && !privateEnv) {
      for (const c of typingCalls(args, expand)) {
        // `-t "$S:0"` with S unknown, `-t $(...)`: the pane cannot be known before the command runs
        const target = expand(c.target) ?? (ZZ.test(c.target) ? c.target : null);   // `zz-x-$RANDOM`: a throwaway whatever the suffix
        found.push({ verb: c.verb, target, text: `tmux ${c.verb}${c.target ? ` -t ${c.target.replace(/\0/g, '$')}` : ''}` });
      }
    }
  }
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
  for (const c of rawTyping(cmd, { env })) {
    if (c.target === null) return { text: c.text, target: null, why: 'unreadable' };
    if (!c.target || (env.TMUX_PANE && c.target === env.TMUX_PANE)) continue;   // no target: the session's own pane
    const name = c.target.replace(/^=/, '').split(':')[0];
    if (name.startsWith('zz-') || (me && name.toLowerCase() === me)) continue;
    const panes = panesOf(c.target);
    if (!panes) {   // no such pane yet: refused only when this same command starts an agent for it to type into
      if (/\bnew(?:-s(?:ession)?)?\b/.test(cmd) && NEW_AGENT.test(cmd)) return { text: c.text, target: c.target, why: 'agent' };
      continue;
    }
    if (env.TMUX_PANE && panes.some((p) => p.paneId === env.TMUX_PANE)) continue;   // its own window, under any name
    const other = panes.find((p) => p.agent && !p.session.startsWith('zz-') && !(me && p.session.toLowerCase() === me));
    if (other) return { text: c.text, target: other.session, why: 'agent' };
  }
  return null;
}
