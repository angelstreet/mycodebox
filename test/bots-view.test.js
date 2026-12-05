// public/bots-view.js pure builders: list groups, dots, unread badges, thread chips, messages (escaped), tool toggles (T30e).
import test from 'node:test';
import assert from 'node:assert/strict';
import * as V from '../public/bots-view.js';

const bots = [
  { id: 'ops', label: 'Ops <b>', type: 'hermes', status: 'done', unread: 2, project: 'mycodebox' },
  { id: 'idle', label: 'Quiet', type: 'hermes', status: 'idle', unread: 0 },
  { id: 'oc', label: 'OpenClaw', type: 'remote-cli', status: 'idle', unread: 5, disabled: true, reason: 'remote-cli bots are not built in the Bots tab yet' },
];

test('list: Hermes and Linked groups, dot per status, unread badge, escaped labels, disabled rows', () => {
  const h = V.listHtml(bots, 'ops');
  assert.match(h, /Hermes<\/div>.*data-bot="ops".*data-bot="idle".*Linked<\/div>.*data-bot="oc"/s);
  assert.doesNotMatch(h, /Native<\/div>/);
  assert.match(h, /bt-row on" data-bot="ops"/);
  assert.match(h, /dot done/); assert.match(h, /bt-badge">2</);
  assert.match(h, /Ops &lt;b&gt;/); assert.doesNotMatch(h, /Ops <b>/);
  assert.match(h, /bt-row off" data-bot="oc"/);
  assert.match(h, /\+ New Hermes bot/);
  assert.match(V.listHtml([], null), /No Hermes bot yet/);
  assert.match(V.listHtml([], null, { newOpen: true, creating: true }), /Creating…/);
  assert.equal(V.totalUnread(bots), 2);
});

test('done transitions, thread chips, messages, tools', () => {
  assert.deepEqual(V.newlyFinished([{ id: 'ops', status: 'working' }, { id: 'q', status: 'done' }], [{ id: 'ops', status: 'done' }, { id: 'q', status: 'done' }, { id: 'n', status: 'done' }]).map((b) => b.id), ['ops']);
  const th = V.threadsHtml([{ id: 'a', title: 'Disk' }, { id: 'b', title: 'Report' }], 'b');
  assert.match(th, /bt-th" data-thread="a"/); assert.match(th, /bt-th on" data-thread="b"/); assert.match(th, /data-thread="">\+ New thread/);
  assert.match(V.threadsHtml([], null), /bt-th on" data-thread="">\+ New thread/);
  const m = V.messagesHtml([{ from: 'owner', text: '<script>', at: '2026-12-05T10:00:00Z' }, { from: 'bot', text: '**ok**', at: '2026-12-05T10:00:02Z', ms: 2100 }, { from: 'system', text: 'Failed: timeout', at: 'x' }], { working: true });
  assert.match(m, /&lt;script&gt;/); assert.match(m, /<b>ok<\/b>/); assert.match(m, /Hermes · .* · 2 s/); assert.match(m, /bt-m err">Failed: timeout/); assert.match(m, /Working…/);
  assert.match(V.messagesHtml([]), /new Hermes session/);
  const t = V.toolsHtml([{ id: 'todo', label: 'Todo' }, { id: 'terminal', label: 'Terminal', risky: true }], ['todo']);
  assert.match(t, /data-tool="todo" checked/); assert.match(t, /bt-sw risky.*data-tool="terminal" >/s);
  assert.match(V.skillsHtml([{ name: 'arxiv', category: 'research' }]), /1 skills.*research.*arxiv/s);
  assert.match(V.memoryHtml({ memory: 'a\nb', user: '' }), /a<br>b.*empty.*data-mem-clear/s);
  assert.match(V.settingsHtml({ label: 'Ops', model: 'MiniMax-M3', profile: 'mcb-ops' }, [{ id: 'MiniMax-M3', label: 'MiniMax M3' }], null), /value="MiniMax-M3" selected.*disabled placeholder="loading…".*mcb-ops.*data-delete/s);
});
