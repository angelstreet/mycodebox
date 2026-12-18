import test from 'node:test';
import assert from 'node:assert/strict';
import { urlChains, registerUrlLinks } from '../public/term-links.js';

test('a plain URL on one row', () => {
  const [c] = urlChains(['see https://example.test/a?b=1 now'], 0, 100);
  assert.equal(c.url, 'https://example.test/a?b=1');
  assert.deepEqual(c.segs, [{ row: 0, x1: 4, x2: 30 }]);
});
test('trailing punctuation and a closing parenthesis are not part of the URL', () => {
  assert.equal(urlChains(['(https://example.test/x).'], 0, 100)[0].url, 'https://example.test/x');
});
test('a URL wrapped inside a table cell continues in the same column', () => {
  const wrapped = ['│ a │ (https://ex.test/a/re │', '│   │ port.html?X=1&Y=2 │', '│   │ 214b77) — 07d41d76 │'];
  const [c] = urlChains(wrapped, 0, 100);
  assert.equal(c.url, 'https://ex.test/a/report.html?X=1&Y=2214b77');
  assert.deepEqual(c.segs.map((s) => s.row), [0, 1, 2]);
});
test('a URL that ends mid-row does not swallow the next row', () => {
  assert.equal(urlChains(['go to https://example.test/a', 'next line here'], 0, 100)[0].url, 'https://example.test/a');
});
test('a URL wrapped at the terminal edge continues on the next row', () => {
  const [c] = urlChains(['x https://example.test/aaaa', 'bbbb/cc done'], 0, 27);
  assert.equal(c.url, 'https://example.test/aaaabbbb/cc');
});
test('a following URL is not glued on', () => {
  assert.equal(urlChains(['https://a.test/x │', 'https://b.test/y │'], 0, 100)[0].url, 'https://a.test/x');
});
test('a table column far from the left edge still continues', () => {
  const lines = ['| mobile | (https://ex.test/script-reports/ |', '|        | av_check/report.html?X-Amz- |', '|        | Signature=3ae3e9) - 07d41d76 |'];
  assert.equal(urlChains(lines, 0, 80)[0].url, 'https://ex.test/script-reports/av_check/report.html?X-Amz-Signature=3ae3e9');
});

test('a label on the row above, in the URL column, is part of the link', () => {
  const lines = ['| mobile | report                   |', '|        | (https://ex.test/a/re    |', '|        | port.html) - 07d41d76    |'];
  const [c] = urlChains(lines, 1, 80);
  assert.equal(c.url, 'https://ex.test/a/report.html');
  assert.deepEqual(c.label, { row: 0, x1: 11, x2: 17 });
});
test('a label before the parenthesis on the same row', () => {
  const [c] = urlChains(['see report (https://ex.test/x) ok'], 0, 80);
  assert.deepEqual(c.label, { row: 0, x1: 4, x2: 10 });
});
test('a bare URL has no label', () => {
  assert.equal(urlChains(['go https://ex.test/x'], 0, 80)[0].label, null);
});

test('a label above is found when the other columns hold text', () => {
  const lines = ['│ mobile — │ PASS, frame change │ report          │', '│ vpt-mf1  │ 19.7 %, motion     │ (https://ex.test/a/re │', '│          │                    │ port.html) — 07d4 │'];
  const [c] = urlChains(lines, 1, 120);
  assert.equal(c.url, 'https://ex.test/a/report.html');
  assert.deepEqual(c.label, { row: 0, x1: 34, x2: 40 });
});
test('a URL the agent wrapped a few cells short of the edge still continues (hanging indent under a tool result)', () => {
  const rows = ['  ⎿      https://account.test/oauth?user_code=AB&client_surface=tui&downloa', '     d_source=mcode-internal', '         Code: AR77-25GS'];
  const [c] = urlChains(rows, 0, rows[0].length + 5);
  assert.equal(c.url, 'https://account.test/oauth?user_code=AB&client_surface=tui&download_source=mcode-internal');
  assert.deepEqual(c.segs.map((s) => s.row), [0, 1]);
});
test('a short URL line is not joined to the next row', () => {
  assert.equal(urlChains(['see https://example.test/a', 'Code: AB12'], 0, 103)[0].url, 'https://example.test/a');
});

// The owner reads the card on their phone, where 127.0.0.1 is the phone itself: a dashboard link written as a
// loopback URL opens at the tailnet base URL the reader is on (owner 2026-12-03).
function linkProvider(line, origin) {
  let provider = null;
  const term = {
    cols: 120,
    buffer: { active: { length: 1, getLine: () => ({ translateToString: () => line }) } },
    registerLinkProvider: (p) => { provider = p; },
  };
  const opened = [];
  registerUrlLinks(term, (u) => opened.push(u), origin);
  let links = [];
  provider.provideLinks(1, (out) => { links = out || []; });
  return { links, opened };
}

test('a dashboard loopback URL in the pane opens at the reader origin', () => {
  const { links, opened } = linkProvider('evidence: http://127.0.0.1:7777/?usage-page=1', 'https://box.example.ts.net');
  assert.equal(links.length, 1);
  assert.equal(links[0].text, 'https://box.example.ts.net/?usage-page=1');
  links[0].activate({});
  assert.deepEqual(opened, ['https://box.example.ts.net/?usage-page=1']);
});

test('a URL that is not the dashboard keeps its address', () => {
  const { links, opened } = linkProvider('langfuse http://127.0.0.1:8099/l and https://ex.test/a', 'https://box.example.ts.net');
  assert.deepEqual(links.map((l) => l.text), ['http://127.0.0.1:8099/l', 'https://ex.test/a']);
  links[0].activate({});
  assert.deepEqual(opened, ['http://127.0.0.1:8099/l']);
});

test('a touch tap on a URL opens it once; a mouse click is left to xterm', async () => {
  const { registerTapLinks } = await import('../public/term-links.js');
  const lines = ['see https://example.test/a now'];
  const term = { cols: 40, rows: 1, buffer: { active: { length: 1, viewportY: 0, getLine: (i) => ({ translateToString: () => lines[i] || '' }) } } };
  const h = {};
  const el = { addEventListener: (n, f) => { h[n] = f; }, querySelector: () => ({ getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 20 }) }) };
  const opened = [];
  registerTapLinks(term, el, (u) => opened.push(u), 'https://reader.test');
  const tap = (type, x) => { h.pointerdown({ pointerType: type, clientX: x, clientY: 5 }); h.pointerup({ pointerType: type, clientX: x, clientY: 5 }); };
  tap('mouse', 100); tap('touch', 20); tap('touch', 100);
  assert.deepEqual(opened, ['https://example.test/a']);
  let stopped = false; h.click({ stopPropagation: () => { stopped = true; }, preventDefault() {} });
  assert.ok(stopped);
});
