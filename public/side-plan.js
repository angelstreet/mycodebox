// The plan of the session list (TASK-280, mockup docs/mockups/bots-in-sidebar.html): which header and which row comes where.
// Bots are sessions of the list (owner 2026-12-05): one per project, the first row of its project group, and the sessions a
// bot started sit under it like threads. Pinned bots and Pinned sessions are two groups on top. The bot icon of the list
// header is a filter: on, the list holds only the bots and their threads, under a Shared row. Pure: app.js turns the plan into rows.

// A session started by a bot records `bot:<id>` as its starter (cbsession with CBSESSION_BY=bot:<id>): the bot it hangs under.
export const BOT_STARTER = /^bot:([a-z0-9][a-z0-9_-]{0,59})$/;
export const botOfStarter = (sb) => (typeof sb === 'string' && BOT_STARTER.test(sb) ? sb.slice(4) : null);

// names: the sessions in list order; visible: the names the filters let through; secOf(name): 'pin' | 'g:<group>' | 'other';
// groupNames: the group sections in order; manual: the owner's named groups; bots: [{ id, project }] (enabled bots only);
// botOf(name): the bot that started the session, or null; projectOf(name); botsOnly: the bot filter keeps only the bots
// and their threads; botsHidden: the other half of that filter, every row but the bots and their threads.
export function sidePlan({ names = [], visible = new Set(names), layout = {}, secOf, groupNames = [], manual = new Set(), filtered = false,
  bots = [], botOf = () => null, botsOnly = false, botsHidden = false } = {}) {
  const L = { pins: [], botPins: [], collapsed: [], groupBy: '', ...layout };
  const botIds = new Set(bots.map((b) => b.id));
  const groups = new Set(groupNames);
  // a thread is a session whose bot is listed; a pinned session stays in Pinned sessions (its pin wins)
  const threadOf = (n) => { const b = botOf(n); return b && botIds.has(b) && !L.pins.includes(n) ? b : null; };
  const botSec = (b) => (L.botPins.includes(b.id) ? 'botpin' : groups.has(b.project || '') ? `g:${b.project}` : 'bots');
  const hasBotIn = (key) => !botsHidden && bots.some((b) => botSec(b) === key);
  const sections = [];
  if (hasBotIn('botpin')) sections.push({ key: 'botpin', title: 'Pinned bots', icon: 'bot' });
  if (L.pins.length) sections.push({ key: 'pin', title: hasBotIn('botpin') ? 'Pinned sessions' : 'Pinned' });
  if (hasBotIn('bots')) sections.push({ key: 'bots', title: 'Bots', icon: 'bot' });
  for (const g of groupNames) sections.push({ key: `g:${g}`, title: g, group: manual.has(g) ? g : '' });
  const withHeaders = sections.length > 0;
  if (withHeaders) sections.push({ key: 'other', title: 'Other' });
  const plan = [];
  // the bot filter is the bot list: it opens with the Shared row (the setup every bot uses, Phase S)
  if (botsOnly && bots.length) plan.push({ shared: true });
  for (const sec of (withHeaders ? sections : [{ key: 'other' }])) {
    const secBots = botsHidden ? [] : bots.filter((b) => botSec(b) === sec.key);   // the hidden filter drops the bots and, with them, their threads
    const own = names.filter((n) => secOf(n) === sec.key && !threadOf(n));
    const kept = botsOnly ? [] : own;                                   // the bot filter keeps only the bots and their threads
    const members = kept.filter((n) => visible.has(n));
    const threadsOf = (b) => names.filter((n) => threadOf(n) === b.id);
    const threads = secBots.flatMap(threadsOf);                          // a header counts the bots and their threads too
    const total = kept.length + secBots.length + threads.length;
    const shown = members.length + secBots.length + threads.filter((n) => visible.has(n)).length;
    // same rules as before bots: Other and an empty project section have no header, a filter drops a header with nothing shown;
    // the bot filter drops every section without a bot
    const showHdr = withHeaders && !(botsOnly && !secBots.length) && !(sec.key === 'other' && !total)
      && !(sec.key.startsWith('g:') && !total && L.groupBy === 'project') && !(filtered && !shown);
    if (showHdr) plan.push({ hdr: sec, count: shown === total ? String(total) : `${shown}/${total}` });
    const closed = L.collapsed.includes(sec.key);
    for (const b of secBots) {
      plan.push({ bot: b.id, sec: sec.key, closed });
      for (const n of threadsOf(b)) if (visible.has(n)) plan.push({ name: n, sec: sec.key, closed, thread: b.id });
    }
    for (const n of members) plan.push({ name: n, sec: sec.key, closed });
  }
  return plan;
}
