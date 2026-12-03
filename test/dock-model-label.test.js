import test from 'node:test';
import assert from 'node:assert/strict';
import { footerInfo } from '../api-extras.js';
import { createSessionMeta } from '../session-meta.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('a file path in the pane is not read as a model', () => {
  assert.equal(footerInfo(['Update(public/app.js)', 'public/app.js · high']).model, null);
  assert.equal(footerInfo(['z-ai/glm-4.6']).model, 'z-ai/glm-4.6');
});

test('the model chosen at creation is stored per session', () => {
  const m = createSessionMeta({ file: join(mkdtempSync(join(tmpdir(), 'sm-')), 'meta.json') });
  assert.equal(m.startModel('a'), null);
  m.setStartModel('a', 'opus');
  assert.equal(m.startModel('a'), 'opus');
});
