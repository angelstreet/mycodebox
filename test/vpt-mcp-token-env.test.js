// scripts/vpt-mcp-token-env.js: the VirtualPyTest MCP entry keeps an environment reference, never the bearer token.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { plan, isLiteralBearer, envNameFor, varNamesFor, envReference, mergeSecrets, addArgs } from '../scripts/vpt-mcp-token-env.js';
import { tmp } from './helpers-tmp.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'vpt-mcp-token-env.js');
const http_ = (headers) => ({ type: 'http', url: 'http://srv.example:5109/server/mcp', headers });

test('plan: only a virtualpytest project entry with a literal Bearer token', () => {
  const cj = { projects: {
    '/a': { mcpServers: { virtualpytest: http_({ Authorization: 'Bearer t1' }) } },
    '/b': { mcpServers: { 'virtualpytest-prod': http_({ Authorization: 'Bearer ${VPT_MCP_TOKEN:-}' }) } },
    '/c': { mcpServers: { other: http_({ Authorization: 'Bearer t2' }) } },
    '/d': { mcpServers: { virtualpytest: { type: 'stdio', command: 'x' } } },
  } };
  assert.deepEqual(plan(cj).map((p) => [p.dir, p.name, p.token]), [['/a', 'virtualpytest', 't1']]);
  assert.equal(isLiteralBearer('Bearer abc'), true);
  assert.equal(isLiteralBearer('Bearer ${VPT_MCP_TOKEN:-}'), false);
  assert.equal(isLiteralBearer('abc'), false);
});

test('one shared token uses one variable; different tokens get one variable per server', () => {
  assert.equal(envNameFor('virtualpytest', ['a', 'a']), 'VPT_MCP_TOKEN');
  assert.equal(envNameFor('virtualpytest-prod', ['a', 'b']), 'VPT_MCP_TOKEN_VIRTUALPYTEST_PROD');
  const entries = [
    { name: 'virtualpytest', token: 'a' }, { name: 'virtualpytest-prod', token: 'b' },
    { name: 'virtualpytest', token: 'c' },
  ];
  const names = varNamesFor(entries).values();
  assert.deepEqual([...names], ['VPT_MCP_TOKEN_VIRTUALPYTEST', 'VPT_MCP_TOKEN_VIRTUALPYTEST_PROD', 'VPT_MCP_TOKEN_VIRTUALPYTEST_2']);
  assert.equal(envReference('VPT_MCP_TOKEN'), 'Bearer ${VPT_MCP_TOKEN:-}');
});

test('mergeSecrets keeps other lines, replaces the same variable and never duplicates it', () => {
  const old = 'export OTHER=1\n# a note\nexport VPT_MCP_TOKEN=\'old\'\n';
  const out = mergeSecrets(old, { VPT_MCP_TOKEN: 'new' });
  assert.match(out, /^export OTHER=1$/m);
  assert.match(out, /^# a note$/m);
  assert.match(out, /^export VPT_MCP_TOKEN='new'$/m);
  assert.doesNotMatch(out, /'old'/);
  assert.equal(out.match(/VPT_MCP_TOKEN=/g).length, 1);
  assert.equal(mergeSecrets('', { VPT_MCP_TOKEN: "a'b" }), "export VPT_MCP_TOKEN='a'\\''b'\n");
});

test('addArgs keeps the other headers and writes the Authorization reference', () => {
  const a = addArgs({ name: 'virtualpytest', url: 'http://srv.example:5109/server/mcp',
    headers: { Authorization: 'Bearer t', 'X-Agent-Name': '${VPT_AGENT_NAME:-}' } }, 'Bearer ${VPT_MCP_TOKEN:-}');
  assert.ok(a.includes('Authorization: Bearer ${VPT_MCP_TOKEN:-}'));
  assert.ok(a.includes('X-Agent-Name: ${VPT_AGENT_NAME:-}'));
  assert.ok(!a.join(' ').includes('Bearer t'));
  assert.deepEqual(a.slice(0, 7), ['mcp', 'add', 'virtualpytest', 'http://srv.example:5109/server/mcp', '--transport', 'http', '--scope']);
});

test('CLI --apply: writes the 0600 secret file, switches every entry, prints no token', () => {
  const home = tmp('vpttok-');
  const p1 = path.join(home, 'p1'), p2 = path.join(home, 'p2'), gone = path.join(home, 'gone');
  fs.mkdirSync(p1); fs.mkdirSync(p2);
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ projects: {
    [p1]: { mcpServers: { virtualpytest: http_({ Authorization: 'Bearer tok-one', 'X-Agent-Name': '${VPT_AGENT_NAME:-}' }) } },
    [p2]: { mcpServers: { 'virtualpytest-prod': http_({ Authorization: 'Bearer tok-two' }) } },
    [gone]: { mcpServers: { 'virtualpytest-demo': http_({ Authorization: 'Bearer tok-three' }) } },   // its folder is gone: edited in the file
  } }));
  const bin = path.join(home, 'bin'); fs.mkdirSync(bin);
  const log = path.join(home, 'claude.log');
  const fake = path.join(bin, 'claude');
  fs.writeFileSync(fake, `#!/bin/sh\nprintf '%s\\n' "$*" >> "$CLAUDE_LOG"\nexit 0\n`, { mode: 0o755 });
  const env = { PATH: `${bin}:${process.env.PATH}`, HOME: home, CLAUDE_LOG: log };
  const r = spawnSync('node', [SCRIPT, '--apply'], { encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, /tok-one|tok-two/, 'the token is never printed');

  const file = path.join(home, '.config', 'agent-home', 'secrets.env');
  const body = fs.readFileSync(file, 'utf8');
  assert.match(body, /^export VPT_MCP_TOKEN_VIRTUALPYTEST='tok-one'$/m);
  assert.match(body, /^export VPT_MCP_TOKEN_VIRTUALPYTEST_PROD='tok-two'$/m);
  assert.match(body, /^export VPT_MCP_TOKEN_VIRTUALPYTEST_DEMO='tok-three'$/m);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  const calls = fs.readFileSync(log, 'utf8');
  assert.match(calls, /mcp add virtualpytest http:\/\/srv\.example:5109\/server\/mcp --transport http --scope local --header Authorization: Bearer \$\{VPT_MCP_TOKEN_VIRTUALPYTEST:-\} --header X-Agent-Name: \$\{VPT_AGENT_NAME:-\}/);
  assert.match(calls, /mcp add virtualpytest-prod .*--header Authorization: Bearer \$\{VPT_MCP_TOKEN_VIRTUALPYTEST_PROD:-\}/);
  assert.doesNotMatch(calls, /virtualpytest-demo/, 'a project folder that is gone is edited in the file, not through claude mcp');
  const after = JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8'));
  assert.equal(after.projects[gone].mcpServers['virtualpytest-demo'].headers.Authorization, 'Bearer ${VPT_MCP_TOKEN_VIRTUALPYTEST_DEMO:-}');

  // once the entries hold the reference (what `claude mcp` and the file edit write), a second run finds nothing to do
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ projects: {
    [p1]: { mcpServers: { virtualpytest: http_({ Authorization: 'Bearer ${VPT_MCP_TOKEN_VIRTUALPYTEST:-}' }) } },
    [p2]: { mcpServers: { 'virtualpytest-prod': http_({ Authorization: 'Bearer ${VPT_MCP_TOKEN_VIRTUALPYTEST_PROD:-}' }) } },
    [gone]: { mcpServers: { 'virtualpytest-demo': http_({ Authorization: 'Bearer ${VPT_MCP_TOKEN_VIRTUALPYTEST_DEMO:-}' }) } },
  } }));
  const r2 = spawnSync('node', [SCRIPT, '--apply'], { encoding: 'utf8', env });
  assert.equal(r2.status, 0, r2.stderr);
  assert.match(r2.stdout, /already uses an environment reference/);
});

test('CLI reached through a symlink (macOS /tmp): the guard still runs main', () => {
  const home = tmp('vpttok-link-');
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ projects: {
    [path.join(home, 'p')]: { mcpServers: { virtualpytest: http_({ Authorization: 'Bearer tok' }) } },
  } }));
  const link = path.join(tmp('vpttok-bin-'), 'vpt-mcp-token-env.js');
  fs.symlinkSync(SCRIPT, link);
  const r = spawnSync('node', [link], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /literal token: /, 'a symlinked entry path must not make the script do nothing');
});
