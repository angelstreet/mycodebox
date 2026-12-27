// public/bots-view.js pure builders: list groups, dots, unread badges, thread chips, messages (escaped), tool toggles (T30e).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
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
  assert.match(th, /bt-th-t" data-thread="a"/); assert.match(th, /bt-th on" data-thwrap="b"/); assert.match(th, /bt-th-t" data-thread="b"/);
  assert.match(th, /data-th-edit="a" aria-label="Rename thread Disk"[^>]*><svg class="ico"/); assert.match(th, /data-thread="">\+ New thread/);
  assert.match(V.threadsHtml([], null), /bt-th bt-th-new on" data-thread="">\+ New thread/);
  assert.match(V.threadsHtml([{ id: 'a', title: 'A <b>' }], 'a'), /Rename thread A &lt;b&gt;/);
  const one = V.threadsHtml([{ id: 'a', title: 'Disk' }], 'a', { single: true });   // a webhook bot: one conversation
  assert.match(one, /data-th-edit="a"/);
  assert.doesNotMatch(one, /data-th-close|New thread/);
  // the chip is the name and the rename pencil only: a thread's tokens are not shown on it (owner 2026-12-06)
  assert.doesNotMatch(V.threadsHtml([{ id: 'a', title: 'Disk', usage: { totalTokens: 1234567, windowDays: 14 } }], 'a'), /bt-th-tok|tokens in the last/);
  const m = V.messagesHtml([{ from: 'owner', text: '<script>', at: '2026-12-05T10:00:00Z' }, { id: 'b1', from: 'bot', text: '**ok**', at: '2026-12-05T10:00:02Z', ms: 2100 }, { from: 'system', text: 'Failed: timeout', error: 'timeout', at: 'x' }], { working: true });
  assert.match(m, /&lt;script&gt;/); assert.match(m, /<b>ok<\/b>/); assert.match(m, /bt-stats/); assert.match(m, /2\.1s/); assert.match(m, /data-copy-msg="b1"/);
  assert.match(m, /bt-m err">Failed: timeout/); assert.match(m, /Working…/);
  // the working bubble has Stop; the messages still queued show under it, each with Cancel (owner 2026-12-08)
  assert.match(m, /<button class="bt-stop" data-stop/);
  assert.doesNotMatch(V.messagesHtml([], {}), /data-stop/);
  // the working bubble names no bot: the Stop button sits alone in its meta line (owner 2026-12-08)
  const plain = V.messagesHtml([], { working: true, label: 'Voicebox' });
  assert.doesNotMatch(plain, /Voicebox|Hermes/);
  assert.match(plain, /<div class="bt-meta"><button class="bt-stop" data-stop/);
  const qd = V.messagesHtml([], { working: true, queued: [{ id: 'q1', text: 'then <this>', at: '2026-12-05T10:00:00Z' }] });
  assert.match(qd, /bt-m me queued">then &lt;this&gt;<div class="bt-meta">Queued · [^<]*<button class="bt-link" data-unqueue="q1">Cancel/);
  assert.ok(qd.indexOf('working') < qd.indexOf('queued'), 'queued under the working bubble');
  // the working bubble names the turn's clock and its last tool call (owner 2026-12-07); a quiet turn is flagged
  const pg = V.messagesHtml([], { working: true, progress: { running: true, started: true, elapsedS: 452, leftS: 448, toolCount: 7, lastTool: 'mcp__codebox__run_command', idleS: 3, hostOk: true } });
  assert.match(pg, /Working… <span class="bt-elapsed">7m 32s<\/span>/);
  assert.match(pg, /7 tool calls · mcp__codebox__run_command, just now · 7m 28s left/);
  const q = V.messagesHtml([], { working: true, progress: { running: true, started: true, elapsedS: 300, leftS: 600, toolCount: 2, lastTool: 'x', idleS: 180, hostOk: true } });
  assert.match(q, /bt-prog quiet">2 tool calls · x, 3m 00s ago · 10m 00s left/);
  // preparing (not started yet) and a host that does not answer are said plainly
  assert.match(V.messagesHtml([], { working: true, progress: { running: true, started: false } }), /preparing the turn/);
  assert.match(V.messagesHtml([], { working: true, progress: { running: true, started: true, hostOk: false } }), /bt-prog quiet">the Hermes host is not answering/);
  // no progress yet: the plain bubble, no empty line
  assert.doesNotMatch(V.messagesHtml([], { working: true }), /bt-prog/);
  // the stats row VPT's AI chat has: the turn's time, the tokens in / out, the cached part, the copy button
  const stm = V.messagesHtml([{ id: 'b2', from: 'bot', text: 'x', at: '2026-12-05T10:00:00Z', ms: 9930, usage: { input: 10, output: 740, cacheRead: 14275, cacheWrite: 0, total: 15025 } }]);
  assert.match(stm, /9\.9s/); assert.match(stm, /↓10 ↑740/); assert.match(stm, /14,275 cached/); assert.match(stm, /data-copy-msg="b2" title="Copy the reply"/);
  // a reply with no tokens keeps the time on the stats line alone, and no bot name sits under it (owner 2026-12-06)
  const bare = V.messagesHtml([{ id: 'b3', from: 'bot', text: 'x', at: '2026-12-05T10:00:00Z' }]);
  assert.doesNotMatch(bare, /cached|↑|bt-meta|Hermes/);
  assert.match(bare, /<div class="bt-stats">.*bt-s bt-t">\d{2}:\d{2}/);
  // the play button sits next to the clipboard one on that line (owner 2026-12-06), not above it
  const withChip = V.messagesHtml([{ id: 'b4', from: 'bot', text: 'hi', at: '2026-12-06T10:00:00Z' }], { chip: (t) => `<button class="fake-play" data-text="${t}"></button>` });
  assert.match(withChip, /<div class="bt-stats">.*class="bt-end"><button class="fake-play".*class="bt-copy"/);
  assert.doesNotMatch(withChip, /bt-acts/);
  assert.equal(V.fmtSecs(9930), '9.9s'); assert.equal(V.fmtSecs(61000), '1m 01s'); assert.equal(V.fmtSecs(0), ''); assert.equal(V.fmtCount(14275), '14,275');
  assert.match(V.messagesHtml([]), /new Hermes session/);
  // a lost turn (the server restarted) offers a Retry button on the last bubble only, resending the owner's message above it
  const lost = [
    { id: 'o1', from: 'owner', text: 'first', at: '2026-12-07T17:30:00Z' },
    { from: 'system', text: 'The server restarted during this turn; its reply was lost. Send again.', at: '2026-12-07T17:30:01Z', error: 'restart' },
    { id: 'o2', from: 'owner', text: 'second', at: '2026-12-07T17:36:00Z' },
    { from: 'system', text: 'The server restarted during this turn; its reply was lost. Send again.', at: '2026-12-07T17:36:01Z', error: 'restart' },
  ];
  const lh = V.messagesHtml(lost);
  assert.equal((lh.match(/data-retry=/g) || []).length, 1);
  assert.match(lh, /data-retry="o2"/);
  assert.match(lh, /<button class="bt-retry" data-retry="o2">Retry<\/button>/);
  // (the older restart bubble above gets none: the count is 1); a plain system error and a running turn show no button either
  assert.doesNotMatch(V.messagesHtml([{ id: 'o3', from: 'owner', text: 'x', at: 'x' }, { from: 'system', text: 'Failed: timeout', at: 'x' }]), /data-retry/);
  assert.doesNotMatch(V.messagesHtml(lost, { working: true }), /data-retry/);
  const t = V.toolsHtml([{ id: 'todo', label: 'Todo', on: true, source: 'shared' }, { id: 'web', label: 'Web', on: true, source: 'own' }, { id: 'terminal', label: 'Terminal', risky: true, on: false, source: 'blocked' }]);
  assert.match(t, /bt-src s">Shared<.*data-tool="todo" checked/s); assert.match(t, /bt-src a">own<.*data-tool="web" checked/s);
  assert.match(t, /bt-sw risky.*bt-src x">blocked<.*data-tool="terminal"  disabled/s); assert.match(t, /data-open-shared/);
  const sk = V.skillsHtml([{ name: 'arxiv', category: 'research', source: 'own' }, { name: 'arxiv', category: 'research', source: 'shared', shadowed: true }, { name: 'github', category: '', source: 'shared' }]);
  assert.match(sk, /3 skills: 1 own, 2 shared/); assert.match(sk, /bt-chip shadowed/);
  assert.match(V.skillsHtml([], { shared: true }), /hermes\/shared\/skills.*No skills in the shared folder/s);
  const cn = V.connectorsHtml([{ id: 'github', label: 'GitHub (read)', kind: 'gh', source: 'shared', on: false, off: 'bot' }, { id: 'repo', label: 'Repo', kind: 'fs', source: 'own', on: true },
    { id: 'langfuse', label: 'Langfuse', kind: 'http', source: 'shared', on: false, off: 'disabled', note: 'needs a key' }]);
  const au = { id: 'vptapi', label: 'VPT', kind: 'http', source: 'own', on: true, allow: ['/server/health'], auth: { env: 'MCB_RO_VPT', allow: ['/server/devices*'] } };
  assert.match(V.connectorsHtml([{ ...au, authSet: false }]), /bt-warn">MCB_RO_VPT is not set on the VM: only \/server\/health for now/);
  assert.match(V.authLine({ ...au, authSet: null }), /not checked yet/);
  assert.match(V.authLine({ ...au, authSet: true }), /Token MCB_RO_VPT is on the VM/);
  assert.equal(V.authLine({ id: 'x' }), '');
  assert.match(cn, /off for this bot.*data-conn="github"  >/s); assert.match(cn, /bt-src a">own<.*data-conn="repo" checked disabled/s); assert.match(cn, /needs a key.*data-conn="langfuse"  disabled/s);
  // a repo copy missing on the Hermes host, and a codebox connector whose lane is not registered (2026-12-07)
  assert.match(V.connectorsHtml([{ id: 'repo', label: 'Repo', kind: 'fs', source: 'own', on: false, off: 'clone' }],
    [{ code: 'clone-missing', message: 'The repo copy is not on the Hermes host.' }]), /bt-warn">The repo copy is not on the Hermes host.*needs its repo copy on the Hermes host/s);
  assert.match(V.connectorsHtml([{ id: 'codebox', label: 'Codebox', kind: 'codebox', source: 'own', on: true, warn: 'ship is refused until the lane "voicebox" is in integration.json' }]),
    /bt-warn">ship is refused until the lane/);
  assert.match(V.connectorsHtml([{ id: 'housedocs', label: 'House rules', kind: 'fs', source: 'shared', on: true, uploads: true }]), /also reads this bot's uploaded files/);
  // a codebox connector on but not gated says what it does: nothing, until the bot is listed
  const gated = V.connectorsHtml([{ id: 'codebox', label: 'codebox', kind: 'codebox', source: 'shared', on: true, inert: 'gate' }]);
  assert.match(gated, /does nothing until this bot is listed in bots-gate\.json/);
  assert.match(gated, /data-conn="codebox" checked/);
  assert.doesNotMatch(V.connectorsHtml([{ id: 'codebox', label: 'codebox', kind: 'codebox', source: 'shared', on: true }]), /bots-gate/);
  assert.match(V.memoryHtml({ memory: 'a\nb', user: '' }), /a<br>b.*empty.*data-mem-clear/s);
  assert.match(V.settingsHtml({ label: 'Ops', model: 'MiniMax-M3', profile: 'mcb-ops' }, [{ id: 'MiniMax-M3', label: 'MiniMax M3' }], null), /value="MiniMax-M3" selected.*placeholder="loading…" disabled.*data-delete/s);
  const models = [{ id: 'MiniMax-M3', label: 'MiniMax M3' }, { id: 'MiniMax-M3.1-Flash', label: 'MiniMax M3.1 Flash' }, { id: 'claude-sonnet-5-5', label: 'Sonnet' }];
  const chain = { main: { model: 'MiniMax-M3' }, source: 'shared', fallbacks: [{ model: 'MiniMax-M3.1-Flash', enabled: true }, { model: 'claude-sonnet-5-5', enabled: false, note: 'waits for a key' }] };
  const st = V.settingsHtml({ label: 'Ops', model: 'MiniMax-M3', profile: 'mcb-ops' }, models, { soul: 'x', shared: 'House <rules>', own: 'Mine' }, chain);
  assert.match(st, /Fallbacks .*MiniMax M3.1 Flash<\/div>/s); assert.doesNotMatch(st, /waits for a key|Hermes profile|Save personality|data-soul/);
  assert.equal(st.match(/class="bt-btn"/g).length, 1); assert.match(st, /<details class="bt-base bt-own"/);
  assert.deepEqual(V.PANEL_TABS.slice(0, 2).map((t) => t[1]), ['General', 'Goals']);
  // the goals tab is a shopping list: one input per goal, an × each, "+ Add a goal", Save (owner 2026-12-07)
  const gh = V.goalsHtml({ goals: ['Keep <it> green', 'Two'] });
  assert.match(gh, /data-goal-row><input name="goal" value="Keep &lt;it&gt; green".*data-goal-row><input name="goal" value="Two"/s);
  assert.match(gh, /data-goal-del aria-label="Remove goal 1"/); assert.match(gh, /data-goal-del aria-label="Remove goal 2"/);
  assert.match(gh, /data-goal-add[^>]*>\+ Add a goal<[\s\S]*class="bt-btn">Save/);
  assert.doesNotMatch(gh, /textarea/);
  assert.match(V.goalsHtml({ goals: [] }), /data-goal-rows><div class="bt-goal" data-goal-row><input name="goal" value=""/);
  assert.match(V.goalsHtml({ goals: Array.from({ length: 10 }, (_, i) => `g${i}`) }), /data-goal-add disabled/);
  assert.match(st, /Base personality .*House &lt;rules&gt;/s); assert.match(st, /bt-src a">own<.*>Mine<\/textarea>/s);
});

test('the Shared row editor: tabs, personality + model chain, tools with read-only, connectors, sync result', () => {
  const d = { shared: { soul: 'Base', readOnly: true, toolsets: ['todo'], connectors: [{ id: 'github', label: 'GitHub', kind: 'gh', repo: '{repo}' }, { id: 'langfuse', label: 'LF', kind: 'http', enabled: false, note: 'key' }],
    models: { main: { provider: 'minimax', model: 'MiniMax-M3' }, fallbacks: [{ provider: 'minimax', model: 'MiniMax-M3.1-Flash', enabled: true }, { provider: 'anthropic', model: 'claude-sonnet-5-5', enabled: false, note: 'owner' }] } },
    toolsets: [{ id: 'todo', label: 'Todo' }, { id: 'terminal', label: 'Terminal', risky: true }], models: [{ id: 'MiniMax-M3', label: 'MiniMax M3' }], blocked: ['terminal'] };
  assert.match(V.sharedHtml(null), /loading/);
  const p = V.sharedHtml(d);
  assert.match(p, /data-stab="settings"/); assert.match(p, /data-shared-soul.*>Base<\/textarea>/s);
  // the fallback chain: two editable rows, one per model, a model outside the catalog still selectable, the on switches,
  // the note of the Sonnet slot, and the add button
  assert.match(p, /data-fb-rows/); assert.match(p, /data-fb-model[^>]*>.*MiniMax-M3.1-Flash.*selected/s);
  assert.match(p, /data-fb-orig="MiniMax-M3.1-Flash"[^>]*>.*data-fb-on checked/s);
  assert.match(p, /data-fb-orig="claude-sonnet-5-5"[^>]*data-fb-note="owner".*data-fb-on >/s);
  assert.match(p, /<option value="claude-sonnet-5-5" selected>claude-sonnet-5-5<\/option>/);
  assert.match(p, /data-fb-add/);
  assert.match(V.fallbackRowHtml({ model: 'X-1', enabled: false }, [{ id: 'MiniMax-M3', label: 'MiniMax M3' }], { num: 2 }), /<span class="bt-fbnum">2<\/span>.*aria-label="Fallback 2 model".*MiniMax M3.*data-fb-on >.*Remove fallback 2/s);
  assert.match(V.sharedHtml({ ...d, shared: { ...d.shared, models: { ...d.shared.models, fallbacks: [1, 2, 3, 4, 5].map((i) => ({ provider: 'minimax', model: `M-${i}`, enabled: true })) } } }), /data-fb-add disabled/);
  const t = V.sharedHtml(d, { tab: 'tools' });
  assert.match(t, /data-readonly checked/); assert.match(t, /data-stool="todo" checked/); assert.match(t, /blocked<.*data-stool="terminal"  disabled/s);
  const c = V.sharedHtml(d, { tab: 'connectors', sync: [{ id: 'codebox', ok: true }, { id: 'vpt', ok: false, error: 'missing' }] });
  assert.match(c, /data-sconn="github" checked/); assert.match(c, /data-sconn="langfuse" >/); assert.match(c, /Not applied to vpt \(missing\)/); assert.match(c, /data-shared-conn/);
  assert.match(V.syncNote([{ id: 'a', ok: true }]), /Applied to 1 bot\./);
});

test('one bar (owner 2026-12-06): the card has no input of its own; a reply carries the play chip it is given', () => {
  const m = V.messagesHtml([{ from: 'owner', text: 'hi', at: 'x' }, { from: 'bot', text: 'hello', at: 'x' }], { chip: (t) => `<span class="audio-chip" data-text="${t}"></span>` });
  assert.match(m, /<div class="bt-stats"><span class="bt-end"><span class="audio-chip" data-text="hello">.*class="bt-copy"/);
  assert.equal((m.match(/audio-chip/g) || []).length, 1);            // the owner's own message has none
  assert.doesNotMatch(m, /bt-acts/);
  assert.doesNotMatch(V.messagesHtml([{ from: 'bot', text: 'hello', at: 'x' }]), /audio-chip|bt-acts/);
  assert.match(V.messagesHtml([]), /in the bar below/);
  const src = fs.readFileSync(new URL('../public/bots-view.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /data-send|bt-in\b|<textarea name="text"/);
  assert.match(src, /async send\(text\)/);
});

test('colour picker: one swatch per colour, the bot\'s own checked; Settings shows it', () => {
  const h = V.colorsHtml(['#c08cf0', '#6aa8ff'], '#6aa8ff');
  assert.equal((h.match(/type="radio" name="color"/g) || []).length, 2);
  assert.match(h, /value="#6aa8ff" checked/);
  assert.doesNotMatch(h, /value="#c08cf0" checked/);
  assert.equal(V.colorsHtml(null, '#6aa8ff'), '');
  assert.match(V.settingsHtml({ label: 'Ops', color: '#6aa8ff', profile: 'mcb-ops' }, [], null, null, ['#6aa8ff']), /name="color" value="#6aa8ff" checked/);
});

test('a reply\'s STATUS line is shown apart, coloured by its word (TASK-280 Phase A, step 4)', () => {
  const h = V.messagesHtml([{ id: 'a', from: 'bot', at: '2026-12-06T10:00:00Z', text: 'Probe ran.\n\nSTATUS: done — lease <released>' }]);
  assert.match(h, /<div class="bt-status s-done">STATUS: done · lease &lt;released&gt;<\/div>/);
  assert.equal(h.match(/STATUS:/g).length, 1);
  assert.doesNotMatch(V.messagesHtml([{ id: 'b', from: 'bot', at: '2026-12-06T10:00:00Z', text: 'STATUS: is the field name here' }]), /bt-status/);
  assert.deepEqual(V.splitStatus('just text'), { body: 'just text', status: null });
});

test('health button sits left of the gear; the Routines tab lists checks and jobs', () => {
  const b = { id: 'ops', label: 'Ops', status: 'idle', type: 'hermes' };
  const head = V.chatHeadHtml(b, [], { asCard: true, health: { status: 'warn', checks: [{ label: 'Scheduler heartbeat', ok: false, detail: 'no heartbeat' }] } });
  // the bot name left the card head (owner 2026-12-07): the session list's bot row already names it
  assert.doesNotMatch(head, /<b>Ops<\/b>/);
  // the model and project chips left the card head (owner 2026-12-07): the session list's bot row already shows them
  assert.doesNotMatch(V.chatHeadHtml({ ...b, model: 'MiniMax-M3', project: 'mycodebox' }, [{ id: 'MiniMax-M3', label: 'MiniMax M3' }], { asCard: true }), /bt-chip|MiniMax M3|mycodebox/);
  assert.match(head, /data-health[^>]*Scheduler heartbeat: no heartbeat.*data-panel-toggle/s);
  assert.match(head, /bt-health s-warn/);
  assert.ok(V.PANEL_TABS.some(([k]) => k === 'routines'));
  assert.match(V.routinesHtml({ status: 'ok', checks: [], routines: [] }), /No routine yet/);
  assert.match(V.routinesHtml({ status: 'ok', checks: [], routines: [{ name: '<digest>', schedule: 'every 1h', enabled: false }] }), /&lt;digest&gt;.*every 1h · paused · never run/s);
  assert.doesNotMatch(V.routinesHtml({ status: 'down', checks: [], routines: null }), /No routine/);
});

test('the More menu keeps its Hermes button (the panel link is gone, owner 2026-12-06)', () => {
  assert.ok(fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8').includes('id="hermesBtn"'));
});

test('panel sections are an icon rail: every section a named icon, the active one marked, a toggle that shows the names', () => {
  const closed = V.railHtml('goals', false);
  for (const [k, l] of V.PANEL_TABS) assert.match(closed, new RegExp(`data-ptab="${k}" title="${l}"[^>]*>\\s*<svg`));
  assert.match(closed, /class="bt-ri on" data-ptab="goals"[^>]*aria-current="page"/);
  assert.equal((closed.match(/ on"/g) || []).length, 1);
  assert.match(closed, /data-rail-toggle title="Show names"[^>]*aria-expanded="false"/);
  assert.match(V.railHtml('goals', true), /data-rail-toggle title="Collapse"[^>]*aria-expanded="true"/);
  assert.match(closed, /^<button class="bt-ri bt-rtog" data-rail-toggle/);   // at the top: at the foot nobody found it (owner 2026-12-07)
});

test('messages: a URL in a reply opens in a new tab, a file path opens the file panel on the bot host (owner 2026-12-07)', () => {
  const h = V.messagesHtml([{ id: 'b1', from: 'bot', text: 'Here is the link.\n\nhttp://192.0.2.1:8901/ and see `trim.py` in docs/QA.md:12', at: 'x' }], { bot: 'voicebox' });
  assert.match(h, /<a class="rd-url" href="http:\/\/192\.0\.2\.1:8901\/" target="_blank" rel="noopener">/);
  assert.match(h, /<a class="rd-path" href="\/view\.html\?s=bot%3Avoicebox&amp;p=docs%2FQA\.md&amp;l=12" target="_blank"[^>]* data-p="docs\/QA\.md" data-l="12"/);
  assert.match(h, /data-p="trim\.py"/);
  const me = V.messagesHtml([{ from: 'owner', text: 'open https://example.com/x <b>', at: 'x' }]);
  assert.match(me, /<a class="rd-url" href="https:\/\/example\.com\/x" target="_blank"/); assert.match(me, /&lt;b&gt;/);
});

test('working bubble: the last tool calls are listed, numbered, with time taken, age, command and error (owner 2026-12-08)', async () => {
  const { stepsHtml, progressHtml } = await import('../public/bots-view.js');
  const p = { running: true, toolCount: 9, lastTool: 'mcp__codebox__run_command', idleS: 30,
    steps: [{ tool: 'skills_list', status: 'ok', ms: 400, at: 10000 },
      { tool: 'mcp__codebox__run_command', status: 'error', ms: 65000, at: 100000, cmd: 'git log <origin>', err: 'REFUSED: no push & nothing ran' }] };
  const h = stepsHtml(p);
  assert.match(h, /<span class="n">8<\/span>skills_list <span class="t">0\.4s · 2m 00s ago<\/span>/);
  assert.match(h, /<li class="bad"><span class="n">9<\/span>codebox\.run_command <span class="t">1m 05s · 30s ago · error<\/span>/);
  // what the call ran, and why it failed, under the row: escaped, one block each
  assert.match(h, /<span class="c">\$ git log &lt;origin&gt;<\/span><span class="e">REFUSED: no push &amp; nothing ran<\/span>/);
  assert.equal((h.match(/class="c"/g) || []).length, 1);   // a call without a command (skills_list) shows none
  // the list is collapsible (owner 2026-12-08): closed by default, the summary names the last command so the
  // collapsed bubble still says what the bot is doing; a tap opens the rows
  const reveal = progressHtml(p);
  assert.match(reveal, /<details class="bt-steps-wrap"><summary class="bt-prog">/);
  assert.doesNotMatch(reveal, /<details[^>]* open/);
  assert.match(reveal, /<span class="bt-prog-c">\$ git log &lt;origin&gt;<\/span><span class="bt-prog-e">REFUSED: no push &amp; nothing ran<\/span><\/summary><ol class="bt-steps">/);
  assert.match(reveal, /bt-steps/);
  assert.equal(stepsHtml({ steps: [] }), '');
  // a turn with no call yet keeps the plain line: no empty, collapsible list
  assert.match(progressHtml({ running: true, started: true }), /^(?!.*bt-steps-wrap).*bt-prog/);
});
