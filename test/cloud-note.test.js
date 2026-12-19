// owner 2026-12-01: a cloud card says the picture is shrunk when it is attached, and names the Claude login that runs it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cloudPictureNote, cloudLoginText, CLOUD_PICTURE_NOTE, cpuOverload, startsInCloud, cpuCloudNote } from '../public/cloud-note.js';

test('the size note shows for a picture sent to a cloud card, and for nothing else', () => {
  assert.equal(cloudPictureNote('cloud:zz-a', ['@/h/.ghosty/uploads/1-ab-shot.png']), CLOUD_PICTURE_NOTE);
  assert.match(CLOUD_PICTURE_NOTE, /18 KB/);
  assert.equal(cloudPictureNote('cloud:zz-a', ['@/h/.ghosty/uploads/1-ab-notes.md']), '');
  assert.equal(cloudPictureNote('manager', ['@/h/.ghosty/uploads/1-ab-shot.png']), '');
  assert.equal(cloudPictureNote('', ['@/x.jpg']), '');
  assert.equal(cloudPictureNote('cloud:zz-a', []), '');
});
test('the login text names the account of a cloud card, and is empty for any other card', () => {
  assert.equal(cloudLoginText({ cloud: { account: 'team2' } }), 'login team2');
  assert.equal(cloudLoginText({}), '');
  assert.equal(cloudLoginText(undefined), '');
});

test('over 70 % CPU a new Claude or Codex session starts in the cloud without the tick (owner 2026-12-16)', () => {
  assert.equal(cpuOverload(70), false);
  assert.equal(cpuOverload(70.1), true);
  for (const none of [null, undefined, NaN]) assert.equal(cpuOverload(none), false);
  for (const agent of ['claude', 'codex']) {
    assert.equal(startsInCloud({ agent, cloud: false, busy: true, touched: false }), true);
    assert.equal(startsInCloud({ agent, cloud: false, busy: true, touched: true }), false);   // unticked by hand
    assert.equal(startsInCloud({ agent, cloud: false, busy: false, touched: false }), false);
    assert.equal(startsInCloud({ agent, cloud: true, busy: false, touched: false }), true);
  }
  assert.equal(startsInCloud({ agent: 'minimax', cloud: true, busy: true, touched: false }), false);   // no cloud for it
  assert.match(cpuCloudNote(83.6), /84%/);
  assert.equal(cpuCloudNote(93), 'Codebox CPU 93%: cloud by default, untick to run here.');   // one short sentence (owner 2026-12-19)
});
test('the New session window follows the CPU, and the automatic tick never becomes the saved choice', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /state\.cpuPct = h\?\.cpu\?\.pct \?\? null;\n\s*state\.newCloudSync\?\.\(\);/);
  assert.match(app, /if \(inCloud\(\)\) \{/);
  assert.doesNotMatch(app, /\bcloud = (true|inCloud\(\))/);
  // an untick under high CPU is kept in the draft, so a reopened window does not tick cloud again (owner 2026-12-19)
  assert.match(app, /cloudTouched = draft\.cloudTouched === true;/);
  assert.match(app, /lsSet\(LS_NEW_DRAFT, JSON\.stringify\(\{[^}]*\bcloudTouched\b/);
});
