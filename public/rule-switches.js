// Rule switches (owner 2026-12-06: "we need a way to disable a rule"): the closing checks the owner may turn on or off.
// One list for both sides: the server validates a change against it (manager.js setManagerConfig) and answers
// GET /api/rule-switches with it; the rules page (public/rules.js) draws it.
// Each key is the manager.json key its check already reads on every use, so a change applies at once, with no restart.
// value: live = on, dry = it only logs what it would do, off = the check does nothing.

export const RULE_SWITCHES = [
  { key: 'plainWords', name: 'Plain words', values: ['live', 'off'], def: 'live',
    what: 'A question for you goes back to its session until it is in everyday words.' },
  { key: 'ownerStopTriage', name: 'Triage', values: ['live', 'off'], def: 'live',
    what: 'Opus decides whether a question is technical before it reaches you.' },
  { key: 'ownerStopProceed', name: 'Go on by itself', values: ['live', 'off'], def: 'live',
    what: 'A minor choice the session proposed goes on; you review it later.' },
  { key: 'uiReviewAsk', name: 'Page review', values: ['live', 'off'], def: 'live',
    what: 'A page is checked before you are asked to look at it.' },
  { key: 'doneCheck', name: 'Done check', values: ['live', 'dry', 'off'], def: 'live',
    what: 'A done with commits not on main, or no closing review, goes back.' },
  { key: 'goalCheck', name: 'Goal check', values: ['live', 'dry', 'off'], def: 'live',
    what: 'A done needs one Verification row for each Done when line.' },
  { key: 'summaryCheck', name: 'Summary', values: ['live', 'dry', 'off'], def: 'live',
    what: 'A session that ends without its Summary is reminded.' },
  { key: 'reflection', name: 'Suggestions', values: ['live', 'dry', 'off'], def: 'live',
    what: 'A done owes a Suggestions list or "no suggestions".' },
  { key: 'suggestionTriage', name: 'Suggestion triage', values: ['live', 'off'], def: 'live',
    what: 'Opus answers the technical suggestions before you see them.' },
  { key: 'leftovers', name: 'Leftovers', values: ['live', 'off'], def: 'live',
    what: 'A done that lists work left wakes the manager.' },
  { key: 'proofRisk', name: 'Proof', values: ['off', 'dry', 'live'], def: 'off',
    what: 'A screen fix needs a check on the live site.' },
];

// Single rule lines the owner may turn off inside a check that stays on (owner 2026-12-06: "disable per line ... globally or in
// details"). manager.json rulesOff: [id...]; each check asks ruleOn(id) where it tests that line. The rules page shows them per line.
export const RULE_LINES = {
  'plain.summary': 'Plain words: the question has a Summary block',
  'plain.length': 'Plain words: the block is short',
  'plain.placeholders': 'Plain words: no <placeholders> left',
  'plain.ids': 'Plain words: no ids or commands',
  'donecheck.notOnMain': 'Done check: commits not yet on main',
  'donecheck.uncommitted': 'Done check: changed files not committed',
  'donecheck.closingReview': 'Done check: the closing review',
  'donecheck.bugRecord': 'Done check: the bugs line after a fix',
  'donecheck.openChildren': 'Done check: close the sessions you opened',
  'donecheck.releaseNote': 'Done check: the release note (VirtualPyTest)',
  'donecheck.openItems': 'Done check: a done that lists open or unverified items goes back',
};
export const rulesOffOf = (cfg) => (Array.isArray(cfg?.rulesOff) ? cfg.rulesOff.filter((id) => id in RULE_LINES) : []);
export const ruleOnIn = (cfg) => { const off = new Set(rulesOffOf(cfg)); return (id) => !off.has(id); };

export const SWITCH_LABEL = { live: 'On', dry: 'Dry run', off: 'Off' };

export const switchValue = (s, cfg) => (s.values.includes(cfg?.[s.key]) ? cfg[s.key] : s.def);

export const switchesView = (cfg) => RULE_SWITCHES.map((s) => ({ ...s, value: switchValue(s, cfg) }));

// body: a POST /api/manager body. Sets each switch it names on config; a value outside the list throws bad(message).
export function applyRuleSwitches(body, config, bad) {
  for (const s of RULE_SWITCHES) {
    const v = body?.[s.key];
    if (v === undefined) continue;
    if (!s.values.includes(v)) throw bad(`${s.key} must be one of: ${s.values.join(', ')}`);
    config[s.key] = v;
  }
  // { ruleOff: { id, off: true|false } }: one rule line off or back on
  const r = body?.ruleOff;
  if (r !== undefined) {
    if (!r || !(r.id in RULE_LINES) || typeof r.off !== 'boolean') throw bad(`ruleOff must be { id: one of ${Object.keys(RULE_LINES).join(', ')}, off: true|false }`);
    const off = new Set(rulesOffOf(config));
    if (r.off) off.add(r.id); else off.delete(r.id);
    config.rulesOff = [...off];
  }
  return config;
}
