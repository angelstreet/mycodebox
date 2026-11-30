#!/usr/bin/env node
// The one disk-read measurement of the dashboard, for developer and tester alike (2026-11-30: the developer summed the 30 biggest
// entries, sockets included, over one window; the tester's windows ranged 14-134 MB/min). Needs Linux, bpftrace and sudo -n.
//   node scripts/disk-reads.js [--windows 5] [--seconds 180] [--limit <MB/min>] [--pid N | --unit ghosty-sessions] [--out DIR]
//   node scripts/disk-reads.js --replay <trace> [<trace> ...] [--seconds 180] [--limit <MB/min>]     (re-read saved --out traces)
// Counts every read() of a regular file by that process (all its threads), decided in the kernel by file type: no sockets or pipes,
// no /proc, /sys or cgroup files, no top-N cut. These are bytes read through vfs_read, page cache hits included: not device I/O.
// Not counted: child processes, mmap, readv, sendfile.
// A window in which the process restarted is flagged, discarded and measured again. With --limit, PASS = every counted window is at
// or under it (one quiet window proves nothing). Exit 0 pass or report only, 1 over the limit, 2 not enough valid windows or error.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// proc, sysfs, cgroup2, cgroup: regular files by type, but no disk behind them
const PSEUDO = ['0x9fa0', '0x62656572', '0x63677270', '0x27e0eb'];
export const program = (pid, seconds) => `
kprobe:vfs_read /pid == ${pid}/ { @f[tid] = arg0; }
kretprobe:vfs_read /pid == ${pid} && @f[tid]/ {
  $f = (struct file *)@f[tid];
  $magic = $f->f_inode->i_sb->s_magic;
  if (retval > 0 && ($f->f_inode->i_mode & 0xf000) == 0x8000 && ${PSEUDO.map((m) => `$magic != ${m}`).join(' && ')}) {
    @bytes[str($f->f_path.dentry->d_parent->d_name.name), str($f->f_path.dentry->d_name.name)] = sum(retval);
  }
  delete(@f[tid]);
}
BEGIN { printf("disk-reads-begin\\n"); }
interval:s:${seconds} { exit(); }
END { clear(@f); }
`;

// -> Map "parent/name" -> bytes. null = not a complete trace of this program (bpftrace did not start).
export function parseTrace(text) {
  if (!/^disk-reads-begin$/m.test(text)) return null;
  const files = new Map();
  for (const m of text.matchAll(/^@bytes\[(.*?), (.*)\]: (\d+)$/gm)) files.set(`${m[1]}/${m[2]}`, Number(m[3]));
  return files;
}
const CONVERSATION = /\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl$/;
// All conversation files count as one group; everything else by its own parent/name.
export function summarize(files, seconds) {
  const groups = new Map(); let bytes = 0;
  for (const [k, v] of files) {
    const g = CONVERSATION.test(k) ? 'conversations (*.jsonl)' : k;
    groups.set(g, (groups.get(g) || 0) + v); bytes += v;
  }
  return { bytes, mbPerMin: bytes / 1e6 / (seconds / 60), files: files.size, top: [...groups].sort((a, b) => b[1] - a[1]).slice(0, 10) };
}
export function verdict(windows, wanted, limit) {
  const valid = windows.filter((w) => !w.discarded);
  const rates = valid.map((w) => w.mbPerMin).sort((a, b) => a - b);
  const mid = rates.length >> 1;
  const base = { valid: valid.length, discarded: windows.length - valid.length, min: rates[0], max: rates.at(-1),
    median: rates.length % 2 ? rates[mid] : (rates[mid - 1] + rates[mid]) / 2 };
  const over = limit === null ? 0 : rates.filter((r) => r > limit).length;
  // one window over the limit already decides it; a pass needs every wanted window
  if (over) return { ...base, over, result: 'FAIL', code: 1 };
  if (valid.length < wanted) return { ...base, over, result: 'INCONCLUSIVE', code: 2 };
  return { ...base, over, result: limit === null ? 'MEASURED' : 'PASS', code: 0 };
}
// Windows one after another until `wanted` are valid, at most twice as many tries. pidOf() -> the process now (0 = down);
// trace(pid, seconds) -> bpftrace's output.
export async function measure({ wanted, seconds, pidOf, trace, load = () => loadavg()[0], onWindow = () => {} }) {
  const windows = [];
  for (let n = 1; n <= wanted * 2 && windows.filter((w) => !w.discarded).length < wanted; n++) {
    const pid = await pidOf();
    if (!pid) throw new Error('the process to measure is not running');
    const at = new Date().toISOString();
    const text = await trace(pid, seconds);
    const after = await pidOf();
    const files = parseTrace(text);
    if (!files) throw new Error(`bpftrace gave no trace: ${String(text).trim().slice(-300) || 'no output'}`);
    const w = { n, at, pid, load: load(), ...summarize(files, seconds), discarded: after === pid ? null : `restarted (pid ${pid} -> ${after || 'down'})`, text };
    windows.push(w); onWindow(w);
  }
  return windows;
}

export function report(w) {
  const head = `window ${w.n}${w.at ? ` ${w.at.slice(11, 19)}Z` : ''}${w.pid ? ` pid ${w.pid}` : ''}${w.load === undefined ? '' : ` load ${w.load.toFixed(1)}`}`;
  if (w.discarded) return `${head}: DISCARDED, ${w.discarded}`;
  return [`${head}: ${w.mbPerMin.toFixed(1)} MB/min, ${(w.bytes / 1e6).toFixed(1)} MB from ${w.files} regular files`,
    ...w.top.map(([k, v]) => `  ${(v / 1e6).toFixed(1).padStart(8)} MB  ${k}`)].join('\n');
}
export function summaryLine(v, wanted, limit) {
  const range = v.valid ? ` · min ${v.min.toFixed(1)} / median ${v.median.toFixed(1)} / max ${v.max.toFixed(1)} MB/min` : '';
  return `${v.result}: ${v.valid} of ${wanted} windows counted, ${v.discarded} discarded${range}${limit === null ? '' : ` · limit ${limit}, ${v.over} over`}`;
}

export function parseArgs(argv) {
  const o = { windows: 5, seconds: 180, limit: null, pid: 0, unit: 'ghosty-sessions', out: '', replay: null };
  const num = (name, v, min) => { const n = Number(v); if (v === undefined || !Number.isFinite(n) || n < min) throw new Error(`${name} needs a number of at least ${min}`); return n; };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--windows') o.windows = Math.floor(num(a, argv[++i], 1));
    else if (a === '--seconds') o.seconds = Math.floor(num(a, argv[++i], 1));
    else if (a === '--limit') o.limit = num(a, argv[++i], 0);
    else if (a === '--pid') o.pid = Math.floor(num(a, argv[++i], 1));
    else if (a === '--unit' && argv[i + 1]) o.unit = argv[++i];
    else if (a === '--out' && argv[i + 1]) o.out = argv[++i];
    else if (a === '--replay') { o.replay = []; while (argv[i + 1] && !argv[i + 1].startsWith('--')) o.replay.push(argv[++i]); if (!o.replay.length) throw new Error('--replay needs at least one trace file'); }
    else throw new Error(`unknown argument ${a} (see the top of scripts/disk-reads.js)`);
  }
  return o;
}

async function main(argv) {
  const o = parseArgs(argv);
  let windows, wanted = o.windows;
  if (o.replay) {
    wanted = o.replay.length;
    windows = o.replay.map((f, i) => {
      const text = readFileSync(f, 'utf8'), files = parseTrace(text);
      // a saved trace of a discarded window keeps its mark
      const gone = /^disk-reads-discarded (.*)$/m.exec(text)?.[1] || null;
      return { n: i + 1, ...(files ? summarize(files, o.seconds) : {}), discarded: files ? gone : `not a trace: ${f}` };
    });
    for (const w of windows) console.log(report(w));
  } else {
    const pidOf = () => {
      if (o.pid) { try { process.kill(o.pid, 0); return o.pid; } catch (e) { return e.code === 'EPERM' ? o.pid : 0; } }
      return Number(spawnSync('systemctl', ['show', '-p', 'MainPID', '--value', o.unit], { encoding: 'utf8' }).stdout) || 0;
    };
    const trace = (pid, seconds) => {
      const r = spawnSync('sudo', ['-n', 'env', 'BPFTRACE_MAP_KEYS_MAX=65536', 'BPFTRACE_STRLEN=64', 'bpftrace', '-e', program(pid, seconds)],
        { encoding: 'utf8', timeout: (seconds + 90) * 1000, maxBuffer: 64 * 1024 * 1024 });
      return r.status === 0 ? r.stdout : `${r.stderr || r.error?.message || `exit ${r.status}`}`.replace(/^disk-reads-begin$/gm, '');
    };
    if (o.out) mkdirSync(o.out, { recursive: true });
    windows = await measure({ wanted, seconds: o.seconds, pidOf, trace, onWindow: (w) => {
      console.log(report(w));
      if (o.out) writeFileSync(join(o.out, `window-${w.n}.txt`), `${w.text}${w.discarded ? `\ndisk-reads-discarded ${w.discarded}\n` : ''}`);
    } });
  }
  const v = verdict(windows, wanted, o.limit);
  console.log(summaryLine(v, wanted, o.limit));
  return v.code;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(`disk-reads: ${e.message}`); process.exitCode = 2; });
}
