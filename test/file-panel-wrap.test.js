// Owner 2026-12-04: a markdown file read in the file panel must stay inside the panel —
// no text running off the right edge with a sideways scrollbar. A markdown file shown as
// code (a line was asked for) wraps; a real code file keeps its horizontal scroll, where
// the line layout matters. These are static assertions on public/style.css and the
// class fileBodyHtml emits, so the intent survives the next CSS edit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fileBodyHtml } from '../public/file-panel.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const css = readFileSync(path.join(here, '..', 'public', 'style.css'), 'utf8');
const rule = (sel) => (css.match(new RegExp(`(^|\\n)${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`)) || [])[2] || '';

test('a markdown file shown as code wraps its lines inside the file panel', () => {
  const r = rule('.fv-mdcode .fv-row');
  assert.match(r, /white-space:\s*pre-wrap/, 'the wrapped row must keep its spacing and wrap');
  assert.match(r, /overflow-wrap:\s*(anywhere|break-word)/, 'a long path or word must break, not overflow');
  assert.match(rule('.fv-mdcode'), /min-width:\s*0/, 'the wrapper must not grow to max-content');
});

test('a real code file keeps its horizontal scroll', () => {
  const r = rule('.fv-row');
  assert.match(r, /white-space:\s*pre\b/, 'code rows keep pre');
  assert.match(rule('.fv-code'), /min-width:\s*max-content/, 'code keeps its scroll width');
});

test('a rendered markdown table in the panel fits its column instead of scrolling sideways', () => {
  assert.match(rule('.fv-md'), /overflow-wrap:\s*(anywhere|break-word)/);
  assert.match(rule('.fv-md .mdt'), /overflow-x:\s*hidden/);
  assert.match(rule('.fv-md .mdt table'), /table-layout:\s*fixed/);
});

test('fileBodyHtml marks a markdown-with-line body, never a code file body', () => {
  assert.match(fileBodyHtml({ name: 'a.md', text: '# T', size: 3 }, 1), /class="fv-code fv-mdcode"/);
  assert.match(fileBodyHtml({ name: 'a.js', text: 'a\nb', size: 3 }, 1), /class="fv-code"/);
  assert.doesNotMatch(fileBodyHtml({ name: 'a.js', text: 'a\nb', size: 3 }, 1), /fv-mdcode/);
});

test('the file panel uses the session font family, size and background', () => {
  assert.match(rule('.fv-panel'), /font-family:\s*'JetBrains Mono',\s*monospace/, 'the terminal family, not the page fallback list');
  assert.match(rule('.fv-panel'), /background:\s*var\(--bg-term\)/, 'the terminal background');
  assert.match(rule('.fv-code'), /font-family:\s*'JetBrains Mono',\s*monospace/);
  assert.match(rule('.fv-code'), /font-size:\s*calc\(var\(--tf,\s*12\)\s*\*\s*1px\)/, 'code text follows S / M / L exactly');
  assert.match(rule('.fv-md'), /font-size:\s*calc\(var\(--tf,\s*12\)\s*\*\s*1px\)/, 'rendered markdown follows S / M / L exactly');
});

test('a full-screen file panel centres the markdown on a wider column', () => {
  for (const sel of ['.fv-panel.full .fv-md', '.fv-panel.fv-standalone .fv-md']) {
    const r = rule(sel);
    assert.match(r, /max-width:\s*var\(--measure\)/, `${sel} uses the shared reading measure`);
    assert.match(r, /margin-inline:\s*auto/, `${sel} is centred`);
  }
});
