import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { DEFAULT_CONTEXT_WINDOW, contextWindowConfig, readContextWindow, setContextWindow, createMinimaxConfig, offeredWindows, removeContextWindow } from '../minimax-config.js';
import { tmp } from './helpers-tmp.js';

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
  const dir = tmp('mmcfg-');
  const file = join(dir, 'config.yaml');
  writeFileSync(file, CONFIG.replace('defaultModel: minimax/MiniMax-M3.1-Flash', 'defaultModel: minimax/MiniMax-M3').replace('          context: 512000', '          context: 512000\n        contextWindowOptions:\n          - 200000\n          - 512000'));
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
  const cfg = createMinimaxConfig({ file: join(tmp('mmcfg-'), 'nope.yaml'), value: () => 200000 });
  const r = await cfg.ensure();
  assert.equal(r.ok, false); assert.match(r.error, /cannot read/);
});

// The real catalog shape (2026-12-09): M3 / Flash offer 512k and 1M, M4 400k and 1M; 200k is refused ("Invalid model context_limit").
const REAL = `logLevel: info
defaultModel: minimax/MiniMax-M3.1-Flash
provider:
  minimax:
    models:
      MiniMax-M3:
        limit:
          context: 512000
          output: 128000
        contextWindowOptions:
          - 512000
          - 1000000
      MiniMax-M3.1-Flash:
        limit:
          context: 512000
          output: 128000
        contextWindowOptions:
          - 512000
          - 1000000
        contextWindowOptionHints:
          '1000000': higher_usage
      MiniMax-M4:
        limit:
          context: 400000
        contextWindowOptions:
          - 400000
          - 1000000
    model_order:
      - MiniMax-M4
permissionMode: bypassPermissions
defaultModelContextWindow: 200000
defaultModelVariant: thinking
`;

test('pure: the windows the default model offers', () => {
  assert.deepEqual(offeredWindows(REAL), [512000, 1000000]);
  assert.deepEqual(offeredWindows(REAL.replace('defaultModel: minimax/MiniMax-M3.1-Flash', 'defaultModel: minimax/MiniMax-M4')), [400000, 1000000]);
  assert.deepEqual(offeredWindows(CONFIG.replace('MiniMax-M3.1-Flash', 'MiniMax-M3')), [512000], 'no options list: the model limit');
  assert.equal(offeredWindows(CONFIG), null, 'the default model is not in the catalog');
  assert.equal(offeredWindows('logLevel: info\n'), null);
  const { text, changed } = removeContextWindow(REAL);
  assert.equal(changed, true); assert.equal(readContextWindow(text), null);
  assert.match(text, /defaultModelVariant: thinking/); assert.match(text, /context: 400000/);
});

test('a window the model does not offer is never written, and a stale one is taken out (mcode refused every run, 2026-12-04..09)', async () => {
  const dir = tmp('mmcfg-');
  const file = join(dir, 'config.yaml');
  writeFileSync(file, REAL);
  const r = await createMinimaxConfig({ file, value: () => 200000 }).ensure();
  assert.equal(r.ok, true); assert.equal(r.changed, true); assert.equal(r.removed, 200000); assert.equal(r.skipped, 'not offered');
  assert.deepEqual(r.offered, [512000, 1000000]);
  const after = readFileSync(file, 'utf8');
  assert.equal(readContextWindow(after), null);
  assert.equal(after, REAL.replace('defaultModelContextWindow: 200000\n', ''), 'only that line changed');
  const again = await createMinimaxConfig({ file, value: () => 200000 }).ensure();
  assert.equal(again.changed, false, 'nothing to remove the second time');

  const noCat = join(dir, 'nocat.yaml');
  writeFileSync(noCat, CONFIG);
  const u = await createMinimaxConfig({ file: noCat, value: () => 200000 }).ensure();
  assert.equal(u.skipped, 'catalog unknown'); assert.equal(u.changed, false);
  assert.equal(readFileSync(noCat, 'utf8'), CONFIG, 'an unreadable catalog: the file is left alone');

  writeFileSync(file, REAL.replace('defaultModelContextWindow: 200000', 'defaultModelContextWindow: 1000000'));
  const ok = await createMinimaxConfig({ file, value: () => 200000 }).ensure();
  assert.equal(ok.changed, false, 'an offered window set by the owner is kept');
});
