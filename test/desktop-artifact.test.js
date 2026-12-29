import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from './helpers-tmp.js';
import { versionOfDmg, semverCmp, pickDmg, parseRuns, newestSuccess, shouldDownload, runSync, syncEnabled, startDesktopArtifactSync, newestBuild, DMG_RE, TARGETS } from '../desktop-artifact.js';

// Owner 2026-12-13, approved suggestion 2 of navskel-html-links-new-tab: the desktop CI build must keep the
// update link on the newest .dmg, never on an old file. The runner cannot reach this tailnet-only server, so
// the server pulls the newest successful artifact (desktop-artifact.js).

const RUN = (databaseId, headSha = 'a'.repeat(40), status = 'completed', conclusion = 'success') => ({ databaseId, headSha, conclusion, status });
const state = () => tmp('desktop-artifact-');

// A stand-in for `gh`: the list returns `runs`, the download writes `files` into the --dir it was given.
function fakeGh({ runs = [], files = { 'mycodebox-0.1.3-universal.dmg': 'dmg' }, failList = null } = {}) {
  const calls = [];
  const call = async (args) => {
    calls.push(args.join(' '));
    if (args[0] === 'run' && args[1] === 'list') {
      if (failList) throw new Error(failList);
      return JSON.stringify(runs);
    }
    if (args[0] === 'run' && args[1] === 'download') {
      const dir = args[args.indexOf('--dir') + 1];
      for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
      return '';
    }
    throw new Error(`unexpected gh call: ${args.join(' ')}`);
  };
  return { call, calls };
}

test('a .dmg name carries its version; anything else does not', () => {
  assert.equal(versionOfDmg('mycodebox-0.1.3-universal.dmg'), '0.1.3');
  assert.equal(versionOfDmg('mycodebox-0.1.3-universal.dmg.blockmap'), null);
  assert.equal(versionOfDmg('notes.txt'), null);
  assert.equal(versionOfDmg(''), null);
  assert.equal(DMG_RE.test('../mycodebox-0.1.3-universal.dmg'), false);
});

test('the newest .dmg wins when an artifact carries more than one; none means null', () => {
  assert.equal(pickDmg(['mycodebox-0.1.2-universal.dmg', 'mycodebox-0.1.10-universal.dmg']), 'mycodebox-0.1.10-universal.dmg');
  assert.equal(pickDmg(['latest-mac.yml', 'mycodebox-0.1.3-universal.dmg']), 'mycodebox-0.1.3-universal.dmg');
  assert.equal(pickDmg([]), null);
  assert.equal(pickDmg(['mycodebox-0.1.3.dmg']), null);
});

test('versions compare number by number', () => {
  assert.equal(semverCmp('0.1.3', '0.1.2'), 1);
  assert.equal(semverCmp('0.1.10', '0.1.9'), 1);
  assert.equal(semverCmp('0.1.3', '0.1.3'), 0);
  assert.equal(semverCmp('0.1.2', '0.1.3'), -1);
});

test('the newest build on disk is served whatever desktop/package.json says', (t) => {
  const dir = state(t);
  mkdirSync(join(dir, 'desktop'), { recursive: true });
  writeFileSync(join(dir, 'desktop', 'mycodebox-0.1.4-universal.dmg'), 'dmg');
  writeFileSync(join(dir, 'desktop', 'mycodebox-0.1.10-universal.dmg'), 'dmg');
  writeFileSync(join(dir, 'desktop', 'other.dmg'), 'x');
  assert.deepEqual(newestBuild(join(dir, 'desktop'), DMG_RE), { file: 'mycodebox-0.1.10-universal.dmg', version: '0.1.10' });
  const WIN = /^mycodebox-(\d+\.\d+\.\d+)-setup\.exe$/;
  assert.equal(newestBuild(join(dir, 'desktop'), WIN), null);
  writeFileSync(join(dir, 'desktop', 'mycodebox-0.1.4-setup.exe'), 'exe');
  assert.deepEqual(newestBuild(join(dir, 'desktop'), WIN), { file: 'mycodebox-0.1.4-setup.exe', version: '0.1.4' });
  assert.equal(newestBuild(join(dir, 'missing'), DMG_RE), null);
});

test('a run is downloaded only when it is a real id that is not the installed one', () => {
  assert.equal(shouldDownload({}, RUN(7)), true);
  assert.equal(shouldDownload({ runId: '7' }, RUN(7)), false);
  assert.equal(shouldDownload({ runId: '6' }, RUN(7)), true);
  assert.equal(shouldDownload({}, {}), false);
  assert.equal(shouldDownload({ runId: '7' }, RUN(7), false), true);   // the installed .dmg was deleted: fetch it again
  assert.equal(shouldDownload({}, null), false);
  assert.deepEqual(parseRuns('[{"databaseId":1}]'), [{ databaseId: 1 }]);
  assert.deepEqual(parseRuns('not json'), []);
  assert.deepEqual(parseRuns(''), []);
});

test('the newest successful run wins; a queued, running or failed one is not picked', () => {
  assert.equal(newestSuccess([]), null);
  assert.equal(newestSuccess([RUN(3, 'a', 'queued'), RUN(2, 'b', 'completed', 'failure'), RUN(1)]).databaseId, 1);
  assert.equal(newestSuccess([RUN(3, 'a', 'in_progress'), RUN(2)]).databaseId, 2);
  assert.equal(newestSuccess([{ databaseId: 9, conclusion: 'success' }]).databaseId, 9);   // no status field: completed
});

test('no successful run yet: nothing changes', async (t) => {
  const dir = state(t);
  const { call } = fakeGh({ runs: [] });
  const r = await runSync({ stateDir: dir, call, minBytes: 0 });
  assert.deepEqual(r, { state: 'none' });
  assert.equal(existsSync(join(dir, 'desktop')), false);
});

test('the newest build lands in <state>/desktop and replaces the older ones', async (t) => {
  const dir = state(t);
  mkdirSync(join(dir, 'desktop'), { recursive: true });
  writeFileSync(join(dir, 'desktop', 'mycodebox-0.1.2-universal.dmg'), 'old');
  writeFileSync(join(dir, 'desktop', 'keep-me.txt'), 'not a build');
  const { call, calls } = fakeGh({ runs: [RUN(47139202410)] });
  const r = await runSync({ stateDir: dir, call, minBytes: 0, now: () => 1234 });
  assert.equal(r.state, 'synced');
  assert.equal(r.version, '0.1.3');
  assert.equal(r.runId, '47139202410');
  assert.equal(r.at, 1234);
  assert.deepEqual(readdirSync(join(dir, 'desktop')).sort(), ['keep-me.txt', 'mycodebox-0.1.3-universal.dmg', 'synced.json']);
  assert.equal(readFileSync(join(dir, 'desktop', 'mycodebox-0.1.3-universal.dmg'), 'utf8'), 'dmg');
  const marker = JSON.parse(readFileSync(join(dir, 'desktop', 'synced.json'), 'utf8'));
  assert.equal(marker.runId, '47139202410');
  assert.equal(marker.file, 'mycodebox-0.1.3-universal.dmg');
  assert.deepEqual(calls.map((c) => c.split(' ').slice(0, 2).join(' ')), ['run list', 'run download']);
  assert.equal(calls.filter((c) => c.startsWith('run download')).length, 1);
});

test('the same run is not downloaded twice; a newer run is', async (t) => {
  const dir = state(t);
  const first = fakeGh({ runs: [RUN(100)] });
  assert.equal((await runSync({ stateDir: dir, call: first.call, minBytes: 0 })).state, 'synced');
  const again = fakeGh({ runs: [RUN(100)] });
  assert.deepEqual(await runSync({ stateDir: dir, call: again.call, minBytes: 0 }), { state: 'current', runId: '100' });
  assert.deepEqual(again.calls.filter((c) => c.startsWith('run download')), []);
  const newer = fakeGh({ runs: [RUN(101)], files: { 'mycodebox-0.1.4-universal.dmg': 'new' } });
  assert.equal((await runSync({ stateDir: dir, call: newer.call, minBytes: 0 })).version, '0.1.4');
  assert.deepEqual(readdirSync(join(dir, 'desktop')).filter((f) => f.endsWith('.dmg')), ['mycodebox-0.1.4-universal.dmg']);
});

test('a deleted .dmg is downloaded again though the marker names the same run', async (t) => {
  const dir = state(t);
  const first = fakeGh({ runs: [RUN(100)] });
  const r = await runSync({ stateDir: dir, call: first.call, minBytes: 0 });
  rmSync(join(dir, 'desktop', r.file || readdirSync(join(dir, 'desktop')).find((f) => f.endsWith('.dmg'))));
  const again = fakeGh({ runs: [RUN(100)] });
  assert.equal((await runSync({ stateDir: dir, call: again.call, minBytes: 0 })).state, 'synced');
  assert.equal(readdirSync(join(dir, 'desktop')).filter((f) => f.endsWith('.dmg')).length, 1);
});

test('a bad artifact never replaces the build already installed', async (t) => {
  const dir = state(t);
  mkdirSync(join(dir, 'desktop'), { recursive: true });
  writeFileSync(join(dir, 'desktop', 'mycodebox-0.1.2-universal.dmg'), 'good');
  for (const [files, minBytes, why] of [
    [{ 'mycodebox-0.1.3.dmg': 'x' }, 0, 'wrong name'],
    [{ 'mycodebox-0.1.3-universal.dmg': 'tiny' }, 1024 * 1024, 'truncated'],
    [{}, 0, 'empty artifact'],
  ]) {
    const { call } = fakeGh({ runs: [RUN(200)], files });
    const r = await runSync({ stateDir: dir, call, minBytes });
    assert.equal(r.state, 'error', why);
    assert.deepEqual(readdirSync(join(dir, 'desktop')).filter((f) => f.endsWith('.dmg')), ['mycodebox-0.1.2-universal.dmg'], why);
    assert.equal(existsSync(join(dir, 'desktop', 'synced.json')), false, why);
  }
});

test('a gh failure is reported and changes nothing', async (t) => {
  const dir = state(t);
  const { call } = fakeGh({ failList: 'gh: not logged in' });
  const r = await runSync({ stateDir: dir, call, minBytes: 0 });
  assert.equal(r.state, 'error');
  assert.match(r.error, /not logged in/);
});

test('the pull is off on a server with its own state dir unless asked, off when set off', () => {
  assert.equal(syncEnabled({}), true);                                   // the live service
  assert.equal(syncEnabled({ GHOSTY_STATE_DIR: '/tmp/x' }), false);      // a test / alternate server
  assert.equal(syncEnabled({ GHOSTY_STATE_DIR: '/tmp/x', GHOSTY_DESKTOP_SYNC: 'on' }), true);
  assert.equal(syncEnabled({ GHOSTY_DESKTOP_SYNC: 'off' }), false);
  assert.equal(startDesktopArtifactSync({ stateDir: '/tmp/x', env: { GHOSTY_STATE_DIR: '/tmp/x' } }), null);
});

// Owner 2026-12-19: the Windows installer and the Linux AppImage are pulled the same way, each with its own marker.
test('the Windows and Linux builds land beside the .dmg, each from its own artifact and marker', async (t) => {
  const dir = state(t);
  const win = fakeGh({ runs: [RUN(200)], files: { 'mycodebox-0.1.3-setup.exe': 'exe' } });
  const r = await runSync({ stateDir: dir, call: win.call, minBytes: 0, target: 'windows' });
  assert.equal(r.state, 'synced');
  assert.match(win.calls.join('\n'), /--workflow desktop-win-linux\.yml/);
  assert.match(win.calls.join('\n'), /--name mycodebox-desktop-win /);
  const lin = fakeGh({ runs: [RUN(200)], files: { 'mycodebox-0.1.3.AppImage': 'app' } });
  assert.equal((await runSync({ stateDir: dir, call: lin.call, minBytes: 0, target: 'linux' })).state, 'synced');
  assert.deepEqual(readdirSync(join(dir, 'desktop')).sort(), ['mycodebox-0.1.3-setup.exe', 'mycodebox-0.1.3.AppImage', 'synced-linux.json', 'synced-windows.json']);
  assert.equal((await runSync({ stateDir: dir, call: fakeGh({ runs: [RUN(200)] }).call, minBytes: 0, target: 'windows' })).state, 'current');
  assert.equal(Object.keys(TARGETS).join(','), 'mac,windows,linux');
});
