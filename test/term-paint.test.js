// The card repaint plan: only rows of the visible screen changed -> overwrite in place (no clear, scrollback untouched);
// anything else -> full repaint. A tiny screen emulator proves the in-place result equals the full repaint.
import test from 'node:test';
import assert from 'node:assert/strict';
import { planPaint, holdRunningLine } from '../public/term-paint.js';
import { readFileSync } from 'node:fs';

// Minimal terminal: rows x cols screen + scrollback, handles \x1b[H \x1b[2J \x1b[3J \x1b[K \x1b[J, \r, \n (convertEol), SGR ignored, no wrap.
function term(rows) {
  const t = { rows, screen: Array.from({ length: rows }, () => ''), back: [], r: 0, c: 0 };
  t.write = (s) => {
    const parts = s.split(/(\x1b\[[0-9;:?]*[A-Za-z]|\r\n|\n|\r)/);
    for (const p of parts) {
      if (!p) continue;
      if (p === '\n' || p === '\r\n') { t.c = 0; if (t.r === rows - 1) { t.back.push(t.screen.shift()); t.screen.push(''); } else t.r++; continue; }
      if (p === '\r') { t.c = 0; continue; }
      const m = /^\x1b\[([0-9;:?]*)([A-Za-z])$/.exec(p);
      if (m) {
        const [, a, f] = m;
        if (f === 'H') { t.r = 0; t.c = 0; }
        else if (f === 'J' && a === '2') t.screen = Array.from({ length: rows }, () => '');
        else if (f === 'J' && a === '3') t.back = [];
        else if (f === 'J' && (a === '' || a === '0')) { t.screen[t.r] = t.screen[t.r].slice(0, t.c); for (let i = t.r + 1; i < rows; i++) t.screen[i] = ''; }
        else if (f === 'K') t.screen[t.r] = t.screen[t.r].slice(0, t.c);
        continue;   // m, h, l and the rest: no effect on the text
      }
      t.screen[t.r] = t.screen[t.r].slice(0, t.c) + p; t.c += p.length;
    }
  };
  return t;
}
const FULL = '\x1b[?25l\x1b[3J\x1b[2J\x1b[H';
const lines = (n, f = (i) => `line ${i}`) => Array.from({ length: n }, (_, i) => f(i));
const text = (ls) => ls.join('\n');

test('planPaint: nothing painted yet, a tiny grid, or no change', () => {
  assert.equal(planPaint(null, 'a', 10).mode, 'full');
  assert.equal(planPaint('a', 'b', 1).mode, 'full');
  assert.equal(planPaint('a\nb', 'a\nb', 10).mode, 'skip');
});

test('planPaint: a change in the visible rows is in place, with no clear and no scrollback wipe', () => {
  const a = lines(100), b = a.slice(); b[99] = 'Running 5min48s'; b[97] = 'Thought for 0.2s';
  const plan = planPaint(text(a), text(b), 24);
  assert.equal(plan.mode, 'inplace');
  assert.ok(!/\x1b\[[23]J/.test(plan.data), 'no 2J / 3J');
  assert.ok(plan.data.startsWith('\x1b[?25l\x1b[H'));
  assert.ok(!plan.data.includes('line 10\x1b'), 'the head (scrollback) is not rewritten');
});

test('planPaint: a history line changed, or lines scrolled, is a full repaint', () => {
  const a = lines(100), b = a.slice(); b[3] = 'edited in the scrollback';
  assert.equal(planPaint(text(a), text(b), 24).mode, 'full');
  assert.equal(planPaint(text(lines(40)), text(lines(35)), 24).mode, 'full');
});

test('planPaint: the in-place screen equals a full repaint (growing, shrinking and ticking panes), scrollback unchanged', () => {
  for (const [n0, n1] of [[100, 100], [10, 10], [10, 14], [14, 10], [24, 24], [5, 3], [3, 5]]) {
    const rows = 24;
    const a = lines(n0), b = lines(n1, (i) => (i >= n1 - 6 ? `tick ${i} ${n1}` : `line ${i}`));
    const t = term(rows); t.write(FULL + text(a));
    const backBefore = t.back.slice();
    const plan = planPaint(text(a), text(b), rows);
    const ref = term(rows); ref.write(FULL + text(b));
    if (plan.mode === 'inplace') {
      t.write(plan.data);
      assert.deepEqual(t.screen, ref.screen, `${n0}->${n1}: screen`);
      assert.deepEqual(t.back, backBefore, `${n0}->${n1}: scrollback untouched`);
      assert.deepEqual(t.back, ref.back, `${n0}->${n1}: scrollback equals the full repaint's`);
    } else assert.equal(plan.mode, 'full', `${n0}->${n1}`);
  }
});

test('planPaint: the head SGR codes are replayed so the first in-place row keeps its colour state', () => {
  const a = lines(60), b = a.slice(); a[10] = '\x1b[1;31mred bold starts'; b[10] = a[10]; b[59] = 'tick';
  const plan = planPaint(text(a), text(b), 24);
  assert.equal(plan.mode, 'inplace');
  assert.ok(plan.data.includes('\x1b[1;31m'), 'carried');
});

test('planPaint: new output scrolled k lines into the history -> append, scrollback kept, same result as a full repaint', () => {
  const rows = 24;
  const cases = [
    [lines(100), lines(101)],                                   // one new line
    [lines(100), lines(140)],                                   // 40 new lines in one tick (more than a screen)
    [lines(1024), lines(1030).slice(6)],                         // capture window full: the head drops out as the tail grows
    [lines(100), lines(103, (i) => (i >= 97 ? `tick ${i}` : `line ${i}`))],   // new lines and a ticking screen
  ];
  for (const [a, b] of cases) {
    const plan = planPaint(text(a), text(b), rows);
    assert.equal(plan.mode, 'append', `${a.length}->${b.length}`);
    assert.ok(!/\x1b\[[23]J/.test(plan.data), 'no 2J / 3J: the scrollback is never wiped');
    const t = term(rows); t.write(FULL + text(a));
    const backBefore = t.back.slice();
    t.write(plan.data);
    const ref = term(rows); ref.write(FULL + text(b));
    assert.deepEqual(t.screen, ref.screen, 'screen equals the full repaint');
    assert.deepEqual(t.back.slice(0, backBefore.length), backBefore, 'old scrollback untouched');
    assert.deepEqual(t.back.slice(-ref.back.length), ref.back, 'history ends like the full repaint');
  }
});

test('planPaint: a changed history line or a shrunk history is still a full repaint, never a wrong append', () => {
  const a = lines(100), b = lines(101); b[50] = 'rewritten';
  assert.equal(planPaint(text(a), text(b), 24).mode, 'full');
  assert.equal(planPaint(text(lines(100)), text(lines(90)), 24).mode, 'full');
});

test('a running command stays visible through a transient empty capture, then clears on completion', () => {
  const running = ['Scanning and pairing now.', '1 command · Bash', 'Running example · 31s', '', '❯ next'].join('\n');
  const missing = ['Scanning and pairing now.', '1 command · Bash', '', '', '❯ next'].join('\n');
  assert.equal(holdRunningLine(running, missing, 1000), running);
  assert.equal(holdRunningLine(running, missing, 6000), missing, 'a command that really ended must clear');
  assert.equal(holdRunningLine(running, missing.replace('Scanning', 'Finished'), 1000), missing.replace('Scanning', 'Finished'), 'new output must not be hidden');
  assert.equal(holdRunningLine(running, missing.replace('1 command', '2 commands'), 1000), missing.replace('1 command', '2 commands'), 'a changed tool group must not keep an old command');
  assert.equal(holdRunningLine(running, missing.replace('❯ next', '❯ another'), 1000), missing.replace('❯ next', '❯ another'), 'a new turn must not keep the old command');
  const footer = running + '\ncontext 10k/1M';
  assert.equal(holdRunningLine(footer, missing + '\ncontext 11k/1M', 1000), running + '\ncontext 11k/1M', 'a ticking footer does not erase the running line');
  const history = ['Running older · 1s', ...running.split('\n')].join('\n');
  assert.equal(holdRunningLine(history, ['Running older · 1s', ...missing.split('\n')].join('\n'), 1000, 5), history, 'keep the newest running line, not one from history');
});

test('a bottom row that blanks and refills never forces a full repaint (card flashed every tick)', () => {
  const hist = Array.from({ length: 30 }, (_, i) => `h${i}`);
  const a = [...hist, 's1', 's2', 's3', 'spin', 'status'].join('\n');
  const b = [...hist, 's1', 's2', 's3', 'spin'].join('\n');
  const r = planPaint(a, b, 5);
  assert.equal(r.mode, 'inplace');
  assert.equal(r.text.split('\n').length, a.split('\n').length);
  assert.notEqual(planPaint(r.text, a, 5).mode, 'full');
});

// bug screenshot-blink-flash (2026-12-11): a fullscreen pane one row taller than the card (45 vs 44, within the resize slack) redraws its top
// row on every tick; that row sits above the card's screen and read as a changed history line, so the card did a full repaint and flashed.
test('planPaint: a fullscreen pane taller than the card is overwritten in place, the screen equals a full repaint', () => {
  const rows = 44;
  for (const extra of [1, 3]) {
    const a = lines(rows + extra), b = lines(rows + extra, (i) => (i === 0 || i === rows + extra - 2 ? `redrawn ${i}` : `line ${i}`));
    assert.equal(planPaint(text(a), text(b), rows).mode, 'full', 'a normal pane: a changed history line is still a full repaint');
    const plan = planPaint(text(a), text(b), rows, true);
    assert.equal(plan.mode, 'inplace', `fullscreen +${extra}`);
    const t = term(rows); t.write(FULL + text(a)); t.write(plan.data);
    const ref = term(rows); ref.write(FULL + text(b));
    assert.deepEqual(t.screen, ref.screen, `fullscreen +${extra}: screen`);
  }
});

test('the card passes the fullscreen flag and skips the drift repaint for a fullscreen pane', () => {
  const src = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(src, /planPaint\(painted && painted\.text, text, term\.rows, !!entry\.alt\)/);
  assert.match(src, /\(entry\.painted\.n < 60 \|\| !atBottom \|\| entry\.alt\)/);
});
