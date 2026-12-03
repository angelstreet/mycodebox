// The starter's agent is confirmed again right before a child's question is typed (suggestion 1 of the tester of T-261130-4e1806, 2026-11-30):
// the route reads the last status check, so an agent that quit just after it left a plain terminal to take the question into its shell.
// A tmux wrapper ends the starter's agent on the first tmux call after the ask is logged: after the starter is chosen, before anything is typed.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, readFileSync, chmodSync, existsSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { tmp } from './helpers-tmp.js';
import { waitServer } from './helpers/wait-server.js';
import { reapTmuxWhenGone } from './helpers/reap-tmux.js';
import { NEXT_MESSAGE } from './helpers/stand-in.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();
const cleanups = [];
after(() => cleanups.forEach((f) => { try { f(); } catch { /* gone */ } }));

test('server: the starter agent quits after the starter is chosen: nothing is typed into its shell and the stop takes the fallback route', { timeout: 200_000, skip: !hasTmux && 'no tmux' }, async () => {
  const base = tmp('starter-recheck-'), state = join(base, 'state'), home = join(base, 'home'), bin = join(base, 'bin');
  [state, home, bin].forEach((d) => mkdirSync(d, { recursive: true }));
  writeFileSync(join(state, 'manager.json'), JSON.stringify({ enabled: true, aiTriage: 'off', suggestionTriage: 'off', ownerStopTriage: 'off', routerShadow: false, wakeShadow: false }));
  const meta = (startedBy) => ({ priority: 'P2', paused: false, seenAt: Date.now(), ...(startedBy ? { startedBy } : {}) });
  // lead is the owner's session (its opener is recorded, as cbsession/the dashboard record it): without it the tick treats
  // a session with no opener as the manager's, and the fallback below would go to the manager, not the owner.
  writeFileSync(join(state, 'sessions.json'), JSON.stringify({ lead: meta('owner'), kid: meta('lead') }));
  const socket = `starterrecheck${process.pid}`, tmuxBin = join(bin, 'tmux'), realTmux = execFileSync('sh', ['-c', 'command -v tmux']).toString().trim();
  const stalls = join(state, 'stalls.jsonl'), pidFile = join(base, 'lead.pid'), leadLog = join(base, 'lead.log'), quitAt = join(base, 'lead.quit');
  writeFileSync(tmuxBin, `#!/bin/sh
if [ ! -e ${quitAt} ] && grep -q '"starter-ask"' ${stalls} 2>/dev/null; then
  : > ${quitAt}; pid=$(cat ${pidFile}); kill "$pid"
  while kill -0 "$pid" 2>/dev/null; do sleep 0.05; done
fi
exec ${realTmux} -L ${socket} "$@"
`); chmodSync(tmuxBin, 0o755);
  const BOX = `printf '──────────────────────────────\\n❯ \\n──────────────────────────────\\n  ⏵⏵ bypass permissions on (shift+tab to cycle)\\n'`;
  // the starter: a stand-in agent that logs what is typed into it, started from a shell that stays when it quits
  const lead = join(bin, 'lead'); mkdirSync(lead);
  writeFileSync(join(lead, 'claude'), `#!/bin/bash\necho $$ > ${pidFile}\n${BOX}\nwhile read -r line; do printf '%s\\n' "$line" >> ${leadLog}; done\n`); chmodSync(join(lead, 'claude'), 0o755);
  // the child: one turn that ends on a question
  writeFileSync(join(bin, 'claude'), `#!/bin/bash
${NEXT_MESSAGE}
${BOX}
while next_message; do
  [ -z "$line" ] && continue
  clear
  for i in 1 2 3 4 5 6; do printf '\\r\\033[K* Working... (%ss · esc to interrupt)' $i; sleep 0.5; done
  clear
  printf '● Turn over.\\n\\n  STATUS: needs-owner: which of the two layouts should I keep?\\n\\n✻ Crunched for 3s\\n\\n'
  ${BOX}
done
`); chmodSync(join(bin, 'claude'), 0o755);
  reapTmuxWhenGone(socket);
  const tmux = (...a) => execFileSync(realTmux, ['-L', socket, ...a], { encoding: 'utf8' });
  tmux('new-session', '-d', '-s', 'lead', '-x', '200', '-y', '50', 'bash --norc --noprofile -i');
  cleanups.push(() => tmux('kill-server'));
  cleanups.push(() => rmSync(join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, socket), { force: true }));
  tmux('send-keys', '-t', 'lead', join(lead, 'claude'), 'Enter');
  tmux('new-session', '-d', '-s', 'kid', '-x', '200', '-y', '50', join(bin, 'claude'));
  const port = await freePort(), url = `http://127.0.0.1:${port}`;
  const env = { PATH: process.env.PATH, TMUX_TMPDIR: process.env.TMUX_TMPDIR || '/tmp', HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state, TMUX_BIN: tmuxBin, GHOSTY_NO_UI_REVIEW_NIGHTLY: '1',
    TLS_KEY: join(base, 'none.pem'), TLS_CERT: join(base, 'none.pem'), TICK_MS: '500', STALL_SETTLE_MS: '1000' };
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  cleanups.push(() => child.kill('SIGKILL'));
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  await waitServer(url, () => log, { child });
  const rows = () => (existsSync(stalls) ? readFileSync(stalls, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const status = async () => (await (await fetch(`${url}/api/sessions`, { headers: { connection: 'close' } })).json()).status;
  const screen = () => tmux('capture-pane', '-p', '-J', '-S', '-300', '-t', 'lead');
  const until = async (ok, what) => { for (let i = 0; i < 120; i++) { if (await ok()) return; await sleep(500); } throw new Error(`${what}\nlead pane:\n${screen()}\n${JSON.stringify(rows().slice(-8))}\n${log.slice(-3000)}`); };
  await until(async () => (await status()).kid?.starter === 'lead', 'kid answers to lead');
  const r = await fetch(`${url}/api/send/kid`, { method: 'POST', headers: { 'content-type': 'application/json', connection: 'close', origin: url }, body: JSON.stringify({ keys: 'start the task' }) });
  assert.equal(r.status, 200);
  await until(() => rows().some((x) => x.type === 'starter-fallback' && x.session === 'kid'), 'the stop takes the fallback route');
  assert.ok(existsSync(quitAt), 'the agent quit between the choice and the typing');
  await sleep(1500);
  assert.doesNotMatch(screen(), /needs you|mycodebox:/, 'nothing was typed into the shell');
  assert.ok(!existsSync(leadLog) || !/needs you/.test(readFileSync(leadLog, 'utf8')));
  assert.ok(!rows().some((x) => x.type === 'send' && x.session === 'lead'), 'no send is recorded');
  const fell = rows().find((x) => x.type === 'starter-fallback' && x.session === 'kid');
  // a status check can see the agent gone before the refusal is recorded: either reason takes the same route
  assert.match(fell.why, /^(delivery to the starter failed|the starter is gone)$/);
  await until(() => log.includes('no agent runs in lead now: nothing typed'), 'the check before typing refused the send');
  assert.equal(fell.to, 'owner');
});
