// Resume the codebox sessions that vanished in a proxmox freeze, in their old folder and conversation.
// claude: claude --resume (on its unified seat through unified-launch when it ran on one: minimax:main, codex:main ...); minimax: mcode -c; codex: codex resume <rollout id>; opencode: opencode -s <session id>.
// codex/opencode conversations are matched by folder + start time (within 3 min of the session's last start).
// Usage on codebox: node resume-lost.mjs --since 2026-11-17T19:40Z [--go] [name ...]   (dry run without --go)
// --since = ghosty's first poll after the reboot: every session ended 'vanished' after it is a candidate.
import { readFileSync, existsSync, writeFileSync, chmodSync, readdirSync } from 'node:fs';
import { readdir, stat, open } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { findClaudeSessionId } from '../crash-resume.js';
import { liveRegistry } from '../unified-launch.js';
import { detectSeat, lastTranscriptModel, seatResumeCommand } from '../resume-seat.js';

const HOME = '/home/jndoye';
const ST = `${HOME}/.local/state/ghosty`;
const GO = process.argv.includes('--go');
const argv = process.argv.slice(2);
const si = argv.indexOf('--since');
if (si < 0) { console.error('need --since <ISO time of the reboot>'); process.exit(2); }
const CUT = Date.parse(argv[si + 1]);
const only = argv.filter((a, i) => !a.startsWith('--') && i !== si + 1);
const SKIP = new Set(['ghosty', 'mm-manager', 'manager']);

const hist = readFileSync(`${ST}/session-history.jsonl`, 'utf8').trim().split('\n').map((l) => { try { return JSON.parse(l); } catch { return {}; } });
const lost = [...new Set(hist.filter((e) => e.kind === 'session.ended' && e.reason === 'vanished' && e.ts >= CUT).map((e) => e.name))]
  .filter((n) => !SKIP.has(n) && (!only.length || only.includes(n)));
const reg = await liveRegistry({ stateDir: ST });
let moves = null;
try { moves = JSON.parse(readFileSync(`${ST}/unified-moves.json`, 'utf8')); } catch {}
const started = {};
for (const e of hist) if (e.kind === 'session.started') started[e.name] = e;

const fs = {
  readdir, stat,
  async readTail(p, n) { const h = await open(p, 'r'); try { const s = (await h.stat()).size; const len = Math.min(n, s); const b = Buffer.alloc(len); await h.read(b, 0, len, s - len); return b.toString('utf8'); } finally { await h.close(); } },
};
const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const exists = (n) => { try { execFileSync('tmux', ['has-session', '-t', `=${n}`], { stdio: 'ignore' }); return true; } catch { return false; } };
const node24 = execFileSync('bash', ['-c', `ls -d ${HOME}/.local/node-v24*/bin 2>/dev/null | sort -V | tail -n1`]).toString().trim();

const WIN = 180e3;
const iso = (t) => (t ? new Date(t).toISOString().slice(0, 19) + 'Z' : '?');
// Codex: ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl, first line = session_meta {id, timestamp, cwd}.
function codexRollout(cwd, ts) {
  if (!ts) return null;
  let best = null;
  for (const d of [-1, 0, 1]) {
    const day = new Date(ts + d * 864e5).toISOString().slice(0, 10).split('-');
    const dir = `${HOME}/.codex/sessions/${day.join('/')}`;
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.jsonl'))) {
      try {
        const first = JSON.parse(readFileSync(`${dir}/${f}`, 'utf8').split('\n', 1)[0]);
        const m = first.payload || first;
        const dt = Date.parse(m.timestamp || first.timestamp) - ts;
        if (m.cwd === cwd && dt >= -10e3 && dt <= WIN && (!best || dt < best.dt)) best = { id: m.id, dt };
      } catch {}
    }
  }
  return best && best.id;
}
// OpenCode: `opencode session list --format json` gives {id, directory, created (ms)} for the project of the folder
// it runs in only, so it runs in the session's own folder.
const ocLists = {};
function opencodeSession(cwd, ts) {
  if (!ts || !cwd || !existsSync(cwd)) return null;
  if (!ocLists[cwd]) { try { ocLists[cwd] = JSON.parse(execFileSync(`${HOME}/.local/bin/opencode`, ['session', 'list', '-n', '5000', '--format', 'json'], { cwd, stdio: ['ignore', 'pipe', 'ignore'] }).toString()); } catch { ocLists[cwd] = []; } }
  const hit = ocLists[cwd].filter((x) => x.directory === cwd && x.created - ts >= -10e3 && x.created - ts <= WIN).sort((a, b) => a.created - b.created)[0];
  return hit && hit.id;
}

const out = [];
for (const name of lost) {
  const s = started[name] || {};
  const provider = s.provider || 'claude';
  let cwd = s.cwd, cmd, note = '';
  if (exists(name)) { out.push({ name, skip: 'tmux session already exists' }); continue; }
  if (provider === 'claude') {
    const r = await findClaudeSessionId({ name, cwd, projectsDir: `${HOME}/.claude/projects`, fs });
    if (!r) { out.push({ name, skip: 'no Claude conversation found' }); continue; }
    // claude --resume finds a conversation only under the folder it ran in; a deleted worktree = finished work, not resumable.
    if (!cwd || !existsSync(`${HOME}/.claude/projects/${cwd.replace(/[^A-Za-z0-9]/g, '-')}/${r.sessionId}.jsonl`)) { out.push({ name, skip: `conversation not under ${cwd}` }); continue; }
    const file = `${HOME}/.claude/projects/${cwd.replace(/[^A-Za-z0-9]/g, '-')}/${r.sessionId}.jsonl`;
    const tail = await fs.readTail(file, 200000).catch(() => '');
    const sd = detectSeat({ name, events: hist, moves, seats: reg.seats, transcriptModel: lastTranscriptModel(tail) });
    const claudeBin = `${HOME}/.local/bin/claude --dangerously-skip-permissions -n ${q(name)}`;
    if (sd) {
      // a seat session resumed plain comes back on the Anthropic API ("issue with the selected model"): same launch as cbsession
      const seat = reg.seats.find((x) => x.id === sd.seat);
      if (!seat || !seat.enabled) { out.push({ name, skip: `ran on seat ${sd.seat}, which is not ready now` }); continue; }
      try { cmd = seatResumeCommand({ seat, name, model: sd.model, sessionId: r.sessionId, claude: claudeBin, stateDir: ST }); } catch (e) { out.push({ name, skip: `seat ${sd.seat}: ${e.message}` }); continue; }
      note = `${r.sessionId} on seat ${sd.seat} (${sd.via})`;
    } else {
      const model = s.model && /^(haiku|sonnet|opus|fable)$/.test(s.model) ? ` --model ${s.model}` : '';
      cmd = `env -u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN ${HOME}/.local/bin/claude --dangerously-skip-permissions --remote-control ${q(name)} -n ${q(name)}${model} --resume ${r.sessionId}`;
      note = r.sessionId;
    }
  } else if (provider === 'minimax') {
    cmd = `export PATH=${q(node24 + ':' + HOME + '/.local/bin')}:$PATH; mcode -c`;
  } else if (provider === 'codex') {
    const id = codexRollout(cwd, s.ts);
    if (!id) { out.push({ name, skip: `no codex conversation in ${cwd} started within 3 min of ${iso(s.ts)}` }); continue; }
    cmd = `${HOME}/.local/bin/codex resume --dangerously-bypass-approvals-and-sandbox${s.model ? ` -m ${q(s.model)}` : ''} ${id}`;
    note = id;
  } else if (provider === 'opencode') {
    const id = opencodeSession(cwd, s.ts);
    if (!id) { out.push({ name, skip: `no opencode conversation in ${cwd} started within 3 min of ${iso(s.ts)}` }); continue; }
    // same permission config cbsession starts opencode with
    let cfg = '{"permission":"allow"}';
    try { cfg = execFileSync('node', [`${HOME}/ghosty-sessions/opencode-config.js`, '--no-whitelist']).toString().trim() || cfg; } catch {}
    cmd = `OPENCODE_CONFIG_CONTENT=${q(cfg)} ${HOME}/.local/bin/opencode${s.model ? ` -m ${q(s.model)}` : ''} -s ${id} ${q(cwd)}`;
    note = id;
  } else { out.push({ name, skip: `provider ${provider} not handled` }); continue; }
  if (!cwd || !existsSync(cwd)) { out.push({ name, skip: `folder gone: ${cwd}` }); continue; }
  const L = `${HOME}/handovers/${name}.resume.sh`;
  const script = `#!/usr/bin/env bash\nexport PATH="$HOME/.local/bin:$PATH"\nexport VPT_AGENT_NAME=codebox:${name}\nexport CBSESSION_PARENT=${name}\ncd ${q(cwd)}\n${cmd}\n`;
  if (GO) {
    writeFileSync(L, script); chmodSync(L, 0o755);
    execFileSync('tmux', ['new-session', '-d', '-s', name, '-c', cwd, '-x', '160', '-y', '45', `bash ${q(L)}; exec bash -l`]);
  }
  out.push({ name, provider, cwd, note, started: GO });
}
for (const o of out) console.log(o.skip ? `SKIP  ${o.name}: ${o.skip}` : `${o.started ? 'START' : 'PLAN '} ${o.name} [${o.provider}] ${o.cwd} ${o.note}`);
