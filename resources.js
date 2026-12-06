// What uses the codebox: top processes by CPU and by RAM, and the biggest folders on /. Behind GET /api/resources
// (the popup of the CPU / load / RAM / disk strip). Linux only (/proc + du). No command line leaves the box: args can hold keys.

import { execFile } from 'node:child_process';
import { readdir, readFile, readlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname } from 'node:path';

const PAGE = 4096;
const FOLDERS_TTL_MS = 10 * 60_000;

// /proc/<pid>/stat -> { name, ticks (utime + stime), rss bytes }. The name may hold spaces and brackets.
export function parsePidStat(text) {
  const open = text.indexOf('('), close = text.lastIndexOf(')');
  if (open < 0 || close < open) return null;
  const f = text.slice(close + 2).split(' ');   // f[0] is field 3 (state)
  return { name: text.slice(open + 1, close), ticks: Number(f[11]) + Number(f[12]), rss: Number(f[21]) * PAGE, start: f[19] };
}

const totalTicks = (stat) => (stat.split('\n')[0] || '').trim().split(/\s+/).slice(1, 9).reduce((a, b) => a + Number(b), 0);

async function readProcs(proc) {
  const [stat, names] = await Promise.all([readFile(`${proc}/stat`, 'utf8'), readdir(proc)]);
  const rows = new Map();
  await Promise.all(names.filter((n) => /^\d+$/.test(n)).map(async (pid) => {
    const p = parsePidStat(await readFile(`${proc}/${pid}/stat`, 'utf8').catch(() => ''));
    if (p) rows.set(Number(pid), p);
  }));
  return { total: totalTicks(stat), rows };
}

// Two readings -> the top `limit` by CPU (share of the whole machine, so it adds up to the CPU figure) and by RAM.
export function rankProcs(a, b, limit = 10) {
  const dt = b.total - a.total;
  const all = [...b.rows].map(([pid, p]) => {
    const prev = a.rows.get(pid);
    const ticks = prev && prev.start === p.start ? p.ticks - prev.ticks : 0;
    return { pid, name: p.name, rss: p.rss, cpu: dt > 0 ? Math.max(0, (100 * ticks) / dt) : 0 };
  });
  const top = (k) => [...all].sort((x, y) => y[k] - x[k]).slice(0, limit).map((r) => ({ ...r }));
  return { cpu: top('cpu'), ram: top('rss') };
}

// An interpreter is named by the script it runs ("node server.js"); node's own name is "MainThread". Only the file name
// of the script is taken from the command line, never another argument.
export function procName(name, cmdline) {
  if (!/^(MainThread|node|python[\d.]*|bash|sh)$/.test(name)) return name;
  const [bin = '', ...args] = String(cmdline || '').split('\0');
  const run = name === 'MainThread' ? basename(bin.split(' ')[0]) || name : name;
  const script = args.find((a) => /^[^-\s=][^\s=]*\.(m?js|cjs|py|sh)$/.test(a));
  return script ? `${run} ${basename(script)}` : run;
}

// `du -k` lines -> the biggest folders that do not contain one another: the home directory and its parents are opened
// up (their children are listed, not they themselves), so "/home" never hides what is inside it.
export function rankFolders(text, home, limit = 10) {
  const opened = new Set();
  for (let d = home; ; d = dirname(d)) { opened.add(d); if (d === dirname(d)) break; }
  const rows = [];
  for (const line of String(text || '').split('\n')) {
    const m = line.match(/^(\d+)\t(\/.*)$/);
    if (!m || opened.has(m[2]) || !opened.has(dirname(m[2]))) continue;
    rows.push({ path: m[2].startsWith(`${home}/`) ? `~/${m[2].slice(home.length + 1)}` : m[2], bytes: Number(m[1]) * 1024 });
  }
  return rows.sort((x, y) => y.bytes - x.bytes).slice(0, limit);
}

// du exits non-zero on the folders it may not read; what it did measure is kept.
function duRoot(depth) {
  return new Promise((resolve, reject) => {
    execFile('nice', ['-n', '19', 'du', '-k', '-x', `--max-depth=${depth}`, '/'], { encoding: 'utf8', timeout: 170_000, maxBuffer: 32 << 20 },
      (err, stdout) => (stdout && !err?.killed ? resolve(stdout) : reject(err || new Error('du gave nothing'))));
  });
}

export function createResources({ proc = '/proc', home = homedir(), du = duRoot, sampleMs = 1000, now = () => Date.now(), cwdOf = (pid) => readlink(`${proc}/${pid}/cwd`) } = {}) {
  let sampling = null, folders = null, scanning = null, failedAt = 0;

  async function processes() {
    const a = await readProcs(proc);
    await new Promise((r) => setTimeout(r, sampleMs));
    const out = rankProcs(a, await readProcs(proc));
    // the folder a process runs in says which session or service it is
    await Promise.all([...out.cpu, ...out.ram].map(async (r) => {
      const cwd = await cwdOf(r.pid).catch(() => '');
      r.where = cwd && cwd !== '/' && cwd !== home ? basename(cwd) : '';
      r.name = procName(r.name, await readFile(`${proc}/${r.pid}/cmdline`, 'utf8').catch(() => ''));
    }));
    return out;
  }

  // du takes tens of seconds: it never holds a request. The last result is served while one scan refreshes it.
  function refreshFolders() {
    if (scanning || (folders && now() - folders.at < FOLDERS_TTL_MS) || now() - failedAt < 60_000) return;
    scanning = du(home.split('/').filter(Boolean).length + 1)
      .then((text) => { folders = { at: now(), rows: rankFolders(text, home) }; failedAt = 0; })
      .catch(() => { failedAt = now(); })
      .finally(() => { scanning = null; });
  }

  async function snapshot() {
    refreshFolders();
    sampling ||= processes().finally(() => { sampling = null; });
    const procs = await sampling;
    return { at: now(), ...procs, folders: folders?.rows || null, foldersAt: folders?.at || null, scanning: !!scanning, failed: !!failedAt };
  }

  return { snapshot, idle: () => scanning || Promise.resolve() };
}
