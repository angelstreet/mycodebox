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
  assert.deepEqual(rankFolders(du, '/home/u').rows.map((r) => r.path), ['~/.local', '/usr', '/home/other']);
});

test('the rows beyond the top 10 are every other process, sorted the same way', () => {
  const rows = new Map([
    [1, { name: 'a', ticks: 500, rss: 400, start: '1' }], [2, { name: 'b', ticks: 400, rss: 300, start: '1' }],
    [3, { name: 'c', ticks: 50, rss: 50, start: '1' }], [4, { name: 'd', ticks: 20, rss: 20, start: '1' }],
    [5, { name: 'e', ticks: 10, rss: 10, start: '1' }],
  ]);
  const a = { total: 0, rows: new Map([...rows].map(([pid, p]) => [pid, { ...p, ticks: 0 }])) };
  const b = { total: 1000, rows };
  const r = rankProcs(a, b, 2);
  assert.deepEqual(r.cpu.map((x) => x.name), ['a', 'b']);
  assert.deepEqual(r.cpuMore.map((x) => x.name), ['c', 'd', 'e']);   // every process below the top 2, even under 1 %
  assert.deepEqual(r.ram.map((x) => x.name), ['a', 'b']);
  assert.deepEqual(r.ramMore.map((x) => x.name), ['c', 'd', 'e']);
  assert.equal(r.cpuMore[0], r.ramMore[0]);   // one shared row, enriched once
});

test('the folders beyond the top 10 are the ones still over 1 % of the disk', () => {
  const names = ['/usr', '/var', '/opt', '/srv', '/a', '/b', '/c', '/d', '/e', '/f', '/g', '/z'];
  const du = names.map((p, i) => `${p === '/z' ? 1 : 100 - i}\t${p}`).join('\n');
  const r = rankFolders(du, '/home/u', 3, 100 * 1024);   // 1 % = 1 KB, and /z is exactly 1 KB: not over
  assert.deepEqual(r.rows.map((x) => x.path), ['/usr', '/var', '/opt']);
  assert.equal(r.more.length, 8);
  assert.ok(!r.more.some((x) => x.path === '/z'));
  assert.deepEqual(rankFolders(du, '/home/u', 3, 0).more, []);
});

test('the folder scan never holds the answer, and runs once', async () => {
  let runs = 0, finish;
  const res = createResources({ home: '/home/u', sampleMs: 5, du: () => { runs++; return new Promise((r) => { finish = r; }); }, disk: async () => 100 * 1024 });
  const first = await res.snapshot();
  assert.deepEqual([first.folders, first.scanning], [null, true]);
  assert.ok(first.ram.length > 0 && first.ram.length <= 10);
  await res.snapshot();
  finish('5\t/usr');
  await res.idle();
  const done = await res.snapshot();
  assert.deepEqual([done.folders, done.scanning, runs], [[{ path: '/usr', bytes: 5 * 1024 }], false, 1]);
  assert.deepEqual(done.foldersMore, []);
});

test('the popup has three columns and escapes names', () => {
  const html = resourcesHtml({ cpu: [{ pid: 1, name: '<x>', cpu: 4.4, rss: 1, where: 'repo' }], ram: [], folders: null, scanning: true },
    Date.now(), {});
  assert.equal(html.match(/class="rs-col"/g).length, 3);
  assert.match(html, /&lt;x&gt;/);
  assert.match(html, /4\.4 %/);
  assert.match(html, /measuring the disk/);
  assert.doesNotMatch(html, /rs-more/);
});

test('the process columns say Show all and open every other process in place', () => {
  const row = (name, cpu) => ({ pid: 1, name, cpu, rss: 1, where: '' });
  const d = { cpu: [row('top', 10)], cpuMore: [row('extra', 0.2), row('tiny', 0.01)], ram: [row('top', 10)], ramMore: [row('other', 0)],
    folders: [{ path: '/usr', bytes: 5 }], foldersMore: [{ path: '/var', bytes: 2 }], scanning: false };
  const closed = resourcesHtml(d, Date.now(), {});
  assert.match(closed, /data-rs-more="cpu"[^>]*>Show all</);
  assert.match(closed, /data-rs-more="ram"[^>]*>Show all</);
  assert.match(closed, /data-rs-more="folders"[^>]*>Show 1 more over 1%</);
  assert.doesNotMatch(closed, /tiny|other|\/var/);
  const open = resourcesHtml(d, Date.now(), { cpu: true, ram: true });
  assert.match(open, /tiny/);
  assert.match(open, /other/);
  assert.match(open, /data-rs-more="cpu"[^>]*>Show less</);
  assert.match(open, /data-rs-more="ram"[^>]*>Show less</);
});

test('an interpreter is named by its script; no other argument is shown', () => {
  assert.equal(procName('MainThread', '/usr/bin/node\0--max-old-space-size=4096\0/srv/app/server.js\0'), 'node server.js');
  assert.equal(procName('python3', 'python3\0--token=secret.py\0-c\0print(1)\0'), 'python3');
  assert.equal(procName('ffmpeg', 'ffmpeg\0-i\0a.sh\0'), 'ffmpeg');
});
