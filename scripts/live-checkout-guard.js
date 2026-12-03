// Rule (e) of scripts/session-guard-hook.js: a branch switch in the LIVE dashboard checkout.
// 2026-11-28: `cd <removed worktree>; git switch --detach origin/main` ran in the live checkout. The rule follows the shell's folder as the
// command would, so a failed `cd` joined by `;` leaves the following git where it was. It stays quiet when the folder cannot be known
// (an unresolved variable). Allowed in the live checkout: back to main, file restores, and the lane's rollback form, which names the checkout
// (`git -C <live> checkout --detach <sha>`) and so cannot come from a failed `cd`. Not a sandbox: `bash -c` and scripts are not followed.
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve, isAbsolute } from 'node:path';

// ---- writes into the live checkout ----
// 2026-12-03: a session edited the files of the live dashboard checkout by mistake. The change then had to be extracted into a patch,
// applied in a worktree and reverted in the live checkout, and the revert caught another session's uncommitted change: hours lost on
// the untangle, not on the change. The rules below refuse the write itself (the branch-switch rule above only caught a checkout).
// The live checkout serves the running dashboard: a half-written file there breaks it and blocks the deploys.

// The commands that write a file, and which of their arguments is the path they write.
const WRITES = { tee: 'all', touch: 'all', truncate: 'all', mkdir: 'all', rm: 'all', patch: 'all', cp: 'last', mv: 'last', install: 'last', ln: 'last' };
// `sed -i`, `perl -i` and `dd of=` write in place.
const INPLACE = /^-i(.+)?$/;

const homeOf = (home) => String(home || homedir());
const expandHome = (p, home) => String(p).replace(/^~(?=\/|$)/, home);
const inside = (root, p) => { if (!root || !p) return false; const a = resolve(p); return a === root || a.startsWith(root + '/'); };

// A path inside the live checkout. `cwd` resolves a relative path (a shell command); an absolute path stands on its own.
export function liveCheckoutPath(paths, { live = '', cwd = '', home = homedir() } = {}) {
  if (!live) return null;
  const L = resolve(expandHome(live, homeOf(home)));
  for (const raw of paths || []) {
    const s = String(raw ?? '').trim().replace(/^['"]|['"]$/g, '');
    if (!s || s === '-' || s === '/dev/null' || s.startsWith('$')) continue;
    const e = expandHome(s, homeOf(home));
    const abs = isAbsolute(e) ? resolve(e) : (cwd ? resolve(cwd, e) : null);
    if (abs && inside(L, abs)) return s;
  }
  return null;
}

// The write commands of a shell line and the paths they write, with the folder the command would run in.
// -> [{ bin, path, dir }] (best effort: a script's own writes are not followed)
export function writeTargets(text, { cwd = '', home = homedir() } = {}) {
  const out = [];
  let dir = cwd ? resolve(cwd) : null;
  for (const seg of shellSegments(String(text || ''))) {
    const [bin, ...args] = seg.words;
    if (bin === 'cd' || bin === 'pushd') {
      const t = args.filter((x) => x !== '--' && !/^-[LPe@]+$/.test(x))[0];
      if (t) { const e = expandHome(t, homeOf(home)); const a = isAbsolute(e) ? resolve(e) : (dir ? resolve(dir, e) : null); if (a) dir = a; }
      continue;
    }
    if (!bin) continue;
    // a redirect in this segment: `> file` / `>> file` (a descriptor or `>&1` is not a file)
    for (let i = 0; i < args.length; i++) {
      if (/^\d*>>?$/.test(args[i]) && args[i + 1]) out.push({ bin: '>', path: args[i + 1], dir });
    }
    const name = bin.split('/').pop();
    if (name === 'sed' || name === 'perl') {
      const i = args.findIndex((x) => INPLACE.test(x));
      if (i < 0) continue;
      // the script is the first argument that is not an option; the files come after it
      const k = args.findIndex((x, j) => j > i && !x.startsWith('-'));
      if (k < 0) continue;
      for (const f of args.slice(k + 1)) if (f && !f.startsWith('-')) out.push({ bin: name, path: f, dir });
      continue;
    }
    if (name === 'dd') {
      const of = args.find((x) => x.startsWith('of='));
      if (of) out.push({ bin: name, path: of.slice(3), dir });
      continue;
    }
    const which = WRITES[name];
    if (!which) continue;
    const paths = args.filter((x) => x && !x.startsWith('-') && !/^\d*[<>]/.test(x) && x !== '--');
    if (!paths.length) continue;
    if (which === 'all') for (const p of paths) out.push({ bin: name, path: p, dir });
    else out.push({ bin: name, path: paths[paths.length - 1], dir });
  }
  // a redirect: > file / >> file (the write is the target after the sign)
  return out;
}

// A write whose target is inside the live checkout. -> the refused command (text) | null
export function liveCheckoutWrite(text, { cwd = '', live = '', home = homedir() } = {}) {
  if (!live) return null;
  const L = resolve(expandHome(live, homeOf(home)));
  for (const t of writeTargets(text, { cwd, home })) {
    const e = expandHome(t.path, homeOf(home));
    const abs = isAbsolute(e) ? resolve(e) : (t.dir ? resolve(t.dir, e) : null);
    if (abs && inside(L, abs)) return text;
  }
  return null;
}

// Quote-aware split into simple commands, each with the operator that follows it. A single-quoted `$` is kept as \0: never expanded.
export function shellSegments(cmd) {
  const out = [];
  let words = [], w = null, q = '';
  const word = () => { if (w !== null) words.push(w); w = null; };
  const end = (op) => { word(); if (words.length) out.push({ words, op }); else if (out.length && op !== ';') out[out.length - 1].op = op; words = []; };
  const c = String(cmd).replace(/\\\n/g, ' ');
  for (let i = 0; i < c.length; i++) {
    const ch = c[i];
    if (q) {
      if (ch === q) q = '';
      else if (ch === '\\' && q === '"' && /["\\$`]/.test(c[i + 1] || '')) w += c[++i];
      else w += q === "'" && ch === '$' ? '\0' : ch;
    } else if (ch === "'" || ch === '"') { q = ch; w ??= ''; }
    else if (ch === '\\') w = (w ?? '') + (c[++i] || '');
    else if (ch === '#' && w === null) { while (i + 1 < c.length && c[i + 1] !== '\n') i++; }
    else if (ch === '&' && c[i + 1] === '&') { end('&&'); i++; }
    else if (ch === '|' && c[i + 1] === '|') { end('||'); i++; }
    else if (ch === ';' || ch === '\n') end(';');
    else if (ch === '|') end('|');
    else if (ch === '&' && !/[<>]/.test(c[i - 1] || '') && c[i + 1] !== '>') { end(';'); if (out.length) out.at(-1).bg = true; }
    else if ((ch === '(' && w === null) || (ch === ')' && !(w || '').includes('$('))) { end(';'); out.push({ words: [ch], op: ';' }); }
    else if (ch === ' ' || ch === '\t') word();
    else w = (w ?? '') + ch;
  }
  end(';');
  return out;
}

const LEAD = /^(?:if|then|else|elif|do|while|until|!|\{|time|command|exec|nohup|sudo|env|nice|-n|\d+[smh]?|timeout|export)$/;
const isFileOnDisk = (p) => { try { return statSync(p).isFile(); } catch { return false; } };

// -> the refused command (text) | null
export function liveCheckoutSwitch(text, { cwd = '', live = '', home = homedir(), exists = existsSync, isFile = isFileOnDisk } = {}) {
  if (!live || !/\b(?:switch|checkout)\b/.test(text)) return null;
  const vars = { HOME: home }, made = [];
  const expand = (v) => {
    let unknown = false;
    const x = String(v).replace(/^~(?=\/|$)/, home).replace(/\$\{(\w+)\}|\$(\w+)/g, (m, a, b) => { const k = a || b; if (vars[k] == null) { unknown = true; return m; } return vars[k]; });
    return unknown || /\$\(|`/.test(x) ? null : x.replace(/\0/g, '$');
  };
  const under = (base, v) => { const x = expand(v); return x === null ? null : isAbsolute(x) ? resolve(x) : base ? resolve(base, x) : null; };
  const inLive = (dir) => {   // the nearest checkout above the folder is the live one (a worktree has its own .git)
    if (!dir) return false;
    for (let d = dir; ; d = dirname(d)) { if (d === live) return true; if (exists(join(d, '.git')) || d === dirname(d)) return false; }
  };
  const segs = shellSegments(text), stack = [];
  const errexit = /(?:^|[;\n&]\s*)set\s+-\w*e/.test(text);
  let dir = cwd ? resolve(cwd) : null, back = null;   // back: the folder again once the chain a failed `cd` skips is over
  for (let i = 0; i < segs.length; i++) {
    let { words, op } = segs[i];
    if (back && segs[i - 1]?.op === ';') { dir = back; back = null; }
    if (words[0] === '(') { stack.push(dir); continue; }
    if (words[0] === ')') { if (stack.length) dir = stack.pop(); continue; }
    while (words.length && (LEAD.test(words[0]) || (/^\w+=/.test(words[0]) && words.length > 1))) {
      const a = /^(\w+)=(.*)$/s.exec(words[0]); if (a) vars[a[1]] = expand(a[2]);
      words = words.slice(1);
    }
    const a = words.length === 1 && /^(\w+)=(.*)$/s.exec(words[0]);
    if (a) { vars[a[1]] = expand(a[2]); continue; }
    const [bin, ...args] = words;
    // folders this command creates before it enters them
    if (bin === 'mkdir' || (bin === 'git' && args.some((x) => x === 'clone' || x === 'worktree') && args.some((x) => x === 'clone' || x === 'add'))) {
      for (const x of args) { const d = under(dir, x); if (d) made.push(d); }
    }
    if (bin === 'cd' || bin === 'pushd') {
      const target = under(dir, args.filter((x) => x !== '--' && !/^-[LPe@]+$/.test(x))[0] ?? home);
      if (target === null) { dir = null; continue; }
      if (exists(target) || made.includes(target)) { dir = target; continue; }
      const exits = errexit || (op === '||' && /^(?:exit|return|\{)$/.test(segs[i + 1]?.words[0] || ''));
      if (exits) dir = null; else if (op === '&&') { back = dir; dir = null; }   // else the `cd` fails and the shell stays where it was
      continue;
    }
    if (bin === 'gh' && args[0] === 'pr' && args[1] === 'checkout' && inLive(dir)) return words.join(' ');
    if (bin !== 'git' && !/\/git$/.test(bin || '')) continue;
    let at = dir, named = false, j = 0;
    for (; j < args.length && args[j].startsWith('-'); j++) {
      if (args[j] === '-C') { at = under(at, args[++j] ?? ''); named = true; }
      else if (args[j] === '--work-tree') at = under(at, args[++j] ?? '');
      else if (args[j].startsWith('--work-tree=')) at = under(at, args[j].slice(12));
      else if (args[j] === '-c' || args[j] === '--git-dir') j++;
    }
    const sub = args[j];
    if ((sub !== 'switch' && sub !== 'checkout') || !inLive(at)) continue;
    const rest = args.slice(j + 1).filter((x) => x !== '-q' && x !== '--quiet' && !/^\d*[<>]/.test(x));
    if ((rest.length === 1 && rest[0] === 'main') || rest.includes('-h') || rest.includes('--help')) continue;
    if (sub === 'checkout') {
      const dd = rest.indexOf('--');
      if (dd >= 0 && !rest.slice(0, dd).some((x) => /^(?:-[bB]|--detach|--orphan)$/.test(x))) continue;   // restores files
      if (rest.length && rest.every((x) => !x.startsWith('-') && isFile(resolve(at, x)))) continue;
      if (named && rest.length === 2 && rest[0] === '--detach' && /^[0-9a-f]{7,40}$/.test(rest[1])) continue;   // the lane's rollback
    }
    return words.join(' ');
  }
  return null;
}
