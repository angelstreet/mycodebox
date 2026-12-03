import test from 'node:test';
import assert from 'node:assert/strict';
import { dashboardUrl, dashboardText, readerOrigin, DASH_PORT } from '../public/dash-links.js';

// The owner reads a session's text on their phone, where 127.0.0.1 is the phone itself: a dashboard link written
// as a loopback URL must open at the tailnet base URL (owner 2026-12-03).

test('a dashboard loopback URL opens at the reader origin', () => {
  assert.equal(dashboardUrl('http://127.0.0.1:7777/?usage-page=1', 'https://box.example.ts.net'), 'https://box.example.ts.net/?usage-page=1');
  assert.equal(dashboardUrl('http://localhost:7777/api/health', 'https://box.example.ts.net'), 'https://box.example.ts.net/api/health');
  assert.equal(dashboardUrl('http://[::1]:7777/x#y', 'https://box.example.ts.net'), 'https://box.example.ts.net/x#y');
  assert.equal(dashboardUrl('http://127.0.0.1:7777/', 'https://box.example.ts.net/'), 'https://box.example.ts.net/');
});

test('another local service keeps its address', () => {
  assert.equal(dashboardUrl('http://127.0.0.1:8099/langfuse', 'https://box.example.ts.net'), 'http://127.0.0.1:8099/langfuse');
  assert.equal(dashboardUrl('http://127.0.0.1:3000/x', 'https://box.example.ts.net'), 'http://127.0.0.1:3000/x');
});

test('a tailnet URL, another host and a broken URL are left alone', () => {
  assert.equal(dashboardUrl('https://box.example.ts.net/?usage-page=1', 'https://box.example.ts.net'), 'https://box.example.ts.net/?usage-page=1');
  assert.equal(dashboardUrl('https://elsewhere.test/a', 'https://box.example.ts.net'), 'https://elsewhere.test/a');
  assert.equal(dashboardUrl('not a url', 'https://box.example.ts.net'), 'not a url');
});

test('without a reader origin nothing is rewritten', () => {
  assert.equal(dashboardUrl('http://127.0.0.1:7777/x', ''), 'http://127.0.0.1:7777/x');
  assert.equal(dashboardText('on http://127.0.0.1:7777/x', ''), 'on http://127.0.0.1:7777/x');
});

test('the dashboard text: every dashboard loopback URL becomes the tailnet one', () => {
  const text = 'evidence: screenshot on http://127.0.0.1:7777/?usage-page=1, then http://localhost:7777/api/health';
  assert.equal(dashboardText(text, 'https://box.example.ts.net'), 'evidence: screenshot on https://box.example.ts.net/?usage-page=1, then https://box.example.ts.net/api/health');
});

test('the dashboard text keeps the other services, the punctuation and the words', () => {
  const text = 'langfuse http://127.0.0.1:8099/l keeps, dash http://127.0.0.1:7777/?usage-page=1. done';
  assert.equal(dashboardText(text, 'https://box.example.ts.net'), 'langfuse http://127.0.0.1:8099/l keeps, dash https://box.example.ts.net/?usage-page=1. done');
});

test('the dashboard text does not touch a port that only starts with the dashboard port', () => {
  assert.equal(dashboardText('on http://127.0.0.1:77770/x', 'https://box.example.ts.net'), 'on http://127.0.0.1:77770/x');
});

test('the dashboard text leaves a userinfo alone', () => {
  assert.equal(dashboardText('on http://127.0.0.1:7777@other.test/x', 'https://box.example.ts.net'), 'on http://127.0.0.1:7777@other.test/x');
});

test('the reader origin is the browser origin, without a trailing slash', () => {
  assert.equal(readerOrigin({ location: { origin: 'https://box.example.ts.net' } }), 'https://box.example.ts.net');
  assert.equal(readerOrigin({ location: { origin: 'https://box.example.ts.net/' } }), 'https://box.example.ts.net');
  assert.equal(readerOrigin({}), '');
});

test('the dashboard port is the one the server listens on', () => {
  assert.equal(DASH_PORT, 7777);
  assert.equal(dashboardUrl('http://127.0.0.1:7777/x', 'https://box.example.ts.net', 7777), 'https://box.example.ts.net/x');
  assert.equal(dashboardUrl('http://127.0.0.1:7777/x', 'https://box.example.ts.net', 8080), 'http://127.0.0.1:7777/x');
});

test('the markdown renderer writes the tailnet URL in the link', async () => {
  const { renderMd } = await import('../public/md.js');
  const html = renderMd('[the usage page](http://127.0.0.1:7777/?usage-page=1)', 'https://box.example.ts.net');
  assert.match(html, /href="https:\/\/box\.example\.ts\.net\/\?usage-page=1"/);
  assert.match(html, />the usage page<\/a>/);
});
