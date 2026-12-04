import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTmp } from '../scripts/tmp-mark.js';
import { harnessDocs, HARNESS_FILES, HARNESS_ID } from '../harness.js';
import { buildBrain } from '../brain.js';
import { indexMap, KIND_ORDER, KIND_LABEL, HOW_LABEL } from '../public/map-view.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// A checkout with the three harness documents, and one that is missing one of them.
function fixture(withStatusTable = true) {
  const dir = makeTmp('harness-');
  const put = (rel, text) => { const f = join(dir, rel); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); };
  put('AGENTS.md', '# rules\n');
  put('docs/CONTRACT.md', '# contract\n');
  if (withStatusTable) put('docs/STATUS-TABLE.md', '# status words\n');
  return dir;
}

test('the harness lists the three documents, in reading order', async () => {
  const dir = fixture();
  try {
    const read = async (f) => (await import('node:fs/promises')).readFile(f, 'utf8');
    const docs = await harnessDocs(dir, read);
    assert.deepEqual(docs.map((d) => d.name), ['AGENTS.md', 'STATUS-TABLE.md', 'CONTRACT.md']);
    assert.equal(docs[0].text, '# rules\n');
    assert.equal(docs[2].rel, 'docs/CONTRACT.md');
    assert.deepEqual(HARNESS_FILES.map((f) => f.name), ['AGENTS.md', 'STATUS-TABLE.md', 'CONTRACT.md']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a document the checkout does not have is skipped, not an error', async () => {
  const dir = fixture(false);
  try {
    const read = async (f) => (await import('node:fs/promises')).readFile(f, 'utf8');
    const docs = await harnessDocs(dir, read);
    assert.deepEqual(docs.map((d) => d.name), ['AGENTS.md', 'CONTRACT.md']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the map holds the harness as a node that governs its documents and the checkout', () => {
  const b = buildBrain({ root: ROOT });
  const h = b.nodes.find((n) => n.id === HARNESS_ID);
  assert.ok(h, 'the harness is a node');
  assert.equal(h.kind, 'harness');
  assert.equal(h.layer, 'harness');
  const governs = b.links.filter((l) => l.s === HARNESS_ID && l.how === 'governs').map((l) => l.t);
  assert.ok(governs.includes('AGENTS.md'));
  assert.ok(governs.includes('docs/CONTRACT.md'));
  assert.ok(governs.includes('docs/STATUS-TABLE.md'));
  assert.ok(governs.includes('mycodebox'), 'it governs the checkout itself');
});

test('the view shows the harness as a column and says what governs means', () => {
  assert.ok(KIND_ORDER[0] === 'harness', 'the harness comes first');
  assert.equal(KIND_LABEL.harness, 'Harness');
  assert.equal(HOW_LABEL.governs, 'governs');
});

test('the harness documents get their own area, so the matrix shows them together', () => {
  const b = buildBrain({ root: ROOT });
  const ix = indexMap(b);
  const row = ix.areas.find((a) => a.name === 'The harness');
  assert.ok(row, 'the ownership table claims the harness documents');
  assert.ok(row.nodes.some((n) => n.id === 'AGENTS.md'));
  assert.ok(row.nodes.some((n) => n.id === 'docs/CONTRACT.md'));
});
