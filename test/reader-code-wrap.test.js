// Owner 2026-12-09: "code should respect the width of the container and be more compact … and should be
// collapsible since it is often big". A fenced block in the reader or a task document wraps inside the card
// instead of pushing a sideways scrollbar, its lines are tight, and a long block collapses to about 20 lines
// behind a footer. Static assertions on public/style.css, so the intent survives the next CSS edit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const css = readFileSync(path.join(here, '..', 'public', 'style.css'), 'utf8');
const rule = (sel) => [...css.matchAll(new RegExp(`(^|\\n)${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`, 'g'))].map((m) => m[2]).join('\n');
const lineHeight = (sel) => Number((rule(sel).match(/line-height\s*:\s*([\d.]+)/) || [])[1]);

test('the reader and a task document wrap a code block inside the card, with no sideways scroll', () => {
  for (const sel of ['.reader pre', '.mdbody pre']) {
    const r = rule(sel);
    assert.match(r, /white-space:\s*pre-wrap/, `${sel} must wrap at every width`);
    assert.match(r, /overflow-wrap:\s*anywhere/, `${sel} must break a long token`);
    assert.match(r, /overflow-x:\s*hidden/, `${sel} must not scroll sideways`);
    assert.ok(lineHeight(sel) <= 1.35, `${sel} must stay compact (line-height ${lineHeight(sel)})`);
  }
});

test('a long block collapses to a bounded height, behind a footer that is not part of the <pre>', () => {
  assert.match(rule('.mdcode.collapsed > pre'), /max-height\s*:\s*min\(/, 'a collapsed block is clamped');
  assert.match(rule('.mdcode.collapsed > pre'), /overflow\s*:\s*hidden/, 'a collapsed block shows no scrollbar');
  assert.match(rule('.mdcode > .code-more'), /cursor\s*:\s*pointer/, 'the Show all footer is a control');
});
