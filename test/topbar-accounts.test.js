import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { claudeAccountChips, accountName } from '../public/usage.js';

const NOW = Date.UTC(2026, 10, 28, 12, 0);
const level = (p) => (p >= 95 ? 'crit' : p >= 80 ? 'warn' : 'ok');
const accounts = [
  { id: 'default', label: 'Seat one', active: true, windows: [{ name: 'week', usedPercent: 12 }], exhausted: false },
  { id: 'team1', label: 'Seat "two" <x>', active: false, windows: [{ name: 'week', usedPercent: 100 }], exhausted: true, reset: NOW + 3 * 86400000 },
  { id: 'team2', label: 'Seat three', active: false, windows: [{ name: '5h', usedPercent: 0 }, { name: 'week', usedPercent: 85 }], exhausted: false },
];
const groups = (html) => html.split('<span class="qg ').slice(1);

test('every account has its own entry; the default seat is called claude', () => {
  const g = groups(claudeAccountChips(accounts, { level, now: NOW }));
  assert.equal(g.length, 3);
  assert.deepEqual(accounts.map(accountName), ['claude', 'team1', 'team2']);
  assert.match(g[0], /^qa on" data-acct="default".*<b>claude<\/b>.*12%<small>wk/);
  assert.match(g[2], /^qa" data-acct="team2".*0%<small>5h.*warn">85%<small>wk/);
});

test('a used-up account is marked and says when it is back; without a known time it says only full', () => {
  const g = groups(claudeAccountChips(accounts, { level, now: NOW }));
  assert.match(g[1], /^qa out".*<span class="qi crit">full<small class="qback">until \w{3} \d\d:\d\d<\/small>/);
  assert.match(g[1], /title="[^"]*standby · full until \w{3} \d\d:\d\d"/);
  assert.doesNotMatch(g[1], /100%/);
  const unknown = claudeAccountChips([{ ...accounts[1], reset: null }], { level, now: NOW });
  assert.match(unknown, />full<\/span>/);
});

test('no reading shows ?, labels are escaped, no accounts shows nothing', () => {
  assert.match(claudeAccountChips([{ id: 'team9', label: 'n', windows: [] }], { level }), /<span class="qi na">\?<\/span>/);
  assert.doesNotMatch(claudeAccountChips(accounts, { level, now: NOW }), /<x>|"two"/);
  assert.equal(claudeAccountChips(null, { level }), '');
});

test('a genuinely expired Claude login shows red login expired instead of 0% windows', () => {
  const acct = { id: 'team1', label: 'Team 1', active: false, login: 'expired', exhausted: false,
    at: NOW - 60e3, windows: [{ name: '5h', usedPercent: 0 }, { name: 'week', usedPercent: 0 }] };
  const html = claudeAccountChips([acct], { level, now: NOW });
  assert.match(html, /<span class="qi crit">login expired<\/span>/);
  assert.doesNotMatch(html, /0%|qi na/);
  assert.match(html, /title="[^"]*login expired/);
});

test('rolled-over windows from a days-old standby snapshot read 0%, never stale or login expired', () => {
  const old = { id: 'team1', label: 'Team 1', active: false, login: 'ok', exhausted: false, at: NOW - 9 * 86400000,
    windows: [
      { name: '5h', usedPercent: 0, resetsAt: null, expired: true, resetAt: NOW - 8 * 86400000 },
      { name: 'week', usedPercent: 0, resetsAt: null, expired: true, resetAt: NOW - 5 * 86400000 },
    ] };
  const html = claudeAccountChips([old], { level, now: NOW });
  assert.match(html, /<span class="qi ok">0%<small>5h<\/small><\/span><span class="qi ok">0%<small>wk<\/small><\/span>/);
  assert.doesNotMatch(html, /stale|login expired|qi na/);
  assert.match(html, /title="Team 1 · standby"/);
});

test('a rolled-over window from a current reading still reads 0%', () => {
  const fresh = { id: 'team1', label: 'Team 1', active: false, login: 'ok', exhausted: false, at: NOW - 60e3,
    windows: [{ name: '5h', usedPercent: 0, resetsAt: null, expired: true, resetAt: NOW - 2 * 60e3 }] };
  const html = claudeAccountChips([fresh], { level, now: NOW });
  assert.match(html, /<span class="qi ok">0%<small>5h<\/small><\/span>/);
  assert.doesNotMatch(html, /stale|login expired/);
});

test('the top bar draws the account entries from app.js', () => {
  assert.match(readFileSync(new URL('../public/app.js', import.meta.url), 'utf8'), /p\.accounts\?\.length\) return claudeAccountChips\(p\.accounts/);
});

// The colour code of the strip belongs to the value, never to the provider name (owner 2026-12-04: "the provider
// stay grey, only full goes red"). A used-up Claude account used to turn its name red while every other provider
// stayed grey; the names now all read the same grey and only "full" is red.
test('the provider name stays grey: only the value carries the colour code', () => {
  const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  assert.match(css, /\.quota b\{[^}]*color:var\(--ink-3\)/);             // every provider name: the same grey
  assert.doesNotMatch(css, /\.quota \.qa\.on b\{[^}]*color:/);           // the account in use keeps it as well
  assert.doesNotMatch(css, /\.quota \.qa\.out b\{/);                     // a used-up account does not turn red
  assert.match(css, /\.quota \.qi\.crit\{[^}]*color:var\(--waiting\)/);  // "full" is the red one
});
