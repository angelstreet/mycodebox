#!/usr/bin/env node
// codebox-spawns: which short-lived processes load the box, and who starts them (2026-11-29). Load 30 on codebox came from thousands
// of commands that live a few ms each (git show per schema file, git log per doc, tmux capture per pane), not from the sessions: `top`
// and `ps` never show them and codebox has no execsnoop / bpftrace. This scans /proc for new pids every few ms and groups them.
//   codebox-spawns [--seconds 15] [--top 25] [--group <cgroup leaf>] [--json]
//     by group        new processes per cgroup leaf (cb-<session>.scope, cb-lane.scope, ghosty-sessions.service, ...)
//     top commands    count, group, parent, command (ids and numbers folded so one loop is one row)
//   Every count is a minimum (very short processes are missed); the output says so (--json: `note`).
//   --group limits the commands to one group, e.g. --group ghosty-sessions.service. A process gone before its command line was read
//   shows as [its name]. Linux only; read-only; it costs about 5 % of one core while it runs.
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';

const HOME = homedir();
// A process that starts and exits between two scans is never seen, more of them under load (62 of 100 53 ms ones, 2026-11-30):
// said in the output, so a total is not read as complete and the wrong process blamed.
export const LOWER_BOUND = 'counts are minimums: a process that starts and exits between two scans is missed, more of them under load';
// One loop of commands is one row: the home dir, hashes and long numbers are folded, and only the first words count.
export function commandKey(cmd, home = HOME) {
  let c = String(cmd || '').trim();
  if (!c) return '';
  // `node --test` starts each file with every runner default in front, `--test-coverage-*=0` thresholds first even with coverage off
  // (only --experimental-test-coverage turns it on): the first words read as "coverage is on" (2026-11-30).
  if (c.includes(' --test-coverage-lines=0')) c = `${c.split(/\s+/)[0]} [node --test file]${c.includes(' --experimental-test-coverage') ? ' (coverage on)' : ''}`;
  if (home) c = c.split(`${home}/`).join('~/');
  c = c.replace(/\b[0-9a-f]{12,}\b/g, '<id>').replace(/\d{3,}/g, 'N');
  return c.split(/\s+/).slice(0, 6).join(' ').slice(0, 100);
}
// /proc/<pid>/stat -> { comm, ppid }; the name may hold spaces and parentheses, so cut at the last ')'.
export function parseStat(text) {
  const s = String(text || ''), a = s.indexOf('('), b = s.lastIndexOf(')');
  if (a < 0 || b < a) return null;
  return { comm: s.slice(a + 1, b), ppid: Number(s.slice(b + 2).split(' ')[1]) || 0 };
}
// "0::/codebox.slice/x/cb-lane.scope" -> "cb-lane.scope"
export const cgroupLeaf = (text) => String(text || '').trim().split('\n').pop().split('/').pop() || '/';
// records [{ group, comm, cmd, parent }] -> { total, groups: [[name, n]], commands: [{ n, group, parent, cmd }] }
export function summarize(records, { top = 25, group = null, home = HOME } = {}) {
  const groups = new Map(), cmds = new Map();
  for (const r of records) {
    groups.set(r.group, (groups.get(r.group) || 0) + 1);
    if (group && r.group !== group) continue;
    const cmd = commandKey(r.cmd, home) || `[${r.comm || '?'}]`, parent = commandKey(r.parent, home).slice(0, 50) || '?';
    const k = `${r.group}\t${parent}\t${cmd}`;
    cmds.set(k, (cmds.get(k) || 0) + 1);
  }
  const commands = [...cmds].sort((a, b) => b[1] - a[1]).slice(0, top).map(([k, n]) => { const [g, parent, cmd] = k.split('\t'); return { n, group: g, parent, cmd }; });
  return { total: records.length, groups: [...groups].sort((a, b) => b[1] - a[1]), commands };
}

const read = (p) => { try { return readFileSync(p, 'utf8'); } catch { return null; } };
const cmdline = (pid) => (read(`/proc/${pid}/cmdline`) || '').split('\0').join(' ').trim();

async function sample(seconds) {
  const seen = new Set(readdirSync('/proc')), records = [], parents = new Map();
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    for (const pid of readdirSync('/proc')) {
      if (seen.has(pid)) continue;
      seen.add(pid);
      if (!/^\d+$/.test(pid)) continue;
      const st = parseStat(read(`/proc/${pid}/stat`)); if (!st) continue;
      const cg = read(`/proc/${pid}/cgroup`); if (cg == null) continue;
      if (!parents.has(st.ppid)) parents.set(st.ppid, cmdline(st.ppid));
      records.push({ group: cgroupLeaf(cg), comm: st.comm, cmd: cmdline(pid), parent: parents.get(st.ppid) });
    }
    await new Promise((r) => setTimeout(r, 5));
  }
  return records;
}

async function main(argv) {
  const opt = { seconds: 15, top: 25, group: null, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--seconds') opt.seconds = Math.max(1, Math.min(300, Number(argv[++i]) || 15));
    else if (a === '--top') opt.top = Math.max(1, Number(argv[++i]) || 25);
    else if (a === '--group') opt.group = argv[++i] || null;
    else if (a === '--json') opt.json = true;
    else { process.stderr.write('usage: codebox-spawns [--seconds 15] [--top 25] [--group <cgroup leaf>] [--json]\n'); return a === '-h' || a === '--help' ? 0 : 2; }
  }
  const load = (read('/proc/loadavg') || '').split(' ').slice(0, 3).join(' ');
  const pressure = ((read('/proc/pressure/cpu') || '').split('\n')[0] || '').replace(/ total=.*/, '');
  if (!opt.json) process.stderr.write(`sampling new processes for ${opt.seconds} s ...\n`);
  const s = summarize(await sample(opt.seconds), opt);
  if (opt.json) { process.stdout.write(`${JSON.stringify({ seconds: opt.seconds, load, pressure, note: LOWER_BOUND, ...s })}\n`); return 0; }
  const out = [`load ${load} · cpu pressure ${pressure || 'n/a'}`, `at least ${s.total} new processes in ${opt.seconds} s (${(s.total / opt.seconds).toFixed(0)}/s or more)`, LOWER_BOUND, '', '== by group'];
  for (const [g, n] of s.groups.slice(0, 12)) out.push(`${String(n).padStart(6)}  ${g}`);
  out.push('', `== top commands${opt.group ? ` in ${opt.group}` : ''} (count, group, parent | command)`);
  for (const c of s.commands) out.push(`${String(c.n).padStart(6)}  ${c.group.slice(0, 30).padEnd(30)} ${c.parent.slice(0, 40).padEnd(40)} | ${c.cmd}`);
  process.stdout.write(`${out.join('\n')}\n`);
  return 0;
}

// exitCode, not exit(): exit() drops what a pipe has not taken yet (bug-923421c6)
// realpath: it runs through the ~/.local/bin/codebox-spawns symlink
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main(process.argv.slice(2)).then((c) => { process.exitCode = c; });
