// Disk agent (owner 2026-12-06): the manager is paused and the sweep only removes merged worktrees, so at 85 % with nothing left
// for the script the disk just stayed full. When / reaches policy.agent.atPct, the hourly sweep (scripts/disk-cleanup.js --sweep)
// starts ONE MiniMax session through cbsession that runs the cleanup, measures what else fills the disk, frees what is safe and
// reports the rest. Guards: one agent alive at a time (tmux session name prefix), a cooldown between starts, the owner's live switch
// ($GHOSTY_STATE_DIR/disk-cleanup.json {"live": true}; otherwise it only says what it would start). docs/DISK-CLEANUP.md.
//   node scripts/disk-agent.js [--dry-run] [--at PCT]     (the sweep calls maybeStartDiskAgent itself)
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const AGENT_DEFAULTS = { atPct: 85, cooldownH: 12, staleH: 24, maxQuotaPct: 90, fallback: { atPct: 90, provider: 'claude', model: 'sonnet' }, provider: 'minimax', prefix: 'diskclean-', dir: '~' };
const expand = (p) => path.resolve(String(p).replace(/^~(?=\/|$)/, os.homedir()));
const stateDir = () => process.env.GHOSTY_STATE_DIR || path.join(os.homedir(), '.local', 'state', 'ghosty');

// -> { start: boolean, why: string }. live = the owner's switch; sessions = live tmux session names; lastAt = ms of the last start.
// quotaPct = the provider's 5 h window use (null = unknown: start anyway).
export function decideAgent({ pct, cfg = AGENT_DEFAULTS, live, sessions = [], lastAt = null, now = Date.now(), quotaPct = null }) {
  const c = { ...AGENT_DEFAULTS, ...cfg };
  if (c.enabled === false) return { start: false, why: 'disk agent disabled in the policy' };
  if (pct == null) return { start: false, why: 'disk use unknown' };
  if (pct < c.atPct) return { start: false, why: `/ at ${pct}%, below ${c.atPct}%` };
  const alive = sessions.find((s) => s.startsWith(c.prefix));
  // a finished agent's tmux session may stay open: it blocks a new start only for staleH after the last start
  if (alive && !(lastAt && now - lastAt >= c.staleH * 3600e3)) return { start: false, why: `disk agent ${alive} still running` };
  if (lastAt && now - lastAt < c.cooldownH * 3600e3) return { start: false, why: `last disk agent started ${((now - lastAt) / 3600e3).toFixed(1)} h ago, cooldown ${c.cooldownH} h` };
  // 2026-12-06: the first agent started into an exhausted MiniMax window (429 on every turn) and burnt its cooldown; wait for the reset instead
  // owner 2026-12-06: at the 90 % hold line (new sessions refused) do not wait for the MiniMax reset: start on the fallback (Claude Sonnet)
  const fb = c.fallback && pct >= c.fallback.atPct ? c.fallback : null;
  if (quotaPct != null && quotaPct >= c.maxQuotaPct && fb) return live ? { start: true, provider: fb.provider, model: fb.model, why: `/ at ${pct}%, ${c.provider} 5 h window at ${quotaPct}%: fallback ${fb.provider} ${fb.model}` } : { start: false, why: `dry run: would start a ${fb.provider} ${fb.model} disk agent (${c.provider} window at ${quotaPct}%, / at ${pct}%)` };
  if (quotaPct != null && quotaPct >= c.maxQuotaPct) return { start: false, why: `${c.provider} 5 h window at ${quotaPct}% (limit ${c.maxQuotaPct}%): waiting for its reset` };
  if (!live) return { start: false, why: `dry run: would start a ${c.provider} disk agent (/ at ${pct}%)` };
  return { start: true, provider: c.provider, why: `/ at ${pct}%, at or above ${c.atPct}%` };
}

export function agentBrief({ pct, atPct, repo }) {
  return `Goal: bring the codebox disk (/) below ${atPct}% used by removing only what is safe, and report what needs the owner.
Done when:
1. \`df -h /\` shows / below ${atPct}% used, or the report lists every remaining consumer over 1 GB with why it was kept.
2. Every removed path is listed in a new dated entry in ~/CODEBOX_TROUBLESHOOTING.md (path, size, why safe; before/after df).
3. Nothing in the never-list or owner-class list below was deleted.
Time box: 1 h

You were started automatically by the hourly disk sweep because / reached ${pct}% (limit ${atPct}%). The manager is paused: nobody else
is cleaning. You work alone (no workers), change no code and push nothing.

1. Read ${repo}/docs/CODEBOX-STORAGE.md ("First 10 minutes") and ${repo}/docs/DISK-CLEANUP.md. Measure first; use \`nice\` for du.
2. Run \`node ${repo}/scripts/disk-cleanup.js --no-fetch\` (it is live and safe: its own guards decide) and read its skipped list.
3. Find the largest consumers (\`nice du -xsm ~/* ~/.[!.]* /tmp | sort -rn | head -30\`, worktree count, \`~/.cache\`, docker if readable).
4. You may remove only regenerable or finished by-products, each checked first:
   - git worktrees that are clean, have nothing unpushed (\`git log @{u}..\` empty, or branch merged to origin/main), no live tmux pane /
     process with its cwd inside (\`ls -l /proc/*/cwd 2>/dev/null | grep <path>\`), and not named in ~/.local/state/ghosty/parked-worktrees-review.md
     or parked.json; a parked-sessions.json entry for a merged clean worktree's own path no longer protects finished work (the cleanup
     script closes that parked record when it removes the worktree): \`git worktree remove <path>\` (never --force), then \`git branch -d\`;
   - node_modules / .vite / .playwright / __pycache__ / build caches inside worktrees idle > 3 days, also under parked sessions; \`npm cache clean --force\`;
     \`~/.cache/ms-playwright\` versions other than the newest; pip/uv caches;
   - /tmp entries idle > 48 h that no process uses; trash entries > 14 days.
5. NEVER delete: the policy never list (\`scripts/disk-cleanup-policy.json\`, live checkouts such as ~/ghosty-sessions, ~/virtualpytest,
   ~/evolai, ~/mycodebox-v2, ~/konto, ~/losingqueue, ~/virtualwar, ~/voicebox, ~/evolai_app, ~/kozy, ~/client-cockpit, ~/qualiai,
   ~/rg-minimax-test, ~/vpt-private, ~/vpt-backups, ~/vpt-deliverables),
   any .env / key / cert / database / sqlite file, ~/.claude/projects or ~/.codex transcripts, ~/.minimax history, recordings, datasets,
   docker images or volumes, anything a live session uses. No sudo. Owner-class items: list them with size, do not touch.
6. Write the ~/CODEBOX_TROUBLESHOOTING.md entry (CODEBOX rule), then close with Summary / Verification / STATUS. If / is still at or
   above ${atPct}% only because of owner-class data, end \`STATUS: needs-owner: <the 1-3 largest items and what you recommend>\`.
`;
}

// The provider's 5 h window use from the dashboard (GET /api/quota), or null when it cannot be read.
export async function quotaPctOf(provider, { url = process.env.GHOSTY_URL || `http://127.0.0.1:${process.env.PORT || 7777}`, fetchFn = fetch } = {}) {
  try {
    const r = await fetchFn(`${url}/api/quota`, { signal: AbortSignal.timeout(10000) });
    if (!r.ok) return null;
    const v = (await r.json())?.plans?.find((p) => p.plan === provider)?.windows?.find((w) => w.name === '5h')?.usedPercent;
    return Number.isFinite(Number(v)) && v !== null ? Number(v) : null;
  } catch { return null; }
}

const tmuxSessions = () => {
  const r = spawnSync('tmux', ['list-sessions', '-F', '#S'], { encoding: 'utf8', timeout: 10000 });
  return r.status === 0 ? r.stdout.split('\n').filter(Boolean) : [];
};

// Called by the sweep each hour. Never throws: a failed start is a journal line, not a failed sweep.
export function maybeStartDiskAgent({ pct, cfg = {}, live, quotaPct = null, state = stateDir(), now = Date.now(), sessions = tmuxSessions(), repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
  cbsession = process.env.DISK_AGENT_CBSESSION || path.join(repo, 'scripts', 'cbsession'), run = (cmd, args, env) => spawnSync(cmd, args, { encoding: 'utf8', timeout: 240000, env: { ...process.env, ...env } }) } = {}) {
  const c = { ...AGENT_DEFAULTS, ...cfg };
  const dir = path.join(state, 'disk-agent');
  let lastAt = null;
  try { lastAt = JSON.parse(fs.readFileSync(path.join(dir, 'last.json'), 'utf8')).at ?? null; } catch { /* never started */ }
  const d = decideAgent({ pct, cfg: c, live, sessions, lastAt, now, quotaPct });
  const rec = { at: new Date(now).toISOString(), pct, quotaPct, ...d };
  try {
    fs.mkdirSync(dir, { recursive: true });
    if (d.start) {
      const stamp = new Date(now).toISOString().slice(5, 16).replace(/[-T:]/g, '');
      const name = `${c.prefix}${stamp}`, brief = path.join(dir, `brief-${name}.md`);
      fs.writeFileSync(brief, agentBrief({ pct, atPct: c.atPct, repo }));
      const r = run(cbsession, ['-n', name, '-d', expand(c.dir), '-N', '-p', d.provider || c.provider, ...(d.model ? ['-m', d.model] : []), '-g', `free codebox disk below ${c.atPct}%`, '-A', '--local', '--local-reason', 'it frees disk space on codebox', '-f', brief], { CBSESSION_BY: 'disk-sweep' });
      rec.session = name;
      if (r.status !== 0) { rec.start = false; rec.error = `cbsession exit ${r.status}: ${String(r.stderr || r.stdout || '').trim().slice(-200)}`; }
      else fs.writeFileSync(path.join(dir, 'last.json'), JSON.stringify({ at: now, session: name, pct }) + '\n');
    }
    fs.appendFileSync(path.join(dir, 'journal.jsonl'), JSON.stringify(rec) + '\n');
  } catch (e) { rec.error = String(e.message || e); }
  return rec;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { diskUsedPct, isLive } = await import('./disk-cleanup.js');
  const i = process.argv.indexOf('--at');
  const cfg = i > 0 ? { atPct: Number(process.argv[i + 1]) } : {};
  const r = maybeStartDiskAgent({ pct: diskUsedPct(), cfg, live: isLive() && !process.argv.includes('--dry-run'), quotaPct: await quotaPctOf(AGENT_DEFAULTS.provider) });
  console.log(`disk agent: ${r.start ? `started ${r.session}` : 'not started'}: ${r.error || r.why}`);
}
