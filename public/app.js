// Ghosty Sessions — app.js
// Mobile-first dev cockpit over tmux: card | grid | board, plus send dock.
// State-first UI: every session shows agent, state (working / needs you /
// idle / offline) and elapsed time. Custom names live in localStorage.

import { icon, hydrateIcons } from '/icons.js';
import { byPriority, PRIORITIES, DEFAULT_PRIORITY } from '/prio.js';
import { wireImageViewer, closeImageViewer } from '/image-viewer.js';
import { limitStopNote } from '/policy.js';
import { diskBannerView, diskDetailNote } from '/disk-banner.js';
import { mountBots, totalUnread } from '/bots-view.js';
import { dockBot, botBar, botReadsFiles, botSpeech } from '/dock-target.js';
import { sidePlan } from '/side-plan.js';
import { platformsBlocks, envLabel, hostLabel } from '/platforms-view.js';
import { stripSentEcho } from '/sent-echo.js';
import { claimAndNote } from '/lane-note.js';
import { closeBgAtNewlines } from '/term-sgr.js';
import { planPaint, holdRunningLine } from '/term-paint.js';
import { stripResizeHint, stripDiffPanel, tintOwnerPrompts } from '/pane-hints.js';
import { aiSenderOf, senderLabel, foldsPrompt } from '/prompt-sig.js';
import { MEDIA_LINE, mediaPathsIn, mediaRowHtml } from '/media-links.js';
import { fitAction, fitSatisfied, IDLE_MS } from '/fit-policy.js';
import { fitFont, canShrinkFont, isSettling } from '/fit-font.js';
import { registerFileLinks, registerUrlLinks, registerTapLinks } from '/term-links.js';
import { jevTabHtml, jevRowHtml, creditRowHtml, filtersHtml, decisionsHtml, creditChip } from '/jev-view.js';
import { mapIsStale } from '/map-view.js';
import { mountMapGraph } from '/map-graph.js';
import { projectName } from '/project-names.js';
import { apiCreditChips } from '/anthropic-chips.js';
import { runpodChip, fullPlanChip, grokbotChip, quotaErrorChip } from '/quota-chips.js';
import { quotaSheetHtml } from '/quota-sheet.js';
import { qLevel, OPENROUTER_LOW_USD, isAuthExpiredError } from '/quota-level.js';
import { needsDetail, needsDetailHtml } from '/needs-detail.js';
import { askedItems } from '/suggestion-offer.js';
import { createRefusal } from '/new-session-error.js';
import { audioChipHtml, wireAudioChips, setAudioSources, keepAudioChip } from '/audio-chip.js';
import { copyPromptButtonHtml, wireCopyPrompt, copyText } from '/copy-prompt.js';
import { codeBlockHtml, wireCodeCopy } from '/code-copy.js';
import { readerCopyButtonHtml, wireReaderCopy } from '/reader-copy.js';
import { firstSentenceOf, pinnedIndexOf } from '/reader-pin.js';
import { uploadOne, uploadType, UPLOAD_ACCEPT, UPLOAD_HINT } from '/upload.js';
import { createDictation, appendText } from '/dictate.js';
import { resourcesHtml } from '/resources-view.js';
import { isTextOnlyModel, allTextOnly } from '/agent-media.js';
import { cloudPictureNote, cloudLoginText, cpuOverload, startsInCloud, cpuCloudNote } from '/cloud-note.js';
import { renderMd } from '/md.js';
import { startDropdowns } from '/dropdown.js';
import { oldestAsk, namesAsk, promptBlockBefore } from '/ask-place.js';
import { decideReaderPaint, autoFullDue, autoFullDone } from '/reader-paint.js';
import { closingKind, goalStart, repeatedStatus } from '/reader-summary.js';
import { localScrollEnters, localScrollExits, flingVelocity, flingStep, ENTER_PX } from '/local-scroll.js';
import { chipModel, machinesOf, holdingsOf, blocksDeploy, shortResource, shortRef, leaseHolders, holderName, nameDevices } from '/platforms.js';
import { STATE_RANK, STATE_LABEL, isRoutineAlert, managerReasonOf, fmtAge, fmtAgeShort, listBadgeLabel, modelProvider } from '/state.js';
import { displayModelName } from '/model-names.js';
import { fmtTok, fmtUsd, sessionRows, topEntries, dayBars, summaryFresh, managerBlockHtml, claudeAccountChips, dockUsageHtml, sessionTokenChip, speedRows, providerOfModel, providerLabel, SUBSCRIPTION, OTHER_C, OTHERS, lastDays, modelAgent, byTok, tokLine, sumCost, groupRows, dimData, niceMax, sparkSvg, modelTrend } from '/usage.js';
import '/tip.js';
import { mountAskPopup } from '/ask-popup.js';
import { isOwnersTurn, unattachedAsks, shownState, asksForHold } from '/ask-model.js';
import { ownerHolds, holdWhy, storyOf, approveRequest, actionRequest } from '/integration-view.js';
import { askSummary, askLine, askOptionButtonsHtml, wireAskOptions } from '/manager-ask.js';
import { parkedRowsHtml, undeliveredRowsHtml } from '/parked-view.js';
import { tileHeadHtml, needsModel, deployModel, deployRowsHtml, integrationModel, integrationRowsHtml, testingModel, testingRowsHtml, leaseModel, leaseRows, leaseRowsHtml, suggestionsModel, inProject, projectBarHtml } from '/status-tiles.js';
import { reloadGuard } from '/sw-update.js';
import { buildStep } from '/build-reload.js';
import { listHtml, detailHtml, newFormHtml, scorecardHtml } from '/tasks-view.js';
import * as hv from '/history-view.js';
import { linkFilePaths, linkUrls } from '/file-links.js';
import { TOOL_LINE } from '/tool-lines.js';
import { createLiveSync, nextWarm } from '/reader-sync.js';
import { promptBoxOf, promptBoxHtml, cutPromptBox } from '/reader-prompt.js';
import { cloudPromptHtml, picksComplete, answersOf } from '/cloud-prompt.js';
import { liveTailOf } from '/reader-live.js';
import { openFilePanel, closeFilePanel, filePanelOpen, shortPath } from '/file-panel.js';
import { mountSidePanel } from '/side-panel.js';
import { findPrompt } from '/side-panel-model.js';
import { escNoApos as escapeHtml } from '/escape.js';
import { clockOf } from '/format.js';
import { armTap } from '/two-tap.js';
import { installLinkGuard, trackPlainPort, isAppWindow } from '/external-links.js';
import { showAndroidVersion } from '/android-version.js';
import { showDesktopVersion } from '/desktop-version.js';
import { sendJson, readJson, okJson, jsonOrNull } from '/http.js';

const $  = (q) => document.querySelector(q);
const $$ = (q) => Array.from(document.querySelectorAll(q));
const phoneView = matchMedia('(max-width: 720px), (hover: none) and (pointer: coarse)');

hydrateIcons();
startDropdowns();   // every list is a dropdown that opens downwards (public/dropdown.js)

// Desktop app on Windows/Linux: the window controls are drawn over the page's top bar (titleBarOverlay), so the
// top bar becomes the title bar and Force reload lives in the More menu below close (owner 2026-12-29).
{
  const wco = navigator.windowControlsOverlay;
  const syncWco = () => document.body.classList.toggle('wco', !!wco?.visible);
  if (wco) { syncWco(); wco.addEventListener('geometrychange', syncWco); }
  const reloadBtn = $('#reloadBtn');
  if (reloadBtn) reloadBtn.onclick = async () => {
    try { if (window.desktop?.reload && await window.desktop.reload()) return; } catch {}
    location.reload();
  };
}
wireCopyPrompt();
wireCodeCopy();
// The texts behind the reader's clipboard menu and play menu.
const readerSources = {
  replyOf: (n) => state.replies.get(n)?.text || '',
  summaryOf: (n) => state.replies.get(n)?.summary || [],
  fullOf: async (n, signal) => {
    const d = await getJson(`/api/transcript/${encodeURIComponent(n)}`, 30000, signal);
    if (d.partial) throw new Error('Incomplete session text');
    return d.text || '';
  },
};
wireReaderCopy(readerSources);
setAudioSources(readerSources);
const els = {
  topbar:      $('#topbar'),
  appTitle:    $('#appTitle'),
  summary:     $('#summary'),
  attention:   $('#attention'),
  health:      $('#health'),
  quota:       $('#quota'),
  tabs:        $('#tabs'),
  main:        $('#main'),
  cardPane:    $('#cardPane'),
  gridPane:    $('#gridPane'),
  listPane:    $('#listPane'),
  dock:        $('#dock'),
  keys:        $('#keys'),
  sendInput:   $('#sendInput'),
  sendBtn:     $('#sendBtn'),
  micBtn:      $('#micBtn'),
  attachBtn:   $('#attachBtn'),
  side:        $('#side'),
  sessionList: $('#sessionList'),
  sessionCount:$('#sessionCount'),
  menuBtn:     $('#menuBtn'),
  backBtn:     $('#backBtn'),
  alertsBtn:   $('#alertsBtn'),
  mgrBtn:      $('#mgrBtn'),
  usageBtn:    $('#usageBtn'),
  quotaBtn:    $('#quotaBtn'),
  edgeSwipe:   $('#edgeSwipe'),
  gridSizes:   $('#gridSizes'),
  toast:       $('#toast'),
  filterBtn:   $('#filterBtn'),
  filterBar:   $('#filterBar'),
};

// Name the configured https origin in the "not a secure context" toasts, else the generic wording.
const httpsHint = () => state.links?.publicUrl || 'the HTTPS (Tailscale Serve) address';
const state = {
  manualClosed: true,                  // the Notes fold starts collapsed
  hiddenClosed: true,                  // the Hidden fold starts collapsed
  parkedClosed: true,                  // the Parked fold starts collapsed
  sessions:   [],
  status:     {},
  statusAt:   Date.now(),       // when state.status was received (for local elapsed ticking)
  active:     null,
  mode:       'grid',           // card | grid | list
  prevMode:   'grid',           // where the back arrow returns to
  gridSize:   4,                // 2 | 4 | 6 | 8
  filter:     [],               // status values ('waiting', 'working', 'paused'...); cumulative, empty = all
  fProject:   [],               // project values, cumulative
  fAgent:     [],               // agent values, cumulative
  fTask:      false,            // TASK-prefixed sessions only; a saved choice persists in localStorage
  ws:        new Map(),
  statusWs:  null,
  terms:     new Map(),
  paneText:  new Map(),         // session -> latest ANSI text
  rename:    {},                // tmux session name -> custom display name
  sentAt:    {},                // session -> ms epoch of last send from this device
  prevState: {},                // session -> last seen state (for transition alerts)
  leases:    null,
  disk:      null,              // the disk-space policy reading (reason code disk_low)
  deploys:   null,              // {ok, error, enabled, deploys[], running, lastRef} from the registry via the runner
  notify:    false,
  pushOn:    false,
  toastTimer:null,
  side:      false,
  installPrompt: null,
  // Cards pinned in the grid: a nav tap never replaces them. Survives reload via LS_LOCKED (JSON list).
  // Reset when the locked session disappears from state.sessions.
  lockedSessions: [],
};

// ---------- localStorage ----------
const LS_RENAMES = 'ghosty.renames';
const LS_GRID    = 'ghosty.gridSize';
const LS_MODE    = 'ghosty.mode';
const LS_ORDER   = 'ghosty.order';
const LS_NOTIFY  = 'ghosty.notify';
const LS_LOCKED  = 'ghosty.lockedSession';   // QF-12: name of the card that survives nav taps
const GRID_SIZES = [2, 4, 6, 8];

function lsGet(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } }
function lsSet(k, v) { try { localStorage.setItem(k, v); } catch {} }

function loadRenames() {
  try { state.rename = JSON.parse(lsGet(LS_RENAMES, '{}')) || {}; }
  catch { state.rename = {}; }
}
function saveRenames() { lsSet(LS_RENAMES, JSON.stringify(state.rename)); }
// A typed name lives in the server layout so every device shows it; localStorage is only a cache.
async function putRenames(renames) {
  const r = await sendJson('/api/layout', { renames }, { method: 'PUT' }).catch(() => null);
  return !!r?.ok;
}
async function syncRenames(server) {
  let next = server;
  if (!lsGet('ghosty.renamesShared', '')) {   // once per browser: hand over the names typed before they were shared (the server's wins)
    const mine = Object.fromEntries(Object.entries(state.rename).filter(([n]) => !server[n]));
    if (Object.keys(mine).length && !await putRenames(mine)) return;
    lsSet('ghosty.renamesShared', '1');
    next = { ...mine, ...server };
  }
  if (JSON.stringify(next) === JSON.stringify(state.rename)) return;
  state.rename = { ...next };
  saveRenames();
  sortSessions(); renderAll();
}
function customFor(name) { return state.rename[name] || ''; }
function displayName(name) { return customFor(name) || name; }

// Order / pins / groups of the session list live in a config file on the server (GET|PUT /api/layout); localStorage is only a cache.
const normLayout = (x) => ({
  order: Array.isArray(x?.order) ? x.order.filter((n) => typeof n === 'string') : [],
  pins: Array.isArray(x?.pins) ? x.pins.filter((n) => typeof n === 'string') : [],
  botPins: Array.isArray(x?.botPins) ? [...new Set(x.botPins.filter((n) => typeof n === 'string'))] : [],   // pinned bots (TASK-280): their own group on top
  groups: x?.groups && typeof x.groups === 'object' && !Array.isArray(x.groups) ? { ...x.groups } : {},
  groupNames: Array.isArray(x?.groupNames) ? [...new Set(x.groupNames)] : [],
  groupOrder: Array.isArray(x?.groupOrder) ? [...new Set(x.groupOrder.filter((n) => typeof n === 'string'))] : [],
  collapsed: Array.isArray(x?.collapsed) ? x.collapsed : [],
  hidden: Array.isArray(x?.hidden) ? [...new Set(x.hidden.filter((n) => typeof n === 'string'))] : [],
  groupBy: x?.groupBy === 'project' ? 'project' : '',
  favDirs: Array.isArray(x?.favDirs) ? x.favDirs.filter((p) => typeof p === 'string') : [],
});
state.layout = normLayout(null);
let layoutTimer = 0, layoutDirty = false;
function saveLayout() {
  state.layout.groupNames = [...new Set([...state.layout.groupNames, ...Object.values(state.layout.groups)])];
  state.order = state.layout.order;
  lsSet('ghosty.layout', JSON.stringify(state.layout));
  layoutDirty = true;
  clearTimeout(layoutTimer);
  layoutTimer = setTimeout(() => {
    sendJson('/api/layout', { ...state.layout, favDirs: undefined }, { method: 'PUT' })   // favorites have their own PUT: an old tab must not undo them
      .then((r) => { if (r.ok) layoutDirty = false; }).catch(() => {});
  }, 400);
}
// A star in the New session picker: saved at once and alone. Back to the old list when the server did not take it.
async function toggleFavDir(path, redraw) {
  const put = (favDirs) => { state.layout.favDirs = favDirs; lsSet('ghosty.layout', JSON.stringify(state.layout)); redraw(); };
  const before = state.layout.favDirs;
  const next = before.includes(path) ? before.filter((p) => p !== path) : [...before, path];
  put(next);
  const r = await sendJson('/api/layout', { favDirs: next }, { method: 'PUT' }).catch(() => null);
  if (!r?.ok) { put(before); toast('favorite not saved'); }
}
async function loadLayout() {
  if (layoutDirty) return;
  try {
    const r = await fetch('/api/layout');
    if (!r.ok) return;
    const raw = await r.json();
    if (raw.renames) await syncRenames(raw.renames);   // kept apart from state.layout: saveLayout never writes names
    const j = normLayout(raw);
    const empty = !j.order.length && !j.pins.length && !Object.keys(j.groups).length && !j.groupNames.length;
    if (empty && (state.layout.order.length || state.layout.pins.length || Object.keys(state.layout.groups).length)) { saveLayout(); return; }   // first run: seed the file from this browser
    if (JSON.stringify(j) === JSON.stringify(state.layout)) return;
    state.layout = j; state.order = j.order;
    lsSet('ghosty.layout', JSON.stringify(j));
    sortSessions(); renderAll(); renderParking(); syncByProjectBtn?.();
  } catch { /* offline: keep the cache */ }
}
function loadOrder() {
  try { state.order = JSON.parse(lsGet(LS_ORDER, '[]')) || []; } catch { state.order = []; }
  try { state.layout = normLayout(JSON.parse(lsGet('ghosty.layout', 'null'))); } catch { state.layout = normLayout(null); }
  if (!state.layout.order.length && state.order.length) state.layout.order = [...state.order];
  state.order = state.layout.order;
}
function loadPrefs() {
  loadOrder();
  const g = Number(lsGet(LS_GRID, 4));
  // old saved sizes (6 / 9) map to the nearest current one
  state.gridSize = GRID_SIZES.includes(g) ? g : (g > 8 ? 8 : g > 4 ? 6 : 4);
  const m = lsGet(LS_MODE, 'grid');
  state.mode = ['card', 'grid', 'list'].includes(m) ? m : 'grid';
  state.notify = lsGet(LS_NOTIFY, '0') === '1';
}

// ---------- utilities ----------
// Under the header of the top-right card, so it covers neither its buttons nor the middle; with no card up there, the CSS corner under the top bar.
function placeToast() {
  const head = [...document.querySelectorAll('.cell .h')].map((el) => el.getBoundingClientRect())
    .filter((r) => r.width && r.top >= 0 && r.top < innerHeight / 2 && r.right <= innerWidth + 1)
    .sort((a, b) => (Math.abs(a.right - b.right) > 2 ? b.right - a.right : a.top - b.top))[0];
  els.toast.style.top = head ? `${Math.round(head.bottom) + 6}px` : '';
  els.toast.style.right = head ? `${Math.round(innerWidth - head.right) + 8}px` : '';
}
// Bots in the session list (TASK-280, owner 2026-12-05): no Bots tab. A bot is a row of the list (side-plan.js); a tap opens
// it as a card over the board with the existing chat, its gear opens the settings / memory / skills / tools panel.
// The old deep link /?bots=1&bot=<id> opens that bot's card.
let botsView = null;
state.bots = [];
// The bot icon of the list header cycles three states (owner 2026-12-12): only the bots and their threads, then the bots
// hidden, then every session. Kept in this browser.
const BOT_FILTERS = ['only', 'hide', 'all'];
const BOT_FILTER_NEXT = { all: 'only', only: 'hide', hide: 'all' };
state.fBots = 'all';
const listBots = () => state.bots.filter((b) => !b.disabled).map((b) => ({ ...b, project: projectName(b.project || '') }));
function setBotsBadge(n) { for (const el of [$('#sideBotsBadge')]) { if (!el) continue; el.textContent = n > 99 ? '99+' : String(n); el.classList.toggle('hidden', !n); } }
function onBots(bots) {
  const sig = (l) => JSON.stringify((l || []).map((b) => [b.id, b.label, b.project, b.status, b.unread, b.disabled, b.activeModel, b.usage?.totalTokens, b.usage?.todayTokens, b.watcherStale]));
  const changed = sig(bots) !== sig(state.bots);
  state.bots = bots || [];
  state.botProjects = listBots().map((b) => b.project).filter(Boolean);
  setBotsBadge(totalUnread(state.bots));
  if (changed && els.sessionList) layoutSide();
  if (changed && botsView) syncDock();   // the bar's bot target: its name, and Send greyed while it answers
}
// The message bar's bot (TASK-280, owner 2026-12-06: one bar for bots and sessions): the bot of the open card, else none
// and the bar targets the session as before.
const barBot = () => (botsView ? dockBot({ cardBot: botsView.selected(), bots: state.bots, multi: dock.multi }) : null);
// The bot target's line under the input: the usage of the thread on screen (GET .../thread) and the bot's model.
const botDockInfo = () => { const b = barBot(); return b ? { model: b.type === 'webhook' ? '' : b.activeModel || b.model || '', agent: b.type === 'webhook' ? b.badge || 'Grok Bot' : 'Hermes', usage: botsView?.usage() || null } : null; };
const botReplyChip = (text) => { const s = botSpeech(text); return audioChipHtml(s ? { text: s, label: 'Read the reply aloud' } : { label: 'Nothing to read aloud', off: 'This reply is too long to read aloud' }); };
function openBotCard(bot = null, { panel = false } = {}) {
  closeSide();
  closePage();   // a bot row is picked in the same list: its card must not open behind the page over the board (owner 2026-12-09)
  if (bot && bot !== 'shared' && dock.multi) { dock.multi = false; dock.mtKey = ''; }   // picking a bot makes the bar target it: multi-send is sessions only
  if (botsView) { if (bot) botsView.select(bot, { panel }); syncDock(); return; }
  if (!/[?&]bots=1/.test(location.search)) history.replaceState(null, '', `/?bots=1${bot ? `&bot=${encodeURIComponent(bot)}` : ''}`);
  botsView = mountBots({ toast: (m, ms) => toast(m, ms), onClose: () => { botsView = null; syncBotRows(); syncDock(); }, onUnread: setBotsBadge, onBots,
    onSelect: () => { syncBotRows(); syncDock(); }, initialBot: bot, asCard: true, parent: els.main, panel,
    onUsage: () => syncDockModel('', botDockInfo()),
    onThread: () => { if (botsView) syncDock(); },
    focusInput: () => els.sendInput.focus(), chip: botReplyChip, wireChips: wireAudioChips });
  syncBotRows();
  syncDock();
}
function closeBotCard() { botsView?.close(); }
// The session of the highlighted row and tab: none while a bot card is open, the bot's row is the selected one then.
const markedSession = () => (botsView ? null : state.active);
function syncBotRows() {
  for (const [id, el] of state.botRows || []) el.classList.toggle('on', !!botsView && botsView.selected() === id);
  state.sharedRow?.classList.toggle('on', !!botsView && botsView.selected() === 'shared');
  syncSide();
  syncTabs();
}
function buildBotRow(id) {
  const li = document.createElement('li');
  li.className = 'bot-row';
  li.dataset.botRow = id;
  li.innerHTML = `<i class="dot"></i><div class="meta"><div class="name"></div><div class="sub"><span class="ag"></span><span class="sst"><span class="bwatch" role="img" aria-label="Chat watcher stale" title="Chat watcher: no heartbeat for 5+ minutes" hidden></span><span class="bt-badge hidden"></span></span><span class="tok"></span></div></div>
    <span class="pinmark" aria-hidden="true">${icon('pin', 13)}</span><span class="acts"><button class="edit bpin" aria-label="Pin bot" title="Pin this bot on top">${icon('pin', 15)}</button><button class="edit bset" aria-label="Bot settings" title="Settings, memory, skills, tools and connectors">${icon('settings', 15)}</button></span>
    <button class="bgear" aria-label="Bot settings" title="Settings, memory, skills, tools and connectors">${icon('settings', 15)}</button>`;
  li.querySelector('.meta').onclick = () => openBotCard(id);
  for (const sel of ['.bgear', '.bset']) li.querySelector(sel).onclick = (e) => { e.stopPropagation(); openBotCard(id, { panel: true }); };
  li.querySelector('.bpin').onclick = (e) => {
    e.stopPropagation();
    const L = state.layout;
    L.botPins = L.botPins.includes(id) ? L.botPins.filter((x) => x !== id) : [...L.botPins, id];
    saveLayout(); layoutSide();
  };
  li.addEventListener('mouseenter', () => {
    const r = li.getBoundingClientRect(), a = li.querySelector('.acts');
    a.style.setProperty('--ax', `${r.right + 8}px`);
    a.style.setProperty('--ay', `${r.top + r.height / 2}px`);
  });
  return li;
}
// The Shared row (Phase S): the setup every bot uses (personality, models, tools, connectors, skills).
function buildSharedRow() {
  const li = document.createElement('li');
  li.className = 'bot-row bot-shared';
  li.innerHTML = `<span class="bi">${icon('settings', 15)}</span><div class="meta"><div class="name">Shared</div></div>`;
  li.title = 'The setup every bot uses: personality, models, tools, connectors, skills';
  li.querySelector('.meta').onclick = () => openBotCard('shared');
  return li;
}
function paintBotRow(li, b) {
  if (!b) return;
  const st = b.status || 'idle';
  li.querySelector('.dot').className = `dot ${st === 'working' ? 'working' : st === 'failed' ? 'waiting' : st === 'done' ? 'done' : 'idle'}`;
  li.querySelector('.name').textContent = b.label;
  if (b.color) li.style.setProperty('--bot', b.color); else li.style.removeProperty('--bot');
  li.title = `${b.label}: ${st}${b.error ? ` (${b.error})` : ''}`;
  // the model in use rides the row (a fallback when the primary is full); the token chip still counts the primary's turns
  // the same pill as a session row's model badge, in the same column, so the bot lines up with its sessions (owner 2026-12-06)
  const ag = li.querySelector('.ag');
  const m = b.activeModel || b.model;
  const grok = b.type === 'webhook';
  const agH = m ? `<span class="agent ${grok ? 'grokbot' : modelProvider(m) || 'bash'}" title="${escapeHtml(m)}">${escapeHtml(listBadgeLabel(m, m))}</span>` : '';
  if (ag.dataset.h !== agH) { ag.dataset.h = agH; ag.innerHTML = agH; }
  li.classList.toggle('webhook', grok);
  li.dataset.botType = b.type || '';
  if (grok) li.style.setProperty('--gb-accent', b.accent || '#d81b75');
  if (grok) paintEstimateChip(li.querySelector('.tok'), b.usage, b.share);   // Grok Bot reports no tokens: an estimate from its stored messages
  else paintTokenChip(li.querySelector('.tok'), b.usage, `${b.model || 'primary model'} · primary model`);   // like a session row's chip
  const badge = li.querySelector('.bt-badge');
  badge.textContent = b.unread > 99 ? '99+' : String(b.unread || '');
  badge.classList.toggle('hidden', !b.unread);
  const watch = li.querySelector('.bwatch');
  if (watch) watch.hidden = !(grok && b.watcherStale);   // subtle amber dot near a Grok Bot row when the watcher is stale (or silent)
  const pinned = state.layout.botPins.includes(b.id);
  li.classList.toggle('pinned', pinned);
  li.querySelector('.bpin').title = pinned ? 'Unpin this bot' : 'Pin this bot on top';
  li.classList.toggle('on', !!botsView && botsView.selected() === b.id);
  for (const sel of ['.bgear', '.bset']) li.querySelector(sel).hidden = b.type === 'webhook';   // a webhook bot (Grok Bot) has no settings panel here
}
function setBotsFilter(mode, { layout = true } = {}) {
  state.fBots = BOT_FILTERS.includes(mode) ? mode : 'all';
  lsSet(LS_FBOTS, state.fBots);
  paintBotsBtn();
  if (layout) layoutSide();
}
function paintBotsBtn() {
  const btn = $('#sideBotsBtn');
  if (!btn) return;
  const mode = state.fBots;
  btn.classList.toggle('on', mode === 'only');
  btn.classList.toggle('off', mode === 'hide');
  btn.setAttribute('aria-pressed', String(mode !== 'all'));
  btn.setAttribute('aria-label', mode === 'only' ? 'Showing only bots' : mode === 'hide' ? 'Bots hidden' : 'Show only bots');
  btn.title = mode === 'only' ? 'Showing only the bots and the sessions they started — click to hide the bots instead'
    : mode === 'hide' ? 'Bots hidden — click to show every session again'
    : 'Bots filter: click to show only the bots and the sessions they started, then to hide the bots';
}
function toast(msg, ms=1800) {
  els.toast.textContent = msg;
  placeToast();
  els.toast.classList.add('on');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => els.toast.classList.remove('on'), ms);
}
// Top-of-stack alert: sits at the top of the page (above the alert row), used for upload /
// network errors where the owner is already looking (chat-raised 2026-10-08: 'error toast on
// alert top'). Persists longer than the bottom toast because errors need reading time.
function topToast(msg, ms=5000, kind='error') {
  const el = $('#toast-top');
  if (!el) return toast(msg, ms);
  el.textContent = msg;
  el.classList.add('on', kind);
  clearTimeout(state.topToastTimer);
  state.topToastTimer = setTimeout(() => el.classList.remove('on', kind), ms);
}

function stateOf(name) {
  return state.status[name]?.state || 'offline';
}
const isCloud = (n) => String(n).startsWith('cloud:');   // a session on an Anthropic VM (cloud-remote.js)
const isElsewhere = (n) => isCloud(n) || String(n).startsWith('mac:');   // no terminal: the card is the chat view
const prioOf = (n) => state.status[n]?.priority || DEFAULT_PRIORITY;
const pausedOf = (n) => !!state.status[n]?.paused;
// for the filters a paused session is simply 'paused' (not also working / idle / done), so the status chips split the sessions cleanly
const filterStateOf = (n) => (pausedOf(n) ? 'paused' : listStateOf(n));   // counts and filters agree with the red rows
const heldOf = (n) => (state.status[n]?.paused ? null : state.status[n]?.held || null);   // the manager's quota hold
// Pill text for the owner's pause or the manager's hold, '' when neither.
const holdPill = (n) => (pausedOf(n) ? 'paused' : limitStopNote(state.status[n]?.stall));   // no badge for the manager's quota hold (owner 2026-11-30): the Resume button shows it
// round 9: a ready window ("ready for N minutes", item 8) and the Remote Control link of a Mac session (item 1) ride next to the priority badge
const readyChipHtml = (n) => {
  const st = state.status[n] || {}, r = st.ready, rc = st.remote?.remoteControlUrl;
  const u = st.uiReview;
  return `${u ? `<span class="rdychip${u.verdict === 'pass' ? '' : ' uibad'}" title="${escapeHtml(u.line)}">UI review: ${escapeHtml(u.verdict)}</span>` : ''}${r ? `<span class="rdychip" title="${escapeHtml(`Ready window${r.target ? ` for ${r.target}` : ''}: sessions retry hardware steps without asking until ${r.until_hhmm}`)}">ready ${escapeHtml(r.until_hhmm)}</span>` : ''}${rc && /^https:\/\//.test(rc) ? `<a class="rdychip" href="${escapeHtml(rc)}" target="_blank" rel="noopener" title="Open this session in Remote Control">RC</a>` : ''}`;
};
const prioBadgeHtml = (n) => `<button class="prio ${prioOf(n)}" data-prio="${escapeHtml(n)}" aria-label="Priority ${prioOf(n)}, tap to change" title="Priority ${prioOf(n)}">${prioOf(n)}</button>${readyChipHtml(n)}`;
// Visual state: a session blocked on a deploy shows purple ('deploy'); a live needs-you prompt always wins.
// Pure helper lives in /state.js so the top-bar summary and the status filter can reuse it.
const vstateOf = (name) => shownState(name, state.status, state.sessions, state.ownerAsks);   // the one colour rule (ask-model.js shownState)
// what the lists show: a session whose stop needs the owner (the NEEDS YOU strip / answer popup) reads as 'waiting' everywhere, so the lists and the strip agree
const listStateOf = vstateOf;
const deployWaitTip = (name) => state.status[name]?.deployWait?.text || '';
const isPhone = () => window.matchMedia('(max-width: 720px)').matches;
// filter bar: open by default on desktop, hidden by default on phones; the first tap on the funnel makes it your choice
state.filterOpen = false;   // the filter panel is a popover from the Filter button; it starts closed

function agentOf(name) {
  const st = state.status[name] || {};
  if (st.agent) return st.agent;
  // fallback for the old server: guess from pane_current_command
  const cmd = (st.cmd || state.sessions.find((s) => s.name === name)?.cmd || '').toLowerCase();
  if (cmd.includes('claude')) return 'claude';
  if (cmd.includes('codex'))  return 'codex';
  if (cmd.includes('minimax') || cmd.includes('mcode')) return 'minimax';
  if (cmd.includes('opencode')) return 'opencode';
  return 'bash';
}
const AGENT_LABEL = { claude: 'claude', codex: 'codex', minimax: 'minimax', opencode: 'opencode', openrouter: 'openrouter', bash: 'bash', other: 'sh' };

function fmtDur(sec) {
  sec = Math.max(0, Math.floor(sec));
  if (sec < 60)    return `${sec}s`;
  if (sec < 3600)  return `${Math.floor(sec/60)}m${String(sec%60).padStart(2,'0')}s`;
  if (sec < 86400) return `${Math.floor(sec/3600)}h${String(Math.floor(sec%3600/60)).padStart(2,'0')}m`;
  return `${Math.floor(sec/86400)}d`;
}

// Compact duration for 'done 12m'.
function fmtShort(sec) {
  sec = Math.max(0, Math.floor(sec));
  if (sec < 60)    return `${sec}s`;
  if (sec < 3600)  return `${Math.floor(sec/60)}m`;
  if (sec < 86400) return `${Math.floor(sec/3600)}h`;
  return `${Math.floor(sec/86400)}d`;
}

// Text for the state badge, including elapsed time.
//   working  → time since the last command was sent (or since it started working)
//   waiting  → how long it has been waiting on you
//   idle     → time since last output
// card / board badge: the pulsing dot already says "working", so show only the elapsed time
// the dot's colour says the state; the badge only carries the time ("7m"), the word is in the tooltip
function badgeText(name) { return vstateOf(name) === 'deploy' ? '' : stateText(name).replace(/^(working|done|idle|needs you|manager|starter) ?/, ''); }

// The left list's time column: the session's own age, the same number the single card's header shows
// (owner 2026-12-03: the column carried the state's own timer, which restarts whenever the pane goes quiet
// for a moment, so a session working for half an hour read "14s" while its card said "27m"). The state's own
// time moves into the row's tooltip. A session the dashboard never saw open keeps the old text.
function sessionAgeText(name) {
  const at = (state.status[name] || {}).openedAt;
  return at ? fmtAgeShort((Date.now() - at) / 1000) : badgeText(name);
}
function sessionAgeTip(name) {
  const at = (state.status[name] || {}).openedAt;
  const st = stateText(name);
  return at ? `open since ${new Date(at).toLocaleString()} · ${st}` : st;
}
function syncAgeCell(el, name) {
  if (!el) return;
  el.textContent = sessionAgeText(name);
  const tip = sessionAgeTip(name);
  // the framed tooltip (tip.js) took the title away while the pointer rests on the cell: keep its copy in step
  if (el.dataset.tip != null) el.dataset.tip = tip;
  else if (el.title !== tip) el.title = tip;
}
function stateText(name) {
  const st = state.status[name] || {};
  const s = vstateOf(name);   // a done session waiting on a loop / wakeup reads as working
  if (s === 'deploy') return 'deploy';
  const now = Date.now();
  const drift = (now - state.statusAt) / 1000;
  if (s === 'working') {
    const sent = Math.max(st.lastSendAt || 0, state.sentAt[name] || 0);
    const from = (sent && (!st.workingSinceMs || sent <= st.workingSinceMs + 5000)) ? sent : st.workingSinceMs;
    return from ? `working ${fmtDur((now - from) / 1000)}` : 'working';
  }
  const idleFor = (st.lastActivitySec ?? 0) + drift;
  // Claude: time since its last real turn end / prompt (Claude's own stamp or the reporter), not since a tmux client touched it.
  const actFor = st.lastActivity ? Math.max(0, (now - st.lastActivity) / 1000) : idleFor;
  if (s === 'idle' && st.lastActivity) return `idle ${fmtDur(actFor)}`;
  if (s === 'done') return `done ${fmtShort(st.doneAt ? (now - st.doneAt) / 1000 : idleFor)}`;
  if (s === 'waiting') return `needs you ${fmtDur(idleFor)}`;
  if (s === 'idle')    return `idle ${fmtDur(idleFor)}`;
  if (s === 'manager') return `manager ${fmtDur(idleFor)}`;
  if (s === 'starter') return `starter ${fmtDur(idleFor)}`;   // it fell through to 'offline' (owner 2026-11-30)
  return 'offline';
}

// the states a card header says in words, with the same wording for both (owner 2026-11-30)
// 'manager' reads 'AI review' (owner 2026-12-06): no manager runs; the rules engine, then Opus, Fable and only then the owner act on it
// A session started without the harness wears a triangle instead of the round dot (owner 2026-12-07).
const dotClass = (name, s = listStateOf(name)) => `dot ${s}${state.status[name]?.noHarness ? ' bare' : ''}`;
const CARD_WORDS = { waiting: 'needs you', manager: 'AI review', starter: 'needs starter' };
function stateBadgeHtml(name) {
  const s = listStateOf(name);
  const tip = s === 'deploy' ? ` data-wd="${escapeHtml(state.status[name].deployWait.id || '')}" title="${escapeHtml(deployWaitTip(name))}"` : '';
  return `<span class="state ${s}"${tip || ` title="${s === 'waiting' ? 'needs you' : s}"`}>${s === 'deploy' ? icon('timer', 14, 'sticon') : `<i class="${dotClass(name, s)}"></i>`}<span class="st">${escapeHtml(badgeText(name))}</span>${CARD_WORDS[s] ? `<span class="ny">${CARD_WORDS[s]}</span>` : ''}</span>`;
}
function agentBadgeHtml(name, { model = true } = {}) {
  const a = agentOf(name);
  const m = (state.status[name] || {}).model;
  // the model is the badge's tooltip; the nav list shows no model text (no room), cards and rows show it when they have space
  // the nav list has no room for the account either (its label ran into the age column, owner 2026-11-12): it goes in the tooltip there
  // the account is always in the tooltip too: a grid card of several hides the label to save room (owner 2026-11-22)
  const acct = model ? acctBadgeHtml(name) : '', acctTip = acctLabelOf(name);
  const shown = m ? displayModelName(m, a) : m;
  const tip = [shown, acctTip && `account: ${acctTip}`].filter(Boolean).join('\n');
  // The badge names the provider the model belongs to, not the CLI that runs it (owner 2026-12-11: "opencode deepseek-v4.1-flash",
  // green, not "claude"). The text after it is the bare model id. A Claude model keeps the CLI name and the full id.
  const p = modelProvider(m), prov = p && p !== 'claude' ? p : '';
  const cls = prov || a, word = prov ? (AGENT_LABEL[prov] || prov) : (AGENT_LABEL[a] || a);
  const mtxt = shown !== m ? shown : prov && m.includes('/') ? m.slice(m.lastIndexOf('/') + 1) : m;
  return `<span class="agent ${cls}"${tip ? ` title="${escapeHtml(tip)}"` : ''}>${word}</span>${acct}${m && model ? `<span class="agent-model"> · ${escapeHtml(mtxt)}</span>` : ''}${reporterMarkHtml(name)}`;
}
// The left list's badge shows the model the session runs, not the CLI (owner 2026-12-03: with the unified seats every session
// runs Claude Code, so the word "claude" says nothing). The colour follows the model, not the CLI: a MiniMax model on the Claude
// CLI wore the Claude orange, and the colour code says MiniMax is purple (owner 2026-12-03). The tooltip names the model, the CLI
// and the account. A session whose model is not known yet keeps its CLI name.
function sideBadgeHtml(name) {
  const a = agentOf(name);
  const st = state.status[name] || {};
  const label = listBadgeLabel(st.model, AGENT_LABEL[a] || a);
  const p = modelProvider(st.model) || a;   // the model's provider keeps its colour
  const acctTip = acctLabelOf(name);
  const tip = [displayModelName(st.model, a) || st.model, a, acctTip && `account: ${acctTip}`].filter(Boolean).join('\n');
  return `<span class="agent ${p}"${tip ? ` title="${escapeHtml(tip)}"` : ''}>${escapeHtml(label)}</span>${reporterMarkHtml(name)}`;
}
// Claude account rotation (claude-accounts.js): which account a Claude session runs on, shown once there is more than one.
const claudeAccountsOf = () => state.quota?.plans?.find((p) => p.plan === 'claude')?.accounts || null;
function acctLabelOf(name) {
  const accts = claudeAccountsOf(), id = (state.status[name] || {}).claudeAccount;
  if (!accts || !id) return '';
  return accts.find((x) => x.id === id)?.label || id;
}
function acctBadgeHtml(name) {
  const accts = claudeAccountsOf(), id = (state.status[name] || {}).claudeAccount;
  if (id) {
    const a = accts && accts.find((x) => x.id === id);
    return `<span class="agent-acct${a?.exhausted ? ' out' : ''}" title="Claude account${a?.exhausted ? `: used up (${escapeHtml(a.why || '')})` : ''}"> · ${escapeHtml(a?.label || id)}</span>`;
  }
  // Unified seats (phase 4): a Claude session with no legacy account label still offers the seat badge when on.
  if (unified.enabled && agentOf(name) === 'claude') return '<span class="agent-acct" title="Choose a seat"> · seats</span>';
  return '';
}
const canSwitchAccount = (n) => agentOf(n) === 'claude' && ((!!claudeAccountsOf() && !!(state.status[n] || {}).claudeAccount) || unified.enabled);
function openAccountSheet(name) {
  const accts = claudeAccountsOf() || [], cur = (state.status[name] || {}).claudeAccount;
  openSheet(`Claude account for ${name}`, ({ body, close }) => {
    body.innerHTML = accts.map((a) => {
      const w = (a.windows || []).map((x) => `${x.name} ${x.usedPercent == null ? '?' : Math.round(x.usedPercent) + '%'}`).join(' · ') || 'no reading yet';
      return `<div class="prow-s"><span class="pn"><b>${escapeHtml(a.label)}</b><small>${escapeHtml(a.exhausted ? `used up: ${a.why || ''}` : w)}</small></span>${a.id === cur ? '<span class="dim">current</span>' : `<button class="sbtn" data-acct="${escapeHtml(a.id)}">Move here</button>`}</div>`;
    }).join('') + '<div class="sheet-empty">Moving parks the session and resumes the same conversation on that account.</div>';
    body.onclick = async (e) => {
      const b = e.target.closest('[data-acct]');
      if (!b) return;
      b.disabled = true;
      toast(`moving ${name}…`, 4000);
      try {
        const r = await sendJson(`/api/sessions/${encodeURIComponent(name)}/claude-account`, { account: b.dataset.acct });
        const j = await readJson(r);
        if (r.ok && j.removed) toast(`${name} removed from the list`, 2500);
    else if (r.ok) { const n = killedNote(j); if (n) topToast(`${name} now on ${b.dataset.acct}${n}`, 9000); else toast(`${name} now on ${b.dataset.acct}`, 2400); close(); }
        else topToast(parkRefusal(name, j, r.status).replace("Can't park", "Can't move"), 9000);
      } catch (err) { topToast(`Can't move ${name}: ${err.message}`, 9000); }
    };
  });
}
// Unified Claude Code seats (docs/tasks/TASK-284-unified-claude-code-plan.md, phase 4): when the server reports the
// feature on, the account action becomes a seat selector driven by /api/providers and /api/sessions/:name/move-options.
// The feature is off by default, so the legacy account sheet is unchanged until an operator switches it on.
let unified = { enabled: false, fetchedAt: 0 };
async function refreshUnified() {
  if (Date.now() - unified.fetchedAt < 15000) return unified;
  let enabled = false;
  try { const j = await (await fetch('/api/providers')).json(); enabled = !!j?.enabled; } catch { /* off on any error */ }
  const changed = enabled !== unified.enabled;
  unified = { enabled, fetchedAt: Date.now() };
  if (changed) { try { syncAll(); } catch { /* boot not ready */ } }
  return unified;
}
async function openSeatOrAccount(name) {
  const u = await refreshUnified();
  if (u.enabled && agentOf(name) === 'claude') return openMoveSheet(name);
  return openAccountSheet(name);
}
async function openMoveSheet(name) {
  let j = null;
  try { j = await (await fetch(`/api/sessions/${encodeURIComponent(name)}/move-options`)).json(); } catch { /* fall back */ }
  if (!j?.ok || !Array.isArray(j.options)) return openAccountSheet(name);
  const rev = j.revision;
  openSheet(`Seat for ${name}`, ({ body, close }) => {
    body.innerHTML = j.options.map((o) => {
      const label = o.displayLabel || o.label || o.id;
      // Every eligible seat offers the same model choices as the New session dialog; its documented default is
      // preselected (native Claude sonnet, MiniMax M3[1m]). An OpenCode choice carries its proxy id as the value and
      // the New session name as the label.
      const pick = (o.eligible || o.current) && Array.isArray(o.models) && o.models.length
        ? `<select class="smod" data-model aria-label="Model for ${escapeHtml(label)}">${o.models.map((m) => `<option value="${escapeHtml(m)}"${m === o.defaultModel ? ' selected' : ''}>${escapeHtml(o.modelLabels?.[m] || m)}</option>`).join('')}</select>` : '';
      const right = o.current ? (pick ? `${pick}<button class="sbtn primary sbtn-seat" data-seat="${escapeHtml(o.id)}">Switch</button>` : '<span class="dim">current</span>')
        : (o.eligible ? `${pick}<button class="sbtn primary sbtn-seat" data-seat="${escapeHtml(o.id)}">Switch</button>` : `<span class="dim" title="${escapeHtml(o.reason || 'not available')}">disabled</span>`);
      // One line per seat (owner 2026-12-05): the name the usage table shows, then model picker and Switch; a disabled
      // seat keeps its reason on hover so the row stays a single line.
      return `<div class="prow-s${o.current ? ' on' : ''}"><span class="pn"><b>${escapeHtml(label)}</b></span>${right}</div>`;
    }).join('');
    body.onclick = async (e) => {
      const b = e.target.closest('[data-seat]');
      if (!b) return;
      b.disabled = true;
      toast(`moving ${name}…`, 6000);
      try {
        const key = `move:${name}:${Date.now()}:${b.dataset.seat}`;
        const pick = b.closest('.prow-s')?.querySelector('[data-model]');
        const payload = { to: b.dataset.seat, expectedRevision: rev, idempotencyKey: key, ...(pick?.value ? { model: pick.value } : {}) };
        const r = await sendJson(`/api/sessions/${encodeURIComponent(name)}/move`, payload);
        const out = await readJson(r);
        if (r.ok && out.state === 'noop') toast(`${name} is already there`, 2500);
        // The moved session resumes the same conversation, so its pane looks unchanged and can end on the old turn's
        // errors (a 429 from the seat it left): say it moved and that it waits for a new message (owner 2026-12-05).
        else if (r.status === 202) topToast(`${name} will move when its turn ends`, 9000);
        else if (r.ok) {
          const seatName = b.closest('.prow-s')?.querySelector('.pn b')?.textContent || b.dataset.seat;
          const modelName = pick?.selectedOptions?.[0]?.textContent || '';
          topToast(`${name} now runs on ${seatName}${modelName ? ` · ${modelName}` : ''}. Same conversation: what is above came before the switch. Send a message to continue.`, 9000, 'info');
          close();
        }
        else { b.disabled = false; topToast(`Can't move ${name}: ${out.error || `HTTP ${r.status}`}`, 9000); }
      } catch (err) { b.disabled = false; topToast(`Can't move ${name}: ${err.message}`, 9000); }
    };
  });
}
// Accounts panel actions (quota section): use one / auto on-off.
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-acct-use],[data-acct-auto]');
  if (!b) return;
  const body = b.dataset.acctUse ? { active: b.dataset.acctUse } : { auto: b.dataset.acctAuto === 'on' };
  try {
    const r = await sendJson('/api/claude-accounts/settings', body);
    const j = await readJson(r);
    toast(r.ok ? (body.active ? `new Claude sessions use ${body.active}` : `automatic account choice ${body.auto ? 'on' : 'off'}`) : (j.error || `HTTP ${r.status}`), 2400);
  } catch (err) { toast(err.message); }
});

// ⚡ = the ghosty-reporter plugin is live in this Claude session (exact answers / prompts, subagents). The
// tooltip lists the subagents: count and statuses.
function reporterMarkHtml(name) {
  const r = (state.status[name] || {}).reporter;
  if (!r) return '';
  const subs = (r.agentList || []).map((x) => `${x.type || 'agent'} (${x.status})${x.description ? ': ' + x.description : ''}`);
  const tip = ['reporter live', r.agents && r.agents.count ? `${r.agents.count} subagent${r.agents.count === 1 ? '' : 's'}: ${Object.entries(r.agents.by).map(([k, v]) => `${v} ${k}`).join(', ')}` : 'no subagents', r.backgroundWork ? `${r.backgroundWork} background task${r.backgroundWork === 1 ? '' : 's'} running` : '', ...subs].filter(Boolean).join('\n');
  const n = r.agents && r.agents.count ? `<sup>${r.agents.count}</sup>` : '';
  return `<span class="rp" title="${escapeHtml(tip)}" aria-label="${escapeHtml(tip.split('\n')[0])}">${icon('zap', 12)}${n}</span>`;
}

// Strip ANSI control sequences.
function stripAnsi(s) {
  return String(s || '')
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')   // CSI
    .replace(/\x1b\][^\x07]*\x07/g, '')        // OSC
    .replace(/\x1b[()][A-Za-z0-9]/g, '')       // charset
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
}

// Last meaningful line of a pane, for the board view: what the agent last
// said. Cuts off the input box (the last pair of ──── rules) and the footer
// below it, then skips spinners / timing / hint lines.
const RULE_RE  = /^\s*[─━═]{8,}/;
const CHROME_RE = /^[\s─━│┃╭╮╰╯┌┐└┘├┤┬┴┼═║>❯›$#%·•\-_=]*$/;
const NOISE_RE = /^\s*(?:[✻✶✳✢·*]\s+\S+ for \d|└ Completed in|⎿\s*$)|Message · Enter send|^\s*(?:⎿\s*)?Tip:|for shortcuts|bypass permissions|Context \d+% left|esc to interrupt|Update installed|\/clear to save|^\s*\/rc\s*$/i;
function lastLine(paneText) {
  const lines = stripAnsi(paneText).split('\n');
  let end = lines.length;
  for (let i = lines.length - 1, seen = 0; i >= 0 && i >= lines.length - 14; i--) {
    if (RULE_RE.test(lines[i]) && ++seen === 2) { end = i; break; }
  }
  for (let i = end - 1; i >= 0; i--) {
    const l = lines[i].replace(/[│┃]/g, ' ').trim();
    if (l && !CHROME_RE.test(l) && !NOISE_RE.test(l)) {
      return l.replace(/^[⏺●•]\s*/, '').replace(/\s{2,}/g, ' ').slice(0, 200);
    }
  }
  return '';
}

// ---------- xterm setup ----------
const FONT_MIN = 8, FONT_MAX = 20;
const FONT_FAMILY = "'JetBrains Mono', monospace";
const LS_FONT = 'ghosty.font', LS_FIT = 'ghosty.fit', LS_CTRL = 'ghosty.cardctl';
const MIN_FIT_FONT = 8;   // the smallest text a card shrinks to so that a wide pane fits without sideways scrolling
const clampFont = (n) => Math.max(FONT_MIN, Math.min(FONT_MAX, Math.round(n)));
state.font = clampFont(Number(lsGet(LS_FONT, 0)) || (matchMedia('(max-width: 720px)').matches ? 11 : 12));
state.fit = lsGet(LS_FIT, '1') !== '0';
state.cardCtl = lsGet(LS_CTRL, '1') !== '0';
document.body.classList.toggle('no-cardctl', !state.cardCtl);
// "Smooth scroll" (docs/SCROLL-DESIGN.md): scrolling a fullscreen session's terminal up shows its conversation locally; the bottom returns to the live screen.
const LS_SMOOTH = 'ghosty.smoothScroll';
state.smoothScroll = lsGet(LS_SMOOTH, '0') === '1';
state.scrollRd = new Set();   // sessions whose terminal card shows the conversation while scrolled up; per card, never saved
// The More menu has no switch for this setting any more (owner 2026-12-06): the text popover went with the Text size row,
// so the saved value decides and nothing else changes it.
document.documentElement.style.setProperty('--tf', String(state.font));

function getTerm(session) {
  let entry = state.terms.get(session);
  if (entry) return entry;
  const term = new Terminal({
    fontFamily: FONT_FAMILY,
    fontSize: state.font,
    lineHeight: 1.2,
    cursorBlink: false,
    cursorStyle: 'bar',
    convertEol: true,
    scrollback: 10000,
    smoothScrollDuration: 100,   // a wheel notch glides over ~6 frames instead of jumping 100 px in one (bug scroll-not-fluid)
    disableStdin: true,
    allowProposedApi: true,
    theme: {
      background: '#191919', foreground: '#e6e6e6', cursor: '#6ed1c0',
      cursorAccent:'#191919', selectionBackground: 'rgba(232,154,74,0.25)',
      black:'#191919', red:'#ff7a7a', green:'#4ec07a', yellow:'#e89a4a',
      blue:'#7aa7ff', magenta:'#c08cf0', cyan:'#6ed1c0', white:'#e6e8ee',
      brightBlack:'#85837b', brightRed:'#ff9a9a', brightGreen:'#7ed99a',
      brightYellow:'#ffc4a0', brightBlue:'#9ab1ff', brightMagenta:'#d4adff',
      brightCyan:'#9adcd0', brightWhite:'#ffffff',
    },
  });
  registerUrlLinks(term, (url) => { window.open(url, '_blank', 'noopener'); });   // URLs in the output open in a new tab, wrapped ones included
  registerFileLinks(term, () => session, (url) => { window.open(url, '_blank', 'noopener'); },   // and picture / video / page paths (media-links.js)
    (f) => openFilePanel({ session, ...f }));   // text files open the file panel (file-panel.js)
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  entry = { term, fit, host: null, ro: null, lastPane: null, cols: 0, rows: 0, paneCols: 0, paneRows: 0, historyLines: 1000, laidOut: '', reqKey: '', reqTimer: 0, noFit: false };
  state.terms.set(session, entry);
  // Each pane snapshot repaints the whole grid (clear + rewrite), which wipes a text selection.
  // Hold repaints while the mouse is down on the terminal or text is selected; flush after.
  // (chat-raised 2026-10-18: 'copy from the terminal gets disabled after 1s')
  // Reaching the top of the scrollback pulls 1000 more lines (up to 10000); no button.
  term.onScroll((y) => {
    if (Date.now() - (entry.scrollAt || 0) < 400) entry.userOff = y < term.buffer.active.baseY;   // the reader's own scroll: away from the live end or back
    if (y === 0 && term.buffer.active.baseY > 0) loadOlder(session);
  });
  term.onSelectionChange(() => { if (!term.hasSelection() && !entry.selecting) flushTerm(session); });
  return entry;
}
// A card height change that keeps the row count (a bar above or below the grid appearing or going, the dock line changing) shrinks
// xterm's scroll range before xterm re-measures it: the browser clamps scrollTop, xterm reads the live end as "scrolled up one row" and
// the paint keeps that offset as if the reader had scrolled. The text bounced a row up and down (bug kmssink-live-frame-stall).
// On every host resize: re-measure the scroll area at once and, unless the reader scrolled away themselves, go back to the live end.
function keepLiveEnd(session) {
  const e = state.terms.get(session);
  if (!e?.term?.element) return;
  try { e.term._core?.viewport?.syncScrollArea(true); } catch { /* private API moved: the bottom pin below still runs */ }
  const b = e.term.buffer.active;
  if (!e.userOff && !e.keepFromBottom && b.viewportY < b.baseY) e.term.scrollToBottom();
}
function flushTerm(session) {
  const e = state.terms.get(session);
  if (e && e.held) { e.held = false; paintTerm(session, true); }
}
// Mouse only: a finger on the card is a scroll drag, and holding repaints for it froze a scrolled fullscreen pane until the finger lifted
// (bug scroll-not-fluid: 7 scroll requests in a 2 s drag, the text moved once, at the end).
document.addEventListener('pointerdown', (ev) => {
  if (ev.button !== 0 || ev.pointerType !== 'mouse') return;
  for (const e of state.terms.values()) if (e.term.element?.contains(ev.target)) { e.selecting = true; return; }
}, true);
function endSelecting() {
  for (const [name, e] of state.terms) {
    if (!e.selecting) continue;
    e.selecting = false;
    if (!e.term.hasSelection()) flushTerm(name);
  }
}
for (const t of ['pointerup', 'pointercancel']) document.addEventListener(t, endSelecting, true);

// One global font for every xterm. The xterm grid is always the tmux pane's
// cols (so hard-wrapped agent output lines up); rows follow the host. When the
// session may be resized we ask tmux to match the host (scheduleFit); otherwise
// the host scrolls horizontally if the pane is wider than the card.
// Returns true if the grid dimensions changed (=> content must be rewritten,
// since reflow is lossy).
function layoutTerm(session) {
  const entry = state.terms.get(session);
  if (!entry || !entry.host || !entry.term.element || !entry.host.isConnected) return false;
  const { term, fit, host } = entry;
  const w = host.clientWidth, h = host.clientHeight;
  if (w < 20 || h < 20) return false;
  if (entry.laidOut && dragging()) return false;   // mid-drag: keep the last layout (cropped, steady); the settled call lays out once
  const propose = () => { try { return fit.proposeDimensions(); } catch { return null; } };
  let p = propose();
  const cols = entry.paneCols || state.status?.[session]?.cols || (p && p.cols) || 80;
  // The pane can be wider than the card (the server keeps a 60-column minimum, another client may have set more): shrink the font in small
  // steps until the whole pane fits, down to MIN_FIT_FONT, instead of cropping the right edge or scrolling sideways. Recomputed only when the
  // pane width, the card width or the chosen text size changes, so the font does not flicker on every status tick.
  // Only shrink once the server has had its say: while our own resize request is still on its way, the pane is about to change width and a
  // shrunk interim (8 px text, then a jump to 12 px) is exactly the ugly load. It also shrinks when this client cannot resize the window at all.
  const st0 = state.status?.[session];
  const askable = state.fit && !entry.noFit && !(st0 && st0.attached);
  const widthKey = `${w}|${state.font}`;
  if (entry.widthKey !== widthKey) {   // the card changed width: what fits at the normal text size (the fontKey block below sets the final size)
    entry.widthKey = widthKey; entry.widthAt = Date.now();
    if (term.options.fontSize !== state.font) term.options.fontSize = state.font;
    const q = propose(); entry.colsAtBase = q ? q.cols : 0;
  }
  const canShrink = canShrinkFont({ askable, granted: entry.granted, cols, fits: entry.colsAtBase, widthAgeMs: Date.now() - lastInputAt < IDLE_MS ? Date.now() - entry.widthAt : Infinity });   // an idle client will not ask: no wait
  const awaitGrant = askable && !canShrink && entry.granted?.cols === cols;   // our new size is on its way: crop for that moment, no scrollbar
  const fontKey = `${cols}|${w}|${state.font}|${canShrink ? 1 : 0}`;
  if (entry.fontKey !== fontKey) {
    entry.fontKey = fontKey;
    if (term.options.fontSize !== state.font) term.options.fontSize = state.font;
    const q0 = propose();
    entry.colsAtBase = q0 ? q0.cols : 0;   // what a request to the server should ask for: the width that fits at the normal text size
    if (canShrink) {
      const f = fitFont({ cols, base: state.font, min: MIN_FIT_FONT, colsAt: (fs) => { if (term.options.fontSize !== fs) term.options.fontSize = fs; const q = propose(); return q ? q.cols : cols; } });
      if (term.options.fontSize !== f) term.options.fontSize = f;
    }
    p = propose() || p;
    // the reader uses the terminal's actual text size (it shrinks to fit the pane), so both views read alike (owner 2026-11-20)
    { const cellEl = host.closest('.cell'); if (cellEl) cellEl.style.setProperty('--tfa', String(term.options.fontSize)); }
  }
  // A freshly opened card whose pane is not at the card's width yet (we are about to resize it): keep it invisible for that moment (at most
  // 1.8 s) instead of showing the old width, then re-wrapping. Fades in once the size is settled.
  if (!entry.mountedAt) { entry.mountedAt = Date.now(); host.style.transition = 'opacity .12s'; }
  const target = entry.granted ? entry.granted.cols : (entry.colsAtBase || cols);   // the width we asked for, or what the server gave
  const settling = isSettling({ askable, cols, target, awaitPane: entry.awaitPane, ageMs: Date.now() - entry.mountedAt });
  host.style.opacity = settling ? '0' : '';
  const cellEl = host.closest('.cell'); if (cellEl) cellEl.dataset.settling = settling ? '1' : '';   // a data attribute: syncCell rewrites the cell's classes
  const scrollX = !!(p && cols > p.cols) && !awaitGrant;
  // a horizontal scrollbar eats one row of the host
  const rows = Math.max(2, ((p && p.rows) || term.rows) - (scrollX ? 1 : 0));
  entry.fitCols = entry.colsAtBase || (p ? p.cols : 0); entry.fitRows = p ? p.rows : 0;
  host.style.overflowY = 'hidden';
  host.style.overflowX = scrollX ? 'auto' : 'hidden';
  scheduleFit(session);
  const key = `${cols}x${rows}`;
  if (term.cols === cols && term.rows === rows) { entry.laidOut = key; return false; }
  // A resize can drop xterm's viewport to the bottom: remember where the reader was, the full repaint that follows puts them back.
  { const b = term.buffer.active; if (b.viewportY < b.baseY) entry.keepFromBottom = b.baseY - b.viewportY; }
  try { term.resize(cols, rows); } catch { return false; }
  entry.laidOut = key;
  return true;
}

// Ask the server to resize the (detached) tmux window to what fits the host.
function scheduleFit(session) {
  const entry = state.terms.get(session);
  if (!entry) return;
  clearTimeout(entry.reqTimer);
  if (!state.fit || entry.noFit) return;
  entry.reqTimer = setTimeout(() => sendFit(session), entry.asked ? 700 : 60);   // the first ask of a card goes out at once: it is what the owner waits for
}
async function sendFit(session) {
  const entry = state.terms.get(session);
  const st = state.status?.[session];
  if (!entry || !st || !state.fit || document.hidden) return;
  if (st.attached) { entry.noFit = true; return; }
  const { host } = entry;
  if (!host || !host.isConnected || host.clientWidth < 20 || host.clientHeight < 20) return;
  const r = host.getBoundingClientRect();
  if (r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth) return;
  if (!entry.fitCols || !entry.fitRows) return;
  const cols = Math.max(20, Math.min(400, entry.fitCols)), rows = Math.max(5, Math.min(200, entry.fitRows));
  const key = `${cols}x${rows}`;
  const curC = entry.paneCols || st.cols, curR = entry.paneRows || st.rows;   // the live size from the pane stream beats the 1 s status poll
  // Already as good as a request can make it (at our width, about our height, or at what the server granted): no request. A touch on the card
  // or the address bar sliding in and out used to resize the window again each time and the card flashed.
  if (fitSatisfied({ cols, rows, curC, curR, granted: entry.granted })) { entry.reqKey = key; return; }
  // One window, many clients: claim the size once, then fight for it only while the user is using this client (fit-policy.js).
  const act = fitAction({ now: Date.now(), lastInput: lastInputAt, asked: !!entry.asked, askedSame: entry.reqKey === key,
    taken: Math.abs((curC || 0) - cols) > 1, hasFocus: document.hasFocus(), reqAt: entry.reqAt || 0, reclaims: entry.reclaims || 0 });
  if (act === 'wait') return;
  if (act === 'reclaim') entry.reclaims = (entry.reclaims || 0) + 1; else entry.reclaims = 0;
  entry.asked = true;
  entry.reqKey = key; entry.reqAt = Date.now();   // the previous grant stays until the new answer: the text must not jump back to full size meanwhile
  try {
    const res = await sendJson(`/api/resize/${encodeURIComponent(session)}`, { cols, rows });
    if (res.ok) { const g = await readJson(res, null); if (g && g.ok) entry.granted = { cols: g.cols, rows: g.rows, askedCols: cols, askedRows: rows }; }
    // The server sends the pane at its new size once the app has redrawn (resize-settle.js). A card being opened stays hidden until then
    // (entry.awaitPane, ended by writeToTerm); the timer is for a pane that never comes.
    const g = entry.granted;
    if (g && !entry.noFit && (entry.paneCols !== g.cols || entry.paneRows !== g.rows)) {
      entry.awaitPane = true;
      clearTimeout(entry.awaitTimer);
      entry.awaitTimer = setTimeout(() => { entry.awaitPane = false; relayoutTerm(session); }, 1500);
    }
    relayoutTerm(session);   // the grant decides whether the text may shrink and whether the card may show
    if (res.status === 409) entry.noFit = true;
    else if (!res.ok) setTimeout(() => { if (entry.reqKey === key) entry.reqKey = ''; }, 15000);
  } catch { entry.reqKey = ''; }
}

// Several views/devices can show one session at different sizes. Each client
// asks once per size, so a later resize from elsewhere would stick. Re-claim
// the size whenever the user actually interacts with this client: window
// focus, coming back to the tab, or touching a card.
// The user's last input in this page: only a client in use may take the shared window's size back (fit-policy.js).
let lastInputAt = 0;
for (const ev of ['pointerdown', 'touchstart', 'keydown', 'wheel']) document.addEventListener(ev, () => { lastInputAt = Date.now(); }, { capture: true, passive: true });
function refit(name) {
  const e = state.terms.get(name);
  if (!e) return;
  e.reqKey = ''; e.reclaims = 0;
  scheduleFit(name);
}
function refitVisible() { for (const name of state.terms.keys()) refit(name); }
window.addEventListener('focus', () => { lastInputAt = Date.now(); refitVisible(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) { lastInputAt = Date.now(); refitVisible(); } });
document.addEventListener('pointerdown', (e) => {
  const cell = e.target.closest?.('.cell[data-session]');
  if (cell) refit(cell.dataset.session);
}, true);

function setFont(n) {
  n = clampFont(n);
  if (n === state.font) return;
  state.font = n;
  lsSet(LS_FONT, String(n));
  document.documentElement.style.setProperty('--tf', String(n));
  for (const name of state.terms.keys()) relayoutTerm(name);
  syncSizeBtn();
}
// S / M / L (owner 2026-11-24): M is the default font, S and L are 2 below / above it; one button cycles M -> L -> S -> M
const MEDIUM_FONT = matchMedia('(max-width: 720px)').matches ? 11 : 12;
const sizeLetter = () => state.font > MEDIUM_FONT ? 'L' : state.font < MEDIUM_FONT ? 'S' : 'M';
function cycleSize() { const l = sizeLetter(); setFont(MEDIUM_FONT + (l === 'M' ? 2 : l === 'L' ? -2 : 0)); }
function syncSizeBtn(root) {   // root: a card still being built, not in the document yet
  const l = sizeLetter(), name = { S: 'small', M: 'medium', L: 'large' }[l];
  for (const b of (root || document).querySelectorAll('.fsz')) { b.textContent = l; b.setAttribute('aria-label', `Text size: ${name}`); }
}

// A window drag fires a resize every frame; each one re-fitted the font, resized xterm and cleared and rewrote the whole screen (about 25 full
// repaints in a 5 s drag: the flashing and the text size jumping, owner 2026-11-24). Now the first event of a drag lays out at once and the rest wait
// until the size has been quiet for SETTLE_MS, then lay out once.
const SETTLE_MS = 400;
let lastSizeEvent = 0;   // any window or card size event: layoutTerm (also reached from every status tick) waits while a drag is going on
const dragging = () => Date.now() - lastSizeEvent < SETTLE_MS;
function settled(fn) {
  let last = 0, timer = 0;
  return () => {
    const now = Date.now(), quiet = now - last > SETTLE_MS * 2; last = now; lastSizeEvent = now;
    clearTimeout(timer);
    if (quiet) { lastSizeEvent = 0; requestAnimationFrame(fn); } else timer = setTimeout(fn, SETTLE_MS + 30);
  };
}
function relayoutTerm(session) {
  const entry = state.terms.get(session);
  if (!entry) return;
  if (layoutTerm(session) && entry.lastPane != null) paintTerm(session, true);
}

// A pane in tmux's alternate screen (Claude Code fullscreen) has no scrollback to show: the wheel, a touch drag and the jump buttons
// are forwarded to the app (POST /api/scroll, alt-scroll.js): wheel notches of a few lines when the app tracks the mouse (Claude Code),
// else PageUp / PageDown. bug: lol-first-waves could not be scrolled.
// Fluid, not request-per-step (bug scroll-not-fluid): every pixel of wheel or finger counts (the remainder is kept, nothing is dropped by
// a throttle), one request is on its way at a time and what gathered meanwhile goes in the next one as `n` notches; the server answers
// once the app has redrawn and pushes the new pane at once, so the text moves in about one round trip instead of on the next 1 s tick.
// Claude Code scrolls one line per wheel notch: one notch per text row of travel, so the text follows the finger and a 100 px mouse
// notch moves about as far as it does in a normal card.
const altRowPx = (session) => { const e = state.terms.get(session); const h = e?.host?.clientHeight, r = e?.term?.rows; return h && r ? Math.max(8, h / r) : 16; };
function altScroll(session, dir, n = 1) {
  const e = state.terms.get(session);
  if (!e) return;
  if (dir === 'top' || dir === 'bottom') { e.altQ = 0; e.altUp = dir === 'top' ? 1e9 : 0; altPost(session, dir, 1); return; }
  e.altUp = Math.max(0, (e.altUp || 0) + (dir === 'up' ? n : -n));   // the scrollbar's estimate: rows scrolled up from the live end
  e.altQ = (e.altQ || 0) + (dir === 'up' ? n : -n);
  altPump(session);
}
function altPost(session, dir, n) {
  return sendJson(`/api/scroll/${encodeURIComponent(session)}`, { dir, n }).catch(() => {});
}
const ALT_MAX_NOTCHES = 60;   // = MAX_NOTCHES in alt-scroll.js
async function altPump(session) {
  const e = state.terms.get(session);
  if (!e || e.altBusy || !e.altQ) return;
  const n = Math.min(ALT_MAX_NOTCHES, Math.abs(e.altQ)), dir = e.altQ > 0 ? 'up' : 'down';
  e.altQ -= Math.sign(e.altQ) * n;
  e.altBusy = true;
  try { await altPost(session, dir, n); } finally { e.altBusy = false; }
  if (e.altQ) altPump(session);
}
const wheelPx = (ev) => ev.deltaY * (ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? 400 : 1);

// Smooth scroll (local-scroll.js, docs/SCROLL-DESIGN.md): a scroll toward older text in a fullscreen terminal shows the conversation the
// page already holds, `px` above its end, and scrolls it locally: no request per step, every pixel, real momentum, an exact scrollbar.
// -> the reader element, or null when the card stays on the forwarded scroll (setting off, no conversation file, not loaded yet).
const cardCell = (session) => els.cardPane?.querySelector(`.cell[data-session="${cssEscape(session)}"]`);
function localScrollEnter(session, px) {
  const e = state.terms.get(session), c = state.replies.get(session);
  if (state.scrollRd.has(session)) return cardCell(session)?.querySelector('.reader') || null;
  if (!localScrollEnters({ on: state.smoothScroll, reader: readerOn(session), alt: !!e?.alt, source: c?.fullSource, text: c?.full, px: Math.max(px, ENTER_PX) })) {
    if (state.smoothScroll && e?.alt && c && c.full == null && !c.fullBusy) { c.fullBusy = true; loadTranscript(session, c).finally(() => { c.fullBusy = false; }); }   // ready for the next scroll
    return null;
  }
  const cell = cardCell(session); if (!cell) return null;
  // the app itself was scrolled up (before the setting, or from another device): put it back at its live end, which is where the card returns to
  if (e.altUp || /Jump to bottom|new messages? \(ctrl\+End\)/i.test(e.lastPane || '')) altScroll(session, 'bottom');
  state.scrollRd.add(session);
  syncCell(cell);
  const el = cell.querySelector('.reader');
  wireLocalScroll(session, el);
  el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight - px);
  // The document was loaded when the card opened or at the last reply: fetch what the agent wrote since and swap it in under the reader's
  // position (text is only added at the end, so what is being read does not move).
  if (e.lastPane !== c.fullPane && !c.fullBusy) {
    c.fullBusy = true;
    const before = c.full;
    loadTranscript(session, c).finally(() => { c.fullBusy = false; c.fullPane = e.lastPane; if (c.full !== before && state.scrollRd.has(session) && cell.isConnected) paintReader(cell, session, { keepTop: true }); });
  }
  updateBar(cell);
  return el;
}
function localScrollExit(session) {
  if (!state.scrollRd.delete(session)) return;
  const cell = cardCell(session);
  if (cell) { syncCell(cell); relayoutTerm(session); updateBar(cell); }
}
// At the bottom, finger up, scroll at rest: the live screen comes back.
function wireLocalScroll(session, el) {
  if (el._localWired) return;
  el._localWired = true;
  let timer = 0;
  const check = () => {
    clearTimeout(timer);
    if (!state.scrollRd.has(session)) return;
    const idle = Date.now() - (el._scrollAt || 0);
    if (localScrollExits({ fromBottomPx: el.scrollHeight - el.clientHeight - el.scrollTop, touching: !!el._touching, idleMs: idle })) { localScrollExit(session); return; }
    if (el.scrollHeight - el.clientHeight - el.scrollTop <= 1) timer = setTimeout(check, 60);
  };
  el._localCheck = check;
  el.addEventListener('scroll', () => { el._scrollAt = Date.now(); check(); }, { passive: true });
  el.addEventListener('touchstart', () => { el._touching = true; el._fling = 0; }, { passive: true });
  for (const ev of ['touchend', 'touchcancel']) el.addEventListener(ev, () => { el._touching = false; el._scrollAt = Date.now(); check(); }, { passive: true });
}
function bindAltScroll(session, host) {
  let wheel = 0, ty = null, tacc = 0;
  let px = 16;
  let local = null, samples = [];   // local: the reader this touch scrolls (the gesture began on the terminal, which is hidden since)
  const notches = (acc) => Math.trunc(acc / px);
  host.addEventListener('wheel', (e) => {
    const entry = state.terms.get(session);
    if (entry) entry.scrollAt = Date.now();
    if (!entry?.alt) return;
    e.preventDefault(); e.stopPropagation();
    px = altRowPx(session);
    wheel += wheelPx(e);
    if (wheel <= -ENTER_PX && localScrollEnter(session, -wheel)) { wheel = 0; return; }   // the next wheel events land on the reader itself
    const k = notches(wheel);
    if (k) { altScroll(session, k < 0 ? 'up' : 'down', Math.abs(k)); wheel -= k * px; }
  }, { capture: true, passive: false });
  host.addEventListener('touchstart', (e) => { ty = e.touches[0]?.clientY ?? null; tacc = 0; local = null; samples = []; }, { capture: true, passive: true });
  host.addEventListener('touchmove', (e) => {
    const entry = state.terms.get(session);
    if (entry) entry.scrollAt = Date.now();
    if (!entry?.alt || ty == null) return;
    const y = e.touches[0].clientY, dy = y - ty; tacc += dy; ty = y;
    e.preventDefault();
    if (local) {   // the finger moves the document pixel for pixel
      local.scrollTop -= dy; local._scrollAt = Date.now();
      samples.push({ t: performance.now(), y }); if (samples.length > 12) samples.shift();
      return;
    }
    if (tacc >= ENTER_PX && (local = localScrollEnter(session, tacc))) { local._touching = true; local._fling = 0; samples = [{ t: performance.now(), y }]; tacc = 0; return; }
    px = altRowPx(session);
    const k = notches(tacc);   // finger down = older, like a list
    if (k) { altScroll(session, k > 0 ? 'up' : 'down', Math.abs(k)); tacc -= k * px; }
  }, { capture: true, passive: false });
  const lift = () => {
    const el = local; local = null; ty = null;
    if (!el) return;
    el._touching = false; el._scrollAt = Date.now();
    // the fling the browser would have given a native scroll: this touch began on the terminal, so it is ours to continue
    let v = flingVelocity(samples, performance.now()), last = performance.now();
    const id = el._fling = Math.random();
    const step = (now) => {
      if (el._fling !== id || !state.scrollRd.has(session)) return;
      const f = flingStep(v, now - last); last = now; v = f.v;
      const top = el.scrollTop; el.scrollTop = top - f.dy;
      if (f.done || el.scrollTop === top) { el._localCheck?.(); return; }
      requestAnimationFrame(step);
    };
    if (v) requestAnimationFrame(step); else el._localCheck?.();
  };
  host.addEventListener('touchend', lift, { capture: true, passive: true });
  host.addEventListener('touchcancel', lift, { capture: true, passive: true });
}

// Always-visible scrollbar at the RIGHT EDGE OF THE CARD (the .cell, not the text column), one per card, drawn by us: native bars are overlay
// bars that hide when idle (phones, macOS) and xterm's own painted over the text. It follows whatever body the card shows:
//  - the reader: real scrollTop / scrollHeight;
//  - a terminal with scrollback: xterm's real viewportY / baseY;
//  - a fullscreen (alternate-screen) terminal: there is no scrollback and the app's position cannot be read, so the thumb is an ESTIMATE:
//    the notches sent up over the conversation's length (barMetrics), snapped to the bottom whenever Claude Code stops showing "Jump to bottom".
//    The saved reader / terminal choice is the user's (the >_ button) and is never changed here. With "Smooth scroll" on, a scroll up shows
//    the conversation in the card until the bottom is reached again (localScrollEnter: per card, never saved), so the bar is the real one.
// Thumb: >= 28 px, bright on a visible track; drag it or tap the track to jump (reader / scrollback terminal).
const SBAR_PX = 12;
function ensureBar(cell) {
  let bar = cell._sbar;
  if (bar && bar.isConnected) return bar;
  bar = document.createElement('div'); bar.className = 'cbar';
  const thumb = document.createElement('div'); thumb.className = 'cthumb'; bar.appendChild(thumb);
  cell.appendChild(bar); cell._sbar = bar;
  const metrics = () => barMetrics(cell);
  const toFrac = (ev) => { const r = bar.getBoundingClientRect(); return Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height)); };
  const jump = (ev) => {
    const m = metrics(); if (!m || !m.draggable) return;
    const f = toFrac(ev);
    if (m.kind === 'reader') m.el.scrollTop = f * (m.el.scrollHeight - m.el.clientHeight);
    else m.entry.term.scrollToLine(Math.round(f * m.entry.term.buffer.active.baseY));
    updateBar(cell);
  };
  bar.addEventListener('pointerdown', (ev) => {
    ev.preventDefault(); ev.stopPropagation();
    let m = metrics();
    if (m && m.kind === 'alt' && localScrollEnter(cell.dataset.session, 0)) m = metrics();   // smooth scroll: the estimate becomes the document's real bar
    if (m && !m.draggable) return;
    bar.setPointerCapture(ev.pointerId); jump(ev);
    const rdEl = m && m.kind === 'reader' ? m.el : null;
    if (rdEl) rdEl._touching = true;   // a drag that passes the bottom does not leave the document under the pointer
    const mv = (e) => jump(e), up = () => { if (rdEl) { rdEl._touching = false; rdEl._scrollAt = Date.now(); rdEl._localCheck?.(); } bar.removeEventListener('pointermove', mv); bar.removeEventListener('pointerup', up); bar.removeEventListener('pointercancel', up); };
    bar.addEventListener('pointermove', mv); bar.addEventListener('pointerup', up); bar.addEventListener('pointercancel', up);
  });
  return bar;
}
// -> { kind, el, entry, top, size, pos (0 top .. 1 bottom), frac (thumb length / track), draggable } or null (nothing to show)
function barMetrics(cell) {
  const name = cell.dataset.session; if (!name) return null;
  const rd = cell.classList.contains('rd-on'), doc = cell.classList.contains('doc-on');
  if (doc) return null;
  if (rd) {
    const el = cell.querySelector('.reader'); if (!el) return null;
    const over = el.scrollHeight - el.clientHeight;
    return { kind: 'reader', el, top: el.offsetTop, size: el.clientHeight, pos: over > 0 ? el.scrollTop / over : 1, frac: el.scrollHeight ? el.clientHeight / el.scrollHeight : 1, draggable: over > 1 };
  }
  const entry = state.terms.get(name); const host = entry?.host; if (!entry || !host || !host.isConnected) return null;
  const b = entry.term.buffer.active;
  if (entry.alt) {
    // ESTIMATE (the app's position cannot be read): rows scrolled up = the wheel / touch notches sent (one row each), over the conversation's
    // length in rows (the loaded conversation's lines, at least two screens). At the live end ("Jump to bottom" gone) it snaps to the bottom.
    const scrolled = /Jump to bottom|new messages? \(ctrl\+End\)/i.test(entry.lastPane || '');   // Claude Code's hints while scrolled up
    if (!scrolled && Date.now() - (entry.scrollAt || 0) > 2500) entry.altUp = 0;   // not while the app is still redrawing after a scroll
    const rows = entry.term.rows || 24, full = state.replies.get(name)?.full;
    const total = Math.max(rows * 2, full ? Math.round(full.split('\n').length * 1.4) : 0);
    const up = Math.min(total, entry.altUp || (scrolled ? rows : 0));
    return { kind: 'alt', entry, top: host.offsetTop, size: host.clientHeight, pos: 1 - up / total, frac: rows / (total + rows), draggable: false };
  }
  return { kind: 'term', entry, top: host.offsetTop, size: host.clientHeight, pos: b.baseY > 0 ? b.viewportY / b.baseY : 1, frac: b.baseY + entry.term.rows ? entry.term.rows / (b.baseY + entry.term.rows) : 1, draggable: b.baseY > 0 };
}
function updateBar(cell) {
  const m = barMetrics(cell);
  const bar = cell._sbar || (m ? ensureBar(cell) : null);
  if (!bar) return;
  if (!m || m.size <= 0) { bar.style.display = 'none'; return; }
  bar.style.display = '';
  bar.style.top = `${m.top}px`; bar.style.height = `${m.size}px`;
  const th = Math.max(28, Math.round(m.size * Math.min(1, m.frac)));
  const thumb = bar.firstChild;
  thumb.style.height = `${th}px`;
  thumb.style.transform = `translateY(${Math.round((m.size - th) * Math.min(1, Math.max(0, m.pos)))}px)`;
  bar.classList.toggle('est', m.kind === 'alt');
}
function updateBars() { for (const cell of document.querySelectorAll('.cell[data-session]')) { try { updateBar(cell); } catch { /* a card mid-render */ } } }
setInterval(updateBars, 100);   // cheap: a handful of layout reads; follows wheel, touch, drag, repaint, resize and reader / terminal switches alike

function mountTerm(session, host) {
  if (!host) return;
  const entry = getTerm(session);
  const { term } = entry;
  entry.reqKey = '';   // newly shown here: claim the size again (last viewer wins)
  try {
    if (term.element && term.element.parentNode === host && entry.host === host) {
      // already mounted here
    } else {
      // Clear anything else in the host except our own element.
      for (const ch of Array.from(host.childNodes)) {
        if (ch !== term.element) host.removeChild(ch);
      }
      if (term.element) {
        host.appendChild(term.element);
      } else {
        term.open(host);
      }
    }
  } catch (err) {
    console.warn('[mountTerm]', session, err);
    return;
  }
  if (term.element && !entry.tapLinks) { entry.tapLinks = true; registerTapLinks(term, term.element, (url) => { window.open(url, '_blank', 'noopener'); }); }   // a finger tap opens a URL (xterm needs a hover)
  if (entry.host !== host) {
    entry.host = host;
    bindAltScroll(session, host);
    if (entry.ro) entry.ro.disconnect();
    if (typeof ResizeObserver !== 'undefined') {
      const relayout = settled(() => relayoutTerm(session));
      entry.ro = new ResizeObserver(() => { keepLiveEnd(session); relayout(); });
      entry.ro.observe(host);
    }
  }
  requestAnimationFrame(() => relayoutTerm(session));
  setTimeout(() => relayoutTerm(session), 120);
  if (entry.lastPane != null) paintTerm(session, true);
}

// Write clear + content in ONE write() so there is never a blank frame, and
// keep the user's scroll position if they had scrolled up.
function paintTerm(session, force) {
  const entry = state.terms.get(session);
  if (!entry || entry.lastPane == null || !entry.term.element) return;
  const { term } = entry;
  if (entry.selecting || term.hasSelection()) { entry.held = true; return; }
  const buf = term.buffer.active;
  const kept = entry.keepFromBottom || 0;
  const atBottom = !kept && buf.viewportY >= buf.baseY;
  const fromBottom = kept || buf.baseY - buf.viewportY;
  const ai = sendersOf(session);
  const rawText = closeBgAtNewlines(tintOwnerPrompts(stripResizeHint(stripDiffPanel(entry.lastPane)), (t) => !!aiSenderOf(t, ai)).replace(/\n+$/, ''));
  if (stripAnsi(rawText).split('\n').slice(-term.rows).some((line) => /^\s*Running .+ · \d+s/.test(line))) entry.runningAt = Date.now();
  const text = holdRunningLine(entry.painted?.text, rawText, Date.now() - (entry.runningAt || 0), term.rows);
  // Only rows of the visible screen changed (the usual tick of a live session): overwrite them in place, no clear, no blink, scroll untouched.
  // A resize, a changed history line or a changed line count is a full repaint; so is every 60th paint, as a cheap guard against drift.
  // The drift guard (a full repaint every 60th paint) waits while the reader is scrolled up: it is exactly the jump they would see.
  const grid = `${term.cols}x${term.rows}`;
  // A fullscreen pane rewrites every visible row in place: nothing can drift, so no guard repaint (it flashed once a minute).
  const painted = entry.painted && entry.painted.grid === grid && (entry.painted.n < 60 || !atBottom || entry.alt) ? entry.painted : null;
  const plan = force ? { mode: 'full' } : planPaint(painted && painted.text, text, term.rows, !!entry.alt);
  if (plan.mode === 'skip') { if (plan.text != null && painted) painted.text = plan.text; return; }
  if (plan.mode === 'inplace' || plan.mode === 'append') { term.write(plan.data); entry.painted = { grid, text: plan.text != null ? plan.text : text, n: painted.n + 1 }; return; }
  // A full repaint (a history line changed) while the reader is scrolling: wait until the wheel / finger has been still for a moment.
  if (!force && !atBottom && Date.now() - (entry.scrollAt || 0) < 1200) {
    clearTimeout(entry.deferTimer);
    entry.deferTimer = setTimeout(() => paintTerm(session), 1300);
    return;
  }
  const regrid = entry.painted?.grid !== grid;
  entry.painted = { grid, text, n: 0 };
  entry.keepFromBottom = 0;
  const data = '\x1b[?25l\x1b[3J\x1b[2J\x1b[H' + text;
  const restore = () => {
    const b = term.buffer.active;
    // Put the reader back at once: with smooth scrolling on, the restore glided from the top of the rewritten buffer (a 2 500 px sweep).
    const smooth = term.options.smoothScrollDuration;
    if (smooth) term.options.smoothScrollDuration = 0;
    if (atBottom) term.scrollToBottom();
    else term.scrollToLine(Math.max(0, b.baseY - fromBottom));
    if (smooth) term.options.smoothScrollDuration = smooth;
  };
  // The grid just changed size: write in this same task. term.write() parses later, and the browser drew the old text in the new grid first.
  if (regrid && typeof term._core?.writeSync === 'function') { term._core.writeSync(data); restore(); }
  else term.write(data, restore);
}

function writeToTerm(session, pane, dims) {
  state.paneText.set(session, pane);
  const entry = state.terms.get(session);
  if (entry) {
    let relaid = false;
    const arrived = entry.awaitPane && dims && entry.granted && dims.cols === entry.granted.cols && dims.rows === entry.granted.rows;
    if (arrived) { entry.awaitPane = false; clearTimeout(entry.awaitTimer); }
    if (dims && dims.cols && (dims.cols !== entry.paneCols || dims.rows !== entry.paneRows)) {
      entry.paneCols = dims.cols; entry.paneRows = dims.rows;
      relaid = layoutTerm(session);
    } else if (arrived) relaid = layoutTerm(session);   // same size as before: only show the card
    if (entry.lastPane === pane && !relaid) {
      // identical text and same grid: nothing to do
    } else {
      const first = entry.lastPane == null;
      entry.lastPane = pane;
      paintTerm(session);
      if (!first && visibleReader(session)) { liveReader.poke(session); if (stateOf(session) === 'working') repaintReader(session); }   // the screen's newest reply at once (reader-live.js)
    }
  }
  onPane(session, pane);
}

// ---------- WebSocket ----------
function wantSession(session) {
  // Before the first status/session list we can't know; after, only connect
  // sockets for sessions that exist.
  const known = Object.keys(state.status || {});
  return !known.length || known.includes(session);
}

function closeStale() {
  const known = Object.keys(state.status || {});
  if (!known.length) return;
  for (const [name, ws] of Array.from(state.ws.entries())) {
    if (!known.includes(name)) {
      state.ws.delete(name);
      try { ws.close(); } catch {}
    }
  }
}

function connectSession(session) {
  if (!wantSession(session)) return;
  const cur = state.ws.get(session);
  if (cur && (cur.readyState === 0 || cur.readyState === 1)) return;
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/ws/${encodeURIComponent(session)}`);
  let tries = (cur && cur._tries) || 0;
  ws._tries = tries;
  ws.onopen = () => { ws._tries = 0; };
  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'snapshot') {
        const entry = state.terms.get(msg.session);
        if (entry) entry.alt = !!msg.alt;
        if (!msg.alt && state.scrollRd.has(msg.session)) localScrollExit(msg.session);   // the app left fullscreen: its terminal has scrollback again
        if (entry?.alt && !entry.preloaded) {   // a fullscreen session: have its whole conversation ready before the first scroll (the reader shows it, scrolls locally)
          entry.preloaded = true;
          const c = state.replies.get(msg.session) || { hash: null, at: 0, text: '' };
          state.replies.set(msg.session, c);
          if (autoFullDue(c) || (c.fullPartial && !c.wantFull)) { c.autoFull = true; c.wantFull = true; loadTranscript(msg.session, c, { full: true }).then((ok) => { autoFullDone(c, ok); const cur = cardCell(msg.session); if (cur && state.smoothScroll) paintReader(cur, msg.session); }); }   // painted while hidden: the first scroll shows it at once
        }   // alternate screen, no scrollback: the wheel goes to the app (altScroll)
        if (entry?.historyLines > 1000) {
          fetch(`/api/pane/${encodeURIComponent(msg.session)}?lines=${entry.historyLines}`)
            .then(jsonOrNull).then((d) => { if (d) writeToTerm(msg.session, d.pane, { cols: d.cols || msg.cols, rows: d.rows || msg.rows }); }).catch(() => {});
        } else writeToTerm(msg.session, msg.pane, { cols: msg.cols, rows: msg.rows });
      } else if (msg.type === 'transcript') {   // the session file was just written: the reader follows it now (transcript-watch.js)
        if (visibleReader(msg.session)) liveReader.poke(msg.session);
        sidePanel?.poke(msg.session);
      }
    } catch {}
  };
  ws.onclose = () => {
    if (state.ws.get(session) === ws) state.ws.delete(session);
    else return;               // superseded / intentionally closed
    if (!wantSession(session)) return;
    const delay = Math.min(15000, 2000 * Math.pow(1.6, ws._tries || 0));
    setTimeout(() => {
      connectSession(session);
      const next = state.ws.get(session);
      if (next) next._tries = (ws._tries || 0) + 1;
    }, delay);
  };
  ws.onerror = () => { try { ws.close(); } catch {} };
  state.ws.set(session, ws);
}

function statusRetryDelay(tries) { return Math.min(15000, 1000 * Math.pow(1.6, Math.max(0, tries - 1))); }

function connectStatus() {
  if (state.statusWs && (state.statusWs.readyState === 0 || state.statusWs.readyState === 1)) return;
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/ws/status`);
  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'status') {
        onBuild(msg.build);
        state.status = msg.status;
        closeStale();
        for (const [name, e] of state.terms) {
          if (e.noFit && !msg.status[name]?.attached) { e.noFit = false; e.reqKey = ''; }
          relayoutTerm(name);
        }
        onStatus();
      } else if (msg.type === 'leases') {
        onLeases(msg);
      } else if (msg.type === 'deploys') {
        onDeploys(msg.deploys);
      } else if (msg.type === 'health') {
        onHealth(msg.health);
      } else if (msg.type === 'disk') {
        onDisk(msg.disk);
      } else if (msg.type === 'quota') {
        onQuota(msg.quota); quotaRerender?.();
      } else if (msg.type === 'credits') {
        state.credits = msg.credits; onQuota(state.quota); quotaRerender?.();
      } else if (msg.type === 'runpod') {
        state.runpod = msg.runpod; onQuota(state.quota); quotaRerender?.();
      } else if (msg.type === 'bots') {   // a webhook bot replied: the open card and the bot rows repaint now
        if (botsView) botsView.refresh?.();
        else fetch('/api/bots', { credentials: 'same-origin' }).then(jsonOrNull).then((j) => { if (j && j.bots) onBots(j.bots); }).catch(() => {});
      } else if (msg.type === 'grokbot') {
        state.grokbot = msg.grokbot; onQuota(state.quota); quotaRerender?.();
      } else if (msg.type === 'apiCredit') {
        state.apiCredit = msg.apiCredit; onQuota(state.quota); quotaRerender?.();
      }
    } catch {}
  };
  ws.onopen = () => { state.statusTries = 0; };
  // back off while the server is away (a restart, a deploy): 1 s, 1.6 s, 2.6 s ... up to 15 s, like the session sockets
  ws.onclose = () => { state.statusWs = null; setTimeout(connectStatus, statusRetryDelay(state.statusTries = (state.statusTries || 0) + 1)); };
  ws.onerror = () => { try { ws.close(); } catch {} };
  state.statusWs = ws;
}


// ---------- server event hooks ----------
// Called by connectStatus / writeToTerm. Everything below updates the DOM in
// place (no innerHTML rebuild per tick) so cards never flash or remount.

function onStatus() {
  state.statusAt = Date.now();
  state.cloudViewSync?.();
  // Session set comes from the status keys; keep our stable order.
  const names = Object.keys(state.status);
  const known = state.sessions.map((s) => s.name);
  const changedSet = names.length !== known.length || names.some((n) => !known.includes(n));
  if (changedSet) {
    const added = known.length ? names.filter((n) => !known.includes(n)) : [];   // empty on the first status: nothing is "new" yet
    state.sessions = names.map((n) => state.sessions.find((s) => s.name === n) || { name: n, cmd: state.status[n].cmd || '' });
    sortSessions();
    // a session that just started (or was resumed from Parked) opens the group it landed in, so it is not hidden by a fold
    for (const n of added) revealInSide(n);
    if (state.active && !names.includes(state.active) && !pendingNew(state.active)) state.active = null;
    if (!state.active && state.mode !== 'card' && state.sessions[0]) state.active = state.sessions[0].name;
    // QF-12: drop the lock when the locked session goes away (killed, renamed, daemon restart
    // before reattach). A stale lock would block focus for every nav tap with no UI for it.
    if (state.lockedSessions.some((x) => !names.includes(x))) {
      state.lockedSessions = state.lockedSessions.filter((x) => names.includes(x));
      lsSet(LS_LOCKED, JSON.stringify(state.lockedSessions));
    }
    renderAll();
  } else {
    syncAll();
  }
  alertTransitions();
  warmReaders();
  if (popupApi) popupApi.tick();
}

// ---------- deploy banner: shown while a deploy is running, queued or waiting for approval ----------
state.depSeen = new Map();   // deploy id -> ms when this page first saw it running (the registry has no start time)
function noteDeploys(d) {
  const live = new Set();
  for (const x of d?.deploys || []) {
    if (x.state === 'running') { live.add(x.id); if (!state.depSeen.has(x.id)) state.depSeen.set(x.id, x.started ? x.started * 1000 : Date.now()); }
  }
  for (const id of [...state.depSeen.keys()]) if (!live.has(id)) state.depSeen.delete(id);
  renderDeployBanner();
}
// the names come with the lease list (GET /api/leases .deviceNames)
const namedDevices = (text) => nameDevices(text, state.deviceNames);
function renderDeployBanner() {
  const el = $('#deployBanner');
  if (!el) return;
  const m = deployModel(state.deploys?.deploys || [], { lane: state.integ?.requests || [], since: (id) => state.depSeen.get(id) || null, dur: fmtDur, shortRef, named: namedDevices });
  const key = `${m.key}|${m.rows.map((r) => `${r.who}${r.blocking.join()}`).join('|')}`;   // the names may arrive after the deploy
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  el.className = `tile dp${m.idle ? ' idle' : m.wait ? ' wait' : ''}`;
  el.innerHTML = tileHeadHtml({ count: m.count, title: m.title, line: m.line, meta: m.meta, idle: m.idle, spin: m.spin });
  setTilePop(el, m.idle ? null : () => deployRowsHtml(m.rows), (pop) => {
    for (const b of pop.querySelectorAll('[data-dep-open]')) b.onclick = () => { closeTilePop(); openPlatforms({ deploy: b.dataset.depOpen }); };
  });
  syncAlertRowVisibility();
}

// ---------- status tiles: one dropdown at a time, under its tile; a tile redrawn while open refreshes its list ----------
function closeTilePop() {
  const p = document.getElementById('tilePop');
  if (!p) return;
  document.querySelector(`#${p.dataset.tile} .th`)?.setAttribute('aria-expanded', 'false');
  p.remove();
}
function openTilePop(tile) {
  closeTilePop();
  if (!tile._pop) return;
  const pop = document.createElement('div');
  pop.id = 'tilePop'; pop.className = 'tilepop'; pop.dataset.tile = tile.id;
  pop.innerHTML = tile._pop.html();
  document.body.appendChild(pop);
  const r = tile.getBoundingClientRect();
  pop.style.minWidth = `${Math.min(Math.max(r.width, 260), 440)}px`;
  pop.style.top = `${r.bottom + 6}px`;
  pop.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - pop.offsetWidth - 8))}px`;
  tile.querySelector('.th')?.setAttribute('aria-expanded', 'true');
  tile._pop.wire(pop);
}
// html: () => the dropdown's rows (null = nothing to open); wire(pop) sets the row handlers
function setTilePop(tile, html, wire) {
  tile._pop = html ? { html, wire } : null;
  const head = tile.querySelector('.th');
  if (head && html) head.onclick = (e) => { e.stopPropagation(); if (document.getElementById('tilePop')?.dataset.tile === tile.id) closeTilePop(); else openTilePop(tile); };
  if (document.getElementById('tilePop')?.dataset.tile === tile.id) { if (html) openTilePop(tile); else closeTilePop(); }
}
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#tilePop, .tile .th')) closeTilePop(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeTilePop(); });

// ---------- disk banner: the disk-space safety policy (reason code disk_low) ----------
// Amber while the volume is only warned about, red while new work is refused. Running sessions are never blocked.
const diskGb = (b) => `${(Number(b || 0) / 2 ** 30).toFixed(Number(b || 0) < 10 * 2 ** 30 ? 1 : 0)} GB`;

function onDisk(d) {
  state.disk = d || null;
  renderDiskBanner();
}

function renderDiskBanner() {
  const el = $('#diskBanner');
  if (!el) return;
  const v = diskBannerView(state.disk);
  if (!v.show) { el.classList.add('hidden'); el.dataset.key = ''; el.dataset.reason = ''; el.innerHTML = ''; return; }
  if (el.dataset.key === v.key) return;
  el.dataset.key = v.key;
  el.dataset.reason = v.reason;
  el.className = `diskan ${v.hold ? 'hold' : 'warn'}`;
  el.innerHTML = `<span class="dicon">${icon('alert', 14)}</span>`
    + `<span class="dlbl">${v.label}</span>`
    + `<span class="dtxt" title="${escapeHtml(v.text)}">${escapeHtml(v.text)}</span>`
    + `<span class="dmore" title="What is using the space">${icon('chevron-right', 13)}</span>`;
  el.onclick = () => openDiskDetail();
}

async function openDiskDetail() {
  // The detail (top consumers) is read live; the banner itself never waits for it.
  try {
    const r = await fetch('/api/disk');
    if (r.ok) onDisk(await r.json());
  } catch { /* the cached reading stays */ }
  const d = state.disk || {};
  openSheet('Disk space', (api) => {
    const pct = (x) => (x && x.pct != null ? `${Math.round(x.pct)}%` : '–');
    const vol = (d.disks || []).map((x) => `<div class="dk-row"><span class="dk-k">${escapeHtml(x.path)}</span><b>${pct(x)}</b><i>${x.free != null ? `${diskGb(x.free)} free` : ''}</i></div>`).join('');
    const top = (d.top || []).map((t) => `<div class="dk-row"><span class="dk-k" title="${escapeHtml(t.path)}">${escapeHtml(t.path)}</span><b>${diskGb(t.bytes)}</b><i>${escapeHtml(t.label || '')}</i></div>`).join('');
    api.body.innerHTML = `<p class="dk-note">${escapeHtml(diskDetailNote(d))}</p>`
      + `<div class="dk-sec">Volumes</div>${vol || '<div class="sheet-empty">no reading</div>'}`
      + `<div class="dk-sec">Biggest folders</div>${top || '<div class="sheet-empty">nothing measured yet</div>'}`;
  });
}

// ---------- deploy queue (TASK-44 phase 7) ----------
const DEP_PENDING = ['queued', 'running'];
function onDeploys(d) {
  state.deploys = d;
  noteDeploys(d);
  renderLeaseBar();
  if (state.platSheet) state.platSheet();
  const waiting = (d?.deploys || []).filter((x) => x.state === 'awaiting-approval').length;
  els.mgrBtn.classList.toggle('badge', waiting > 0);
  $('#moreBtn')?.classList.toggle('badge', waiting > 0);
  els.mgrBtn.title = waiting ? `AI manager · ${waiting} deploy${waiting > 1 ? 's' : ''} need approval` : 'AI manager: auto-answers, log';
  if (state.depSheet) state.depSheet();
}

function renderLeaseBar() {
  const el = $('#leaseBar');
  if (!el) return;
  const ls = state.leases?.leases || [];
  const deps = state.deploys?.deploys || [];
  const rows = leaseRows(ls, state.leases?.queue || [], { short: shortResource, blocks: (l) => blocksDeploy(l, deps), named: namedDevices });
  const key = JSON.stringify([state.leases?.error || '', rows.map((r) => [r.env, r.resource, r.state, r.wait, r.name, r.who, r.blocked])]);
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  const blocks = ls.some((l) => blocksDeploy(l, deps));
  const m = leaseModel(ls, { summary: namedDevices(leaseHolders(ls)), blocks, error: state.leases?.error || null });
  el.className = `tile ls${m.idle ? ' idle' : ''}${blocks ? ' blocks' : ''}`;
  el.innerHTML = tileHeadHtml({ count: m.count, title: 'Leases', line: m.line, idle: m.idle });
  el.title = namedDevices(ls.map((l) => `${holderName(l)}: ${shortResource(l)}`).join('\n'));
  // held leases, then queued claims (the open list is redrawn as the minutes tick); a row opens Platforms (the [data-plat] handler below)
  setTilePop(el, m.idle ? null : () => leaseRowsHtml(rows), () => {});
  syncAlertRowVisibility();
}
function onLeases(msg) {
  state.leases = msg;       // {leases, waiters, hostname, deviceNames} or {error}
  if (msg.deviceNames) state.deviceNames = msg.deviceNames;
  renderLeaseBar();
  renderDeployBanner();
  if (state.platSheet) state.platSheet();
}

function onPane(session, pane) {
  if (state.mode !== 'list') return;
  const row = els.listPane.querySelector(`[data-session="${cssEscape(session)}"] .last`);
  if (row) setRowLast(row, session);
}

// Stable alphabetical order by display name. Cards must not jump around
// under your thumb; "needs you" is surfaced by the banner, not by reordering.
// Grid order: the user's saved order first (drag / arrows), then the rest
// alphabetically. Cards never reorder on their own.
function sortSessions() {
  const idx = new Map((state.layout.order || []).map((n, i) => [n, i]));
  const pins = new Set(state.layout.pins);
  const rank = (n) => idx.has(n) ? idx.get(n) : Infinity;
  state.sessions.sort((a, b) => ((pins.has(b.name) ? 1 : 0) - (pins.has(a.name) ? 1 : 0)) || (rank(a.name) - rank(b.name)) ||
    displayName(a.name).localeCompare(displayName(b.name)));
}

// Move a session to index `to` in the full order and persist it.
function moveSessionTo(name, to) {
  const names = state.sessions.map((s) => s.name);
  const from = names.indexOf(name);
  if (from < 0) return;
  to = Math.max(0, Math.min(names.length - 1, to));
  if (to === from) return;
  names.splice(from, 1);
  names.splice(to, 0, name);
  state.layout.order = names;
  saveLayout();
  sortSessions();
  renderTabStrip();
  if (state.mode === 'grid') renderGrid();
  syncAll();
}
// Drag-drop: two cards trade places, the rest stay where they are.
function swapSessions(a, b) {
  const names = state.sessions.map((s) => s.name);
  const i = names.indexOf(a), j = names.indexOf(b);
  if (i < 0 || j < 0 || i === j) return;
  [names[i], names[j]] = [names[j], names[i]];
  state.layout.order = names;
  saveLayout();
  sortSessions();
  renderTabStrip();
  if (state.mode === 'grid') renderGrid();
  syncAll();
}
// Arrow move inside the grid: left/right = ±1, up/down = ± one row.
function gridCols() {
  const cols = getComputedStyle(els.gridPane).gridTemplateColumns.split(' ').filter(Boolean).length;
  return Math.max(1, cols);
}
function moveSession(name, dir) {
  const i = state.sessions.findIndex((s) => s.name === name);
  const step = { left: -1, right: 1, up: -gridCols(), down: gridCols() }[dir];
  moveSessionTo(name, i + step);
}
function byUrgency(list) {
  return [...list].sort((a, b) =>
    byPriority(prioOf(a.name), prioOf(b.name)) ||
    (STATE_RANK[vstateOf(a.name)] - STATE_RANK[vstateOf(b.name)]) ||
    displayName(a.name).localeCompare(displayName(b.name)));
}
// Filters: status (state.filter, also set by the top-bar count chips),
// project (GitHub repo / folder), agent, and fTask (TASK-prefix only).
// Tasks is off by default and never applies in the phone view: the funnel and its chips are hidden there, so a list
// cut down to the TASK sessions could not be undone (owner 2026-11-29: "I only see 1 session").
const LS_FILTERS = 'ghosty.filters';
const LS_FTASK = 'ghosty.fTask';   // '1' / '0'; absent = use the viewport default
const LS_FBOTS = 'ghosty.fBots';   // the bot icon of the list header (TASK-280): 'only' | 'hide' | 'all' ('1' is the old on/off key)
// Owner 2026-11-12: the GitHub name virtualpytest-internal reads as virtualpytest, and a session in no repo (notes folders,
// removed daily-game worktrees) belongs to virtualpytest too: there is no "no repo" or agent-named group.

const FALLBACK_PROJECT = 'virtualpytest';
function projectOf(n) { const st = state.status[n]; const p = st?.project || st?.repo || (st ? FALLBACK_PROJECT : ''); return projectName(p); }
// the project each top-row list is cut down to ('' = all), remembered per list: ny Needs you, sg Suggestions, in Integration
const LS_TILE_PROJECT = 'ghosty.tileProject';
function tileProject(list) { try { return JSON.parse(localStorage.getItem(LS_TILE_PROJECT) || '{}')[list] || ''; } catch { return ''; } }
function setTileProject(list, project) {
  let all = {}; try { all = JSON.parse(localStorage.getItem(LS_TILE_PROJECT) || '{}') || {}; } catch { /* start over */ }
  try { localStorage.setItem(LS_TILE_PROJECT, JSON.stringify({ ...all, [list]: project })); } catch { /* private mode: this page only */ }
}
function wireProjectBar(pop, list, redraw) {
  for (const b of pop.querySelectorAll('[data-pf]')) b.onclick = (e) => { e.stopPropagation(); setTileProject(list, b.dataset.pf); redraw(); };
}
const noneForHtml = (project) => `<div class="pfnone">Nothing for ${escapeHtml(project)}</div>`;
const laneProject = (r) => projectName(r.repo);
function isTaskSession(n) { return /^TASK[-_]/i.test(displayName(n)); }
function taskFilterActive() {
  return !phoneView.matches && state.fTask && state.sessions.some(({ name }) => !state.layout.hidden.includes(name) && isTaskSession(name));
}
function matchesFilter(n, tasksOnly) {
  if (state.layout.hidden.includes(n)) return false;   // hidden by the owner (sidebar eye button); listed under Hidden in the sidebar footer
  // A session shown as 'deploy' (waiting on a deploy) matches the 'deploy' filter,
  // not its raw working/done/idle state.
  // filters are cumulative: several values in a group match any of them (done + working), the groups combine with AND
  if (state.filter.length && !state.filter.includes(filterStateOf(n))) return false;
  if (state.fProject.length && !state.fProject.some((v) => projectOf(n) === (v === '-' ? '' : v))) return false;
  if (state.fAgent.length && !state.fAgent.some((v) => agentOf(n) === v)) return false;
  if (tasksOnly && !isTaskSession(n)) return false;
  return true;
}
function anyFilter(tasksOnly = taskFilterActive()) { return !!(state.filter.length || state.fProject.length || state.fAgent.length || tasksOnly); }
const toggleIn = (arr, v) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);   // click an active value to unselect it
function visibleSessions() {
  const tasksOnly = taskFilterActive();
  if (!anyFilter(tasksOnly) && !state.layout.hidden.length) return state.sessions;
  return state.sessions.filter((s) => matchesFilter(s.name, tasksOnly));
}

// ---------- data ----------
async function fetchInitial() {
  try {
    const r = await fetch('/api/sessions?cloud=1');
    const data = await r.json();
    state.sessions = data.sessions || [];
    state.status   = data.status   || {};
    state.statusAt = Date.now();
    state.links = data.links || {};   // configured langfuse / https PUBLIC_URL (server env), either may be null
    sortSessions();
    if (!state.active && state.mode !== 'card' && state.sessions[0]) state.active = state.sessions[0].name;
    // the saved layout (the folds) must be in before the reveal: on a new device the cache has no fold yet, and the reveal must
    // open the group the server saved as folded, not a group this browser has not heard of
    await layoutReady;
    // the card that comes back on a reload is visible in the list too, even when its project group was folded
    if (state.active) revealInSide(state.active, { filter: true });
    for (const s of state.sessions) state.prevState[s.name] = stateOf(s.name);
    renderAll();
  } catch (err) {
    toast('failed to load — retrying');
    setTimeout(fetchInitial, 2000);
  }
  fetchLeases();
  fetch('/api/deploys').then((r) => r.json()).then(onDeploys).catch(() => {});
  fetch('/api/disk').then(jsonOrNull).then(onDisk).catch(() => {});
}

// ----- session cap + parked sessions -----
async function fetchParking() {
  try {
    const r = await fetch('/api/parking');
    if (!r.ok) return;   // a transient error keeps the last known Parked list rather than hiding the fold
    state.parking = await r.json();
  } catch { return; }
  renderParking();
}
function renderParking() {
  const box = document.getElementById('parkBox');
  if (!box) return;
  const pk = state.parking || { parked: [], ramSavedMb: 0 };
  const hid = state.layout.hidden.filter((n) => state.sessions.some((s) => s.name === n));
  syncHiddenMenu();
  if (!pk.parked.length) { box.classList.add('hidden'); box.innerHTML = ''; return; }
  const q = String(state.parkQ || '').trim().toLowerCase(), hit = (n) => !q || String(n).toLowerCase().includes(q);
  const had = document.activeElement?.id === 'parkQ', caret = had ? document.activeElement.selectionStart : 0;
  const idleText = (m) => (m == null ? '?' : m < 1 ? '<1m' : m >= 2880 ? `${Math.round(m / 1440)}d` : m >= 120 ? `${Math.round(m / 60)}h` : `${m}m`);
  // One fold: Parked (what ghosty closed to free RAM, with Resume); no live-over-the-limit candidates are shown.
  let h = '';
  if (pk.parked.length) {
    const po = state.parkedClosed !== true;
    const bits = [`${Math.round(pk.ramSavedMb / 100) / 10} GB saved`];
    h += `<button class="ph pfold" data-pfold="parkedClosed" aria-expanded="${po}" title="${bits.join(' \u00b7 ')}"><span class="uch${po ? ' on' : ''}"></span>Parked (${pk.parked.length})</button>`;
    if (po) {
      // search: a long parked list is found by name (owner 2026-11-25); the time on a row is the time since its last message, Resume shows on hover
      if (pk.parked.length > 6 || q) h += `<input id="parkQ" class="parkq" type="search" placeholder="find a session" autocomplete="off" spellcheck="false" value="${escapeHtml(state.parkQ || '')}">`;
      const ago = (p) => { const t = p.lastActivity || p.parkedAt; return t ? idleText(Math.max(0, Math.round((Date.now() - t) / 60000))) : '?'; };
      for (const p of pk.parked) if (hit(p.session)) h += `<div class="prow park"><span class="pn" role="button" tabindex="0" data-peek="${escapeHtml(p.session)}" title="Read the last messages\n${escapeHtml(shortPath(p.cwd))} · ${p.rssMb || '?'} MB">${escapeHtml(p.session)}</span><span class="pm">${ago(p)}</span><button class="sbtn" data-resume="${escapeHtml(p.session)}" title="Resume ${escapeHtml(p.session)}">Resume</button><button class="pcopy" data-copy-name="${escapeHtml(p.session)}" aria-label="Copy ${escapeHtml(p.session)}" title="Copy session name">${icon('clipboard', 12)}</button><button class="pclr" data-forget="${escapeHtml(p.session)}" aria-label="Remove ${escapeHtml(p.session)} from Parked" title="Remove from Parked (the conversation file stays)">${icon('x', 12)}</button></div>`;
    }
  }
  // the Notes section (sessions parked by hand) is not shown: the owner does not use it (2026-11-25)
  box.innerHTML = h;
  box.classList.remove('hidden');
  const qi = box.querySelector('#parkQ');
  if (qi) {
    qi.oninput = () => { state.parkQ = qi.value; renderParking(); };
    if (had) { qi.focus(); try { qi.setSelectionRange(caret, caret); } catch { /* search inputs may refuse a range */ } }
  }
  box.querySelectorAll('[data-pfold]').forEach((b) => { b.onclick = () => { state[b.dataset.pfold] = state[b.dataset.pfold] !== true; renderParking(); }; });
  box.querySelectorAll('[data-note]').forEach((r) => { r.onclick = () => { state.noteOpen = state.noteOpen === r.dataset.note ? '' : r.dataset.note; renderParking(); }; });
  box.querySelectorAll('[data-peek]').forEach((b) => {
    b.onclick = () => { if (!String(window.getSelection() || '')) openParkedPreview(b.dataset.peek); };   // selecting the name to copy it is not a click
    b.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openParkedPreview(b.dataset.peek); } };
  });
  box.querySelectorAll('[data-resume]').forEach((b) => { b.onclick = () => resumeParked(b.dataset.resume, b); });
  box.querySelectorAll('[data-forget]').forEach((b) => { b.onclick = () => forgetParked(b.dataset.forget, b); });
  box.querySelectorAll('[data-copy-name]').forEach((b) => { b.onclick = async () => { const ok = await copyText(b.dataset.copyName); toast(ok ? `copied ${b.dataset.copyName}` : 'could not copy the session name', 1400); }; });
}
// "Hidden sessions" lives in the ⋮ menu (nothing about them shows in the sidebar); the entry appears only when something is hidden
function syncHiddenMenu() {
  const hid = state.layout.hidden.filter((n) => state.sessions.some((s) => s.name === n));
  const b = $('#hiddenBtn');
  if (!b) return;
  b.classList.toggle('hidden', !hid.length);
  b.querySelector('.ml').textContent = `Hidden sessions (${hid.length})`;
}
function openHiddenSheet() {
  openSheet('Hidden sessions', ({ body, close }) => {
    const draw = () => {
      const hid = state.layout.hidden.filter((n) => state.sessions.some((s) => s.name === n));
      body.innerHTML = hid.map((n) => `<div class="prow-s"><span class="pn"><b>${escapeHtml(displayName(n))}</b><small>${escapeHtml(n)}</small></span><button class="sbtn" data-unhide="${escapeHtml(n)}">Show</button></div>`).join('') || '<div class="sheet-empty">nothing hidden</div>';
    };
    draw();
    body.onclick = (e) => { const b = e.target.closest('[data-unhide]'); if (b) { setHidden(b.dataset.unhide, false); draw(); } };
  });
}
function setHidden(name, on) {
  const L = state.layout;
  L.hidden = on ? [...new Set([...L.hidden, name])] : L.hidden.filter((n) => n !== name);
  saveLayout();
  toast(on ? `${displayName(name)} hidden (⋮ menu, Hidden sessions, brings it back)` : `${displayName(name)} is back`, 2600);
  renderAll(); renderParking(); syncHiddenMenu();
}
// The refusal names every blocker (server reasons), shown at the top for 9s: never a silent or truncated failure.
function parkRefusal(name, j, status) {
  const rs = Array.isArray(j?.reasons) && j.reasons.length ? j.reasons : [String(j?.error || `HTTP ${status}`).replace(/^not parked: /, '')];
  return `Can't park ${name}: ${rs.join('; ')}`;
}
// What a forced park killed and which leases the session still holds (owner 2026-11-22), for the toast.
function killedNote(j) {
  const k = Array.isArray(j?.killed) ? j.killed : [], l = Array.isArray(j?.leases) ? j.leases : [];
  const parts = [];
  if (k.length) parts.push(`killed ${k.map((c) => `${c.pid} ${String(c.cmd || '').slice(0, 30)}`).join(', ')}`);
  if (l.length) parts.push(`still holds lease ${l.join(', ')}`);
  return parts.length ? `; ${parts.join('; ')}` : '';
}
async function parkSession(name) {
  toast(`parking ${name}…`, 4000);
  try {
    const r = await sendJson(`/api/sessions/${encodeURIComponent(name)}/park`, { force: true });
    const j = await readJson(r);
    // The session is gone from tmux once parked, but the status frame that removes it can lag over a slow link: drop it here at once, or it stays
    // listed and a second Park says "no such session" (owner 2026-11-23). "no such session" means the same: it is not running.
    const gone = r.ok || r.status === 404 || /no such session|invalid session name/.test(String(j?.error || ''));   // a row the server cannot park at all is removed from the list too (owner 2026-11-25)
    if (gone && state.status[name]) { delete state.status[name]; onStatus(); }
    // The Parked fold stays as the owner left it: opening it after a park dumped the whole parked list into the sidebar
    if (r.ok) { const n = killedNote(j); if (n) topToast(`${name} parked${n}`, 9000); else toast(`${name} parked`, 1800); }
    else if (gone) toast(`${name} is not running (already parked)`, 3000);
    else topToast(parkRefusal(name, j, r.status), 9000);
  } catch (err) { topToast(`Can't park ${name}: ${err.message}`, 9000); }
  fetchParking();
}
// Rotate a long session (owner 2026-12-05): the server parks its conversation and starts a fresh session that continues
// the work on a small context. The new card takes over; the parked conversation only comes back if the owner resumes it.
async function rotateSession(name) {
  toast(`rotating ${name} into a fresh session…`, 5000);
  try {
    const r = await sendJson(`/api/sessions/${encodeURIComponent(name)}/rotate`, {});
    const j = await readJson(r);
    if (!r.ok) { topToast(`Can't rotate ${name}: ${j.error || `HTTP ${r.status}`}`, 9000); return; }
    if (state.status[name]) { delete state.status[name]; onStatus(); }
    topToast(`${name} rotated into ${j.name}: its long conversation is parked`, 9000);
    // the fresh session appears on the next status tick; bring its card up once it does
    let tries = 0;
    const focus = () => {
      if (state.status[j.name]) { focusSession(j.name); return; }
      if (++tries < 10) setTimeout(focus, 800);
    };
    setTimeout(focus, 800);
  } catch (err) { topToast(`Can't rotate ${name}: ${err.message}`, 9000); }
  fetchParking();
}
// Lays a popup exactly over the open card, or over the whole pane when no card is open, and keeps it there when the window changes.
function placeOverCard(sheet) {
  const place = () => {
    if (!sheet.isConnected) { removeEventListener('resize', place); return; }
    const cell = [...document.querySelectorAll('#cardPane .cell')].find((c) => c.offsetWidth);
    const r = (cell || $('#cardPane').parentElement).getBoundingClientRect(), gap = cell ? 0 : 8;
    Object.assign(sheet.style, { left: `${r.left + gap}px`, top: `${r.top + gap}px`, width: `${r.width - 2 * gap}px`, height: `${r.height - 2 * gap}px` });
    const tfa = cell?.style.getPropertyValue('--tfa');
    if (tfa) sheet.style.setProperty('--tfa', tfa);
  };
  addEventListener('resize', place);
  place();
}
// The last messages of a parked session, to see whether it is the one to resume (parked-preview.js). Nothing is started by reading.
function openParkedPreview(name) {
  openSheet(name, ({ body, foot, close }) => {
    const sheet = body.closest('.sheet');
    sheet.classList.add('parked-preview');
    placeOverCard(sheet);
    foot.classList.remove('hidden');
    foot.innerHTML = '<span class="grow"></span><button class="sbtn" data-a="close">close</button><button class="sbtn primary" data-a="resume">Resume</button>';
    foot.onclick = async (e) => {
      const b = e.target.closest('[data-a]');
      if (b?.dataset.a === 'close') close();
      if (b?.dataset.a === 'resume') { await resumeParked(name, b); if (b.isConnected) close(); }
    };
    const load = async () => {
      body.innerHTML = '<div class="sheet-empty">loading…</div>';
      try {
        const [d, who] = await Promise.all([
          getJson(`/api/parked/${encodeURIComponent(name)}/messages`, 30000),
          getJson(`/api/senders/${encodeURIComponent(name)}`, 8000).catch(() => null),   // tells the owner's prompts from an agent's
        ]);
        if (!d.text?.trim()) { body.innerHTML = '<div class="sheet-empty">Its conversation was not found.</div>'; return; }
        body.innerHTML = `<div class="reader">${renderReply(d.text, Array.isArray(who?.ai) ? who.ai : [])}</div>`;
        body.scrollTop = body.scrollHeight;
      } catch {
        body.innerHTML = '<div class="sheet-empty" role="alert">Could not load the messages. <button class="sbtn">Try again</button></div>';
        body.querySelector('button').onclick = load;
      }
    };
    load();
  });
}
async function forgetParked(name, btn) {
  if (btn) btn.disabled = true;
  try {
    const r = await sendJson(`/api/sessions/${encodeURIComponent(name)}/forget-parked`, {});
    toast(r.ok || r.status === 404 ? `${name} removed from Parked` : `could not remove ${name}: HTTP ${r.status}`, r.ok || r.status === 404 ? 1800 : 6000);
  } catch (err) { toast(`could not remove ${name}: ${err.message}`, 6000); }
  fetchParking();
}
async function resumeParked(name, btn) {
  if (btn) btn.disabled = true;
  try {
    const r = await sendJson(`/api/sessions/${encodeURIComponent(name)}/resume`, {});
    const j = await r.json();
    toast(r.ok ? `${name} resumed` : (j.error || `resume failed: HTTP ${r.status}`), r.ok ? 1800 : 6000);
  } catch (err) { toast(`resume failed: ${err.message}`); }
  fetchParking();
}

// VPT take-control locks (read-only; the server caches 15 s). A failure is { ok: false } = "VPT lock: unknown", never an error on the page.
async function fetchVptLocks() {
  try {
    const r = await fetch('/api/vpt-locks');
    state.vptLocks = r.ok ? await r.json() : { ok: false, error: `HTTP ${r.status}` };
  } catch (err) { state.vptLocks = { ok: false, error: err.message }; }
  if (state.platSheet) state.platSheet();
}
async function fetchLeases() {
  try {
    const r = await fetch('/api/leases');
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const data = await r.json();
    onLeases(data.ok ? data : { error: data.error || 'unavailable' });
  } catch (err) {
    onLeases({ error: err.message });
  }
}

// ---------- codebox health strip ----------

// web layout: health sits in the top bar next to the title; phones keep the strip below it
{
  const mq = window.matchMedia('(min-width: 721px)');
  const place = () => {
    if (mq.matches) {   // desktop: vitals left next to the title, quota centred, both inside the top bar
      els.health.classList.add('inbar'); els.quota.classList.add('inbar');
      $('#appTitle').after($('#resToggle')); $('#resToggle').after(els.health); els.health.after(els.quota); els.quota.after($('#wsSelect'));
    } else {            // phones: vitals strip under the bar; the quota strip is hidden (see Usage)
      els.health.classList.remove('inbar'); els.quota.classList.remove('inbar');
      $('#topbar').after(els.health); els.health.after(els.quota);
    }
  };
  mq.addEventListener('change', place);
  place();
}

function onHealth(h) {
  const el = els.health;
  state.cpuPct = h?.cpu?.pct ?? null;
  state.newCloudSync?.();   // an open New session window follows the CPU
  if (!h) { el.classList.add('hidden'); return; }
  const pct = (v) => (v == null ? '–' : `${Math.round(v)}%`);
  const gb = (b) => `${(b / 2 ** 30).toFixed(b < 10 * 2 ** 30 ? 1 : 0)}G`;
  const item = (level, label, main, sub, title) =>
    `<span class="hi ${level}" title="${escapeHtml(title)}"><b>${label}</b>${main}${sub ? `<i>${sub}</i>` : ''}</span>`;
  // red from 90 % (stricter than the server's push thresholds)
  const lvl = (p, l) => (p >= 90 ? 'crit' : l);
  h = { ...h, cpu: { ...h.cpu, level: lvl(h.cpu.pct, h.cpu.level) },
    load: { ...h.load, level: lvl((h.load.avg[0] / h.load.cores) * 100, h.load.level) },
    mem: h.mem && { ...h.mem, level: lvl(h.mem.pct, h.mem.level) },
    disks: h.disks.map((d) => ({ ...d, level: lvl(d.pct, d.level) })) };
  const parts = [
    item(h.cpu.level, 'cpu', pct(h.cpu.pct), '', 'CPU busy, all cores'),
    item(h.load.level, 'load', h.load.avg[0].toFixed(1), `/${h.load.cores}`,
      `load average 1/5/15 min: ${h.load.avg.map((v) => v.toFixed(2)).join(' ')} on ${h.load.cores} cores`),
  ];
  if (h.mem) parts.push(item(h.mem.level, 'ram', pct(h.mem.pct), `${gb(h.mem.used)}/${gb(h.mem.total)}`,
    `RAM used ${gb(h.mem.used)} of ${gb(h.mem.total)} (${gb(h.mem.free)} available)`));
  for (const d of h.disks) parts.push(item(d.level, d.path === '/' ? 'disk' : `disk ${d.path}`, pct(d.pct), `${gb(d.free)} free`,
    `${d.path}: ${gb(d.used)} used, ${gb(d.free)} free of ${gb(d.total)}`));
  const worst = ['crit', 'warn'].find((l) => [h.cpu, h.load, h.mem, ...h.disks].some((x) => x?.level === l)) || 'ok';
  el.className = `health ${worst}${el.classList.contains('inbar') ? ' inbar' : ''}`;   // keep the in-bar marker (it drives the layout)
  el.innerHTML = parts.join('');
}

// The popup of the strip: what uses the CPU, the RAM and the disk. Read every 5 s while it is open.
function openResources() {
  const open = { cpu: false, ram: false, folders: false };
  openSheet('Codebox resources', ({ body }) => {
    body.closest('.sheet-back').classList.add('center');
    body.closest('.sheet').classList.add('resources-sheet');
    body.innerHTML = '<div class="sheet-empty">reading…</div>';
    let last = null;
    const draw = (d) => {
      const y = body.scrollTop;
      body.innerHTML = resourcesHtml(d, Date.now(), open);
      body.scrollTop = y;
    };
    body.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-rs-more]');
      const key = btn?.dataset.rsMore;
      if (!last || !(key in open)) return;
      open[key] = !open[key];
      draw(last);
    });
    const load = async () => {
      try {
        const r = await fetch('/api/resources');
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        last = await r.json();
        if (body.isConnected) draw(last);
      } catch (err) {
        if (body.isConnected) body.innerHTML = `<div class="sheet-empty">no reading: ${escapeHtml(err.message)}</div>`;
      }
      if (body.isConnected) setTimeout(load, 5000);
    };
    load();
  });
}
els.health.onclick = openResources;

// ---------- summary + attention ----------
function renderSummary() {
  // Count sessions by display state so a session waiting on a deploy shows up
  // under its own violet 'waiting deploy' chip, not under working/done/idle.
  const counts = { waiting: 0, manager: 0, starter: 0, deploy: 0, done: 0, working: 0, idle: 0, offline: 0, paused: 0 };
  for (const s of state.sessions) counts[filterStateOf(s.name)]++;
  const chips = [
    ['waiting', counts.waiting, 'need you'],
    ['manager', counts.manager, 'waiting on the manager'],
    ['starter', counts.starter, 'waiting on the session that started it'],
    ['deploy',  counts.deploy,  'waiting deploy'],
    ['done',    counts.done,    'done'],
    ['working', counts.working, 'working'],
    ['idle',    counts.idle,    'idle'],
  ];
  const html = chips
    .filter(([k, n]) => n > 0 || k === 'working')
    .map(([k, n, t]) => `<button class="chip ${k}${state.filter.includes(k) ? ' on' : ''}" data-filter="${k}" title="${t}" aria-label="${n} ${t}">${k === 'deploy' ? icon('timer', 13, 'sticon') : `<i class="dot ${k}"></i>`}${n}</button>`)
    .join('')
    // suggestions the Opus triage parked with the owner: the phone hides the NEEDS YOU strip, so they get a chip here too (parked-view.js)
    + parkedChip(state.parked || [], state.undelivered || []);
  if (els.summary.innerHTML !== html) {
    els.summary.innerHTML = html;
    for (const b of els.summary.querySelectorAll('.chip')) {
      b.onclick = b.dataset.parkedChip ? (e) => { e.stopPropagation(); showParked(b); }
        : () => setFilter(toggleIn(state.filter, b.dataset.filter));
    }
  }
  // tab title badge so the PWA / browser tab shows how many need you
  document.title = counts.waiting ? `(${counts.waiting}) mycodebox` : 'mycodebox';
}

// the phone chip: suggestions left to you, and approvals not delivered to their Mac session
function parkedChip(parked, undelivered) {
  const n = parked.length + undelivered.length;
  if (!n) return '';
  const what = [parked.length ? `${parked.length} suggestion(s) for you` : '', undelivered.length ? `${undelivered.length} approval(s) not delivered` : ''].filter(Boolean).join(', ');
  return `<button class="chip parked" data-parked-chip="1" title="${what}" aria-label="${what}">${icon('note', 13, 'sticon')}${n}</button>`;
}

document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#attnPop, .anmore')) document.getElementById('attnPop')?.remove(); if (!e.target.closest('#askListPop, [data-mgr], [data-hasq], #attention .th')) { document.getElementById('askListPop')?.remove(); document.querySelector('#attention .th')?.setAttribute('aria-expanded', 'false'); } if (!e.target.closest('#parkPop, [data-parked], [data-parked-chip]')) document.getElementById('parkPop')?.remove(); if (!e.target.closest('#focusPop, [data-focus-chip]')) document.getElementById('focusPop')?.remove(); });
function renderAttention() {
  // the same predicate as the answer popup and the red rows (ask-model.js)
  const holds = state.laneHolds || [];   // integration requests waiting for the owner's approval
  const waiting = state.sessions.filter((s) => isOwnersTurn(state.status[s.name]) && !asksForHold(state.status[s.name], holds))
    .sort((a, b) => byPriority(prioOf(a.name), prioOf(b.name)));
  // the manager's open questions (ledger), grouped by the session they are about
  const groups = new Map();
  for (const q of state.ownerAsks || []) { const k = q.session || 'owner'; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(q); }
  // one chip per task that needs you, whatever the reason (a stop, a question, a block): just the task name
  const names = waiting.map((s) => s.name);
  // The headline count AND the chips match the answer popup: sessions that need you now
  // (`isOwnersTurn`) plus the manager's open questions no waiting session carries (`unattachedAsks`),
  // shown as one "manager" chip. (TASK-70 2026-10-08 hid leftover ledger asks; that also hid the
  // manager's own questions about finished sessions, so the strip said "none" with 5 open.)
  const mgrAsks = unattachedAsks(state.ownerAsks, state.status, state.sessions);
  // the parked suggestions are never counted as "needs you" (owner 2026-11-27): they have their own tile (renderSuggBar)
  const total = names.length + mgrAsks.length + holds.length;
  const line = (n) => { if (state.status[n]?.ownerAsk) return state.status[n].ownerAsk; const a = state.status[n]?.triage?.ai; return a ? (a.proposed_reply ? `AI: \u201c${a.proposed_reply}\u201d` : 'AI: needs you') : ''; };
  const label = (k) => (k === 'owner-direct' || k === 'owner' ? 'for you' : displayName(k));
  // TTS text for the chip (Q94=2, every surface gets the audio chip). Reads aloud what the
  // chip's title would show on hover — for waiting sessions that's the AI line, for sessions
  // with owner-asks it's the question list. Used by audio-chip.js to seed the piper render.
  const audioText = (k) => {
    if (groups.has(k)) {
      const qs = groups.get(k);
      return `${displayName(k)} needs you. ${qs.map((q) => q.question).join('. ')}`;
    }
    const a = state.status[k]?.triage?.ai;
    return a && a.proposed_reply ? `${displayName(k)}: AI suggests "${a.proposed_reply}"` : `${displayName(k)} needs your answer.`;
  };
  renderSuggBar();
  const nyProject = tileProject('ny');
  const key = state.filter.join() + '#' + nyProject + '#' + [...waiting.map((s) => projectOf(s.name)), ...mgrAsks.map((q) => projectOf(q.session))].join() + '#' + waiting.map((s) => s.name + displayName(s.name) + prioOf(s.name) + line(s.name)).join('|') + '#' + (state.ownerAsksKey || '') + '#' + holds.map((r) => r.id).join();
  const el = els.attention;
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  // one tile (owner 2026-11-29): the count, the most urgent item on one line, every item in the dropdown
  const m = needsModel({
    waiting: waiting.map((s) => ({ name: s.name, label: label(s.name), hasq: groups.has(s.name), sub: groups.has(s.name) ? `${groups.get(s.name).length} question${groups.get(s.name).length === 1 ? '' : 's'}` : namedDevices(line(s.name)) })),
    mgrAsks, holds, holdProject: laneProject, project: nyProject, projectFor: projectOf,
  });
  el.className = `tile ny${m.idle ? ' idle' : ''}${state.filter.includes('waiting') ? ' on' : ''}`;
  el.dataset.count = String(total);
  el.innerHTML = tileHeadHtml({ count: m.count, title: m.title, line: m.line, meta: m.meta, idle: m.idle });
  // the click opens every question at once, answer buttons included (owner 2026-11-29: "on needs you i want to see directly the list")
  state.needs = { holds: m.shownHolds, mgrAsks: m.shownMgr, groups, projects: m.projects, waiting: m.shownWaiting.map((w) => ({ name: w.name, label: w.label, sub: namedDevices(line(w.name)) })) };
  setTilePop(el, null);
  const head = el.querySelector('.th');
  if (head && !m.idle) head.onclick = (e) => { e.stopPropagation(); closeTilePop(); if (document.getElementById('askListPop')?.dataset.needs) { document.getElementById('askListPop').remove(); head.setAttribute('aria-expanded', 'false'); } else { showNeedsList(head); head.setAttribute('aria-expanded', 'true'); } };
  syncAlertRowVisibility();
}
// a suggestion's words as shown; it is answered by session and number, so the text may differ from the stored one
const namedItems = (items) => (items || []).map((i) => ({ ...i, text: namedDevices(i.text), ...(i.plain ? { plain: namedDevices(i.plain) } : {}) }));
// The Suggestions tile (owner 2026-11-29): the parked suggestions, its dropdown is the yes / no list
function renderSuggBar() {
  const el = $('#suggBar');
  if (!el) return;
  const m = suggestionsModel(namedItems(state.parked), { name: displayName, undelivered: namedItems(state.undelivered), project: tileProject('sg'), projectFor: projectOf });
  if (el.dataset.key === m.key) return;
  el.dataset.key = m.key;
  el.className = `tile sg${m.idle ? ' idle' : ''}`;
  el.innerHTML = tileHeadHtml({ count: m.count, title: m.title, line: m.line, meta: m.meta, idle: m.idle });
  const head = el.querySelector('.th');
  head.dataset.parked = '1';   // the global pointerdown keeps #parkPop open for a [data-parked] target, so this click toggles it
  head.onclick = (e) => { e.stopPropagation(); closeTilePop(); const open = document.getElementById('parkPop'); if (open) { open.remove(); head.setAttribute('aria-expanded', 'false'); } else { showParked(head); head.setAttribute('aria-expanded', 'true'); } };
  syncAlertRowVisibility();
}
// Suggestions the Opus triage parked with the owner (suggestion-triage.js): a yes / no each, sent to POST /api/suggestions/owner
// the lists that hang under a tile or chip (parked, needs you, owner asks): one open at a time
function closeListPops() { for (const id of ['attnPop', 'askListPop', 'parkPop']) document.getElementById(id)?.remove(); }
// put `pop` on the page under `anchor`, kept `room` px from the right edge
function placeUnder(pop, anchor, room) {
  const r = anchor.getBoundingClientRect();
  pop.style.top = `${r.bottom + 4}px`; pop.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - room))}px`;
  document.body.appendChild(pop);
}
function showParked(anchor) {
  closeListPops();
  const pop = document.createElement('div');
  pop.id = 'parkPop'; pop.className = 'attnpop qpop';   // its own id: a strip redraw (markAttentionOverflow) must not close it between two answers
  const project = tileProject('sg');
  const m = suggestionsModel(namedItems(state.parked), { undelivered: namedItems(state.undelivered), project, projectFor: projectOf });
  pop.innerHTML = projectBarHtml(m.projects, project) + (m.shown.length || m.lost.length
    ? (m.shown.length ? parkedRowsHtml(m.shown, { name: displayName }) : '') + undeliveredRowsHtml(m.lost, { name: displayName })
    : noneForHtml(project));
  placeUnder(pop, anchor, 440);
  wireProjectBar(pop, 'sg', () => {
    renderSuggBar();
    const head = anchor.isConnected ? anchor : $('#suggBar .th');   // the tile redraws its head; the phone chip stays
    showParked(head);
    if (head.classList.contains('th')) head.setAttribute('aria-expanded', 'true');
  });
  for (const b of pop.querySelectorAll('.prkbtns button')) {
    b.onclick = async (e) => {
      e.stopPropagation();
      const row = b.closest('.prk, .und'), review = row.classList.contains('und');
      row.querySelectorAll('button').forEach((x) => { x.disabled = true; });
      try {
        const res = await sendJson('/api/suggestions/owner', { session: row.dataset.s, n: Number(row.dataset.n), answer: b.dataset.a });
        const j = await readJson(res);
        if (!res.ok || j.ok === false) throw new Error(j.error || `HTTP ${res.status}`);
        const same = (i) => i.session === row.dataset.s && String(i.n) === row.dataset.n;
        if (review) {   // either answer settles it: a yes makes it the owner's own, which is not listed; a no drops it
          state.undelivered = state.undelivered.filter((i) => !same(i));
          state.undeliveredKey = JSON.stringify(state.undelivered.map((i) => [i.session, i.n, i.by, i.plain || '']));
          // no toast on "no" (owner 2026-12-05): the row leaving already says it, and the toast covered the popup text
          if (b.dataset.a === 'yes') toast(`${displayName(row.dataset.s)} ${row.dataset.n}: approved by you`, 2500);
          // the row leaves where it is: reopening the list failed on a phone, where the chip it hangs from is redrawn
          row.remove();
          if (!pop.querySelector('.prk, .und')) pop.remove();
          renderSuggBar(); renderSummary();
          return;
        }
        row.remove();
        // no toast on "no" (owner 2026-12-05): the row leaving already says it, and the toast covered the popup text
        if (b.dataset.a === 'yes') toast(`${displayName(row.dataset.s)} ${row.dataset.n}: approved, the session is told`, 2500);
        // drop it here (the next poll then sees no change, so the strip is not redrawn under the open popup); the last one closes it
        state.parked = (state.parked || []).filter((i) => !same(i));
        state.parkedKey = JSON.stringify(state.parked.map((i) => [i.session, i.n]));
        if (!pop.querySelector('.prk, .und')) { pop.remove(); els.attention.dataset.key = ''; renderAttention(); renderSummary(); }
        else renderSuggBar();
      } catch (err) { row.querySelectorAll('button').forEach((x) => { x.disabled = false; }); toast(`Not recorded: ${err.message}`, 4000); }
    };
  }
}

// On mobile, hide the alert-row entirely when NEEDS YOU is empty AND leases are empty AND no
// deploy is awaiting approval — saves two vertical strips of dead space (chat-raised 2026-10-08).
// Desktop keeps all three rows; the visual signal matters more there.
function syncAlertRowVisibility() {
  // an idle tile is hidden (owner 2026-11-29: "if nothing running we hide to have more space"); every tile idle: no row at all
  const tiles = [...document.querySelectorAll('#alertRow .tile')];
  $('#alertRow')?.classList.toggle('alert-empty', tiles.every((t) => t.classList.contains('idle')));
  if (state.rowsFolded) applyRows();   // keep the folded line's counts current
}

// the lane's dashboard reads need a same-origin signal that plain http (no Sec-Fetch-Site) does not give: integration-routes.js originOf
const DASH_HDR = { 'x-ghosty-dashboard': '1' };
// ---------- Integration tile: the lane's running and queued requests, plus open approval holds (not on the status websocket: a light poll while the page is seen) ----------
async function fetchIntegration() {
  if (document.hidden) return;
  try {
    const get = async (st, limit = 50) => { const r = await fetch(`/api/integration/requests?state=${st}&limit=${limit}`, { headers: DASH_HDR }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return (await r.json()).requests || []; };
    // limit 1 still returns every open hold: the list keeps them past the cutoff. The newest returned row that is not a hold is ignored by the tile.
    // a phone never shows the row: it only needs the approvals, for the answer popup
    const [run, queue, held] = await Promise.all([...(isPhone() ? [[], []] : [get('running'), get('queued')]), get('returned', 1)]);
    state.laneHolds = ownerHolds(held);   // kept as it is when a poll fails: a question must not blink away
    state.integ = { requests: [...run, ...queue, ...held], error: null };
  } catch (err) { state.integ = { requests: [], error: err.message }; }
  renderIntegBar(); renderAttention();
  if (popupApi) popupApi.tick();
}
// The owner's decision on a held request, from the answer popup -> true once the lane took it. The approval counts for the commit shown.
async function decideLane(r, approve) {
  const req = approve ? approveRequest(r.id, r.branchSha) : actionRequest(r.id);
  try {
    if (!req) throw new Error('no commit to approve');
    const res = await sendJson(req.url, req.body), j = await readJson(res);
    if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
    toast(approve ? `approved, queued as ${j.id}` : 'declined', 3000);
    fetchIntegration();
    return true;
  } catch (e) { toast(`not ${approve ? 'approved' : 'declined'}: ${e.message}`, 8000); return false; }
}
function renderIntegBar() {
  const el = $('#integBar');
  if (!el) return;
  const project = tileProject('in');
  const m = integrationModel(state.integ?.requests || [], { error: state.integ?.error || null, project, projectFor: laneProject, name: displayName });
  if (el.dataset.key === m.key) return;
  el.dataset.key = m.key;
  el.className = `tile in${m.idle ? ' idle' : ''}`;
  el.innerHTML = tileHeadHtml({ count: m.count, title: m.title, line: m.line, meta: m.meta, idle: m.idle });
  setTilePop(el, m.idle ? null : () => projectBarHtml(m.projects, project) + (m.rows.length ? '' : noneForHtml(project)) + integrationRowsHtml(m.rows), (pop) => {
    wireProjectBar(pop, 'in', renderIntegBar);
    for (const b of pop.querySelectorAll('[data-iv], [data-iv-all]')) b.onclick = () => { closeTilePop(); openIntegrationView(b.dataset.iv || null); };
  });
  syncAlertRowVisibility();
}
// ---------- Testing tile (owner 2026-11-30): the testers at work, beside Integration and polled like it ----------
async function fetchTesting() {
  if (document.hidden || isPhone()) return;
  try {
    const r = await fetch('/api/tester/open'); if (!r.ok) throw new Error(`HTTP ${r.status}`);
    state.testing = { data: await r.json(), error: null };
  } catch (err) { state.testing = { data: {}, error: err.message }; }
  renderTestBar();
}
function renderTestBar() {
  const el = $('#testBar');
  if (!el) return;
  const project = tileProject('ts');
  const m = testingModel(state.testing?.data || {}, { error: state.testing?.error || null, project, projectFor: laneProject, name: displayName });
  if (el.dataset.key === m.key) return;
  el.dataset.key = m.key;
  el.className = `tile ts${m.idle ? ' idle' : ''}`;
  el.innerHTML = tileHeadHtml({ count: m.count, title: m.title, line: m.line, meta: m.meta, idle: m.idle });
  setTilePop(el, m.idle ? null : () => projectBarHtml(m.projects, project) + (m.rows.length ? '' : noneForHtml(project)) + testingRowsHtml(m.rows), (pop) => {
    wireProjectBar(pop, 'ts', renderTestBar);
    for (const b of pop.querySelectorAll('[data-ts]')) b.onclick = () => { closeTilePop(); openCard(b.dataset.ts); };
  });
  syncAlertRowVisibility();
}

renderIntegBar(); renderTestBar(); renderDeployBanner(); renderLeaseBar();   // the idle tiles are drawn before the first data
fetchIntegration(); fetchTesting();
setInterval(() => { fetchIntegration(); fetchTesting(); }, 15000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { fetchIntegration(); fetchTesting(); } });

// a small panel with the manager's open questions for one session: the text, what it recommends, the options to tap.
// Its own id (not #attnPop): the strip redraws after each answer and must not close it before the next one.
const askSent = new Map();   // ask id -> option number sent from this page
// What the copy icon of a question copies: the full question, numbered options and recommendation as plain text (public/copy-prompt.js)
const askCopyText = (q) => [[askSummary(q).from, q.id].filter(Boolean).join(' \u00b7 '), q.question, q.what, q.why, q.options?.length ? q.options.map((o, i) => `${i + 1}. ${o}`).join('\n') : null, q.recommendation ? `Recommends: ${q.recommendation}` : null].filter(Boolean).join('\n');
// The question rows the owner reads and answers (owner order 2026-10-25: id, what, why him, the recommendation, then the options)
function askRowsHtml(qs, { copy = true } = {}) {
  return qs.map((q) => { const s = askSummary(q); return `<div class="qrow1 mdbody">${copy ? copyPromptButtonHtml({ text: askCopyText(q), label: `Copy question ${escapeHtml(q.id)}` }) : ''}<b>${escapeHtml([s.from, q.id].filter(Boolean).join(' \u00b7 '))}</b> ${renderMd(s.what)}${s.decide ? `<div class="qwhy">You decide: ${escapeHtml(s.decide)}</div>` : ''}${s.why ? `<div class="qwhy">Why you: ${escapeHtml(s.why)}</div>` : ''}${s.nothing ? `<div class="qwhy">If you do nothing: ${escapeHtml(s.nothing)}</div>` : ''}${s.note ? `<div class="qrec">My view: ${escapeHtml(s.note)}</div>` : ''}${s.replied ? `<div class="qreplied">${escapeHtml(s.replied)}</div>` : ''}${askOptionButtonsHtml(q, askSent.get(String(q.id)) ?? null)}</div>`; }).join('');
}
// The Needs you list (owner 2026-11-29): everything that needs the owner in one popup, opened straight from the tile: the manager's
// questions, then each waiting session with its questions (or its one line and Open when it stopped without one). Each answer goes to
// its own session (manager-ask.js answerTarget).
function showNeedsList(anchor) {
  closeListPops();
  const n = state.needs || { mgrAsks: [], groups: new Map(), waiting: [], projects: [] };
  const project = tileProject('ny');
  const secs = [...(n.mgrAsks.length ? [{ sess: 'manager', title: 'manager', qs: n.mgrAsks, sub: '' }] : []),
    ...n.waiting.map((w) => ({ sess: w.name, title: w.label, qs: n.groups.get(w.name) || [], sub: w.sub }))];
  const all = secs.flatMap((x) => x.qs);
  const audio = secs.map((x) => (x.qs.length ? `${x.title} asks: ${x.qs.map((q) => { const s = askSummary(q); return `${s.from ? `From ${s.from}, ` : ''}${s.id}: ${s.what}${s.decide ? ` You decide: ${s.decide}` : ''}${s.nothing ? ` If you do nothing: ${s.nothing}` : ''}${s.rec ? ` My view: ${s.rec}` : ''}`; }).join('. ')}` : `${x.title} needs your answer.`)).join(' ');
  const has = (k) => state.sessions.some((s) => s.name === k);
  const pop = document.createElement('div');
  pop.id = 'askListPop'; pop.className = 'attnpop qpop needslist'; pop.dataset.needs = '1';
  pop.innerHTML = projectBarHtml(n.projects, project)
    + (secs.length ? `<div class="qrow-audio">${audioChipHtml({ text: audio, label: 'Read everything that needs you aloud' })}</div>` : n.holds?.length ? '' : noneForHtml(project))
    + secs.map((x) => `<div class="nlhead"><b>${escapeHtml(x.title)}</b>${x.qs.length ? `<span>${x.qs.length} question${x.qs.length === 1 ? '' : 's'}</span>` : ''}${has(x.sess) ? `<button class="nlopen" data-session="${escapeHtml(x.sess)}">Open</button>` : ''}</div>`
      + (x.qs.length ? askRowsHtml(x.qs) : needsDetailHtml(needsDetail(state.status[x.sess], { name: displayName }).map((r) => ({ ...r, text: namedDevices(r.text) })), x.sub || 'Stopped: needs your answer in the session'))).join('')
    + (n.holds || []).map((r) => `<div class="nlhold"><div class="nlhead"><b>${escapeHtml(r.branch)}</b><span>integration</span><button class="nlopen" data-lane="${escapeHtml(r.id)}">Open</button></div>${needsDetailHtml([], [storyOf(r), holdWhy(r)].filter(Boolean).join('\n'))}<div class="prkbtns"><button type="button" data-hold="${escapeHtml(r.id)}" data-a="yes">Approve</button><button type="button" data-hold="${escapeHtml(r.id)}" data-a="no">Decline</button></div></div>`).join('')
    + `<button class="nlfilter" data-needs-filter>${state.filter.includes('waiting') ? 'Show every session' : 'Show only the sessions that need you'}</button>`;
  placeUnder(pop, anchor, 600);
  const done = () => { pop.remove(); anchor.setAttribute('aria-expanded', 'false'); };
  wireProjectBar(pop, 'ny', () => {
    els.attention.dataset.key = ''; renderAttention();   // a new tile head: the list reopens under it
    const head = els.attention.querySelector('.th');
    if (head) { showNeedsList(head); head.setAttribute('aria-expanded', 'true'); }
  });
  for (const b of pop.querySelectorAll('.nlopen')) b.onclick = (e) => { e.stopPropagation(); done(); if (b.dataset.lane) return openIntegrationView(b.dataset.lane); openAtQuestion(b.dataset.session, secs.find((x) => x.sess === b.dataset.session)?.qs); };
  // approve / decline a held integration request here: the second tap decides, for the commit listed
  for (const b of pop.querySelectorAll('[data-hold]')) b.onclick = (e) => {
    e.stopPropagation();
    const r = n.holds.find((x) => x.id === b.dataset.hold), yes = b.dataset.a === 'yes', row = b.closest('.nlhold');
    confirmThen(b, true, async () => {
      const btns = row.querySelectorAll('[data-hold]');
      btns.forEach((x) => { x.disabled = true; });
      if (!await decideLane(r, yes)) { btns.forEach((x) => { x.disabled = false; }); return; }
      row.remove();
      if (!pop.querySelector('.nlhead')) done();
    }, yes ? 'Confirm approve?' : 'Confirm decline?');
  };
  pop.querySelector('[data-needs-filter]').onclick = (e) => { e.stopPropagation(); done(); setFilter(toggleIn(state.filter, 'waiting')); };
  wireAskOptions(pop, all, { statuses: () => state.status, sent: askSent, send: (t, text) => postSend(t, { keys: sanitizeForAgent(text) }),
    onSent: (t, q) => { toast(`${q.id} sent \u2192 ${displayName(t)}`, 1500); setTimeout(pollOwnerAsks, 1500); } });
  wireAudioChips(pop);
}
function showOwnerAsks(anchor, sess, qs, presetAudioText) {
  closeListPops();
  const pop = document.createElement('div');
  pop.id = 'askListPop'; pop.className = 'attnpop qpop';
  const exists = state.sessions.some((s) => s.name === sess);
  // Read aloud the question list + recommendation in one breath. Options are listed in the popover
  // visually; the audio just says the question + the recommendation so the owner can decide
  // without staring at the phone. presetAudioText comes from the strip (if any) and uses the
  // AI-pick wording; fall back to the dialog-local Q+A text otherwise.
  const audioText = presetAudioText || `${displayName(sess)} needs you. ${qs.map((q) => { const s = askSummary(q); return `${s.from ? `From ${s.from}, ` : ''}${s.id}: ${s.what}${s.decide ? ` You decide: ${s.decide}` : ''}${s.why ? ` Why you: ${s.why}` : ''}${s.nothing ? ` If you do nothing: ${s.nothing}` : ''}${s.rec ? ` My view: ${s.rec}` : ''}`; }).join(' ')}`;
  // Each question row carries a copy icon (see public/copy-prompt.js): tap it to copy the
  // full question + numbered options + recommendation as plain text. The source is
  // computed here so the visual HTML (md-rendered) and the copied text stay in sync.
  // What the owner reads, in the order he asked for (2026-10-25): the id, the one-line what, why it is his,
  // the recommendation. The options come after: they are how he answers.
  const copyBtn = (q) => copyPromptButtonHtml({ text: askCopyText(q), label: `Copy question ${escapeHtml(q.id)}` });
  const lone = qs.length === 1;   // one question: its copy icon sits beside play, as in the reader; several keep one per row
  pop.innerHTML = `<div class="qrow-audio">${audioChipHtml({ text: audioText, label: `Read ${displayName(sess)} questions aloud` })}${lone ? copyBtn(qs[0], 0) : ''}</div>`
    + askRowsHtml(qs, { copy: !lone })
    + (exists ? `<button class="qgo" data-session="${escapeHtml(sess)}">Open ${escapeHtml(displayName(sess))}</button>` : '');
  placeUnder(pop, anchor, 440);
  pop.querySelector('.qgo')?.addEventListener('click', () => { pop.remove(); openAtQuestion(sess, qs); });
  // postSend throws when the server refuses; unlike askSend it does not move the view away from what the owner reads
  wireAskOptions(pop, qs, { statuses: () => state.status, sent: askSent, send: (n, text) => postSend(n, { keys: sanitizeForAgent(text) }),
    onSent: (n, q) => { toast(`${q.id} sent \u2192 ${displayName(n)}`, 1500); setTimeout(pollOwnerAsks, 1500); } });
  wireAudioChips(pop);
}

const saveFilters = () => lsSet(LS_FILTERS, JSON.stringify({ s: state.filter, p: state.fProject, a: state.fAgent }));   // kept in this browser: a refresh keeps the filters
// One helper for every "reset every filter" path. fTask is a separate localStorage
// key (LS_FTASK) so it does not flow through setFilters; without this helper, every
// clear button had its own copy of the five lines and the fTask clear kept being
// forgotten. (chat-raised 2026-10-08, twice.)
function clearAllFilters() {
  state.filter = [];
  state.fProject = [];
  state.fAgent = [];
  state.fTask = false;
  lsSet(LS_FTASK, '0');
  saveFilters();
  renderAll();
}
for (const button of $$('[data-clear-session-filters]')) button.onclick = clearAllFilters;
function setFilter(f) {
  state.filter = f == null ? [] : [].concat(f);
  saveFilters();
  selectMatchingPhoneCard();
  renderAll();
}
function setFilters(patch) {
  Object.assign(state, patch);
  saveFilters();
  selectMatchingPhoneCard();
  renderAll();
}
function selectMatchingPhoneCard() {
  if (!phoneView.matches || state.mode !== 'card' || pendingNew(state.active)) return;
  const matches = visibleSessions();
  if (!matches.some((s) => s.name === state.active)) {
    state.active = matches[0]?.name ?? null;
    lsSet('ghosty.active', state.active ?? '');
  }
}
function loadFilters() {
  try { const f = JSON.parse(lsGet(LS_FILTERS, '{}')) || {}; state.fProject = [].concat(f.p || []); state.fAgent = [].concat(f.a || []); state.filter = [].concat(f.s || []); }
  catch { state.fProject = []; state.fAgent = []; state.filter = []; }
  // fTask is a single boolean (not a multi-select group), so it gets its own key. If unset,
  // keep the phone-view default set at initialization.
  const stored = lsGet(LS_FTASK, null);
  if (stored !== null) state.fTask = stored === '1';
  const fb = lsGet(LS_FBOTS, 'all');
  state.fBots = fb === 'hide' ? 'hide' : fb === 'only' || fb === '1' ? 'only' : 'all';   // '1' = the old on/off key
}

// Filter bar: one horizontal row of chip groups. Rebuilt only when its
// content (counts / options / selection) changes.
// Workspace = repo. The dropdown (top bar, shown while the codebox resources are folded) drives the same project filter as the
// filter bar; it lists only repos that have a session right now.
state.resHidden = lsGet('ghosty.resHidden', '0') === '1';
// Simple view (owner 2026-12-29): the default for a new browser. style.css hides the expert parts under body.simple; "Expert mode" in the
// More menu shows them all, remembered per browser. The expert's own folds (resources, right panel) are kept for when it is on again.
state.simple = lsGet('ghosty.expert', '0') !== '1';
function applySimple() {
  document.body.classList.toggle('simple', state.simple);
  $('#expertBtn').setAttribute('aria-checked', String(!state.simple));
  $('#expertState').textContent = state.simple ? 'off' : 'on';
  closeTilePop();
  applyRes(); applyRows();
  sidePanel?.sync();
  for (const c of document.querySelectorAll('#cardPane > .cell, #gridPane > .cell')) fitProj(c);
}
function applyRes() {
  document.body.classList.toggle('res-hidden', state.resHidden || state.simple);
  const t = $('#resToggle');
  if (t) { t.innerHTML = icon(state.resHidden ? 'chevron-right' : 'chevron-left', 16); t.title = state.resHidden ? 'Show the codebox resources (CPU, RAM, quota)' : 'Hide the codebox resources (CPU, RAM, quota) and show the workspace filter'; }
  syncTitle();
}
// One toggle for both rows under the bar, the filter chips (#quickRow) and the status tiles (#alertRow), owner 2026-11-29: "one with both
// collapse expand is enough". Folded: the bar's own counts (the red needs-you chip) stay; remembered per browser
state.rowsFolded = lsGet('ghosty.rowsFolded', '0') === '1';
function applyRows() {
  document.body.classList.toggle('rows-folded', state.rowsFolded);
  const t = $('#rowsToggle');
  if (!t) return;
  t.innerHTML = icon(state.rowsFolded ? 'chevron-down' : 'chevron-up', 16);
  // folded: the counts of the shown tiles stay on the thin line, so a new question is still seen
  $('#rowsSum').innerHTML = state.rowsFolded ? [...document.querySelectorAll(`#alertRow .tile:not(.idle)${state.simple ? ':not(.in):not(.ts):not(.ls)' : ''} .th`)]
    .map((h) => `<span>${escapeHtml(h.querySelector('.tn')?.textContent || '')} ${escapeHtml(h.querySelector('.tk')?.firstChild?.textContent?.trim() || '')}</span>`).join(' · ') : '';
  t.title = state.rowsFolded ? 'Show the filters and status rows' : 'Hide the filters and status rows';
  t.setAttribute('aria-expanded', state.rowsFolded ? 'false' : 'true');
}
function syncWorkspace() {
  const sel = $('#wsSelect');
  if (!sel) return;
  const all = state.sessions.map((s) => s.name);
  const projs = [...new Set(all.map(projectOf))].sort((a, b) => (a === '') - (b === '') || a.localeCompare(b));
  const html = `<option value="">All workspaces \u00b7 ${all.length}</option>` + projs.map((p) => `<option value="${escapeHtml(p || '-')}">${escapeHtml(p || 'no repo')} \u00b7 ${all.filter((n) => projectOf(n) === p).length}</option>`).join('');
  if (sel.dataset.h !== html) { sel.dataset.h = html; sel.innerHTML = html; }
  sel.value = state.fProject.length === 1 ? state.fProject[0] : '';
  sel.classList.toggle('on', state.fProject.length > 0);
}
// the filters that are on stay in the top bar as removable chips (the panel itself is a popover)
function renderActiveFilters() {
  const host = $('#activeFilters');
  if (!host) return;
  // the same look as in the panel: status = coloured dot + label, agent = its coloured badge, project = plain name
  const items = [
    ...(taskFilterActive() ? [['fTask', '1', '<span class="task-tag">tasks</span>']] : []),
    ...state.filter.map((v) => ['filter', v, `<i class="dot ${escapeHtml(v)}"></i>${escapeHtml(STATE_LABEL[v] || v)}`]),
    ...state.fProject.map((v) => ['fProject', v, escapeHtml(v === '-' ? 'no repo' : v)]),
    ...state.fAgent.map((v) => ['fAgent', v, `<span class="agent ${escapeHtml(v)}">${escapeHtml(AGENT_LABEL[v] || v)}</span>`]),
  ];
  const html = items.map(([g, v, l]) => `<button class="afc" data-g="${g}" data-v="${escapeHtml(v)}" title="Remove this filter">${l}<span class="x" aria-hidden="true">\u00d7</span></button>`).join('');
  // QF-13 — the top row now carries the only "clear every filter" affordance. The button
  // is shown as soon as ANY filter is on (not only at 3+ chips) and the label is "clear ×".
  // A "X/Y" indicator sits next to the button so the user sees how many sessions the current
  // filter set lets through; both vanish when no filter is active (showing "33/33" or "0/33"
  // would be noise).
  const visible = byUrgency(visibleSessions()).length;
  const total = state.sessions.length;
  const indicator = items.length > 0 ? `<span class="afcount" title="visible sessions / total">${visible}/${total}</span>` : '';
    const full = items.length > 0
      ? `${html}<button class="afclear" title="Clear every filter (status, project, agent, tasks)">clear \u00d7</button>${indicator}`
      : html;
  if (host.dataset.h === full) return;
  host.dataset.h = full; host.innerHTML = full;
  host.querySelector('.afclear')?.addEventListener('click', clearAllFilters);
  for (const b of host.querySelectorAll('.afc')) b.onclick = () => {
    const g = b.dataset.g;
    if (g === 'fTask') { state.fTask = false; lsSet(LS_FTASK, '0'); renderAll(); return; }
    const next = toggleIn(state[g], b.dataset.v);
    if (g === 'filter') setFilter(next); else setFilters({ [g]: next });
  };
}
// phones: one row you swipe sideways under the top bar - status, then agent, then project; tap a chip to toggle it
function renderQuickRow() {
  const host = $('#quickRow');
  if (!host) return;
  const all = state.sessions.map((s) => s.name);
  const cnt = (pred) => all.filter(pred).length;
  const chip = (g, v, inner, n) => `<button class="qchip${(state[g] || []).includes(v) ? ' on' : ''}" data-g="${g}" data-v="${escapeHtml(v)}">${inner}${n != null ? `<span class="n">${n}</span>` : ''}</button>`;
  const states = ['waiting', 'manager', 'starter', 'deploy', 'done', 'working', 'idle', 'offline', 'paused'].filter((k) => cnt((n) => filterStateOf(n) === k));
  const agents = ['claude', 'codex', 'minimax', 'opencode'].filter((x) => all.some((n) => agentOf(n) === x));
  const projects = [...new Set(all.map(projectOf))].sort((x, y) => (x === '') - (y === '') || x.localeCompare(y));
  const html = `<button class="qchip${anyFilter() ? '' : ' on'}" data-g="" data-v="">all</button>` +
    states.map((k) => chip('filter', k, `<i class="dot ${k}"></i>${escapeHtml(STATE_LABEL[k] || k)}`, cnt((n) => filterStateOf(n) === k))).join('') +
    agents.map((x) => chip('fAgent', x, `<span class="agent ${x}">${AGENT_LABEL[x]}</span>`, cnt((n) => agentOf(n) === x))).join('') +
    projects.map((p) => chip('fProject', p || '-', escapeHtml(p || 'no repo'), cnt((n) => projectOf(n) === p))).join('');
  if (host.dataset.h === html) return;
  host.dataset.h = html; host.innerHTML = html;
  for (const b of host.querySelectorAll('.qchip')) b.onclick = () => {
    const g = b.dataset.g, v = b.dataset.v;
    if (!g) { clearAllFilters(); return; }
    const next = toggleIn(state[g] || [], v);
    if (g === 'filter') setFilter(next); else setFilters({ [g]: next });
  };
}
function renderFilterBar() {
  syncWorkspace();
  renderQuickRow();
  const bar = els.filterBar;
  const show = state.filterOpen;
  bar.classList.toggle('hidden', !show);
  els.filterBtn.classList.toggle('on', anyFilter() || show);
  renderActiveFilters();
  if (!show) return;
  // the panel opens under the Filter button and runs to the right, kept on screen
  requestAnimationFrame(() => { const r = els.filterBtn.getBoundingClientRect(); bar.style.right = 'auto'; bar.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - bar.offsetWidth - 12))}px`; });
  const all = state.sessions.map((s) => s.name);
  const count = (pred) => all.filter(pred).length;
  const chip = (group, val, label, n, cls = '') =>
    `<button class="fchip ${cls}${(val === null ? !(state[group] || []).length : (state[group] || []).includes(val)) ? ' on' : ''}" data-g="${group}" data-v="${val ?? ''}">${label}${n != null ? `<span class="n">${n}</span>` : ''}</button>`;
  // 'waiting deploy' sits next to the other states: it is the violet display state a session shows
  // while its status has deployWait (and the raw state isn't waiting/offline). 'manager' is a STATUS needs-manager stop.
  const states = ['waiting', 'manager', 'starter', 'deploy', 'done', 'working', 'idle', 'offline'];
  const projects = [...new Set(all.map(projectOf))].sort((a, b) => (a === '') - (b === '') || a.localeCompare(b));
  const agents = ['claude', 'codex', 'minimax', 'opencode'].filter((a) => all.some((n) => agentOf(n) === a));
  // fTask is a single boolean, not a multi-select group; render its own chip with data-g='fTask' and no data-v.
  // QF-10 — only render the tasks chip when at least one session matches /^TASK[-_]/i;
  // a "tasks 0" chip is dead UI and the user reported it as clutter.
  const taskCount = count((n) => !state.layout.hidden.includes(n) && isTaskSession(n));
  const taskChip = taskCount > 0
    ? `<button class="fchip fchip-task${state.fTask ? ' on' : ''}" data-g="fTask" title="Show only TASK-prefixed sessions (mm-manager / ghosty / manager/owner are hidden)">tasks<span class="n">${taskCount}</span></button>`
    : '';
  const html =
    // QF-10 — removed the duplicate top "clear all filters" button; the bottom .fclear
    // already does the same job and the top one flashed in/out on every render.
    `` +
    chip('filter', null, 'all') +
    states.filter((k) => count((n) => filterStateOf(n) === k)).map((k) => chip('filter', k, `<i class="dot ${k}"></i>${STATE_LABEL[k]}`, count((n) => filterStateOf(n) === k))).join('') +
    (count((n) => filterStateOf(n) === 'paused') || state.filter.includes('paused') ? chip('filter', 'paused', `<i class="dot paused"></i>paused`, count((n) => filterStateOf(n) === 'paused')) : '') +
    (taskChip ? `<span class="fsep"></span>` + taskChip : '') +
    `<span class="fsep"></span>` + chip('fProject', null, 'all') +
    projects.map((p) => chip('fProject', p || '-', p ? escapeHtml(p) : '<i title="sessions not inside a git repository">no repo</i>', count((n) => projectOf(n) === p))).join('') +
    `<span class="fsep"></span>` + chip('fAgent', null, 'all') +
    agents.map((a) => chip('fAgent', a, `<span class="agent ${a}">${AGENT_LABEL[a]}</span>`, count((n) => agentOf(n) === a))).join('') +
    (anyFilter() ? `<span class="fsep"></span><button class="fclear">clear ×</button>` : '');
  if (bar.dataset.h === html) return;
  bar.dataset.h = html;
  bar.innerHTML = html;
  for (const b of bar.querySelectorAll('.fchip')) {
    b.onclick = () => {
      const g = b.dataset.g;
      if (g === 'fTask') { state.fTask = !state.fTask; lsSet(LS_FTASK, state.fTask ? '1' : '0'); renderAll(); return; }
      const v = b.dataset.v || null;
      const next = v === null ? [] : toggleIn(state[g] || [], v);   // 'all' clears the group; a value toggles
      if (g === 'filter') setFilter(next); else setFilters({ [g]: next });
    };
  }
  bar.querySelector('.fclear')?.addEventListener('click', clearAllFilters);
}

// ---------- task document (.md) ----------
// A session gets an MD button when the server finds a task doc for it: TASK-NN*.md for a taskNN name, a task.md in its folder, or a docs/tasks/*.md it wrote itself.
state.taskDocs = new Map();   // session -> { files: [] , at }
// QF-08 — in-memory cache for /api/taskdoc so re-opening a doc doesn't flash
// 'loading…'. Keyed by "session\0file" so two sessions can have a same-named
// .md without collision. Entries stay for the lifetime of the page load;
// the network result is also refreshed in the background (stale-while-
// revalidate) so a doc edited on the codebox still shows up within a minute.
state.taskDocCache = new Map();   // key -> { name, text, at }
function probeTaskDoc(cell, n) {
  const btn = cell.querySelector('.td');
  if (!btn) return;
  let d = state.taskDocs.get(n);
  if (isElsewhere(n)) { btn.classList.add('hidden'); return; }   // any session can have a task doc: one it wrote itself, or TASK-NN for a taskNN name
  if (!d || (!d.busy && Date.now() - d.at > 120000)) {
    d = d || { files: [], at: 0 };
    d.busy = true; state.taskDocs.set(n, d);
    fetch(`/api/taskdocs/${encodeURIComponent(n)}`).then(okJson)
      .then((j) => { d.files = j.files || []; })
      .catch(() => {})
      .finally(() => { d.busy = false; d.at = Date.now(); const c = document.querySelector(`.cell[data-session="${cssEscape(n)}"]`); if (c) probeTaskDoc(c, n); });
  }
  btn.classList.toggle('hidden', !d.files.length);
}
async function toggleTaskDoc(cell, n, file) {
  if (cell.classList.contains('doc-on') && !file) { cell.classList.remove('doc-on'); return; }
  const dv = cell.querySelector('.docview');
  const d = state.taskDocs.get(n) || { files: [] };
  const cur = file || dv.dataset.file || d.files[0];
  if (!cur) return;
  dv.dataset.file = cur;
  cell.classList.add('doc-on');
  // QF-08 — instant render from the in-memory cache when available; only
  // show "loading…" on a true cold open. After the fetch resolves, the body
  // is updated in place if the server returned different text.
  const cacheKey = `${n}\0${cur}`;
  const cached = state.taskDocCache.get(cacheKey);
  if (cached) renderTaskDocBody(cell, dv, n, cur, cached, d);
  else dv.innerHTML = '<div class="rd-empty">loading\u2026</div>';
  try {
    const r = await fetch(`/api/taskdoc/${encodeURIComponent(n)}?f=${encodeURIComponent(cur)}`);
    if (!r.ok) throw new Error(r.status);
    const j = await r.json();
    state.taskDocCache.set(cacheKey, j);
    if (cell.classList.contains('doc-on') && dv.dataset.file === cur) {
      if (!cached || cached.text !== j.text) renderTaskDocBody(cell, dv, n, cur, j, d);
    }
  } catch {
    if (!cached) {
      dv.innerHTML = '<div class="mdbar"><button class="mdback">\u2190 session</button></div><div class="rd-empty">could not load the task document</div>';
      dv.querySelector('.mdback').onclick = (e) => { e.stopPropagation(); cell.classList.remove('doc-on'); };
    }
  }
}
function renderTaskDocBody(cell, dv, n, cur, j, d) {
  const opts = d.files.length > 1
    ? `<select class="mdsel">${d.files.map((f) => `<option value="${escapeHtml(f)}"${f === j.name ? ' selected' : ''}>${escapeHtml(f)}</option>`).join('')}</select>`
    : `<span class="mdname">${escapeHtml(j.name)}</span>`;
  const copyBtn = copyPromptButtonHtml({ text: j.text, label: 'Copy task document' });
  dv.innerHTML = `<div class="mdbar"><button class="mdback">\u2190 session</button>${opts}${copyBtn}</div><div class="mdbody">${renderMd(j.text)}</div>`;
  dv.querySelector('.mdback').onclick = (e) => { e.stopPropagation(); cell.classList.remove('doc-on'); };
  const sel = dv.querySelector('.mdsel');
  if (sel) sel.onchange = () => toggleTaskDoc(cell, n, sel.value);
}

// ---------- tabs ----------
function renderTabStrip() {
  els.tabs.innerHTML = '';
  for (const s of visibleSessions()) {
    const tab = document.createElement('div');
    tab.dataset.session = s.name;
    tab.className = 'tab';
    tab.innerHTML = `<i class="dot"></i><span class="label">${escapeHtml(displayName(s.name))}</span>`;
    // grid: select + bring the card on screen; elsewhere: open the card
    tab.onclick = () => {
      if (state.mode !== 'grid') return openCard(s.name);
      closeBotCard();
      focusSession(s.name);
      els.gridPane.querySelector(`[data-session="${cssEscape(s.name)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    };
    els.tabs.appendChild(tab);
  }
  syncTabs();
}
function syncTabs() {
  for (const tab of els.tabs.children) {
    const n = tab.dataset.session;
    const s = listStateOf(n);
    tab.className = `tab ${s}${n === markedSession() ? ' active' : ''}`;
    tab.querySelector('.dot').className = dotClass(n, s);
  }
}

// ---------- sidebar ----------
function repoBranch(n) {
  const st = state.status[n] || {};
  return [st.repo, st.branch].filter(Boolean).join(' · ');
}
function sideSig() {
  return state.sessions.map((s) => `${s.name}:${customFor(s.name)}`).join(',');
}
// Full rebuild only when the session set / names change; ordering is done in layoutSide().
// A session just started in the cloud: its card is opened here as soon as the list holds it (never on claude.ai).
const cloudNameOf = (url) => Object.keys(state.status).find((n) => state.status[n].cloud?.url === url) || null;
async function openStartedCloud(url) {
  for (let i = 0; i < 20; i++) {
    const n = cloudNameOf(url);
    if (n) { openCard(n); return; }
    await new Promise((ok) => setTimeout(ok, 1000));
  }
}
function renderSide() {
  const list = els.sessionList;
  if (list.querySelector('li.editing')) return;   // never wipe an in-progress rename
  list.innerHTML = '';
  els.sessionCount.textContent = `${state.sessions.length}`;
  list.dataset.sig = sideSig();
  for (const s of state.sessions) list.appendChild(buildSideRow(s));
  layoutSide();
  syncSide();
}
// Sections of the list: Pinned, then each named group, then the rest. Headers show only when a pin or group exists.
const autoGroupOf = (n) => (state.layout.groupBy === 'project' ? (projectOf(n) || 'no repo') : '');
const secOfName = (n) => (state.layout.pins.includes(n) ? 'pin' : (state.layout.groups[n] || autoGroupOf(n)) ? `g:${state.layout.groups[n] || autoGroupOf(n)}` : 'other');
// A session the owner has open (or one that just appeared) must not disappear inside a folded project group (owner 2026-12-08:
// "i dont see in left panel vpt-voicebox-bot-token", its mycodebox group was collapsed). Opening a normal session also leaves the
// bots-only filter: that filter is for browsing bots, not for hiding the card on screen.
function revealInSide(name, { filter = false } = {}) {
  if (!name || !state.sessions.some((s) => s.name === name)) return false;
  let changed = false;
  if (filter && state.fBots === 'only' && listBots().length) {
    const bot = state.status[name]?.bot;
    const thread = !!(bot && listBots().some((b) => b.id === bot));
    if (!thread) { setBotsFilter('all', { layout: false }); changed = true; }
  }
  const key = secOfName(name);
  if (state.layout.collapsed.includes(key)) {
    state.layout.collapsed = state.layout.collapsed.filter((k) => k !== key);
    saveLayout();
    changed = true;
  }
  return changed;
}
// The group sections of the list, in the order the owner set with the arrows on the header: the saved order first, then the
// groups that are new (a project that appeared since) by name. Pinned stays on top and the rest stays at the bottom.
function groupSections() {
  const L = state.layout;
  const manual = new Set([...(L.groupNames || []), ...Object.values(L.groups || {})]);
  const all = [...new Set([...manual, ...(L.groupBy === 'project' ? [...state.sessions.map((s) => s.name).map(autoGroupOf), ...(state.botProjects || [])] : [])])];   // a bot's project is a project group too (TASK-280)
  const saved = (L.groupOrder || []).filter((g) => all.includes(g));
  const fresh = all.filter((g) => !saved.includes(g)).sort((x, y) => x.localeCompare(y, undefined, { numeric: true }));
  return [...saved, ...fresh];
}
// The arrows of a group header: the first group cannot go up (pinned stays on top), the last cannot go down (the rest stays last).
function groupMoveState(key, groupNames) {
  if (!key.startsWith('g:')) return null;
  const gi = groupNames.indexOf(key.slice(2));
  if (gi < 0) return null;
  return { up: gi > 0, down: gi < groupNames.length - 1 };
}
function layoutSide() {
  const list = els.sessionList;
  const L = state.layout;
  const rows = new Map([...list.children].filter((li) => li.dataset.session).map((li) => [li.dataset.session, li]));
  const hdrs = state.sideHdr || (state.sideHdr = {});
  const names = state.sessions.map((s) => s.name);            // already pinned-first, then the saved order, then alphabetical
  // phones: the drawer lists every session. The filters apply to the cards only: the funnel and the active-filter chips are hidden there,
  // so a saved filter dropped rows with nothing saying why (owner 2026-11-30).
  const phone = phoneView.matches;
  const visible = new Set(phone ? names.filter((n) => !state.layout.hidden.includes(n)) : visibleSessions().map((s) => s.name));
  const filtered = !phone && anyFilter();
  $('#sideFilterEmpty').classList.toggle('hidden', !names.length || visible.size > 0 || !filtered);
  const manual = new Set([...(L.groupNames || []), ...Object.values(L.groups || {})]);
  const groupNames = groupSections();
  // bots are rows of the list (TASK-280): first in their project group, their sessions under them like threads
  const botsOnly = state.fBots === 'only', botsHidden = state.fBots === 'hide';
  const plan = sidePlan({ names, visible, layout: L, secOf: secOfName, groupNames, manual, filtered, bots: listBots(), botOf: (n) => state.status[n]?.bot || null, botsOnly, botsHidden });
  if (botsOnly && !listBots().length) $('#sideFilterEmpty').classList.add('hidden');
  $('#sideBotsEmpty')?.classList.toggle('hidden', !botsOnly || listBots().length > 0);
  const want = new Set(plan.filter((p) => p.hdr).map((p) => p.hdr.key));
  for (const [k, el] of Object.entries(hdrs)) if (!want.has(k)) { el.remove(); delete hdrs[k]; }
  // QF-13 — cursor no longer starts past a sidefilt row (that row is gone).
  let cursor = list.firstChild;
  const place = (n) => { if (n === cursor) cursor = cursor.nextSibling; else list.insertBefore(n, cursor); };
  const botRows = state.botRows || (state.botRows = new Map());
  for (const [id, el] of botRows) if (!plan.some((p) => p.bot === id)) { el.remove(); botRows.delete(id); }
  if (!plan.some((p) => p.shared)) state.sharedRow?.remove();
  for (const p of plan) {
    if (p.shared) {
      if (!state.sharedRow) state.sharedRow = buildSharedRow();
      state.sharedRow.classList.toggle('on', !!botsView && botsView.selected() === 'shared');
      place(state.sharedRow);
    } else if (p.bot) {
      const b = listBots().find((x) => x.id === p.bot);
      let el = botRows.get(p.bot);
      if (!el) { el = buildBotRow(p.bot); botRows.set(p.bot, el); }
      paintBotRow(el, b);
      el.dataset.sec = p.sec; el.hidden = p.closed;
      place(el);
    } else if (p.hdr) {
      // a header whose title is the project of its sessions: its + starts a session in that very project (owner 2026-12-05)
      const isProj = p.hdr.key.startsWith('g:') && (names.some((n) => secOfName(n) === p.hdr.key && projectOf(n) === p.hdr.title) || listBots().some((b) => b.project === p.hdr.title));
      let h = hdrs[p.hdr.key];
      if (!h) {
        h = hdrs[p.hdr.key] = document.createElement('li');
        h.className = 'grp'; h.dataset.sec = p.hdr.key;
        // the + sits at the right of the header, after the title and count (owner 2026-12-05); a group that is not a project keeps it hidden
        const add = p.hdr.key.startsWith('g:') ? `<button class="gnew" aria-label="New session in this project" title="New session in this project">${icon('plus', 12)}</button>` : '';
        // the arrows move the group section up or down (owner 2026-12-03); only a group has them, pinned stays on top
        const move = p.hdr.key.startsWith('g:') ? `<span class="gmove"><button class="gup" aria-label="Move group up" title="Move this group up">${icon('chevron-up', 12)}</button><button class="gdn" aria-label="Move group down" title="Move this group down">${icon('chevron-down', 12)}</button></span>` : '';
        h.innerHTML = `<i class="uch"></i>${p.hdr.icon ? icon(p.hdr.icon, 12) : ''}<span class="gt"></span><span class="gc"></span><span class="grow"></span>${add}${move}${p.hdr.group ? `<button class="gx" aria-label="Remove group" title="Remove group (sessions go back to Other)">${icon('x', 12)}</button>` : ''}`;
      }
      h.querySelector('.gt').textContent = p.hdr.title;
      h.querySelector('.gc').textContent = String(p.count);
      h.title = String(p.count).includes('/') ? 'a filter is hiding some sessions' : '';
      const add = h.querySelector('.gnew');
      if (add) { add.hidden = !isProj; add.title = `New session in ${p.hdr.title}`; add.setAttribute('aria-label', `New session in ${p.hdr.title}`); }
      h.querySelector('.uch').classList.toggle('on', !L.collapsed.includes(p.hdr.key));
      const mv = groupMoveState(p.hdr.key, groupNames);      // the first group cannot go up, the last cannot go down
      if (mv) { h.querySelector('.gup').disabled = !mv.up; h.querySelector('.gdn').disabled = !mv.down; }
      place(h);
    } else {
      const row = rows.get(p.name);
      if (!row) continue;
      row.dataset.sec = p.sec; row.hidden = p.closed;
      row.classList.toggle('thr', !!p.thread);          // a session a bot started: a line in the bot's colour before its name
      if (p.thread) row.dataset.bot = p.thread; else delete row.dataset.bot;
      const tc = p.thread && listBots().find((b) => b.id === p.thread)?.color;
      if (tc) row.style.setProperty('--bot', tc); else row.style.removeProperty('--bot');
      place(row);
    }
  }
  const planned = new Set(plan.filter((p) => p.name).map((p) => p.name));
  for (const [n, row] of rows) if (!planned.has(n)) row.hidden = true;     // filtered out
}
// drag a row onto a row (before / after it) or onto a header (end of that section); the section's pin / group follows
function moveInSidebar(name, target, before) {
  const L = state.layout;
  const sec = target.dataset.sec;
  L.pins = L.pins.filter((n) => n !== name); delete L.groups[name];
  if (sec === 'pin') L.pins.push(name); else if (sec?.startsWith('g:')) L.groups[name] = sec.slice(2);
  const names = state.sessions.map((s) => s.name).filter((n) => n !== name);
  let at;
  if (target.classList.contains('grp')) {
    const members = names.filter((n) => secOfName(n) === sec);
    at = members.length ? names.indexOf(members[members.length - 1]) + 1 : names.length;
  } else {
    const t = target.dataset.session;
    if (t === name) return;
    const ti = names.indexOf(t);
    at = before ? ti : ti + 1;
  }
  names.splice(at, 0, name);
  L.order = names;
  saveLayout(); sortSessions(); renderTabStrip();
  if (state.mode === 'grid') renderGrid();
  syncAll();
}
function wireSideDnd() {
  const list = els.sessionList;
  let drag = null;
  const clear = () => { for (const e of list.querySelectorAll('.drop-before,.drop-after,.drop-into,.dragging')) e.classList.remove('drop-before', 'drop-after', 'drop-into', 'dragging'); };
  list.addEventListener('dragstart', (e) => {
    const li = e.target.closest('li[data-session]');
    if (!li || li.classList.contains('editing')) { e.preventDefault(); return; }
    drag = li.dataset.session;
    e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/x-ghosty-side', drag);
    li.classList.add('dragging');
  });
  list.addEventListener('dragend', () => { drag = null; clear(); });
  list.addEventListener('dragover', (e) => {
    if (!drag) return;
    const li = e.target.closest('li[data-session], li.grp');
    if (!li) return;
    e.preventDefault();
    clear();
    if (li.classList.contains('grp')) li.classList.add('drop-into');
    else { const r = li.getBoundingClientRect(); li.classList.add(e.clientY < r.top + r.height / 2 ? 'drop-before' : 'drop-after'); }
  });
  list.addEventListener('drop', (e) => {
    if (!drag) return;
    const li = e.target.closest('li[data-session], li.grp');
    if (!li) return;
    e.preventDefault();
    const r = li.getBoundingClientRect(), before = e.clientY < r.top + r.height / 2, name = drag;
    drag = null; clear();
    moveInSidebar(name, li, before);
  });
  // headers: tap = fold / unfold, x = remove the group, the arrows = move the group up or down
  list.addEventListener('click', (e) => {
    const h = e.target.closest('li.grp');
    if (!h) return;
    const key = h.dataset.sec, L = state.layout;
    if (e.target.closest('.gnew')) {             // the + starts a session in this project, preselected
      openNewSessionForGroup(key, h.querySelector('.gt').textContent);
      return;                                     // the click on the + never folds the section
    }
    if (e.target.closest('.gup, .gdn')) {
      moveGroup(key.slice(2), e.target.closest('.gup') ? -1 : 1);
      return;                                     // the click on an arrow never folds the section
    }
    if (e.target.closest('.gx')) {
      const g = key.slice(2);
      for (const [n, v] of Object.entries(L.groups)) if (v === g) delete L.groups[n];
      L.groupNames = L.groupNames.filter((x) => x !== g); L.collapsed = L.collapsed.filter((k) => k !== key);
      L.groupOrder = (L.groupOrder || []).filter((x) => x !== g);   // the removed group leaves the saved order too
    } else L.collapsed = L.collapsed.includes(key) ? L.collapsed.filter((k) => k !== key) : [...L.collapsed, key];
    saveLayout(); layoutSide();
  });
}
// The + on a project group's header (owner 2026-12-05): New session with that project already chosen, one click less.
function openNewSessionForGroup(key, title) {
  const member = state.sessions.map((s) => s.name).find((n) => secOfName(n) === key && state.status[n]?.cwd && projectOf(n) === title);
  openNewSession({ project: title, cwd: member ? state.status[member].cwd : '' });
}
// Move a group section up or down in the list (owner 2026-12-03): the pinned section stays on top, the rest stays at the bottom.
function moveGroup(name, dir) {
  const L = state.layout;
  const names = groupSections();
  const i = names.indexOf(name), j = i + dir;
  if (i < 0 || j < 0 || j >= names.length) return;
  names.splice(j, 0, names.splice(i, 1)[0]);
  L.groupOrder = names;
  saveLayout(); layoutSide();
}
function openNewGroup() {
  openSheet('New group', ({ body, foot, close }) => {
    body.innerHTML = '<label class="flab">group name</label><input class="sheet-in" id="grpName" maxlength="40" autocomplete="off" placeholder="e.g. qualiai">';
    foot.classList.remove('hidden');
    foot.innerHTML = '<button class="sbtn" data-a="cancel">cancel</button><span class="grow"></span><button class="sbtn primary" data-a="go">create</button>';
    const inp = body.querySelector('#grpName');
    const go = () => {
      const g = inp.value.trim();
      if (!g) return;
      if (!state.layout.groupNames.includes(g)) state.layout.groupNames.push(g);
      saveLayout(); layoutSide(); close();
      toast(`group "${g}": drag sessions onto it`);
    };
    foot.onclick = (e) => { const x = e.target.closest('button')?.dataset.a; if (x === 'cancel') close(); else if (x === 'go') go(); };
    inp.onkeydown = (e) => { if (e.key === 'Enter') go(); };
    setTimeout(() => inp.focus(), 80);
  });
}
function buildSideRow(s) {
  const custom = customFor(s.name);
  const li = document.createElement('li');
  li.dataset.session = s.name;
  li.draggable = true;
  li.innerHTML = `
    <i class="dot"></i>
    <div class="meta">
      <div class="name">${escapeHtml(custom || s.name)}</div>
      <div class="sub"><span class="pr"></span><span class="ag"></span><span class="sst"></span><span class="tok"></span><span class="pp hidden">paused</span></div>
      <div class="sub rb"></div>
    </div>
<span class="pinmark" aria-hidden="true">${icon('pin', 13)}</span><span class="acts">
    <button class="edit pin" aria-label="Pin" title="Pin to the top">${icon('pin', 15)}</button>
    <button class="edit park" aria-label="Park session" title="Park: save the conversation, free its RAM (Resume brings it back)">${icon('archive', 15)}</button>
    <button class="edit rot" aria-label="Rotate session" title="Rotate: park this long conversation and continue its work in a fresh session">${icon('rotate-ccw', 15)}</button>
    <button class="edit" aria-label="Rename">${icon('pencil', 15)}</button>
    <button class="edit acct" aria-label="Switch Claude account" title="Move this conversation to another Claude account" hidden>${icon('refresh', 15)}</button>
    <button class="edit kill" aria-label="Kill session">${icon('x', 15)}</button></span>`;   // delete is last, at the far right (owner 2026-11-30)
  // hover devices: the action bar floats to the right of the list (never covers the rows), level with this row
  li.addEventListener('mouseenter', () => {
    const r = li.getBoundingClientRect(), a = li.querySelector('.acts');
    a.style.setProperty('--ax', `${r.right + 8}px`);
    a.style.setProperty('--ay', `${r.top + r.height / 2}px`);
  });
  li.querySelector('.meta').onclick = (e) => {
    e.stopPropagation();
    closeSide(); closeBotCard();
    if (docked() && state.mode === 'grid') {     // list stays on the left: just select / bring the card on screen
      focusSession(s.name);
      els.gridPane.querySelector(`[data-session="${cssEscape(s.name)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    } else openCard(s.name);
  };
  li.querySelector('.pin').onclick = (e) => {
    e.stopPropagation();
    const L = state.layout;
    L.pins = L.pins.includes(s.name) ? L.pins.filter((n) => n !== s.name) : [...L.pins, s.name];
    saveLayout(); sortSessions(); renderTabStrip(); if (state.mode === 'grid') renderGrid(); syncAll();
  };
  li.querySelector('.park').onclick = (e) => { e.stopPropagation(); parkSession(s.name); };
  li.querySelector('.rot').onclick = (e) => { e.stopPropagation(); rotateSession(s.name); };
  li.querySelector('.acct').onclick = (e) => { e.stopPropagation(); openSeatOrAccount(s.name); };
  li.querySelector('.edit:not(.kill):not(.pin):not(.park):not(.rot):not(.acct):not(.hide)').onclick = (e) => { e.stopPropagation(); beginRename(li, s.name); };
  li.querySelector('.kill').onclick = (e) => { e.stopPropagation(); confirmKill(s.name); };
  return li;
}
// A pane with no agent in it (agent 'bash': the agent exited or crashed, only a shell is left) is a dead session:
// still parkable. Live claude/codex/minimax panes are parkable; the server re-checks the pane before parking.
function parkable(n) {
  const ag = (state.status[n] || {}).agent;
  return ag === 'claude' || ag === 'codex' || ag === 'minimax' || ag === 'bash';
}
// The token chip of a session row: the session's tokens over the usage window ("12.3M"), the tooltip
// naming today's split. No figure to show = the chip stays hidden (the session never burned a token).
// `what` (optional) leads the tooltip, so a bot's chip names the model its tokens are counted for.
function paintTokenChip(el, u, what = '') {
  if (!el) return;
  const chip = sessionTokenChip(u);
  el.dataset.level = chip?.level || '';
  const html = chip ? `<b>${chip.text}</b>` : '';
  if (el.dataset.h !== html) {
    el.dataset.h = html;
    el.innerHTML = html;
  }
  // the chip slot stays in the layout even when empty (no token usage yet): reserving its space keeps
  // the row's badges aligned instead of shifting when a figure appears later
  const title = chip ? (what ? `${what}\n${chip.title}` : chip.title) : '';
  // the framed tooltip (tip.js) took the title away while the pointer rests on the chip: keep its copy in step
  if (el.dataset.tip != null) el.dataset.tip = title;
  else if (el.title !== title) el.title = title;
}
// A Grok Bot row's right-hand chip: estimated tokens from its stored messages, in the same "12k" style as the Hermes rows.
// The tooltip says it is an estimate and adds the share of the included usage.
const EST_TIP = 'Estimated tokens from mirrored messages (~4 chars/token; Grok Bot does not report raw token counts)';
function paintEstimateChip(el, u, share) {
  if (!el) return;
  paintTokenChip(el, u, '');
  const win = share?.window === 'last7Days' ? ' over the last 7 days' : share?.window === 'thisWeek' ? ' this week' : '';
  const title = `${EST_TIP}${share ? `\nShare of included usage: ${share.text.replace(/ wk$/, '')}${win}` : ''}`;
  if (el.dataset.tip != null) el.dataset.tip = title; else if (el.title !== title) el.title = title;
}
function syncTokenChip(el, n) {
  paintTokenChip(el, (state.status[n] || {}).usage);
}
function syncSide() {
  sidePanel?.sync();
  // which sessions are on screen right now: the focused one always; in the grid, every visible card
  const marked = markedSession();
  const shownNames = new Set(botsView ? [] : state.mode === 'grid' ? [...els.gridPane.children].map((c) => c.dataset.session) : state.mode === 'card' && state.active ? [state.active] : []);
  const editing = !!els.sessionList.querySelector('li.editing');
  if (els.sessionList.dataset.sig !== sideSig() && !editing) { renderSide(); return; }
  if (!editing) layoutSide();
  for (const li of els.sessionList.children) {
    const n = li.dataset.session;
    if (!n || li.classList.contains('editing')) continue;
    li.classList.toggle('active', n === marked);
    li.classList.toggle('pinned', state.layout.pins.includes(n));
    li.classList.toggle('shown', n !== marked && shownNames.has(n));
    const dotEl = li.querySelector('.dot');
    dotEl.className = dotClass(n);
    dotEl.title = listStateOf(n) === 'waiting' ? 'needs you' : managerReasonOf(state.status[n]) || listStateOf(n);
    const ag = sideBadgeHtml(n);
    const agEl = li.querySelector('.ag');
    // compare the generated markup, not innerHTML: tip.js takes the hovered badge's title into data-tip, and that one
    // difference rewrote the badge on every status tick, blinking its tooltip (owner 2026-12-04)
    if (agEl.dataset.h !== ag) { agEl.dataset.h = ag; agEl.innerHTML = ag; }
    syncAgeCell(li.querySelector('.sst'), n);   // the dot's colour says the state (its tooltip names it); the row shows the session's age
    syncTokenChip(li.querySelector('.tok'), n);
    li.querySelector('.park').hidden = !parkable(n);
    li.querySelector('.acct').hidden = !canSwitchAccount(n);
    const pr = li.querySelector('.pr'), ph = prioBadgeHtml(n);
    if (pr.dataset.h !== ph) { pr.dataset.h = ph; pr.innerHTML = ph; }
    syncPill(li.querySelector('.pp'), n);
    const rb = li.querySelector('.rb');
    const t = [repoBranch(n), customFor(n) ? n : '', n === 'manager' ? mgrCostText() : ''].filter(Boolean).join(' · ');
    if (rb.textContent !== t) rb.textContent = t;
    rb.classList.toggle('hidden', !t);
  }
  // docked list: bring the focused row into view when focus changes
  if (docked() && state.active && state.sideActiveSeen !== state.active) {
    state.sideActiveSeen = state.active;
    els.sessionList.querySelector('li.active')?.scrollIntoView({ block: 'nearest' });
  }
}
function tickSide() {
  for (const li of els.sessionList.children) {
    const st = li.querySelector('.sst');
    if (st && li.dataset.session && !li.classList.contains('editing')) syncAgeCell(st, li.dataset.session);
  }
}

function beginRename(li, name) {
  if (li.classList.contains('editing')) return;
  li.classList.add('editing');
  const current = customFor(name) || name;
  const inp = document.createElement('input');
  inp.className = 'name-input';
  inp.value = current;
  inp.maxLength = 40;
  const meta = li.querySelector('.meta');
  meta.innerHTML = '';
  meta.appendChild(inp);
  setTimeout(() => { inp.focus(); inp.select(); }, 0);

  let done = false;
  const commit = () => {
    if (done) return; done = true;
    const v = inp.value.trim();
    li.classList.remove('editing');
    applyRename(name, v);
  };
  const cancel = () => { if (done) return; done = true; li.classList.remove('editing'); renderSide(); };
  inp.onkeydown = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); commit(); }
    else if (e.key === 'Escape') { e.preventDefault(); cancel(); }
  };
  inp.onblur = commit;
}
function applyRename(name, v) {
  if (v && v !== name) state.rename[name] = v;
  else delete state.rename[name];
  saveRenames();
  putRenames({ [name]: state.rename[name] || '' }).then((ok) => { if (!ok) toast('name not saved'); });
  sortSessions();
  renderAll();
  toast(v && v !== name ? `renamed to "${v}"` : 'name reset');
}
// Rename in place on a card header or board row: the .name span becomes an input. Taps inside it
// must not reach the card / row (open, focus, drag), and re-renders skip a name being edited.
function beginInlineRename(nameEl, name) {
  if (!nameEl || nameEl.querySelector('input')) return;
  const inp = document.createElement('input');
  inp.className = 'name-input';
  inp.value = customFor(name) || name;
  inp.maxLength = 40;
  nameEl.textContent = '';
  nameEl.appendChild(inp);
  for (const t of ['pointerdown', 'pointerup', 'click', 'dblclick', 'mousedown', 'touchstart', 'dragstart']) {
    inp.addEventListener(t, (e) => e.stopPropagation());
  }
  setTimeout(() => { inp.focus(); inp.select(); }, 0);
  let done = false;
  const finish = (v) => {
    if (done) return; done = true;
    nameEl.textContent = v || name;       // drop the input first, or re-renders skip this name as still editing
    if (v !== null) applyRename(name, v);
    nameEl.textContent = displayName(name);
  };
  inp.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); finish(inp.value.trim()); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(null); }
  };
  inp.onblur = () => finish(inp.value.trim());
}
const renaming = (root) => !!root.querySelector('.name input.name-input');

// ---------- cards (card + grid views) ----------
function buildCell(s) {
  const cell = document.createElement('div');
  cell.dataset.session = s.name;
  cell.className = 'cell';
  cell.innerHTML = `
    <div class="h">
      <span class="pr"></span>
      <span class="ag"></span>
      <div class="nm"><span class="nmr"><span class="name">${escapeHtml(displayName(s.name))}</span><button class="rn" aria-label="Rename session" title="Rename (or double-tap the name)">${icon('pencil', 12)}</button></span><span class="mt">&nbsp;</span></div>
      <span class="proj"></span>
      <span class="tgt">&rarr; send target</span>
      <span class="mv" title="Move card">
        <button data-dir="left" aria-label="Move left">${icon('chevron-left', 13)}</button><button data-dir="up" aria-label="Move up">${icon('chevron-up', 13)}</button><button data-dir="down" aria-label="Move down">${icon('chevron-down', 13)}</button><button data-dir="right" aria-label="Move right">${icon('chevron-right', 13)}</button>
      </span>
      <span class="age"></span>
      <span class="stw"></span>
      <span class="pp hidden">paused</span>
      <button class="td hidden" aria-label="Task document" title="Task document (.md)">MD</button>
      <button class="rd" aria-label="Toggle reader" title="Reader / terminal"></button>
      <button class="lk" aria-label="Lock card" aria-pressed="false" title="Lock this card so nav taps keep it focused">${icon('lock', 14)}</button>
      <button class="fsz" aria-label="Text size: medium" title="Text size: S / M / L">M</button>
      <button class="open" aria-label="Open full screen" title="Open">${icon('expand', 14)}</button>
    </div>
    <div class="ask hidden"></div>
    <div class="apill hidden"></div>
    <div class="reader"></div>
    <button class="rd-pin" hidden aria-label="Back to the prompt this reply answers"></button>
    <div class="b"></div>
    <div class="docview"></div>
    <div class="jump">
      <button data-j="top" aria-label="Jump to oldest output" title="Top (oldest)">${icon('arrow-up-to-line', 15)}</button>
      <button data-j="me" class="jme" aria-label="Jump to my last request" title="My last request (again: the one before)">${icon('user', 15)}</button>
      <button data-j="bottom" aria-label="Jump to newest output" title="Bottom (newest)">${icon('arrow-down-to-line', 15)}</button>
    </div>`;
  cell.querySelector('.rd').onclick = (e) => { e.stopPropagation(); cell.classList.remove('doc-on'); toggleReader(); };
  cell.querySelector('.td').onclick = (e) => { e.stopPropagation(); toggleTaskDoc(cell, s.name); };
  // QF-12: lock the card so nav taps keep it focused. Click toggles n in state.lockedSessions;
  // the actual focus guard lives in focusSession() so every entry point (list row, tab,
  // dock chip, grid card) is covered by the same check.
  cell.querySelector('.fsz').onclick = (e) => { e.stopPropagation(); cycleSize(); };
  syncSizeBtn(cell);
  cell.querySelector('.lk').onclick = (e) => { e.stopPropagation(); setLock(s.name); };
  for (const b of cell.querySelectorAll('.jump button')) {
    b.onclick = (e) => { e.stopPropagation(); jumpTo(cell, s.name, b.dataset.j); };
  }
  cell.querySelector('.rn').onclick = (e) => { e.stopPropagation(); beginInlineRename(cell.querySelector('.name'), s.name); };
  // one tap = select the card and put the cursor in the message box; two taps = open it as a full card.
  // The cursor waits out the double-tap window so the keyboard doesn't open under the second tap.
  // Skip the auto-focus AND the focusSession() re-render when the card is already the active
  // session: tapping the body of an already-focused card (e.g. to scroll or read) must NOT pop
  // the keyboard back up, and must NOT rebuild the card DOM (chat-raised 2026-10-15: 'double
  // clicking the focus card refreshing or flashing the card content'). Only a direct tap on the
  // input should bring the keyboard back. (chat-raised 2026-10-08)
  let focusTimer = 0;
  wireTap(cell, () => {
    const alreadyActive = state.active === s.name;
    if (!alreadyActive) focusSession(s.name);
    clearTimeout(focusTimer);
    if (alreadyActive) return;
    // Focus the dock input 380ms after a tap so the keyboard pops up ready for typing — but
    // cancel the timer the moment the user starts scrolling, otherwise the focus steals the
    // scroll (chat-raised 2026-10-08: 'in mobile layout when a card is focused almost impossible
    // to scroll it works then stop to work on each click something seems to absorb the event').
    // The keyboard bring-up after a tap is what was 'absorbing the event' on subsequent scrolls.
    focusTimer = setTimeout(() => { if (!els.sendInput.disabled && !cell.dataset.scrolled) els.sendInput.focus({ preventScroll: true }); }, 380);
  }, (e) => {
    clearTimeout(focusTimer);
    if (e.target.closest('.nm')) { beginInlineRename(cell.querySelector('.name'), s.name); return; }
    if (state.mode !== 'card') openCard(s.name);
    // In card mode the card is already fullscreen — a double-tap on the body toggles a
    // 'zen' view that hides the header so the terminal/reader gets the full height.
    // Another double-tap brings the header back. (chat-raised 2026-10-08)
    else cell.classList.toggle('zen');
  });
  // Cancel the auto-focus when the user starts scrolling on the focused card. Capture phase
  // (true) so we see the touchmove before wireTap's pointerup considers it a tap.
  cell.addEventListener('touchmove', () => {
    if (focusTimer) { clearTimeout(focusTimer); focusTimer = 0; cell.dataset.scrolled = '1'; }
  }, { capture: true, passive: true });
  // Touch scrolling is reported as pointer movement by some browsers. Cancel the
  // delayed keyboard focus there too; otherwise it can steal the gesture after the
  // user has already started scrolling the selected card.
  cell.addEventListener('pointermove', () => {
    if (focusTimer) { clearTimeout(focusTimer); focusTimer = 0; cell.dataset.scrolled = '1'; }
  }, { capture: true, passive: true });
  cell.addEventListener('pointercancel', () => {
    if (focusTimer) { clearTimeout(focusTimer); focusTimer = 0; }
  }, { capture: true, passive: true });
  cell.addEventListener('wheel', () => {
    if (focusTimer) { clearTimeout(focusTimer); focusTimer = 0; cell.dataset.scrolled = '1'; }
  }, { capture: true, passive: true });
  // In a grid or list the button opens the card; in the card it reads the card full screen (hides the bars) and the same button leaves it.
  cell.querySelector('.open').onclick = (e) => { e.stopPropagation(); if (state.mode === 'card') setReading(!state.reading); else openCard(s.name); };
  for (const b of cell.querySelectorAll('.mv button')) {
    b.onclick = (e) => { e.stopPropagation(); moveSession(s.name, b.dataset.dir); };
  }
  wireDrag(cell, s.name);
  // .ask is populated by syncAsk (one-line "asks you" chip that opens the popup)
  syncCell(cell);
  return cell;
}

// Desktop drag-to-reorder: grab a card by its header, drop it on another
// card to swap places with it. (Touch uses the move arrow buttons.)
function wireDrag(cell, name) {
  const h = cell.querySelector('.h');
  h.draggable = true;
  h.addEventListener('dragstart', (e) => {
    if (state.mode !== 'grid') { e.preventDefault(); return; }
    e.dataTransfer.setData('text/x-ghosty', name);
    e.dataTransfer.effectAllowed = 'move';
    cell.classList.add('dragging');
  });
  h.addEventListener('dragend', () => {
    cell.classList.remove('dragging');
    for (const c of els.gridPane.querySelectorAll('.drop-over')) c.classList.remove('drop-over');
  });
  cell.addEventListener('dragover', (e) => {
    if (!e.dataTransfer.types.includes('text/x-ghosty')) return;
    e.preventDefault();
    cell.classList.add('drop-over');
  });
  cell.addEventListener('dragleave', (e) => {
    if (!cell.contains(e.relatedTarget)) cell.classList.remove('drop-over');
  });
  cell.addEventListener('drop', (e) => {
    const from = e.dataTransfer.getData('text/x-ghosty');
    cell.classList.remove('drop-over');
    if (!from || from === name) return;
    e.preventDefault();
    swapSessions(from, name);
  });
}

// ⤒ / ⤓: jump to the oldest / newest output in whatever the card shows
// (reader text or the terminal's scrollback).
function jumpTo(cell, name, where) {
  if (where === 'me') { jumpToMine(cell, name); return; }
  if (state.scrollRd.has(name) && where === 'bottom') { localScrollExit(name); return; }   // smooth scroll: the newest output is the live screen
  if (cell.classList.contains('rd-on')) {
    const el = cell.querySelector('.reader');
    el.scrollTo({ top: where === 'top' ? 0 : el.scrollHeight, behavior: 'smooth' });
    return;
  }
  const e = state.terms.get(name);
  if (e?.alt && where === 'top') { const el = localScrollEnter(name, 0); if (el) { el.scrollTo({ top: 0, behavior: 'smooth' }); return; } }
  if (e?.alt) { altScroll(name, where); return; }
  const term = e?.term;
  if (!term) return;
  e.scrollAt = Date.now();
  if (where === 'top') term.scrollToTop(); else term.scrollToBottom();
}
// Reader only (owner 2026-11-22): one click puts the owner's latest request at the top of the reader to read on from there; each
// further click steps to the request before it. A reader showing the last reply only loads the whole conversation first.
// Reader pinned prompt (reader-pin.js): the first sentence of the owner's prompt the reply on screen answers, pinned at the top of the
// reader once that prompt has scrolled out of view, as the terminal keeps the `❯ prompt` line in sight. A tap goes back to the prompt.
function schedulePin(cell) {
  if (cell._pinRaf) return;
  cell._pinRaf = requestAnimationFrame(() => { cell._pinRaf = 0; updateReaderPin(cell); });
}
function updateReaderPin(cell) {
  const el = cell.querySelector('.reader'), pin = cell.querySelector('.rd-pin');
  if (!el || !pin) return;
  const mine = cell.classList.contains('rd-on') ? [...el.querySelectorAll('.rq.me')] : [];
  const base = el.getBoundingClientRect().top - el.scrollTop;
  const boxes = mine.map((q) => { const r = q.getBoundingClientRect(); return { top: r.top - base, bottom: r.bottom - base }; });
  const i = pinnedIndexOf(boxes, el.scrollTop);
  const text = i < 0 ? '' : firstSentenceOf(mine[i].textContent);
  if (!text) { pin.hidden = true; pin._target = null; return; }
  pin._target = mine[i];
  if (pin.textContent !== text) pin.textContent = text;
  pin.style.top = `${el.offsetTop}px`;
  pin.hidden = false;
  if (!pin._wired) {
    pin._wired = true;
    pin.addEventListener('click', (e) => {
      e.stopPropagation();
      const q = pin._target; if (!q || !q.isConnected) return;
      const rd = cell.querySelector('.reader');
      const top = q.getBoundingClientRect().top - rd.getBoundingClientRect().top + rd.scrollTop - 8;
      rd._busyUntil = Date.now() + 1500;   // no repaint under the jump
      rd.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
      q.classList.remove('rq-flash'); void q.offsetWidth; q.classList.add('rq-flash');
    });
  }
}
async function jumpToMine(cell, name) {
  const el = cell.querySelector('.reader');
  if (!el || !cell.classList.contains('rd-on')) return;
  const mineOf = () => [...el.querySelectorAll('.rq.me')];
  const anyOf = () => [...el.querySelectorAll('.rq')];   // no prompt of the owner: the one the session was started with (an AI or a task brief)
  const repaint = () => { el.dataset.h = ''; el.dataset.pending = ''; paintReader(cell, name, { keepTop: true }); };
  let mine = mineOf();
  const c = state.replies.get(name);
  if (!mine.length && c && c.full == null) {
    await loadTranscript(name, c);
    repaint();
    mine = mineOf();
  }
  // Only the newest part of a long conversation is loaded: a request older than that is in the part not loaded yet.
  if (!mine.length && c?.fullPartial) { toast('looking for your request in the older conversation\u2026', 2600); await loadOlderConversation(name); mine = mineOf(); }
  let opening = false;
  if (!mine.length) {
    if (c?.fullPartial) { toast('the older conversation did not load, try again'); return; }
    mine = anyOf(); opening = true;
    if (!mine.length) { el.scrollTo({ top: 0, behavior: 'smooth' }); toast('no request in this conversation'); return; }
    toast('no request of yours here: showing the prompt this session started with', 2600);
  }
  const topOf = (q) => q.getBoundingClientRect().top - (el.getBoundingClientRect().top - el.scrollTop) - 8;
  let target = opening ? mine[0] : [...mine].reverse().find((q) => topOf(q) < el.scrollTop - 4);
  if (!target && c?.fullPartial) {   // already at the oldest loaded request: step on into the older part
    const n0 = mine.length;
    await loadOlderConversation(name);
    mine = mineOf();
    if (mine.length > n0) target = [...mine].reverse().find((q) => topOf(q) < el.scrollTop - 4);
  }
  target = target || mine[0];
  el._busyUntil = Date.now() + 1500;   // no repaint under the jump
  el.scrollTo({ top: Math.max(0, topOf(target)), behavior: 'smooth' });
  target.classList.remove('rq-flash'); void target.offsetWidth; target.classList.add('rq-flash');
}
async function loadOlder(name) {
  const entry = state.terms.get(name);
  if (!entry || entry.loadingOlder || entry.historyLines >= 10000) return;
  entry.loadingOlder = true;
  try {
    const lines = entry.historyLines + 1000;
    const r = await fetch(`/api/pane/${encodeURIComponent(name)}?lines=${lines}`);
    if (!r.ok) throw new Error('history unavailable');
    const d = await r.json();
    entry.historyLines = d.lines;
    writeToTerm(name, d.pane, { cols: d.cols || entry.paneCols, rows: d.rows || entry.paneRows });
  } catch { toast('older output unavailable'); }
  entry.loadingOlder = false;
}

// Single tap = select (send target), double tap = open the card.
// Listens in the capture phase so xterm's own mouse handling (text
// selection on the canvas) can't swallow the taps; mobile browsers don't
// fire dblclick reliably, so the double is detected by timing.
function wireTap(el, onSingle, onDouble) {
  let down = null, lastUp = 0;
  el.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: Date.now() }; }, true);
  el.addEventListener('pointerup', (e) => {
    if (!down || e.target.closest('button')) { down = null; return; }
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y) > 10;
    const long = Date.now() - down.t > 500;
    down = null;
    if (moved || long) return;                 // scroll / text selection
    const now = Date.now();
    if (now - lastUp < 500) { lastUp = 0; onDouble(e); return; }   // wider window: 500ms is easier to hit on a phone than 350ms
    lastUp = now;
    onSingle();
  }, true);
  el.addEventListener('pointercancel', () => { down = null; }, true);
}

// ---------- answer popup (TASK-44 phase 11) ----------
// One bottom-right popup shows the question, the answer buttons (yes/no / numbered menu /
// either-or / Reply…), the AI reviewer's recommended pick highlighted, and Jev's probabilities.
// The cards keep only a tiny "asks you" chip; tapping it opens the popup on that session.
// A reply on a forbidden topic (deploy, push, delete, secrets, money, customer) needs a second tap.
const askVisible = (n, st) => isOwnersTurn(st);   // same predicate as the popup queue and the NEEDS YOU strip
function syncAsk(cell, n) {
  const st = state.status[n];
  const ask = cell.querySelector('.ask');
  const visible = askVisible(n, st);
  if (!visible) { ask.classList.add('hidden'); ask.innerHTML = ''; ask._d = null; return; }
  ask.classList.remove('hidden');
  const t = st.triage || null;
  const aiStarred = !!(t?.ai?.proposed_reply);
  const key = (st.state === 'waiting' ? 'w' : 'd') + '|' + (st.waitReason || '') + '|' + (st.stall?.id || '') + '|' + (t?.id || '') + '|' + aiStarred;
  if (ask.dataset.k === key) return;
  ask.dataset.k = key;
  ask.innerHTML = `<button class="askchip" data-act="open-popup" aria-label="Open answer popup">
    asks you${aiStarred ? ' <i class="ai-star">\u2605</i>' : ''}
  </button>`;
  // A token ask has no answer popup (owner 2026-12-04): its chip opens the card, where the owner reads the ask and answers in the dock.
  ask.querySelector('.askchip').onclick = (e) => { e.stopPropagation(); if (st.silent) return openCard(n); if (popupApi) popupApi.showFor(n); };
}
function prefillDock(n, text) {
  focusSession(n);
  els.sendInput.value = text || '';
  autoGrow();
  els.sendInput.focus();
}
async function askSend(n, id, b, via) {
  focusSession(n);
  try {
    if (b.choose) await postChoose(n, b.choose);
    else if (b.key != null) await postSend(n, { key: b.key });
    else await postSend(n, { keys: sanitizeForAgent(b.text) });
    if (navigator.vibrate) navigator.vibrate(10);
    toast(`sent \u2192 ${displayName(n)}`, 900);
    if (id && via) sendJson('/api/manager/triage', { id, action: via, session: n }).catch(() => {});
  } catch (err) { toast(`send failed: ${err.message}`); }
}
// A reply on a sensitive topic (deploy, push, delete, credentials, money, customer) needs a second tap within 4 s:
// the button turns into "Confirm this deployment? 4s" and counts down. The popup uses it through the api injected at mount.
function confirmThen(btn, needs, go, msg) {
  if (!needs || !btn) { go(); return; }
  const disarm = () => { clearTimeout(btn._arm); clearInterval(btn._tick); btn.dataset.armed = ''; btn.classList.remove('arm'); btn.innerHTML = btn._label; };
  if (btn.dataset.armed === '1') { disarm(); go(); return; }
  btn.dataset.armed = '1'; btn.classList.add('arm'); btn._label = btn.innerHTML;
  const text = msg || 'Confirm this action?', total = 4;
  let left = total;
  const draw = () => { btn.textContent = `${text} ${left}s`; };
  draw();
  btn._tick = setInterval(() => { left -= 1; if (left > 0) draw(); }, 1000);
  btn._arm = setTimeout(disarm, total * 1000);
}

// Popup wiring. The popup asks the page for these (state, openCard, askSend, prefillDock).
let popupApi = null;
function ownerChoicePost({ name, id, kind, button, text, aiButtonId, aiConfidence, jev, multi, multiAi }) {
  const body = { id, session: name, kind, owner: multi || button, ai: multi ? (multiAi || null) : (aiButtonId || null) };   // kind 'multi': owner/ai = { "<question n>": "<option n>" }
  if (button === 'reply' && text) body.ownerText = String(text).slice(0, 200);
  if (Number.isFinite(aiConfidence)) body.aiConfidence = aiConfidence;
  if (jev?.choice) body.jev = jev.choice;
  if (jev?.probabilities) body.jevProbabilities = jev.probabilities;
  sendJson('/api/manager/choice', body).catch(() => {});
}
function mountPopup() {
  popupApi = mountAskPopup({ state, openCard: (n, qs) => { closeSide(); openAtQuestion(n, qs || (n === 'manager' ? state.needs?.mgrAsks : state.needs?.groups.get(n))); }, prefillDock, askSend, confirmThen, onAnswer: ownerChoicePost, openLane: (id) => { closeSide(); openIntegrationView(id); }, decideLane,
    onShow: () => { if (!dockMQ.matches) closeSide(); } });   // phones: the popup hides the Sessions drawer under it
}

function syncCell(cell) {
  const n = cell.dataset.session;
  const s = listStateOf(n);
  const inCard = cell.parentElement === els.cardPane;
  const docOn = cell.classList.contains('doc-on');   // the task document can be open in a grid card too
  cell.className = `cell ${s}${isCloud(n) ? ' cloudcell' : ''}${n === state.active ? ' focus' : ''}${inCard && readerOn(n) ? ' rd-on' : ''}${docOn ? ' doc-on' : ''}`;
  const ob = cell.querySelector('.open');   // expand in a grid / list (opens the card); in the card: expand = read full screen, shrink = leave it
  if (ob) {
    const ic = inCard && state.reading ? 'shrink' : 'expand';
    if (ob.dataset.ic !== ic) { ob.dataset.ic = ic; ob.innerHTML = icon(ic, 14); const t = inCard ? (state.reading ? 'Leave full screen' : 'Read full screen') : 'Open card'; ob.title = t; ob.setAttribute('aria-label', t); }
  }
  probeTaskDoc(cell, n);
  const ag = agentBadgeHtml(n);
  const agEl = cell.querySelector('.ag');
  if (agEl.dataset.h !== ag) { agEl.dataset.h = ag; agEl.innerHTML = ag; }   // dataset.h: tip.js's data-tip must not cause a rewrite (blinking tooltip)
  syncPrioPause(cell, n);
  const stw = cell.querySelector('.stw');
  const sk = s + '|' + deployWaitTip(n);
  if (stw.dataset.s !== sk) { stw.dataset.s = sk; stw.innerHTML = stateBadgeHtml(n); }
  else stw.querySelector('.st').textContent = badgeText(n);
  paintAge(cell.querySelector('.age'), n);
  syncAsk(cell, n);
  syncAutoPill(cell.querySelector('.apill'), n);
  const pj = cell.querySelector('.proj'), ph = projHtml(n);
  if (pj.dataset.h !== ph) { pj.dataset.h = ph; pj.innerHTML = ph; }
  fitProj(cell);
  const mt = cell.querySelector('.mt'), mh = headMetaHtml(n);
  if (mt.dataset.h !== mh) { mt.dataset.h = mh; mt.innerHTML = mh; }
  const rd = cell.querySelector('.rd');
  rd.textContent = state.reader ? '>_' : 'Aa';
  // QF-12: lock button reflects state.lockedSessions. Icon flips between lock / unlock;
  // the .on class drives the accent colour and aria-pressed drives screen readers.
  const lk = cell.querySelector('.lk');
  const locked = state.lockedSessions.includes(n);
  lk.classList.toggle('on', locked);
  lk.setAttribute('aria-pressed', locked ? 'true' : 'false');
  lk.setAttribute('aria-label', locked ? 'Unlock card' : 'Lock card');
  lk.title = locked ? 'Unlock this card' : 'Lock this card in the grid so picking another session on the left never replaces it';
  lk.innerHTML = icon(locked ? 'unlock' : 'lock', 14);
  if (!inCard && n === state.active) {
    // move arrows: only the directions this card can still go
    const i = state.sessions.findIndex((x) => x.name === n), N = state.sessions.length, cols = gridCols();
    const ok = { left: i % cols > 0, right: i % cols < cols - 1 && i < N - 1, up: i - cols >= 0, down: i + cols <= N - 1 };
    for (const b of cell.querySelectorAll('.mv button')) b.classList.toggle('na', !ok[b.dataset.dir]);
    cell.querySelector('.mv').classList.toggle('na', !Object.values(ok).some(Boolean));
  }
  if (inCard && readerOn(n)) syncReader(cell, n);
}

// ---------- meta (repo / branch / ctx / activity) ----------
function locText(st) {
  if (!st.repo && !st.branch) return '';
  const b = st.branch ? `${st.branch}${st.dirty ? '*' : ''}` : (st.dirty ? '*' : '');
  return st.repo && b ? `${st.repo}/${b}` : (st.repo || b);
}
function ctxHtml(st) {
  const v = st.contextLeft;
  if (v == null || isNaN(v)) return '';
  const cls = v < 15 ? ' crit' : v < 30 ? ' warn' : '';
  return `<span class="ctx${cls}">ctx ${Math.round(v)}%</span>`;
}
// 🔒 chip: only for a session that holds a lease; amber while a pending deploy waits on it. Tap -> Platforms at that resource.
function leaseChipHtml(st, cls) {
  const c = chipModel(st.lease);
  if (!c) return '';
  return `<button class="${cls} lease${c.blocks ? ' blocks' : ''}" data-plat="${escapeHtml(c.env + '|' + c.resource)}" title="Open Platforms">${escapeHtml(c.text)}</button>`;
}
function headMetaHtml(n) {
  const st = state.status[n] || {};
  const parts = [];
  const lc = leaseChipHtml(st, 'lease-chip');
  if (lc) parts.push(lc);
  const c = ctxHtml(st);
  if (c) parts.push(c);
  if (st.handoffs?.length) {
    for (const h of st.handoffs) {
      const overdue = h.state === 'overdue';
      const hm = h.due ? new Date(h.due).toTimeString().slice(0, 5) : '';
      const other = h.from === n ? h.to : h.from;
      const title = `hand-off: ${h.resource} ${h.from} -> ${h.to}${hm ? ` by ${hm}` : ''}`;
      parts.push(`<span class="chip-m hand${overdue ? ' late' : ''}" title="${escapeHtml(title)}">\u21c4 ${escapeHtml(h.resource)} \u2192 ${escapeHtml(other)}${hm ? ` ${escapeHtml(hm)}` : ''}</span>`);
    }
  }
  // owner 2026-10-31: no live activity text ("Running 26s · ...") in the header; the card body shows it
  return parts.join('<span class="sep"> \u00b7 </span>');
}
// A grid of several cards (owner 2026-11-22): the session name is the most important part of the header. The project / branch chip shows only
// when both fit in full: if the name or the chip would be cut (…), the chip is hidden. Measured on every sync (each tick and on resize).
function fitProj(cell) {
  const multi = cell.parentElement === els.gridPane && !els.gridPane.classList.contains('size-1');
  const name = cell.querySelector('.h .name'), pj = cell.querySelector('.h .proj');
  cell.classList.remove('proj-off', ...HEAD_STEPS);
  fitHead(cell);
  if (!multi || !name || !pj || !pj.innerHTML) return;
  const cut = (e) => e.scrollWidth > e.clientWidth + 1;
  if (cut(name) || cut(pj) || [...pj.children].some(cut)) cell.classList.add('proj-off');
}
window.addEventListener('resize', () => { for (const c of els.gridPane.children) fitProj(c); });
// The single card on a computer: when its header runs short, drop the model, then the project chip, then the age, so the
// session name stays readable and no button leaves the card.
const HEAD_STEPS = ['hd-1', 'hd-2', 'hd-3'];
function fitHead(cell) {
  const h = cell.querySelector('.h'), name = h?.querySelector('.name');
  if (!name || cell.parentElement !== els.cardPane || window.innerWidth <= 720) return;
  const short = () => name.scrollWidth > name.clientWidth + 1
    || [...h.querySelectorAll('button')].some((b) => b.offsetWidth && b.getBoundingClientRect().right > h.getBoundingClientRect().right + 1);
  for (const step of HEAD_STEPS) { if (!short()) return; cell.classList.add(step); }
}
new ResizeObserver(() => { for (const c of els.cardPane.querySelectorAll('.cell')) fitProj(c); }).observe(els.cardPane);   // the side panel changes the width without a window resize
// Centre label of a card header: project · branch · worktree.
function projHtml(n) {
  const st = state.status[n] || {};
  const raw = st.project || st.repo;
  if (!raw) return '';
  const project = projectName(raw);
  const gh = st.github ? '<svg class="gh" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>' : '';
  const br = st.branch ? `<span class="br">${icon('git-branch', 11)} ${escapeHtml(st.branch)}${st.dirty ? '<b class="dirty">*</b>' : ''}</span>` : '';
  const wt = st.worktree ? `<span class="wt" title="git worktree">${icon('git-fork', 11)} ${escapeHtml(st.worktree)}</span>` : '';
  return `${gh}<b class="pj">${escapeHtml(project)}</b>${br}${wt}`;
}
function rowChipsHtml(n) {
  const st = state.status[n] || {};
  const chips = [];
  const loc = locText(st);
  if (loc) chips.push(`<span class="chip-m">${escapeHtml(loc)}</span>`);
  const c = ctxHtml(st);
  if (c) chips.push(c.replace('class="ctx', 'class="chip-m ctx'));
  const mm = st.minimax;
  if (mm && mm.calls) chips.push(`<span class="chip-m${mm.pollLoop ? ' late' : ''}" title="MiniMax model calls this 5h window (${mm.share}% of all sessions)${mm.top ? ', top consumer' : ''}">${mm.calls} calls${mm.pollLoop ? ' &middot; possible poll loop' : ''}</span>`);
  return chips.join('');
}

// Who typed each prompt (owner 2026-11-22): the AI side's recent prompts per session (GET /api/senders), refreshed every 15 s at most.
// The reader and the terminal show the owner's own prompts in blue and the AI side's in gray (prompt-sig.js).
state.senders = new Map();   // session -> { ai, at, busy }
function sendersOf(n) {
  let c = state.senders.get(n);
  if (!c) { c = { ai: [], at: 0, busy: false }; state.senders.set(n, c); }
  if (!c.busy && Date.now() - c.at > 15000) {
    c.busy = true;
    fetch(`/api/senders/${encodeURIComponent(n)}`).then(jsonOrNull).then((d) => { if (d && Array.isArray(d.ai)) c.ai = d.ai; })
      .catch(() => {}).finally(() => { c.busy = false; c.at = Date.now(); });
  }
  return c.ai;
}
// ---------- reader (rendered last reply) ----------
const LS_READER = 'ghosty.reader';
state.reader = false;
function readerOn(n) { return state.reader || state.scrollRd.has(n) || isElsewhere(n); }   // a Mac or cloud session has no terminal: its card is always the reader
state.replies = new Map();     // session -> { hash, at, text, failed, busy }
function toggleReader() {
  // while a card shows its conversation for a smooth scroll, the button pins that view (reader on); otherwise it flips as always
  const pinned = state.active && state.scrollRd.has(state.active);
  state.scrollRd.clear();
  state.reader = pinned ? true : !state.reader;
  lsSet(LS_READER, state.reader ? '1' : '0');
  for (const c of els.cardPane.children) syncCell(c);
  const a = state.active;
  if (a) { relayoutTerm(a); setTimeout(() => relayoutTerm(a), 60); }
}
// "earlier conversation": the whole captured history (prompts, replies, tool names) instead of just the last reply
// The first load is the newest part only (owner 2026-11-23: a 205 KB conversation took 10+ s to open over a relayed link): the older text
// comes when the reader is scrolled near its top or "older conversation" is pressed (loadOlderConversation). A fullscreen session scrolls locally on
// the whole conversation and a "more" press asks for all of it, so those load everything. Refreshes keep the mode they started in.
const TAIL_CHARS = 40000;
// A request over a relayed link can stall for good (lost packets, no error): without a deadline `busy` stays set, the reader says "no reply yet"
// and never asks again (owner 2026-11-23). The answer is dropped after `ms` and counts as a failure, so the next tick retries.
function getJson(url, ms, signal = null) {
  const ac = new AbortController(), timer = setTimeout(() => ac.abort(), ms);
  return fetch(url, { signal: signal ? AbortSignal.any([signal, ac.signal]) : ac.signal }).then(okJson).finally(() => clearTimeout(timer));
}
function loadTranscript(n, c, opts) {
  const tail = opts?.full ? false : c.full == null ? !(c.wantFull || state.terms.get(n)?.alt) : !!c.fullPartial;
  if (c.olderP && c.fullPartial && !opts?.full) return Promise.resolve(false);   // a tail answering first would throw away the older text on its way
  const seq = c.tseq = (c.tseq || 0) + 1;   // answers apply in the order asked: a tail refresh still on its way must not replace the older text that was loaded after it
  const q = new URLSearchParams(tail ? { max: TAIL_CHARS } : {});
  if (c.full != null && c.fullHash && !!c.fullPartial === tail) q.set('since', c.fullHash);   // nothing new: the answer is a few bytes
  return getJson(`/api/transcript/${encodeURIComponent(n)}${q.size ? `?${q}` : ''}`, 30000)
    .then((d) => { if (seq < (c.tseqDone || 0)) return true; c.tseqDone = seq; if (d.unchanged) { c.fullAt = Date.now(); c.fullPane = state.terms.get(n)?.lastPane; return true; } c.fullHash = d.hash || ''; c.full = d.text || ''; c.fullSource = d.source || ''; c.fullPartial = !!d.partial; c.fullAt = Date.now(); c.fullPane = state.terms.get(n)?.lastPane; return true; }).catch(() => false);   // true once loaded: the automatic load re-arms on false (autoFullDone)
}
// the rest of the conversation, prepended; the reader keeps showing what it showed (scroll position held at the old top)
async function loadOlderConversation(n) {
  const c = state.replies.get(n);
  if (!c || !c.fullPartial) return;
  if (c.olderP) return c.olderP;   // one request; whoever asks meanwhile (a prompt jump) waits for it
  c.wantFull = true;
  const cell = cardCell(n), el = cell?.querySelector('.reader');
  const h0 = el ? el.scrollHeight : 0, t0 = el ? el.scrollTop : 0;
  c.olderP = (async () => {
    await loadTranscript(n, c, { full: true });
    if (c.fullPartial) return;   // the request failed: stay on the tail, try again on the next scroll
    if (el && cell.isConnected) { paintReader(cell, n, { keepTop: true }); el.scrollTop = t0 + (el.scrollHeight - h0); }   // keepTop swaps the text at once (a plain paint defers while the reader is not at the bottom)
  })().finally(() => { c.olderP = null; });
  return c.olderP;
}
// the reader card on screen for a session, or null (another tab, another card, terminal view)
function visibleReader(n) {
  const cell = els.cardPane.querySelector(`[data-session="${cssEscape(n)}"]`);
  return cell && readerOn(n) && cell.querySelector('.reader')?.getClientRects().length ? cell : null;
}
function repaintReader(n) { const cell = els.cardPane.querySelector(`[data-session="${cssEscape(n)}"]`); if (cell) paintReader(cell, n); }
// The conversation again, then a repaint. One at a time per session.
function refreshTranscript(n) {
  const c = state.replies.get(n);
  if (!c || c.full == null) return Promise.resolve();
  if (c.fullBusy) return c.fullBusy === true ? Promise.resolve() : c.fullBusy;
  const before = c.full;
  const p = loadTranscript(n, c).finally(() => { c.fullBusy = false; c.fullAt = Date.now(); if (c.full !== before) repaintReader(n); });
  c.fullBusy = p;
  return p;
}
// New terminal text on a visible reader: its conversation follows at once (owner 2026-11-29), not on a 5 s timer.
const liveReader = createLiveSync((n) => {
  if (!visibleReader(n)) return null;
  if (stateOf(n) === 'waiting') repaintReader(n);   // the open box changes while the session file does not
  return refreshTranscript(n);
});
// The reply (and the owner's summary) of one session, when the one held is stale.
function refreshReply(n) {
  const st = state.status[n] || {};
  const hash = st.replyHash ?? '';
  let c = state.replies.get(n);
  const now = Date.now();
  const stale = !c || (c.failed ? now - c.at > 3000 : (c.hash !== hash || (hash === '' && now - c.at > 5000)));
  if (!stale || c?.busy) return Promise.resolve();
  c = c || { hash: null, at: 0, text: '' };
  c.busy = true; state.replies.set(n, c);
  return getJson(`/api/reply/${encodeURIComponent(n)}`, 8000)
    .then((d) => {
      // keep the last good reply when the server has none right now (tool line is last)
      if (d.reply) c.text = String(d.reply);
      if ('summary' in d) { c.summary = Array.isArray(d.summary) ? d.summary : null; c.status = d.status || null; }   // docs/READER-SUMMARY.md: the play button reads these
      const prevHash = c.hash;
      c.failed = false; c.hash = hash;
      if (c.full != null && hash !== prevHash) return loadTranscript(n, c);
    })
    .catch(() => { c.failed = true; })
    .finally(() => { c.busy = false; c.at = Date.now(); repaintReader(n); });
}
// Every other session's reader is loaded ahead of the click, one at a time, while the reader view is on and the tab is looked at.
const warmed = new Map();   // session -> { at, hash, failed }
let warming = false;
async function warmReaders() {
  if (warming || !state.reader || document.hidden || navigator.connection?.saveData) return;
  const n = nextWarm(state.status, warmed, { skip: (x) => !!visibleReader(x) });
  if (!n) return;
  warming = true;
  const w = { at: Date.now(), hash: state.status[n]?.replyHash ?? '', failed: false };
  try {
    await refreshReply(n);
    const c = state.replies.get(n);
    if (!c || c.failed) w.failed = true;
    else if (!n.startsWith('mac:') && agentOf(n) === 'claude' || c.full != null) {   // the sessions whose reader shows the conversation
      if (c.full != null) await refreshTranscript(n);
      else if (await loadTranscript(n, c)) c.autoFull = true;
      else w.failed = true;
    }
  } catch { w.failed = true; }
  finally { warmed.set(n, w); warming = false; setTimeout(warmReaders, 50); }
}
function syncReader(cell, n) {
  // The whole conversation is shown: a safety net for what no new terminal text announces (a dropped socket, a Mac session).
  { const c0 = state.replies.get(n);
    if (c0 && c0.full != null && Date.now() - (c0.fullAt || 0) > 5000) refreshTranscript(n); }
  refreshReply(n);
  paintReader(cell, n);
}
// "last reply only" / "earlier conversation" / "older conversation": from the reader's own button and from the one under the composer
async function switchReaderMode(n, act) {
  const cc = state.replies.get(n), cell = cardCell(n), el = cell?.querySelector('.reader');
  if (!cc || !el) return;
  if (act === 'older') { await loadOlderConversation(n); return; }
  if (act === 'more') { cc.wantFull = true; await loadTranscript(n, cc); } else { cc.full = null; cc.wantFull = false; cc.fullPartial = false; cc.tseqDone = (cc.tseq || 0) + 1; }   // answers still on their way are dropped
  el.dataset.h = '';
  el.dataset.pending = '';
  el._busyUntil = 0; el.scrollTop = el.scrollHeight;   // a paint is deferred while the reader is scrolled up: from the bottom it rebuilds at once
  paintReader(cell, n);
  el.scrollTop = act === 'more' ? el.scrollHeight : 0;
  syncDockModel(n);
}
// A tap in a cloud session's prompt (cloud-prompt.js): pick an answer, or send allow / deny (POST /api/cloud-answer, owner only).
state.cloudPicks = new Map();   // requestId -> { question: [labels] }, picked and not sent yet
async function cloudPromptClick(cell, n, a) {
  const req = a.dataset.req, p = (state.status[n]?.cloud?.pending || []).find((x) => x.requestId === req);
  if (!p || a.disabled) return;
  if (a.dataset.cpa === 'pick') {
    const q = p.questions?.[Number(a.dataset.q)];
    if (!q) return;
    const picked = { ...(state.cloudPicks.get(req) || {}) }, label = a.dataset.label, cur = picked[q.question] || [];
    picked[q.question] = q.multi ? (cur.includes(label) ? cur.filter((l) => l !== label) : [...cur, label]) : [label];
    state.cloudPicks.set(req, picked);
    const one = p.questions.length === 1 && !q.multi;
    if (!one) { paintReader(cell, n); return; }
  }
  const behavior = a.dataset.cpa === 'deny' ? 'deny' : 'allow';
  if (behavior === 'allow' && p.questions && !picksComplete(p, state.cloudPicks.get(req))) return;
  cell.querySelectorAll(`.cpa[data-req="${CSS.escape(req)}"] button`).forEach((b) => { b.disabled = true; });
  const body = { requestId: req, behavior, ...(behavior === 'allow' && p.questions ? { answers: answersOf(p, state.cloudPicks.get(req)) } : {}) };
  try {
    await postJson(`/api/cloud-answer/${encodeURIComponent(n)}`, body);
    state.cloudPicks.delete(req);
    const st = state.status[n];
    if (st?.cloud) st.cloud.pending = st.cloud.pending.filter((x) => x.requestId !== req);   // gone now; the next status shows what the session does
    toast(behavior === 'deny' ? 'denied' : p.questions ? 'answer sent' : 'allowed');
  } catch (err) { toast(`not sent: ${err.message}`, 4000); }
  paintReader(cell, n);
}
// A tap on a choice of the terminal's open menu: the server walks the cursor there and confirms (menu-choice.js).
async function chooseClick(cell, n, b) {
  const all = cell.querySelectorAll('.rdq [data-choose]');
  all.forEach((x) => { x.disabled = true; });
  try {
    await postChoose(n, { index: Number(b.dataset.choose), label: b.dataset.label, ask: b.dataset.ask });
  } catch (err) { toast(`not sent: ${err.message}`, 4000); }
  all.forEach((x) => { x.disabled = false; });
}
// A reader menu (copy or play) is open: repaint after it closes.
const MENU_OPEN = '.rd-copy-trigger[aria-expanded="true"], .ac-play[aria-expanded="true"]';
function paintReader(cell, n, opts = {}) {
  const c = state.replies.get(n);
  const el = cell.querySelector('.reader');
  const copyFocus = document.activeElement?.matches('.rd-copy-trigger') && el.contains(document.activeElement);
  let text = c ? c.text : '';
  // A fullscreen (alternate-screen) session has no scrollback: load its whole conversation once, so the reader scrolls locally, with no request per step.
  // A non-fullscreen Claude session too (owner 2026-11-22): its last reply alone, cut from the wrapped pane, read differently from a fullscreen one.
  if (autoFullDue(c) && (state.terms.get(n)?.alt || agentOf(n) === 'claude')) {
    c.autoFull = true;
    loadTranscript(n, c).then((ok) => { autoFullDone(c, ok); if (!ok) return; el.dataset.h = ''; el.dataset.pending = ''; paintReader(cell, n); el.scrollTop = el.scrollHeight; });
  }
  const full = c && c.full != null;
  if (n === state.active) syncDockModel(n);
  if (full && c.full) text = c.full;   // before the prompt below is added: the conversation must not replace it
  let boxHtml = '';
  const cloudAsk = isCloud(n) && stateOf(n) === 'waiting' ? state.status[n]?.cloud?.pending || [] : [];
  if (cloudAsk.length) boxHtml = cloudPromptHtml(cloudAsk, state.cloudPicks);   // no terminal: the card draws and answers the prompt (cloud-prompt.js)
  else if (stateOf(n) === 'waiting') {
    // What is being asked is only on the terminal: add the open box, drawn as the terminal draws it (reader-prompt.js). The last reply
    // alone, with no box found, gets the last lines of the screen; the whole conversation already ends with them.
    const pane = stripAnsi(state.paneText.get(n) || '');
    const box = promptBoxOf(pane);
    const tail = box || (full ? '' : pane.split('\n')
      .map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim() && !RULE_RE.test(l)).slice(-24).join('\n'));
    if (box) {
      // a pane text (no conversation file) already holds the box: replace that flat copy rather than show it twice
      const cut = cutPromptBox(text, box);
      if (cut) { text = cut.text; boxHtml = promptBoxHtml(cut.box, box); } else boxHtml = promptBoxHtml(box);
    } else if (tail && !text.includes(tail)) text = `${text}\n\n\`\`\`\n${tail.replace(/```/g, "'''")}\n\`\`\``;
  }
  // The reply on screen that the session file does not hold yet (reader-live.js; working only, the box above is waiting only): the reader shows it with the terminal, not 1-3 s later.
  if (text && stateOf(n) === 'working') { const live = liveTailOf(stripAnsi(state.paneText.get(n) || ''), text); if (live) text = `${text}\n\n${live}`; }
  if (!state.toolOpen.has(n)) state.toolOpen.set(n, new Set());
  const body = text && text.trim() ? withFileLinks(renderReply(text, sendersOf(n), state.toolOpen.get(n), n), n) : boxHtml ? '' : '<div class="rd-empty">' + (!c || c.busy || c.failed ? (c && c.failed ? 'could not load \u2014 retrying\u2026' : 'loading\u2026') : 'no reply yet \u2014 tap &gt;_ for terminal') + '</div>';
  // The clipboard menu selects reply, full transcript or summary independently of the current reader mode.
  const audioText = String(text || '').trim();
  // The play button asks what to read, like the clipboard: reply, full session or summary (owner 2026-12-30). Never the STATUS line.
  const actions = audioText
    ? `<div class="rd-actions">${readerCopyButtonHtml(n)}${audioChipHtml({ session: n, label: 'Read aloud' })}</div>`
    : '';
  const more = full && c.fullPartial ? '<button class="rd-more" data-act="older">\u2191 older conversation</button>' : '';
  // No "last reply only" at the top of the reader (owner 2026-11-30, phones; desktop already hid it): that switch is under the composer.
  const top = full ? '' : '<button class="rd-more" data-act="more">\u2191 earlier conversation</button>';
  const html = `${top}${more}${body}${boxHtml}${actions}`;
  // The freshest payload wins: when a previous paint was deferred because the
  // user is mid-scroll, dataset.pending carries the latest html and the pending
  // is what we want to keep around (and what we'd paint if the user next lands
  // at the bottom). Use it as the effective payload so a later paint-with-the-
  // same-fresh-html isn't treated as a no-op.
  const effective = el.dataset.pending || html;
  if (el.dataset.h === effective && !el.dataset.pending) return;
  if (el.querySelector(MENU_OPEN)) { el.dataset.pending = html; return; }
  if (opts.keepTop && el.dataset.h !== undefined) {   // smooth scroll: newer text swapped in under the reader's position (it is added at the end)
    const top = el.scrollTop;
    const restoreAudio = keepAudioChip(el);
    el.dataset.pending = ''; el.dataset.h = html; el.innerHTML = html;
    wireAudioChips(el);
    restoreAudio();
    if (copyFocus) el.querySelector('.rd-copy-trigger')?.focus({ preventScroll: true });
    el.scrollTop = top;
    schedulePin(cell);
    return;
  }
  if (!el._wired) {
    el._wired = true;
    // a tool group opened or closed: remember it, so the next repaint keeps it (toggle does not bubble: capture)
    el.addEventListener('toggle', (e) => {
      const d = e.target; if (!d.matches?.('details.rd-tools, details.rd-fold')) return;
      const set = state.toolOpen.get(n) || new Set(); state.toolOpen.set(n, set);
      const k = d.dataset.k; if (d.open) set.add(k); else set.delete(k);
    }, true);
    el.addEventListener('click', async (e) => {
      const a = e.target.closest('[data-cpa]');
      if (a) { e.stopPropagation(); await cloudPromptClick(cell, n, a); return; }
      const o = e.target.closest('[data-choose]');
      if (o) { e.stopPropagation(); await chooseClick(cell, n, o); return; }
      const b = e.target.closest('.rd-more');
      if (!b) return;
      e.stopPropagation();
      await switchReaderMode(n, b.dataset.act);
    });
    const busy = () => { el._busyUntil = Date.now() + 1200; };
    // Chat 1792615055496-11750f: when the user was mid-scroll, the reader was
    // still rebuilding on every new reply fetch, flashing the prose under their
    // thumb. paintReader now defers those rebuilds; the scroll handler below
    // drains the deferred update the moment they reach the bottom again.
    const flushPending = () => {
      if (!el.dataset.pending || el.querySelector(MENU_OPEN)) return;
      const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      if (!atBottom) return;
      const copyFocus = document.activeElement?.matches('.rd-copy-trigger') && el.contains(document.activeElement);
      const target = el.dataset.pending; el.dataset.pending = '';
      el.dataset.h = target;
      const restoreAudio = keepAudioChip(el);
      el.innerHTML = target;
      wireAudioChips(el);   // every rebuild makes new chip elements: wire them each time (idempotent per chip)
      restoreAudio();
      if (copyFocus) el.querySelector('.rd-copy-trigger')?.focus({ preventScroll: true });
      el.scrollTop = el.scrollHeight;
    };
    for (const ev of ['touchstart', 'touchmove', 'wheel', 'scroll']) el.addEventListener(ev, (e) => {
      // A scroll that ends at the bottom (the reader's own jump after a repaint) is no reading position to protect: marking it busy held the
      // next live repaint back 1.2 s (owner 2026-11-29: reader behind the terminal).
      if (e.type !== 'scroll' || el.scrollHeight - el.scrollTop - el.clientHeight >= 24) busy();
      if (e.type === 'scroll') { flushPending(); schedulePin(cell); if (el.scrollTop < 300 && state.replies.get(n)?.fullPartial) loadOlderConversation(n); }
    }, { passive: true });
  }
  const decision = decideReaderPaint({
    scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight,
    isFirst: el.dataset.h === undefined, htmlChanged: effective !== el.dataset.h,
    busyUntil: el._busyUntil,
  });
  if (decision.action === 'skip') return;
  if (decision.action === 'defer' && decision.until != null) {
    // mid-touch: existing retry so we don't swap under a finger
    clearTimeout(el._retry);
    el._retry = setTimeout(() => paintReader(cell, n), decision.until - Date.now() + 50);
    return;
  }
  if (decision.action === 'defer') {
    // user is reading away from the bottom: stash the freshest html and bail.
    // The scroll handler above will apply it the next time they land at the
    // bottom, so the prose they're reading stays put.
    el.dataset.pending = effective;
    return;
  }
  // action === 'rebuild'
  el.dataset.pending = '';
  el.dataset.h = effective;
  const restoreAudio = keepAudioChip(el);
  el.innerHTML = effective;
  // Wire the freshly-painted audio chip on EVERY rebuild: innerHTML makes new chip elements, and a chip first painted after a "no reply
  // yet" paint was never wired, so play did nothing (2026-11-28, headless check of the deployed reader). Idempotent per chip (data-wired).
  wireAudioChips(el);
  restoreAudio();
  if (copyFocus) el.querySelector('.rd-copy-trigger')?.focus({ preventScroll: true });
  // newest content is at the bottom: jump there after each rebuild (the user
  // is at the bottom when we got here, see decideReaderPaint)
  el.scrollTop = el.scrollHeight;
  schedulePin(cell);
}
function inlineMd(t) {
  return escapeHtml(t)
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
}
// Box-drawn tables (┌─┬─┐ │ a │ b │ ├─┼─┤ └─┘) -> HTML. A narrow tmux pane splits rows across lines, so
// fragments that don't start with a box character are glued onto the previous line first.
function boxTable(block) {
  const logical = [];
  for (const l of block) {
    const t = l.trim();
    if (!t) continue;
    if (/^[\u250c\u251c\u2514\u2502]/.test(t) || !logical.length) logical.push(t);
    else logical[logical.length - 1] += (/^[\u2500\u252c\u2534\u253c\u2510\u2518\u2524]/.test(t) ? '' : ' ') + t;
  }
  const rows = [];
  let cur = null;
  for (const t of logical) {
    if (/^[\u250c\u251c\u2514]/.test(t)) { if (cur) { rows.push(cur); cur = null; } continue; }
    const cells = t.replace(/^\u2502|\u2502$/g, '').split('\u2502').map((c) => c.trim());
    if (!cur) cur = cells; else cells.forEach((c, i) => { if (c) cur[i] = ((cur[i] || '') + ' ' + c).trim(); });
  }
  if (cur) rows.push(cur);
  if (!rows.length) return '';
  const [head, ...body] = rows;
  return `<div class="mdt"><table><thead><tr>${head.map((c) => `<th>${inlineMd(c)}</th>`).join('')}</tr></thead><tbody>${
    body.map((r) => `<tr>${r.map((c) => `<td>${inlineMd(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
// A Markdown pipe table (the session file's text, owner 2026-11-22: the reader showed it as raw `| a | b |` lines): header row, a `|---|` rule,
// body rows. Same markup as boxTable. -> { html, end } (end = index of the last table line) or null.
const PIPE_ROW = /^\s*\|.*\|\s*$/, PIPE_RULE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;
function pipeTable(lines, i) {
  if (!PIPE_ROW.test(lines[i] || '') || !PIPE_RULE.test(lines[i + 1] || '')) return null;
  const cells = (l) => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
  const head = cells(lines[i]);
  let k = i + 2;
  const body = [];
  while (k < lines.length && PIPE_ROW.test(lines[k])) body.push(cells(lines[k++]));
  return { end: k - 1, html: `<div class="mdt"><table><thead><tr>${head.map((c) => `<th>${inlineMd(c)}</th>`).join('')}</tr></thead><tbody>${
    body.map((r) => `<tr>${r.map((c) => `<td>${inlineMd(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` };
}
// Tool calls in the conversation (conversation.js writes one `Tool arg` line each): consecutive ones are one collapsed group (owner 2026-11-22),
// "▸ 5 commands · Bash ×3, Read, Write"; a click opens it. The open groups are kept per session (state.toolOpen), keyed by their first line,
// so a repaint while the agent works does not close them.
state.toolOpen = new Map();   // session -> Set(first line of an open group)
function toolGroupHtml(group, open) {
  const counts = new Map();
  for (const g of group) { const n = TOOL_LINE.exec(g)[1]; counts.set(n, (counts.get(n) || 0) + 1); }
  const what = [...counts].map(([n, c]) => (c > 1 ? `${n} \u00d7${c}` : n)).join(', ');
  const key = escapeHtml(group[0].slice(0, 200));
  return `<details class="rd-tools" data-k="${key}"${open ? ' open' : ''}><summary>${group.length} command${group.length === 1 ? '' : 's'} \u00b7 ${escapeHtml(what)}</summary><pre>${escapeHtml(group.map((g) => g.slice(1, -1)).join('\n'))}</pre></details>`;
}
// File paths open the file panel, including private copies of cloud shares. Mac files are not on codebox.
// Web links first, so a path inside a URL stays part of it.
const withFileLinks = (html, n) => { const h = linkUrls(html); return isElsewhere(n) && !isCloud(n) ? h : linkFilePaths(h, n); };
document.addEventListener('click', (e) => {
  const a = e.target.closest?.('a.rd-path');
  if (!a || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;   // ctrl / middle click: the link's new tab
  e.preventDefault(); e.stopPropagation();
  openFilePanel({ session: a.closest('[data-session]')?.dataset.session || new URL(a.href, location.href).searchParams.get('s') || '', path: a.dataset.p, line: Number(a.dataset.l) || 0, line2: Number(a.dataset.l2) || 0, base: a.dataset.b || '' });
}, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && filePanelOpen()) { e.preventDefault(); e.stopPropagation(); closeFilePanel(); } }, true);

function renderReply(text, ai = [], openTools = null, session = '') {
  if (!text || !text.trim()) return '<div class="rd-empty">No reply yet.</div>';
  const lines = String(text).replace(/\t/g, '    ').split('\n');
  const out = [];
  let para = [], code = null, fence = false;
  // a prompt the AI side typed keeps the gray block with its sender's label; the owner's own prompts are blue (.rq.me)
  const promptHtml = () => {
    const raw = para.raw || [], by = aiSenderOf(raw.join(' '), ai);
    if (!by) return `<div class="rq me">${para.join('<br>')}</div>`;
    const label = `AI · ${escapeHtml(senderLabel(by))}`;
    if (!foldsPrompt(raw)) return `<div class="rq ai"><span class="rq-by">${label}</span>${para.join('<br>')}</div>`;
    // a long AI prompt (context summary, manager brief): folded to its first line; opening it is remembered like a tool group
    const key = escapeHtml(raw.join(' ').slice(0, 200)), first = raw.find((x) => x.trim() && !/^\s*<\/?pasted_content\b[^>]*>\s*$/.test(x)) || '';
    return `<details class="rq ai rd-fold" data-k="${key}"${openTools?.has(raw.join(' ').slice(0, 200)) ? ' open' : ''}><summary><span class="rq-by">${label}</span><span class="rq-first">${inlineMd(first.length > 140 ? first.slice(0, 140) + '…' : first)}</span></summary>${para.join('<br>')}</details>`;
  };
  const rel = !!session && (!isElsewhere(session) || isCloud(session));   // cloud paths resolve in its private file copies
  const seen = new Set();   // a picture is shown once per reply, however often its path is named
  const flushPara = () => { if (para.length) { out.push(para.prompt ? promptHtml() : `<p>${para.join('<br>')}</p>`); if (para.media) out.push(mediaRowHtml(para.media, seen, rel ? session : '')); para = []; } };
  const noteMedia = (l) => { const m = mediaPathsIn(l, { relative: rel }); if (m.length) (para.media ||= []).push(...m); };
  const flushCode = () => { if (code) { out.push(codeBlockHtml(code.join('\n'))); code = null; } };
  // The turn's closing block (Summary / Verification / STATUS, docs/READER-SUMMARY.md) is framed and set apart from the prose above
  // (owner 2026-12-05: the summary / verification / STATUS section needed a readable separator). One frame per turn, from the
  // `Summary:` line to the STATUS line; a turn cut before its STATUS line closes at the end of the reply.
  let closing = false;
  // the transcript's last STATUS line: only that turn's ask gets the ledger's suggestions under it (an older turn's "should I do 1?"
  // names the items of its own round, not today's)
  let lastStatusAt = -1;
  for (let i = 0; i < lines.length; i++) if (closingKind(lines[i]) === 'status') lastStatusAt = i;
  const closeBlock = () => { if (!closing) return; flushPara(); out.push('</div>'); closing = false; };
  const openBlock = (head = '') => { if (closing) closeBlock(); else flushPara(); flushCode(); const at = goalStart(out); out.splice(at, 0, '<hr class="rd-sep"><div class="rd-close">'); out.push(head); closing = true; };
  const repeats = repeatedStatus(lines, (t) => !aiSenderOf(t, ai));
  for (let li = 0; li < lines.length; li++) {
    if (repeats.has(li)) { flushPara(); flushCode(); li = repeats.get(li) - 1; continue; }
    const raw = lines[li];
    const line = raw.replace(/\s+$/, '');
    if (!fence && /^\s*\u250c/.test(line)) {
      let k = li;
      while (k < lines.length && !/^\s*\u2514/.test(lines[k]) && k - li < 200) k++;
      const html = boxTable(lines.slice(li, k + 1));
      // an unfinished table (still being typed) falls through as plain lines
      if (html && k < lines.length) { flushPara(); flushCode(); out.push(html); li = k; continue; }
    }
    if (!fence) { const pt = pipeTable(lines, li); if (pt) { flushPara(); flushCode(); out.push(pt.html); li = pt.end; continue; } }
    if (!fence && MEDIA_LINE.test(line.trim())) {   // files the agent sent: one row of pictures / open links
      const paths = [];
      let k = li;
      for (; k < lines.length; k++) { const m = MEDIA_LINE.exec(lines[k].trim()); if (!m) break; paths.push(m[1]); }
      flushPara(); flushCode(); out.push(mediaRowHtml(paths, seen, rel ? session : '')); li = k - 1; continue;
    }
    if (!fence && TOOL_LINE.test(line.trim())) {
      const group = [];
      let k = li;
      for (; k < lines.length; k++) {
        const t = lines[k].trim();
        if (TOOL_LINE.test(t)) { group.push(t); continue; }
        if (!t) { let m = k + 1; while (m < lines.length && !lines[m].trim()) m++; if (m < lines.length && TOOL_LINE.test(lines[m].trim())) { k = m - 1; continue; } }
        break;
      }
      flushPara(); flushCode(); out.push(toolGroupHtml(group, !!openTools?.has(group[0].slice(0, 200)))); li = k - 1; continue;
    }
    if (/^\s*```/.test(line)) {
      if (fence) { fence = false; flushCode(); } else { flushPara(); flushCode(); fence = true; code = []; }
      continue;
    }
    if (fence) { code.push(line); continue; }
    if (/^ {4,}\S/.test(line)) { flushPara(); (code ||= []).push(line.slice(4)); continue; }
    if (code) { if (!line.trim()) { code.push(''); continue; } flushCode(); }
    if (!line.trim()) { flushPara(); continue; }
    // "> " lines are the owner's prompts (the conversation view): one highlighted block, like the prompt in the terminal
    if (/^> ?<\/?pasted_content\b[^>]*>\s*$/.test(line)) { if (!para.prompt) { flushPara(); para.prompt = true; para.raw = []; } continue; }   // the harness's paste wrapper is no part of the owner's words
    if (/^> ?/.test(line)) { if (closing) closeBlock(); if (!para.prompt) { flushPara(); para.prompt = true; para.raw = []; } para.raw.push(line.replace(/^> ?/, '')); para.push(inlineMd(line.replace(/^> ?/, ''))); noteMedia(line); continue; }
    if (para.prompt) flushPara();
    // the closing block's own markers (Summary / Verification / STATUS) get their frame and labels
    const kind = closingKind(line);
    if (kind === 'summary') {
      // a bare `Summary:` header, or the same label with the sentence after it (owner 2026-12-05: an inline summary must still open the
      // frame); text after the colon stays normal weight, like the STATUS line
      const rest = line.replace(/^\s*[⏺●•]\s+/, '').replace(/^[*_#\s]*summary[*_]*\s*:?[*_]*\s*/i, '');
      openBlock('<div class="rd-close-h">Summary</div>' + (rest ? `<div class="rd-close-sub">${inlineMd(rest)}</div>` : ''));
      continue;
    }
    if (kind === 'verification') {
      const rest = line.replace(/^\s*[⏺●•]\s+/, '').replace(/^[*_#\s]*verification[*_]*\s*:?[*_]*\s*/i, '');
      if (closing) flushPara(); else openBlock();
      out.push('<div class="rd-close-h">Verification</div>' + (rest ? `<div class="rd-close-sub">${inlineMd(rest)}</div>` : ''));
      continue;
    }
    if (kind === 'status' && closing) {
      // the STATUS line and its wrapped tail (a narrow pane) close the frame; only the STATUS label is bold (owner 2026-12-05)
      let t = line.replace(/^\s*[⏺●•]\s+/, '').trim(), k = li + 1;
      while (k < lines.length && /^\s{2,}\S/.test(lines[k]) && !closingKind(lines[k].trim())) { t += ' ' + lines[k].trim(); k++; }
      flushPara(); flushCode();
      const m = /^(\W*STATUS\s*:)\s*(.*)$/i.exec(t);
      // what "1" is, inside the same frame (owner 2026-12-05: "should I do 1?" must not send the owner scrolling up the discussion)
      const items = li === lastStatusAt && session ? askedItems(state.status?.[session], t) : [];
      const clip = (x) => (x.length > 300 ? `${x.slice(0, 299)}…` : x);
      const sug = items.length ? `<div class="rd-close-sug">${items.map((i) => `<div class="rd-sug"><span class="rd-sug-n">${i.n}.</span><span>${inlineMd(clip(i.text))}</span></div>`).join('')}</div>` : '';
      out.push(`<p class="rd-status"><b>${inlineMd((m ? m[1] : t).replace(/[*_]/g, ''))}</b>${m && m[2] ? ' ' + inlineMd(m[2]) : ''}</p>${sug}</div>`); closing = false; li = k - 1; continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) { if (closing) closeBlock(); flushPara(); out.push(`<div class="rh">${inlineMd(h[2])}</div>`); continue; }
    // tmux hard-wraps at the pane width (can be ~20 cols): glue wrapped lines back together,
    // but keep list items and table/box rows on their own line
    noteMedia(line);
    const item = /^\s*(?:[-*\u2022]|\d+[.)]) /.test(line);
    const boxy = /^\s*[\u2500-\u257f|]/.test(line) || (line.match(/[\u2500-\u257f]/g) || []).length > 2;
    if (para.length && !item && !boxy && !para.boxy) para[para.length - 1] += ' ' + inlineMd(line.trim());
    else { para.push(inlineMd(line.replace(/^(\s*)[-*] /, '$1\u2022 '))); para.boxy = boxy; }
  }
  flushPara(); flushCode();
  if (closing) out.push('</div>');
  return out.join('');
}

function renderInto(host, sessions) {
  // Reuse existing cells (and their mounted xterm) where possible.
  const existing = new Map([...host.children].map((c) => [c.dataset.session, c]));
  const want = sessions.map((s) => s.name);
  for (const [n, c] of existing) if (!want.includes(n)) c.remove();
  sessions.forEach((s, i) => {
    let cell = existing.get(s.name);
    if (!cell) {
      cell = buildCell(s);
      host.insertBefore(cell, host.children[i] || null);
      mountTerm(s.name, cell.querySelector('.b'));
    } else {
      const nm = cell.querySelector('.name');
      if (!nm.querySelector('input')) nm.textContent = displayName(s.name);
      if (host.children[i] !== cell) host.insertBefore(cell, host.children[i] || null);
      syncCell(cell);
    }
    connectSession(s.name);
  });
}

// A just-created session may not be in the (cached) list yet; don't jump to another card.
function pendingNew(name) {
  return !!name && state.pendingNew && state.pendingNew.name === name && Date.now() - state.pendingNew.at < 20000;
}
function syncMainFilterEmpty(hasSession) {
  $('#mainFilterEmpty').classList.toggle('hidden', hasSession || !state.sessions.length || !anyFilter());
}
function renderCard() {
  let active = state.sessions.find((s) => s.name === state.active);
  if (!active && pendingNew(state.active)) {
    syncMainFilterEmpty(true);
    renderInto(els.cardPane, []);
    els.cardPane.innerHTML = `<div class="empty">starting ${escapeHtml(displayName(state.active))}\u2026</div>`;
    return;
  }
  if (!active || (phoneView.matches && state.layout.hidden.includes(active.name))) {
    active = phoneView.matches ? visibleSessions()[0] : state.sessions[0];
  }
  if (active || state.sessions.length) state.active = active?.name ?? null;
  syncTitle();
  syncMainFilterEmpty(!!active);
  renderInto(els.cardPane, active ? [active] : []);
}
function renderGrid() {
  els.gridPane.className = `grid-pane size-${state.gridSize}`;
  const all = visibleSessions();
  syncMainFilterEmpty(all.length > 0);
  const limit = state.gridSize;
  // Keep the active session on screen when the grid is limited.
  let targets = all.slice(0, limit);
  // Once a tab swapped a card in, keep that arrangement (slot order) instead of snapping back.
  if (state.gridView) {
    const byName = new Map(all.map((s) => [s.name, s]));
    const kept = state.gridView.filter((n) => byName.has(n)).map((n) => byName.get(n));
    for (const s of all) if (kept.length < limit && !kept.includes(s)) kept.push(s);
    targets = kept.slice(0, limit);
  }
  const act = all.find((s) => s.name === state.active);
  if (act && !targets.includes(act) && limit > 0) targets = [...targets.slice(0, limit - 1), act];
  state.gridView = state.gridView ? targets.map((s) => s.name) : null;
  renderInto(els.gridPane, targets);
  syncSide();
}

// ---------- board (list view) ----------
// line 2 of a board row: what is it doing / what did it last say
function rowLast(n) {
  const st = state.status[n] || {};
  const s = stateOf(n);
  if (s === 'waiting' && st.waitReason) return st.waitReason;
  const mr = managerReasonOf(st);
  if (mr) return mr;
  if (s === 'working' && st.activity) return st.activity;
  if ((s === 'done' || s === 'waiting') && st.lastTurn?.line) return st.lastTurn.line;   // STATUS: verdict · elapsed · tokens · the agent's info
  return st.lastMessage || lastLine(state.paneText.get(n) || '') || ' ';
}
// The claim and the lane truth beside it (2026-12-03, suggestion 1). The note goes on every path: the turn record often has no
// STATUS line, so the card shows the session's last sentence — the very line that kept saying "waiting" after the request merged.
// They are two elements: the claim is cut with an ellipsis, the truth is not cut away with it.
function rowLastParts(n) {
  return claimAndNote(rowLast(n), state.status[n] || {});
}
function setRowLast(el, n) {
  const { claim, note } = rowLastParts(n);
  let c = el.querySelector('.claim'), l = el.querySelector('.lanote');
  if (!c) {
    c = document.createElement('span'); c.className = 'claim';
    l = document.createElement('span'); l.className = 'lanote';
    el.replaceChildren(c, l);
  }
  if (c.textContent !== claim) c.textContent = claim;
  if (l.textContent !== note) l.textContent = note;
}
function renderList() {
  if (renaming(els.listPane)) return;
  els.listPane.innerHTML = '';
  const rows = byUrgency(visibleSessions());
  if (!rows.length) {
    els.listPane.innerHTML = `<div class="empty">${state.sessions.length
      ? `No session matches the filter.<br><button class="clear-f">show all ${state.sessions.length}</button>`
      : 'No tmux sessions yet.<br>Start one from the sidebar, or run <code>tmux new -s name</code>.'}</div>`;
    const cf = els.listPane.querySelector('.clear-f');
    if (cf) cf.onclick = clearAllFilters;
    return;
  }
  for (const s of rows) {
    const row = document.createElement('div');
    row.className = 'row-item';
    row.dataset.session = s.name;
    row.innerHTML = `
      <div class="l1"><span class="pr"></span><span class="ag"></span><span class="name">${escapeHtml(displayName(s.name))}</span><button class="rn" aria-label="Rename session" title="Rename">${icon('pencil', 12)}</button><span class="lb"></span><span class="pp hidden">paused</span><span class="tok"></span><span class="stw"></span></div>
      <div class="last"></div>
      <div class="apill hidden"></div>
      <div class="meta"></div>`;
    setRowLast(row.querySelector('.last'), s.name);
    row.querySelector('.rn').onclick = (e) => { e.stopPropagation(); beginInlineRename(row.querySelector('.name'), s.name); };
    wireRow(row, s.name);
    els.listPane.appendChild(row);
    connectSession(s.name);
  }
  syncList();
  // Bring the focused row into view on first paint and when focus changes. On a
  // phone the list IS the home view; after a refresh the saved active session
  // would otherwise scroll back off-screen. (chat-raised 2026-10-09)
  if (state.active && state.listActiveSeen !== state.active) {
    state.listActiveSeen = state.active;
    const row = els.listPane.querySelector(`[data-session="${cssEscape(state.active)}"]`);
    if (row) {
      const lp = els.listPane.getBoundingClientRect();
      const rr = row.getBoundingClientRect();
      // 'nearest' on rows already visible avoids surprise jumps while the user
      // is reading; 'center' for off-screen rows gives context above and below
      // on a phone.
      const visible = rr.top >= lp.top && rr.bottom <= lp.bottom;
      row.scrollIntoView({ block: visible ? 'nearest' : 'center', behavior: 'auto' });
    }
  }
}
// tap = open card, long-press = select as send target without opening.
// swipe L/R = navigate prev/next in urgency order (QF-04).
function wireRow(row, name) {
  let timer = 0, sx = 0, sy = 0, fired = false;
  let tsx = 0, tsy = 0, swiped = false;
  const cancel = () => { clearTimeout(timer); timer = 0; };
  row.addEventListener('pointerdown', (e) => {
    fired = false; sx = e.clientX; sy = e.clientY; cancel();
    timer = setTimeout(() => {
      timer = 0; fired = true;
      focusSession(name);
      if (navigator.vibrate) navigator.vibrate(10);
      toast(`\u2192 ${displayName(name)}`, 1000);
    }, 450);
  });
  row.addEventListener('pointermove', (e) => { if (timer && Math.hypot(e.clientX - sx, e.clientY - sy) > 10) cancel(); });
  for (const t of ['pointerup', 'pointercancel', 'pointerleave']) row.addEventListener(t, cancel);
  // Swipe L/R: navigate prev/next in board order (chat-raised 2026-10-09:
  // "swipe left right on a focus card to see previous or next in list").
  // Same threshold (60 px) and vertical-tolerance (1.5×) as wireCardSwipe.
  row.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) { tsx = 0; tsy = 0; return; }
    tsx = e.touches[0].clientX;
    tsy = e.touches[0].clientY;
    swiped = false;
  }, { passive: true });
  row.addEventListener('touchend', (e) => {
    if (e.changedTouches.length !== 1 || !tsx) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - tsx, dy = t.clientY - tsy;
    tsx = 0; tsy = 0;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      swiped = true;
      // Focus the swiped row first so prev/next is relative to it, then move on.
      if (state.active !== name) focusSession(name);
      stepSession(dx < 0 ? 1 : -1);
    }
  }, { passive: true });
  row.addEventListener('contextmenu', (e) => e.preventDefault());
  row.addEventListener('click', () => {
    if (fired || swiped) { fired = false; swiped = false; return; }
    focusSession(name);
    // QF-03: ensure a list tap actually lands the user on the card. If the
    // focused row is somehow still in list mode (race, swipe-back, etc.) the
    // single tap should still open the card fullscreen.
    if (state.mode !== 'card') openCard(name);
  });
}
for (const ev of ['touchstart', 'touchmove', 'scroll']) els.listPane.addEventListener(ev, () => { els.listPane._busyUntil = Date.now() + 1500; }, { passive: true });
function syncList() {
  // Reorder only when urgency order changed; otherwise update text in place.
  const order = byUrgency(visibleSessions()).map((s) => s.name).join('|');
  const cur = [...els.listPane.querySelectorAll('.row-item')].map((r) => r.dataset.session).join('|');
  if (order !== cur && Date.now() < (els.listPane._busyUntil || 0)) {
    // moving or rebuilding rows under a finger cancels the touch scroll on phones: wait until it lifts
    clearTimeout(els.listPane._retry);
    els.listPane._retry = setTimeout(syncList, els.listPane._busyUntil - Date.now() + 50);
    return;
  }
  if (order !== cur) {
    const want = order ? order.split('|') : [], have = cur ? cur.split('|') : [];
    if (want.length && want.length === have.length && want.every((n) => have.includes(n))) {
      const rowsBy = new Map([...els.listPane.querySelectorAll('.row-item')].map((r) => [r.dataset.session, r]));
      want.forEach((n, i) => {
        const row = rowsBy.get(n);
        if (els.listPane.children[i] !== row) els.listPane.insertBefore(row, els.listPane.children[i] || null);
      });
    } else { renderList(); return; }
  } else if (!order && !els.listPane.querySelector('.empty')) { renderList(); return; }
  for (const row of els.listPane.querySelectorAll('.row-item')) {
    const n = row.dataset.session;
    const s = listStateOf(n);
    row.className = `row-item ${s}${n === state.active ? ' focus' : ''}`;
    const ag = agentBadgeHtml(n);
    const agEl = row.querySelector('.ag');
    if (agEl.dataset.h !== ag) { agEl.dataset.h = ag; agEl.innerHTML = ag; }   // dataset.h: tip.js's data-tip must not cause a rewrite (blinking tooltip)
    syncPrioPause(row, n);
    syncTokenChip(row.querySelector('.tok'), n);
    const stw = row.querySelector('.stw');
    const sk = s + '|' + deployWaitTip(n);
    if (stw.dataset.s !== sk) { stw.dataset.s = sk; stw.innerHTML = stateBadgeHtml(n); }
    else stw.querySelector('.st').textContent = badgeText(n);
    const lb = row.querySelector('.lb'), lh = leaseChipHtml(state.status[n] || {}, 'chip-m');
    if (lb.dataset.h !== lh) { lb.dataset.h = lh; lb.innerHTML = lh; }
    syncAutoPill(row.querySelector('.apill'), n);
    setRowLast(row.querySelector('.last'), n);
    const mh = rowChipsHtml(n), meta = row.querySelector('.meta');
    if (meta.dataset.h !== mh) { meta.dataset.h = mh; meta.innerHTML = mh; }
    meta.classList.toggle('hidden', !mh);
  }
}

// ---------- the single card's right panel (side-panel.js) ----------
var sidePanel = null;   // var: syncSide() may run before the mount below
// a prompt picked in the panel: the card shows its conversation there, loading the older part when needed
async function jumpToPromptIn(n, text, newerSame) {
  if (state.mode !== 'card') openCard(n);
  if (!readerOn(n)) toggleReader();
  const cell = cardCell(n), el = cell?.querySelector('.reader'), c = state.replies.get(n);
  if (!el || !c) { toast('the conversation is still loading'); return; }
  const find = () => { const q = [...el.querySelectorAll('.rq.me')], i = findPrompt(q.map((x) => x.textContent), text, newerSame); return i < 0 ? null : q[i]; };
  let target = find();
  if (!target && c.full == null) { await switchReaderMode(n, 'more'); target = find(); }
  if (!target && c.fullPartial) { await loadOlderConversation(n); target = find(); }
  if (!target) { toast(c.fullPartial || c.full == null ? 'the older conversation did not load, try again' : 'that prompt is older than the loaded conversation', 2600); return; }
  for (let d = target.closest('details'); d; d = d.parentElement?.closest('details')) d.open = true;
  el._busyUntil = Date.now() + 2500;   // no repaint under the jump
  el.scrollTo({ top: Math.max(0, target.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - 8) });
  target.classList.remove('rq-flash'); void target.offsetWidth; target.classList.add('rq-flash');
}
// "Open" on a Needs-you item (ask-place.js): the card's conversation at the question, not wherever it was scrolled to
async function openAtQuestion(n, qs) {
  const ask = oldestAsk(qs);
  openCard(n);
  if (state.active !== n) return;   // a locked card kept the focus
  if (!readerOn(n)) toggleReader();
  const wait = async (ok, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 150))) if (ok()) return true; return false; };
  if (!await wait(() => state.replies.get(n) && cardCell(n)?.querySelector('.reader'))) return;
  const c = state.replies.get(n);
  if (c.full == null) await switchReaderMode(n, 'more');
  if (!await wait(() => c.full != null)) return;
  await new Promise((r) => setTimeout(r, 400));   // the first load of a conversation ends by going to the bottom: after that
  if (state.active !== n || state.mode !== 'card') return;   // the owner moved on meanwhile
  const el = cardCell(n)?.querySelector('.reader');
  if (!el) return;
  paintReader(cardCell(n), n);
  const mine = () => [...el.querySelectorAll('.rq.me')];
  let target = null;
  if (ask) {
    const prompts = (await fetch(`/api/session-panel/${encodeURIComponent(n)}`).then(jsonOrNull).catch(() => null))?.prompts || [];
    const before = () => promptBlockBefore(prompts, mine().map((x) => x.textContent), ask.at);
    const mention = (after) => [...el.querySelectorAll('p, li, tr, h1, h2, h3, h4, .rq')].find((x) => !x.closest('.rd-tools') && (!after || after.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_FOLLOWING) && namesAsk(x.textContent, ask.id));
    let i = before();
    if ((i === null || (i < 0 && !mention())) && c.fullPartial) { await loadOlderConversation(n); i = before(); }
    const after = i >= 0 ? mine()[i] : null;
    target = mention(after) || after || [...el.querySelectorAll('.rq')].at(-1);
  } else target = [...el.querySelectorAll('.rq')].at(-1) || null;
  for (let d = target?.closest('details'); d; d = d.parentElement?.closest('details')) d.open = true;
  el._busyUntil = Date.now() + 2500;   // no repaint under the jump
  el.scrollTop = target ? Math.max(0, target.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - 60) : 0;
  if (target) { target.classList.remove('rq-flash'); void target.offsetWidth; target.classList.add('rq-flash'); }
}
function mountPanel() {
  sidePanel = mountSidePanel({
    main: els.main,
    target: () => ({ phone: phoneView.matches, width: innerWidth, mode: state.mode, active: state.active && state.sessions.some((s) => s.name === state.active) ? state.active : null,
      gridNames: [...els.gridPane.querySelectorAll(':scope > .cell')].map((c) => c.dataset.session), reading: state.reading, simple: state.simple }),
    onJump: jumpToPromptIn,
    asks: (session) => (state.ownerAsks || []).filter((q) => (q.session || '').replace(/^manager:/, '') === session),
    onAsk: (session, q) => openAtQuestion(session, [q]),
    onReply: (session) => openAtQuestion(session, []),   // the session's own question: show the reply that asked it
    openFile: (session, path) => openFilePanel({ session, path }),
    label: displayName,
  });
  sidePanel.sync();
}

// ---------- sync (status tick) ----------
function syncAll() {
  if (state.mode === 'card' && phoneView.matches && !state.active) renderCard();
  renderSummary();
  renderFilterBar();
  renderAttention();
  syncTabs();
  syncSide();
  for (const host of [els.cardPane, els.gridPane]) for (const c of host.querySelectorAll(':scope > .cell')) syncCell(c);
  if (state.mode === 'list') syncList();
  if (anyFilter() && state.mode === 'grid') renderGrid();
  syncDock();
}

// The single card's header: how long the session has been open, from its first open (shown on a computer only, style.css).
function paintAge(el, n) {
  if (!el) return;
  const at = (state.status[n] || {}).openedAt;
  const text = at ? fmtAge((Date.now() - at) / 1000) : '';
  if (el.textContent === text) return;
  el.textContent = text;
  el.title = at ? `open since ${new Date(at).toLocaleString()} (reopens included)` : '';
}

// Elapsed timers tick locally between server updates.
function tickClock() {
  for (const el of document.querySelectorAll('#cardPane .cell[data-session] .age')) paintAge(el, el.closest('.cell').dataset.session);
  for (const el of document.querySelectorAll('#deployBanner [data-since]')) el.textContent = fmtDur((Date.now() - Number(el.dataset.since)) / 1000);
  for (const el of document.querySelectorAll('.apill [data-at]')) el.textContent = autoLeft(Number(el.dataset.at));
  for (const el of document.querySelectorAll('.stw[data-s] .st')) {
    const host = el.closest('[data-session]');
    if (host) el.textContent = badgeText(host.dataset.session);
  }
}

// ---------- focus ----------
// title: "codebox" on the overview (grid / board), the session name only on a single card
function syncTitle() {
  if (state.mode === 'card' && state.active && phoneView.matches) {
    els.appTitle.textContent = displayName(state.active);
    els.appTitle.classList.remove('app-logo');
    return;
  }
  // the app's own icon (public/icon.svg, the one in the browser tab) is the logo: fixed at the top left,
  // with the name beside it when the topbar has room (resources collapsed); nothing when they are expanded
  els.appTitle.classList.add('app-logo');
  els.appTitle.innerHTML = '<img class="brand" src="/icon.svg?v=2" width="24" height="24" alt="mycodebox">'
    + (document.body.classList.contains('res-hidden') ? '<span class="brand-name">mycodebox</span>' : '');
}
function focusSession(name) {
  if (!name) return;
  // Locked cards keep their grid slot: picking a session that is not on screen takes the slot of the
  // selected card, or of the last unlocked one when the selected card is locked. A card already on
  // screen can always be selected or opened.
  const prev = state.active;
  if (prev && prev !== name) state.scrollRd.delete(prev);   // smooth scroll is for the card in hand: coming back to a card shows its live screen
  const cellOf = (n) => els.gridPane.querySelector(`[data-session="${cssEscape(n)}"]`);
  const locked = (n) => state.lockedSessions.includes(n);
  let slot = null;
  if (state.mode === 'grid' && !cellOf(name) && state.lockedSessions.length) {
    const shown = [...els.gridPane.children].map((c) => c.dataset.session);
    slot = prev && shown.includes(prev) && !locked(prev) ? prev : [...shown].reverse().find((n) => !locked(n));
    if (!slot) { toast('All cards in the grid are locked', 1600); return; }
  }
  state.active = name;
  lsSet('ghosty.active', name);   // a refresh comes back on the same focused card
  revealInSide(name, { filter: true });   // the focused session is always visible in the list
  // a session takes the screen, so the page over it (Integration, Leases, ...) closes (owner 2026-12-09: clicking a
  // session in the left list must not leave the dialog in front of the card it opened)
  closePage();
  // grid: a session that isn't on screen takes the slot of the selected card, not the last one
  if (state.mode === 'grid' && !cellOf(name) && (slot || (prev && prev !== name && cellOf(prev)))) {
    const at = slot || prev;
    state.gridView = [...els.gridPane.children].map((c) => (c.dataset.session === at ? name : c.dataset.session));
  }
  syncTitle();
  connectSession(name);
  if (state.mode === 'card') renderCard();
  liveReader.poke(name);   // the copy held is on screen at once; this brings it up to the terminal
  if (state.mode === 'grid' && !els.gridPane.querySelector(`[data-session="${cssEscape(name)}"]`)) renderGrid();
  const tab = els.tabs.querySelector(`[data-session="${cssEscape(name)}"]`);
  if (tab) tab.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  syncAll();
}

// Read full screen: hide the top bar, strips, tabs and the composer so the card fills the screen (and ask the browser for real fullscreen where it
// allows it). Card mode only; leaving card mode, or leaving browser fullscreen, ends it.
state.reading = false;
function setReading(on) {
  on = !!on && state.mode === 'card';
  if (state.reading === on) return;
  state.reading = on;
  queueMicrotask(() => sidePanel?.sync());
  document.body.classList.toggle('reading', on);
  try {
    if (on && !document.fullscreenElement && document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {});
    else if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  } catch { /* no fullscreen API: the in-page mode is enough */ }
  syncAll();
  const a = state.active;
  if (a) { relayoutTerm(a); setTimeout(() => relayoutTerm(a), 120); }
}
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && state.reading) setReading(false); });
function openCard(name) {
  closeBotCard();   // a session card replaces the bot card (TASK-280)
  focusSession(name);
  setMode('card');
}

// QF-12: lock / unlock a card so nav taps can't switch focus away. The click on the
// header's lock button is the only UI entry; focusSession() is the only guard, so every
// other way to switch focus (list row, tab, dock chip, grid card) goes through the same
// check and is blocked automatically. State is persisted so a soft reload remembers the
// pin; the locked name is dropped if the session disappears from the next status refresh.
function setLock(name) {
  const on = !state.lockedSessions.includes(name);
  state.lockedSessions = on ? [...state.lockedSessions, name] : state.lockedSessions.filter((x) => x !== name);
  lsSet(LS_LOCKED, JSON.stringify(state.lockedSessions));
  toast(on ? `${displayName(name)} locked in the grid` : `${displayName(name)} unlocked`);
  syncAll();
}

// ---------- mode switching ----------
function viewForScreen(mode, phone) {
  return phone && mode === 'grid' ? 'card' : mode;
}
function setMode(mode) {
  const phone = phoneView.matches;
  mode = viewForScreen(mode, phone);
  if (mode !== 'card') { state.prevMode = mode; if (state.reading) setReading(false); }
  state.mode = mode;
  if (!phone) lsSet(LS_MODE, mode);
  document.body.classList.toggle('phone-view', phone);
  els.main.classList.remove('view-card','view-grid','view-list');
  els.main.classList.add(`view-${mode}`);
  document.body.dataset.mode = mode;
  syncTitle();
  queueMicrotask(() => sidePanel?.sync());
  for (const b of $$('.mode-btn')) b.classList.toggle('on', b.dataset.mode === mode);
  // size buttons are always visible; highlighted only while the grid is shown
  for (const b of $$('.size-btn')) b.classList.toggle('on', Number(b.dataset.size) === 1 ? mode === 'card' : mode === 'grid' && Number(b.dataset.size) === state.gridSize);
  const backToBoard = phone && mode === 'card' && state.prevMode === 'list';
  els.backBtn.classList.toggle('hidden', !backToBoard);
  els.menuBtn.classList.toggle('hidden', backToBoard);
  // Leaving a view: free its cells so xterm instances are reparented, not duplicated.
  if (mode !== 'card') els.cardPane.innerHTML = '';
  if (mode !== 'grid') els.gridPane.innerHTML = '';
  if (mode !== 'list') els.listPane.innerHTML = '';
  if (mode === 'card') renderCard();
  if (mode === 'grid') renderGrid();
  if (mode === 'list') { syncMainFilterEmpty(true); renderList(); }
  syncAll();
}
phoneView.addEventListener('change', () => setMode(state.mode));

function setGridSize(n) {
  state.gridSize = n;
  lsSet(LS_GRID, String(n));
  for (const b of $$('.size-btn')) b.classList.toggle('on', Number(b.dataset.size) === 1 ? state.mode === 'card' : state.mode === 'grid' && Number(b.dataset.size) === n);
  if (state.mode === 'grid') { els.gridPane.innerHTML = ''; renderGrid(); }
}

// ---------- sidebar ----------
// Wide screens with a mouse: the session list is docked on the left (collapse / expand), not a drawer.
const dockMQ = window.matchMedia('(min-width: 1000px) and (hover: hover)');
state.sideDock = lsGet('ghosty.sideDock', '1') !== '0';
const docked = () => document.body.classList.contains('side-docked');
function applyDock() {
  const on = dockMQ.matches && state.sideDock;
  document.body.classList.toggle('side-docked', on);
  document.body.classList.toggle('side-dockable', dockMQ.matches);
  if (on) { state.side = false; els.side.classList.add('on'); document.querySelector('.side-back')?.classList.remove('on'); fetchLeases(); }
  else if (!state.side) els.side.classList.remove('on');
  els.side.inert = !els.side.classList.contains('on');
  setTimeout(() => { for (const n of state.terms.keys()) relayoutTerm(n); }, 220);
}
// drag the right edge of the docked list: 380px (the default) up to 580px, remembered per browser
const SIDE_MIN = 380, SIDE_MAX = 580;
const setSideW = (w) => document.documentElement.style.setProperty('--sidew', Math.max(SIDE_MIN, Math.min(SIDE_MAX, Math.round(w))) + 'px');
{
  const saved = Number(lsGet('ghosty.sideW', ''));
  if (saved) setSideW(saved);
  const h = document.createElement('div');
  h.id = 'sideResize';
  els.side.appendChild(h);
  h.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    h.setPointerCapture(e.pointerId);
    document.body.classList.add('side-resizing');
    const move = (ev) => setSideW(ev.clientX);
    const up = () => {
      h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up); h.removeEventListener('pointercancel', up);
      document.body.classList.remove('side-resizing');
      lsSet('ghosty.sideW', String(parseInt(getComputedStyle(document.documentElement).getPropertyValue('--sidew'), 10) || SIDE_MIN));
      for (const n of state.terms.keys()) relayoutTerm(n);
    };
    h.addEventListener('pointermove', move); h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up);
  });
}
function setDock(on) { state.sideDock = on; lsSet('ghosty.sideDock', on ? '1' : '0'); applyDock(); }
dockMQ.addEventListener('change', applyDock);
function openSide() {
  if (dockMQ.matches) { setDock(!state.sideDock); return; }     // desktop: the hamburger folds / unfolds the docked list
  if (popupApi && popupApi.isOpen()) popupApi.minimise();   // phones: the drawer never sits under the answer popup; tuck it into its pill first
  if (state.side) return;
  state.side = true;
  els.side.classList.add('on');
  els.side.inert = false;
  let back = document.querySelector('.side-back');
  if (!back) {
    back = document.createElement('div');
    back.className = 'side-back';
    back.onclick = closeSide;
    document.body.appendChild(back);
  }
  requestAnimationFrame(() => back.classList.add('on'));
  fetchLeases();
}
function closeSide() {
  if (!state.side) return;
  state.side = false;
  els.side.classList.remove('on');
  els.side.inert = true;
  const back = document.querySelector('.side-back');
  if (back) back.classList.remove('on');
}

// ---------- send dock ----------
const LS_PROMPTS = 'ghosty.prompts';
const LS_HIST    = 'ghosty.sendHistory';
const LS_RECENT  = 'ghosty.recentDirs';
const DEFAULT_PROMPTS = ['continue', 'yes, go ahead', 'commit and push', 'run the tests and fix failures', 'summarize status in 3 lines', '/clear'];
const HIST_MAX = 30;
const COARSE = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);

const dk = {
  prompts: $('#prompts'), chips: $('#pchips'), histBtn: $('#histBtn'), multiBtn: $('#multiBtn'),
  mt: $('#mtargets'), stat: $('#dstat'), tchip: $('#tchip'), tdot: $('#tdot'), tname: $('#tname'), dmodel: $('#dmodel'),
};
const dock = {
  prompts: [], hist: [], multi: false, sel: new Set(), pending: null, hideTimer: 0,
  hidx: -1, recalled: null, chipsKey: '', mtKey: '',
};

function loadDock() {
  try { const p = JSON.parse(lsGet(LS_PROMPTS, 'null')); dock.prompts = Array.isArray(p) ? p.filter((x) => typeof x === 'string' && x.trim()) : DEFAULT_PROMPTS.slice(); }
  catch { dock.prompts = DEFAULT_PROMPTS.slice(); }
  try { const h = JSON.parse(lsGet(LS_HIST, '[]')); dock.hist = Array.isArray(h) ? h.slice(0, HIST_MAX) : []; }
  catch { dock.hist = []; }
}
function savePrompts() { lsSet(LS_PROMPTS, JSON.stringify(dock.prompts)); }
function pushHist(text) {
  const t = text.trim();
  if (!t) return;
  dock.hist = [text, ...dock.hist.filter((x) => x !== text)].slice(0, HIST_MAX);
  lsSet(LS_HIST, JSON.stringify(dock.hist));
  dock.hidx = -1;
}

// ---------- priority + pause + quota (TASK-44 phase 5) ----------
// Badge (P0 red / P1 amber / P2 grey) and the paused pill on a card header or board row.
function syncPill(pp, n) {
  const t = holdPill(n);
  pp.classList.toggle('hidden', !t);
  pp.classList.toggle('limit', !!t && !pausedOf(n));   // the session-limit note alone survives at phone width (CSS)
  if (t && pp.textContent !== t) pp.textContent = t;
  pp.title = pausedOf(n) ? 'Paused (click to resume, sends "continue")' : String(state.status[n]?.stall?.question || '');
  pp.dataset.pause = n;   // the badge is a resume button: the delegated click handler toggles the pause
}
function syncPrioPause(el, n) {
  const pr = el.querySelector('.pr'), ph = prioBadgeHtml(n);
  if (pr.dataset.h !== ph) { pr.dataset.h = ph; pr.innerHTML = ph; }
  const paused = pausedOf(n) || !!heldOf(n);
  el.classList.toggle('paused', paused);
  syncPill(el.querySelector('.pp'), n);
}
async function metaPost(n, body) {
  const r = await sendJson(`/api/session-meta/${encodeURIComponent(n)}`, body);
  const j = await readJson(r);
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  if (state.status[n]) { state.status[n].priority = j.priority; state.status[n].paused = j.paused; state.status[n].held = j.held || null; }
  return j;
}
// capture phase: these buttons sit inside cards / rows that open on tap
document.addEventListener('click', async (e) => {
  const pb = e.target.closest('[data-prio]');
  const zb = e.target.closest('[data-pause]');
  if (!pb && !zb) return;
  e.stopPropagation(); e.preventDefault();
  if (pb) { e.stopPropagation(); e.preventDefault(); cyclePriority(pb.dataset.prio); return; }
  const n = zb.dataset.pause;
  zb.disabled = true;
  try {
    const want = !(pausedOf(n) || heldOf(n));
    await metaPost(n, { paused: want });
    toast(want ? `paused ${displayName(n)} (Esc sent)` : `resumed ${displayName(n)}`);
    syncAll();
  } catch (err) { toast(`failed: ${err.message}`, 2500); }
  zb.disabled = false;
}, true);
// tap the P0 / P1 / P2 badge: cycle P0 -> P1 -> P2 -> P0 (no popup)
async function cyclePriority(n) {
  const cur = prioOf(n), next = PRIORITIES[(PRIORITIES.indexOf(cur) + 1) % PRIORITIES.length];
  try { await metaPost(n, { priority: next }); renderAll(); } catch (err) { toast(`failed: ${err.message}`, 2500); }
}

// Quota row: one group per plan, "CODEX 2% 5h 32% wk". Amber >= 80 %, red >= 95 %.
// The thresholds live in /quota-level.js, shared with the quota sheet: one copy, so the bar and the sheet agree.
const winShort = (n) => (n === 'week' ? 'wk' : n === 'month' ? 'mo' : n);
function onQuota(q) {
  state.quota = q;
  const el = els.quota;
  // Grok Bot reads with the plans, right after MiniMax (owner 2026-12-11); the money chips stay after it.
  const chip = grokbotChip(state.grokbot) + creditChip(state.credits) + runpodChip(state.runpod) + apiCreditChips(state.apiCredit);
  const plans = q?.plans || [];
  if (!plans.length && !chip) { el.classList.add('hidden'); return; }
  const parts = plans.map((p) => {
    if (p.plan === 'claude' && p.accounts?.length) return claudeAccountChips(p.accounts, { level: qLevel });
    const group = (title, html) => `<span class="qg"${title ? ` title="${escapeHtml(title)}"` : ''}><b>${p.plan}</b>${html}</span>`;
    // A failed poll keeps the last good windows as stale; an auth error still wins over those old percentages.
    if (isAuthExpiredError(p.error)) return group(p.error, quotaErrorChip(p.error));
    if (!p.windows.length) return group(p.error || 'no reading yet', quotaErrorChip(p.error));
    // an unlimited window never changes: left out unless it is all the plan has (the popup lists it)
    const fullChip = fullPlanChip(p.windows, p.plan);
    if (fullChip) return group('', fullChip);
    const limited = p.windows.filter((w) => !(w.unlimited && w.usedPercent == null));
    const ws = (limited.length ? limited : p.windows).map((w) => (w.usedPercent == null
      ? `<span class="qi na">${w.unlimited ? '&infin;' : '?'}<small>${winShort(w.name)}</small></span>`
      : `<span class="qi ${qLevel(w.usedPercent)}${p.stale ? ' old' : ''}">${Math.round(w.usedPercent)}%<small>${winShort(w.name)}</small></span>`));
    return group('', ws.join(''));
  });
  const worst = ['crit', 'warn'].find((l) => plans.some((p) => p.windows.some((w) => qLevel(w.usedPercent) === l)) || (state.credits?.balance != null && (l === 'crit' ? state.credits.balance <= 0 : state.credits.balance <= OPENROUTER_LOW_USD))) || 'ok';
  el.className = `quota ${plans.length ? worst : 'ok'}${el.classList.contains('inbar') ? ' inbar' : ''}`;
  el.innerHTML = parts.join('') + chip;
}
const resetText = (w) => {
  if (w.expired) return 'window has reset';
  if (!w.resetsAt) return 'reset time unknown';
  const mins = Math.max(0, Math.floor((w.resetsAt * 1000 - Date.now()) / 60e3));
  const d = Math.floor(mins / 1440), h = Math.floor((mins % 1440) / 60), m = mins % 60;
  const left = d ? `${d}d ${h}h ${m}min` : h ? `${h}h ${m}min` : `${m}min`;
  const when = new Date(w.resetsAt * 1000).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
  return `reset ${when} - ${left} left`;
};
// Quota sheet (owner 2026-12-02): one section per provider, a Subscription group apart from an API group.
// The HTML is built by public/quota-sheet.js (pure, unit tested); this only opens the sheet and refreshes it.
// Each provider folds away (owner 2026-12-03: "each provider collapsible"); the folded ones stay folded when the
// sheet refreshes and when it is opened again. A badge row at the top filters to one provider (owner 2026-12-03:
// "need badge at the top to filter per provider"); null means every provider, and the choice is kept across refreshes.
const quotaFolded = new Set();
let quotaProvider = null;
let quotaRerender = null;
function openQuota() {
  const q = state.quota;
  // Nothing to show only when there is no reading at all: the API spend counts as a reading of its own.
  if (!q && !state.credits && !state.runpod && !state.grokbot) return;
  openSheet('Quota by provider', ({ body, foot, close, title }) => {
    body.closest('.sheet-back').classList.add('center');
    body.closest('.sheet').classList.add('quota-sheet');
    titleLink(title, state.links?.langfuse);
    foot.classList.remove('hidden');
    foot.innerHTML = '<button class="sbtn" data-a="refresh">refresh</button><span class="grow"></span><button class="sbtn" data-a="close">close</button>';
    // refresh pulls the API credit now (?force=1, at most once a minute server-side) so a newly added admin key shows at once
    const pullCredit = (force) => fetch(`/api/api-credit${force ? '?force=1' : ''}`).then((r) => r.json()).then((c) => { if (c?.ok) { state.apiCredit = c; render(); onQuota(state.quota); } });
    foot.onclick = (e) => {
      if (e.target.closest('[data-a="close"]')) return close();
      const b = e.target.closest('[data-a="refresh"]');
      if (!b || b.disabled) return;
      b.disabled = true; b.textContent = 'refreshing…';
      pullCredit(true).catch(() => {}).finally(() => { if (b.isConnected) { b.disabled = false; b.textContent = 'refresh'; } });
    };
    const render = () => {
      if (!body.isConnected) { quotaRerender = null; return; }
      // The sheet answers "what did I spend" in one place: the Anthropic API cost, the OpenRouter credit, the RunPod balance.
      body.innerHTML = quotaSheetHtml({ quota: state.quota, apiCredit: state.apiCredit, credits: state.credits, runpod: state.runpod, grokbot: state.grokbot, collapsed: quotaFolded, provider: quotaProvider });
    };
    // the badge row filters to one provider; "All" (an empty data-f) clears the filter
    body.addEventListener('click', (e) => {
      const badge = e.target.closest?.('.qsfb');
      if (badge && body.contains(badge)) {
        quotaProvider = badge.dataset.f || null;
        render();
        return;
      }
      const head = e.target.closest?.('.qsprov-h');
      if (!head || !body.contains(head)) return;
      const sec = head.closest('.qsprov');
      const id = sec?.dataset.p;
      if (!id) return;
      const folded = sec.classList.toggle('collapsed');
      if (folded) quotaFolded.add(id); else quotaFolded.delete(id);
      head.querySelector('.qsprov-t')?.setAttribute('aria-expanded', String(!folded));
    });
    quotaRerender = render;
    render();
    if (!state.apiCredit) pullCredit(false).catch(() => {});
  });
}
els.quota.onclick = openQuota;
// The quota chip is hidden on a narrow screen, so the More menu is the way in from a phone (owner 2026-12-03).
// Guarded: a browser that still has the old index.html in its cache must not break on a missing button.
if (els.quotaBtn) els.quotaBtn.onclick = openQuota;

// ---------- AI manager: auto-answer countdown + panel ----------
const autoLeft = (at) => `${Math.max(0, Math.ceil((at - Date.now()) / 1000))}s`;
// Pill on a card / board row while an automatic answer is pending: "auto: Yes, continue. in 23s ✕".
function syncAutoPill(el, n) {
  const a = state.status[n]?.auto;
  if (!a) { if (!el.classList.contains('hidden')) { el.classList.add('hidden'); el.dataset.id = ''; el.innerHTML = ''; } return; }
  el.classList.remove('hidden');
  if (el.dataset.id !== a.id) {
    el.dataset.id = a.id;
    el.innerHTML = `<span class="ap"><b>auto:</b> <span class="aa">${escapeHtml(a.answer)}</span> in <i data-at="${a.sendAt}">${autoLeft(a.sendAt)}</i><button class="ax" data-cancel="${escapeHtml(n)}" aria-label="Cancel auto answer" title="Cancel">&#10005;</button></span>`;
  }
}
// capture phase: a tap on the pill must not open the card / select the row
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-cancel]');
  if (!b) return;
  e.stopPropagation(); e.preventDefault();
  const n = b.dataset.cancel;
  b.disabled = true;
  try {
    const r = await sendJson(`/api/manager/cancel/${encodeURIComponent(n)}`, {});
    toast(r.ok ? `auto answer cancelled — ${displayName(n)}` : 'too late, already sent');
    if (r.ok && state.status[n]) { state.status[n].auto = null; syncAll(); }
  } catch { toast('cancel failed'); }
}, true);

async function mgrPost(body) {
  const r = await sendJson('/api/manager', body);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
async function startReview() {
  closeSheet();
  const { openReview } = await import('/review.js');
  openReview({
    toast,
    onSession: (n) => { if (state.status[n]) { focusSession(n); openCard(n); } else toast('session is not running'); },
    onClose: () => { if (new URLSearchParams(location.search).get('review')) history.replaceState(null, '', '/'); },
  });
}
const CASE_LABEL = { continue: 'Agent asks to continue', menu_recommended: 'Agent recommends a menu option', stopped_short: 'Agent stops after stating its next step', ask_status: 'Agent finishes without a status update', owner_decision: 'Owner decision', done: 'Finished turn' };
const CASE_REPLY = { continue: 'Sends: “Yes, continue.”', menu_recommended: 'Chooses the recommended option', stopped_short: 'Sends: “Yes, continue.”', ask_status: 'Asks what is done, tested and left' };
const firstLine = (t) => (String(t || '').split('\n').map((x) => x.trim()).filter(Boolean).slice(-1)[0] || '').slice(0, 140);
let mgrUnlabelled = false;   // panel filter: only stops the owner has not labelled yet
const hhmm = clockOf;
function logLine(r) {
  const sess = displayName(r.session || '');
  if (r.type === 'stall') {
    const w = r.wouldSend ? (r.wouldSend.text != null ? r.wouldSend.text : `option ${r.wouldSend.key}`) : null;
    return { cls: w ? 'would' : 'owner', tag: w ? 'would' : 'owner', sess, case: r.case, text: w || r.why || '', stop: true };
  }
  if (r.type === 'answer') return { cls: 'sent', tag: 'answered', sess, case: r.case, text: r.answer?.text ?? `option ${r.answer?.key}` };
  if (r.type === 'answer_cancelled') return { cls: 'canc', tag: 'cancelled', sess, case: r.case || '', text: r.reason || '' };
  if (r.type === 'hold') return { cls: 'canc', tag: 'held', sess, case: 'quota', text: r.reason || '' };
  if (r.type === 'resume' && r.by === 'manager') return { cls: 'sent', tag: 'resumed', sess, case: 'quota', text: r.reason || '' };
  if (r.type === 'triage') return { cls: 'would', tag: 'AI', sess, case: r.case || '', text: r.ai ? `${r.ai.owner_needed ? 'needs you' : '\u201c' + r.ai.proposed_reply + '\u201d'} (${Number(r.ai.confidence).toFixed(2)}) ${r.ai.reasoning || ''}` : (r.skipped || r.error || '') };
  if (r.type === 'escalated') return { cls: 'esc', tag: 'escalated', sess, case: r.case || '', text: r.reason || '' };
  // Who acted (by): 'owner' for the UI, 'manager-agent' for the Opus manager; shown on every action line.
  const by = r.by || 'owner';
  if (r.type === 'send') return { cls: 'sent', tag: 'typed', sess, case: by, text: r.text != null ? r.text : `key ${r.key}` };
  if (r.type === 'pause' || (r.type === 'resume' && r.by !== 'manager')) return { cls: 'canc', tag: r.type, sess, case: by, text: '' };
  if (r.type === 'priority') return { cls: 'sent', tag: 'priority', sess, case: by, text: r.priority };
  if (r.type === 'deploy_action') return { cls: 'sent', tag: r.action, sess: 'deploy', case: by, text: r.id };
  return null;
}
// Manager panel keeps only the runner switch; the queue, leases and "deployed now" live on the Platforms page.
function deploysHtml(d0) {
  if (!d0) return '<div class="dim">loading…</div>';
  const waiting = (d0.deploys || []).filter((x) => x.state === 'awaiting-approval').length;
  return `<button class="mswitch${d0.enabled ? ' on' : ''}" data-set="deployRunner" aria-pressed="${!!d0.enabled}"><i aria-hidden="true"></i><span>Run approved deploys</span><b>${d0.enabled ? 'On' : 'Off'}</b></button>
    <p class="mhelp">${d0.enabled ? 'Approved requests may run when leases allow.' : 'Requests remain queued for your action.'}</p>
    ${d0.ok === false ? `<p class="mhelp dwarn">Registry unreachable: ${escapeHtml(d0.error || '')}</p>` : ''}
    <button class="sbtn pf-link" data-plat-open="1">Open platforms${waiting ? ` <b>· ${waiting} need approval</b>` : ''}</button>`;
}

// ---------- Platforms page: one block per platform (status, next deploy, in use, live, history) ----------
const platOpen = new Set();          // "more queued" / "history" sections the owner expanded
const platCollapsed = new Set();     // server blocks the owner collapsed
function platformsData() {
  const l = state.leases;
  const d0 = state.deploys;
  const hostname = l?.hostname || '';
  return { l, d0, view: l && !l.error ? platformsBlocks({ leases: l.leases || [], deploys: d0?.deploys || [], deployed: d0?.deployed || {}, sessionNames: state.sessions.map((s) => s.name), machines: machinesOf(hostname), nowMs: Date.now(), vptLocks: state.vptLocks, lane: state.integ?.requests || [] }) : [] };
}
const whoHtml = (w) => (w.gone ? '<span class="pf-gone" title="no live tmux session has this name">&#9888; session gone</span>'
  : w.session ? `<button class="pf-sess" data-open="${escapeHtml(w.session)}">${escapeHtml(w.text)}</button>` : escapeHtml(w.text));
function nextRowHtml(n) {
  const when = n.approve ? 'needs your approval' : n.blocked ? `${n.eta ? `${n.eta}` : 'waits on a lease'}` : 'starts at the next poll';
  const btns = `${n.approve ? `<button class="sbtn on" data-dep="approve" data-id="${n.id}">Approve</button>` : ''}<button class="sbtn" data-dep="cancel" data-id="${n.id}">Cancel</button>`;
  return `<div class="pf-next" data-depid="${n.id}"><span class="pf-nm">${escapeHtml(n.scope)} &middot; ${escapeHtml(n.ref)} &middot; ${whoHtml(n.who)}</span><span class="pf-when">${escapeHtml(when)}</span>${btns}</div>`;
}
function platformBlockHtml(e) {
  const key = (k) => `${e.env}|${k}`;
  const collapsed = platCollapsed.has(e.env);
  const pill = e.status === 'FREE' ? '' : `<span class="pf-pill ${e.status.toLowerCase()}">${e.status === 'BLOCKED' ? icon('lock', 11) : ''}${e.status}</span>`;
  const [first, ...rest] = e.next;
  const next = first ? `<div class="pf-sub">NEXT DEPLOY${e.next.length > 1 ? ` (${e.next.length})` : ''}</div>${nextRowHtml(first)}
    ${rest.length ? `<button class="pf-more" data-pf-toggle="${escapeHtml(key('q'))}"><span class="uch${platOpen.has(key('q')) ? ' on' : ''}"></span>${rest.length} more queued</button>${platOpen.has(key('q')) ? rest.map(nextRowHtml).join('') : ''}` : ''}` : '';
  const deploying = e.deploying ? `<div class="pf-run" data-depid="${e.deploying.id}"><div>deploying &middot; ${escapeHtml(e.deploying.scope)} &middot; ${escapeHtml(e.deploying.ref)} &middot; ${whoHtml(e.deploying.who)}${e.deploying.startedAgo ? ` &middot; started ${escapeHtml(e.deploying.startedAgo)}` : ''}</div>
    <pre class="dlog" data-log="${e.deploying.id}">…</pre></div>` : '';
  const inUse = e.inUse.length ? `<div class="pf-sub">IN USE</div>${e.inUse.map((r) => `
    <div class="pf-row${r.blocks ? ' blk' : ''}" data-res="${escapeHtml(e.env + '|' + r.resource)}"><span class="pf-r">${escapeHtml(r.label)}</span><span class="pf-w">${whoHtml(r.who)} &middot; ${escapeHtml(r.kindLabel)}</span><span class="pf-l">${escapeHtml(r.left)}</span>${r.vptLock ? `<span class="pf-vl${r.vptLock.endsWith('unknown') ? ' unk' : ''}">${escapeHtml(r.vptLock)}</span>` : ''}</div>`).join('')}` : '';
  const vptOther = e.vptOther?.length || e.vptUnknown ? `<div class="pf-sub">VPT TAKE-CONTROL LOCKS</div>${e.vptUnknown ? '<div class="pf-row"><span class="pf-r">VPT lock: unknown</span></div>' : ''}${(e.vptOther || []).map((x) => `<div class="pf-row"><span class="pf-r">${escapeHtml(x.resource)}</span><span class="pf-w">${escapeHtml(x.text)}</span></div>`).join('')}` : '';
  const live = `<div class="pf-sub">LIVE</div>${e.live.length ? e.live.map((r) => `
    <div class="pf-row${r.failed ? ' bad' : ''}"><span class="pf-r" title="${escapeHtml(r.target)}">${escapeHtml(hostLabel(r.target, e.live.map((x) => x.target)))}</span><span class="pf-w">${r.deployed ? escapeHtml(r.version || '?') : 'never deployed'}${r.ago ? ` &middot; ${escapeHtml(r.ago)}` : ''}</span><span class="pf-l">${r.failed ? `${icon('x', 11)} ${escapeHtml(r.reason || 'last deploy failed')}` : icon('check', 11)}</span></div>`).join('') : '<div class="dim pf-none">nothing recorded yet</div>'}`;
  const hist = e.history.length ? `<button class="pf-more" data-pf-toggle="${escapeHtml(key('h'))}"><span class="uch${platOpen.has(key('h')) ? ' on' : ''}"></span>History (${e.history.length})</button>${platOpen.has(key('h')) ? e.history.map((h) => `
    <div class="pf-hist${h.ok ? '' : ' bad'}">${escapeHtml(h.ago)} &middot; ${h.ok ? '&#10003;' : h.state === 'failed' ? '&#10007;' : escapeHtml(h.state)} &middot; ${escapeHtml(h.scope)} &middot; ${escapeHtml(h.ref)} &middot; ${whoHtml(h.who)}</div>`).join('') : ''}` : '';
  const head = `<button class="pf-h" data-pf-collapse="${escapeHtml(e.env)}" aria-expanded="${!collapsed}"><span class="pf-name" title="${escapeHtml(e.env)}"><span class="uch${collapsed ? '' : ' on'}"></span>${escapeHtml(envLabel(e.env, e.allEnvs))}</span>${pill}</button>`;
  const body = collapsed ? '' : `${deploying}${next}${inUse}${vptOther}${live}${hist}`;
  return `<section class="pf-env${collapsed ? ' collapsed' : ''}" data-env="${escapeHtml(e.env)}">${head}${body}</section>`;
}
function platformsHtml() {
  const { l, d0, view } = platformsData();
  if (!l) return '<div class="sheet-empty">loading…</div>';
  const err = [l.error ? `registry unreachable &middot; ${escapeHtml(l.error)}` : '', d0 && d0.ok === false ? `deploy queue unreachable &middot; ${escapeHtml(d0.error || '')}` : ''].filter(Boolean);
  const head = err.map((e) => `<div class="mnote dwarn">${e}</div>`).join('');
  if (!view.length) return `${head}<div class="sheet-empty">no leases, no deploys: every platform is free</div>`;
  return head + view.map(platformBlockHtml).join('');
}
function openPlatforms(focus) {
  if (focus) platCollapsed.clear();   // a focused resource/deploy must be visible
  openSheet('Platforms', ({ body, close }) => {
    body.closest('.sheet').classList.add('platforms');
    let last = '', pending = focus || null;
    const pollLogs = () => body.querySelectorAll('[data-log]').forEach(async (el) => {
      try { el.textContent = (await (await fetch(`/api/deploys/${el.dataset.log}/log?tail=12`)).text()) || '…'; el.scrollTop = el.scrollHeight; } catch {}
    });
    const draw = () => {
      const h = platformsHtml();
      if (h !== last) { last = h; body.innerHTML = h; pollLogs(); }
      if (pending) {
        const el = pending.deploy ? body.querySelector(`[data-depid="${CSS.escape(pending.deploy)}"]`) : body.querySelector(`[data-res="${CSS.escape(pending.res || '')}"]`);
        if (el) { pending = null; el.scrollIntoView({ block: 'center' }); el.classList.add('pf-hit'); setTimeout(() => el.classList.remove('pf-hit'), 2500); }
        else if (state.leases && state.deploys) pending = null;
      }
    };
    state.platSheet = draw;
    draw();
    fetchLeases();
    fetchVptLocks();
    let lockTick = 0;
    const timer = setInterval(() => { if (!body.isConnected) { clearInterval(timer); if (state.platSheet === draw) state.platSheet = null; } else { pollLogs(); if (++lockTick % 5 === 0) fetchVptLocks(); } }, 3000);
    body.onclick = async (e) => {
      const o = e.target.closest('[data-open]');
      if (o) { close(); focusSession(o.dataset.open); openCard(o.dataset.open); return; }
      const t = e.target.closest('[data-pf-toggle]');
      if (t) { const k = t.dataset.pfToggle; platOpen.has(k) ? platOpen.delete(k) : platOpen.add(k); draw(); return; }
      const cp = e.target.closest('[data-pf-collapse]');
      if (cp) { const env = cp.dataset.pfCollapse; platCollapsed.has(env) ? platCollapsed.delete(env) : platCollapsed.add(env); draw(); return; }
      const db = e.target.closest('[data-dep]');
      if (db) {
        db.disabled = true;
        try { const r = await sendJson(`/api/deploys/${db.dataset.id}/${db.dataset.dep}`, {}); if (!r.ok) toast((await r.json()).error || 'failed'); } catch { toast('failed'); }
        fetch('/api/deploys').then((r) => r.json()).then(onDeploys).catch(() => {});
      }
    };
  });
}
// chips and purple badges open Platforms at their resource / deploy; the manager panel and the ⋮ menu link to it
document.addEventListener('click', (e) => {
  const c = e.target.closest('[data-plat]');
  if (c) { e.stopPropagation(); closeTilePop(); openPlatforms({ res: c.dataset.plat }); return; }
  const w = e.target.closest('.state[data-wd]');
  if (w) { e.stopPropagation(); openPlatforms({ deploy: w.dataset.wd }); return; }
  if (e.target.closest('[data-plat-open]')) openPlatforms();
}, true);
// manager's share of the Claude weekly plan (scorecard days=1): "Claude week 4.2 % / 10 %"; hidden when quota is unknown
const mgrCost = { weeklyPct: null, budgetPct: null };
const mgrCostText = () => (mgrCost.weeklyPct == null || !mgrCost.budgetPct ? '' : `Claude week ${Number(mgrCost.weeklyPct).toFixed(1)} % / ${Number(mgrCost.budgetPct).toFixed(0)} %`);
const mgrCostChip = () => {
  const t = mgrCostText();
  const r = t ? mgrCost.weeklyPct / mgrCost.budgetPct : 0;
  return t ? `<span class="mchip${r >= 1 ? ' over' : r >= 0.8 ? ' warn' : ''}" title="manager's share of the Claude Max weekly plan">${escapeHtml(t)}</span>` : '';
};
async function loadMgrCost() {
  try {
    const sc = await (await fetch('/api/manager/scorecard?days=1')).json();
    mgrCost.weeklyPct = typeof sc?.today?.claude_weekly_pct === 'number' ? sc.today.claude_weekly_pct : null;
    mgrCost.budgetPct = typeof sc?.today?.budget?.claudeWeeklyPct === 'number' ? sc.today.budget.claudeWeeklyPct : null;
  } catch { mgrCost.weeklyPct = null; }
  syncSide();
}
loadMgrCost();
setInterval(loadMgrCost, 60000);
const actTime = clockOf;
const actKey = (a) => `${a.at}|${a.session}`;
// `wrong` = Set of actKey()s the owner already marked wrong (G8 regret ground truth). One tap marks, a second tap withdraws.
const actRow = (a, wrong = new Set()) => `<div class="ml act"><span class="t">${actTime(a.at)}</span><span class="x"><b>${escapeHtml([a.trigger, a.session].filter(Boolean).join(' / '))}</b> ${a.decision ? `&middot; ${escapeHtml(String(a.decision).slice(0, 120))}` : ''}${a.action ? ` &rarr; ${escapeHtml(String(a.action).slice(0, 120))}` : ''}${a.reason ? `<br><span class="dim">${escapeHtml(String(a.reason).slice(0, 200))}</span>` : ''}${a.at && a.session ? `<br><button class="sbtn regret${wrong.has(actKey(a)) ? ' on' : ''}" data-regret="1" data-at="${escapeHtml(a.at)}" data-session="${escapeHtml(a.session)}" data-decision="${escapeHtml(String(a.decision || '').slice(0, 120))}" data-undo="${wrong.has(actKey(a)) ? '1' : ''}" title="the manager got this wrong (counts as regret in the G8 measure)">${wrong.has(actKey(a)) ? 'marked wrong &middot; undo' : 'wrong'}</button>` : ''}</span></div>`;
const wakeRow = (w) => `<div class="ml act"><span class="t">${actTime(w.start)}</span><span class="x"><b>${escapeHtml(w.trigger)}</b> ${escapeHtml(String(w.triggerSummary || '').slice(0, 120))} <span class="dim">${w.usd == null ? '' : '$' + Number(w.usd).toFixed(3)}${w.nothing ? ' &middot; nothing' : ''}</span></span></div>`;
const wakesHtml = (wk) => {
  if (!wk || !wk.summary) return '<div class="dim">wakes unavailable</div>';
  const s = wk.summary;
  return `<div class="mnote"><b>${s.count}</b> wakes &middot; <b>$${Number(s.usd).toFixed(2)}</b> &middot; <b>${Math.round((s.nothingShare || 0) * 100)}%</b> did nothing</div><div class="mlog">${(wk.wakes || []).slice(-30).reverse().map(wakeRow).join('') || '<div class="dim">no wakes today</div>'}</div>`;
};
function openManager() {
  openSheet('AI manager', async ({ body, foot, close, title }) => {
    const setChip = () => { title.innerHTML = `AI manager${mgrCostChip()}`; };
    setChip(); loadMgrCost().then(setChip);
    body.closest('.sheet').classList.add('manager-sheet');
    body.innerHTML = '<div class="sheet-empty">loading…</div>';
    const sectionsOpen = new Set(['replies']);
    foot.classList.remove('hidden');
    foot.innerHTML = '<span class="grow"></span><button class="sbtn" data-a="close">close</button>';
    foot.onclick = (e) => { if (e.target.closest('[data-a="close"]')) close(); };
    const draw = async () => {
      let cfg, log, acts, wk;
      try {
        [cfg, log, acts, wk] = await Promise.all([
          fetch('/api/manager').then((r) => r.json()),
          fetch('/api/manager/log?limit=800').then((r) => r.json()),
          fetch('/api/manager/actions?limit=50').then((r) => r.json()).catch(() => ({ actions: [] })),
          fetch('/api/manager/wakes').then((r) => r.json()).catch(() => null),
        ]);
      } catch { body.innerHTML = '<div class="sheet-empty">could not load</div>'; return; }
      const off = new Set(cfg.disabledSessions || []);
      const heldNow = state.sessions.map((s) => s.name).filter((n) => state.status[n]?.held);
      const t = cfg.today || {};
      const labels = new Map();   // stall id -> newest owner label
      for (const r of log.entries || []) { if (r.type === 'label' && r.label) labels.set(r.id, r); else if (r.type === 'unlabel') labels.delete(r.id); }
      const entries = (log.entries || []).filter((r) => logLine(r) && !(mgrUnlabelled && (r.type !== 'stall' || labels.has(r.id)))).slice(-30).reverse();
      const caseOpts = (cfg.cases || []).map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
      const stopRow = (r, l) => {
        const lab = labels.get(r.id);
        const live = !!state.status[r.session];
        return `<div class="ml stop ${l.cls}"><span class="t">${hhmm(r.at)}</span><span class="s${live ? ' go' : ''}" ${live ? `data-open="${escapeHtml(r.session)}"` : ''}>${escapeHtml(l.sess)}</span><span class="g ${l.cls}">${l.tag}</span><span class="c">${escapeHtml(l.case)}</span>
          <span class="x"><b>${escapeHtml(l.case)}</b>${r.no_status ? ' <i class="ns">no status</i>' : ''} &middot; ${escapeHtml(l.text)}</span>
          <span class="q">${escapeHtml(firstLine(r.excerpt || r.question))}</span>
          <span class="lab">${lab ? `<span class="lbd ${escapeHtml(lab.label)}">${lab.label === 'no_reason' ? `${icon('thumbs-down', 14)} no reason` : lab.label === 'legit' ? `${icon('thumbs-up', 14)} legit` : `wrong case${lab.correctCase ? ' → ' + escapeHtml(lab.correctCase) : ''}`}${lab.by && lab.by !== 'owner' ? ` <span class="dim">by ${escapeHtml(lab.by)}</span>` : ''}${lab.label !== 'wrong_case' && lab.correctCase ? ` <span class="dim">(case → ${escapeHtml(lab.correctCase)})</span>` : ''}</span>${lab.note ? `<span class="dim"> ${escapeHtml(lab.note)}</span>` : ''}`
            : `<button class="sbtn lb" data-label="no_reason" data-id="${escapeHtml(r.id)}" title="stopped for no reason" aria-label="stopped for no reason">${icon('thumbs-down', 16)}</button><button class="sbtn lb" data-label="legit" data-id="${escapeHtml(r.id)}" title="legit stop" aria-label="legit stop">${icon('thumbs-up', 16)}</button><select class="lb" data-wrong="${escapeHtml(r.id)}" aria-label="wrong case"><option value="">wrong case…</option>${caseOpts}</select><input class="lbn" data-note="${escapeHtml(r.id)}" placeholder="note" maxlength="500">`}</span></div>`;
      };
      const unreviewed = (log.entries || []).filter((r) => r.type === 'stall' && !labels.has(r.id)).length;
      const aiReady = cfg.aiTriage === 'auto' && cfg.autoSend && cfg.ai && (cfg.aiAutoCases || []).length > 0;
      const reviewerState = cfg.aiTriage === 'off' ? 'Off' : aiReady ? 'Can send' : cfg.aiTriage === 'auto' ? 'Suggestions only' : 'Suggestions';
      const aiChoices = cfg.validAiCases || (cfg.cases || []).filter((c) => !['permission', 'error', 'waiting_deploy', 'owner_action', 'background_wait', 'own_job_wait'].includes(c));
      const section = (key, heading, detail, content) => `<details class="mgr-section" data-manager-section="${key}" ${sectionsOpen.has(key) ? 'open' : ''}><summary><span>${heading}<small>${detail}</small></span></summary><div class="mgr-section-body">${content}</div></details>`;
      const scroll = body.scrollTop;
      body.innerHTML = `
        <div class="mgr-intro">See what needs you and what the manager is allowed to do.</div>
        <div class="mgr-overview" aria-label="Manager status">
          <div class="mgr-status"><span>Automatic replies</span><strong class="${cfg.autoSend && (cfg.autoCases || []).length ? 'active' : ''}">${cfg.autoSend && (cfg.autoCases || []).length ? 'On' : cfg.autoSend ? 'No reply types selected' : 'Off'}</strong><small>${(cfg.autoCases || []).length} reply types allowed</small></div>
          <div class="mgr-status"><span>AI reviewer</span><strong class="${aiReady ? 'active' : ''}">${reviewerState}</strong><small>${cfg.aiTriage === 'auto' && !aiReady ? 'Automatic AI replies need enabled types, reviewer access and automatic replies on' : cfg.aiTriage === 'off' ? 'No AI review calls' : `${cfg.aiStats?.unrated ?? 0} proposals without a rating`}</small></div>
          <div class="mgr-status" data-manager-deploy-status><span>Deploy runner</span><strong class="${state.deploys?.enabled ? 'active' : ''}">${state.deploys?.enabled ? 'On' : 'Off'}</strong><small>${state.deploys?.ok === false ? 'Registry unreachable' : `${(state.deploys?.deploys || []).filter((x) => x.state === 'awaiting-approval').length} awaiting approval`}</small></div>
        </div>
        <div class="mgr-action"><div><strong>${unreviewed} stops to review</strong><span>Today: ${t.answered ?? 0} answered · ${t.cancelled ?? 0} cancelled · ${t.escalated ?? 0} escalated${heldNow.length ? ` · ${heldNow.length} held` : ''}</span></div><button class="sbtn" data-review="1">Review stops →</button></div>
        ${section('replies', 'Automatic replies', cfg.autoSend ? `${(cfg.autoCases || []).length} reply types selected` : 'Off', `
          <button class="mswitch${cfg.autoSend ? ' on' : ''}" data-set="autoSend" aria-pressed="${!!cfg.autoSend}"><i aria-hidden="true"></i><span>Allow automatic replies</span><b>${cfg.autoSend ? 'On' : 'Off'}</b></button>
          <p class="mhelp">Choose which routine stops may get a reply. Other decisions stay with you.</p>
          <div class="mgr-options">${(cfg.validCases || []).map((c) => `<label class="mgr-option"><input type="checkbox" data-case="${c}" ${(cfg.autoCases || []).includes(c) ? 'checked' : ''}><span><strong>${escapeHtml(CASE_LABEL[c] || c)}</strong><small>${escapeHtml(CASE_REPLY[c] || '')}</small></span></label>`).join('')}</div>
          <p class="mhelp">Waits ${Math.round(cfg.delayMs / 1000)} seconds before sending; cancel from the session countdown. Jev confidence ≥ ${cfg.minConfidence}; at most ${cfg.maxPerSessionPerHour} replies per hour per session. Deploys, deletes, credentials, money and customer decisions always need you.</p>`)}
        ${section('reviewer', 'AI reviewer', reviewerState, `
          <p class="mhelp">Checks stops that need attention and proposes a reply.</p>
          <div class="aimodes" role="group" aria-label="AI reviewer mode">${(cfg.aiModes || []).map((m) => `<button class="sbtn${cfg.aiTriage === m ? ' on' : ''}" data-aimode="${m}" aria-pressed="${cfg.aiTriage === m}">${{ off: 'Off', simulate: 'Suggest', auto: 'Auto' }[m] || m}</button>`).join('')}</div>
          <p class="mhelp">${cfg.aiTriage === 'off' ? 'No AI review calls.' : cfg.aiTriage === 'simulate' ? 'Suggestions and reasons appear for you to review. Nothing is sent automatically.' : `Auto can send eligible replies above ${cfg.aiMinConfidence} confidence after the same countdown. It also needs automatic replies on and at least one AI reply type below.`}${cfg.ai ? '' : ' Reviewer server is not configured.'}</p>
          ${cfg.aiTriage === 'auto' ? `<div class="mgr-options">${aiChoices.map((c) => `<label class="mgr-option"><input type="checkbox" data-ai-case="${c}" ${(cfg.aiAutoCases || []).includes(c) ? 'checked' : ''}><span><strong>${escapeHtml(CASE_LABEL[c] || c)}</strong><small>Allow AI reply for this stop type</small></span></label>`).join('')}</div>` : ''}
          <div class="mgr-metrics"><span>Today: <b>${cfg.aiBudget?.calls ?? 0}</b> / ${cfg.aiBudget?.dailyCalls ?? 0} calls</span><span><b>$${Number(cfg.aiBudget?.cost || 0).toFixed(3)}</b> / $${Number(cfg.aiBudget?.dailyUsd || 0).toFixed(2)} limit</span></div>
          <p class="mhelp">${cfg.aiStats ? `Agreement: ${cfg.aiStats.agreement == null ? 'not rated yet' : `${Math.round(cfg.aiStats.agreement * 100)}% (${cfg.aiStats.right} right, ${cfg.aiStats.wrong} wrong)`}. ${cfg.aiStats.unrated} of ${cfg.aiStats.proposals} proposals still need a rating.` : 'No reviewer results yet.'}</p>`)}
        ${section('deploys', 'Deploys', state.deploys?.enabled ? 'Runner on' : 'Runner off', `<div id="depBox">${deploysHtml(state.deploys)}</div>`)}
        ${section('quota', 'Quota policy', cfg.policyEnabled ? 'On' : 'Off', `
          <button class="mswitch${cfg.policyEnabled ? ' on' : ''}" data-set="policyEnabled" aria-pressed="${!!cfg.policyEnabled}"><i aria-hidden="true"></i><span>Hold lower priority sessions near quota limits</span><b>${cfg.policyEnabled ? 'On' : 'Off'}</b></button>
          <p class="mhelp">P0 continues. P1 runs below ${cfg.p1MaxPct}% of its 5-hour window. P2 can be held at its next stop above ${cfg.p2MaxPct}% or when the weekly window may run out. Active work is not interrupted.</p>
          <div class="mheld">${heldNow.map((n) => `<div class="mh"><b>${escapeHtml(displayName(n))}</b> ${escapeHtml(prioOf(n))} <span class="dim">${escapeHtml(state.status[n].held.reason)}</span></div>`).join('') || '<div class="dim">No sessions held</div>'}</div>`)}
        ${section('activity', 'Activity and decisions', `${entries.length} recent events`, `
          <label class="mchk"><input type="checkbox" data-unlab ${mgrUnlabelled ? 'checked' : ''}><span>Show only stops without a rating</span></label>
          <div class="mlog">${entries.map((r) => { const l = logLine(r); if (l.stop) return stopRow(r, l); return `<div class="ml ${l.cls}"><span class="t">${hhmm(r.at)}</span><span class="s">${escapeHtml(l.sess)}</span><span class="g ${l.cls}">${l.tag}</span><span class="c">${escapeHtml(l.case)}</span><span class="x">${escapeHtml(l.text)}</span></div>`; }).join('') || '<div class="dim">Nothing logged yet</div>'}</div>
          <h3>Manager actions (${(acts.actions || []).length})</h3>
          <div class="mlog">${(() => { const wrong = new Set(acts.regrets || []); return (acts.actions || []).slice().reverse().map((a) => actRow(a, wrong)).join(''); })() || '<div class="dim">No manager actions logged yet</div>'}</div>
          <h3>Wakes today</h3>${wakesHtml(wk)}`)}
        ${section('sessions', 'Sessions', `${state.sessions.length} visible`, `<p class="mhelp">Choose which agent sessions the manager may handle.</p><div class="msess">${state.sessions.filter((s) => ['claude', 'codex', 'minimax'].includes(agentOf(s.name))).map((s) => `<label class="mchk"><input type="checkbox" data-sess="${escapeHtml(s.name)}" ${off.has(s.name) ? '' : 'checked'}><span>${escapeHtml(displayName(s.name))}</span></label>`).join('') || '<div class="dim">No agent sessions</div>'}</div>`)}
        ${section('langfuse', 'Langfuse', 'Evaluation details', `
          <div class="lflinks">${(() => { const l = cfg.langfuse; return l ? [['Scores', l.scores], ['Dataset', l.dataset], ['Evaluator', l.evaluator], ['Prompt', l.prompt]].map(([name, url]) => `<a class="sbtn lf" href="${escapeHtml(url)}" target="_blank" rel="noopener"><img src="/langfuse.svg" width="14" height="14" alt="">${name}</a>`).join('') : '<span class="dim">No Langfuse URL configured</span>'; })()}</div>
          <p class="mhelp">Owner labels and AI ratings can feed scores and evaluation datasets when configured.</p>`)} `;
      body.scrollTop = scroll;
    };
    state.depSheet = () => {
      const box = body.querySelector('#depBox');
      if (box) box.innerHTML = deploysHtml(state.deploys);
      const card = body.querySelector('[data-manager-deploy-status]');
      if (card) {
        card.querySelector('strong').textContent = state.deploys?.enabled ? 'On' : 'Off';
        card.querySelector('strong').classList.toggle('active', !!state.deploys?.enabled);
        card.querySelector('small').textContent = state.deploys?.ok === false ? 'Registry unreachable' : `${(state.deploys?.deploys || []).filter((x) => x.state === 'awaiting-approval').length} awaiting approval`;
      }
    };
    const logTimer = setInterval(() => { if (!body.isConnected) { clearInterval(logTimer); state.depSheet = null; } }, 3000);
    body.addEventListener('toggle', (e) => {
      if (!e.target.matches('[data-manager-section]')) return;
      const key = e.target.dataset.managerSection;
      e.target.open ? sectionsOpen.add(key) : sectionsOpen.delete(key);
    }, true);
    body.onclick = async (e) => {
      const o = e.target.closest('[data-open]');
      if (o) { close(); focusSession(o.dataset.open); openCard(o.dataset.open); return; }
      if (e.target.closest('[data-review]')) { startReview(); return; }
      const rg = e.target.closest('[data-regret]');
      if (rg) {
        try {
          const r = await sendJson('/api/manager/regret', { at: rg.dataset.at, session: rg.dataset.session, decision: rg.dataset.decision, undo: rg.dataset.undo === '1' });
          if (!r.ok) throw new Error(r.status);
        } catch { toast('could not save'); }
        draw(); return;
      }
      const lb = e.target.closest('[data-label]');
      if (lb) {
        const id = lb.dataset.id;
        const note = body.querySelector(`[data-note="${CSS.escape(id)}"]`)?.value.trim() || undefined;
        try {
          const r = await sendJson('/api/manager/label', { id, label: lb.dataset.label, note });
          if (!r.ok) throw new Error(r.status);
        } catch { toast('label failed'); }
        draw(); return;
      }
      const am = e.target.closest('[data-aimode]');
      if (am) { try { await mgrPost({ aiTriage: am.dataset.aimode }); } catch { toast('save failed'); } draw(); return; }
      const sw = e.target.closest('[data-set]');
      if (sw) { try { await mgrPost({ [sw.dataset.set]: !sw.classList.contains('on') }); } catch { toast('save failed'); } draw(); }
    };
    body.onchange = async (e) => {
      const i = e.target;
      try {
        if (i.dataset.unlab !== undefined) { mgrUnlabelled = i.checked; draw(); return; }
        if (i.dataset.wrong !== undefined) {
          if (!i.value) return;
          const note = body.querySelector(`[data-note="${CSS.escape(i.dataset.wrong)}"]`)?.value.trim() || undefined;
          const r = await sendJson('/api/manager/label', { id: i.dataset.wrong, label: 'wrong_case', correctCase: i.value, note });
          if (!r.ok) throw new Error(r.status);
          draw(); return;
        }
        if (i.dataset.case) {
          const cases = [...body.querySelectorAll('[data-case]')].filter((x) => x.checked).map((x) => x.dataset.case);
          await mgrPost({ autoCases: cases });
        } else if (i.dataset.aiCase) {
          const cases = [...body.querySelectorAll('[data-ai-case]')].filter((x) => x.checked).map((x) => x.dataset.aiCase);
          await mgrPost({ aiAutoCases: cases });
        } else if (i.dataset.sess) await mgrPost({ session: i.dataset.sess, sessionEnabled: i.checked });
      } catch { toast('save failed'); }
      draw();
    };
    draw();
  });
}
els.mgrBtn.onclick = () => openPageById('manager');
$('#hiddenBtn').onclick = openHiddenSheet;
// top-bar "more" menu: AI manager, decisions, leases, integration, history, pages, map, harness
// The Legacy group (V2 tasks, Install app, Platforms, Review stops, Jev decisions, Page mockups) is out of the menu
// (owner 2026-12-06), so it has no button wiring here; the pages keep their addresses and the page pane lists them.
{
  const mb = $('#moreBtn'), mp = $('#morePop');
  const appVersion = () => showAndroidVersion($('#appVersion'), { getJson, toast });
  mb.onclick = (e) => { e.stopPropagation(); if (!mp.classList.toggle('hidden')) appVersion(); };
  appVersion();
  $('#moreClose').onclick = (e) => { e.stopPropagation(); mp.classList.add('hidden'); };
  mp.onclick = (e) => { e.stopPropagation(); if (e.target.closest('.icon-btn')) mp.classList.add('hidden'); };
  document.addEventListener('click', () => mp.classList.add('hidden'));
}

// ---------- usage view (TASK-44 phase 3): API-equivalent cost, never money spent ----------
const usd = (c, unit = '') => (c == null ? '<span class="dim" title="unpriced: no list price for this model">&mdash;</span>' : escapeHtml(fmtUsd(c)) + unit);
function quotaOfAgent(a) {
  if (a === 'manager') return '<span class="dim">no quota</span>';
  const p = state.quota?.plans?.find((x) => x.plan === a);
  if (!p || !p.windows?.length) return `<span class="dim" title="${escapeHtml(p?.error || '')}">${/login|expired/i.test(p?.error || '') ? 'login expired, open mcode once' : 'quota ?'}</span>`;
  return p.windows.map((w) => w.usedPercent == null
    ? `<span class="qi na">${winShort(w.name)} ${w.unlimited ? '&infin;' : '?'}</span>`
    : `<span class="qi ${qLevel(w.usedPercent)}${p.stale ? ' old' : ''}">${winShort(w.name)} ${Math.round(w.usedPercent)}%</span>`).join(' ');
}
const ioLine = (e) => `in ${fmtTok(e.input ?? e.in)} &middot; out ${fmtTok(e.output ?? e.out)}`;
const tokIO = (e) => `${fmtTok(e.total ?? e.tokens)} tok &middot; in ${fmtTok(e.input ?? e.in)} &middot; out ${fmtTok(e.output ?? e.out)}`;
// Burn-rate projection for one quota window: where usage lands at the reset if it keeps this pace.
const WIN_MIN = { '5h': 300, week: 10080, month: 43200 };
const fmtMin = (m) => { m = Math.max(0, Math.round(m)); const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60); return d ? `${d}d ${h}h` : h ? `${h}h ${m % 60}m` : `${m}m`; };
function paceOf(w) {
  const total = w.minutes || WIN_MIN[w.name];
  if (!total || w.usedPercent == null || !w.resetsAt || w.expired) return null;
  const left = (w.resetsAt * 1000 - Date.now()) / 60000, el = total - left;
  if (left <= 0 || el <= 0) return null;
  const frac = Math.min(1, el / total), rate = w.usedPercent / el;
  const toFull = rate > 0 ? (100 - w.usedPercent) / rate : Infinity;
  return { frac, left, proj: frac >= 0.05 ? w.usedPercent / frac : null, toFull, runsOut: frac >= 0.05 && toFull < left };
}
function quotaPaceHtml(q, onlyAgent) {
  const plans = (q?.plans || []).filter((p) => !onlyAgent || p.plan === onlyAgent);
  if (!plans.length) return '<div class="dim">no quota reading yet</div>';
  return plans.map((p) => {
    const head = `<div class="u1"><i class="adot ${escapeHtml(p.plan)}"></i><b>${escapeHtml(p.label || p.plan)}</b></div>`;
    if (!p.windows?.length) return `<div class="urow">${head}<div class="u2 uo">${escapeHtml(/login|expired/i.test(p.error || '') ? 'login expired, open mcode once to refresh' : (p.error || 'no reading yet'))}</div></div>`;
    const rows = p.windows.map((w) => {
      if (w.usedPercent == null) return `<div class="qp"><span class="qn">${escapeHtml(w.name)}</span><span class="qb na"></span><span class="qt dim">${w.unlimited ? 'unlimited' : 'unknown'}</span></div>`;
      const pc = paceOf(w), used = Math.min(100, w.usedPercent);
      const lvl = qLevel(w.usedPercent) === 'na' ? 'ok' : qLevel(w.usedPercent);   // from what is used, not a forecast
      const verdict = resetText(w);
      return `<div class="qp"><span class="qn">${escapeHtml(w.name)}</span><span class="qb ${lvl}"><i style="width:${used}%"></i>${pc ? `<u style="left:${Math.round(pc.frac * 100)}%" title="time elapsed in this window"></u>` : ''}</span><span class="qv ${lvl}">${Math.round(w.usedPercent)}%</span></div><div class="u2 qverdict">${verdict}</div>`;
    }).join('');
    return `<div class="urow">${head}${rows}${p.accounts ? accountsHtml(p.accounts) : ''}</div>`;
  }).join('');
}
function accountsHtml(accts) {
  return `<div class="u2 qaccts">${accts.map((a) => {
    const w = (a.windows || []).map((x) => `${x.name} ${x.usedPercent == null ? '?' : Math.round(x.usedPercent) + '%'}`).join(' · ') || 'no reading';
    const st = a.exhausted ? `used up${a.reset ? `, back ${new Date(a.reset).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}` : w;
    return `<div class="qacct${a.active ? ' on' : ''}${a.exhausted ? ' out' : ''}"><b>${a.active ? '&#9679; ' : ''}${escapeHtml(a.label)}</b> <span class="dim">${escapeHtml(st)}</span>${a.active ? '' : ` <button class="sbtn" data-acct-use="${escapeHtml(a.id)}">Use</button>`}</div>`;
  }).join('')}<div class="dim">New sessions take the first account with headroom; a session stopped on a limit moves to the next. "Use" pins one account; <button class="sbtn" data-acct-auto="on">Auto</button> goes back to rotating.</div></div>`;
}
// ---- usage views: Over time (stacked bars) and Trending (sparklines) ----
const PAL = ['#c678dd', '#f5b942', '#ef8a52', '#5aa9e6', '#6ed1c0'];
const chip = (attr, val, cur, label) => `<button class="mchip${val === cur ? ' on' : ''}" data-${attr}="${val}">${label}</button>`;
function overTimeHtml(u, tab, ui) {
  const dm = dimData(u, ui.dim, u.perSession);
  if (!dm) return '<div class="sheet-empty">model split needs the updated ghosty-usage tailer (restart the unit)</div>';
  const val = (e) => e.total || 0, fmtV = fmtTok;   // tokens only: cost lives in Jev (real money) and the subscriptions
  const today = tab === 'today';
  const days = today ? lastDays(1) : lastDays(ui.range);
  const totals = new Map();
  for (const d of days) for (const [k, e] of Object.entries(dm[d] || {})) totals.set(k, (totals.get(k) || 0) + val(e));
  const ranked = [...totals].filter(([, v]) => v > 0).sort((x, y) => y[1] - x[1]).map(([k]) => k);
  const top = ranked.slice(0, 5);
  const colorOf = (k) => (k === OTHERS ? OTHER_C : PAL[top.indexOf(k)] || OTHER_C);
  const nameOf = (k) => (k === OTHERS ? 'others' : k);
  const segsOf = (d) => {
    const g = new Map();
    for (const [k, e] of Object.entries(dm[d] || {})) { const kk = top.includes(k) ? k : OTHERS; g.set(kk, (g.get(kk) || 0) + val(e)); }
    return [...top, OTHERS].filter((k) => g.get(k) > 0).map((k) => ({ k, v: g.get(k) }));
  };
  const dayTotal = (d) => segsOf(d).reduce((s, x) => s + x.v, 0);
  const seg = (s, h) => `<i class="cseg" style="${h != null ? `height:${h}%` : `flex:${s.v}`};background:${colorOf(s.k)}" title="${escapeHtml(nameOf(s.k))} ${fmtV(s.v)}"></i>`;
  const sel = today ? days[0] : (days.includes(ui.selDay) ? ui.selDay : days[days.length - 1]);
  let chart;
  if (today) {
    chart = `<div class="cone">${segsOf(sel).map((s) => seg(s)).join('') || '<span class="dim">no usage today</span>'}</div>`;
  } else {
    const max = niceMax(Math.max(...days.map(dayTotal), 0));
    const lines = [1, 0.5, 0].map((f) => `<div class="oline" style="bottom:calc(18px + (100% - 18px) * ${f})"><span>${f ? fmtV(max * f) : '0'}</span></div>`).join('');
    chart = `<div class="oplot">${lines}<div class="obars">${days.map((d) => {
      const t = dayTotal(d);
      return `<button class="ocol${d === sel ? ' sel' : ''}" data-cday="${d}"><span class="owrap"><span class="ostack" style="height:${t ? Math.max(1, (t / max) * 100) : 0}%">${segsOf(d).slice().reverse().map((s) => seg(s, (s.v / t) * 100)).join('')}</span></span><span class="ox">${days.length > 8 ? d.slice(8) : d.slice(5)}</span></button>`;
    }).join('')}</div></div>`;
  }
  const ss = segsOf(sel), st = ss.reduce((s, x) => s + x.v, 0);
  const panel = `<div class="opanel"><div class="ophead"><b>${new Date(sel + 'T12:00:00Z').toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}</b><span class="grow"></span><b>${fmtV(st)}</b></div>${
    ss.map((s) => `<div class="cleg"><i style="background:${colorOf(s.k)}"></i><span>${escapeHtml(nameOf(s.k))}</span><span class="grow"></span><span class="dim">${st ? Math.round((s.v / st) * 100) : 0}%</span><b>${fmtV(s.v)}</b></div>`).join('') || '<div class="dim">no usage that day</div>'}</div>`;
  const ctrl = `<div class="octrl">${['model', 'project', 'agent'].map((x) => chip('dim', x, ui.dim, x)).join('')}${today ? '' : `<span class="grow"></span>${chip('range', '7', String(ui.range), '7d')}${chip('range', '14', String(ui.range), '14d')}`}</div>`;
  const legend = `<div class="clegend">${[...top, ...(ranked.length > top.length ? [OTHERS] : [])].map((k) => `<span class="lg"><i style="background:${colorOf(k)}"></i>${escapeHtml(nameOf(k))}</span>`).join('')}</div>`;
  return `<div class="ot">${ctrl}<div class="ohead"><b>${fmtV([...totals.values()].reduce((s, v) => s + v, 0))}</b><span class="dim">${today ? 'today (UTC)' : `last ${days.length} days`}</span></div>${chart}${legend}${panel}</div>`;
}
function trendHtml(u, tab, ui) {
  const dm = u.perDayModel;
  if (!dm) return '<div class="sheet-empty">needs the updated ghosty-usage tailer (restart the unit)</div>';
  const val = (e) => e.total || 0, fmtV = fmtTok;   // trending is by tokens only, never price (unpriced models count too)
  const rows = modelTrend(dm, lastDays(14));
  const ctrl = '<div class="octrl"><span class="dim">tokens &middot; last 7 days vs the 7 before</span></div>';
  return `<div class="ot">${ctrl}${rows.map((r) => `<div class="trow"><i class="adot ${escapeHtml(r.agent)}"></i><div class="tn"><b>${escapeHtml(displayModelName(r.m))}</b><div class="u2">${escapeHtml(providerLabel(providerOfModel(r.m)))}</div></div>${sparkSvg(r.series, r.delta != null && r.delta < 0 ? OTHER_C : '#6ed1c0', { w: 84, h: 26, stroke: '1.6' })}<div class="tv"><b>${fmtV(r.total)}</b><div class="u2 ${r.delta == null ? '' : r.delta >= 0 ? 'up' : 'dn'}">${r.delta == null ? (r.cur > 0 ? 'new' : '') : `${r.delta >= 0 ? '▲' : '▼'} ${Math.abs(Math.round(r.delta))}%`}</div></div></div>`).join('') || '<div class="dim">no usage</div>'}</div>`;
}
// Output speed (owner 2026-12-03): output tok/s of one API call, per provider and per model, from the tailer's
// stored speed block (usage/speed.js). sp = speedRows(summary, tab) or null (an older tailer).
function speedSectionHtml(sp) {
  if (!sp) return '<div class="dim">needs the updated ghosty-usage tailer (restart the unit)</div>';
  const v = (x) => (x == null ? '&mdash;' : escapeHtml(fmtTok(x)));
  const table = (title, rows) => `<div class="urow"><div class="u1"><b>${escapeHtml(title)}</b></div></div>
    <div class="trow"><div class="tn"><span class="dim">name</span></div><div class="tv"><span class="dim">slow</span></div><div class="tv"><span class="dim">median</span></div><div class="tv"><span class="dim">fast</span></div></div>
    ${rows.map((e) => `<div class="trow"><div class="tn"><b>${escapeHtml(displayModelName(e.name))}</b><div class="u2">${escapeHtml(fmtTok(e.calls))} call${e.calls === 1 ? '' : 's'} &middot; avg ${v(e.avg)}</div></div><div class="tv"><b>${v(e.slow)}</b></div><div class="tv"><b>${v(e.median)}</b></div><div class="tv"><b>${v(e.fast)}</b></div></div>`).join('') || '<div class="dim">no measured call</div>'}`;
  const models = sp.models.slice(0, 20);
  const left = sp.models.length - models.length;
  return `<div class="urow"><div class="u2">output ${escapeHtml(sp.unit)} per API call, request to last token &middot; slow / fast = 10th / 90th percentile</div></div>`
    + table('Agents', sp.providers) + table('Models', models)
    + (left > 0 ? `<div class="urow"><div class="u2">${left} more model${left === 1 ? '' : 's'}</div></div>` : '');
}
// headline for Overview: cost, change vs the previous period, and what that is worth against the flat subscriptions
function valueHtml(u, tab) {
  const today = tab === 'today', tk = (d) => (u.perDay?.[d]?.total) || 0;
  const days = lastDays(14), sum = (ds) => ds.reduce((s, d) => s + tk(d), 0);
  const cur = today ? tk(days[13]) : sum(days.slice(7)), prev = today ? tk(days[12]) : sum(days.slice(0, 7));
  const diff = cur - prev;
  const delta = prev || cur ? `<span class="${diff >= 0 ? 'up' : 'dn'}">${diff >= 0 ? '\u25B2' : '\u25BC'} ${escapeHtml(fmtTok(Math.abs(diff)))}</span> <span class="dim">vs ${today ? 'yesterday' : 'the previous 7 days'}</span>` : '';
  return `<div class="uval"><div class="u1"><b class="big">${fmtTok(cur)}</b><span class="dim">tokens ${today ? 'today' : 'in the last 7 days'}</span></div><div class="u2">${delta}</div></div>`;
}
// ui = { f: {agent, project, q}, open: {agent, project, session, day}, openAgents: Set }
function usageHtml(u, tab, ui) {
  const today = tab === 'today';
  if (today && !summaryFresh(u, Date.now())) return '<div class="sheet-empty">no usage today yet (summary is from an earlier day)</div>';
  if (today && !u.today) return '<div class="sheet-empty">today needs the updated ghosty-usage tailer (restart the unit)</div>';
  const src = today ? u.today : u;
  const { agent: fa, project: fp, q } = ui.f;
  const tokenLine = (e) => tokLine(e, ui.ioOnly);
  const filtered = !!(fa || fp || q);
  const allRows = sessionRows(u, tab).sort((x, y) => (!!y.outlier - !!x.outlier) || (y.tokens - x.tokens));
  const rows = allRows.filter((r) => (!fa || r.agent === fa) && (!fp || r.project === fp) && (!q || r.session === q));
  const live = (name) => !!state.status[name];
  const chev = (on) => `<i class="uch${on ? ' on' : ''}"></i>`;
  const sec = (key, title, count, right, inner) => `<div class="usec-wrap"><button class="usec" data-sec="${key}">${chev(ui.open[key])}<span>${title}</span><span class="dim">${count}</span><span class="grow"></span>${right === undefined ? '' : right}</button>${ui.open[key] ? `<div class="usec-body">${inner}</div>` : ''}</div>`;

  // totals: the summary's own, or the sum of the filtered sessions
  let total = today ? u.today.total : u.total;
  if (filtered) {
    total = { cost: sumCost(rows) ?? 0, unpriced: rows.every((r) => r.cost == null) && rows.length ? 1 : 0, turns: rows.reduce((s, r) => s + r.turns, 0),
      input: rows.reduce((s, r) => s + r.in, 0), output: rows.reduce((s, r) => s + r.out, 0),
      total: rows.reduce((s, r) => s + r.tokens, 0),
      cache_read: rows.reduce((s, r) => s + r.cr, 0), cache_creation: rows.reduce((s, r) => s + r.cw, 0) };
  }
  const totCost = total.cost === 0 && total.unpriced > 0 ? null : total.cost;
  const totalHtml = `<div class="utot"><span class="dim">${today ? 'today (UTC day)' : `last ${u.windowDays} days`}${filtered ? ' &middot; filtered' : ''} &middot; ${total.turns ?? 0} turns</span><br>${tokenLine(total)}</div>`;

  // agents (with their models nested); derived from the filtered sessions when a project/session filter is on
  const narrowed = !!(fp || q);
  let agents = (narrowed ? groupRows(rows, 'agent') : topEntries(src.perAgent).filter((a) => !fa || a.name === fa)).sort(byTok);
  const modelsOf = (a) => (narrowed
    ? a.models.map((m) => ({ name: m, nocost: true }))
    : topEntries(src.perModel).filter((m) => (m.agent || modelAgent(m.name)) === a.name).sort(byTok));
  const agentHtml = agents.map((a) => {
    const on = ui.openAgents.has(a.name), ms = modelsOf(a);
    return `<div class="urow ag"><div class="u1 tog" data-agent="${escapeHtml(a.name)}">${chev(on)}<i class="adot ${escapeHtml(a.name)}"></i><b>${escapeHtml(a.name)}</b><span class="dim">${ms.length} model${ms.length === 1 ? '' : 's'}</span><span class="grow"></span><b class="tk">${fmtTok(a.total)}</b></div>
      <div class="u2">${escapeHtml((SUBSCRIPTION[a.name] || 'subscription ?').replace(/\s*\d+\s*EUR\/month/i, ''))} &middot; ${quotaOfAgent(a.name)}</div>
      <div class="u2">${tokenLine(a)}</div>
      ${on ? `<div class="umodels">${ms.map((m) => `<div class="urow sub"><div class="u1"><b>${escapeHtml(displayModelName(m.name, a.name))}</b><span class="grow"></span>${m.nocost ? '' : `<b class="tk">${fmtTok(m.total)}</b>`}</div>${m.nocost ? '' : `<div class="u2">${ioLine(m)}</div>`}</div>`).join('') || '<div class="dim">none</div>'}</div>` : ''}</div>`;
  }).join('') || '<div class="dim">none</div>';

  const projects = (fa || q ? groupRows(rows, 'project') : topEntries(src.perProject)).filter((p) => !fp || p.name === fp).sort(byTok).slice(0, 12);
  const projHtml = projects.map((p) => `<div class="urow"><div class="u1"><b>${escapeHtml(p.name)}</b><span class="grow"></span><b class="tk">${fmtTok(p.total)}</b></div><div class="u2">${ioLine(p)}</div></div>`).join('') || '<div class="dim">none</div>';

  const shown = rows.slice(0, 40);
  const sessHtml = shown.map((r) => `<div class="urow${live(r.session) ? ' go' : ''}${r.outlier ? ' out' : ''}" ${live(r.session) ? `data-open="${escapeHtml(r.session)}"` : ''}>
      <div class="u1">${r.outlier ? `<span class="uw" title="outlier">${icon('alert', 12)}</span>` : ''}<i class="adot ${escapeHtml(r.agent)}"></i><b>${escapeHtml(r.session)}</b><span class="grow"></span><b class="tk">${fmtTok(r.tokens)}</b></div>
      <div class="u2">${escapeHtml(r.project)} &middot; ${ioLine({ in: r.in, out: r.out })}</div>
      ${r.outlier ? `<div class="u2 uo">outlier: ${escapeHtml(String(r.outlier).split(':')[0])}</div>` : ''}</div>`).join('') || '<div class="dim">no session matches</div>';

  const jevRow = !filtered && ui.jev ? jevRowHtml(ui.jev, tab, ui.openAgents.has('jev'), chev) : '';
  if (ui.view === 'time') return overTimeHtml(u, tab, ui);
  if (ui.view === 'trend') return trendHtml(u, tab, ui);
  if (ui.view === 'sessions') {
    return sec('project', 'Projects', projects.length, undefined, projHtml)
      + sec('session', 'Sessions', `${shown.length}${rows.length > shown.length ? ` of ${rows.length}` : ''}`, undefined, sessHtml);
  }
  const mgrBlock = (!filtered && tab === 'today' && ui.score) ? managerBlockHtml(ui.score.today, ui.score.days, { fmtTok, fmtUsd, costOrNull: (e) => e, bugs: ui.score.bugs }) : '';
  const sp = speedRows(u, tab);
  return mgrBlock
    + valueHtml(u, tab)
    + sec('quota', 'Quota &amp; pace', '', undefined, quotaPaceHtml(state.quota, fa) + (filtered ? '' : creditRowHtml(ui.jev?.credits)))
    + sec('agent', 'Agents &amp; models', agents.length + (jevRow ? 1 : 0), undefined, agentHtml + jevRow)
    + sec('speed', 'Output speed', sp ? `${sp.providers.length} provider${sp.providers.length === 1 ? '' : 's'}` : '', sp ? `<b class="tk">${escapeHtml(sp.unit)}</b>` : '', speedSectionHtml(sp))
    + sec('total', 'Total', '', `<b class="tk">${fmtTok(total.total)}</b>`, totalHtml);
}
function openUsage() {
  openSheet('Usage · API-equivalent', ({ body, foot, close }) => {
    body.closest('.sheet').classList.add('usage');
    foot.classList.remove('hidden');
    foot.innerHTML = `${state.links?.langfuse ? `<a class="sbtn lf" href="${escapeHtml(state.links.langfuse)}" target="_blank" rel="noopener"><img src="/langfuse.svg" width="16" height="16" alt="">Langfuse</a>` : ''}<span class="grow"></span><button class="sbtn" data-a="close">close</button>`;
    foot.onclick = (e) => { if (e.target.closest('[data-a="close"]')) close(); };
    const ui = { f: { agent: '', project: '', q: '' }, open: { chart: true, total: true, quota: true, agent: true, project: true, session: true, day: true, speed: true }, openAgents: new Set(), metric: 'total', dim: 'model', range: 7, selDay: null, view: lsGet('ghosty.usageView', 'overview'), ioOnly: lsGet('ghosty.usageIoOnly', '0') === '1' };
    let tab = 'today', data = null;
    body.innerHTML = `<div class="utabs"><button class="sbtn on" data-tab="today">Today</button><button class="sbtn" data-tab="14d">14 days</button></div>
      <div class="uviews"><button data-view="overview">Overview</button><button data-view="time">Over time</button><button data-view="trend">Trending</button><button data-view="sessions">Sessions</button><button data-io-toggle>in + out only</button></div>
      <div class="ufilters"><select data-dd data-f="agent" aria-label="Filter by agent"><option value="">all agents</option></select><select data-dd data-f="project" aria-label="Filter by project"><option value="">all projects</option></select><div class="ucombo"><button type="button" class="ucb" data-combo aria-label="Filter by session"><span class="ucl">all sessions</span></button><div class="ucpanel hidden"><input class="ucs" type="search" placeholder="search session…" aria-label="Search sessions"><div class="uclist"></div></div></div></div>
      <div class="ucontent"><div class="sheet-empty">loading…</div></div>`;
    const content = body.querySelector('.ucontent');
    const fillOptions = () => {
      const rows = sessionRows(data, tab);
      const set = (sel, vals) => {
        const cur = ui.f[sel.dataset.f];
        const list = [...new Set(vals)].sort();
        if (cur && !list.includes(cur)) list.push(cur);
        sel.innerHTML = `<option value="">all ${sel.dataset.f === 'agent' ? 'agents' : 'projects'}</option>` + list.map((v) => `<option value="${escapeHtml(v)}"${v === cur ? ' selected' : ''}>${escapeHtml(v)}</option>`).join('');
      };
      set(body.querySelector('[data-f="agent"]'), rows.map((r) => r.agent));
      set(body.querySelector('[data-f="project"]'), rows.map((r) => r.project));
      combo.names = [...new Set(rows.map((r) => r.session))].sort((x, y) => x.localeCompare(y, undefined, { numeric: true }));
      drawCombo();
    };
    const combo = { names: [], term: '' };
    const drawCombo = () => {
      const cur = ui.f.q, term = combo.term.toLowerCase();
      body.querySelector('.ucl').textContent = cur || 'all sessions';
      body.querySelector('.ucb').classList.toggle('sel', !!cur);
      const items = [''].concat(combo.names).filter((n) => !n || !term || n.toLowerCase().includes(term));
      body.querySelector('.uclist').innerHTML = items.map((n) => `<button type="button" class="uci${n === cur ? ' on' : ''}" data-session-pick="${escapeHtml(n)}">${n ? escapeHtml(n) : 'all sessions'}</button>`).join('') || '<div class="dim">no match</div>';
    };
    const closeCombo = () => body.querySelector('.ucpanel').classList.add('hidden');
    const draw = () => {
      for (const b of body.querySelectorAll('[data-tab]')) b.classList.toggle('on', b.dataset.tab === tab);

      for (const b of body.querySelectorAll('[data-view]')) b.classList.toggle('on', b.dataset.view === ui.view);
      body.querySelector('[data-io-toggle]')?.classList.toggle('on', ui.ioOnly);
      body.querySelector('.ufilters').classList.toggle('hidden', !['overview', 'sessions'].includes(ui.view));
      content.innerHTML = data ? usageHtml(data, tab, ui) : '<div class="sheet-empty">loading…</div>';
    };
    const loadScore = () => fetch('/api/manager/scorecard?days=7').then(okJson).then((sc) => { ui.score = sc; }).catch(() => {}).finally(() => draw());
    const loadJev = () => fetch('/api/jev-ai').then(okJson).then((jv) => { ui.jev = jv; }).catch(() => {}).finally(() => draw());
    body.onclick = (e) => {
      const cb = e.target.closest('[data-combo]');
      if (cb) {
        const p = body.querySelector('.ucpanel'), open = p.classList.contains('hidden');
        p.classList.toggle('hidden', !open);
        if (open) { combo.term = ''; body.querySelector('.ucs').value = ''; drawCombo(); body.querySelector('.ucs').focus(); }
        return;
      }
      const pick = e.target.closest('[data-session-pick]');
      if (pick) { ui.f.q = pick.dataset.sessionPick; closeCombo(); drawCombo(); draw(); return; }
      if (!e.target.closest('.ucpanel')) closeCombo();
      const t = e.target.closest('[data-tab]');
      if (t) { tab = t.dataset.tab; if (data) fillOptions(); draw(); return; }
      const vw = e.target.closest('[data-view]');
      if (vw) { ui.view = vw.dataset.view; lsSet('ghosty.usageView', ui.view); draw(); return; }
      if (e.target.closest('[data-io-toggle]')) { ui.ioOnly = !ui.ioOnly; lsSet('ghosty.usageIoOnly', ui.ioOnly ? '1' : '0'); draw(); return; }
      const cd = e.target.closest('[data-cday]');
      if (cd) { ui.selDay = cd.dataset.cday; draw(); return; }
      const mt = e.target.closest('[data-metric]');
      if (mt) { ui.metric = mt.dataset.metric; draw(); return; }
      const dmn = e.target.closest('[data-dim]');
      if (dmn) { ui.dim = dmn.dataset.dim; draw(); return; }
      const rg = e.target.closest('[data-range]');
      if (rg) { ui.range = Number(rg.dataset.range); draw(); return; }
      const s = e.target.closest('[data-sec]');
      if (s) { ui.open[s.dataset.sec] = !ui.open[s.dataset.sec]; draw(); return; }
      const g = e.target.closest('[data-agent]');
      if (g) { const n = g.dataset.agent; if (!ui.openAgents.delete(n)) ui.openAgents.add(n); draw(); return; }
      const o = e.target.closest('[data-open]');
      if (o) { close(); focusSession(o.dataset.open); openCard(o.dataset.open); }
    };
    body.oninput = (e) => {
      if (e.target.classList.contains('ucs')) { combo.term = e.target.value.trim(); drawCombo(); return; }
      const f = e.target.dataset.f; if (!f) return; ui.f[f] = e.target.value.trim(); draw();
    };
    draw();
    loadJev();
    loadScore();
    if (openUsage.tab === 'jev') { ui.view = 'overview'; ui.openAgents.add('jev'); draw(); }
    fetch('/api/usage').then(okJson).then((j) => { data = j; fillOptions(); draw(); })
      .catch(() => { content.innerHTML = '<div class="sheet-empty">no usage summary yet (is the ghosty-usage unit running?)</div>'; });
  });
}
els.usageBtn.onclick = openUsagePage;   // one entry: the full page; the compact sheet is its "classic view" button
$('#botScoringBtn').onclick = () => openPageById('botscoring');   // the dedicated Bot scoring page (public/bot-scoring.html)
$('#discoveryBtn').onclick = () => openPageById('discovery');   // the dedicated Discovery page (public/discovery.html)

// ----- Usage & cost page (/?usage-page=1, alias /?usage=1): public/usage-view.js is loaded on first use.
// The sheet above stays as it was; this is the readable full-width version (owner request 2026-10-21: "usage and cost is too small").
async function openUsagePage() {
  let uv;
  try { uv = await import('/usage-view.js'); } catch { toast('usage page unavailable', 2500); return; }
  openSheet('Usage & cost', ({ body, foot, close }) => {
    body.closest('.sheet').classList.add('usage', 'uv-sheet');
    foot.classList.remove('hidden');
    foot.innerHTML = '<button class="sbtn" data-a="refresh">refresh</button><button class="sbtn" data-a="classic" title="The compact sheet with the Langfuse link">classic view</button><span class="grow"></span><button class="sbtn" data-a="close">close</button>';

    // ui is the page's own view state; tab/view survive a reload through localStorage like the sheet's
    const ui = {
      view: lsGet('ghosty.usageView', 'overview'),
      dim: lsGet('ghosty.usageDim', 'provider'),
      dimSpeed: lsGet('ghosty.usageDimSpeed', 'provider'),
      range: Number(lsGet('ghosty.usageRange', '7')) || 7,
      selDay: null,
      f: { agent: '', project: '', q: '' },
      openAgents: new Set(),
      open: new Set(lsGet('ghosty.usageOpen', ['models', 'speed'])),
    };
    let tab = lsGet('ghosty.usageTab', 'today') === '14d' ? '14d' : 'today';
    // the page keeps the last usage payload: it paints those numbers at once and refreshes them behind (owner 2026-12-03)
    const cached = uv.cachedUsage();
    const v = { usage: cached?.data || null, score: null, jev: null, quota: state.quota, grokbot: null, rows: [], poll: null, armed: false, loaded: !!cached?.data };

    const live = (name) => !!state.status?.[name];
    const rows = () => (v.usage ? sessionRows(v.usage, tab) : []);
    const sortRows = (rs) => rs.sort((x, y) => (!!y.outlier - !!x.outlier) || (y.tokens - x.tokens));

    const saveOpen = () => lsSet('ghosty.usageOpen', [...ui.open]);

    const fillOptions = () => {
      const rs = rows();
      for (const sel of body.querySelectorAll('[data-f]')) {
        const key = sel.dataset.f;
        const vals = [...new Set(rs.map((r) => (key === 'q' ? r.session : r[key])))].sort();
        const cur = ui.f[key];
        if (cur && !vals.includes(cur)) vals.push(cur);
        sel.innerHTML = `<option value="">all ${key === 'agent' ? 'agents' : key === 'project' ? 'projects' : 'sessions'}</option>`
          + vals.map((x) => `<option value="${escapeHtml(x)}"${x === cur ? ' selected' : ''}>${escapeHtml(x)}</option>`).join('');
      }
    };

    const paint = () => {
      if (!v.usage) { body.innerHTML = `<div class="uv-empty">${v.loaded ? 'no usage summary yet — the ghosty-usage tailer has not written one; use refresh in a minute' : 'loading…'}</div>`; return; }
      const r = sortRows(rows().filter((x) => (!ui.f.agent || x.agent === ui.f.agent) && (!ui.f.project || x.project === ui.f.project) && (!ui.f.q || x.session === ui.f.q)));
      body.innerHTML = uv.pageHtml({
        usage: v.usage, tab, score: v.score, jev: v.jev, quota: v.quota, grokbot: v.grokbot,
        ui, rows: r, live, links: state.links || {},
      });
      fillOptions();
    };

    const getJson = (url) => fetch(url).then((r) => (r.status === 304 ? uv.NOT_MODIFIED : (r.ok ? r.json() : null)));
    // the scorecard and the Jev tab feed the quality and credits rows; either may be missing or slow, and neither holds back the page
    const load = () => uv.loadFeeds(getJson, v, () => { v.quota = state.quota; if (body.isConnected) paint(); });

    foot.onclick = (e) => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (a === 'close') { clearInterval(v.poll); close(); } else if (a === 'refresh') load(); else if (a === 'classic') { clearInterval(v.poll); openUsage(); }
    };

    body.addEventListener('click', (e) => {
      const s = e.target.closest('[data-section]');
      if (s) { const k = s.dataset.section; if (!ui.open.delete(k)) ui.open.add(k); saveOpen(); paint(); return; }
      const t = e.target.closest('[data-tab]');
      if (t) { tab = t.dataset.tab; lsSet('ghosty.usageTab', tab); ui.selDay = null; paint(); return; }
      const gb = e.target.closest('[data-gbwin]');
      if (gb) { ui.gbWindow = gb.dataset.gbwin; paint(); return; }
      const vw = e.target.closest('[data-view]');
      if (vw) { ui.view = vw.dataset.view; lsSet('ghosty.usageView', ui.view); paint(); return; }
      const cd = e.target.closest('[data-cday]');
      if (cd) { ui.selDay = ui.selDay === cd.dataset.cday ? null : cd.dataset.cday; paint(); return; }
      const td = e.target.closest('[data-tdim]');
      if (td) { ui.trendDim = td.dataset.tdim; ui.trendPick = new Set(); paint(); return; }
      const tm = e.target.closest('[data-tpick]');
      if (tm) { ui.trendPick ||= new Set(); const k = tm.dataset.tpick; if (!ui.trendPick.delete(k)) ui.trendPick.add(k); paint(); return; }
      const dmn = e.target.closest('[data-dim]');
      if (dmn) { ui.dim = dmn.dataset.dim; lsSet('ghosty.usageDim', ui.dim); paint(); return; }
      const dsp = e.target.closest('[data-dim-speed]');
      if (dsp) { ui.dimSpeed = dsp.dataset.dimSpeed; lsSet('ghosty.usageDimSpeed', ui.dimSpeed); paint(); return; }
      const rg = e.target.closest('[data-range]');
      if (rg) { ui.range = Number(rg.dataset.range); lsSet('ghosty.usageRange', String(ui.range)); paint(); return; }
      const ag = e.target.closest('.uv-tr[data-agent]');
      if (ag) { const n = ag.dataset.agent; if (!ui.openAgents.delete(n)) ui.openAgents.add(n); paint(); return; }
      const o = e.target.closest('[data-open]');
      if (o) { clearInterval(v.poll); close(); focusSession(o.dataset.open); openCard(o.dataset.open); }
    });
    body.addEventListener('change', (e) => {
      const f = e.target.closest('[data-f]');
      if (f) { ui.f[f.dataset.f] = f.value; paint(); }
    });

    paint();
    load();
    // the summary is rewritten every minute: a poll a minute is enough, and it asks conditionally (304 = nothing new)
    v.poll = setInterval(() => { if (!body.isConnected) clearInterval(v.poll); else load(); }, 60000);
  });
}

// ----- Jev decisions page (⋮ menu, /?decisions=1) -----
function openDecisions() {
  openSheet('Jev decisions', ({ body, foot, close }) => {
    body.closest('.sheet').classList.add('usage');
    foot.classList.remove('hidden');
    foot.innerHTML = `<a class="sbtn" href="#" data-a="tab">Jev &amp; AI usage</a><span class="grow"></span><button class="sbtn" data-a="close">close</button>`;
    foot.onclick = (e) => {
      if (e.target.closest('[data-a="close"]')) close();
      else if (e.target.closest('[data-a="tab"]')) { e.preventDefault(); close(); openUsage.tab = 'jev'; openUsage(); openUsage.tab = null; }
    };
    const f = { usage: '', ok: '', hasOutcome: '', minConf: '' };
    let d = null, openId = null, usages = [], busy = false, err = null;
    body.innerHTML = '<div class="dfilterbox"></div><div class="dlist"><div class="sheet-empty">loading…</div></div>';
    const box = body.querySelector('.dfilterbox'), list = body.querySelector('.dlist');
    const paint = () => {
      box.innerHTML = filtersHtml(usages, f);
      list.innerHTML = err ? `<div class="sheet-empty">${escapeHtml(err)}</div>` : d ? decisionsHtml(d, { live: (n) => !!state.status[n], openId }) : '<div class="sheet-empty">loading…</div>';
    };
    const load = async (more) => {
      if (busy) return; busy = true;
      const q = new URLSearchParams({ limit: '100', offset: more ? String(d.rows.length) : '0' });
      if (f.usage) q.set('usage', f.usage); if (f.ok) q.set('ok', f.ok); if (f.hasOutcome) q.set('has_outcome', f.hasOutcome); if (f.minConf) q.set('min_conf', f.minConf);
      try {
        const j = await fetch(`/api/decisions?${q}`).then(okJson);
        d = more && d ? { ...j, rows: d.rows.concat(j.rows) } : j; err = null;
        for (const r of j.rows) if (r.usage && !usages.includes(r.usage)) usages.push(r.usage);
        usages.sort();
      } catch (e) { err = `decisions unavailable (${e})`; }
      busy = false; paint();
    };
    body.onchange = (e) => { const k = e.target.dataset.df; if (!k) return; f[k] = e.target.value; d = null; paint(); load(false); };
    body.onclick = (e) => {
      if (e.target.closest('[data-dmore]')) { load(true); return; }
      const row = e.target.closest('[data-did]');
      if (!row) return;
      const n = row.dataset.dsession;
      if (n !== undefined) {
        if (state.status[n]) { close(); focusSession(n); openCard(n); return; }
        openId = openId === row.dataset.did ? null : row.dataset.did; paint(); if (openId && !d.rows.find((r) => r.id === openId)?.stop) toast('session is not running', 2500);
      }
    };
    paint(); load(false);
  });
}


// ----- V2 Tasks view (⋮ menu; the server answers 404 unless GHOSTY_V2=1) -----
function openTasks() {
  openSheet('V2 tasks', ({ body, foot, close }) => {
    body.closest('.sheet').classList.add('tasks');
    foot.classList.remove('hidden');
    foot.innerHTML = '<span class="grow"></span><button class="sbtn" data-a="close">close</button>';
    foot.onclick = (e) => { if (e.target.closest('[data-a="close"]')) close(); };
    const v = { page: 'list', id: null, tasks: null, approvals: [], task: null, err: null, last: '' };
    const api = async (path, opt) => {
      const r = await fetch(path, opt && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(opt) });
      const j = await readJson(r);
      if (!r.ok) throw Object.assign(new Error(j.error || `HTTP ${r.status}`), { status: r.status });
      return j;
    };
    const bar = () => (v.page === 'list'
      ? '<div class="tk-bar"><button class="sbtn primary" data-tk-new>New task</button><button class="sbtn" data-tk-refresh>Refresh</button><button class="sbtn" data-tk-score>Scorecard</button></div>'
      : '<div class="tk-bar"><button class="sbtn" data-tk-back>Back to list</button></div>');
    const paint = () => {
      let h;
      if (v.err) h = `<div class="sheet-empty" role="alert">${escapeHtml(v.err)}</div>`;
      else if (v.page === 'new') h = '<div class="tk-bar"><button class="sbtn" data-tk-back>Back to list</button></div>' + newFormHtml();
      else if (v.page === 'detail') h = v.task ? bar() + detailHtml(v.task) : '<div class="sheet-empty">loading…</div>';
      else if (v.page === 'score') h = bar() + scorecardHtml(v.score);
      else h = v.tasks ? bar() + listHtml(v.tasks, v.approvals) : '<div class="sheet-empty">loading…</div>';
      if (h === v.last) return;
      const keep = document.activeElement?.closest?.('.tasks') ? document.activeElement.getAttribute('data-tk-open') : null;
      v.last = h; body.innerHTML = h;
      if (keep) body.querySelector(`[data-tk-open="${CSS.escape(keep)}"]`)?.focus();
    };
    const load = async () => {
      try {
        if (v.page === 'detail') v.task = (await api(`/api/v2/tasks/${encodeURIComponent(v.id)}`)).task;
        else if (v.page === 'score') v.score = (await api('/api/v2/scorecard')).scorecard;
        else if (v.page === 'list') { const j = await api('/api/v2/tasks'); v.tasks = j.tasks; v.approvals = j.approvals || []; }
        v.err = null;
      } catch (e) { v.err = e.status === 404 && v.page === 'list' ? 'The V2 engine is off. Start the server with GHOSTY_V2=1 to use tasks.' : `tasks unavailable: ${e.message}`; }
      paint();
    };
    const go = (page, id = null) => { v.page = page; v.id = id; v.err = null; v.task = null; paint(); load().then(() => (body.querySelector('button, textarea')?.focus())); };
    // modal semantics: Tab cycles inside the sheet (controls in the body and the foot), Escape is handled globally
    const sheet = body.closest('.sheet');
    sheet.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab') return;
      const f = [...sheet.querySelectorAll('button:not([disabled]), summary, textarea, input, a[href]')].filter((x) => x.offsetParent);
      if (!f.length) return;
      const first = f[0], last = f.at(-1);
      if (e.shiftKey && (document.activeElement === first || !sheet.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    body.onclick = async (e) => {
      const t = e.target.closest('button');
      if (!t) return;
      if (t.dataset.tkOpen) return go('detail', t.dataset.tkOpen);
      if ('tkNew' in t.dataset) return go('new');
      if ('tkScore' in t.dataset) { v.score = null; return go('score'); }
      if ('tkBack' in t.dataset || 'tkCancelNew' in t.dataset) return go('list');
      if ('tkRefresh' in t.dataset) return load();
      const act = async (fn) => { t.disabled = true; try { await fn(); } catch (er) { toast(er.message, 3500); } await load(); };
      if ('tkCancel' in t.dataset) { if (confirm('Cancel this task? Running work is stopped and the task cannot be resumed.')) act(() => api(`/api/v2/tasks/${encodeURIComponent(t.dataset.id)}/cancel`, {})); return; }
      for (const [flag, verb] of [['tkApprove', 'approve'], ['tkDeny', 'deny']]) {
        if (flag in t.dataset) {
          const sha = t.dataset.sha;
          act(() => api(`/api/v2/tasks/${encodeURIComponent(v.id)}/${verb}`, { action_id: t.dataset.aid, ...(sha ? { sha } : {}) }));
          return;
        }
      }
    };
    body.onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target, errEl = f.querySelector('[data-tk-err]');
      const goal = f.goal.value.trim(), repository = f.repository.value.trim();
      const argv = f.check.value.split('\n').map((x) => x.trim()).filter(Boolean);
      const spec = { goal, ...(repository ? { repository } : {}),
        ...(argv.length ? { acceptance_checks: [{ id: 'check-1', command: argv, expect: { exit: 0 }, evidence_type: 'exit_code', required: true }] } : {}),
        idempotency_key: `ui-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}` };
      try { const j = await api('/api/v2/tasks', spec); toast('task recorded (not started)', 2500); v.page = 'detail'; v.id = j.task.task_id; v.err = null; v.task = null; paint(); load(); }
      catch (er) { errEl.textContent = er.message; }
    };
    const timer = setInterval(() => { if (!body.isConnected) clearInterval(timer); else if (v.page !== 'new') load(); }, 5000);
    paint(); load().then(() => body.querySelector('button')?.focus());
  });
}
// The More menu has no V2 tasks entry any more (owner 2026-12-06): the view opens at /?tasks=1.

// ----- Sessions view (⋮ menu): GET /api/history, newest first, filters, load more, detail sheet. Cloud sessions (GET /api/cloud-sessions,
// read-only, docs/CLOUD.md) are rows of the same list with a cloud badge; the cloud badge filter shows only them (/?cloud=1 opens it so) -----
const HS_F0 = { where: '', provider: '', model: '', started_by: '', status: '', from: '', to: '' };
function openSessionHistory(start = {}) {
  openSheet('Sessions', ({ body, foot, close }) => {
    body.closest('.sheet').classList.add('history');
    foot.classList.remove('hidden');
    foot.innerHTML = '<span class="grow"></span><button class="sbtn" data-a="close">close</button>';
    foot.onclick = (e) => { if (e.target.closest('[data-a="close"]')) close(); };
    const v = { f: { ...HS_F0, ...start }, cloud: null, rows: [], total: 0, err: null, loading: true, seen: { provider: new Set(), model: new Set() }, openKeys: new Set() };
    const sel = state.active;   // the selected session's log: collapsed, loaded at once so opening it shows it
    body.innerHTML = (sel ? `<details class="hs-log"><summary>${icon('history', 13)} Selected session · <b>${escapeHtml(displayName(sel))}</b></summary><div class="hs-logbody"><div class="sheet-empty">loading…</div></div></details>` : '')
      + '<div class="hs-fwrap"></div><div class="hs-out"></div>';
    const fwrap = body.querySelector('.hs-fwrap'), out = body.querySelector('.hs-out'), logEl = body.querySelector('.hs-log');
    if (logEl) {
      // the last copy is shown first; the fresh one replaces it unless a row of the old one is being read
      const box = logEl.querySelector('.hs-logbody'), cached = sessionLogCache.get(sel);
      if (cached) box.innerHTML = cached;
      sessionLogHtml(sel).then((h) => { sessionLogCache.set(sel, h); if (!box.querySelector('details[open]')) box.innerHTML = h; })
        .catch((e) => { if (!cached) box.innerHTML = `<div class="sheet-empty">session log unavailable: ${escapeHtml(e.message)}</div>`; });
    }
    const paintFilters = () => { fwrap.innerHTML = hv.filtersHtml(v.f, { provider: v.seen.provider, model: v.seen.model }, cloudItems().length); };
    let shownCards = '';
    const cloudItems = () => hv.cloudMatch(v.cloud?.ok === false ? [] : v.cloud?.sessions, v.f);
    const cardsNow = () => (v.cloud?.sessions || []).map((c) => (c.url && cloudNameOf(c.url)) || '').join(',');
    const liveOf = (r) => r.end == null && state.sessions.some((s) => s.name === r.name);
    // the panel of a row is filled when the row is expanded (and for the rows that stay open across a repaint)
    const fillExp = (det) => {
      const box = det.querySelector('.hs-exp');
      if (!box || box.childElementCount) return;
      const r = v.rows[+det.dataset.hsItem];
      if (r) box.innerHTML = hv.detailHtml(r, { title: false, live: liveOf(r) });
    };
    const paint = () => {
      shownCards = cardsNow();
      const onlyCloud = v.f.where === 'cloud';
      const o = { openKeys: v.openKeys, cloud: cloudItems(), now: Date.now(), cardOf: cloudNameOf };
      if (onlyCloud) { out.innerHTML = v.cloud == null ? '<div class="sheet-empty">loading…</div>' : o.cloud.length ? hv.listHtml([], 0, o) : `<div class="sheet-empty">${escapeHtml(v.cloud.error || 'No cloud session matches.')}</div>`; return; }
      out.innerHTML = v.err ? `<div class="sheet-empty" role="alert">${escapeHtml(v.err)}</div>` : v.loading && !v.rows.length ? '<div class="sheet-empty">loading…</div>' : hv.listHtml(v.rows, v.total, o);
      for (const det of out.querySelectorAll('details.hs-item[open]')) fillExp(det);
    };
    // the cloud list can arrive before the status knows the cards: redraw then, or a row stays without its "open" button
    state.cloudViewSync = () => { if (!body.isConnected) state.cloudViewSync = null; else if (v.cloud && cardsNow() !== shownCards) paint(); };
    fetch('/api/cloud-sessions').then((r) => r.json()).catch((e) => ({ ok: false, error: `cloud sessions unavailable: ${e.message}` }))
      .then((j) => { v.cloud = j; if (body.isConnected) { paintFilters(); paint(); } });
    let seq = 0;   // a response from an earlier filter / load-more is dropped
    const load = async (more) => {
      const my = ++seq;
      v.loading = true; v.err = null;
      if (!more) v.openKeys.clear();   // a new filter starts with no expanded row
      try {
        const r = await fetch(`/api/history?${hv.buildQuery(v.f, more ? v.rows.length : 0)}`);
        const j = await readJson(r);
        if (my !== seq) return;
        if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
        const key = (x) => `${x.name}|${x.start}`, have = new Set(more ? v.rows.map(key) : []);
        v.rows = more ? v.rows.concat(j.sessions.filter((x) => !have.has(key(x)))) : j.sessions; v.total = j.total;
        for (const s of j.sessions) { if (s.provider) v.seen.provider.add(s.provider); if (s.model) v.seen.model.add(s.model); }
        paintFilters();
      } catch (e) { if (my !== seq) return; v.err = `history unavailable: ${e.message}`; }
      v.loading = false; paint();
    };
    body.addEventListener('change', (e) => { const k = e.target.dataset?.hsF; if (!k) return; v.f[k] = e.target.value; load(false); paintFilters(); });
    // a row expands in place; the toggle event fills its panel and remembers which rows are open (they survive a repaint)
    out.addEventListener('toggle', (e) => {
      const det = e.target.closest?.('details.hs-item');
      if (!det || !det.isConnected) return;   // a row removed by a repaint is not a user toggle
      const cloudId = det.dataset.hsCloud;
      if (cloudId) { if (det.open) v.openKeys.add(hv.cloudKey(cloudId)); else v.openKeys.delete(hv.cloudKey(cloudId)); return; }
      const r = v.rows[+det.dataset.hsItem];
      if (!r) return;
      if (det.open) { fillExp(det); v.openKeys.add(hv.keyOf(r)); } else v.openKeys.delete(hv.keyOf(r));
    }, true);
    body.addEventListener('click', (e) => {
      const cv = e.target.closest('[data-cv-open]');
      if (cv) { close(); openCard(cv.dataset.cvOpen); return; }
      if (e.target.closest('[data-hs-cloud-chip]')) { v.f.where = v.f.where === 'cloud' ? '' : 'cloud'; paintFilters(); paint(); return; }
      if (e.target.closest('[data-hs-clear]')) { v.f = { ...HS_F0 }; paintFilters(); load(false); return; }
      if (e.target.closest('[data-hs-more]')) { load(true); return; }
      const open = e.target.closest('[data-hs-open]');   // a running session with a card: jump to the card
      if (open) { e.preventDefault(); close(); openCard(open.dataset.hsOpen); return; }
    });
    paintFilters(); paint(); load(false);
  });
}
$('#historyBtn').onclick = () => openPageById('history');

// ----- Decided for you (⋮ menu, /?decided=1): GET /api/manager/decided; public/decided-view.js is loaded on first use -----
async function openDecidedView() {
  let dv;
  try { dv = await import('/decided-view.js'); } catch { toast('decided view unavailable', 2500); return; }
  openSheet('Decided for you', ({ body, foot, close }) => {
    body.closest('.sheet').classList.add('history');
    foot.classList.remove('hidden');
    foot.innerHTML = '<span class="grow"></span><button class="sbtn" data-a="close">close</button>';
    foot.onclick = (e) => { if (e.target.closest('[data-a="close"]')) close(); };
    const v = { hours: 24, data: null, armed: null, err: null };
    const paint = () => {
      body.innerHTML = dv.hoursHtml(v.hours) + (v.err ? `<div class="sheet-empty" role="alert">${escapeHtml(v.err)}</div>` : v.data ? dv.viewHtml(v.data, v.armed) : '<div class="sheet-empty">loading…</div>');
    };
    const load = async () => {
      try {
        const r = await fetch(`/api/manager/decided?hours=${v.hours}&limit=200`);
        const j = await readJson(r);
        if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
        v.data = j; v.err = null;
      } catch (e) { v.err = `decided list unavailable: ${e.message}`; }
      paint();
    };
    body.addEventListener('click', async (e) => {
      const h = e.target.closest('[data-dv-hours]');
      if (h) { v.hours = Number(h.dataset.dvHours); v.data = null; v.armed = null; paint(); load(); return; }
      const open = e.target.closest('[data-dv-open]');
      if (open) { e.preventDefault(); close(); openCard(open.dataset.dvOpen); return; }
      const act = e.target.closest('[data-dv-act]');
      if (!act) return;
      const it = v.data?.items.find((x) => x.id === act.dataset.dvAct);
      if (!it) return;
      if (!dv.SENDS.includes(it.kind)) {   // Correct: the draft goes into the session's input, nothing is sent
        close(); openCard(it.session);
        setTimeout(() => { els.sendInput.value = it.revert.text; autoGrow(); els.sendInput.focus(); }, 150);
        return;
      }
      if (armTap(v, it.id, 4000, () => { if (body.isConnected) paint(); }).arm) { paint(); return; }
      try {
        const r = await sendJson(`/api/manager/decided/${encodeURIComponent(it.id)}/revert`, { by: 'owner' });
        const j = await readJson(r);
        if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
        toast(`${it.revert.label} sent to ${it.session}`, 3000);
      } catch (er) { toast(`not sent: ${er.message}`, 4000); }
      paint();
    });
    paint(); load();
  });
}
$('#decidedBtn').onclick = () => openPageById('decided');
// ----- Leases (⋮ menu, /?leases=1): GET /api/leases/view; public/leases-view.js is loaded on first use. Owner actions (central only) need a second tap -----
async function openLeasesView() {
  let lv;
  try { lv = await import('/leases-view.js'); } catch { toast('leases view unavailable', 2500); return; }
  openSheet('Leases', ({ body, foot, close }) => {
    body.closest('.sheet').classList.add('history');
    foot.classList.remove('hidden');
    foot.innerHTML = '<button class="sbtn" data-a="refresh">refresh</button><span class="grow"></span><button class="sbtn" data-a="close">close</button>';
    const v = { data: null, armed: null, timer: null, poll: null };
    const paint = () => { body.innerHTML = v.data ? lv.viewHtml(v.data, { now: Date.now(), armed: v.armed }) : '<div class="sheet-empty">loading…</div>'; };
    const load = async () => {
      try { const r = await fetch('/api/leases/view'); v.data = await r.json(); } catch (e) { v.data = { ok: false, error: `leases unavailable: ${e.message}` }; }
      if (body.isConnected) paint();
    };
    foot.onclick = (e) => { const a = e.target.closest('[data-a]')?.dataset.a; if (a === 'close') { clearInterval(v.poll); close(); } else if (a === 'refresh') load(); };
    body.addEventListener('click', async (e) => {
      const o = e.target.closest('[data-lv-open]');
      if (o) { e.preventDefault(); clearInterval(v.poll); close(); openCard(o.dataset.lvOpen); return; }
      const b = e.target.closest('[data-lv-act]');
      if (!b) return;
      const t = armTap(v, b.dataset.lvAct, 4000, () => { if (body.isConnected) paint(); });
      if (t.arm) { paint(); return; }
      const req = lv.actionRequest(t.fire);
      if (!req) return;
      try {
        const r = await sendJson(req.url, req.body);
        const j = await readJson(r);
        if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
        toast('done', 2000);
      } catch (er) { toast(`not done: ${er.message}`, 4000); }
      load();
    });
    paint(); load();
    v.poll = setInterval(() => { if (!body.isConnected) clearInterval(v.poll); else if (!v.armed) load(); }, 15000);
  });
}
$('#leasesBtn').onclick = () => openPageById('leases');
// ----- Integration (⋮ menu, /?integration=1): GET /api/integration/requests; public/integration-view.js is loaded on first use. Cancel of a queued request needs a second tap -----
// Every section folds away (owner 2026-12-03: "all sections must be collapsible"); the folded keys stay folded across the 4 s
// repaint and when the sheet is opened again (like the quota sheet).
const ivFolded = new Set(['stats']);   // the time stats start folded (owner 2026-12-04): the approvals stay at the top
async function openIntegrationView(focus = null) {
  let iv;
  try { iv = await import('/integration-view.js'); } catch { toast('integration view unavailable', 2500); return; }
  openSheet('Integration', ({ body, foot, close }) => {
    body.closest('.sheet').classList.add('history');
    foot.classList.remove('hidden');
    foot.innerHTML = '<button class="sbtn" data-a="refresh">refresh</button><span class="grow"></span><button class="sbtn" data-a="close">close</button>';
    const v = { data: null, armed: null, timer: null, poll: null, stats: null, statsAt: 0, sv: null, needsOnly: false, focus: typeof focus === 'string' ? focus : null };
    // one project at a time, the Integration tile's choice, picked at the top; a single opened request is shown whatever it is
    const paint = () => {
      if (!v.data) { body.innerHTML = '<div class="sheet-empty">loading…</div>'; return; }
      const opts = { now: Date.now(), armed: v.armed, focus: v.focus, collapsed: ivFolded }, stats = v.stats && v.sv && !v.focus ? v.sv.statsHtml(v.stats, { collapsed: ivFolded }) : '';
      if (v.focus || v.data.ok === false) { body.innerHTML = stats + iv.viewHtml(v.data, opts); return; }
      const project = tileProject('in'), all = iv.rowsOf(v.data), mine = all.filter((r) => inProject([laneProject(r)], project));
      const bar = `<button type="button" data-iv-needs aria-pressed="${v.needsOnly}">needs you <i>${ownerHolds(mine).length}</i></button>`;
      body.innerHTML = projectBarHtml(all.filter((r) => r.state === 'queued' || r.state === 'running').map((r) => [laneProject(r)]), project).replace(/<\/div>$/, `${bar}</div>`)
        + (v.needsOnly ? iv.viewHtml({ ...v.data, requests: mine }, { ...opts, needsOnly: true }) : stats + (project && !mine.length ? noneForHtml(project) : iv.viewHtml({ ...v.data, requests: mine }, opts)));
    };
    // integration time (owner 2026-11-29): fetched once a minute, not on every 4 s poll
    const loadStats = async () => {
      if (Date.now() - v.statsAt < 60_000) return;
      v.statsAt = Date.now();
      try { v.sv ||= await import('/integration-stats.js'); const r = await fetch('/api/integration/stats', { headers: DASH_HDR }); if (r.ok) v.stats = await r.json(); } catch { /* the queue view still shows */ }
    };
    const load = async () => {
      await loadStats();
      try { const r = await fetch('/api/integration/requests?limit=100', { headers: DASH_HDR }); v.data = r.ok ? await r.json() : { ok: false, error: `integration lane unavailable (HTTP ${r.status})` }; } catch (e) { v.data = { ok: false, error: `integration lane unavailable: ${e.message}` }; }
      if (body.isConnected && !v.armed) paint();
    };
    foot.onclick = (e) => { const a = e.target.closest('[data-a]')?.dataset.a; if (a === 'close') { clearInterval(v.poll); close(); } else if (a === 'refresh') load(); };
    body.addEventListener('click', async (e) => {
      const fold = e.target.closest('.iv-fold > summary');
      if (fold) {
        e.preventDefault();
        const key = fold.parentElement.dataset.ivFold;
        if (ivFolded.has(key)) ivFolded.delete(key); else ivFolded.add(key);
        paint();
        return;
      }
      if (e.target.closest('[data-iv-needs]')) { v.needsOnly = !v.needsOnly; paint(); return; }
      const pf = e.target.closest('[data-pf]');
      if (pf) { setTileProject('in', pf.dataset.pf); renderIntegBar(); paint(); return; }
      const o = e.target.closest('[data-iv-open]');
      if (o) { e.preventDefault(); clearInterval(v.poll); close(); openCard(o.dataset.ivOpen); return; }
      const b = e.target.closest('[data-iv-cancel], [data-iv-approve]');
      // a row (outside its buttons and links) opens that request in plain words; "all requests" goes back
      const f = !b && !e.target.closest('a') && e.target.closest('[data-iv-focus]');
      if (f) { v.focus = f.dataset.ivFocus || null; paint(); body.scrollTop = 0; return; }
      if (!b) return;
      const approve = b.dataset.ivApprove, sha = b.dataset.ivSha;   // the commit on screen at this tap
      const t = armTap(v, approve ? `approve:${approve}` : b.dataset.ivCancel, approve ? 10000 : 4000, () => { if (body.isConnected) paint(); });
      if (t.arm) {
        paint();
        const attr = approve ? 'data-iv-approve' : 'data-iv-cancel';
        body.querySelector(`[${attr}="${CSS.escape(approve || b.dataset.ivCancel)}"]`)?.focus({ preventScroll: true });
        return;
      }
      const req = approve ? iv.approveRequest(approve, sha) : iv.actionRequest(t.fire);
      if (!req) return;
      try {
        const r = await sendJson(req.url, req.body);
        const j = await readJson(r);
        if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
        toast(approve ? `approved, queued as ${j.id}` : 'cancelled', approve ? 4000 : 2000);
      } catch (er) { toast(`not ${approve ? 'approved' : 'cancelled'}: ${er.message}`, approve ? 8000 : 4000); }
      load();
    });
    paint(); load();
    v.poll = setInterval(() => { if (!body.isConnected) clearInterval(v.poll); else load(); }, 4000);   // the running step's output tail is live
  });
}
$('#integrationBtn').onclick = () => openPageById('integration');
// ----- Voice mode (/?voice=1, from the notification's "Speak it"): voice-view.js is loaded when first opened.
// The More menu has no Voice mode entry (owner 2026-12-06); the notification button and ?voice=1 still open it. -----
async function openVoiceMode() {
  try {
    const m = await import('/voice-view.js');
    m.openVoice({ onClose: () => { if (new URLSearchParams(location.search).get('voice')) history.replaceState(null, '', '/'); } });
  } catch (e) { toast(`voice mode unavailable: ${e.message}`); }
}

// ----- Companion mode (More menu and /?companion=1, owner 2026-12-31): companion-view.js is loaded when first opened. -----
async function openCompanionMode() {
  try {
    const m = await import('/companion-view.js');
    m.openCompanion({
      onClose: () => { if (new URLSearchParams(location.search).get('companion')) history.replaceState(null, '', '/'); },
      onOpenSession: (n) => { if (state.status[n]) { focusSession(n); openCard(n); } else toast('session is not running'); },
    });
  } catch (e) { toast(`Companion mode unavailable: ${e.message}`); }
}
$('#companionBtn').onclick = openCompanionMode;

// A dialog title with the Langfuse link at its top right (owner 2026-12-07). The title element is a flex row
// (style.css .sheet-title), so the text and the link sit at the two ends.
function titleLink(titleEl, url) {
  if (!url || !titleEl) return;
  titleEl.innerHTML = `<span>${escapeHtml(titleEl.textContent)}</span><a class="uv-lf" href="${escapeHtml(url)}" target="_blank" rel="noopener">Langfuse ↗</a>`;
}

// ----- generic bottom sheet -----
let sheetEl = null;
function closeSheet() {
  if (!sheetEl) return;
  const el = sheetEl; sheetEl = null;
  el.classList.remove('on');
  setTimeout(() => el.remove(), 180);
}
// Full pages of the More menu are built by openSheet like the small dialogs, but are hosted in the page pane (owner 2026-12-06).
const PANE_SHEETS = new Set(['Map', 'Sessions', 'Leases', 'Integration', 'AI manager', 'Usage & cost', 'V2 tasks', 'Decided for you', 'Jev decisions', 'Platforms', 'Alerts']);
let paneSheet = null;
function openSheet(title, build) {
  const inPane = PANE_SHEETS.has(title);
  if (inPane) { if (paneSheet) { paneSheet.remove(); paneSheet = null; } } else closeSheet();
  const back = document.createElement('div');
  back.className = inPane ? 'sheet-back in-pane on' : 'sheet-back';
  back.innerHTML = `<div class="sheet" role="dialog" aria-label="${escapeHtml(title)}">
    <div class="sheet-grab"></div>
    <div class="sheet-title">${escapeHtml(title)}</div>
    <div class="sheet-body"></div>
    <div class="sheet-foot hidden"></div></div>`;
  back.addEventListener('pointerdown', (e) => { if (e.target === back && !inPane) closeSheet(); });
  if (inPane) { showPaneHost(title); $('#pageHost').appendChild(back); paneSheet = back; }
  else { document.body.appendChild(back); sheetEl = back; }
  const api = { close: inPane ? closePage : closeSheet, body: back.querySelector('.sheet-body'), foot: back.querySelector('.sheet-foot'), title: back.querySelector('.sheet-title') };
  build(api);
  // the pane bar already carries the page's close button (owner 2026-12-28): drop the footer duplicate,
  // and hide the footer when no other action is left in it.
  if (inPane) {
    api.foot.querySelectorAll('[data-a="close"]').forEach((b) => b.remove());
    if (!api.foot.querySelector('button, a, input, select, textarea')) api.foot.classList.add('hidden');
  }
  // house rule: every popup has a visible frame (CSS) and a bordered close button; a sheet that already
  // carries a close button of its own (api.noFootClose) keeps its footer hidden.
  if (!inPane && !api.noFootClose && api.foot.classList.contains('hidden') && !api.foot.children.length) {
    api.foot.classList.remove('hidden');
    api.foot.innerHTML = '<span class="grow"></span><button class="sbtn" data-a="close">close</button>';
    api.foot.onclick = (e) => { if (e.target.closest('[data-a="close"]')) api.close(); };
  }
  if (!inPane) requestAnimationFrame(() => back.classList.add('on'));
  return api;
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && sheetEl) closeSheet(); });

const RANK2 = STATE_RANK;
function sortedByNeed() {
  return [...state.sessions].sort((a, b) =>
    byPriority(prioOf(a.name), prioOf(b.name)) ||
    ((RANK2[vstateOf(a.name)] ?? 6) - (RANK2[vstateOf(b.name)] ?? 6)) ||
    displayName(a.name).localeCompare(displayName(b.name)));
}
function agentDotHtml(n) { return `<i class="adot ${agentOf(n)}"></i>`; }

// ----- targets -----
function dockTargets() {
  if (barBot()) return [];   // a bot is not a tmux session: no keys, no session send (send() takes the bot route)
  if (dock.multi) return state.sessions.map((s) => s.name).filter((n) => dock.sel.has(n));
  return state.active ? [state.active] : [];
}

// ----- sending -----

// Sanitise text before it is sent to a tmux-backed agent. Some characters in
// pasted / piped input break the round-trip: a stray NUL truncates the paste,
// ESC starts an escape sequence, BEL can hang a terminal, and CRLF from
// clipboard breaks line-based detection downstream. We strip ASCII control
// characters (NUL through US, plus DEL) except \n and \t, normalise line
// endings, trim trailing whitespace per line, collapse runs of blank lines,
// and trim leading / trailing blank lines. Valid Unicode (box-drawing, em
// dashes, smart quotes, ...) is preserved; the agent renders those fine.
// Idempotent: safe to call twice. (chat-raised 2026-10-09: 'the text in
// /tmp/text.txt fails to be sent')
function sanitizeForAgent(text) {
  if (text == null) return '';
  let s = String(text);
  s = s.replace(/\r\n?/g, '\n');                                    // CRLF / lone CR -> LF
  s = s.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');                  // strip control chars (keep \n = \x0a, \t = \x09)
  s = s.split('\n').map((l) => l.replace(/[ \t]+$/, '')).join('\n');   // trim trailing whitespace per line
  s = s.replace(/\n{3,}/g, '\n\n');                                 // 3+ blank lines -> 1 blank
  s = s.replace(/^\n+|\n+$/g, '');                                  // trim blank lines at edges
  return s;
}
// A choice of the terminal's open menu, by its label: the server moves the cursor there and confirms (menu-choice.js).
async function postChoose(name, choice) {
  const r = await sendJson(`/api/choose/${encodeURIComponent(name)}`, choice);
  if (!r.ok) throw await sendError(r);
  state.sentAt[name] = Date.now();
  const out = await readJson(r, null);
  if (out?.typing) { toast('type your answer below'); return; }
  if (out?.stillOpen) { toast('the terminal still shows the question: tap again if it stays', 4000); return; }
  try { if (popupApi) popupApi.sent(name); } catch (e) { console.warn('[choose] popup bookkeeping failed:', e); }
}
async function postSend(name, body) {
  const r = await sendJson(`/api/send/${encodeURIComponent(name)}`, body);
  if (!r.ok) throw await sendError(r);
  state.sentAt[name] = Date.now();
  // a send to a session answers its stop; the text is already delivered, so a throw here must not report the send as failed
  try { if (popupApi) popupApi.sent(name, body.keys); } catch (e) { console.warn('[send] popup bookkeeping failed:', e); }
}

// The server's own words for a refused send, not only the status code.
async function sendError(r) {
  const j = await readJson(r, null);
  return Object.assign(new Error(j?.error || `HTTP ${r.status}`), { reason: j?.reason });
}

// Returns the list of session names that failed.
async function postMany(targets, keys) {
  let r = null;
  try {
    r = await sendJson('/api/send-many', { sessions: targets, keys });
  } catch { r = null; }
  if (r && r.ok) {
    const j = await readJson(r, null);
    const now = Date.now();
    for (const n of targets) state.sentAt[n] = now;
    const res = j && (j.results || j);
    const failed = [];
    const why = Array.isArray(res) && res.find((x) => x?.ok === false && x.error);
    if (why) postMany.why = { message: why.error, reason: why.reason };
    if (Array.isArray(res)) res.forEach((x, i) => { if (x && x.ok === false) failed.push(x.session || x.name || targets[i]); });
    else if (res && typeof res === 'object') for (const [k, v] of Object.entries(res)) if (v && v.ok === false && targets.includes(k)) failed.push(k);
    return failed;
  }
  if (r && r.status !== 404 && r.status !== 405) throw await sendError(r);
  const settled = await Promise.allSettled(targets.map((n) => postSend(n, { keys })));
  return targets.filter((_, i) => settled[i].status === 'rejected');
}

async function dispatch(text, targets, isRetry) {
  text = sanitizeForAgent(text);                     // strip control chars, normalise newlines, trim (chat-raised 2026-10-09)
  if (!targets.length || !text.trim()) return false;
  // Long pastes get uploaded as an input file; the agent reads the path. The
  // scrollback stays one line instead of a 200-line paste (chat-raised 2026-10-09).
  if ((text.length > 1000 || text.split('\n').length > 50) && !targets.some(isCloud)) {   // a cloud VM cannot read a codebox file
    try {
      const r = await sendJson('/api/inputs', { text });
      if (r.ok) { const j = await r.json(); if (j && j.path) text = `Read ${j.path}`; }
    } catch { /* network error: fall through, send the text inline */ }
  }
  const at = Date.now();
  clearTimeout(dock.hideTimer);
  const snap = {};
  for (const n of targets) snap[n] = state.paneText.get(n);
  const p = dock.pending = { text, targets: targets.slice(), at, snap, phase: 'sending', done: new Set(), failed: [] };
  renderDockStatus();
  try {
    postMany.why = null;
    const failed = targets.length > 1 ? await postMany(targets, text) : (await postSend(targets[0], { keys: text }), []);
    if (dock.pending !== p) return true;
    p.failed = failed;
    if (failed.length && postMany.why) { p.err = postMany.why.message; p.reason = postMany.why.reason; topToast(`not sent: ${p.err}`, 8000, 'error'); }
    p.phase = failed.length ? 'error' : 'sent';
    if (failed.length === targets.length) p.phase = 'error';
  } catch (err) {
    if (dock.pending !== p) return false;
    p.phase = 'error'; p.failed = targets.slice(); p.err = err.message; p.reason = err.reason;
    topToast(`not sent: ${err.message}`, 8000, 'error');   // the title tooltip alone does not show on a phone
    console.warn('[send] failed:', targets.join(','), err.message);
  }
  if (p.phase !== 'error' && !isRetry) pushHist(text);
  renderDockStatus();
  checkDelivery();
  return p.phase !== 'error';
}

// Mobile keyboards (IME/autocorrect) can re-commit the composed word right after value = '',
// so the sent text stayed in the box; clear again on the next tick if it came back unchanged.
let lastSent = { text: '', at: 0 };
function clearSendInput(sent) {
  lastSent = { text: sent, at: Date.now() };
  els.sendInput.value = '';
  autoGrow();
  lastSent.timer = setTimeout(() => { if (els.sendInput.value === sent) { els.sendInput.value = ''; autoGrow(); } }, 80);
}
// A refused send gives the text back. A refusal can come within the 80 ms (disk full): the late clear and the echo guard must not eat it.
function restoreSendInput(text) {
  clearTimeout(lastSent.timer);
  lastSent = { text: '', at: 0 };
  els.sendInput.value = text;
  autoGrow();
}

async function send() {
  const keys = els.sendInput.value;
  if (barBot()) {
    if (!keys.trim()) return;
    clearSendInput(keys);
    dock.recalled = null;
    const ok = await sendToBot(keys);
    if (!ok && !els.sendInput.value) restoreSendInput(keys);
    return;
  }
  const targets = dockTargets();
  // Empty input on the focused card: treat the send button as 'press Enter' in the
  // terminal — same as the owner pressing the on-screen ⏎ key. Lets the owner submit
  // a blank prompt without typing a newline first. (chat-raised 2026-10-08)
  if (!keys.trim() && state.active && !dock.multi && !isCloud(state.active)) {
    await sendKey(state.active, 'Enter');
    return;
  }
  if (!keys.trim()) return;
  if (!targets.length) { toast(dock.multi ? 'pick at least one target' : 'no session'); return; }
  clearSendInput(keys);
  dock.recalled = null;
  const ok = await dispatch(keys, targets);
  if (!ok && !els.sendInput.value) restoreSendInput(keys);
}

// The bar's text to the bot of the open card: its thread on screen, through POST /api/bots/<id>/send (bots-view.js send()).
async function sendToBot(text, isRetry) {
  text = sanitizeForAgent(text);
  if (!text.trim() || !botsView) return false;
  clearTimeout(dock.hideTimer);
  const p = dock.pending = { text, targets: [], bot: true, at: Date.now(), snap: {}, phase: 'sending', done: new Set(), failed: [] };
  renderDockStatus();
  try {
    const j = await botsView.send(text);
    if (dock.pending !== p) return true;
    p.phase = j?.queued ? 'queued' : 'delivered';        // the bot's thread holds it (queued: after the current reply)
    if (!isRetry) pushHist(text);
    renderDockStatus();
    dock.hideTimer = setTimeout(() => { if (dock.pending === p) { dock.pending = null; renderDockStatus(); } }, 2800);
    return true;
  } catch (err) {
    if (dock.pending !== p) return false;
    p.phase = 'error'; p.err = err.message;
    renderDockStatus();
    topToast(`not sent: ${err.message}`, 8000, 'error');
    return false;
  }
}

async function sendKey(name, key) {
  if (!name) return;
  try {
    await postSend(name, { key });
    if (navigator.vibrate) navigator.vibrate(10);
  } catch (err) {
    toast(`key failed: ${err.message}`);
  }
}

// ----- delivered tick -----
function checkDelivery() {
  const p = dock.pending;
  if (!p || p.bot || p.phase === 'sending' || p.phase === 'error') return;
  for (const n of p.targets) {
    if (p.failed.includes(n) || p.done.has(n)) continue;
    const st = state.status[n] || {};
    const paneChanged = p.snap[n] !== undefined && state.paneText.get(n) !== undefined && state.paneText.get(n) !== p.snap[n];
    if ((st.lastSendAck && st.lastSendAck >= p.at - 3000) || paneChanged) p.done.add(n);
  }
  const want = p.targets.length - p.failed.length;
  const wasDelivered = p.phase === 'delivered';
  if (want > 0 && p.done.size >= want) p.phase = 'delivered';
  if (p.phase === 'delivered' && !wasDelivered) {
    renderDockStatus();
    dock.hideTimer = setTimeout(() => { if (dock.pending === p) { dock.pending = null; renderDockStatus(); } }, 2800);
  } else if (!wasDelivered && Date.now() - p.at > 20000) {
    dock.pending = null; renderDockStatus();
  } else if (dock.pending === p) renderDockStatus();
}

function renderDockStatus() {
  const p = dock.pending;
  const el = dk.stat;
  if (!p) { el.className = 'dstat'; el.textContent = ''; return; }
  const multi = p.targets.length > 1;
  let t = '';
  if (p.phase === 'sending') t = 'sending…';
  else if (p.phase === 'sent') t = multi ? `sent ✓ ${p.targets.length - p.failed.length}/${p.targets.length}` : 'sent ✓';
  else if (p.phase === 'delivered') t = multi ? `delivered ✓✓ ${p.done.size}/${p.targets.length}` : 'delivered ✓✓';
  else if (p.phase === 'queued') t = 'queued ✓';
  else {
    const what = p.reason === 'disk_full' ? 'disk full' : 'failed';
    t = multi && p.failed.length < p.targets.length ? `${p.failed.length} ${what} · retry` : `${what} · retry`;
  }
  if (p.phase === 'sent' && multi && p.done.size) t = `delivered ${p.done.size}/${p.targets.length}`;
  const cls = `dstat on ${p.phase}`;
  if (el.className !== cls) el.className = cls;
  if (el.textContent !== t) el.textContent = t;
  el.title = p.phase === 'error' && p.err ? `${p.err} (tap to retry)` : '';
  placeDockStatus(el);
}
// Where the eye is after Send (owner 2026-11-29): right of Attach, level with it; with no room there (phone), right-aligned just above it.
function placeDockStatus(el) {
  const dock = el.offsetParent, btn = ($('#attachBtn').classList.contains('hidden') ? els.sendBtn : $('#attachBtn'));
  if (!dock || !btn) return;
  const d = dock.getBoundingClientRect(), a = btn.getBoundingClientRect(), w = el.offsetWidth, h = el.offsetHeight;
  const beside = a.right + 8 + w <= d.right - 4;
  el.style.left = `${Math.round((beside ? a.right + 8 : a.right - w) - d.left - dock.clientLeft)}px`;
  el.style.top = `${Math.round((beside ? a.top + (a.height - h) / 2 : a.top - h - 4) - d.top - dock.clientTop)}px`;
}
dk.stat.onclick = () => {
  const p = dock.pending;
  if (p && p.phase === 'error' && p.bot) sendToBot(p.text, true);
  else if (p && p.phase === 'error') dispatch(p.text, p.failed.length ? p.failed : p.targets, true);
};
setInterval(checkDelivery, 400);

// ----- dock sync -----
function syncDock() {
  const n = state.active;
  for (const s of Array.from(dock.sel)) if (!state.status[s]) dock.sel.delete(s);
  const tg = dockTargets();
  const bb = barBot(), bf = bb ? botBar(bb, botsView.thread()) : null;
  // a bot target greys what it cannot take (owner 2026-12-06: greyed, no extra text): the terminal keys, multi-send, a file without its tools, Send while it answers
  els.attachBtn.disabled = !!bf && !bf.attach;
  els.micBtn.disabled = !!bf && !bf.voice;
  dk.multiBtn.disabled = !!bf;
  for (const k of els.keys.querySelectorAll('button')) k.disabled = !!bf;
  dk.tdot.innerHTML = bf ? icon('bot', 14) : '';
  dk.tchip.classList.toggle('bot', !!bf);
  if (bf) {
    els.micBtn.classList.remove('hidden');
    els.attachBtn.classList.remove('hidden');
    els.sendInput.disabled = false;
    els.sendBtn.disabled = !bf.send;
    dk.multiBtn.classList.remove('on');
    dk.mt.classList.add('hidden');
    dk.tdot.className = 'adot tbot';
    dk.tname.textContent = bf.name;
    els.sendInput.placeholder = isPhone() ? 'type text' : `→ ${bf.name}`;
    els.dock.classList.remove('target-waiting', 'target-cloud');
    syncDockModel('', botDockInfo());
    renderPrompts();
    return;
  }
  const noMedia = allTextOnly(tg.map((name) => [agentOf(name), state.status[name]?.model]));   // a text-only model (OpenCode glm-5.3, nemotron-3.5-lightning) reads no picture: hide voice and attach
  els.micBtn.classList.toggle('hidden', noMedia);
  els.attachBtn.classList.toggle('hidden', noMedia);
  els.sendInput.disabled = !state.sessions.length;
  els.sendBtn.disabled = !tg.length;
  dk.multiBtn.classList.toggle('on', dock.multi);
  dk.mt.classList.toggle('hidden', !dock.multi);
  if (dock.multi) {
    dk.tdot.className = 'adot multi';
    dk.tname.textContent = `→ ${tg.length}`;
    els.sendInput.placeholder = tg.length ? `→ ${tg.length} session${tg.length === 1 ? '' : 's'}` : 'pick targets above';
    renderMultiRow();
  } else {
    dk.tdot.className = `adot ${n ? agentOf(n) : ''}${n && listStateOf(n) === 'waiting' ? ' needs' : ''}`;   // red while the target needs you (same predicate as the strip and the lists)
    // phones: no room for the full title, the id ("task38", "BUG0268") is enough, and the input stays empty
    const shortName = (x) => (isPhone() ? (/^([a-z]+\d+)(?![a-z0-9])/i.exec(x)?.[1] ?? x) : x);
    dk.tname.textContent = n ? shortName(displayName(n)) : 'none';
    els.sendInput.placeholder = isPhone() ? 'type text' : (n ? `→ ${displayName(n)}` : 'no session');
  }
  els.dock.classList.toggle('target-waiting', !!n && !dock.multi && listStateOf(n) === 'waiting');
  els.dock.classList.toggle('target-cloud', !!n && !dock.multi && isCloud(n));
  syncDockModel(dock.multi ? '' : n);
  renderPrompts();
  checkDelivery();
}

// provider · model of the send target, bottom right under the input like the Claude Code app (owner 2026-11-06)
const PROVIDER_LABEL = { claude: 'Claude', codex: 'Codex', minimax: 'MiniMax', opencode: 'OpenCode' };
function syncDockModel(n, bot = null) {
  // a bot owns the bar while its card is open: a session repaint (reader, usage poll) must not overwrite its footer
  if (!bot && barBot()) bot = botDockInfo();
  // a bot target: its thread's usage line, then the Hermes agent and the bot's model (the line a session shows)
  if (bot) {
    const model = bot.model || '';
    const html = `${dockUsageHtml(bot.usage)}<span class="dr"><span class="dp hermes">${escapeHtml(bot.agent || 'Hermes')}</span>${model ? `<span class="dm">${escapeHtml(model)}</span>` : ''}</span>`;
    if (dk.dmodel.dataset.h !== html) { dk.dmodel.dataset.h = html; dk.dmodel.innerHTML = html; }
    dk.dmodel.classList.toggle('hidden', !html);
    return;
  }
  const a = n ? agentOf(n) : '', st = n ? state.status[n] || {} : {};
  // the reader's mode switch, left of the model label where it is always in reach (owner 2026-11-28)
  const rc = n && !dock.multi && readerOn(n) ? state.replies.get(n) : null;
  const sw = rc ? `<button class="rd-mode" data-act="${rc.full != null ? 'less' : 'more'}" data-n="${escapeHtml(n)}">${rc.full != null ? 'last reply only' : '\u2191 earlier conversation'}</button>` : '';
  if (n) loadDockUsage(n);
  // the provider of the model, not the CLI that runs it (owner 2026-12-11): "opencode deepseek-v4.1-flash", green
  const mp = modelProvider(st.model), pv = mp && mp !== 'claude' && PROVIDER_LABEL[mp] ? mp : a;
  const shown = st.model ? displayModelName(st.model, a) : '';
  const m = [shown, st.effort, cloudLoginText(st)].filter(Boolean).join(' \u00b7 ');   // "Fable 5.2 M-BM-7 medium"
  const mm = shown === st.model && pv !== a && String(st.model || '').includes('/') ? m.replace(st.model, String(st.model).slice(String(st.model).lastIndexOf('/') + 1)) : m;
  const html = PROVIDER_LABEL[a] ? `${sw}${dockUsageHtml(dockUsage.get(n)?.usage)}<span class="dr"><span class="dp ${pv}">${PROVIDER_LABEL[pv]}</span>${mm ? `<span class="dm">${escapeHtml(mm)}</span>` : ''}</span>` : '';
  if (dk.dmodel.dataset.h === html) return;
  dk.dmodel.dataset.h = html;
  dk.dmodel.innerHTML = html;
  dk.dmodel.classList.toggle('hidden', !html);
}
// context window, session tokens and cache of the send target (GET /api/session-usage), at most every 15 s per session
const dockUsage = new Map();   // name -> { at, usage }
async function loadDockUsage(n) {
  const hit = dockUsage.get(n);
  if (isPhone() || document.hidden || !['claude', 'codex'].includes(agentOf(n)) || (hit && Date.now() - hit.at < 15000)) return;
  dockUsage.set(n, { at: Date.now(), usage: hit?.usage || null });
  try {
    const r = await fetch(`/api/session-usage/${encodeURIComponent(n)}`);
    if (!r.ok) return;
    dockUsage.set(n, { at: Date.now(), usage: (await r.json()).usage });
    if (!dock.multi && state.active === n) syncDockModel(n);
  } catch { /* offline: the last figures stay */ }
}
setInterval(() => { if (!dock.multi && state.active) loadDockUsage(state.active); }, 15000);
dk.dmodel.onclick = (e) => { const b = e.target.closest('.rd-mode'); if (b) switchReaderMode(b.dataset.n, b.dataset.act); };

function renderMultiRow() {
  const list = sortedByNeed();
  const key = list.map((s) => `${s.name}:${dock.sel.has(s.name) ? 1 : 0}:${stateOf(s.name)}:${displayName(s.name)}`).join('|');
  if (key === dock.mtKey) return;
  dock.mtKey = key;
  dk.mt.innerHTML = `<button class="mt-act" data-act="all">all</button><button class="mt-act" data-act="none">none</button>` +
    list.map((s) => `<button class="mt-chip${dock.sel.has(s.name) ? ' on' : ''}" data-n="${escapeHtml(s.name)}">${agentDotHtml(s.name)}<span>${escapeHtml(displayName(s.name))}</span></button>`).join('');
}
dk.mt.onclick = (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.act === 'all') for (const s of state.sessions) dock.sel.add(s.name);
  else if (b.dataset.act === 'none') dock.sel.clear();
  else if (b.dataset.n) { dock.sel.has(b.dataset.n) ? dock.sel.delete(b.dataset.n) : dock.sel.add(b.dataset.n); }
  syncDock();
};
dk.multiBtn.onclick = () => {
  dock.multi = !dock.multi;
  if (dock.multi && !dock.sel.size) dock.sel.clear();     // starts with none selected
  dock.mtKey = '';
  syncDock();
  toast(dock.multi ? 'multi-send on · pick sessions' : 'multi-send off', 1200);
};
dk.multiBtn.onpointerdown = (e) => e.preventDefault();
dk.histBtn.onpointerdown = (e) => e.preventDefault();

// ----- quick prompts -----
function renderPrompts() {
  const key = dock.prompts.join('\u0001');
  if (key === dock.chipsKey) return;
  dock.chipsKey = key;
  dk.chips.innerHTML = dock.prompts.map((p, i) => `<button class="pchip" data-i="${i}">${escapeHtml(p)}</button>`).join('') +
    `<button class="pchip add" data-add="1" aria-label="Save input as prompt">+</button>`;
}
(function wireChips() {
  let timer = 0, sx = 0, sy = 0, longFired = false, cur = null;
  const stop = () => { clearTimeout(timer); timer = 0; };
  dk.chips.addEventListener('pointerdown', (e) => {
    const b = e.target.closest('.pchip');
    if (!b || b.dataset.add) return;
    e.preventDefault();                  // don't steal focus from the input
    cur = b; longFired = false; sx = e.clientX; sy = e.clientY;
    stop();
    timer = setTimeout(() => { longFired = true; if (navigator.vibrate) navigator.vibrate(15); editPrompt(Number(b.dataset.i)); }, 480);
  });
  dk.chips.addEventListener('pointermove', (e) => { if (timer && Math.hypot(e.clientX - sx, e.clientY - sy) > 10) stop(); });
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) dk.chips.addEventListener(ev, stop);
  dk.chips.addEventListener('contextmenu', (e) => e.preventDefault());
  dk.chips.addEventListener('click', (e) => {
    const b = e.target.closest('.pchip');
    if (!b) return;
    if (b.dataset.add) { addPromptFromInput(); return; }
    if (longFired) { longFired = false; return; }
    const text = dock.prompts[Number(b.dataset.i)];
    if (barBot()) { if (navigator.vibrate) navigator.vibrate(8); sendToBot(text); return; }
    const targets = dockTargets();
    if (!targets.length) { toast(dock.multi ? 'pick at least one target' : 'no session'); return; }
    if (navigator.vibrate) navigator.vibrate(8);
    dispatch(text, targets);
  });
})();
function addPromptFromInput() {
  const v = els.sendInput.value.trim();
  if (!v) { editPrompt(-1); return; }
  if (!dock.prompts.includes(v)) { dock.prompts.push(v); savePrompts(); renderPrompts(); }
  toast('saved as quick prompt', 1200);
  dk.chips.scrollLeft = dk.chips.scrollWidth;
}
function editPrompt(i) {
  const isNew = i < 0;
  openSheet(isNew ? 'New quick prompt' : 'Edit quick prompt', ({ body, foot, close }) => {
    body.innerHTML = `<textarea class="sheet-ta" rows="3" placeholder="text to send…"></textarea>`;
    const ta = body.querySelector('textarea');
    ta.value = isNew ? '' : dock.prompts[i];
    foot.classList.remove('hidden');
    foot.innerHTML = `${isNew ? '' : '<button class="sbtn danger" data-a="del">delete</button>'}<span class="grow"></span><button class="sbtn" data-a="cancel">cancel</button><button class="sbtn primary" data-a="save">save</button>`;
    foot.onclick = (e) => {
      const a = e.target.closest('button')?.dataset.a;
      if (!a) return;
      if (a === 'save') {
        const v = ta.value.trim();
        if (v) { if (isNew) dock.prompts.push(v); else dock.prompts[i] = v; }
      } else if (a === 'del') dock.prompts.splice(i, 1);
      if (a !== 'cancel') { savePrompts(); renderPrompts(); }
      close();
    };
    setTimeout(() => ta.focus(), 120);
  });
}

// ----- history -----
function openHistory() {
  openSheet('Sent history', ({ body, foot, close }) => {
    if (!dock.hist.length) { body.innerHTML = '<div class="sheet-empty">nothing sent from this device yet</div>'; return; }
    body.innerHTML = dock.hist.map((h, i) => `<button class="hrow" data-i="${i}">${escapeHtml(h)}</button>`).join('');
    foot.classList.remove('hidden');
    foot.innerHTML = `<button class="sbtn danger" data-a="clear">clear history</button><span class="grow"></span><button class="sbtn" data-a="cancel">close</button>`;
    foot.onclick = (e) => {
      const a = e.target.closest('button')?.dataset.a;
      if (a === 'clear') { dock.hist = []; lsSet(LS_HIST, '[]'); }
      if (a) close();
    };
    body.onclick = (e) => {
      const b = e.target.closest('.hrow');
      if (!b) return;
      els.sendInput.value = dock.hist[Number(b.dataset.i)];
      autoGrow();
      close();
      els.sendInput.focus();
    };
  });
}
dk.histBtn.onclick = openHistory;

// Collapse / expand the quick prompts + quick keys rows (remembered per device).
const LS_DOCK_COLLAPSED = 'ghosty.dockCollapsed';
const dockToggle = $('#dockToggle');
function setDockCollapsed(on) {
  els.dock.classList.toggle('collapsed', on);
  dockToggle.setAttribute('aria-expanded', String(!on));
  lsSet(LS_DOCK_COLLAPSED, on ? '1' : '0');
  // the terminal area just changed height: let the xterms re-fit
  requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
}
dockToggle.onpointerdown = (e) => e.preventDefault();   // keep the keyboard open
dockToggle.onclick = () => setDockCollapsed(!els.dock.classList.contains('collapsed'));
setDockCollapsed(lsGet(LS_DOCK_COLLAPSED, '0') === '1');

function onDockKey(e) {
  if (e.isComposing) return;
  // Empty input: Enter / Escape go straight to the session as keys (confirm a
  // prompt, interrupt the agent). Escape is always passed through.
  const empty = els.sendInput.value.trim() === '';
  if (barBot() && e.key === 'Escape' && botsView) { e.preventDefault(); botsView.stop().then((on) => { if (on) toast('stopping…', 1200); }).catch((er) => toast(er.message, 4000)); return; }   // Esc stops the bot's reply, as in a session
  if (barBot() && empty && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); return; }   // no keys for a bot
  if (e.key === 'Escape') { e.preventDefault(); for (const t of dockTargets()) sendKey(t, 'Escape'); toast('esc →', 700); return; }
  if (e.key === 'Enter' && !e.shiftKey && empty) { e.preventDefault(); for (const t of dockTargets()) sendKey(t, 'Enter'); toast('⏎ →', 700); return; }
  if (e.key === 'Enter' && !e.shiftKey && !COARSE) { e.preventDefault(); send(); return; }
  // Empty input: the arrow keys also go straight to the session (menus, pickers). Alt + Up / Down browses the sent history instead.
  const arrow = { ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right' }[e.key];
  if (arrow && empty && !barBot() && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
    e.preventDefault();
    for (const t of dockTargets()) sendKey(t, arrow);
    toast(`${{ Up: '\u2191', Down: '\u2193', Left: '\u2190', Right: '\u2192' }[arrow]} \u2192`, 500);
    return;
  }
  if (e.key === 'ArrowUp' && ((els.sendInput.value === '' && e.altKey) || (dock.recalled !== null && els.sendInput.value === dock.recalled)) && dock.hist.length) {
    e.preventDefault();
    dock.hidx = Math.min(dock.hidx + 1, dock.hist.length - 1);
    els.sendInput.value = dock.recalled = dock.hist[dock.hidx];
    autoGrow();
  } else if (e.key === 'ArrowDown' && dock.recalled !== null && els.sendInput.value === dock.recalled) {
    e.preventDefault();
    dock.hidx -= 1;
    els.sendInput.value = dock.recalled = dock.hidx >= 0 ? dock.hist[dock.hidx] : '';
    if (dock.hidx < 0) dock.recalled = null;
    autoGrow();
  }
}
(function wireInputSwipe() {
  let y0 = 0, x0 = 0;
  els.sendInput.addEventListener('touchstart', (e) => { y0 = e.touches[0].clientY; x0 = e.touches[0].clientX; }, { passive: true });
  els.sendInput.addEventListener('touchend', (e) => {
    const t = e.changedTouches[0];
    if (els.sendInput.value === '' && y0 - t.clientY > 45 && Math.abs(t.clientX - x0) < 35) openHistory();
  }, { passive: true });
})();

// ----- target chip + picker -----
function openPicker() {
  openSheet('Send to', (api) => {
    let q = '';
    // Replace the bare title with a flex row: title on the left, search input, then the close x on the right.
    // (QF-01: chat-raised 2026-10-09 — "need a search bar next right to sent to". Owner 2026-12-06: the close
    // button moves to an x at the top right of this header, on the search's right, not the footer.)
    api.title.outerHTML = `<div class="sheet-head">
      <span class="sheet-htitle" id="pickerTitle">Send to</span>
      <label class="sheet-hsearch" for="pickerSearch">${icon('search', 14)}
        <input type="search" id="pickerSearch" placeholder="search sessions" autocapitalize="off" autocomplete="off" spellcheck="false" inputmode="search">
      </label>
      <button class="sbtn sheet-x" data-a="close" aria-label="Close" title="Close">${icon('x', 16)}</button>
    </div>`;
    api.noFootClose = true;   // the header x is this sheet's close button
    const headEl = api.body.parentElement.querySelector('.sheet-head');
    const titleEl = api.body.parentElement.querySelector('.sheet-htitle');
    const searchEl = api.body.parentElement.querySelector('#pickerSearch');
    headEl.querySelector('.sheet-x').onclick = () => api.close();
    const matches = () => {
      const needle = q.trim().toLowerCase();
      if (!needle) return sortedByNeed();
      return sortedByNeed().filter((s) => {
        const n = (s.name || '').toLowerCase();
        const d = (displayName(s.name) || '').toLowerCase();
        const rb = (repoBranch(s.name) || '').toLowerCase();
        return n.includes(needle) || d.includes(needle) || rb.includes(needle);
      });
    };
    const draw = () => {
      titleEl.textContent = dock.multi ? `Send to · ${dock.sel.size} selected` : 'Send to';
      // pinned sessions lead, in the side panel's order (owner 2026-12-01: "i should see pin session here"); the rest stay sorted by need
      const found = matches(), hit = new Set(found.map((s) => s.name));
      const pins = state.sessions.filter((s) => hit.has(s.name) && state.layout.pins.includes(s.name));
      const rest = found.filter((s) => !state.layout.pins.includes(s.name));
      const head = (t, list) => (pins.length && list.length ? `<div class="pick-grp">${t}</div>` : '');
      const row = (s) => {
        const n = s.name, on = dock.multi ? dock.sel.has(n) : n === state.active && !barBot();
        const rb = repoBranch(n);
        return `<button class="prow-s${on ? ' on' : ''}" data-n="${escapeHtml(n)}">${agentDotHtml(n)}
          <span class="pn"><b>${escapeHtml(displayName(n))}</b>${rb ? `<small>${escapeHtml(rb)}</small>` : ''}</span>
          <span class="state ${listStateOf(n)}"><i class="${dotClass(n)}"></i>${escapeHtml(listStateOf(n) === 'waiting' ? STATE_LABEL.waiting : stateText(n).split(' ')[0])}</span>
          ${dock.multi ? `<span class="chk">${on ? '✓' : ''}</span>` : ''}</button>`;
      };
      // the bots (TASK-280, one bar): a bot row makes the bar target that bot (its card opens); not in multi-send
      const bb = barBot(), needle = q.trim().toLowerCase();
      const bots = dock.multi ? [] : listBots().filter((b) => !needle || b.label.toLowerCase().includes(needle) || (b.project || '').toLowerCase().includes(needle));
      const botRow = (b) => `<button class="prow-s prow-b${bb?.id === b.id ? ' on' : ''}" data-bot="${escapeHtml(b.id)}"><span class="tbot">${icon('bot', 14)}</span>
          <span class="pn"><b>${escapeHtml(b.label)}</b>${b.project ? `<small>${escapeHtml(b.project)}</small>` : ''}</span>
          <span class="state ${b.status === 'working' ? 'working' : 'idle'}"><i class="dot ${b.status === 'working' ? 'working' : 'idle'}"></i>${escapeHtml(b.status || 'idle')}</span></button>`;
      api.body.innerHTML = (head('Pinned', pins) + pins.map(row).join('') + head('Other', rest) + rest.map(row).join('')
        + (bots.length ? `<div class="pick-grp">Bots</div>${bots.map(botRow).join('')}` : ''))
        || `<div class="sheet-empty">${q ? 'no sessions match.' : 'no sessions'}</div>`;
    };
    searchEl.addEventListener('input', () => { q = searchEl.value; draw(); });
    draw();
    api.body.onclick = (e) => {
      const b = e.target.closest('.prow-s');
      if (!b) return;
      if (b.dataset.bot) { openBotCard(b.dataset.bot); api.close(); return; }
      const n = b.dataset.n;
      if (dock.multi) { dock.sel.has(n) ? dock.sel.delete(n) : dock.sel.add(n); draw(); syncDock(); }
      else { closeBotCard(); focusSession(n); api.close(); }
    };
    if (dock.multi) {
      api.foot.classList.remove('hidden');
      api.foot.innerHTML = `<button class="sbtn" data-a="none">none</button><span class="grow"></span><button class="sbtn primary" data-a="ok">done</button>`;
      api.foot.onclick = (e) => {
        const a = e.target.closest('button')?.dataset.a;
        if (a === 'none') { dock.sel.clear(); draw(); syncDock(); } else if (a) api.close();
      };
    }
  });
}
dk.tchip.onpointerdown = (e) => e.preventDefault();
dk.tchip.onclick = openPicker;

// The box grows with its text, up to 30% of the screen. Phones keep it on its own row (style.css), so the buttons never move.
function autoGrow() {
  const el = els.sendInput;
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight, window.innerHeight * 0.3)}px`;
  // Typing a longer text: the target / size / mode controls on the left step aside and the box takes their room (owner 2026-12-01).
  // In on a second line, out only when the box is empty (a send or a delete): no flicker as the wider box rewraps the text.
  const dk = el.closest?.('.dock'); if (!dk) return;
  const cs = getComputedStyle(el), lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4;
  const multi = el.scrollHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) > lh * 1.5;
  if (multi) dk.classList.add('ml'); else if (!el.value) dk.classList.remove('ml');
}

// ----- new session -----
// Project list: shown instantly from the last copy (memory, then localStorage), refreshed in the background.
const cachedDirs = () => { if (state.dirsCache) return state.dirsCache; try { const d = JSON.parse(lsGet('ghosty.dirs', 'null')); if (Array.isArray(d) && d.length) return (state.dirsCache = d); } catch { /* none */ } return undefined; };
async function fetchDirs() {
  try {
    const r = await fetch('/api/dirs');
    if (!r.ok) return null;
    const j = await r.json();
    const d = Array.isArray(j) ? j : (j.dirs || null);
    if (d && d.length) { state.dirsCache = d; lsSet('ghosty.dirs', JSON.stringify(d)); }
    return d;
  } catch { return null; }
}
function recentDirs() { try { return JSON.parse(lsGet(LS_RECENT, '[]')) || []; } catch { return []; } }
function addRecentDir(d) { lsSet(LS_RECENT, JSON.stringify([d, ...recentDirs().filter((x) => x !== d)].slice(0, 12))); }
function baseName(p) { return String(p || '').replace(/\/+$/, '').split('/').pop() || ''; }
function safeName(s) { return String(s).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32); }
const NEW_AGENTS = ['claude', 'codex', 'minimax', 'opencode', 'openrouter'];   // bash left out of the dialog (owner 2026-11-12); the API still takes it
const NEW_MODELS = { claude: { models: ['opus', 'sonnet', 'haiku', 'fable'], default: 'sonnet' }, codex: { models: ['gpt-6.1-sol'], default: 'gpt-6.1-sol' }, minimax: { models: ['MiniMax-M3', 'MiniMax-M4', 'DeepSeek-Flash'], default: 'MiniMax-M3' },
  opencode: { models: ['deepseek/deepseek-v4.1-flash-1214:free', 'deepseek/deepseek-v4.1-flash-1214', 'z-ai/glm-5.3-flash:free', 'z-ai/glm-5.3-flash', 'z-ai/glm-5.4', 'nvidia/nemotron-3.5-super-vl:free'], default: 'deepseek/deepseek-v4.1-flash-1214:free' },
  openrouter: { models: ['google/gemma-4-26b-a4b-it:free', 'google/gemma-4-31b-it:free', 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free', 'nvidia/nemotron-3.5-embed-8b:free', 'deepseek/deepseek-v4.1-flash-1214', 'z-ai/glm-5.3-flash', 'moonshotai/kimi-k2.6'], default: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free' } };
const NEW_DEFAULT_PROJECT = 'virtualpytest';   // preselected until the owner creates a session elsewhere (owner 2026-11-12)
const LS_NEW_LAST = 'ghosty.newLast';
const LS_NEW_DRAFT = 'ghosty.newDraft';
// Projects the picker offers: repos and worktrees under the home folder, no tmp / scratchpad / hidden-folder ones (same rule as the server).
function pickableDir(p) {
  const m = /^(\/home\/[^/]+|\/Users\/[^/]+|\/root)\/(.+)$/.exec(String(p || ''));
  return !!m && !m[2].startsWith('integration-lane/') && !m[2].split('/').some((x) => x.startsWith('.') || /^te?mp(?:$|[-_.])/i.test(x));
}
// main checkouts only: worktrees are made per task by the session itself (owner 2026-11-12)
const projectDirs = (dirs) => (dirs || []).filter((d) => d.git !== false && !d.worktree && pickableDir(d.path));
// The project a group's new session starts in: the group's own checkout first, then the folder that carries its name.
function projectDirFor(dirs, { project = '', cwd = '' } = {}) {
  const list = projectDirs(dirs);
  if (cwd) { const byPath = list.find((d) => d.path === cwd); if (byPath) return byPath; }
  const name = String(project || '').toLowerCase();
  if (!name) return null;
  return list.find((d) => String(d.name || '').toLowerCase() === name)
    || list.find((d) => baseName(d.path).toLowerCase() === name) || null;
}

// Two clicks (owner 2026-11-12): every choice of the last create is preselected, so "+" then "create" starts the same kind of session.
// `want` (owner 2026-12-05): the + on a project group's header names that project, so it arrives preselected instead of the last one.
function openNewSession(want) {
  const target = want && (typeof want.project === 'string' || typeof want.cwd === 'string') ? want : null;
  let last = {};
  try { last = JSON.parse(lsGet(LS_NEW_LAST, '{}')) || {}; } catch { /* none */ }
  let agent = NEW_AGENTS.includes(last.agent) ? last.agent : (NEW_AGENTS.includes(lsGet('ghosty.newAgent', '')) ? lsGet('ghosty.newAgent', '') : 'claude');
  const models = { ...(last.models || {}) };
  let catalog = state.newModels || NEW_MODELS;
  let dirs, nameTouched = false;   // dirs: undefined = loading, null = unavailable
  const priority = DEFAULT_PRIORITY;
  let cloud = last.cloud === true;   // cloud switch (owner 2026-11-30): a Claude session in an Anthropic cloud VM instead of a card here
  // CPU over 70 % (owner 2026-12-16): the cloud tick is on by default, whatever the last choice. Once on it stays on in this window; a tap on the tick wins.
  let cpuBusy = cpuOverload(state.cpuPct) ? state.cpuPct : null, cloudTouched = false;
  const inCloud = () => startsInCloud({ agent, cloud, busy: cpuBusy != null, touched: cloudTouched });
  let harness = true;   // harness tick (owner 2026-12-06): unticked = light Claude Code (bare-mode.js), no automatic checks; on again each new dialog
  let freeOnly = false;   // model list: paid models until the free box is ticked (then only free ones)
  let draft = {};
  try { draft = JSON.parse(lsGet(LS_NEW_DRAFT, '{}')) || {}; } catch { /* none */ }
  // an unfinished draft survives a mistaken close: restore the last incomplete create
  if (draft && typeof draft === 'object') {
    if (NEW_AGENTS.includes(draft.agent)) agent = draft.agent;
    if (draft.model) models[draft.agent || agent] = draft.model;
    cloud = draft.cloud === true;
    harness = draft.harness !== false;
    if (draft.freeOnly !== undefined) freeOnly = draft.freeOnly === true;
  }
  openSheet('New session', ({ body, foot, close }) => {
    body.closest('.sheet').classList.add('newsess');
    body.closest('.sheet-back').classList.add('center');
    body.innerHTML = `
      <div class="nsrow"><div class="seg" id="nsAgent">${NEW_AGENTS.map((a) => `<button data-a="${a}" class="${a === agent ? 'on' : ''} ${a}">${a}</button>`).join('')}</div>
        </div>
      <div class="nsmodelrow"><div class="ucombo nsmodels"><button type="button" class="nsmodel" id="nsModelBtn" aria-label="Model" aria-haspopup="listbox" aria-expanded="false"><span class="ucl" id="nsModelText"></span></button>
        <div class="ucpanel hidden" id="nsModelPanel" role="listbox" aria-label="Model"></div></div>
        <label class="nsfree" id="nsFree"><input type="checkbox" id="nsFreeBox"> free</label>
        <label class="nscloud" id="nsCloud" title="Run in an Anthropic cloud VM: code only, it pushes a claude/ branch"><input type="checkbox" id="nsCloudBox">cloud</label>
        <label class="nscloud" id="nsHarness" title="Untick for a light Claude Code: no CLAUDE.md / AGENTS.md, hooks, plugins, skills or MCP, only the Bash tool and a short descriptive prompt, and no automatic check types into it"><input type="checkbox" id="nsHarnessBox">harness</label></div>
      <div class="nscpu hidden" id="nsCpu" role="status"></div>
      <div class="nsprojectrow"><div class="ucombo nsproj"><button type="button" class="ucb" id="nsProj" aria-label="Choose a project"><span class="ucl">choose a project…</span></button>
        <div class="ucpanel hidden" id="nsPanel"><input class="ucs" id="nsSearch" type="search" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="search projects or type a path…"><div class="uclist" id="nsDirs"><div class="sheet-empty">loading…</div></div></div></div></div>
      <div class="nsprompt" id="nsDrop"><textarea class="sheet-in" id="nsPrompt" rows="5" placeholder="first message (optional) — drop or paste images / PDFs / .md here"></textarea>
        <div class="nstools"><button type="button" class="icon-btn nsclip" id="nsAttach" aria-label="Attach a file" title="Attach a file">${icon('paperclip', 16)}</button>
          <button type="button" class="icon-btn nsmic" id="nsMic" aria-label="Dictate the prompt" title="Dictate the prompt">${icon('mic', 16)}</button></div>
        <input type="file" id="nsFile" accept="${UPLOAD_ACCEPT}" multiple hidden></div>
      <div class="nsname"><label class="flab" for="nsName">name</label><input class="sheet-in" id="nsName" maxlength="32" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="session name"></div>
      <input type="hidden" id="nsCwd">`;
    foot.classList.remove('hidden');
    foot.innerHTML = `<button class="sbtn" data-a="cancel">cancel</button><span class="grow"></span><button class="sbtn primary" id="nsGo" data-a="go">create</button>`;
    const nameIn = body.querySelector('#nsName'), cwdIn = body.querySelector('#nsCwd'), list = body.querySelector('#nsDirs');
    const panel = body.querySelector('#nsPanel'), search = body.querySelector('#nsSearch'), projBtn = body.querySelector('#nsProj');
    const promptIn = body.querySelector('#nsPrompt'), modelBtn = body.querySelector('#nsModelBtn'), modelPanel = body.querySelector('#nsModelPanel'), modelText = body.querySelector('#nsModelText'), clip = body.querySelector('#nsAttach');
    // The model list is a dropdown of its own: it always opens downwards, the same for every agent (owner 2026-12-03).
    // A native <select> is not used: the browser opens its popup up or down by itself, so the list landed over the top bar.
    const closeModelList = () => { modelPanel.classList.add('hidden'); modelBtn.setAttribute('aria-expanded', 'false'); };
    const taken = (n) => state.sessions.some((s) => s.name === n);
    // put the unfinished draft back into the fields once the project list is ready
    const restoreDraft = () => {
      if (!draft || typeof draft !== 'object') return;
      // the project the owner tapped + on wins over the draft's folder; the draft's name and prompt still come back
      if (draft.cwd && !(target && cwdIn.value)) {
        cwdIn.value = draft.cwd;
        const d = (dirs || []).find((x) => x.path === draft.cwd);
        if (d) pick(draft.cwd); else { projBtn.querySelector('.ucl').textContent = baseName(draft.cwd) || draft.cwd; projBtn.title = draft.cwd; projBtn.classList.add('sel'); }
      }
      if (draft.name) { nameIn.value = draft.name; nameTouched = true; }
      if (draft.prompt !== undefined) promptIn.value = draft.prompt;
    };
    let uploading = 0;   // pictures still on their way: create waits, or the prompt would go without them
    let draftTimer = null;
    const saveDraft = () => { clearTimeout(draftTimer); draftTimer = setTimeout(() => {
      lsSet(LS_NEW_DRAFT, JSON.stringify({ agent, model: models[agent], cwd: cwdIn.value, priority, cloud, harness, freeOnly, name: nameIn.value, prompt: promptIn.value }));
    }, 300); };
    // The field stays empty (owner 2026-12-03): a typed name is kept, and create fills one only when it is left empty
    const suggest = () => {
      if (nameTouched) return;
      nameIn.placeholder = promptIn.value.trim() ? 'named from your prompt' : 'session name';
      nameIn.value = '';
    };
    const modelOf = (a, list) => { const c = catalog[a] || { models: [] }; const l = list || c.models; return l.includes(models[a]) ? models[a] : (c.default && l.includes(c.default) ? c.default : l[0] || null); };
    // The owner sees the model by its coherent name (deepseek-v4.1-flash-1214 on MiniMax, OpenCode and OpenRouter,
    // owner 2026-12-16); any other model keeps its provider/model id, free entries are marked for quick scanning.
    const modelLabel = (m) => {
      if (agent === 'claude') return { opus: 'Opus 5.6', sonnet: 'Sonnet 5.6', haiku: 'Haiku 5.5', fable: 'Fable 5.2' }[m] || m;
      const name = displayModelName(m, agent);
      return m.endsWith(':free') ? `${name} (free)` : name;
    };
    const currentModels = () => {   // ticked: free models; unticked: paid models, for either OpenCode or OpenRouter
      const c = catalog[agent] || { models: [] };
      return (agent === 'opencode' || agent === 'openrouter') ? c.models.filter((m) => m.endsWith(':free') === freeOnly) : c.models;
    };
    const drawModels = () => {
      const list = currentModels();
      const cur = modelOf(agent, list);
      // keep the stored selection inside the currently shown list
      if (!list.includes(models[agent])) models[agent] = cur;
      modelText.textContent = cur ? modelLabel(cur) : '';
      // the list lives under the button, in the page: it opens downwards, never over the top bar
      modelPanel.innerHTML = list.map((m) => `<button type="button" class="uci${m === cur ? ' on' : ''}" role="option" aria-selected="${m === cur}" data-m="${escapeHtml(m)}">${escapeHtml(modelLabel(m))}</button>`).join('');
      body.querySelector('.nsmodels').classList.toggle('hidden', !list.length);
      closeModelList();
    };
    // main checkouts only: worktrees are made per task by the session itself (owner 2026-11-12)
    const projects = () => projectDirs(dirs);
    const drawDirs = () => {
      if (!dirs) { list.innerHTML = `<div class="sheet-empty">${dirs === null ? 'project list unavailable — type a path' : 'loading…'}</div>`; return; }
      const q = search.value.trim().toLowerCase();
      const rec = recentDirs();
      const rank = (d) => { const i = rec.indexOf(d.path); return i < 0 ? 99 : i; };
      const favs = state.layout.favDirs, isFav = (d) => favs.includes(d.path);
      const items = projects().filter((d) => !q || d.path.toLowerCase().includes(q) || (d.name || '').toLowerCase().includes(q))
        .sort((x, y) => isFav(y) - isFav(x) || rank(x) - rank(y) || (x.name || '').localeCompare(y.name || ''));
      const typed = /^\//.test(q) && !items.some((d) => d.path.toLowerCase() === q) ? `<button type="button" class="uci" data-p="${escapeHtml(search.value.trim())}"><b>use path</b> <span class="dim">${escapeHtml(search.value.trim())}</span></button>` : '';
      const star = (d) => `<button type="button" class="nsfav${isFav(d) ? ' on' : ''}" data-fav="${escapeHtml(d.path)}" aria-pressed="${isFav(d)}" aria-label="Favorite ${escapeHtml(d.name || baseName(d.path))}" title="${isFav(d) ? 'remove from favorites' : 'add to favorites'}">${icon('star', 16)}</button>`;
      list.innerHTML = typed + (items.map((d) => `<div class="nsitem"><button type="button" class="uci${d.path === cwdIn.value ? ' on' : ''}" data-p="${escapeHtml(d.path)}">${rank(d) < 99 ? '<i class="rec">●</i> ' : ''}<b>${escapeHtml(d.name || baseName(d.path))}</b>${d.branch ? ` <em>${escapeHtml(d.branch)}</em>` : ''}<small>${escapeHtml(d.path)}</small></button>${star(d)}</div>`).join('')
        || (typed ? '' : '<div class="sheet-empty">no project matches</div>'));
    };
    const pick = (p) => {
      cwdIn.value = p;
      const d = (dirs || []).find((x) => x.path === p);
      projBtn.querySelector('.ucl').textContent = d ? `${d.name || baseName(p)}${d.branch ? ` · ${d.branch}` : ''}` : baseName(p) || p;
      projBtn.title = p;
      projBtn.classList.add('sel');
      suggest();
      saveDraft();
    };
    projBtn.onclick = (e) => { e.stopPropagation(); const open = panel.classList.contains('hidden'); panel.classList.toggle('hidden', !open); if (open) { search.value = ''; drawDirs(); search.focus(); closeModelList(); } };
    panel.onclick = (e) => { e.stopPropagation(); const s = e.target.closest('.nsfav'); if (s) { toggleFavDir(s.dataset.fav, () => { const top = list.scrollTop; drawDirs(); list.scrollTop = top; }); return; } const b = e.target.closest('.uci'); if (b) { pick(b.dataset.p); panel.classList.add('hidden'); } };   // a click closes the list; the preselect must not
    search.oninput = drawDirs;
    body.addEventListener('click', (e) => { if (!e.target.closest('.nsproj')) panel.classList.add('hidden'); if (!e.target.closest('.nsmodels')) closeModelList(); });
    nameIn.oninput = () => { nameTouched = !!nameIn.value.trim(); if (!nameTouched) suggest(); saveDraft(); };   // emptied again: back to automatic
    promptIn.addEventListener('input', () => { suggest(); saveDraft(); });
    // one button, each tap the next priority (owner 2026-12-01: compact)
    const cloudBox = body.querySelector('#nsCloudBox'), harnessBox = body.querySelector('#nsHarnessBox');
    const drawCloud = () => {   // Claude (Anthropic VM) or Codex (OpenAI's Codex Cloud); on: the first message is the task
      const can = agent === 'claude' || agent === 'codex';
      const codex = agent === 'codex';
      body.querySelector('#nsCloud').classList.toggle('hidden', !can);
      body.querySelector('#nsCloud').title = codex ? "Run on OpenAI's Codex Cloud: code only, it uses the project's pushed branch" : 'Run in an Anthropic cloud VM: code only, it pushes a claude/ branch';
      const on = inCloud();
      cloudBox.checked = on;
      const why = on && !cloudTouched && cpuBusy != null ? cpuCloudNote(cpuBusy) : '';
      body.querySelector('#nsCpu').textContent = why;
      body.querySelector('#nsCpu').classList.toggle('hidden', !why);
      body.querySelector('.nsmodelrow').classList.toggle('nomodel', codex && on);   // Codex Cloud picks its own model; the ticks stay
      body.querySelector('#nsHarness').classList.toggle('hidden', agent === 'bash' || on);   // every local start is Claude Code (Codex, MiniMax, OpenCode, OpenRouter on their seats): each can drop the harness
      harnessBox.checked = harness;
      promptIn.placeholder = on
        ? (codex ? "the task for the Codex cloud session (required) — it runs on OpenAI's side" : 'the task for the cloud session (required) — it pushes a claude/ branch')
        : 'first message (optional) — drop or paste images / PDFs / .md here';
      foot.querySelector('#nsGo').textContent = on ? 'start in cloud' : 'create';
    };
    cloudBox.onchange = () => { cloud = cloudBox.checked; cloudTouched = true; drawCloud(); saveDraft(); };
    state.newCloudSync = () => {
      if (!body.isConnected) { state.newCloudSync = null; return; }
      if (cpuBusy != null || !cpuOverload(state.cpuPct) || foot.querySelector('#nsGo').disabled) return;   // a start under way keeps its place
      cpuBusy = state.cpuPct;
      drawCloud();
    };
    harnessBox.onchange = () => { harness = harnessBox.checked; saveDraft(); };
    const freeBox = body.querySelector('#nsFreeBox');
    const drawFree = () => {   // both OpenCode and OpenRouter expose a free-only view
      body.querySelector('#nsFree').classList.toggle('hidden', !['opencode', 'openrouter'].includes(agent));
      freeBox.checked = freeOnly;
    };
    freeBox.onchange = () => { freeOnly = freeBox.checked; drawModels(); saveDraft(); };
    // A text-only model (OpenCode glm-5.3, nemotron-3.5-lightning) cannot read a picture: hide the attach control and refuse drop / paste.
    const drawMedia = () => {
      const off = isTextOnlyModel(agent, models[agent]);
      clip.classList.toggle('hidden', off);
      if (!inCloud()) promptIn.placeholder = off ? 'first message (optional)' : 'first message (optional) — drop or paste images / PDFs / .md here';
    };
    body.querySelector('#nsAgent').onclick = (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      agent = b.dataset.a;
      for (const x of body.querySelectorAll('#nsAgent button')) x.classList.toggle('on', x === b);
      drawCloud();
      drawFree();
      drawMedia();
      drawModels(); suggest(); saveDraft();
    };
    // the model dropdown: opens downwards under the button, closes on a pick, on Escape or on a click outside
    modelBtn.onclick = (e) => {
      e.stopPropagation();
      const open = modelPanel.classList.contains('hidden');
      modelPanel.classList.toggle('hidden', !open);
      modelBtn.setAttribute('aria-expanded', String(open));
      if (open) panel.classList.add('hidden');   // one list at a time
    };
    modelPanel.onclick = (e) => {
      e.stopPropagation();
      const b = e.target.closest('[data-m]');
      if (!b) return;
      models[agent] = b.dataset.m;
      closeModelList();
      drawModels(); drawMedia(); saveDraft();
    };
    modelBtn.onkeydown = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); closeModelList(); return; }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      const rows = [...modelPanel.querySelectorAll('[data-m]')];
      if (!rows.length) return;
      if (modelPanel.classList.contains('hidden')) { modelPanel.classList.remove('hidden'); modelBtn.setAttribute('aria-expanded', 'true'); }
      const at = rows.findIndex((r) => r.dataset.m === models[agent]);
      const next = e.key === 'ArrowDown' ? Math.min(at + 1, rows.length - 1) : Math.max(at - 1, 0);
      rows[next].focus();
    };
    modelPanel.onkeydown = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); closeModelList(); modelBtn.focus(); return; }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const rows = [...modelPanel.querySelectorAll('[data-m]')];
      const at = rows.indexOf(document.activeElement);
      e.preventDefault();
      const next = e.key === 'ArrowDown' ? Math.min(at + 1, rows.length - 1) : Math.max(at - 1, 0);
      rows[next]?.focus();
    };
    // attachments: picked, pasted or dropped files are uploaded to the codebox and added to the prompt as @path
    const attach = async (files) => {
      if (isTextOnlyModel(agent, models[agent])) return;   // a text-only model reads no picture
      const fs = Array.from(files || []).filter(uploadType);
      if (!fs.length) { toast(UPLOAD_HINT); return; }
      clip.classList.add('busy'); uploading++;
      try {
        const paths = [];
        for (const f of fs) paths.push(`@${(await uploadOne(f)).path}`);
        const cur = promptIn.value;
        promptIn.value = (cur && !/\s$/.test(cur) ? `${cur} ` : cur) + paths.join(' ') + ' ';
        promptIn.focus();
        saveDraft();
      } catch (err) { toast(`upload failed: ${err.message || 'network error'}`, 4000); }
      finally { clip.classList.toggle('busy', --uploading > 0); }
    };
    clip.onclick = () => body.querySelector('#nsFile').click();
    // dictation: the words land in the prompt box to be read and corrected; only the create button starts the session
    const mic = body.querySelector('#nsMic');
    const dictation = createDictation({
      alive: () => body.isConnected,
      onText: (text) => { promptIn.value = appendText(promptIn.value, text); promptIn.scrollTop = promptIn.scrollHeight; suggest(); saveDraft(); },
      onError: (msg) => toast(msg, 4000),
      onState: (s) => {
        mic.innerHTML = icon(s === 'recording' ? 'square' : 'mic', 16);
        mic.classList.toggle('rec', s === 'recording');
        mic.classList.toggle('busy', s === 'opening' || s === 'busy');
        mic.title = s === 'recording' ? 'Stop recording' : s === 'busy' ? 'Transcribing…' : 'Dictate the prompt';
        mic.setAttribute('aria-label', mic.title);
      },
    });
    mic.onpointerdown = (e) => e.preventDefault();   // the phone keyboard stays as it is
    mic.onclick = () => { if (!foot.querySelector('#nsGo').disabled) dictation.toggle(); };
    body.querySelector('#nsFile').onchange = (e) => { attach(e.target.files); e.target.value = ''; };
    promptIn.addEventListener('paste', (e) => { if (isTextOnlyModel(agent, models[agent])) return; const fs = Array.from(e.clipboardData?.files || []); if (fs.length) { e.preventDefault(); attach(fs); } });
    const drop = body.querySelector('#nsDrop');
    // the whole dialog (backdrop included) takes the drop while it is open: the focus is here, the dock behind it must not get the picture
    const dropZone = body.closest('.sheet-back');
    for (const t of ['dragover', 'dragleave', 'drop']) dropZone.addEventListener(t, (e) => {
      if (!Array.from(e.dataTransfer?.types || []).includes('Files')) return;
      e.preventDefault(); e.stopPropagation();   // the dock's page-wide drop handler must not take it
      if (isTextOnlyModel(agent, models[agent])) return;
      drop.classList.toggle('over', t === 'dragover');
      if (t === 'drop') attach(e.dataTransfer.files);
    });
    promptIn.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); foot.querySelector('#nsGo').click(); } });
    foot.onclick = async (e) => {
      const a = e.target.closest('button')?.dataset.a;
      if (a === 'cancel') return close();
      if (a !== 'go') return;
      if (uploading) { toast('a file is still uploading — wait a moment'); return; }
      if (dictation.state() !== 'idle') { toast(dictation.state() === 'recording' ? 'still recording — tap the stop button first' : 'your words are still being written — wait a moment'); return; }
      let name = safeName(nameIn.value);
      const cwd = cwdIn.value.trim(), model = modelOf(agent, currentModels()), prompt = promptIn.value.trim();
      if (!cwd) { toast('pick a project'); return; }
      const go = foot.querySelector('#nsGo');
      if (inCloud()) {   // cloud-start takes up to 2 min: no 20 s abort here
        if (!prompt) { toast('a cloud session needs its task in the first message'); return; }
        go.disabled = true; go.textContent = 'starting in cloud…';
        try {
          const r = await sendJson('/api/cloud-sessions', { agent, cwd, ...(agent === 'claude' ? { model } : {}), prompt, label: name });
          const j = await readJson(r);
          if (!r.ok || !j.ok) { toast(`cloud start failed: ${j.error || r.status}`, 8000); return; }
          addRecentDir(cwd);
          if (model) models[agent] = model;
          lsSet(LS_NEW_LAST, JSON.stringify({ agent, models, cwd, priority, cloud }));
          lsSet(LS_NEW_DRAFT, '{}');   // draft created: nothing unfinished left
          close();
          toast(agent === 'codex'
            ? `started Codex cloud task${j.id ? ` ${j.id}` : ''}${j.env ? ` in ${j.env}` : ''} — track it with codex cloud status`
            : `started in the cloud${j.branch ? ` — it pushes ${j.branch}` : ''}`, 6000);
          if (j.url) openStartedCloud(j.url);
        } catch (err) { toast(`cloud start failed: ${err.message}`); }
        finally { go.disabled = false; drawCloud(); }
        return;
      }
      go.disabled = true; go.textContent = name || !prompt ? 'creating…' : 'naming…';
      try {
        if (!name) {   // left empty: a prompt names it (about 6 s), otherwise the project's name (owner 2026-12-03)
          const j = prompt ? await sendJson('/api/new-session/name', { prompt }).then(jsonOrNull).catch(() => null) : null;
          const b = safeName(j?.name || '') || safeName(baseName(cwd)) || agent;   // no answer: never "undefined", the project
          name = b; for (let i = 2; taken(name); i++) name = safeName(`${b.slice(0, 28)}-${i}`);
          nameIn.value = name; go.textContent = 'creating…';
        }
        // The answer can get lost on a slow or relayed link (the session is made, the button stays "creating…" until a reload, owner
        // 2026-11-23): no answer in 20 s -> ask whether the session exists and carry on when it does.
        let r;
        try {
          const ac = new AbortController(), timer = setTimeout(() => ac.abort(), 20000);
          try { r = await sendJson('/api/sessions', { name, agent, cwd, priority, ...(model ? { model } : {}), ...(prompt ? { prompt } : {}), ...(agent !== 'bash' && !harness ? { harness: false } : {}) }, { signal: ac.signal }); }
          finally { clearTimeout(timer); }
        } catch {
          go.textContent = 'checking…';
          for (let i = 0; i < 5 && !r; i++) {
            await new Promise((ok) => setTimeout(ok, 1500));
            const list = await fetch('/api/sessions').then(jsonOrNull).catch(() => null);
            if ((list?.sessions || list || []).some?.((x) => x.name === name)) r = { ok: true, status: 200, json: async () => ({ ok: true, name }) };
          }
          if (!r) { toast('no answer from the server — check the session list before trying again', 6000); return; }
        }
        if (r.status === 404 || r.status === 405) { toast("server doesn't support this yet"); return; }
        const j = await readJson(r);
        const refused = createRefusal(r.status, j, name);
        if (refused) { toast(refused, 8000); return; }
        addRecentDir(cwd);
        if (model) models[agent] = model;
        lsSet(LS_NEW_LAST, JSON.stringify({ agent, models, cwd, priority, cloud }));
        lsSet(LS_NEW_DRAFT, '{}');   // draft created: nothing unfinished left
        lsSet('ghosty.newAgent', agent);
        close(); closeSide();
        const real = j.name || name;
        state.pendingNew = { name: real, at: Date.now() };
        await fetchInitial();
        openCard(real);
        toast(prompt ? `started ${real} with your prompt` : `started ${real} — type your prompt below`);
        if (!prompt) setTimeout(() => els.sendInput.focus(), 250);
      } catch (err) {
        toast(`create failed: ${err.message}`);
      } finally {
        go.disabled = false; drawCloud();
      }
    };
    drawCloud();
    drawFree();
    drawMedia();
    drawModels();
    suggest();
    fetch('/api/new-session/models').then(jsonOrNull).then((c) => { if (c) { catalog = state.newModels = { ...NEW_MODELS, ...c }; drawModels(); drawMedia(); } }).catch(() => {});
    dirs = cachedDirs();                        // instant when this browser has seen the list before
    loadLayout().then(drawDirs);                // stars set on another device
    // the project the owner tapped + on, else the last project (when it is still a main checkout), else virtualpytest
    const preselect = () => {
      if (cwdIn.value && projects().some((d) => d.path === cwdIn.value)) return;
      if (target) {
        const d = projectDirFor(dirs, target);
        if (d) pick(d.path);
        return;   // not in the list: leave the choice open rather than start in some other project
      }
      const def = projects().find((d) => d.path === last.cwd)?.path || projects().find((d) => d.name === NEW_DEFAULT_PROJECT)?.path;
      if (def) pick(def);
    };
    preselect();
    fetchDirs().then((d) => { if (d) dirs = d; else if (!dirs) dirs = null; preselect(); drawDirs(); restoreDraft(); if (!dirs) list.innerHTML = '<div class="sheet-empty">project list unavailable — type a path</div>'; });
    if (!matchMedia('(pointer: coarse)').matches) setTimeout(() => promptIn.focus(), 120);   // no keyboard pop on a phone
  });
}

// ----- kill session -----
function confirmKill(name) {
  const cloud = isCloud(name);
  openSheet(cloud ? 'Remove cloud session' : 'Kill session', ({ body, foot, close }) => {
    body.innerHTML = `<p class="warn">${cloud ? `This takes <b>${escapeHtml(name)}</b> off this dashboard. The session and its conversation stay on the Claude account.` : `This ends the tmux session <b>${escapeHtml(name)}</b> and everything running in it.`}</p>
      <label class="flab">type the session name to confirm</label>
      <input class="sheet-in" id="killIn" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="${escapeHtml(name)}">`;
    foot.classList.remove('hidden');
    foot.innerHTML = `<button class="sbtn" data-a="cancel">cancel</button><span class="grow"></span><button class="sbtn danger solid" id="killGo" data-a="go" disabled>${cloud ? 'remove' : 'kill'}</button>`;
    const inp = body.querySelector('#killIn'), go = foot.querySelector('#killGo');
    inp.oninput = () => { go.disabled = inp.value.trim() !== name; };
    foot.onclick = async (e) => {
      const a = e.target.closest('button')?.dataset.a;
      if (a === 'cancel') return close();
      if (a !== 'go' || go.disabled) return;
      go.disabled = true;
      try {
        const r = await fetch(`/api/sessions/${encodeURIComponent(name)}?confirm=${encodeURIComponent(name)}&by=owner`, { method: 'DELETE' });
        if (r.status === 404 || r.status === 405) {
          const j = await readJson(r, null);
          toast(j && j.error ? j.error : "server doesn't support this yet");
          return;
        }
        if (!r.ok) { toast(`kill failed: HTTP ${r.status}`); return; }
        close();
        toast(cloud ? `removed ${name}` : `killed ${name}`);
        dock.sel.delete(name);
        await fetchInitial();
      } catch (err) {
        toast(`kill failed: ${err.message}`);
      } finally { go.disabled = inp.value.trim() !== name; }
    };
    setTimeout(() => inp.focus(), 120);
  });
}

// ----- sidebar wiring (new-session button, collapsible leases) -----
(function wireSide() {
  const nb = $('#newSessBtn');
  if (nb) nb.onclick = openNewSession;
  $('#topNewBtn').onclick = openNewSession;
  setInterval(tickSide, 1000);
})();
loadDock();

function renderAll() {
  renderTabStrip();
  renderSide();
  if (state.mode === 'card') renderCard();
  if (state.mode === 'grid') renderGrid();
  if (state.mode === 'list') renderList();
  syncAll();
}

// ---------- alerts: "needs you" transitions ----------
state.workStart = {}; state.doneToasted = {};
// the manager's open questions for the owner (ledger): shown in the NEEDS YOU strip next to the sessions that need you
state.ownerAsks = [];
async function pollOwnerAsks() {
  try {
    const r = await fetch('/api/owner-asks');
    if (!r.ok) return;
    const j = await r.json();
    const key = JSON.stringify(j.asks || []);
    if (key === state.ownerAsksKey) return;
    state.ownerAsksKey = key; state.ownerAsks = j.asks || [];
    els.attention.dataset.key = '';   // force the strip to redraw
    renderAll();   // the manager's dot and the filter counts follow its open questions
    renderAttention(); renderSummary(); sidePanel?.asksChanged();
  } catch { /* offline: keep what we had */ }
}
setInterval(pollOwnerAsks, 15000);
setTimeout(pollOwnerAsks, 1500);
// suggestions parked with the owner by the Opus triage (suggestion-triage.js): one chip in the NEEDS YOU strip
state.parked = [];
async function pollParked() {
  try {
    const r = await fetch('/api/suggestions/owner');
    if (!r.ok) return;
    const j = await r.json();
    const items = j.items || [], undelivered = j.undelivered || [];
    const lostKey = JSON.stringify(undelivered.map((i) => [i.session, i.n, i.by, i.plain || '', !!i.unsimplified]));
    const key = JSON.stringify(items.map((i) => [i.session, i.n, i.plain || '', !!i.doneSince, !!i.unsimplified]));
    if (key === state.parkedKey && lostKey === state.undeliveredKey) return;
    state.parkedKey = key; state.parked = items;
    state.undeliveredKey = lostKey; state.undelivered = undelivered;
    els.attention.dataset.key = '';
    renderAttention(); renderSummary();
  } catch { /* offline: keep what we had */ }
}
setInterval(pollParked, 15000);
setTimeout(pollParked, 1500);
function alertTransitions() {
  const fresh = [];
  const finished = [];
  for (const s of state.sessions) {
    const now = stateOf(s.name);
    const prev = state.prevState[s.name];
    // "needs you" only when NEEDS YOU lists it: a stop its starter or the manager answers raises no toast or notification (owner 2026-11-30)
    if (now === 'waiting' && prev && prev !== 'waiting' && isOwnersTurn(state.status[s.name])) fresh.push(s.name);
    // a session that really worked for a while and finished: a quick "<task> - Done" toast, never a popup
    if (now === 'working' && prev !== 'working') state.workStart[s.name] = Date.now();
    if (now === 'done' && prev === 'working' && Date.now() - (state.workStart[s.name] || Date.now()) > 15000 && state.doneToasted[s.name] !== state.status[s.name]?.doneAt) {
      state.doneToasted[s.name] = state.status[s.name]?.doneAt;
      finished.push(s.name);
    }
    state.prevState[s.name] = now;
  }
  if (finished.length && !document.hidden && !fresh.length) toast(`${finished.map(displayName).join(', ')} \u2013 Done`, 3500);
  if (!fresh.length) return;
  if (navigator.vibrate) navigator.vibrate([60, 60, 60]);
  if (!document.hidden) {
    toast(`${fresh.map(displayName).join(', ')} needs you`, 3000);
    return;
  }
  if (!state.notify || state.pushOn || !('Notification' in window) || Notification.permission !== 'granted') return;
  navigator.serviceWorker?.ready.then((reg) => {
    for (const n of fresh) {
      reg.showNotification(`${displayName(n)} needs you`, {
        body: state.status[n]?.waitReason || 'waiting for your answer',
        tag: `ghosty-${n}`, renotify: true, icon: '/icon-192.png', data: { session: n },
      });
    }
  }).catch(() => {});
}

// ---------- Alerts feed: the push feed rendered in the page (bell + unread count + panel) ----------
const alertsUi = { items: [] };
const ALERT_READ_KEY = 'ghosty.alerts.lastRead';
const alertsLastRead = () => { try { return Number(localStorage.getItem(ALERT_READ_KEY)) || 0; } catch { return 0; } };
const alertsMarkRead = () => { try { const m = Math.max(0, ...alertsUi.items.map((i) => i.id)); localStorage.setItem(ALERT_READ_KEY, String(m)); } catch {} paintAlerts(); };
function paintAlerts() {
  const last = alertsLastRead();
  // Routine deploy notices (started/done) stay in the panel but don't inflate the badge.
  const n = alertsUi.items.filter((i) => i.id > last && !isRoutineAlert(i)).length;
  const c = $('#alertsCount');
  c.textContent = n > 99 ? '99+' : String(n);
  c.classList.toggle('hidden', !n);
  $('#alertsBtn').title = n ? `${n} unread alert${n > 1 ? 's' : ''}` : 'Alerts: what the manager and ghosty told you';
}
async function pollAlerts() {
  try {
    const r = await fetch('/api/push/feed?since=0');
    if (!r.ok) return;
    alertsUi.items = (await r.json()).items || [];
    paintAlerts();
    alertsUi.redraw?.();
  } catch {}
}
function alertsHtml() {
  const last = alertsLastRead();
  const items = alertsUi.items.slice().reverse();
  const safeUrl = (u) => (/^(https?:\/\/|\/)/.test(u || '') ? u : '');
  return items.map((i) => {
    const u = i.url && i.url !== '/' ? safeUrl(i.url) : '';
    const d = new Date(i.at);
    const routine = isRoutineAlert(i);
    const classes = `al ${escapeHtml(i.priority || 'default')}${i.id > last && !routine ? ' unread' : ''}${routine ? ' routine' : ''}`;
    return `<div class="${classes}"><div class="at"><b>${escapeHtml(i.title || '')}</b><time>${isNaN(d) ? '' : d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' + d.toTimeString().slice(0, 5)}</time></div>${i.body ? `<div class="ab">${escapeHtml(i.body)}</div>` : ''}${u ? `<a href="${escapeHtml(u)}" target="_blank" rel="noopener">open</a> ` : ''}${i.tag ? `<span class="tg">${escapeHtml(i.tag)}</span>` : ''}</div>`;
  }).join('') || '<div class="sheet-empty">no alerts yet</div>';
}

// ----- Harness (⋮ menu): the harness poster page (owner 2026-12-06), which links to the closing rules page.
// Both are shared pages (pages.js, `page publish`); their sources are in docs/harness-pages/.
// A dashboard page shown over the session area, the full size of the app, with a Close button (owner 2026-12-06: "open in app in
// the same container as the session ... and have a btn to close"). Its own links (Overview, Rules, Project) move inside it.
const PAGES = [
  { id: 'harness', label: 'Harness', url: '/p/harness-poster/' },
  { id: 'rules', label: 'Rules', url: '/rules.html' },
  { id: 'map', label: 'Map', open: () => openMap() },
  { id: 'hermes', label: 'Hermes', tab: () => `https://${location.hostname}:9119/` },   // not framed: it does not work inline (owner 2026-12-06)
  { id: 'history', label: 'Sessions', open: () => openSessionHistory() },
  { id: 'leases', label: 'Leases', open: () => openLeasesView() },
  { id: 'integration', label: 'Integration', open: () => openIntegrationView() },
  { id: 'decided', label: 'Decided for you', open: () => openDecidedView() },
  { id: 'manager', label: 'AI manager', open: () => openManager() },
  { id: 'usage', label: 'Usage & cost', open: () => openUsagePage() },
  { id: 'botscoring', label: 'Bot scoring', url: '/bot-scoring.html' },
  { id: 'discovery', label: 'Discovery', url: '/discovery.html' },
  { id: 'alerts', label: 'Alerts', open: () => openAlerts() },
  { id: 'pages', label: 'Pages', url: '/p/' },
  { id: 'agenthome', label: 'Shared repo', url: '/p/agent-home/' },   // the agent-home repo explorer, republished by codebox's skills sync (owner 2026-12-07)
  { id: 'tasks', label: 'V2 tasks', open: () => openTasks() },
  { id: 'platforms', label: 'Platforms', open: () => openPlatforms() },
  { id: 'decisions', label: 'Jev decisions', open: () => openDecisions() },
];
const SHEET_PAGE = { 'Map': 'map', 'Sessions': 'history', 'Leases': 'leases', 'Integration': 'integration', 'Decided for you': 'decided', 'AI manager': 'manager', 'Usage & cost': 'usage', 'Alerts': 'alerts', 'V2 tasks': 'tasks', 'Platforms': 'platforms', 'Jev decisions': 'decisions' };
function pageSelect(id) {
  const sel = $('#pageSel');
  if (!sel.options.length) sel.innerHTML = PAGES.map((p) => `<option value="${p.id}">${escapeHtml(p.label)}</option>`).join('');
  sel.value = PAGES.some((p) => p.id === id) ? id : ''; sel.dataset.cur = sel.value;
  sel.__dd?.sync?.();   // setting .value fires no change: the shared dropdown's label follows here
}
// the pane shows a sheet's body (no iframe) or a URL (iframe)
function showPaneHost(title) {
  $('#pageFrame').onload = null; $('#pageFrame').classList.add('hidden'); $('#pageFrame').src = 'about:blank';
  $('#pageHost').classList.remove('hidden'); $('#pageTab').classList.add('hidden');
  // the Langfuse link sits at the top right of the pane bar for the usage page (owner 2026-12-07)
  const lf = title === 'Usage & cost' ? state.links?.langfuse : null;
  const lfEl = $('#pageLf');
  if (lfEl) { if (lf) lfEl.href = lf; lfEl.classList.toggle('hidden', !lf); }
  pageSelect(SHEET_PAGE[title] || '');
  $('#pagePane').classList.remove('hidden'); els.main.classList.add('page-open');
}
function openPage(url) {
  if (paneSheet) { paneSheet.remove(); paneSheet = null; }
  const pane = $('#pagePane'), f = $('#pageFrame');
  $('#pageHost').classList.add('hidden'); f.classList.remove('hidden'); $('#pageTab').classList.remove('hidden');
  $('#pageLf')?.classList.add('hidden');
  const sync = () => { let u = url; try { u = f.contentWindow.location.pathname + f.contentWindow.location.search; } catch { /* another origin */ }
    $('#pageTab').href = u; };
  f.onload = sync; f.src = url; $('#pageTab').href = url;
  pageSelect(PAGES.find((p) => p.url === url)?.id || '');
  pane.classList.remove('hidden'); els.main.classList.add('page-open');
}
function openPageById(id) {
  const p = PAGES.find((x) => x.id === id); if (!p) return;
  if (p.tab) { window.open(p.tab(), '_blank', 'noopener'); const sel = $('#pageSel'); sel.value = (paneSheet || !$('#pageFrame').classList.contains('hidden')) ? (sel.dataset.cur || '') : ''; sel.__dd?.sync?.(); return; }
  if (p.open) { p.open(); }
  else openPage(typeof p.url === 'function' ? p.url() : p.url);
}
$('#pageSel').onchange = (e) => openPageById(e.target.value);
function closePage() {
  if (paneSheet) { paneSheet.remove(); paneSheet = null; }
  $('#pagePane').classList.add('hidden'); els.main.classList.remove('page-open'); $('#pageFrame').src = 'about:blank';
}
$('#pageClose').onclick = closePage;
// "Open in a tab" opens the real browser (owner 2026-12-06): the link guard (installLinkGuard below) sends it, like every link.
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#pagePane').classList.contains('hidden') && !document.querySelector('.sheet-back:not(.in-pane)')) closePage(); });
$('#harnessBtn').onclick = () => openPageById('harness');
// Rule switches: the sheet was removed (owner 2026-12-06); the switches are on /rules.html, which old ?switches=1 links open.
// The Map: the repository read as a picture (brain.js on the server). One picture of the whole tree, the
// words of the selected node beside it and the list of the areas under them.
//
// A workspace is a repo, so the map is per project: the sheet starts on the workspace the dashboard is
// filtered to, and the chips above the picture switch to another project's tree.
//
// The map is a picture of a tree that rarely moves, so it is kept between openings: the sheet shows the
// picture it already has, at once, and a fresh one is fetched in the background when the picture is older
// than the server's own cache (60 s). The drawn map lives in one node, so reopening does not draw it again.
// A project whose map is not drawn yet says so and asks again: the server draws it in a worker thread.
const mapData = {}, mapDataAt = {}, mapPanes = {};
let mapProject = '';
const mapProjects = () => [...new Set(state.sessions.map((s) => projectOf(s.name)).filter(Boolean))];

function openMap() {
  openSheet('Map', ({ body }) => {
    body.closest('.sheet').classList.add('uv-sheet', 'map-sheet');
    const projects = mapProjects();
    const wanted = state.fProject.length === 1 ? state.fProject[0] : '';
    if (!mapProject || !projects.includes(mapProject)) {
      mapProject = (wanted && wanted !== '-' && projects.includes(wanted)) ? wanted
        : (projects.includes('mycodebox') ? 'mycodebox' : (projects[0] || 'mycodebox'));
    }
    const row = document.createElement('div');
    row.className = 'map-kinds map-projects';
    for (const p of projects) {
      const b = document.createElement('button');
      b.className = `map-kind${p === mapProject ? ' on' : ''}`;
      b.textContent = p;
      // switch in place: reopening the sheet would flash it out and in over the whole screen
      b.onclick = () => {
        mapProject = p;
        for (const x of row.children) x.classList.toggle('on', x === b);
        loadMapFor(holder, p);
      };
      row.appendChild(b);
    }
    const holder = document.createElement('div');
    holder.className = 'map-holder';
    body.innerHTML = '';
    body.appendChild(row);
    body.appendChild(holder);
    loadMapFor(holder, mapProject);
  });
}

// The picture of a project: the one that is ready, or the note that it is being drawn.
function showMap(holder, project) {
  const data = mapData[project];
  if (!data) { holder.innerHTML = '<div class="sheet-empty">drawing the tree…</div>'; return; }
  let pane = mapPanes[project];
  if (!pane) {
    pane = document.createElement('div');
    pane.className = 'map-pane';
    mapPanes[project] = pane;
    const onOpen = (path) => openMapFile(project, path);
    pane._map = mountMapGraph(pane, data, { onOpen });
  }
  holder.innerHTML = '';
  holder.appendChild(pane);
  if (pane._map) pane._map.fit();   // the picture is fitted once it has a size: a detached pane has none
}

function loadMapFor(holder, project) {
  const fresh = mapData[project] && !mapIsStale(mapDataAt[project]);
  if (fresh) { showMap(holder, project); return; }
  getJson(`/api/map?project=${encodeURIComponent(project)}`, 60000)
    .then((d) => {
      if (!d || d.ok === false) {
        holder.innerHTML = `<div class="sheet-empty">no map for ${escapeHtml(project)}</div>`;
        return;
      }
      if (d.building) {   // the server is drawing it in a worker thread: ask again in a moment
        holder.innerHTML = '<div class="sheet-empty">drawing the tree…</div>';
        setTimeout(() => loadMapFor(holder, project), 1500);
        return;
      }
      mapData[project] = d;
      mapDataAt[project] = Date.now();
      showMap(holder, project);
      // the server is drawing a fresher picture in the background: take it when it is there
      if (d.refreshing) setTimeout(() => loadMapFor(holder, project), 5000);
    })
    .catch(() => { holder.innerHTML = '<div class="sheet-empty">map unavailable</div>'; });
}

// The file a cell opens: read in the project the map was drawn for.
function openMapFile(project, path) {
  getJson(`/api/map/file?path=${encodeURIComponent(path)}&project=${encodeURIComponent(project)}`, 15000)
    .then((f) => {
      const body = document.querySelector('.sheet-body');
      if (!body) return;
      body.insertAdjacentHTML('beforeend', `<div class="map-file"><div class="map-file-h">${escapeHtml(f.path)}</div><pre class="map-pre">${escapeHtml((f.text || '').slice(0, 40000))}</pre></div>`);
      body.scrollTop = body.scrollHeight;
    })
    .catch(() => {
      const body = document.querySelector('.sheet-body');
      if (body) body.insertAdjacentHTML('beforeend', '<div class="map-file">could not read that file</div>');
    });
}
$('#mapBtn').onclick = () => openPageById('map');
$('#hermesBtn').onclick = () => openPageById('hermes');   // Hermes web dashboard over Tailscale Serve (TASK-280)
$('#pagesBtn').onclick = () => openPageById('pages');   // shared pages (pages.js): agents' pages, any Claude account
$('#agentHomeBtn').onclick = () => openPageById('agenthome');   // the shared repo page (agent-home)

// ----- Session log (top of Sessions, owner 2026-12-06: no own ⋮ entry): one session's stats, the owner's prompts, its STATUS lines and
// the manager's events in time order. -> HTML, kept per session so reopening the view shows it at once -----
const sessionLogCache = new Map();
async function sessionLogHtml(n) {
  const st = state.status[n] || {};
  const [tl, us] = await Promise.all([
    getJson(`/api/timeline/${encodeURIComponent(n)}`, 20000),
    getJson('/api/usage', 20000).catch(() => null),
  ]);
  const u = us && Array.isArray(us.perSession) ? us.perSession.find((x) => x.session === n) : null;
  const facts = [
    ['agent', agentOf(n)], ['model', [st.model, st.effort].filter(Boolean).join(' · ')], ['state', listStateOf(n)],
    ['project', [st.repo, st.branch].filter(Boolean).join(' / ')], ['context left', st.contextLeft != null ? `${Math.round(st.contextLeft)}%` : ''],
    ['turns', u ? u.turns : ''], ['tokens', u ? fmtTok(u.total) : ''], ['API cost', u && u.cost != null ? fmtUsd(u.cost) : ''],
  ].filter(([, v]) => v !== '' && v != null);
  const rows = hv.logRowsHtml((tl.items || []).slice().reverse());
  return `<div class="tl-facts">${facts.map(([k, v]) => `<span><i>${escapeHtml(k)}</i> <b>${escapeHtml(String(v))}</b></span>`).join('')}</div>`
    + `<div class="tl-list">${rows || '<div class="sheet-empty">no events found for this session (only Claude sessions have a conversation file)</div>'}</div>`;
}

function openAlerts() {
  openSheet('Alerts', ({ body, foot }) => {
    foot.classList.remove('hidden');
    foot.innerHTML = '<button class="sbtn" data-a="read">mark all read</button><span class="grow"></span><button class="sbtn" data-a="close">close</button>';
    foot.onclick = (e) => {
      if (e.target.closest('[data-a="close"]')) closeSheet();
      if (e.target.closest('[data-a="read"]')) { alertsMarkRead(); draw(); }
    };
    // The notification on/off lives here (owner 2026-12-06): the More menu entry is gone,
    // the top-right bell opens this sheet and the switch turns the alerts on and off.
    const draw = () => {
      const on = notifyOn();
      body.innerHTML = `<button class="mswitch notify-sw${on ? ' on' : ''}" data-a="notify" aria-pressed="${on}"><i aria-hidden="true"></i><span>Notifications</span><b>${on ? 'On' : 'Off'}</b></button>`
        + `<div class="alist">${alertsHtml()}</div>`;
    };
    body.onclick = async (e) => {
      if (!e.target.closest('[data-a="notify"]')) return;
      await toggleNotify();
      draw();
    };
    alertsUi.redraw = () => { if (body.isConnected) draw(); else alertsUi.redraw = null; };
    draw();
  });
}
$('#alertsBtn').onclick = () => openPageById('alerts');
pollAlerts();
setInterval(pollAlerts, 30000);

// ---------- Web Push (bell) ----------
// The bell is "on" when this browser holds a real push subscription (works with the app closed).
// Without push support (plain HTTP, old browser) it falls back to in-page notifications.
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
// The alerts are on when the browser may show them: a real push subscription, or the in-page fallback.
const notifyOn = () => !!(state.notify || state.pushOn);
// The service worker never registers on plain http or with a blocked script: ready would wait forever.
const swReady = () => Promise.race([
  navigator.serviceWorker.ready,
  new Promise((_, rej) => setTimeout(() => rej(new Error('no service worker here')), 3000)),
]);

function urlB64ToBytes(s) {
  const pad = '='.repeat((4 - s.length % 4) % 4);
  const raw = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
function paintBell() {
  const on = notifyOn();
  // the top-right bell is green while the alerts can reach the phone; the switch in the sheet says the same
  els.alertsBtn?.classList.toggle('push-on', on);
  const sw = document.querySelector('[data-a="notify"]');
  if (sw) {
    sw.classList.toggle('on', on);
    sw.setAttribute('aria-pressed', String(on));
    const b = sw.querySelector('b');
    if (b) b.textContent = on ? 'On' : 'Off';
  }
}
async function postJson(url, body) {
  const r = await sendJson(url, body);
  if (!r.ok) throw new Error((await readJson(r)).error || `HTTP ${r.status}`);
}
async function pushSubscribe(reg) {
  const { key } = await (await fetch('/api/push/key')).json();
  let sub = await reg.pushManager.getSubscription();
  // A subscription made with a different server key can never receive our pushes.
  if (sub && sub.options?.applicationServerKey) {
    const cur = new Uint8Array(sub.options.applicationServerKey);
    const want = urlB64ToBytes(key);
    if (cur.length !== want.length || cur.some((b, i) => b !== want[i])) { await sub.unsubscribe(); sub = null; }
  }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToBytes(key) });
  await postJson('/api/push/subscribe', { subscription: sub.toJSON() });
  return sub;
}
async function pushUnsubscribe(reg) {
  const sub = await reg.pushManager.getSubscription();
  if (!sub) return;
  await postJson('/api/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {});
  await sub.unsubscribe();
}
// On load: reflect the real subscription, and silently re-subscribe if permission is granted
// and the user had notifications on but the subscription went missing.
async function syncPush() {
  if (!pushSupported()) return;
  try {
    const reg = await swReady();
    let sub = await reg.pushManager.getSubscription();
    if ((sub || state.notify) && Notification.permission === 'granted') {
      sub = await pushSubscribe(reg);   // also re-registers with the server (e.g. after its subs file was lost)
    }
    state.pushOn = !!sub;
  } catch (err) { console.warn('[push] sync failed:', err.message); state.pushOn = false; }
  paintBell();
}

async function toggleNotify() {
  if (!('Notification' in window)) { toast('notifications not supported here'); return; }
  if (!(state.notify || state.pushOn)) {
    const before = Notification.permission;
    const p = await Notification.requestPermission();
    if (p !== 'granted') {
      // Tell the server what this browser reports, so a blocked bell in the APK can be diagnosed.
      sendJson('/api/push/diag', {
        before, after: p, now: Notification.permission, secure: window.isSecureContext,
        standalone: matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches,
        referrer: document.referrer, ua: navigator.userAgent, origin: location.origin,
        push: pushSupported(), sw: !!navigator.serviceWorker?.controller,
      }).catch(() => {});
      toast(!window.isSecureContext ? `needs ${httpsHint()}`
        : Notification.permission === 'denied' ? 'notifications are off for this app - Android: App info > Notifications > allow, then tap the bell again'
        : 'permission not given - tap the bell again', 5000);
      return;
    }
    state.notify = true;
    paintBell();   // the switch in the alerts sheet follows the state at once, push or no push
    if (pushSupported()) {
      try { await pushSubscribe(await swReady()); state.pushOn = true; toast('push alerts on - works with the app closed'); }
      catch (err) { toast(`push failed: ${err.message}`, 5000); }
    } else toast('will alert when a session needs you');
  } else {
    state.notify = false;
    paintBell();
    if (pushSupported()) { try { await pushUnsubscribe(await swReady()); } catch {} }
    state.pushOn = false;
    toast('alerts off');
  }
  lsSet(LS_NOTIFY, state.notify ? '1' : '0');
  paintBell();
}

// ---------- swipe from left edge ----------
function wireSwipe() {
  let startX = 0, startY = 0, started = false, swiping = false;

  const onTouchStart = (e) => {
    if (!e.touches || e.touches.length !== 1) return;
    const t = e.touches[0];
    const fromEdge = t.clientX < 24;
    if (!fromEdge && !state.side) return;
    startX = t.clientX; startY = t.clientY; started = true; swiping = false;
  };
  const onTouchMove = (e) => {
    if (!started) return;
    const t = e.touches[0];
    const dx = t.clientX - startX;
    const dy = t.clientY - startY;
    if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      swiping = true;
      if (dx > 40 && startX < 24) els.edgeSwipe.classList.add('active');
    }
  };
  const onTouchEnd = (e) => {
    if (!started) return;
    els.edgeSwipe.classList.remove('active');
    const t = (e.changedTouches && e.changedTouches[0]) || { clientX: startX };
    const dx = t.clientX - startX;
    if (swiping) {
      if (state.side && dx < -80) closeSide();
      else if (!state.side && dx > 60 && startX < 24) openSide();
    }
    started = false; swiping = false;
  };

  document.addEventListener('touchstart', onTouchStart, { passive: true });
  document.addEventListener('touchmove',  onTouchMove,  { passive: true });
  document.addEventListener('touchend',   onTouchEnd,   { passive: true });
}

// ---------- swipe L/R on focused card / list row = next/prev session (board order) ----------
function stepSession(dir) {
  const order = byUrgency(visibleSessions());
  const i = order.findIndex((x) => x.name === state.active);
  const next = order[i + dir];
  if (i < 0 || !next) return;
  focusSession(next.name);
  // Animate whichever pane is visible: card mode -> cardPane, list mode ->
  // listPane. (QF-04: list-mode swipe now also gets the slide-in feedback.)
  const pane = state.mode === 'card' ? els.cardPane
            : state.mode === 'list' ? els.listPane
            : els.gridPane;
  pane.classList.remove('sl-l', 'sl-r');
  void pane.offsetWidth;
  pane.classList.add(dir > 0 ? 'sl-r' : 'sl-l');
  clearTimeout(stepSession.t);
  stepSession.t = setTimeout(() => pane.classList.remove('sl-l', 'sl-r'), 260);
  if (navigator.vibrate) navigator.vibrate(8);
}
function wireCardSwipe() {
  let sx = 0, sy = 0, on = false;
  els.cardPane.addEventListener('touchstart', (e) => {
    on = false;
    if (state.mode !== 'card' || e.touches.length !== 1) return;
    const t = e.touches[0];
    if (t.clientX < 24) return;                          // left edge belongs to the sidebar
    if (!e.target.closest('.h, .reader') || e.target.closest('pre, button')) return;
    sx = t.clientX; sy = t.clientY; on = true;
  }, { passive: true });
  els.cardPane.addEventListener('touchend', (e) => {
    if (!on) return; on = false;
    const t = e.changedTouches[0];
    const dx = t.clientX - sx, dy = t.clientY - sy;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) stepSession(dx < 0 ? 1 : -1);
  }, { passive: true });
}

// ---------- helpers ----------
function cssEscape(s) { return (window.CSS?.escape) ? CSS.escape(s) : String(s).replace(/"/g, '\\"'); }

// ---------- wire up ----------
els.menuBtn.onclick   = openSide;
$('#sideCollapseBtn').onclick = () => setDock(false);
$('#sideGroupBtn').onclick = openNewGroup;
$('#sideByProjectBtn').onclick = () => { state.layout.groupBy = state.layout.groupBy === 'project' ? '' : 'project'; saveLayout(); layoutSide(); syncByProjectBtn(); };
function syncByProjectBtn() { $('#sideByProjectBtn')?.classList.toggle('on', state.layout.groupBy === 'project'); }
syncByProjectBtn();
$('#resToggle').onclick = () => { state.resHidden = !state.resHidden; lsSet('ghosty.resHidden', state.resHidden ? '1' : '0'); applyRes(); };
$('#rowsToggle').onclick = () => { state.rowsFolded = !state.rowsFolded; lsSet('ghosty.rowsFolded', state.rowsFolded ? '1' : '0'); closeTilePop(); applyRows(); };
$('#rowsSum').onclick = () => $('#rowsToggle').click();   // the folded line opens too
applyRows();
$('#wsSelect').onchange = (e) => setFilters({ fProject: e.target.value ? [e.target.value] : [] });
applySimple();
$('#expertBtn').onclick = () => { state.simple = !state.simple; lsSet('ghosty.expert', state.simple ? '0' : '1'); applySimple(); };
wireSideDnd();
const layoutReady = loadLayout();   // fetchInitial reveals the open card once the folds are known
window.addEventListener('focus', loadLayout);
applyDock();
els.backBtn.onclick   = () => setMode(state.prevMode);
els.filterBtn.onclick = (e) => { e.stopPropagation(); state.filterOpen = !state.filterOpen; renderFilterBar(); };
document.addEventListener('pointerdown', (e) => { if (state.filterOpen && !e.target.closest('#filterBar, #filterBtn')) { state.filterOpen = false; renderFilterBar(); } });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && state.filterOpen) { state.filterOpen = false; renderFilterBar(); } });
for (const b of $$('.mode-btn')) b.onclick = () => setMode(b.dataset.mode);
// tapping a size always shows the grid at that size
for (const b of $$('.size-btn')) b.onclick = () => { const n = Number(b.dataset.size); if (n === 1) return setMode('card'); setGridSize(n); if (state.mode !== 'grid') setMode('grid'); };
for (const b of els.keys.querySelectorAll('button')) {
  // keep the soft keyboard open when tapping a quick key
  b.onpointerdown = (e) => e.preventDefault();
  b.onclick = () => sendKey(state.active, b.dataset.key);
}
els.sendBtn.onpointerdown = (e) => e.preventDefault();
els.sendBtn.onclick   = send;

// ----- voice input: tap the mic to record, tap again -> /api/transcribe (TinyASR or whisper on codebox) -> sent like typed text -----
const voice = { rec: null, stream: null, chunks: [], busy: false, cap: null };
const VOICE_MAX_MS = 120e3;
function voiceUi() {
  const b = els.micBtn;
  b.classList.toggle('rec', !!voice.rec);
  b.classList.toggle('busy', voice.busy);
  b.title = voice.rec ? 'Recording: tap to stop, transcribe and send' : voice.busy ? 'Transcribing…' : 'Voice: tap to record, tap again to transcribe and send';
  // Pinned loading bar at the top of the screen during transcription
  const vl = document.getElementById('voiceLoading');
  if (vl) vl.classList.toggle('on', !!voice.busy);
}
async function voiceStart() {
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    toast(!window.isSecureContext ? `the mic needs ${httpsHint()}` : 'no microphone support in this browser', 4000);
    return;
  }
  try { voice.stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  catch (err) { toast(`microphone blocked: ${err.message}`, 4000); return; }
  voice.chunks = [];
  voice.rec = new MediaRecorder(voice.stream);
  voice.rec.ondataavailable = (e) => { if (e.data && e.data.size) voice.chunks.push(e.data); };
  voice.rec.onstop = voiceDone;
  voice.rec.start();
  voice.cap = setTimeout(() => voice.rec && voice.rec.stop(), VOICE_MAX_MS);
  if (navigator.vibrate) navigator.vibrate(15);
  voiceUi();
}
async function voiceDone() {
  clearTimeout(voice.cap);
  const type = voice.rec?.mimeType || 'audio/webm';
  voice.stream?.getTracks().forEach((t) => t.stop());
  voice.rec = null; voice.stream = null;
  const blob = new Blob(voice.chunks, { type });
  voice.chunks = [];
  if (blob.size < 1000) { voiceUi(); toast('too short'); return; }
  voice.busy = true; voiceUi();
  try {
    const r = await fetch('/api/transcribe', { method: 'POST', headers: { 'content-type': type }, body: blob });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    const text = (j.text || '').trim();
    if (!text) { toast("didn't catch that"); return; }
    const cur = els.sendInput.value.trim();
    els.sendInput.value = cur ? `${cur} ${text}` : text;
    autoGrow();
    send();
  } catch (err) { toast(`transcription failed: ${err.message}`, 5000); }
  finally { voice.busy = false; voiceUi(); }
}
// one S / M / L size for every card's text: the button is in the dock on desktop (owner 2026-11-29) and in the card header on phones,
// which show one card (owner 2026-11-30)
$('#sizeBtn').onpointerdown = (e) => e.preventDefault();
$('#sizeBtn').onclick = cycleSize;
syncSizeBtn();
els.micBtn.onpointerdown = (e) => e.preventDefault();
els.micBtn.onclick = () => {
  if (voice.busy) return;
  if (voice.rec) voice.rec.stop(); else voiceStart();
};
// The keyboard may re-commit the sent text much later than the 80 ms re-clear above (3rd send in a row): strip it on any input.
els.sendInput.oninput = (e) => {
  const v = els.sendInput.value;
  const w = stripSentEcho(v, lastSent.text, lastSent.at, Date.now(), e && e.inputType);
  if (w !== v) els.sendInput.value = w;
  autoGrow();
};

// ----- image / PDF / text file attach: button, paste or drop -> /api/upload (saved on the codebox) -> "@path" added to the message -----
// uploadOne (in /upload.js) handles transient-error retry + timeout; see that
// file for the contract and the unit tests.
const dockRefusesMedia = () => { const bb = barBot(); return bb ? !botReadsFiles(bb) : allTextOnly(dockTargets().map((name) => [agentOf(name), state.status[name]?.model])); };   // a text-only model reads no picture; a bot needs its Vision / Files tools
async function attachImages(files) {
  if (dockRefusesMedia()) return;
  // Re-entrancy guard: the file input is separate from the attach button, so a second pick
  // (file picker already open when the first upload started) would otherwise start a second
  // upload while the first is still in flight. The two concurrent POSTs /api/upload can fail
  // the second with a 'Failed to fetch' on some mobile browsers. Drop the second pick silently.
  if (els.attachBtn.classList.contains('busy')) return;
  const imgs = Array.from(files || []).filter(uploadType);
  if (!imgs.length) { topToast(UPLOAD_HINT, 4000, 'error'); return; }
  els.attachBtn.classList.add('busy');
  try {
    const paths = [];
    for (const f of imgs) {
      const j = await uploadOne(f);
      paths.push(`@${j.path}`);
    }
    const cur = els.sendInput.value;
    els.sendInput.value = (cur && !/\s$/.test(cur) ? `${cur} ` : cur) + paths.join(' ') + ' ';
    autoGrow(); els.sendInput.focus();
    const note = cloudPictureNote(dock.multi || barBot() ? '' : state.active, paths);
    if (note) topToast(note, 7000, 'info');
  } catch (err) {
    console.error('[attach] upload failed:', err);   // keep the browser console useful for diagnosing "second time fails"
    topToast(`upload failed: ${err.message || 'network error'}${err.status === 507 ? '' : ' — try again'}`, 8000, 'error');
  }
  finally { els.attachBtn.classList.remove('busy'); }
}
els.attachBtn.onpointerdown = (e) => e.preventDefault();
els.attachBtn.onclick = () => $('#attachFile').click();
$('#attachFile').onchange = (e) => { attachImages(e.target.files); e.target.value = ''; };
els.sendInput.addEventListener('paste', (e) => {
  if (dockRefusesMedia()) return;
  const fs = Array.from(e.clipboardData?.files || []).filter((f) => f.type.startsWith('image/') || f.type === 'application/pdf');
  if (fs.length) { e.preventDefault(); attachImages(fs); }
});
for (const t of ['dragover', 'drop']) document.addEventListener(t, (e) => {
  if (dockRefusesMedia()) return;
  if (!Array.from(e.dataTransfer?.types || []).includes('Files')) return;
  e.preventDefault();
  if (t === 'drop') attachImages(e.dataTransfer.files);
});
els.sendInput.onkeydown = onDockKey;

// On web (not touch), with a focused card, route bare Enter / arrow keys to the
// active session's terminal even when the send input is not focused; any other
// printable character focuses the input and inserts it. Mirrors the focused-
// card behaviour on the dock quick-keys. Skipped on mobile (no physical
// keyboard), when a sheet or the answer popup owns the keys, when an input /
// textarea already owns the focus, or when the user isn't on a focused card.
//
// QF-07 — listen in CAPTURE phase so xterm's stopPropagation on the
// helper-textarea (which it does even with disableStdin:true) doesn't
// swallow the keydown before we see it. (Verified with Playwright trace:
// capture-phase handler fires, bubble-phase does not.)
document.addEventListener('keydown', (e) => {
  if (e.target.closest?.('.rd-copy, .rd-copy-pop')) return;   // clipboard menu keys must never be typed into the session
  if (COARSE) return;
  if (state.mode !== 'card' || !state.active) return;
  if (sheetEl || els.main.classList.contains('page-open')) return;   // page controls own their keys; never forward them to a session
  if (barBot() && (e.key === 'Enter' || e.key.startsWith('Arrow'))) return;   // the bot card covers the session: no keys reach it
  const ap = document.getElementById('askPopup');
  if (ap && !ap.classList.contains('hidden')) return;
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
  const ae = document.activeElement;
  if (ae && /^(INPUT|TEXTAREA)$/.test(ae.tagName || "")) {
    // xterm creates an invisible textarea (class xterm-helper-textarea) to
    // feed IME even with disableStdin:true. Clicking inside the card body
    // focuses that helper, not anything user-visible. Treat it as NO_REAL_INPUT
    // input focused" so printable keys still reach the dock.
    if (!(ae.classList && ae.classList.contains('xterm-helper-textarea'))) return;
  }

  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    e.stopPropagation();          // (capture) don't let xterm see this Enter either
    sendKey(state.active, 'Enter');
    return;
  }
  const arrow = { ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right' }[e.key];
  if (arrow) {
    e.preventDefault();
    e.stopPropagation();
    sendKey(state.active, arrow);
    return;
  }
  if (e.key.length === 1) {                                  // printable: focus the input and insert
    e.preventDefault();
    e.stopPropagation();
    els.sendInput.focus();
    const v = els.sendInput.value;
    const start = els.sendInput.selectionStart ?? v.length;
    const end = els.sendInput.selectionEnd ?? v.length;
    els.sendInput.value = v.slice(0, start) + e.key + v.slice(end);
    const pos = start + 1;
    els.sendInput.selectionStart = els.sendInput.selectionEnd = pos;
    autoGrow();
  }
}, true /* QF-07: capture phase, see comment above */);

// ---------- font size / fit controls ----------
// The More menu has no Text size row any more (owner 2026-12-06): the popover (font size, fit, move & jump, smooth scroll) went
// with it. The keyboard shortcuts and the per-card S / M / L button still change the font size.
function wireFontUi() {
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    if (e.key === '=' || e.key === '+') { e.preventDefault(); setFont(state.font + 1); }
    else if (e.key === '-' || e.key === '_') { e.preventDefault(); setFont(state.font - 1); }
    else if (e.key === '0') { e.preventDefault(); setFont(isPhone() ? 11 : 12); }
  });
  syncSizeBtn();
}
wireFontUi();
wireImageViewer();

// ---------- Android back button ----------
// The app is one page, so back would leave it. Keep a sentinel history entry and use each back press
// to close the topmost thing (sheet, menu, task doc, card view); at the top level, press twice to exit.
// Phones: the top level is the card with the Sessions drawer open, which is how the owner moves between cards (owner 2026-11-30).
const drawerIsHome = () => phoneView.matches && !dockMQ.matches;
function handleBack() {
  if (closeImageViewer()) return true;
  const cm = $('#cmClose');
  if (cm) { cm.click(); return true; }
  if (closeFilePanel()) return true;
  if (sheetEl) { closeSheet(); return true; }
  const mp = $('#morePop');
  if (mp && !mp.classList.contains('hidden')) { mp.classList.add('hidden'); return true; }
  if (state.side && !drawerIsHome()) { closeSide(); return true; }
  const doc = document.querySelector('.cell.doc-on');
  if (doc) { doc.classList.remove('doc-on'); return true; }
  if (state.reading) { setReading(false); return true; }
  if (drawerIsHome()) {
    if (state.side) return false;   // home: the next back press leaves
    openSide();
    return true;
  }
  if (state.mode === 'card' && (!phoneView.matches || state.prevMode === 'list')) { setMode(state.prevMode); return true; }
  return false;
}
// the app opens on its home; a link to a given page or session (?review, ?voice, ...) opens on that instead
if (drawerIsHome() && !location.search) openSide();
{
  let lastBack = 0;
  history.replaceState({ root: 1 }, '');
  history.pushState({ app: 1 }, '');
  window.addEventListener('popstate', () => {
    if (handleBack()) { history.pushState({ app: 1 }, ''); return; }
    if (Date.now() - lastBack < 2000) { history.back(); return; }   // second press: leave the app
    lastBack = Date.now();
    toast('press back again to exit');
    history.pushState({ app: 1 }, '');
  });
}

window.addEventListener('resize', settled(() => { for (const name of state.terms.keys()) relayoutTerm(name); }));


document.addEventListener('visibilitychange', () => {
  if (!document.hidden) connectStatus();
});

// ---------- PWA install prompt ----------
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  state.installPrompt = e;
});

window.addEventListener('appinstalled', () => {
  state.installPrompt = null;
  toast('installed — open codebox from your home screen');
});

function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true
    || document.referrer.startsWith('android-app://');
}
// Every http(s) link opens in a new browser tab, from any view (owner 2026-12-07). In the installed app a link to the app's
// own address goes to the server's plain port, so the browser opens it and not an app window.
// The Mac desktop app counts too (owner 2026-12-13): an older build opens a page of its own server in an app window, so the
// link goes to the plain port, another address, which every build hands to the browser.
const appWindow = isAppWindow();
const plainPort = appWindow ? trackPlainPort({ fetchPort: () => getJson('/api/health', 5000).then((h) => h?.port), storage: localStorage }) : () => '';
installLinkGuard({ standalone: appWindow, plainPort });
showDesktopVersion({ getJson, menuEl: $('#appVersion') });   // version bottom right + the menu's Download app row (desktop-version.js)

async function promptInstall() {
  // Android browser: offer the real app (APK wrapper); the PWA prompt stays the fallback
  if (/Android/i.test(navigator.userAgent) && !isStandalone()) {
    toast('downloading codebox.apk — open it to install');
    location.href = '/codebox.apk';
    return;
  }
  if (!state.installPrompt) {
    toast('use browser menu → “Add to Home Screen”');
    return;
  }
  state.installPrompt.prompt();
  const choice = await state.installPrompt.userChoice;
  state.installPrompt = null;
  if (choice?.outcome === 'accepted') toast('installing…');
}

// ---------- reload onto new code ----------
// A new service worker, or a deploy that changed the served files (/ws/status `build`, public/build-reload.js), reloads the page ONCE,
// unless the owner is typing or has a popup Reply open: then a toast, and the reload on tap.
let swReloading = false;             // guard against reload loops (controllerchange can fire more than once)
let swReloadToast = null;              // the persistent "New version — tap to reload" toast element
function showReloadToast() {
  if (swReloadToast) return;
  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'toast-reload';
  el.style.cssText = 'position:fixed;bottom:96px;left:50%;transform:translateX(-50%);z-index:9999;background:#222;color:#fff;border:none;border-radius:8px;padding:8px 14px;font:13px/1.2 -apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.3);opacity:.95';
  el.textContent = 'New version — tap to reload';
  el.setAttribute('aria-label', 'New version available, tap to reload');
  el.onclick = () => { el.remove(); swReloadToast = null; swReloading = true; window.location.reload(); };
  document.body.appendChild(el);
  swReloadToast = el;
}
function tryReload() {
  if (swReloading) return;
  const inputEl = els.sendInput;
  const inputText = inputEl ? inputEl.value : '';
  const inputFocused = !!inputEl && document.activeElement === inputEl;
  const popupEl = document.getElementById('askPopup');
  // "Popup Reply open" = the popup is visible (not hidden/minimised). The popup uses the
  // 'hidden' class when minimised; offsetParent is null when display:none.
  const popupReplyOpen = !!popupEl && !popupEl.classList.contains('hidden') && popupEl.offsetParent !== null;
  const g = reloadGuard({ inputText, inputFocused, popupReplyOpen, coarse: window.matchMedia('(pointer: coarse)').matches });
  if (g.shouldReload) { swReloading = true; try { sessionStorage.setItem('ghosty.buildReloadAt', String(Date.now())); } catch {} window.location.reload(); }
  else if (g.showToast) showReloadToast();
}
// The files the server serves changed since this page loaded them (2026-11-30: a tab open across the owner-step fix drew a needs-owner stop teal).
let loadedBuild = '';
function onBuild(incoming) {
  let lastReloadAt = 0;
  try { lastReloadAt = Number(sessionStorage.getItem('ghosty.buildReloadAt')) || 0; } catch {}
  const step = buildStep({ loaded: loadedBuild, incoming, lastReloadAt });
  loadedBuild = step.loaded;
  if (step.reload) tryReload();
}

// ---------- service worker ----------
if ('serviceWorker' in navigator) {
  // The phone app kept running old JS after a deploy: the SW did skipWaiting + clients.claim, but
  // the page never reloaded, so the owner still saw the pre-deploy UI hours later. Poll for updates
  // every 5 min and on every visibilitychange, and reload ONCE on controllerchange (tryReload above).
  const hadControllerAtLoad = !!navigator.serviceWorker.controller;   // skip the first controllerchange (the SW we just registered)

  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' })
      .then((reg) => {
        console.log('[sw] registered scope=', reg.scope);
        // Poll for updates every minute on a desktop, every 5 minutes on a phone (battery).
        try { setInterval(() => reg.update().catch(() => {}), (window.matchMedia('(pointer: coarse)').matches ? 5 : 1) * 60 * 1000); } catch {}
        // Also check when the owner returns to the app — the most common deploy moment.
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') reg.update().catch(() => {});
        });
      })
      .catch((err) => console.warn('[sw] failed:', err.message));
  });

  // A new SW has taken control of the page. Reload once so the owner sees the new shell (unless
  // the owner is typing or has a Reply open).
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadControllerAtLoad) return;          // first SW (just registered): the page already has its code
    tryReload();
  });

  // notification tap → focus that session
  navigator.serviceWorker.addEventListener('message', (ev) => {
    if (ev.data?.type === 'focus' && ev.data.session) openCard(ev.data.session);
  });
}

// boot
(async function boot() {
  loadRenames();
  loadPrefs();
  loadFilters();
  refreshUnified();                        // unified Claude Code seats: on -> the account badge opens a seat selector
  setInterval(() => { refreshUnified(); }, 20000);
  paintBell();
  syncPush();
  const wanted = new URLSearchParams(location.search).get('s');
  if (phoneView.matches) state.mode = 'card';
  setGridSize(state.gridSize);
  const rd = lsGet(LS_READER, null);
  state.reader = rd == null ? true : rd === '1';   // no saved choice (new browser, cleared site data, private tab) reads as the reader: the raw terminal only after the owner taps >_
  const savedActive = lsGet('ghosty.active', '');
  if (savedActive) state.active = savedActive;   // validated against the live sessions once they load
  // QF-12: a soft reload comes back with the same card locked. Empty string = no lock.
  // The saved name is validated once state.sessions arrives (drops ghosts automatically).
  try {
    const saved = lsGet(LS_LOCKED, '');
    const v = saved.startsWith('[') ? JSON.parse(saved) : (saved ? [saved] : []);   // older builds stored one bare name
    state.lockedSessions = Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch { state.lockedSessions = []; }
  if (wanted) { state.active = wanted; state.mode = 'card'; }
  if (new URLSearchParams(location.search).get('review')) startReview();
  if (new URLSearchParams(location.search).get('decisions')) openDecisions();
  if (new URLSearchParams(location.search).get('tasks')) openTasks();   // the More menu has no V2 tasks entry any more (owner 2026-12-06)
  if (new URLSearchParams(location.search).get('install')) promptInstall();   // same: the install button was in the Legacy group
  if (new URLSearchParams(location.search).get('switches') || new URLSearchParams(location.search).get('rules')) openPage('/rules.html');
  if (new URLSearchParams(location.search).get('bot-scoring')) openPage('/bot-scoring.html');
  if (new URLSearchParams(location.search).get('discovery')) openPage('/discovery.html');
  if (new URLSearchParams(location.search).get('decided')) openDecidedView();
  if (new URLSearchParams(location.search).get('leases')) openLeasesView();
  if (new URLSearchParams(location.search).get('cloud')) openSessionHistory({ where: 'cloud' });   // the old Cloud view link: History, cloud only
  if (['usage-page', 'usage'].some((k) => new URLSearchParams(location.search).get(k))) openUsagePage();   // /?usage=1 is the documented alias
  if (new URLSearchParams(location.search).get('integration')) openIntegrationView();
  if (new URLSearchParams(location.search).get('voice')) openVoiceMode();
  if (new URLSearchParams(location.search).get('companion')) openCompanionMode();
  // the bot icon of the list header cycles a filter (TASK-280, owner 2026-12-12): only the bots and their threads, then the
  // bots hidden, then all; kept in this browser
  $('#sideBotsBtn')?.addEventListener('click', () => setBotsFilter(BOT_FILTER_NEXT[state.fBots] || 'only'));
  paintBotsBtn();
  // the bot rows of the list: status, unread, project; read every 20 s while the page shows (an open bot card polls faster itself)
  const botsTick = () => { if (botsView || document.hidden) return; fetch('/api/bots', { credentials: 'same-origin' }).then(jsonOrNull).then((j) => { if (j && j.bots) onBots(j.bots); }).catch(() => {}); };
  botsTick(); setInterval(botsTick, 20000);
  document.addEventListener('visibilitychange', botsTick);
  if (new URLSearchParams(location.search).get('bots')) openBotCard(new URLSearchParams(location.search).get('bot'));
  const openPlat = ['platforms', 'deploys'].some((k) => new URLSearchParams(location.search).get(k));
  const view = new URLSearchParams(location.search).get('view');
  if (['card', 'grid', 'list'].includes(view)) state.mode = view;
  setMode(state.mode);
  mountPopup();    // bottom-right popup for sessions that need the owner
  mountPanel();    // the single card's right panel
  await fetchInitial();
  if (openPlat) openPlatforms();
  connectStatus();
  wireSwipe();
  wireCardSwipe();
  setInterval(tickClock, 1000);
  setInterval(fetchLeases, 60000);
  fetchParking(); setInterval(fetchParking, 20000);
})();

// ---------- sidebar footer: tokens today vs yesterday, this week vs last week (one ~100-byte call a minute) ----------
(function tokenDaysFooter() {
  const el = document.getElementById('tokenDays');
  if (!el) return;
  // the change since the day before: the codebase's .up (red) for more tokens, .dn (green) for fewer
  const pct = (a, b) => {
    if (!(b > 0)) return '';
    const d = Math.round((a - b) / b * 100);
    if (d === 0) return ' <span class="same">0%</span>';
    return ` <span class="${d > 0 ? 'up' : 'dn'}">${d > 0 ? '+' : '\u2212'}${Math.abs(d)}%</span>`;
  };
  // whole days against whole days (owner 2026-12-11): today so far vs all of yesterday, this week (from Monday) vs last week (Monday to Sunday)
  const row = (label, a, b, tip) => `<span class="td-lbl" title="${tip}">${label}</span><span class="td-val" title="${tip}"><b>${fmtTok(a)}</b><span class="dim"> vs ${fmtTok(b)}</span>${pct(a, b)}</span>`;
  const tick = () => { if (document.hidden) return; fetch('/api/token-days').then(jsonOrNull).then((d) => {
    if (!d || d.today == null) { el.classList.add('hidden'); return; }
    el.innerHTML = row('day', d.today, d.yesterday, 'today so far vs all of yesterday') + row('week', d.week, d.lastWeek, 'this week (from Monday) vs all of last week (Monday to Sunday)');
    el.classList.remove('hidden');
  }).catch(() => {}); };
  tick(); setInterval(tick, 60000);
})();
