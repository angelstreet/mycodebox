// One lock covers every review on the machine; a reviewer that waited 10 min for it judged nothing. The lane asks again
// itself instead of returning the request (bug-0d71ebd1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createUiReview, BUSY_TRIES, GATE } from '../ui-review-lane.js';
import { tmp } from './helpers-tmp.js';

const BUSY = { code: 3, out: 'ui-review-gate: cannot uir-1 another UI review held this machine for 10 min: request again\n' };
const say = (code, word, text) => ({ code, out: `ui-review-gate: ${word} uir-2 ${text}\n` });

// A fake git / shell: only the reviewer's own answers vary, in order (the last one repeats).
async function ask(answers) {
  let asked = 0;
  const run = async (cmd, { cwd }) => {
    if (cmd.includes('ui-review-closure.py')) { writeFileSync(join(cwd, '.imports'), ''); return { code: 0, out: '' }; }
    if (cmd.startsWith('tar ')) { mkdirSync(dirname(join(cwd, GATE)), { recursive: true }); writeFileSync(join(cwd, GATE), ''); return { code: 0, out: '' }; }
    return answers[Math.min(asked++, answers.length - 1)];
  };
  const stateDir = tmp('uibusy-');
  const ui = createUiReview({ stateDir, git: async () => ({ code: 0, out: '', err: '' }), run });
  const u = await ui.review({ from: stateDir, ref: 'origin/main', repo: 'virtualpytest', timeoutMin: 1 }, { id: 'int-1', mode: 'pre-merge', tree: stateDir, base: 'abc' });
  return { u, asked };
}

test('a busy review lock is asked again and the real verdict counts', async (t) => {
  for (const [last, verdict] of [[say(0, 'pass', '1 page(s) no worse'), 'pass'], [say(1, 'fail', 'got worse'), 'fail']]) {
    const { u, asked } = await ask([BUSY, last]);
    assert.equal(u.verdict, verdict, u.summary);
    assert.equal(asked, 2);
  }
});

test('a lock that stays busy is still `cannot` after a limited number of tries: never a pass', async (t) => {
  const { u, asked } = await ask([BUSY]);
  assert.equal(u.verdict, 'cannot');
  assert.equal(asked, BUSY_TRIES);
  assert.match(u.summary, /another UI review held this machine.*\(3 tries\)/);
});

test('any other `cannot` is not retried, nor is a crash that only prints the busy words', async (t) => {
  const other = await ask([say(3, 'cannot', 'the preview did not start')]);
  assert.equal(other.asked, 1);
  const crash = await ask([{ code: 1, out: 'another UI review held this machine\n' }]);
  assert.equal(crash.asked, 1);
  assert.equal(crash.u.broke, true);
});
