// Bug 1792614614185-0c230c: on a phone the reader forced horizontal scrolling —
// 'i should be able to read without scrolling horizontal'. The reader's code
// block was `white-space:pre; overflow-x:auto`, so any reply with a fenced code
// block, a long inline `code` span, or a wide table pushed the text sideways and
// the owner had to swipe the paragraph to read the end of a line.
//
// Owner 2026-12-09 widened the rule: code respects the container's width at every
// width, not only on a phone. These are static CSS assertions on public/style.css.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const css = readFileSync(path.join(here, '..', 'public', 'style.css'), 'utf8');

// Grab every @media (max-width: 720px) block body.
const phoneBlocks = [...css.matchAll(/@media\s*\(max-width:\s*720px\)\s*\{([\s\S]*?)\n\}/g)].map((m) => m[1]);
const phoneCss = phoneBlocks.join('\n');
assert.ok(phoneBlocks.length, 'the phone media query must exist');

test('a reader code block wraps inside the card at every width (owner 2026-12-09)', () => {
  const base = css.match(/^\.reader pre\{([\s\S]*?)\}/m);
  assert.ok(base, 'the base .reader pre rule must still exist');
  assert.match(base[1], /white-space:\s*pre-wrap/i, 'code block must wrap, never scroll sideways');
  assert.match(base[1], /overflow-wrap:\s*(anywhere|break-word)/i, 'long tokens must break, not overflow');
  assert.match(base[1], /overflow-x:\s*hidden/i, 'no horizontal scrollbar');
});

test('on a phone inline code breaks long paths instead of widening the column', () => {
  const rules = phoneCss.match(/\.reader\s+code[^{]*\{[^}]*\}/gi) || [];
  assert.ok(rules.length, 'a .reader code override for phones must exist');
  assert.match(rules.join(' '), /overflow-wrap:\s*(anywhere|break-word)/i);
});