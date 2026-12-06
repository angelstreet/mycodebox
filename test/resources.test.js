import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createResources, parsePidStat, procName, rankFolders, rankProcs } from '../resources.js';
import { resourcesHtml } from '../public/resources-view.js';

const stat = (name, utime, stime, rssPages, start = 100) =>
  `7 (${name}) S 1 1 1 0 -1 0 0 0 0 0 ${utime} ${stime} 0 0 20 0 1 0 ${start} 1000 ${rssPages} 0`;

test('a process name with spaces and brackets is read whole', () => {
  const p = parsePidStat(stat('tmux: server (1)', 30, 12, 256));
  assert.deepEqual([p.name, p.ticks, p.rss], ['tmux: server (1)', 42, 256 * 4096]);
});

test('CPU is the share of the whole machine; a reused PID counts nothing', () => {
  const a = { total: 1000, rows: new Map([[1, { name: 'a', ticks: 10, rss: 1, start: '1' }], [2, { name: 'old', ticks: 900, rss: 9, start: '1' }]]) };
  const b = { total: 1200, rows: new Map([[1, { name: 'a', ticks: 60, rss: 1, start: '1' }], [2, { name: 'new', ticks: 950, rss: 9, start: '2' }]]) };
  const r = rankProcs(a, b);
  assert.deepEqual(r.cpu.map((x) => [x.name, x.cpu]), [['a', 25], ['new', 0]]);
  assert.equal(r.ram[0].name, 'new');
});

test('folders never contain one another: home and its parents are opened up', () => {
  const du = ['900\t/', '800\t/home', '700\t/home/u', '500\t/home/u/.local', '400\t/home/u/.local/share', '90\t/usr', '40\t/home/other'].join('\n');
  assert.deepEqual(rankFolders(du, '/home/u').map((r) => r.path), ['~/.local', '/usr', '/home/other']);
});

test('the folder scan never holds the answer, and runs once', async () => {
  let runs = 0, finish;
  const res = createResources({ home: '/home/u', sampleMs: 5, du: () => { runs++; return new Promise((r) => { finish = r; }); } });
  const first = await res.snapshot();
  assert.deepEqual([first.folders, first.scanning], [null, true]);
  assert.ok(first.ram.length > 0 && first.ram.length <= 10);
  await res.snapshot();
  finish('5\t/usr');
  await res.idle();
  const done = await res.snapshot();
  assert.deepEqual([done.folders, done.scanning, runs], [[{ path: '/usr', bytes: 5 * 1024 }], false, 1]);
});

test('the popup has three columns and escapes names', () => {
  const html = resourcesHtml({ cpu: [{ pid: 1, name: '<x>', cpu: 4.4, rss: 1, where: 'repo' }], ram: [], folders: null, scanning: true });
  assert.equal(html.match(/class="rs-col"/g).length, 3);
  assert.match(html, /&lt;x&gt;/);
  assert.match(html, /4\.4 %/);
  assert.match(html, /measuring the disk/);
});

test('an interpreter is named by its script; no other argument is shown', () => {
  assert.equal(procName('MainThread', '/usr/bin/node\0--max-old-space-size=4096\0/srv/app/server.js\0'), 'node server.js');
  assert.equal(procName('python3', 'python3\0--token=secret.py\0-c\0print(1)\0'), 'python3');
  assert.equal(procName('ffmpeg', 'ffmpeg\0-i\0a.sh\0'), 'ffmpeg');
});
