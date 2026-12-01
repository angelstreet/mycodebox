#!/usr/bin/env node
// On-demand drill of send-journal.js against a REAL Claude Code input box (npm test fakes that box, so a layout or placeholder change in a new
// Claude Code goes unseen). Run it after a Claude Code upgrade or a change to the send path:
//   node scripts/send-drill.mjs [--only normal,swap] [--cols 50] [--root <checkout to test>]
// It starts server.js on a free loopback port with a temp state dir and HOME, and `claude --model haiku` (hooks off) on a private tmux socket:
// no live state, no live pane. It costs a few small model calls, so it is not part of npm test. Exit 0 = every case passed, 1 = a case failed
// (the run dir with the server log and last screen is kept), 2 = it could not start.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeTmp } from './tmp-mark.js';

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(`--${name}`); return i < 0 ? dflt : args[i + 1]; };
if (args.includes('--help')) { console.log('usage: node scripts/send-drill.mjs [--only case,case] [--cols N] [--root DIR]'); process.exit(0); }
const ROOT = path.resolve(opt('root', path.join(path.dirname(fileURLToPath(import.meta.url)), '..')));
const COLS = String(opt('cols', 100));
const { boxContent } = await import(path.join(ROOT, 'send-journal.js'));

// one fixed, empty folder for Claude, so its folder-trust answer is asked once and not once per run
const WORK = path.join(os.homedir(), '.cache', 'mycodebox-send-drill');
fs.mkdirSync(WORK, { recursive: true });
const RUN = makeTmp('send-drill-');
fs.mkdirSync(path.join(RUN, 'state')); fs.mkdirSync(path.join(RUN, 'home'));
const SOCK = `zz-send-drill-${process.pid}`, SESSION = 'zz-send-drill';
const TMUX = path.join(RUN, 'tmux.sh');
fs.writeFileSync(TMUX, `#!/bin/sh\nexec tmux -L ${SOCK} "$@"\n`, { mode: 0o755 });
const tmux = (...a) => execFileSync(TMUX, a, { encoding: 'utf8' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(what, check, ms = 30000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(25)) if (await check()) return;
  throw new Error(`timed out waiting for ${what}`);
}

const screen = (ansi = false) => tmux('capture-pane', '-p', ...(ansi ? ['-e'] : []), '-t', SESSION, '-S', '-30');
const box = () => boxContent(screen(true).split('\n'));
const idle = async () => { await sleep(1500); await waitFor('Claude to be idle', () => !/esc to interrupt/i.test(screen()), 90000); await sleep(1500); };
async function clearBox() {
  for (let i = 0; i < 8 && box() !== ''; i++) {   // one Ctrl-C at a time: two in a row quit Claude Code
    tmux('send-keys', '-t', SESSION, 'C-c'); await sleep(600);
    if (box() !== '') { tmux('send-keys', '-t', SESSION, 'C-u'); await sleep(300); }
  }
  await sleep(2500);
}
const type = (text) => tmux('send-keys', '-t', SESSION, '-l', text);
const paste = (text) => { tmux('set-buffer', '-b', 'drill', '--', text); tmux('paste-buffer', '-p', '-d', '-b', 'drill', '-t', SESSION); };

async function startClaude() {
  // env -i: none of the caller's session variables; the real HOME because that is where the Claude login is
  const keep = ['HOME', 'PATH', 'CLAUDE_CONFIG_DIR'].filter((k) => process.env[k]).map((k) => `${k}='${process.env[k]}'`).join(' ');
  tmux('new-session', '-d', '-s', SESSION, '-x', COLS, '-y', '40', '-c', WORK, `env -i ${keep} TERM=screen-256color LANG=C.UTF-8 claude --model haiku --settings '{"disableAllHooks":true}'; sleep 900`);
  await waitFor('the Claude input box', async () => {
    const s = screen();
    if (/trust this folder/i.test(s)) {   // only ever our own empty folder
      if (/❯\s*No/.test(s)) { tmux('send-keys', '-t', SESSION, 'Down'); await sleep(400); }
      tmux('send-keys', '-t', SESSION, 'Enter'); await sleep(2000); return false;
    }
    await sleep(500);
    return box() !== null;
  }, 60000);
}

const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
let server = null, serverLog = '', base = '';
async function startServer() {
  const env = { PATH: process.env.PATH, HOME: path.join(RUN, 'home'), LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: new URL(base).port, TMUX_BIN: TMUX,
    GHOSTY_STATE_DIR: path.join(RUN, 'state'), GHOSTY_DISK_GUARD: 'off', TLS_KEY: path.join(RUN, 'none.pem'), TLS_CERT: path.join(RUN, 'none.pem') };
  server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => { serverLog += d; }); server.stderr.on('data', (d) => { serverLog += d; });
  await waitFor('the test server', async () => { try { return (await fetch(`${base}/api/sessions`)).ok; } catch { return false; } });
}
async function stopServer(signal) {
  if (!server || server.exitCode !== null || server.signalCode) return;
  const gone = new Promise((r) => server.once('exit', r));
  server.kill(signal); await gone;
}
const send = (body) => fetch(`${base}/api/send/${SESSION}`, { method: 'POST', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ by: 'send-drill', ...body }) })
  .then((r) => r.json()).catch((e) => ({ cut: e.cause?.code || e.message }));
const stateJson = (file, key) => { try { return JSON.parse(fs.readFileSync(path.join(RUN, 'state', file), 'utf8'))[key]; } catch { return []; } };
const journal = () => stateJson('send-journal.json', 'records');
const queued = () => stateJson('send-queue.json', 'entries');
const logged = (type_) => { try { return fs.readFileSync(path.join(RUN, 'state', 'stalls.jsonl'), 'utf8').split('\n').filter((l) => l.includes(`"type":"${type_}"`)).length; } catch { return 0; } };

// How many user messages Claude really got with this marker: its own transcript, not the screen.
const transcripts = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects', fs.realpathSync(WORK).replace(/[^A-Za-z0-9]/g, '-'));
function received(marker) {
  let n = 0, files = [];
  try { files = fs.readdirSync(transcripts).filter((f) => f.endsWith('.jsonl')); } catch { return 0; }
  for (const f of files) for (const line of fs.readFileSync(path.join(transcripts, f), 'utf8').split('\n')) {
    if (!line.includes(marker)) continue;
    const d = JSON.parse(line), c = d.type === 'user' ? d.message?.content : null;
    const text = typeof c === 'string' ? c : (c || []).filter((x) => x.type === 'text').map((x) => x.text).join('\n');
    if (text.includes(marker)) n++;
  }
  return n;
}
function expect(ok, what) { if (!ok) throw new Error(what); }
async function once(marker) {
  await waitFor('the message to reach Claude', () => received(marker) > 0);
  await idle(); await sleep(8000);   // long enough for a second delivery to show up
  expect(received(marker) === 1, `Claude got it ${received(marker)} times, not once`);
  expect(box() === '', `the box is not empty: ${JSON.stringify(box())}`);
  expect(journal().length === 0, 'the journal still has a record');
}

const oneLine = (m) => `${m} Please reply with only the word OK and do nothing else. ${'This sentence is padding so that the message counts as a long send. '.repeat(3)}`;
const manyLines = (m) => `${m} Please reply with only the word OK.\nline two of the drill notice\nline three\nline four\nline five`;
const twoLines = (m) => `${m} Please reply with only the word OK. ${'integration notice padding words for a long wrapped row. '.repeat(11)}\nsecond line`;
// send, then signal the server while the text is pasted and the Enter is not pressed yet
async function interrupted(body, { signal = 'SIGKILL', when = () => true, after = 150 } = {}) {
  const reply = send(body);
  await waitFor('the paste', () => journal().some((r) => r.phase === 'pasted' && when(r)), 15000);
  await sleep(after);
  await stopServer(signal);
  return reply;
}
async function killedThenDelivered(marker, text, how) {
  await interrupted({ keys: text }, how);
  expect(journal().length === 1 && journal()[0].phase === 'pasted', 'the kill missed the gap between paste and Enter');
  expect(received(marker) === 0, 'it was submitted before the server came back');
  await startServer(); await once(marker);
  expect(logged('send-resubmit') > 0, 'no send-resubmit was logged');
}
// a person's text must still be there, unsent, well after the restarted server looked at it
async function leftAlone(marker) {
  await startServer(); await sleep(14000);
  expect(received(marker) === 0, 'the server submitted what a person typed');
  expect((box() || '') !== '', 'the box was emptied');
}

const CASES = {
  async normal(m) { await send({ keys: oneLine(`${m}-a`) }); await once(`${m}-a`); await send({ keys: manyLines(`${m}-b`) }); await once(`${m}-b`); },
  async 'kill-one-line'(m) { await killedThenDelivered(m, oneLine(m)); },
  async 'kill-placeholder'(m) { await killedThenDelivered(m, manyLines(m), { when: (r) => !!r.paste, after: 0 }); },
  async 'kill-placeholder-at-once'(m) { await killedThenDelivered(m, manyLines(m), { after: 0 }); },
  async 'kill-two-lines'(m) { await killedThenDelivered(m, twoLines(m)); },
  async sigterm(m) { const r = await interrupted({ keys: oneLine(m) }, { signal: 'SIGTERM' }); expect(r.submitted === true, `shutdown did not wait: ${JSON.stringify(r)}`); await startServer(); await once(m); },
  async 'queued-kill'(m) {
    await send({ keys: 'Write a 900 word story about a river. No tools.' });
    await waitFor('Claude to be busy', () => /esc to interrupt/i.test(screen())); await sleep(4000);
    const r = await send({ keys: oneLine(m), when: 'idle' });
    expect(r.queued === true, `not queued: ${JSON.stringify(r)}`);
    await waitFor('the queue delivery', () => journal().some((x) => x.phase === 'pasted' && x.queueId), 120000); await sleep(150);
    await stopServer('SIGKILL');
    expect(queued().length === 1, 'the queue entry was gone at the kill');
    await startServer(); await once(m);
    expect(queued().length === 0, 'the queue entry was not settled');
  },
  async 'person-appends'(m) { await interrupted({ keys: oneLine(m) }); type(' PERSON ADDED THIS'); await sleep(1000); await leftAlone(m); },
  async 'person-draft'(m) { type(`${m} a draft a person typed`); await sleep(14000); expect(received(m) === 0, 'the server submitted a draft nobody sent'); },
  async 'person-swaps-paste'(m) {
    await interrupted({ keys: manyLines(`${m}-ours`) }, { when: () => /\[Pasted text/.test(box() || ''), after: 200 });
    const ours = box();
    await clearBox(); paste(manyLines(`${m}-theirs`)); await sleep(1500);
    expect(/^\[Pasted text #\d+ \+4 lines\]$/.test(box() || '') && box() !== ours, `the swap did not leave another same-size placeholder: ${ours} -> ${box()}`);
    await leftAlone(`${m}-theirs`);
  },
};

const only = opt('only', null)?.split(',');
const unknown = (only || []).filter((n) => !CASES[n]);
if (unknown.length) { console.error(`unknown case: ${unknown.join(', ')} (known: ${Object.keys(CASES).join(', ')})`); process.exit(2); }
const names = Object.keys(CASES).filter((n) => !only || only.includes(n));
let failed = 0, started = false;
try {
  base = `http://127.0.0.1:${await freePort()}`;
  await startClaude(); await startServer(); started = true;
  console.log(`testing ${ROOT} with ${execFileSync('claude', ['--version'], { encoding: 'utf8' }).trim()}, ${COLS} columns`);
  for (const name of names) {
    try {
      await CASES[name](`DRILL-${name}-${Date.now().toString(36)}`);
      console.log(`PASS ${name}`);
    } catch (e) {
      failed++; console.log(`FAIL ${name}: ${e.message}`);
      fs.writeFileSync(path.join(RUN, `screen-${name}.txt`), screen());
    }
    // every case starts from an empty box, an empty journal and a running server
    await stopServer('SIGKILL'); fs.rmSync(path.join(RUN, 'state', 'send-journal.json'), { force: true });
    await clearBox(); await idle(); await startServer();
  }
  console.log(`${names.length - failed}/${names.length} passed`);
} catch (e) {
  console.error(`drill ${started ? 'stopped' : 'could not start'}: ${e.message}`); failed++;
} finally {
  await stopServer('SIGKILL');
  try { tmux('kill-server'); } catch { /* none */ }
  if (failed) { fs.writeFileSync(path.join(RUN, 'server.log'), serverLog); console.log(`kept: ${RUN}`); } else fs.rmSync(RUN, { recursive: true, force: true });
}
process.exit(!started ? 2 : failed ? 1 : 0);
