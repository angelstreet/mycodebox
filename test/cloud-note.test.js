// owner 2026-12-01: a cloud card says the picture is shrunk when it is attached, and names the Claude login that runs it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cloudPictureNote, cloudLoginText, CLOUD_PICTURE_NOTE } from '../public/cloud-note.js';

test('the size note shows for a picture sent to a cloud card, and for nothing else', () => {
  assert.equal(cloudPictureNote('cloud:zz-a', ['@/h/.ghosty/uploads/1-ab-shot.png']), CLOUD_PICTURE_NOTE);
  assert.match(CLOUD_PICTURE_NOTE, /8 KB/);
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
