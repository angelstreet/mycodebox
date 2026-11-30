// A lane run that outlives the server (2026-11-30: the test after a deploy takes 5 to 11 min, every self-deploy restart stopped it
// and began it again, and with deploys every few minutes 21 merges waited with no result). Its output and exit code go to files, so
// whichever server is up when it ends reads them. It is not recorded in the lane's groupsDir, so the next server does not stop it;
// `timeout` bounds it also while no server is up.
import fs from 'node:fs';
import { spawn } from 'node:child_process';

const KEEP = 20 * 1024 * 1024;
const GRACE_MS = 60_000;
const SCRIPT = 'timeout -k 10 "$1" sh -c "$2" > "$3" 2>&1; echo $? > "$4.tmp" && mv "$4.tmp" "$4"';

function startTicks(pid) {
  try { return fs.readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^[^]*\) /, '').split(' ')[19]; } catch { return null; }
}
const alive = (job) => startTicks(job.pid) === job.start;
const exitCode = (job) => { try { const s = fs.readFileSync(job.exit, 'utf8').trim(); return /^\d+$/.test(s) ? Number(s) : null; } catch { return null; } };
function readTail(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size, b = Buffer.alloc(Math.min(size, KEEP));
    fs.readSync(fd, b, 0, b.length, size - b.length);
    return b.toString('utf8');
  } catch { return ''; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

// -> the job (plain JSON, to be saved by the caller), or null where it cannot be told apart from a later process (no /proc, no spawn)
export function startDetached(cmd, { cwd, env, out, exit, timeoutMs }) {
  if (!startTicks(process.pid)) return null;
  for (const f of [exit, `${exit}.tmp`]) fs.rmSync(f, { force: true });
  fs.writeFileSync(out, '', { mode: 0o600 });
  const secs = Math.max(1, Math.ceil(timeoutMs / 1000));
  const child = spawn('sh', ['-c', SCRIPT, 'lane-detached', String(secs), cmd, out, exit], { cwd, env, stdio: 'ignore', detached: true });
  child.on('error', () => {});
  child.unref();
  const start = child.pid ? startTicks(child.pid) : null;
  return start ? { pid: child.pid, start, out, exit, startedAt: Date.now(), timeoutMs } : null;
}

// -> { code, out, timedOut } once it ended | { cut: true } when this server stops first (the run goes on) |
//    { lost: true } when it is gone and left no exit code (a reboot, a kill)
export async function waitDetached(job, { stopped = () => false, pollMs = 1000 } = {}) {
  for (;;) {
    if (stopped()) return { cut: true };
    let code = exitCode(job);
    if (code === null && !alive(job)) { code = exitCode(job); if (code === null) return { lost: true }; }   // it may have ended between the two looks
    if (code !== null) return { code, out: readTail(job.out), timedOut: code === 124 || (code === 137 && Date.now() - job.startedAt >= job.timeoutMs) };
    if (Date.now() - job.startedAt > job.timeoutMs + GRACE_MS) {   // `timeout` itself did not end it
      try { process.kill(-job.pid, 'SIGKILL'); } catch { /* gone */ }
      return { code: -1, out: readTail(job.out), timedOut: true };
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
}
