// Rule (g) of scripts/session-guard-hook.js: a kill whose pids come from a search of the whole host. kill-guard.py (next to this hook)
// reads only `killall` / `pkill`; on 2026-11-30 a tester's `for p in $(pgrep -f ..); do kill $p; done` went past it and ended other
// sessions' test processes (its own cwd filter matched theirs too). Refused: one command holding BOTH a host-wide search (pgrep, pidof,
// `ps | grep/awk`, a /proc glob) and a kill of pids it does not spell out (`$p`, `$(..)`, `xargs kill`). A filter inside the loop does
// not count: the guard cannot tell a right ownership check from a wrong one. So: list first, check, then `kill <pid>` by number.
// Also refused: an unscoped `pkill` that kill-guard.py misses behind `do`, `then` or `bash -c`.
// Not a sandbox: it reads the Bash command, not what a script file runs, nor pids carried over from an earlier command.
import { basename } from 'node:path';
import { shellSegments } from './live-checkout-guard.js';
import { splitHeredocs, substitutions, unwrap, noRedirects, sshHere, SHELL } from './send-keys-guard.js';

// every simple command the line shows, in order, also inside heredoc scripts, `$(..)`, `bash -c`, `eval` and `ssh` to this box
function commands(cmd, depth = 0, out = []) {
  const { outer, scripts } = splitHeredocs(cmd);
  const inner = (text) => { if (depth < 3) commands(String(text).replace(/\0/g, '$'), depth + 1, out); };
  for (const { words, op } of shellSegments(outer)) {
    const [first, ...args] = noRedirects(unwrap(words, (name, value) => out.push({ assign: name, value })));
    const bin = basename(first || '');
    out.push({ bin, args, op, words });
    if (SHELL.test(bin)) { const at = args.findIndex((w) => /^-\w*c$/.test(w)); if (at >= 0 && args[at + 1]) inner(args[at + 1]); }
    else if (bin === 'eval') inner(args.join(' '));
    else if (bin === 'ssh') { const there = sshHere(args); if (there) inner(there.join(' ')); }
  }
  for (const text of [...scripts, ...substitutions(outer)]) inner(text);
  return out;
}

// pgrep / pkill words -> { scoped: tied to a parent, session or group, patterns }
function selection(args) {
  const patterns = [];
  let scoped = false;
  for (let i = 0; i < args.length; i++) {
    const w = args[i];
    if (w === '--') { patterns.push(...args.slice(i + 1).filter((x) => x !== ')')); break; }
    if (/^--(?:parent|session|pgroup)(?:=|$)/.test(w) || /^-[a-zA-Z]*[Psg](?:\d|\$|$)/.test(w)) { scoped = true; if (/[Psg]$|^--\w+$/.test(w)) i++; }
    else if (/^-[a-zA-Z]*[duUGtrF]$/.test(w)) i++;   // an option with its value in the next word
    else if (!w.startsWith('-') && w !== ')') patterns.push(w);
  }
  return { scoped, patterns };
}

// a path that is this session's: its folder, `$PWD`, or a checkout under a home folder. A shared prefix like /tmp/lane-state- is not
const ownPath = (text, cwd) => /\$\{?PWD\b|\$\(pwd\b/.test(text) || (cwd.length > 1 && text.includes(cwd)) || /\/home\/[\w.-]+\/[\w.-]+/.test(text.replace(/\0/g, '$'));

// -> the host-wide search (text) | null
function hostSearch(list, cwd) {
  for (let i = 0; i < list.length; i++) {
    const { bin, args, op, words } = list[i];
    if (!bin) continue;
    if (bin === 'pgrep') {
      const { scoped, patterns } = selection(args);
      // `$(pgrep -f "$(pwd)/x")`: the splitter cuts at the inner `)`, so the whole word list is read for the path
      if (!scoped && !ownPath(args.join(' '), cwd)) return `pgrep ${patterns.join(' ')}`.trim();
    } else if (bin === 'pidof') return `pidof ${args.join(' ')}`;
    else if (bin === 'ps' && op === '|' && !args.some((w) => /^(?:--(?:ppid|pid|sid)\b|-?[a-zA-Z]*[ps]$|-[ps]\d)/.test(w))) {
      let text = '', matches = false;
      for (let j = i; list[j]?.op === '|' && list[j + 1]; j++) {
        const next = list[j + 1];
        if (/^(?:grep|egrep|fgrep|rg|awk|sed)$/.test(next.bin)) { matches = true; text += ` ${next.args.join(' ')}`; }
      }
      if (matches && !ownPath(text, cwd)) return 'ps | grep';
    }
    if (words?.some((w) => /^\/proc\/(?:\*|\[0-9\])/.test(w))) return 'a /proc/[0-9]* scan';
  }
  return null;
}

// -> the kill of pids the command does not spell out (text) | null
function unnamedKill(list) {
  // `server & pid=$!` ... `kill $pid`: the shell's own record of what it started
  const started = new Set(list.filter((c) => c.assign && /^\$\{?!\}?$/.test(c.value)).map((c) => c.assign));
  const own = (w) => /^(?:%\S*|\d+|\$\{?!\}?|\$\$|\$PPID)$/.test(w) || started.has(/^\$\{?(\w+)\}?$/.exec(w)?.[1]);
  for (const { bin, args } of list) {
    if (bin === 'xargs') { const at = args.findIndex((w) => basename(w) === 'kill'); if (at >= 0 && !args.slice(at).includes('-0')) return `xargs ${args.slice(at).join(' ')}`; }
    if (bin !== 'kill' || /^-(?:0|l|L)$/.test(args[0] || '') || (args[0] === '-s' && args[1] === '0')) continue;   // signal 0 only asks
    const targets = args.slice(args[0] === '-s' || args[0] === '-n' ? 2 : /^-./.test(args[0] || '') ? 1 : 0).filter((w) => w !== '--' && w !== ')');
    // `kill $(cat server.pid)`: a pid file is a record of what was started, not a search
    if (/^(?:\$\(|`)(?:cat|<)$/.test(targets[0] || '') && /\.pid[`)]?$/.test(targets[1] || '')) continue;
    if (targets.some((w) => !own(w) && /[$`]/.test(w))) return `kill ${targets.join(' ')}`;
  }
  return null;
}

// -> { kill, search } | { pkill } | null
export function killFromSearch(cmd, { cwd = '' } = {}) {
  if (!/\b(?:kill|pkill)\b/.test(cmd)) return null;
  const list = commands(cmd);
  for (const { bin, args } of list) {
    if (bin !== 'pkill') continue;
    const { scoped, patterns } = selection(args);
    if (!scoped && !(patterns.length && patterns.every((p) => p.includes('/')))) return { pkill: `pkill ${args.join(' ')}` };
  }
  const kill = unnamedKill(list), search = kill && hostSearch(list, cwd);
  return search ? { kill, search } : null;
}
