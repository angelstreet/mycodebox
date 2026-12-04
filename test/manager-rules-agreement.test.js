import test from 'node:test';
import assert from 'node:assert/strict';
import { classOf, expectedOf, agreement, toMarkdown, tokensOfTitle } from '../scripts/manager-rules-agreement.js';

test('classOf sorts the manager\'s free text', () => {
  assert.equal(classOf(''), 'none');
  assert.equal(classOf('nothing to send, superseded by its done line'), 'none');
  assert.equal(classOf('asks whether to add items: the owner answers; nothing sent'), 'owner');
  assert.equal(classOf('accepted final: no leftovers'), 'accept');
  assert.equal(classOf('approved ab86 after reading the diff'), 'approve');
  assert.equal(classOf('told the session to rebase'), 'send');
  assert.equal(classOf('Reported to the owner'), 'owner');
});

test('expectedOf: drop wants none, an owner rule accepts silence', () => {
  assert.deepEqual(expectedOf({ route: 'drop' }), ['none']);
  assert.deepEqual(expectedOf({ route: 'rule', action: { type: 'owner' } }), ['owner', 'none']);
  assert.equal(expectedOf({ route: 'ai' }), null);
});

test('agreement per rule, sessionless events need the event\'s own words, other int ids do not match', () => {
  const ev = [
    { at: '2026-12-01T10:00:00Z', key: 'lease:released', kind: 'lease', title: 'lease released: node1-vpt/vpt-pi1 (agent x)' },
    { at: '2026-12-01T10:00:00Z', key: 's1:asks', kind: 'asks', session: 's1', handled: 'session', title: 'Integration int-1a2200000000001 returned' },
    { at: '2026-12-01T11:00:00Z', key: 'quota:codex:5h', kind: 'quota', title: 'Codex 5h quota at 96%' },
  ];
  const acts = [
    { at: '2026-12-01T10:05:00Z', session: 'all', decision: 'hourly sweep: leases fine' },
    { at: '2026-12-01T10:06:00Z', session: 's1', decision: 'int-1a2299999999999 merged, told s1' },
    { at: '2026-12-01T11:01:00Z', session: 'all', decision: 'rule notice: none', by: 'rules' },
  ];
  const r = agreement(ev, acts);
  assert.equal(r.byRule.notice.pct, 100, 'a sweep mentioning leases is not an answer to vpt-pi1');
  assert.equal(r.byRule.handled.pct, 100, 'a line about another int id is not a match');
  assert.equal(r.byRule['health-alert'].pct, 100, 'rules lines are not the manager');
  assert.match(toMarkdown(r), /\| `notice` \| 1 \| 1 \| 100 %/);
  assert.ok(tokensOfTitle('lease released: node1-vpt/vpt-pi1').includes('vpt-pi1'));
});

test('matching: a sweep line or a one-word overlap never answers a sessionless event; an int event needs its id or 10 minutes', () => {
  const lease = { at: '2026-12-01T10:00:00Z', key: 'lease:released', kind: 'lease', title: 'lease released: node1-vpt/frontend (agent manager:deploy)' };
  const r1 = agreement([lease], [{ at: '2026-12-01T10:05:00Z', session: 'all', decision: 'told frontend owner: deploy done' }]);
  assert.equal(r1.byRule.notice.agree, 1, 'one shared word is not a match');
  const two = { ...lease, title: 'lease released: node1-vpt/vpt-nipogi/device50 (agent stream-wall)' };
  assert.equal(agreement([two], [{ at: '2026-12-01T10:05:00Z', session: 'all', decision: 'hourly sweep: vpt-nipogi device50 sent back' }]).byRule.notice.agree, 1, 'a sweep is not an answer');
  assert.equal(agreement([two], [{ at: '2026-12-01T10:05:00Z', session: 'all', decision: 'told stream-wall to free vpt-nipogi device50' }]).byRule.notice.agree, 0, 'two words, no sweep: a real match');
  const ext = { at: '2026-12-01T10:00:00Z', key: 'external-result:int-1a2200000000001', kind: 'external-result', session: 's1', title: 'External result int-1a2200000000001: returned (mac)' };
  assert.equal(agreement([ext], [{ at: '2026-12-01T10:05:00Z', session: 's1', decision: 'relayed the mac result to s1' }]).byRule['external-result'].agree, 0, 'no id, within 10 min: matches');
  assert.equal(agreement([ext], [{ at: '2026-12-01T10:40:00Z', session: 's1', decision: 'told s1 to rebase' }]).byRule['external-result'].agree, 1, 'no id, 40 min later: not about it');
});
