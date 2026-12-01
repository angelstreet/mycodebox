import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { NEXT_MESSAGE } from './helpers/stand-in.js';

test('the stand-in agent takes a message of several lines as one turn, a later message as the next one', async () => {
  const child = spawn('bash', ['-c', `${NEXT_MESSAGE}\nwhile next_message; do printf 'turn: %s\\n' "$line"; done`], { stdio: ['pipe', 'pipe', 'inherit'] });
  let out = ''; child.stdout.on('data', (d) => { out += d; });
  const ended = new Promise((r) => child.on('close', r));
  child.stdin.write('first line\nsecond line\n\nfourth line\n');
  for (let i = 0; i < 100 && !out; i++) await sleep(100);
  assert.equal(out, 'turn: first line second line  fourth line\n');
  child.stdin.end('later\n');
  await ended;
  assert.equal(out, 'turn: first line second line  fourth line\nturn: later\n');
});
