// Rule (g) of scripts/session-guard-hook.js: every kill rule of the shared host, tested here.
// Refused: `killall`, and a `pkill` not tied to a parent, a session or its own process group (`-g 0`, `-g $$`) whose patterns are not all paths (2026-10-20: `pkill -f "node --test"`
// ended the integration lane's run). ~/.claude/hooks/kill-guard.py (a copy of scripts/kill-guard-backup.py) holds these two as well and stays wired as a backup.
// Also refused (2026-11-30: a tester's `for p in $(pgrep -f ..); do kill $p; done` ended other sessions' test processes, past its own cwd
// filter): one command holding BOTH a host-wide search (pgrep, pidof, `ps | grep/awk`, a /proc glob) and a kill of pids it does not spell
// out (`$p`, `$(..)`, `xargs kill`). A filter inside the loop does not count: the guard cannot tell a right ownership check from a wrong
// one. So: list first, check, then `kill <pid>` by number. A search inside `<(..)` and a kill in the shell `xargs sh -c` starts count too.
// A variable counts as the own folder only written `${W:?}` (the shell then refuses an empty or unset one at the moment of use, whatever
// this reader missed), and only if every place that sets W is a plain statement that surely ran in this shell (plainAssigns) and nothing
// else in the command can change or drop it. `$PWD` and `$(pwd)` may stay plain: only while nothing in the command can change them.
// Anything the guard cannot prove is refused.
// Not a sandbox: it reads the Bash command, not what a script file runs, nor pids carried over from an earlier command.
import { basename } from 'node:path';
import { shellSegments } from './live-checkout-guard.js';
import { splitHeredocs, substitutions, unwrap, noRedirects, sshHere, SHELL } from './send-keys-guard.js';

// the commands `find` itself runs: the words after each `-exec` / `-execdir` / `-ok` / `-okdir`, up to `;` or `{} +`
function findRuns(args) {
  const runs = [];
  for (let i = 0; i < args.length; i++) {
    if (!/^-(?:exec|ok)(?:dir)?$/.test(args[i])) continue;
    let end = i + 1;
    while (end < args.length && args[end] !== ';' && !(args[end] === '+' && args[end - 1] === '{}')) end++;
    if (end > i + 1) runs.push(args.slice(i + 1, end));
    i = end;
  }
  return runs;
}

// every simple command the line shows, in order, also inside heredoc scripts, `$(..)`, `<(..)`, `bash -c`, `eval`, `ssh` to this box,
// what `find -exec` runs and the shell `xargs` starts. `from`: { fed: run by xargs, so its words are the lines piped in; piped: inside a `<(..)`;
// child: in another shell (`bash -c`, a heredoc script, ssh), which does not get this command's variables unless they are exported }
function commands(cmd, depth = 0, out = [], from = {}) {
  const { outer, scripts } = splitHeredocs(cmd);
  const inner = (text, more) => { if (depth < 3) commands(String(text).replace(/\0/g, '$'), depth + 1, out, { ...from, ...more }); };
  const one = (words, op) => {
    const assign = (name, value) => out.push({ ...from, assign: name, value });
    let [first, ...args] = noRedirects(unwrap(words, assign));
    while (basename(first || '') === 'setsid') {
      const at = args.findIndex((w) => !w.startsWith('-'));
      [first, ...args] = at < 0 ? [] : unwrap(args.slice(at), assign);
    }
    const bin = basename(first || '');
    out.push({ ...from, bin, args, op, words });
    const shellAt = bin === 'xargs' ? args.findIndex((w) => SHELL.test(basename(w))) : SHELL.test(bin) ? -1 : null;
    if (shellAt !== null) {   // `sh -c <script>`, itself or as what xargs runs
      const at = args.findIndex((w, i) => i > shellAt && /^-\w*c$/.test(w));
      if (at >= 0 && args[at + 1]) inner(args[at + 1], { child: true, ...(bin === 'xargs' && { fed: true }) });
    }
    else if (bin === 'eval') inner(args.join(' '));
    else if (bin === 'ssh') { const there = sshHere(args); if (there) inner(there.join(' '), { child: true, remote: true }); }
    else if (bin === 'find') for (const run of findRuns(args)) one(run, op);
  };
  for (const { words, op } of shellSegments(outer)) one(words, op);
  const procs = [], subs = substitutions(outer, procs);
  for (const text of scripts) inner(text, { child: true });
  for (const text of subs) inner(text);
  for (const text of procs) inner(text, { piped: true });
  return out;
}

// `-HUP`, `-SIGSTOP`: a signal, not the -P / -s / -g option its last letter looks like
const SIGNAL = /^-(?:SIG)?(?:HUP|INT|QUIT|ILL|TRAP|ABRT|BUS|FPE|KILL|USR1|SEGV|USR2|PIPE|ALRM|TERM|CHLD|CONT|STOP|TSTP|TTIN|TTOU|URG|XCPU|XFSZ|VTALRM|PROF|WINCH|IO|PWR|SYS)$/;

// `-g 0` (pgrep's / pkill's own process group) or `-g $$` (the group this shell leads). Any other group may be another session's
const GROUP = /^(?:--pgroup(?:=(.*))?|-[a-zA-Z]*?g((?:\d|\$).*)?)$/;
const OWN_GROUP = /^(?:0|\$\$|\$\{\$\})\)?$/;   // `)`: left on the last word of a `$(..)`

// pgrep / pkill words -> { scoped: tied to a parent, a session or its own process group, patterns }
function selection(args) {
  const patterns = [];
  let scoped = false;
  for (let i = 0; i < args.length; i++) {
    const w = args[i];
    if (w === '--') { patterns.push(...args.slice(i + 1).filter((x) => x !== ')')); break; }
    if (SIGNAL.test(w)) continue;
    const group = GROUP.exec(w);
    if (group) { if (OWN_GROUP.test(group[1] ?? group[2] ?? args[++i] ?? '')) scoped = true; }   // another group: its value is still no pattern
    else if (/^--(?:parent|session)(?:=|$)/.test(w) || /^-[a-zA-Z]*[Ps](?:\d|\$|$)/.test(w)) { scoped = true; if (/[Ps]$|^--\w+$/.test(w)) i++; }
    else if (/^-[a-zA-Z]*[duUGtrF]$/.test(w)) i++;   // an option with its value in the next word
    else if (!w.startsWith('-') && w !== ')') patterns.push(w);
  }
  return { scoped, patterns };
}

// a path that is this session's: its folder, or a checkout under a home folder. A shared prefix like /tmp/lane-state- is not
const ownPath = (text, cwd) => (cwd.length > 1 && text.includes(cwd)) || /\/home\/[\w.-]+\/[\w.-]+/.test(text.replace(/\0/g, '$'));

const PWD = /\$(?:PWD\b|\{PWD(?::\?[^{}$`]*)?\}|\(pwd\))/g;   // not `${PWD%/*}`, which is another folder
const GUARDED = /\$\{(\w+):\?[^{}$`]*\}/g;
const UNKNOWN = /\$(?=[\w{(*@#?!$-])|`/;   // a single-quoted `$` (\0 here) is text, as in the shell

// the part of a word that is surely there: `${W:?}` of a variable in `vars` and a trusted `$PWD` are filled in, and the word is cut at the
// first other expansion, which may be empty or anything (`$W/node` may be `/node`)
function sure(text, vars) {
  let t = text.replace(GUARDED, (all, name) => vars.get(name) ?? all);
  if (vars.pwd !== undefined) t = t.replace(PWD, () => vars.pwd);
  const at = t.search(UNKNOWN);
  return at < 0 ? t : t.slice(0, at);
}
// is there a `/` typed in the text, or in a `${S:?}` of it that holds an own path with a typed one (`S=/home/u/wt/s.js`)?
const typedSlash = (text, typed) => text.includes('/') || [...text.matchAll(GUARDED)].some(([, name]) => typed?.has(name));

const ownWord = (words, vars, cwd) => words.some((w) => ownPath(sure(w, vars), cwd));

// how many `if` / loop / `case` / `{` blocks a simple command opens (+) or closes (-): keywords count only where the shell reads them
function blocks(words) {
  let n = 0;
  if (/^(?:function|coproc)$/.test(words[0]) && words.includes('{')) return 1;
  for (const w of words) {
    if (/^(?:(?:if|while|until)(?:\(.*)?|\{)$/.test(w)) n++;   // `if((`, `while(false)`: no space needed
    else if (/^(?:for|case|select)(?:\(.*)?$/.test(w)) return n + 1;   // the words after these are names and values
    else if (/^(?:fi|done|esac|\})$/.test(w)) n--;
    else if (!/^(?:then|do|else|elif|!|time)$/.test(w) && !w.endsWith('(') && w !== 'function') break;
  }
  return n;
}

// how often each name is set by a statement that surely ran in this shell: nothing but `NAME=value`, outside every block, subshell,
// function and `$(..)`, not after `||` or a pipe, not piped or in the background. After `&&` only behind setup steps (`cd x && W=$PWD`), and
// if one of those can fail, only when the rest of the command stays on that `&&` chain, so the failure skips every use too (suggestion 3).
// `cd x || exit 1` on its own first needs no chain. `set -e` does not: it ignores a failure in front of `&&`
function plainAssigns(cmd) {
  const count = new Map(), chained = [];   // chained: set only if the steps before it worked, and the chain is not left yet
  let before = ';', setup = true, fails = false, left = false, block = 0, paren = 0, cases = 0;
  const add = (name) => count.set(name, (count.get(name) || 0) + 1);
  const segments = shellSegments(splitHeredocs(cmd).outer);
  for (const [i, { words, op, bg }] of segments.entries()) {
    const sets = words[0] === 'export' ? words.slice(1) : words, assignsOnly = sets.every((w) => /^\w+=/.test(w));
    const sure = before === ';' || (before === '&&' && setup), plain = assignsOnly && !sets.some((w) => /\$\(|`/.test(w));
    fails = before === '&&' && fails;
    if (!block && !paren && sure && (op === ';' || op === '&&') && !bg && plain) {   // a value a command prints is unknown (`$(pwd)` is read before)
      for (const w of sets) { const name = w.slice(0, w.indexOf('=')); if (fails) chained.push(name); else add(name); }
    }
    fails ||= !plain;
    setup = sure && (assignsOnly || /^(?:cd|mkdir|set)$/.test(words[0]));
    before = op;
    block = Math.max(0, block + blocks(words));
    // `(` and `)` come as words of their own; a `$(` or `f(` that the splitter cut leaves one open until its `)`
    const text = words.join(' ');
    cases = Math.max(0, cases + (words.includes('case') ? 1 : words[0] === 'esac' ? -1 : 0));   // a pattern's `)` closes nothing
    paren = Math.max(0, paren + (text === ')' ? (cases ? 0 : -1) : Math.max(0, text.split('(').length - text.split(')').length)));
    // `;`, a new line, `||` or `&` outside every block ends the chain (the splitter's own last `;` does not)
    if (chained.length && !block && !paren && op !== '&&' && op !== '|' && i < segments.length - 1) left = true;
  }
  if (!left && !block && !paren) chained.forEach(add);   // a block or `(` the count could not close hides where the chain ends
  return count;
}

// builtins that set or drop a variable they name in a word of its own: `unset W`, `read -r W`, `printf -v W`, `declare W`
const SETTER = /^(?:unset|read|mapfile|readarray|printf|getopts|for|select|declare|typeset|local|readonly|let|wait|coproc)$/;

// can anything but a plain statement change `name` somewhere in the command?
function changedElsewhere(list, name) {
  const assigns = new RegExp(`^${name}(?:\\+|\\[[^\\]]*\\])?=`), steps = new RegExp(`^(?:\\+\\+|--)${name}\\b|^${name}(?:\\+\\+|--|[-+*/%&|^]=)`);
  const attached = new RegExp(`^-[a-zA-Z]*[av]${name}$`);   // `read -aW`, `printf -vW`
  let seen = 0;
  for (const { words = [] } of list) {
    const setter = words.some((w) => SETTER.test(w));
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      if (assigns.test(w)) seen++;
      if (w.startsWith(`{${name}}`) && /^[<>]/.test(w.slice(name.length + 2))) return true;   // `exec {W}>f` puts a number in W
      if (steps.test(w) || (w === name && /^(?:[-+*/%&|^]?=|\+\+|--)$/.test(words[i + 1] || ''))) return true;   // `(( W++ ))`
      if (setter && (w === name || attached.test(w) || w.startsWith(`${name}[`))) return true;
    }
  }
  return seen !== (list.plain.get(name) || 0);
}

// words in front of the command a simple command runs
const BEFORE_COMMAND = /^(?:\{|\(|\)|if|then|do|else|elif|while|until|!|time|builtin|command|function|coproc|\w+\+?=.*|[\w-]+\(\)\{?)$/s;
const COMPUTED = /[$`\0]|\{[^}]*(?:,|\.\.)[^}]*\}/;   // `$N`, `{W,Z}`

// can the command change a variable whose name this reader cannot see? Then no variable is trusted: `unset $N`, `printf -v "$N"`,
// `declare -n R=W`, `$X W`, a trap that sets or drops something, a sourced file or an `eval` of text built at run time
function hiddenChange(list) {
  if (/\(\(\s*\$\{?\w+\}?\s*(?:[-+*/%&|^]?=(?!=)|\+\+|--)/.test(list.text)) return true;   // `(( $N = 0 ))`
  return list.some(({ words, bin, args: told }) => {
    const run = bin === 'builtin' ? told[0] : bin;
    if (run === 'source' || run === '.' || (run === 'eval' && /[$`\0]/.test(told.join(' ')))) return true;
    if (!words) return false;
    const own = noRedirects(words), at = own.findIndex((w) => !BEFORE_COMMAND.test(w));
    const name = own[at] ?? '', args = own.slice(at + 1).filter((w) => w !== ')');
    if (/^(?:\$(?:\w+|\{[^}]*\}|[@*0-9])$|\$\(|`|\{[^}]*,)/.test(name)) return true;   // the command itself is a variable
    if (name === 'trap') return args.some((w) => /^(?:DEBUG|RETURN)$|\b(?:unset|read|mapfile|readarray|printf|getopts|declare|typeset|local|readonly|let|eval|source|cd|pushd|popd)\b|\w\+?=|^\.\s|^\$\w+$/.test(w));
    if (/^(?:declare|typeset|local|readonly|export)$/.test(name)) return args.some((w) => /^-[a-zA-Z]*n/.test(w) && name !== 'export') || args.some((w) => COMPUTED.test(w.split('=')[0]));
    if (name === 'printf') return /^-v/.test(args[0] || '') && COMPUTED.test(args[0] === '-v' ? args[1] || '' : args[0]);
    if (name === 'wait') return args.some((w) => /^-[a-zA-Z]*p/.test(w)) && args.some((w) => COMPUTED.test(w));
    return /^(?:unset|read|mapfile|readarray|getopts|let)$/.test(name) && args.some((w) => COMPUTED.test(w));
  });
}

// can `$PWD` / `$(pwd)` at a command be something other than the session's folder or one below it, or another own folder? Not if the
// command sets or drops PWD, or moves elsewhere: `cd` passes only to a folder below, or to a path that is the session's own
function pwdMoved(list, vars, cwd) {
  // any setting of it counts, also a plain `PWD=`
  if (changedElsewhere(list, 'PWD') || list.some(({ assign, words = [] }) => assign === 'PWD' || words.some((w) => /^PWD(?:\+|\[[^\]]*\])?=/.test(w)))) return true;
  if (/\bCDPATH=/.test(list.text)) return true;   // a relative `cd` may then land anywhere
  return list.some((c) => {
    const { child } = c, [bin, ...args] = c.bin === 'builtin' ? c.args : [c.bin, ...(c.args || [])];
    if (bin === 'popd') return true;
    if (bin !== 'cd' && bin !== 'pushd') return false;
    const to = args.filter((w) => w !== ')' && !/^-[LPe@]+$|^--$/.test(w));
    if (to.length !== 1) return true;   // bare `cd` goes home
    if (/(?:^|\/)\.\.(?:\/|$)/.test(to[0])) return true;
    if (/^(?!-)[^/~$`\0][^$`\0]*$/.test(to[0])) return !!child;
    return !(/^~\/[\w.-]/.test(to[0]) || ownPath(sure(to[0], vars), cwd));
  });
}

// the variables that, at command `end`, surely hold only this session's folder: `W=/home/u/wt; pgrep -f "${W:?}/x"`. `.pwd`: what a
// trusted `$PWD` stands for there
function ownVars(list, end, cwd, counts = (v) => ownPath(v, cwd)) {
  const vars = new Map(), other = new Set();
  vars.typed = new Set();
  if (hiddenChange(list)) return vars;
  const here = cwd.length > 1 ? cwd : '/home/session/folder';
  if (!list[end]?.remote && !pwdMoved(list, Object.assign(new Map(), { pwd: here }), cwd)) vars.pwd = here;
  if (list[end]?.child) return vars;
  for (const { assign, value } of list.slice(0, end)) {
    if (!assign || other.has(assign)) continue;
    const v = sure(value, vars);
    const typed = ownPath(v, cwd) && typedSlash(value, vars.typed);
    if (!changedElsewhere(list, assign) && counts(v)) vars.set(assign, v);
    else { other.add(assign); vars.delete(assign); }
    if (typed && vars.has(assign)) vars.typed.add(assign); else vars.typed.delete(assign);
  }
  // `$(..)` commands come last in `list`, so the text decides too: used before it is first set, it was something else (or empty) there
  for (const name of vars.keys()) { const used = list.text.search(new RegExp(`\\$\\{?${name}\\b`)); if (used >= 0 && used < list.text.search(new RegExp(`\\b${name}=`))) vars.delete(name); }
  return vars;
}

const MATCHER = /^(?:grep|egrep|fgrep|rg|awk|sed)$/;
// a `ps` that names its parent, pid or session is not a search
const psSelects = (args) => args.some((w) => /^(?:--(?:ppid|pid|sid)\b|-?[a-zA-Z]*[ps]$|-[ps]\d)/.test(w));

// -> the host-wide search (text) | null
function hostSearch(list, cwd) {
  for (let i = 0; i < list.length; i++) {
    const { bin, args, op, words, piped } = list[i];
    if (!bin) continue;
    if (bin === 'pgrep') {
      const { scoped, patterns } = selection(args);
      if (!scoped && !ownWord(args, ownVars(list, i, cwd), cwd)) return `pgrep ${patterns.join(' ')}`.trim();
    } else if (bin === 'pidof') return `pidof ${args.join(' ')}`;
    else if (bin === 'ps' && !psSelects(args) && piped && op !== '|' && list.some((c) => MATCHER.test(c.bin))) return 'grep <(ps)';
    else if (bin === 'ps' && op === '|' && !psSelects(args)) {
      const text = [];
      let matches = false;
      for (let j = i; list[j]?.op === '|' && list[j + 1]; j++) {
        const next = list[j + 1];
        if (MATCHER.test(next.bin)) { matches = true; text.push(...next.args); }
      }
      if (matches && !ownWord(text, ownVars(list, i, cwd), cwd)) return 'ps | grep';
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
  for (const { bin, args, fed } of list) {
    if (bin === 'xargs') { const at = args.findIndex((w) => basename(w) === 'kill'); if (at >= 0 && !args.slice(at).includes('-0')) return `xargs ${args.slice(at).join(' ')}`; }
    if (bin !== 'kill' || /^-(?:0|l|L)$/.test(args[0] || '') || (args[0] === '-s' && args[1] === '0')) continue;   // signal 0 only asks
    const targets = args.slice(args[0] === '-s' || args[0] === '-n' ? 2 : /^-./.test(args[0] || '') ? 1 : 0).filter((w) => w !== '--' && w !== ')');
    // `kill $(cat server.pid)`: a pid file is a record of what was started, not a search
    if (/^(?:\$\(|`)(?:cat|<)$/.test(targets[0] || '') && /\.pid[`)]?$/.test(targets[1] || '')) continue;
    // in a shell xargs starts, `{}` (or any -I word) is a pid from the pipe: only a spelled number or the shell's own `$!` is named
    if (fed ? targets.some((w) => !/^(?:\d+|\$\{?!\}?)$/.test(w)) : targets.some((w) => !own(w) && /[$`]/.test(w))) return `kill ${targets.join(' ')}`;
  }
  return null;
}

// the index of the command xargs runs: after xargs' own options and any wrapper in front of it (bug-7ee43d1c: `xargs -rn 1 killall`,
// `xargs ionice -c3 killall`). A short option cluster ending in a value letter (`-rn 1`, `-0I {}`) takes the next word; a joined value
// (`-n1`, `-I{}`) does not. A wrapper's options, numbers (`chrt 10`, `taskset 0x3`, `timeout 5s`) and VAR=x are skipped too
const XARGS_VALUE = /^-[a-zA-Z0]*[IinPLsdEa]$|^--(?:max-args|max-procs|max-lines|delimiter|arg-file|eof|replace|max-chars|process-slot-var)$/;
const WRAPPER = /^(?:sudo|doas|env|nice|ionice|chrt|taskset|timeout|command|exec|setsid|nohup|stdbuf|time|unbuffer|flock|caffeinate)$/;
const WRAPPER_VALUE = /^-[a-zA-Z]*[nugCocpkswE]$/;   // sudo -u x, ionice -c 3, nice -n 5, timeout -k 5 -s KILL, flock -w 5 ...
function xargsRuns(args) {
  let i = 0;
  while (i < args.length && args[i].startsWith('-')) i += XARGS_VALUE.test(args[i]) ? 2 : 1;
  while (WRAPPER.test(basename(args[i] || ''))) {
    i++;
    while (i < args.length && !/^(?:killall|pkill)$/.test(basename(args[i])) && (args[i].startsWith('-') || /^\w+=/.test(args[i]) || /^(?:\d[\w.,-]*|0x[\da-f]+)$/i.test(args[i]))) i += WRAPPER_VALUE.test(args[i]) && !/^(?:killall|pkill)$/.test(basename(args[i + 1] || '')) ? 2 : 1;
  }
  return i < args.length ? i : -1;
}

// -> { kill, search } | { pkill } | { killall } | null
export function killFromSearch(cmd, { cwd = '' } = {}) {
  if (!/\b(?:kill|pkill|killall)\b/.test(cmd)) return null;
  const text = String(cmd).replace(/\b(\w+)=("?)\$\(pwd\)\2/g, '$1=$$PWD');   // `W=$(pwd)`: the splitter would lose the assignment
  const list = Object.assign(commands(text), { text, plain: plainAssigns(text) });
  for (let i = 0; i < list.length; i++) {
    const { bin, args } = list[i];
    if (bin === 'killall') return { killall: `killall ${args.join(' ')}`.trim() };
    // `pgrep -f x | xargs -r killall`, `... | xargs pkill node` (bug-2102de98): xargs runs them with the piped words added, so the words
    // cannot be read here. A killall is refused as anywhere; a pkill passes only tied to a parent, session or group it spells out itself
    if (bin === 'xargs') {
      const at = xargsRuns(args);
      if (at < 0 || !/^(?:killall|pkill)$/.test(basename(args[at]))) continue;
      const rest = args.slice(at + 1), what = `xargs ${args.slice(at).join(' ')}`;
      if (basename(args[at]) === 'killall') return { killall: what };
      if (!selection(rest).scoped || /^(?:-[a-zA-Z]*[Psg]|--(?:parent|session|pgroup))$/.test(rest.at(-1) || '')) return { pkill: what };
      continue;
    }
    if (bin !== 'pkill') continue;
    // this rule takes any path written out, so also one in a `${S:?}` the command surely set (a scratch folder under /tmp)
    const { scoped, patterns } = selection(args), vars = ownVars(list, i, cwd, (v) => v.includes('/'));
    // the `/` must be typed (typedSlash) AND stand in the trusted part: a bare `"$PWD"` or `"${S:?}"` (S=/) brings none of its own
    if (!scoped && !(patterns.length && patterns.every((p) => typedSlash(p, vars.typed) && sure(p, vars).includes('/')))) return { pkill: `pkill ${args.join(' ')}`.trim() };
  }
  const kill = unnamedKill(list), search = kill && hostSearch(list, cwd);
  return search ? { kill, search } : null;
}
