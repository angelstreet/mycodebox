import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { DEFAULT_CONTEXT_WINDOW, contextWindowConfig, readContextWindow, setContextWindow, createMinimaxConfig } from '../minimax-config.js';

const CONFIG = `logLevel: info
defaultModel: minimax/MiniMax-M3.1-Flash
provider:
  minimax:
    models:
      MiniMax-M3:
        limit:
          context: 512000
defaultModelContextWindow: 512000
defaultModelVariant: thinking
`;

test('pure: the window the config asks for, and the one the manager.json setting means', () => {
  assert.equal(readContextWindow(CONFIG), 512000);
  assert.equal(readContextWindow('defaultModelContextWindow: 200000\n'), 200000);
  assert.equal(readContextWindow('nothing here\n'), null);
  assert.equal(readContextWindow('  defaultModelContextWindow: 200000\n'), null, 'a nested key is not the top-level one');

  assert.equal(contextWindowConfig(undefined), DEFAULT_CONTEXT_WINDOW, 'the feature is on unless the owner turns it off');
  assert.equal(contextWindowConfig(200000), 200000);
  assert.equal(contextWindowConfig('300000'), 300000);
  assert.equal(contextWindowConfig(0), null);
  assert.equal(contextWindowConfig('off'), null);
  assert.equal(contextWindowConfig(false), null);
  assert.equal(contextWindowConfig(10), 64000, 'below the minimum it is clamped up');
  assert.equal(contextWindowConfig(9e6), 1000000, 'above the maximum it is clamped down');
  assert.equal(contextWindowConfig('nonsense'), DEFAULT_CONTEXT_WINDOW);
});

test('pure: setting the window keeps the rest of the file and changes one line', () => {
  const { text, changed } = setContextWindow(CONFIG, 200000);
  assert.equal(changed, true);
  assert.equal(readContextWindow(text), 200000);
  assert.equal((text.match(/defaultModelContextWindow:/g) || []).length, 1);
  assert.match(text, /defaultModel: minimax\/MiniMax-M3\.1-Flash/);
  assert.match(text, /context: 512000/, 'the nested model limit is untouched');
  assert.match(text, /defaultModelVariant: thinking/);
  assert.equal(setContextWindow(text, 200000).changed, false, 'setting the same window is not a change');
});

test('pure: a config without the key gets one, and the file keeps its trailing newline', () => {
  const src = 'logLevel: info\ndefaultModel: minimax/MiniMax-M3\n';
  const { text, changed } = setContextWindow(src, 200000);
  assert.equal(changed, true);
  assert.equal(readContextWindow(text), 200000);
  assert.ok(text.endsWith('\n'));
  assert.match(text, /logLevel: info/);
});

test('the module writes the window to the runtime config and writes nothing when it is right', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mmcfg-'));
  const file = join(dir, 'config.yaml');
  writeFileSync(file, CONFIG);
  const cfg = createMinimaxConfig({ file, value: () => 200000 });
  const first = await cfg.ensure();
  assert.equal(first.ok, true); assert.equal(first.changed, true); assert.equal(first.window, 200000);
  assert.equal(readContextWindow(readFileSync(file, 'utf8')), 200000);
  const second = await cfg.ensure();
  assert.equal(second.changed, false, 'a second run writes nothing');
  const off = createMinimaxConfig({ file, value: () => null });
  const third = await off.ensure();
  assert.equal(third.skipped, 'off');
  assert.equal(readContextWindow(readFileSync(file, 'utf8')), 200000, 'off leaves the file alone');
});

test('a missing config file is reported, not thrown', async () => {
  const cfg = createMinimaxConfig({ file: join(mkdtempSync(join(tmpdir(), 'mmcfg-')), 'nope.yaml'), value: () => 200000 });
  const r = await cfg.ensure();
  assert.equal(r.ok, false); assert.match(r.error, /cannot read/);
});
