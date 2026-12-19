// The pane transcript keeps a box-drawn table's border lines (owner 2026-12-19): the reader's boxTable needs them to tell rows apart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
const body = src.slice(src.indexOf('function transcriptOf'), src.indexOf('// effort of a Claude session'));
const make = new Function('RULE_LINE', 'CHROME_LINE', 'NOISE_LINE', 'TOOL_LINE_RE', 'BULLET_RE', 'codexMenuStart', 'menuBlock',
  `${body}\nreturn transcriptOf;`);
const transcriptOf = make(/^\s*[─━]{4,}/, /^[\s─━│┃╭╮╰╯┌┐└┘├┤┬┴┼═║>❯›$#%·•\-_=]*$/, /^$a/, /^\s*[⏺●•]\s+[A-Za-z_][\w.:-]*\(/, /^(\s*)[⏺●•]\s+/, () => -1, () => '');

test('box table borders and wrapped fragments survive the chrome filter', () => {
  const lines = ['● hi', '┌────┬────┐', '│ a  │ b  │', '├────┼────┤', '│ c  │ d  │', '│', '└────┴────┘', '', 'after'];
  const out = transcriptOf(lines, lines.length);
  for (const l of lines.slice(1, 7)) assert.ok(out.includes(l), l);
  assert.ok(out.endsWith('after'));
});
