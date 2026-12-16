import test from 'node:test';
import assert from 'node:assert/strict';
import { pageHtml, providerCardsHtml, tilesHtml, qualityHtml, agentsHtml, projectsHtml, sessionsHtml, sessionHistHtml, quotaHtml, providersHtml, volumeHtml, speedTimeHtml, usageTableHtml, tokensHtml, trendHtml, usdCell, esc, lastDays, modelAgent, pageScore, loadFeeds, cacheUsage, clearUsageCache, NOT_MODIFIED } from '../public/usage-view.js';

// The page renders pure HTML over the same payloads the sheet reads, so every assertion here is on a string.
const NOW = Date.now();
const day = (n) => new Date(NOW - n * 86400000).toISOString().slice(0, 10);

const usage = (o = {}) => ({
  generatedAt: new Date(NOW).toISOString(),
  windowDays: 14,
  today: {
    total: { cost: 4.5, unpriced: 0, turns: 22, input: 552, output: 83000, total: 41480000, cache_read: 40400000, cache_creation: 295000 },
    perAgent: { claude: { total: 40000000, cost: 4.2, input: 500, output: 80000, cache_read: 39000000, cache_creation: 290000 }, minimax: { total: 1480000, cost: 0.3, input: 52, output: 3000, cache_read: 1400000, cache_creation: 5000 } },
    perModel: { 'claude-opus-5': { agent: 'claude', total: 40000000, cost: 4.2, input: 500, output: 80000, cache_read: 39000000, cache_creation: 290000 } },
    perProject: { virtualpytest: { total: 30000000, cost: 3, input: 400, output: 70000, cache_read: 29000000, cache_creation: 250000 } },
    // deliberately no perSession: the live summary's `today` has none (only perAgent/perModel/perProject/total)
  },
  perDay: { [day(0)]: { total: 41480000 }, [day(1)]: { total: 20000000 }, [day(2)]: { total: 1000 } },
  perDayModel: { [day(0)]: { 'claude-opus-5': { total: 40000000, cost: 4.2 } }, [day(1)]: { 'claude-opus-5': { total: 20000000, cost: 2 } } },
  ...o,
});

const row = (o = {}) => ({ session: 'dev1', project: 'virtualpytest', agent: 'claude', tokens: 1000, in: 10, out: 20, cr: 30, cw: 40, cost: 1, unpriced: 0, turns: 2, models: ['claude-opus-5'], days: {}, outlier: null, ...o });
const ui = (o = {}) => ({ view: 'overview', dim: 'model', range: 7, selDay: null, f: { agent: '', project: '', q: '' }, openAgents: new Set(), ...o });

const score = { score: 22, components: { quality: null, coverage: 0.44, efficiency: 0 }, claude_weekly_pct: 88, claude_today_pct: 5, budget: { claudeWeeklyPct: 10 }, days: [{ day: day(1), score: 10 }, { day: day(0), score: 22 }] };

test('escaping and date helpers', () => {
  assert.equal(esc('<a "x">'), '&lt;a &quot;x&quot;&gt;');
  assert.equal(lastDays(3, NOW).length, 3);
  assert.equal(lastDays(1, NOW)[0], new Date(NOW).toISOString().slice(0, 10));
  assert.equal(modelAgent('claude-opus-5'), 'claude');
  assert.equal(modelAgent('gpt-5'), 'codex');
  assert.equal(modelAgent('MiniMax-M3'), 'minimax');
  assert.equal(modelAgent('something-else'), 'other');
});

test('cost is never shown as $0 for an unpriced model, a partial price is marked, and an estimate is tagged', () => {
  assert.match(usdCell(null), /&mdash;/);
  assert.equal(usdCell(12.5), '$12.50');
  assert.match(usdCell(4.5, true), /~\<\/sup>/);   // lower bound
  assert.doesNotMatch(usdCell(4.5), /~/);
  assert.match(usdCell(4.5, false, true), /~est\./);
  assert.match(usdCell(4.5, false, true), /OpenRouter list price/);
  assert.doesNotMatch(usdCell(4.5), /~est\./);
  assert.match(usdCell(4.5, true, true), /~\<\/sup>.*~est\./);   // both markers can show
});

test('an estimated cost carries ~est. next to it in the tiles, the agent/model rows and the providers', () => {
  const u = usage();
  u.today.total.est = 3;
  u.today.perAgent.claude.est = 2;
  u.today.perModel['claude-opus-5'].est = 2;
  u.today.perModel['gpt-6.1-sol'] = { agent: 'codex', total: 1000, cost: 0.5, input: 1, output: 2, cache_read: 3, cache_creation: 4, est: 1 };
  assert.match(tilesHtml(u, 'today', score, [row()]), /\$4\.50<sup[^>]*>~est\./);
  const open = agentsHtml(u, 'today', [row()], ui({ openAgents: new Set(['claude']) }));
  assert.match(open, /\$4\.20<sup[^>]*>~est\./);
  assert.match(open, /claude-opus-5[\s\S]*?~est\./);
  const prov = providersHtml(u, 'today', [], ui());
  assert.match(prov, /\$4\.20<sup[^>]*>~est\./);
  // a cost with no estimated turn keeps the plain cell
  const clean = usage();
  clean.today.total.est = 0;
  assert.doesNotMatch(tilesHtml(clean, 'today', score, [row()]), /~est\./);
});

test('a filtered page keeps the ~est. tag of the remaining session rows', () => {
  const rows = [row({ agent: 'minimax', session: 'm1', cost: 2, est: 2 })];
  const h = tilesHtml(usage(), 'today', score, rows, ui({ f: { agent: 'minimax', project: '', q: '' } }));
  assert.match(h, /\$2\.00<sup[^>]*>~est\./);
  assert.match(providersHtml(usage(), 'today', rows, ui({ f: { agent: 'minimax', project: '', q: '' } })), /~est\./);
});

test('headline tiles: tokens, cost, cache, sessions, each with its own sub-line', () => {
  const h = tilesHtml(usage(), 'today', score, [row({ session: 'dev1' }), row({ session: 'dev2' })]);
  assert.match(h, /uv-tiles/);
  assert.match(h, /Tokens/); assert.match(h, /API-equivalent cost/);
  assert.match(h, /Cache hit/); assert.match(h, /Sessions/);
  assert.match(h, /41\.5M/, 'today total formatted');           // 41.48M
  assert.match(h, /\$4\.50/);                                   // priced total
  assert.match(h, /40\.4M/, 'cache read');                       // 40.4M
  assert.match(h, /list prices, not money spent/);              // the cost is API-equivalent
  assert.match(h, /22 turns/);
});

test('the session tile counts distinct sessions from the rows, not today.perSession', () => {
  // the live summary's `today` has no perSession key (only perAgent/perModel/perProject/total), so counting
  // from it always showed 0; the rows are the source, and they also make the tile follow the active filters
  const u = usage();
  assert.equal(u.today.perSession, undefined, 'fixture mirrors the real shape');
  assert.match(tilesHtml(u, 'today', score, [row({ session: 'a' }), row({ session: 'a' }), row({ session: 'b' })]), /Sessions<\/span><b class="uv-v">2</);
  assert.match(tilesHtml(u, 'today', score, []), /Sessions<\/span><b class="uv-v">0</);
});

test('a delta is shown against the previous window, and never against a zero baseline as a %', () => {
  const u = usage({ perDay: { [day(0)]: { total: 200 }, [day(1)]: { total: 100 } } });
  assert.match(tilesHtml(u, 'today', null), /▲ 100%/);
  const flat = usage({ perDay: { [day(0)]: { total: 100 }, [day(1)]: { total: 100 } } });
  assert.doesNotMatch(tilesHtml(flat, 'today', null), /NaN|Infinity/);
  const fresh = usage({ perDay: { [day(0)]: { total: 100 } } });
  assert.match(tilesHtml(fresh, 'today', null), /new today/);    // no previous day, so "new" not a percentage
});

test('quality is its own row, and the plan line is always stated', () => {
  const h = qualityHtml(score);
  assert.match(h, /Quality/); assert.match(h, /Coverage/); assert.match(h, /Efficiency/);
  assert.match(h, />22<\/b>/);                                    // score
  assert.match(h, /44%/, 'coverage 44%');
  assert.match(h, /&mdash;/, 'quality is unknown, not 0%');
  assert.match(h, /88\.0 % of the week/);                          // plan line
  assert.equal(qualityHtml(null), '', 'no scorecard means no quality row');
});

test('agent table: one row per agent with real columns, models nested on demand', () => {
  const h = agentsHtml(usage(), 'today', [row()], ui());
  assert.match(h, /Per Models/);
  assert.match(h, /cache r/); assert.match(h, /API-equiv\./);
  assert.match(h, /claude/);
  assert.doesNotMatch(h, /claude-opus-5/, 'models are hidden until expanded');
  const open = agentsHtml(usage(), 'today', [row()], ui({ openAgents: new Set(['claude']) }));
  assert.match(open, /claude-opus-5/, 'expanded shows the model');
  assert.match(open, /uv-models/);
});

test('agent rows escape a hostile name and never emit raw markup', () => {
  const u = usage();
  u.today.perAgent = { '<img src=x>': { total: 10, cost: 1, input: 1, output: 1, cache_read: 0, cache_creation: 0 } };
  const h = agentsHtml(u, 'today', [], ui());
  assert.doesNotMatch(h, /<img src=x>/);
  assert.match(h, /&lt;img src=x&gt;/);
});

test('projects: a share bar per project that adds up to the shown total', () => {
  const h = projectsHtml(usage(), 'today', [], ui());
  assert.match(h, /Projects/);
  assert.match(h, /uv-bar/);
  assert.match(h, /virtualpytest/);
  assert.match(h, /100%/, 'a single project is 100% of the total');
});

test('projects under 10M tokens fold into one others row with their summed split', () => {
  const u = usage();
  u.today.perProject = {
    big: { total: 12000000, input: 1, output: 2, cache_read: 3, cache_creation: 4 },
    small1: { total: 4000000, input: 10, output: 20, cache_read: 30, cache_creation: 40 },
    small2: { total: 1000000, input: 100, output: 200, cache_read: 300, cache_creation: 400 },
  };
  const h = projectsHtml(u, 'today', [], ui());
  assert.match(h, />big</);
  assert.doesNotMatch(h, />small1</);
  assert.doesNotMatch(h, />small2</);
  assert.match(h, /others \(2 projects\)/);
  assert.match(h, /5\.0M/, 'the folded row shows the summed total');
  assert.match(h, /in 110/, 'the folded row sums the token split');
  assert.match(h, /across 3/, 'the header counts the real projects');
});

test('a single small project stays a row, and a project filter is never folded', () => {
  const u = usage();
  u.today.perProject = { big: { total: 12000000 }, only: { total: 5000000, input: 1, output: 2, cache_read: 3, cache_creation: 4 } };
  const h = projectsHtml(u, 'today', [], ui());
  assert.match(h, />only</);
  assert.doesNotMatch(h, /others \(1 project\)/);
  const filtered = projectsHtml(u, 'today', [], ui({ f: { agent: '', project: 'only', q: '' } }));
  assert.match(filtered, />only</);
  assert.doesNotMatch(filtered, /others/);
});

test('providers: rolls up per-model usage by provider', () => {
  const h = providersHtml(usage(), 'today', [], ui());
  assert.match(h, /Per Providers/);
  assert.match(h, /Claude/);
  assert.match(h, /40.0M/);
});

test('the providers are the APIs that served the calls: MiniMax, OpenRouter and Codex, never the CLI names', () => {
  // mycodebox runs unified Claude Code seats: one seat serves several providers at once, so the seat
  // (the CLI) is not the provider. The model name says which API served the call (owner 2026-12-04).
  const perModel = {
    'claude-opus-5-5': { agent: 'claude', total: 40000000, cost: 4.2, input: 500, output: 80000, cache_read: 39000000, cache_creation: 290000 },
    'MiniMax-M3': { agent: 'claude', total: 2500000000, cost: null, input: 10, output: 20, cache_read: 0, cache_creation: 0, unpriced: 2 },
    'openrouter/deepseek/deepseek-v4.1-flash': { agent: 'opencode', total: 455000000, cost: null, input: 10, output: 20, cache_read: 0, cache_creation: 0, unpriced: 2 },
    'gpt-6.1-sol': { agent: 'codex', total: 424000000, cost: 3, input: 10, output: 20, cache_read: 0, cache_creation: 0 },
  };
  const h = providersHtml({ today: { perModel } }, 'today', [], ui());
  assert.match(h, /<b>MiniMax<\/b><span class="dim">1 model<\/span>/, 'MiniMax on a Claude Code seat is MiniMax');
  assert.match(h, /<b>OpenRouter<\/b><span class="dim">1 model<\/span>/);
  assert.match(h, /<b>Codex<\/b><span class="dim">1 model<\/span>/);
  assert.match(h, /<b>Claude<\/b><span class="dim">1 model<\/span>/, 'Claude keeps its own model only');
  assert.doesNotMatch(h, /Anthropic/, 'the seat is not the provider');
  assert.doesNotMatch(h, /Manager/, 'the manager is not a provider');
});

test('sections are collapsible and remember open state', () => {
  const closed = agentsHtml(usage(), 'today', [row()], ui({ open: new Set() }));
  assert.match(closed, /collapsed/);
  assert.match(closed, /aria-expanded="false"/);
  const open = agentsHtml(usage(), 'today', [row()], ui());
  assert.doesNotMatch(open, /collapsed/);
  assert.match(open, /aria-expanded="true"/);
  assert.match(open, /Per Models/);
});

test('sessions: a row per session, live ones are clickable, outliers are flagged', () => {
  const rows = [row({ session: 'dev1' }), row({ session: 'dev2', outlier: '6x the project median per hour' })];
  const h = sessionsHtml(rows, ui(), (n) => n === 'dev1');
  assert.match(h, /dev1/); assert.match(h, /dev2/);
  assert.match(h, /data-open="dev1"/, 'a live session links to the card');
  assert.doesNotMatch(h, /data-open="dev2"/, 'a stopped session is not clickable');
  assert.match(h, /outlier: 6x the project median/, 'the outlier reason is readable');
  assert.match(sessionsHtml([], ui(), () => false), /no session matches/);
});

test('per-session chart: one stacked bar per session, all on a single chart, showing the repartition', () => {
  const rows = [
    row({ session: 'big', tokens: 124000000, cr: 124000000, in: 2000000, out: 375000, cw: 0 }),
    row({ session: 'small', tokens: 1000, cr: 0, in: 1000, out: 0, cw: 0 }),
  ];
  const h = sessionHistHtml(rows);
  assert.match(h, /Per Sessions/);
  assert.match(h, /uv-sessinner/);
  assert.match(h, /uv-sessaxis/);
  assert.equal((h.match(/class="uv-sesscol"/g) || []).length, 2, 'one column per session in the same chart');
  assert.match(h, /cache r/); assert.match(h, /cache w/);
  assert.match(h, /124\.0M/);
  assert.match(h, /title="big:/, 'each bar names its session and split');
  assert.equal(sessionHistHtml([]), '', 'no sessions means no section');
  assert.doesNotMatch(sessionHistHtml(rows), /undefined|NaN/);
  assert.match(sessionHistHtml(rows), /uv-sec collapsed/, 'collapsed unless it is in ui.open');
  assert.match(sessionHistHtml(rows, ui({ open: new Set() })), /uv-sec collapsed/, 'closed when ui.open has other keys');
  assert.doesNotMatch(sessionHistHtml(rows, ui({ open: new Set(['sesshist']) })), /uv-sec collapsed/, 'opens from ui.open');
});

test('token volume: grouped bars (never stacked), and the selected day table', () => {
  const h = volumeHtml(usage(), '14d', ui({ selDay: day(0) }), []);
  assert.match(h, /Token volume/);
  assert.match(h, /uv-gbars/); assert.match(h, /uv-key/, 'a colour key, the numbers live in the table');
  assert.match(h, /data-cday=/, 'each day is selectable');
  assert.match(h, /data-dim="provider"/);
  assert.doesNotMatch(h, /uv-stack/, 'the bars are not stacked');
  // a missing perDayModel must say so instead of throwing
  const noSplit = volumeHtml(usage({ perDayModel: null }), '14d', ui(), []);
  assert.match(noSplit, /tailer/);
});

test('every bar of a day has its own height: the series read side by side, not on top of each other', () => {
  const u = usage({ perDayModel: { [day(0)]: { 'claude-opus-5': { total: 40000000 }, 'gpt-5': { total: 10000000 } } } });
  const h = volumeHtml(u, '14d', ui({ dim: 'model' }), []);
  const bars = h.match(/<i style="height:[\d.]+%;background:[^"]+"><\/i>/g) || [];
  assert.ok(bars.length >= 2, `one bar per series, got ${bars.length}`);
  const heights = bars.map((b) => Number(b.match(/height:([\d.]+)%/)[1]));
  assert.ok(new Set(heights).size > 1, 'the two series do not share one height');
});

test('the provider split rolls the models up; the model split keeps them apart', () => {
  const u = usage({ perDayModel: { [day(0)]: { 'claude-opus-5': { total: 40000000 }, 'gpt-5': { total: 10000000 } } } });
  const prov = volumeHtml(u, '14d', ui({ dim: 'provider' }), []);
  assert.match(prov, /Claude/); assert.match(prov, /Codex/);
  assert.doesNotMatch(prov, /gpt-5/, 'the model name is not the series of the provider split');
  const model = volumeHtml(u, '14d', ui({ dim: 'model' }), []);
  assert.match(model, /claude-opus-5/); assert.match(model, /gpt-5/);
  assert.doesNotMatch(model, />Codex</, 'the provider split is not mixed into the model split');
});

test('output speed: the average tok/s of every day, per provider or model', () => {
  const u = usage({ speed: { unit: 'tok/s', minOutput: 50, perDay: {
    [day(0)]: { byAgent: { claude: { calls: 2, tokens: 900, genMs: 10000, avg: 90 } }, byModel: { 'claude-opus-5': { calls: 2, tokens: 900, genMs: 10000, avg: 90 } }, overall: { calls: 2, tokens: 900, genMs: 10000, avg: 90 } },
  } } });
  const h = speedTimeHtml(u, '14d', ui({ dimSpeed: 'provider' }), []);
  assert.match(h, /Token speed/);
  assert.match(h, /uv-gbars/);
  assert.match(h, /Claude<\/span>/, 'the provider is the series');
  assert.match(h, /90/, 'the average speed of the day');
  assert.match(h, /data-dim-speed="model"/, 'the speed graph has its own split');
  assert.doesNotMatch(h, /calls &middot; out/, 'counts and speeds no longer share the legend (owner 2026-12-07)');
  // an older tailer has no per-day speed: it says so instead of drawing nothing
  assert.match(speedTimeHtml(usage(), '14d', ui(), []), /tailer/);
  // the speed graph stands on its own data: it draws without the volume split
  const noVolume = speedTimeHtml(usage({ perDayModel: null, speed: { unit: 'tok/s', minOutput: 50, perDay: {
    [day(0)]: { overall: { calls: 2, tokens: 900, genMs: 10000, avg: 90 }, byModel: { 'claude-opus-5': { calls: 2, tokens: 900, genMs: 10000, avg: 90 } } },
  } } }), '14d', ui(), []);
  assert.match(noVolume, /Token speed/);
  assert.match(noVolume, /Claude<\/span>/);
  // a rate is a rate: 1500 tok/s is never shortened to "2k"
  const fast = speedTimeHtml(usage({ speed: { unit: 'tok/s', minOutput: 50, perDay: {
    [day(0)]: { overall: { calls: 1, tokens: 1500, genMs: 1000, avg: 1500 }, byModel: { 'claude-opus-5': { calls: 1, tokens: 1500, genMs: 1000, avg: 1500 } } },
  } } }), '14d', ui(), []);
  assert.match(fast, /title="[^"]*Claude 1500/, 'the speed keeps its exact value');
  assert.doesNotMatch(fast, /Claude 2k/, 'a rate is never shortened like a token count');
});

test('output speed: a vendor/model id is OpenRouter, with its own pooled speed', () => {
  const u = usage({ speed: { unit: 'tok/s', minOutput: 50, perDay: {
    [day(0)]: { overall: { calls: 2, tokens: 1500, genMs: 2000, avg: 750 }, byModel: {
      'claude-opus-5': { calls: 1, tokens: 1000, genMs: 1000, avg: 1000 },
      'nvidia/nemotron-3-super': { calls: 1, tokens: 500, genMs: 1000, avg: 500 },
    } },
  } } });
  const h = speedTimeHtml(u, '14d', ui({ dimSpeed: 'provider' }), []);
  assert.match(h, /OpenRouter/, 'a vendor/model id is listed as OpenRouter');
  assert.doesNotMatch(h, /Other/);
  assert.match(h, /OpenRouter 500/, 'and it keeps its own speed, not an empty series');
  assert.match(h, /Claude 1000/, 'the named provider keeps its own speed');
});

test('usage and speed table: every provider, its models by full name, tokens and tok/s in their own columns', () => {
  const u = usage({
    perDayModel: { [day(0)]: { 'claude-opus-5': { total: 60000000 }, 'opencode-go/deepseek-v4.1-flash': { total: 30000000 }, 'MiniMax-M3': { total: 9000000 }, 'minimax-m3': { total: 1000000 }, unknown: { total: 0 } } },
    speed: { unit: 'tok/s', minOutput: 50, perDay: { [day(0)]: { overall: { calls: 4, tokens: 4000, genMs: 40000, avg: 100 }, byModel: {
      'claude-opus-5': { calls: 2, tokens: 2000, genMs: 10000, avg: 200 },
      'opencode-go/deepseek-v4.1-flash': { calls: 1, tokens: 800, genMs: 10000, avg: 80 },
      'MiniMax-M3': { calls: 1, tokens: 1200, genMs: 20000, avg: 60 },
    } } } },
  });
  const h = usageTableHtml(u, 'today', ui());
  assert.match(h, /Speed \(tok\/s\)/); assert.match(h, /Tokens &middot; share/); assert.match(h, /Calls/);
  assert.match(h, /<b>OpenCode<\/b>/, 'OpenCode has its own row');
  assert.match(h, /<span class="ut-model"[^>]*>deepseek-v4\.1-flash-1214<\/span>/, 'the model shows the coherent 1214 name');
  assert.match(h, /<b>30\.0M<\/b>/, 'OpenCode shows its usage');
  assert.match(h, /<b>80<\/b>/, 'and its speed');
  assert.match(h, /<b>Codex<\/b><\/div><div class="ut-none dim">no usage/, 'a provider with nothing is one dim line');
  assert.equal((h.match(/>MiniMax-M3</g) || []).length, 1, 'two spellings of one model are one row');
  assert.match(h, /<b>10\.0M<\/b>/, 'and their tokens add up');
  assert.match(h, /<b>100\.0M<\/b>/, 'the total');
  assert.doesNotMatch(h, /NaN|undefined|>unknown</);
  // a day picked on the 14-day charts narrows the table; no pick = the whole range
  assert.match(usageTableHtml(u, '14d', ui({ range: 14 })), /last 14 days/);
  assert.match(usageTableHtml(u, '14d', ui({ range: 14, selDay: day(0) })), /click the day again/);
  // the Tokens tab: the table alone today, the two charts over time on the range
  assert.doesNotMatch(tokensHtml(u, 'today', ui(), []), /uv-gbars/);
  assert.match(tokensHtml(u, '14d', ui({ range: 14 }), []), /uv-gbars[\s\S]*Usage and speed/);
  assert.match(usageTableHtml({}, 'today', ui()), /tailer/);
});

test('trending: model / provider / session splits over the tab range, the top rows charted, clicks narrow to a comparison', () => {
  const hour = (n) => new Date(NOW - n * 3600000).toISOString().slice(0, 13);
  const u = usage({
    perHourModel: { [hour(0)]: { 'MiniMax-M3': 5000000, 'MiniMax-M3.1-Flash': 1000000 }, [hour(3)]: { 'claude-opus-5': 2000000, 'gpt-6-sol': 0 }, [hour(30)]: { 'gpt-5': 9000000 } },
    perSession: [{ id: 't1', session: 'alpha', project: 'p', agent: 'claude', hours: { [hour(2)]: 3000000 }, days: { [day(0)]: { total: 3000000 } } },
      { id: 't2', session: 'beta', project: 'p', agent: 'minimax', hours: {}, days: { [day(3)]: { total: 7000000 } } }],
  });
  const m = trendHtml(u, 'today', ui());
  assert.match(m, /data-tdim="model"[^>]*>|uv-chip on" data-tdim="model"/);
  assert.doesNotMatch(m, /Trending|click models|per hour, last 24 hours/, 'no helper lines');
  assert.match(m, /data-tpick="MiniMax-M3"/);
  assert.doesNotMatch(m, /gpt-6-sol|gpt-5/, 'unused or older than 24 hours: not listed');
  assert.equal((m.match(/class="uv-col/g) || []).length, 24, 'one column per hour');
  assert.equal((m.match(/<i style="height/g) || []).length, 3, 'every used model is charted by default');
  const pick = trendHtml(u, 'today', ui({ trendPick: new Set(['MiniMax-M3', 'claude-opus-5']) }));
  assert.equal((pick.match(/<i style="height/g) || []).length, 2, 'two picks compared');
  assert.match(pick, /data-tpick="MiniMax-M3" aria-pressed="true"/);
  // provider: the two MiniMax models add up to one row
  const pv = trendHtml(u, 'today', ui({ trendDim: 'provider' }));
  assert.match(pv, /<b>MiniMax<\/b><span class="dim">2 models/);
  assert.match(pv, /<b>6\.0M<\/b>/);
  // colours: the sidebar badge colours, a second model of one provider a shade of it
  assert.match(pv, /background:#c08cf0"><\/i><span class="uv-tn"><b>MiniMax</, 'MiniMax in its badge purple');
  assert.match(pv, /background:#d97757"><\/i><span class="uv-tn"><b>Claude</, 'Claude in its badge orange');
  assert.match(m, /background:#c08cf0"><\/i><span class="uv-tn"><b>MiniMax-M3</);
  assert.doesNotMatch(m, /background:#c08cf0"><\/i><span class="uv-tn"><b>MiniMax-M3\.1-Flash/, 'the second MiniMax model is a shade, not the same colour');
  // session: per hour today, per day on 14 days
  const st = trendHtml(u, 'today', ui({ trendDim: 'session' }));
  assert.match(st, /<b>alpha<\/b>/); assert.doesNotMatch(st, /<b>beta<\/b>/, 'a session idle in the 24 hours is not listed');
  const s14 = trendHtml(u, '14d', ui({ trendDim: 'session', range: 14 }));
  assert.match(s14, /<b>beta<\/b>[\s\S]*<b>alpha<\/b>/, 'biggest first over 14 days');
  assert.equal((s14.match(/class="uv-col/g) || []).length, 14);
  const s7 = trendHtml(u, '14d', ui({ trendDim: 'session', range: 7 }));
  assert.equal((s7.match(/class="uv-col/g) || []).length, 7, 'the 7d chip charts 7 days');
  assert.match(s7, /uv-chip on" data-range="7"/);
  assert.doesNotMatch(m, /data-cday/, 'the chart does not pick a day');
  assert.match(trendHtml(usage({ perDayModel: null }), '14d', ui()), /tailer/);
  assert.match(trendHtml(usage(), 'today', ui()), /tailer/, 'an old tailer without perHourModel says so');
  assert.match(trendHtml(usage({ perSession: [{ id: 'x', days: {} }] }), 'today', ui({ trendDim: 'session' })), /tailer/, 'nor session hours');
});

test('quota: a full plan gets a red dot, a plan with headroom keeps the agent colour', () => {
  const q = { plans: [
    { plan: 'codex', label: 'Codex', windows: [{ name: '5h', usedPercent: 100 }] },
    { plan: 'minimax', label: 'MiniMax', windows: [{ name: '5h', usedPercent: 40 }] },
    { plan: 'claude', label: 'Claude', accounts: [{ id: 'a', windows: [{ name: 'week', usedPercent: 100 }] }, { id: 'b', windows: [{ name: 'week', usedPercent: 10 }] }] },
  ] };
  const h = quotaHtml(q, null);
  assert.match(h, /<i class="adot codex full" role="img" aria-label="full" title="full">/);
  assert.match(h, /<i class="adot minimax"><\/i>/);
  assert.match(h, /<i class="adot claude"><\/i>/, 'one full seat leaves the plan usable');
});

test('quota: a plan per agent with the window, the percentage and the reset', () => {
  const reset = Math.floor((NOW + 3600000) / 1000);
  const q = { plans: [{ plan: 'claude', label: 'Claude Max', windows: [{ name: 'week', usedPercent: 88, resetsAt: reset }] }, { plan: 'codex', error: 'login expired' }] };
  const h = quotaHtml(q, { credits: { ok: true, balance: 42 } });
  assert.match(h, /Per Quota/);
  assert.match(h, /88%/);
  assert.match(h, /resets/);
  assert.match(h, /login expired, open mcode once/, 'an expired login is explained, not shown as 0%');
  assert.match(h, /Jev credits[\s\S]*\$42\.00/, 'Jev credits');
  assert.doesNotMatch(h, /object Object/);
  assert.match(quotaHtml(q, { credits: { ok: true, balance: -1.5 } }), /-\$1\.50/);
  for (const credits of [{ ok: false, error: 'server not configured' }, { ok: true, balance: null }, null]) assert.doesNotMatch(quotaHtml(q, { credits }), /Jev credits/);
  assert.match(quotaHtml(null, null), /no quota reading yet/);
});

test('the page wires the tabs, the nav and the filters', () => {
  const h = pageHtml({ usage: usage(), tab: 'today', score, jev: null, quota: null, ui: ui(), rows: [row()], live: () => false, links: { langfuse: 'https://x.example' } });
  assert.match(h, /uv-root/);
  assert.match(h, /data-tab="today".*?data-tab="14d"/s);
  for (const v of ['overview', 'time', 'trend', 'sessions']) assert.match(h, new RegExp(`data-view="${v}"`));
  assert.doesNotMatch(h, /data-view="minimax"/, 'the MiniMax tab is gone');
  const stale = pageHtml({ usage: usage(), tab: 'today', score, jev: null, quota: null, ui: ui({ view: 'minimax' }), rows: [row()], live: () => false });
  assert.match(stale, /data-view="overview"[^>]*>Overview/, 'a stored MiniMax view falls back to the overview');
  assert.doesNotMatch(stale, /MiniMax usage/);
  assert.match(h, />Tokens</, 'the tab reads Tokens');
  assert.doesNotMatch(h, /Over time/, 'the old name is gone');
  assert.match(h, /data-f="agent"/); assert.match(h, /data-f="project"/); assert.match(h, /data-f="q"/);
  assert.doesNotMatch(h, /Langfuse/, 'langfuse link moved to the sheet header, not the page head');
  assert.match(h, /Per Models/);
  assert.match(h, /Quality/, 'the quality row is on the overview');
});

test('a session filter narrows the agents table instead of widening it', () => {
  const u = usage();
  const narrowed = agentsHtml(u, 'today', [row({ session: 'dev1', models: ['claude-opus-5'] })], ui({ f: { agent: '', project: '', q: 'dev1' }, openAgents: new Set(['claude']) }));
  // the model list comes from the filtered rows, and is marked unpriced (nocost) because perModel is global
  assert.match(narrowed, /claude-opus-5/);
  assert.match(narrowed, /uv-models/);
  // the agent name is still the subscription key, so its plan label is legitimate
  assert.match(narrowed, /Claude Max/);
  // without an agent/session filter the model list comes from perModel, and carries a cost
  const wide = agentsHtml(u, 'today', [row()], ui({ openAgents: new Set(['claude']) }));
  assert.match(wide, /claude-opus-5/);
  assert.match(wide, /\$4\.50|\$/);
});

test('an active filter narrows the tiles, not only the session list', () => {
  const rows = [row({ agent: 'codex', session: 'c1', tokens: 5000000, cost: 2 })];
  const h = tilesHtml(usage(), 'today', score, rows, ui({ f: { agent: 'codex', project: '', q: '' } }));
  assert.match(h, /5\.0M/, 'the filtered token sum, not the global 41.5M');
  assert.doesNotMatch(h, /41\.5M/);
  assert.match(h, /\$2\.00/, 'the filtered cost');
  assert.match(h, /filtered/);
});

test('an agent filter narrows the providers section to that provider', () => {
  const rows = [row({ agent: 'codex', models: ['gpt-5'] })];
  const h = providersHtml(usage(), 'today', rows, ui({ f: { agent: 'codex', project: '', q: '' } }));
  assert.match(h, /Codex/);
  assert.doesNotMatch(h, /Claude/, 'a non-selected provider is gone');
});

test('an agent filter narrows the quota section and hides the manager-wide Jev row', () => {
  const q = { plans: [{ plan: 'claude', label: 'Claude Max', windows: [{ name: 'week', usedPercent: 88 }] }, { plan: 'codex', label: 'ChatGPT Plus', error: 'login expired' }] };
  const h = quotaHtml(q, { credits: { ok: true, balance: 42 } }, ui({ f: { agent: 'codex', project: '', q: '' } }));
  assert.match(h, /ChatGPT Plus/);
  assert.doesNotMatch(h, /Claude Max/, 'the other agent plan is gone');
  assert.doesNotMatch(h, /Jev credits/, 'the manager budget is not an agent figure');
});

test('a non-claude agent filter hides the manager quality row', () => {
  const base = { usage: usage(), tab: 'today', score, jev: null, quota: null, live: () => false };
  const codex = pageHtml({ ...base, ui: ui({ f: { agent: 'codex', project: '', q: '' } }), rows: [row({ agent: 'codex' })] });
  assert.doesNotMatch(codex, /manager score/);
  const claude = pageHtml({ ...base, ui: ui({ f: { agent: 'claude', project: '', q: '' } }), rows: [row()] });
  assert.match(claude, /manager score/);
});

test('the page emits balanced markup (a stray closing tag nests content and only shows up visually)', () => {
  // regression: the bar markup closed the stack with </i> instead of </span>, which silently nested the x
  // label inside the stack so CSS could not move it below the bar
  const html = volumeHtml(usage(), '14d', ui(), []);
  const opens = (html.match(/<span\b/g) || []).length, closes = (html.match(/<\/span>/g) || []).length;
  assert.equal(opens, closes, `unbalanced <span>: ${opens} open vs ${closes} close`);
  const sOpen = (html.match(/<button\b/g) || []).length, sClose = (html.match(/<\/button>/g) || []).length;
  assert.equal(sOpen, sClose, `unbalanced <button>: ${sOpen} vs ${sClose}`);
});

test('the x label is a sibling of the bars, not inside them', () => {
  const html = volumeHtml(usage(), '14d', ui(), []);
  assert.match(html, /<\/span><span class="uv-x">/, 'the bars close before the label opens');
  assert.doesNotMatch(html, /<i[^>]*><\/span><span class="uv-x"/);
});

test('empty and stale states are explained rather than showing zeroes', () => {
  assert.match(pageHtml({ usage: null }), /loading/);
  const stale = usage({ generatedAt: new Date(NOW - 3 * 86400000).toISOString() });
  assert.match(pageHtml({ usage: stale, tab: 'today' }), /no usage today yet/);
  const noToday = usage({ today: null });
  assert.match(pageHtml({ usage: noToday, tab: 'today' }), /tailer/);
});
test('the quality row renders from the API reply shape { today, days }', () => {
  const s = pageScore({ today: score, days: [score], bugs: {} });
  assert.match(qualityHtml(s), /manager score/);
  assert.equal(pageScore(null), null);
});

test('loadFeeds: the first load paints on the usage summary and does not wait for a slow or failing optional feed', async () => {
  const gates = {}, v = {}, seen = [];
  const getJson = (url) => new Promise((ok, no) => { gates[url.split('?')[0]] = { ok, no }; });
  const tick = () => new Promise((r) => setImmediate(r));
  const paint = () => seen.push([!!v.usage, !!v.score, !!v.jev]);
  const done = loadFeeds(getJson, v, paint);
  gates['/api/usage'].ok({ today: {} }); await tick();
  assert.deepEqual(seen, [[true, false, false]], 'painted while both optional feeds are still open');
  gates['/api/manager/scorecard'].ok({ today: { score: 53 }, days: [] }); await tick();
  assert.deepEqual(seen.at(-1), [true, true, false]);
  gates['/api/jev-ai'].no(new Error('down'));
  gates['/api/grokbot-usage'].no(new Error('no snapshot'));
  await done;
  assert.equal(seen.length, 2, 'a failed feed paints nothing and breaks nothing');
  const again = loadFeeds(getJson, v, paint);
  gates['/api/usage'].ok({ today: {} }); await tick();
  gates['/api/manager/scorecard'].ok(null); await tick();
  assert.equal(seen.length, 2, 'a later load waits, so the open view is rebuilt once');
  gates['/api/jev-ai'].ok({});
  gates['/api/grokbot-usage'].ok({ ok: true, snapshot: { plan: 'Premium' } });
  await again;
  assert.equal(v.grokbot.plan, 'Premium');
  assert.equal(seen.length, 3);
});

test('loadFeeds: no usage summary still marks the page loaded', async () => {
  const v = {}; let n = 0;
  await loadFeeds(async (u) => { if (u === '/api/usage') throw new Error('404'); return null; }, v, () => n++);
  assert.equal(v.usage, null); assert.equal(v.loaded, true); assert.ok(n >= 1);
});

test('the Tokens tab: the two charts side by side, the badges on one line', () => {
  const u = usage({ speed: { unit: 'tok/s', minOutput: 50, perDay: {
    [day(0)]: { overall: { calls: 1, tokens: 1000, genMs: 1000, avg: 1000 }, byAgent: { claude: { calls: 1, tokens: 1000, genMs: 1000, avg: 1000 } }, byModel: { 'claude-opus-5': { calls: 1, tokens: 1000, genMs: 1000, avg: 1000 } } },
  } } });
  const h = pageHtml({ usage: u, tab: '14d', ui: ui({ view: 'time', dim: 'provider' }), rows: [row()], live: () => false });
  assert.match(h, /uv-cols/, 'the two sections sit in columns');
  assert.match(h, /Token volume/);
  assert.match(h, /Token speed/, 'the speed section is named after the volume one');
  assert.doesNotMatch(h, /Output speed/, 'the old name is gone from the Tokens tab');
  // the range badges follow the split badges, on the same line (no spacer pushing them to the far right)
  assert.match(h, /data-dim="agent">agent<\/button><button class="uv-chip[^"]*" data-range="7"/);
  assert.doesNotMatch(h, /<span class="grow"><\/span><button class="uv-chip" data-range/);
  // the two charts stand at the same height: neither section carries a row of its own before the chart
  assert.doesNotMatch(h, /uv-note-chart/, 'no helper note pushes one chart down');
});

test('the page carries no "older usage code" note and no seat name as a provider', () => {
  // owner 2026-12-04: "remove that sentence ... These numbers come from older usage code" and the providers
  // must be MiniMax / OpenRouter / Codex, not Anthropic / OpenCode / Manager
  const h = pageHtml({ usage: usage({ writer: { behind: true, startedAt: '2026-11-28T08:45:00Z' } }), tab: 'today', ui: ui(), rows: [row()], live: () => false });
  assert.doesNotMatch(h, /older usage code/);
  assert.doesNotMatch(h, /has not restarted/);
  assert.doesNotMatch(h, /Anthropic/);
  assert.doesNotMatch(h, />Manager</);
});

test('the page keeps the usage payload: it paints what it has and asks the server conditionally', async () => {
  const data = { today: { total: { cost: 1 } }, version: 'v-1' };
  cacheUsage(data, 'v-1');
  const v = {}, seen = [], asked = [];
  let release;
  const getJson = (url) => {
    asked.push(url);
    return url.startsWith('/api/usage') ? new Promise((r) => { release = r; }) : Promise.resolve(null);
  };
  const paint = () => seen.push(v.usage);
  const done = loadFeeds(getJson, v, paint);
  await new Promise((r) => setImmediate(r));
  assert.equal(v.usage, data, 'the cached numbers are on the page before the fetch answers');
  assert.ok(seen.length >= 1, 'it painted without waiting');
  assert.match(asked[0], /^\/api\/usage\?since=/, 'the refresh is conditional: it asks for what it does not have');
  release(NOT_MODIFIED);
  await done;
  assert.equal(v.usage, data, 'a 304 keeps the numbers it has');
  clearUsageCache();
});

test('provider cards: up front on the overview, badge colour, tokens and share, biggest first', () => {
  const u = usage({ today: { total: {}, perModel: { 'claude-opus-5': { total: 300, input: 0, output: 0, cache_read: 0, cache_creation: 0, cost: 1 }, 'MiniMax-M3': { total: 100, input: 0, output: 0, cache_read: 0, cache_creation: 0, cost: null } } } });
  const h = providerCardsHtml(u, 'today', [], ui());
  assert.match(h, /--pc:#d97757[\s\S]*Claude[\s\S]*75%[\s\S]*--pc:#c08cf0[\s\S]*MiniMax[\s\S]*25%/);
  assert.equal(providerCardsHtml(usage({ today: { perModel: {} } }), 'today', [], ui()), '', 'nothing used: no cards');
});
