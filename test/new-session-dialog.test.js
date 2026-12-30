// The New session dialog's free/paid toggle: it starts off on paid models and applies to both OpenCode and OpenRouter.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');

test('the free box reads "free" and starts unticked', () => {
  assert.match(app, /<label class="nsfree" id="nsFree"><input type="checkbox" id="nsFreeBox"> free<\/label>/);
  assert.doesNotMatch(app, /id="nsFreeBox" checked/);
  assert.match(app, /let freeOnly = false;/);
});

test('ticked keeps only free models and unticked keeps only paid models for OpenCode and OpenRouter', () => {
  assert.match(app, /\(agent === 'opencode' \|\| agent === 'openrouter'\) \? c\.models\.filter\(\(m\) => m\.endsWith\(':free'\) === freeOnly\) : c\.models/);
  assert.match(app, /id="nsModelBtn"/);
});

// The model dropdown opens downwards for every agent (owner 2026-12-03): a native <select> is not used, the browser
// opened its popup upwards, over the top bar, so the list was not in the same place from one agent to the next.
test('the model list is a dropdown that opens downwards, under the button', () => {
  assert.doesNotMatch(app, /<select class="nsmodel"/);
  assert.match(app, /class="ucombo nsmodels"><button type="button" class="nsmodel" id="nsModelBtn"[^>]*>/);
  assert.match(app, /<div class="ucpanel hidden" id="nsModelPanel" role="listbox"/);
  assert.match(css, /\.newsess \.nsmodels \.ucpanel\{[^}]*top:calc\(100% \+ 4px\)/);
  assert.doesNotMatch(css, /\.newsess \.nsmodels \.ucpanel\{[^}]*bottom:/);
  // one model per row, like the native list it replaces (owner 2026-12-03)
  assert.match(css, /\.newsess \.nsmodels \.ucpanel\{[^}]*flex-direction:column/);
});

test('new sessions show OpenRouter and do not expose a priority control', () => {
  assert.match(app, /'openrouter'/);
  const config = app.match(/openrouter: \{ models: (\[[^\n]+?\]), default:/)[1];
  const models = Function('return ' + config)();
  const allowed = JSON.parse(readFileSync(new URL('../openrouter-allowlist.json', import.meta.url))).models;
  // the dialog offers only what may be sent; the file also holds the Langfuse judge and Jev ids (owner 2026-10-27)
  assert.deepEqual(models.filter((m) => !allowed.includes(m)), []);
  assert.deepEqual(models.filter((m) => m.endsWith(':free')), ['google/gemma-4-26b-a4b-it:free', 'google/gemma-4-31b-it:free', 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free', 'nvidia/nemotron-3.5-embed-8b:free']);
  assert.doesNotMatch(app, /id="nsPrio"/);
  assert.doesNotMatch(app, /class="nsmodellabel"/);
  assert.match(app, /class="nsprojectrow"/);
  assert.match(app, /class="nsmodelrow"><div class="ucombo nsmodels">[\s\S]*?<label class="nsfree"/);
  assert.match(app, /sendJson\('\/api\/sessions', \{ name, agent, cwd, priority,/);
});

test('the cloud toggle is offered to Codex too, with its own wording', () => {
  assert.match(app, /const can = agent === 'claude' \|\| agent === 'codex';/);
  assert.match(app, /Codex Cloud/);
  assert.match(app, /if \(inCloud\(\)\) \{/);
  assert.match(app, /nsmodelrow'\)\.classList\.toggle\('nomodel', codex && on\)/);
});

test('cloud and harness ticks sit on the model row; an unticked harness sends harness:false for every agent but bash', () => {
  const row = app.match(/<div class="nsmodelrow">[\s\S]*?<div class="nsprojectrow">/)[0];
  assert.match(row, /id="nsCloud"/);
  assert.match(row, /id="nsHarness"[^>]*><input type="checkbox" id="nsHarnessBox">harness<\/label>/);
  const proj = app.match(/<div class="nsprojectrow">[\s\S]*?<div class="nsprompt"/)[0];
  assert.doesNotMatch(proj, /nsCloud|nsHarness/);
  assert.match(app, /let harness = true;/);
  assert.match(app, /\.\.\.\(agent !== 'bash' && !harness \? \{ harness: false \} : \{\}\)/);
  assert.match(app, /#nsHarness'\)\.classList\.toggle\('hidden', agent === 'bash' \|\| on\)/);
});

test('a cloud session left unnamed is named from its prompt like a local one; its card reads cloud:<name>', () => {
  // the same name helper feeds both starts (prompt name, else the project); the cloud branch passes it as the label
  assert.match(app, /const nameFromPrompt = async \(\) => \{\n\s+const j = prompt \? await sendJson\('\/api\/new-session\/name', \{ prompt \}\)\.then\(jsonOrNull\)\.catch\(\(\) => null\) : null;\n\s+return safeName\(j\?\.name \|\| ''\) \|\| safeName\(baseName\(cwd\)\) \|\| agent;/);
  const cloud = app.match(/if \(inCloud\(\)\) \{[\s\S]*?return;\n\s+\}/)[0];
  assert.match(cloud, /if \(!name\) \{\n\s+go\.textContent = 'naming…';\n\s+const takenCloud = \(n\) => Object\.keys\(state\.status\)\.some\(\(k\) => k === `cloud:\$\{n\}`\);\n\s+name = unique\(await nameFromPrompt\(\), takenCloud\);/);
  assert.match(cloud, /sendJson\('\/api\/cloud-sessions', \{ agent, cwd, .*?prompt, label: name \}\)/);
  const local = app.slice(app.indexOf('if (inCloud()) {'));
  assert.match(local, /if \(!name\) \{\s*\/\/ left empty: a prompt names it[\s\S]*?const b = await nameFromPrompt\(\);\n\s+name = unique\(b, taken\);/);
});
