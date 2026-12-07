// The session panel's z-depth (owner 2026-12-07: the card's scrollbar showed on top of the panel). The wide rail is an
// absolute overlay over the card's right edge while the panel is closed, so #sidePanel must paint above .cbar.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
const zOf = (selector) => {
  const line = css.split('\n').find((l) => l.startsWith(`${selector}{`));
  assert.ok(line, `${selector} rule exists`);
  const m = line.match(/z-index:\s*(\d+)/);
  assert.ok(m, `${selector} sets a z-index`);
  return Number(m[1]);
};

test('the session panel paints above the card scrollbar that the wide rail covers', () => {
  const panel = zOf('#sidePanel'), bar = zOf('.cell .cbar');
  assert.ok(bar < panel, `card scrollbar z-index ${bar} must stay below the session panel ${panel}`);
});
