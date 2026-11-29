// Harness v2 step 2 (docs/HARNESS-V2-PLAN.md): a deploy counts only when the restarted process runs the merged commit.
// VirtualPyTest: update_core.sh writes REVISION into the pushed tree, the server and each host report it as running_commit,
// and after each restart the script prints `VPT_PROGRESS {"phase":"live","state":"ok|skipped|failed","detail":"<service>: match|unknown|mismatch ..."}`
// (a mismatch also fails that target's health gate, so the deploy itself fails). liveFromLog() reads those lines out of the deploy
// log and the lane keeps the result on the request (`deployed.live`). mycodebox: this process reads its own commit once at start
// (RUNNING_COMMIT, also in /api/health), and restart-check.js requires it to contain the merged commit.
import { execFileSync } from 'node:child_process';

const SHA = /^[0-9a-f]{40}$/;

// Pure: deploy log text -> { verdict: match | mismatch | unknown | none, match: [], mismatch: [], unknown: [] } (each entry
// `{ host, role, service, running? }`; the last line per host + service wins: a retried restart replaces its first answer).
export function liveFromLog(text) {
  const last = new Map();
  for (const line of String(text || '').split('\n')) {
    const m = /VPT_PROGRESS (\{.*\})\s*$/.exec(line);
    if (!m) continue;
    let j; try { j = JSON.parse(m[1]); } catch { continue; }
    if (j.phase !== 'live') continue;
    const d = String(j.detail || '');
    const service = d.split(':')[0].trim() || null;
    const kind = j.state === 'ok' ? 'match' : j.state === 'failed' ? 'mismatch' : 'unknown';
    const running = /(?:match|mismatch) ([0-9a-f]{40})/.exec(d)?.[1] || null;
    last.set(`${j.host}|${service}`, { kind, entry: { host: String(j.host || ''), role: j.role || null, service, ...(running ? { running } : {}) } });
  }
  const out = { verdict: 'none', match: [], mismatch: [], unknown: [] };
  for (const { kind, entry } of last.values()) out[kind].push(entry);
  out.verdict = out.mismatch.length ? 'mismatch' : out.match.length ? (out.unknown.length ? 'unknown' : 'match') : out.unknown.length ? 'unknown' : 'none';
  return out;
}

// The commit of a checkout, read once (sync: called at process start). null when it is not a git tree.
export function readCommit(dir, exec = execFileSync) {
  try { const s = String(exec('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] })).trim(); return SHA.test(s) ? s : null; } catch { return null; }
}
