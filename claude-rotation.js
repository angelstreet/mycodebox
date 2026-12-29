// Ordinary Claude sessions keep their conversation when a limit stops them. Keep marking separate from retrying:
// a no-account result must be reconsidered after a reset without extending the original limit mark.
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';
import { liveBox } from './send-journal.js';
import { DEFAULT_ID, ID_RE, hasLogin, nextReset } from './claude-accounts.js';

export const RETRY_MS = 5 * 60e3;
export const START_MS = 30e3;   // allow the new pane to replace the old capture and receive its delayed continue
export const CONTINUE_MS = 15e3;
export const RESET_GRACE_MS = 2 * 60e3;   // a stop whose reset passed this long ago must not wait on a stale "used up" mark
export const STUCK_MS = 10 * 60e3;        // a swapped session still showing the limit stop this long after its continue is swapped again

// --allow-account-switch is print-only. On a native interactive resume the default
// choice is Exit. Only act on the complete, current dialog, never on scrollback.
export async function finishClaudeResume({ screen, keys, wait = () => new Promise((resolve) => setTimeout(resolve, 250)) }) {
  let target = null, confirmed = false;
  for (let i = 0; i < 40; i++) {
    await wait();
    const lines = (await screen()).split('\n');
    const rows = lines.map((s) => s.trim()).filter(Boolean);
    const [title, from, login, exit, change, copy, footer] = rows.slice(-7);
    if (title !== 'This session belongs to another account') {
      const box = liveBox(lines);
      if (box?.prompt.startsWith('❯') && !lines.slice(box.bottom + 1).some((line) => /^\S/.test(line))) return;
      continue;
    }
    const account = /^Logged in as\s+(.+)$/.exec(login)?.[1];
    if (!account || !/^Started as\s+/.test(from) || change !== 'Change login' || !/^enter to confirm · esc to exit$/i.test(footer)) continue;
    const option = `Copy to ${account} and continue`;
    if (!target && exit === '❯ Exit Claude Code' && copy === option) {
      target = account;
      await keys('Down', 'Down');
    } else if (!confirmed && target === account && exit === 'Exit Claude Code' && copy === `❯ ${option}`) {
      // A fresh capture must show the same account and the copy option selected.
      await keys('Enter');
      confirmed = true;
    }
  }
  throw new Error('Claude did not reach its prompt on resume; check the pane before continuing');
}

export function createClaudeRotation({ file = null, accounts, swap, sendContinue, isPaused = () => false, isOwner = () => false, notice = () => {}, record = async () => {}, refresh = () => accounts.refresh(), now = Date.now,
  schedule = (fn, ms) => setTimeout(fn, ms).unref(), log = console.error }) {
  const stops = new Map(), running = new Set(), scheduled = new Set();
  // A service restart must not turn the old stop into a new mark and postpone its reset.
  if (file) {
    try {
      for (const [name, s] of Object.entries(JSON.parse(readFileSync(file, 'utf8')))) {
        if (/^[A-Za-z0-9_.-]{1,40}$/.test(name) && typeof s?.from === 'string' && ID_RE.test(s.from) && Number.isFinite(s.retryAt)) stops.set(name, { ...s, done: s.done === true });
      }
    } catch { /* first run or unreadable state: the visible stop can still be recovered */ }
  }
  function save() {
    if (!file) return;
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp.${process.pid}`;
    writeFileSync(tmp, JSON.stringify(Object.fromEntries(stops)), { mode: 0o600 });
    renameSync(tmp, file);
  }
  function queueContinue(name, stop) {
    if (!stop.done || stop.continued || scheduled.has(name)) return;
    scheduled.add(name);
    schedule(async () => {
      scheduled.delete(name);
      if (stops.get(name) !== stop) return;
      try { if (!isPaused(name)) await sendContinue(name); }
      catch (e) { log('[claude-accounts] continue', e.message); }
      stop.continued = true;
      try { save(); } catch (e) { log('[claude-accounts] save continuation', e.message); }
    }, Math.max(0, (stop.continueAt || now()) - now()));
  }
  async function tick(name, row, { limitStop = false, paused = false, lines = [] } = {}) {
    if (running.has(name)) return { action: 'running' };
    let stop = stops.get(name);
    if (stop?.done) queueContinue(name, stop);
    if (stop?.done && (!stop.continued || now() < stop.retryAt)) return { action: 'starting' };
    if (!limitStop || row.agent !== 'claude') { if (stops.delete(name)) save(); return { action: 'none' }; }
    const from = row.claudeAccount || DEFAULT_ID;
    if (stop?.from === from && stop.done) {
      // The swap and the continue went out, yet the pane still shows the stop: the session sat idle (owner 2026-12-04, ~3 h after a reset).
      // Start a fresh episode, at most one every STUCK_MS.
      if (!stop.continued || now() < (stop.continueAt || 0) + STUCK_MS) return { action: 'handled' };
      stops.delete(name); save();
      stop = undefined;
    }
    running.add(name);
    try {
      if (!stop || stop.from !== from) {
        stop = { from, retryAt: 0, told: null, done: false };
        // Save the sighting only after its mark succeeds, so a write failure can be retried.
        await accounts.markExhausted(from, { reason: `usage limit stop in ${name}`, confirmed: true, observedAt: row.lastActivity,
          window: /weekly limit/i.test(lines.join('\n')) ? 'week' : /5-hour limit/i.test(lines.join('\n')) ? '5h' : null });
        stops.set(name, stop);
        save();
      }
      await refresh();
      // The reset named by the stop has passed: a mark that outlived it is stale, so drop it once and re-read.
      if (stop.reset != null && now() >= stop.reset + RESET_GRACE_MS && !stop.cleared && accounts.clearMark) {
        stop.cleared = true;
        try { if (await accounts.clearMark(from)) await refresh(); } catch (e) { log('[claude-accounts] clear stale mark', e.message); }
        save();
      }
      const view = accounts.view(), label = (id) => accounts.byId(id)?.label || id;
      // Owner sessions keep the full list; a bot/background session never moves onto a reserved account
      // unless the configured, active holiday boost makes the default account eligible (then it ranks first).
      const owner = isOwner(name);
      const holiday = owner ? null : view.holidayBoost;
      const boostOn = !owner && holiday?.active === true;
      const reserved = owner ? [] : (accounts.config?.()?.reserveForOwner || []);
      const allowed = (a) => {
        if (!hasLogin(a)) return false;
        if (boostOn && a.id === DEFAULT_ID) return holiday.defaultEligible === true;
        return !reserved.includes(a.id);
      };
      // Prefer another account; if its own window reset first, restart the stopped conversation on that account.
      const free = view.accounts.filter((a) => !a.exhausted && allowed(a));
      const ordered = boostOn && holiday.defaultEligible === true
        ? [...free.filter((a) => a.id === DEFAULT_ID), ...free.filter((a) => a.id !== DEFAULT_ID)]
        : free;
      const to = (ordered.find((a) => a.id !== from) || ordered.find((a) => a.id === from))?.id;
      const reset = nextReset(view.accounts.filter(allowed), now());
      if (reset != null && stop.reset !== reset) { stop.reset = reset; stop.cleared = false; save(); }
      const off = paused ? 'paused' : !view.autoSwapSessions ? 'automatic switch is off' : null;
      if (!to || off) {
        const key = off || `none:${reset}`;
        if (stop.told !== key) {
          await notice({ title: to ? `${name} hit the ${label(from)} limit` : `Every Claude account is used up: ${name} waits`,
            body: to ? `${label(to)} has headroom; not switched (${off}). Use "Switch account" on the card.`
              : `Next reset: ${reset ? new Date(reset).toISOString() : 'unknown'}. The session resumes automatically when an account has room.`,
            url: `/?s=${encodeURIComponent(name)}`, tag: 'claude-account' });
          stop.told = key;
          save();
        }
        return { action: off ? 'off' : 'no-account', reset };
      }
      if (now() < stop.retryAt) return { action: 'cooldown' };
      try {
        await swap(name, to, { limitStop: true });
      } catch (e) {
        stop.retryAt = now() + RETRY_MS;
        const key = `failed:${e.message}`, told = stop.told === key;
        stop.told = key;
        save();
        // the same refusal (a draft left in the box, a held lease) is retried every 5 min but announced once
        if (!told) await notice({ title: `${name} hit the ${label(from)} limit, switch failed`, body: `to ${label(to)}: ${String(e.message).slice(0, 250)}`, url: `/?s=${encodeURIComponent(name)}`, tag: 'claude-account' });
        return { action: 'failed', to };
      }
      stop.done = true;
      stop.retryAt = now() + START_MS;
      stop.continueAt = now() + CONTINUE_MS;
      save();
      queueContinue(name, stop);
      await record({ key: `health:claude-account-swap:${name}`, kind: 'health', title: `session moved to ${label(to)}: ${name}`, body: `${label(from)} hit its usage limit; same conversation resumed on ${label(to)}` });
      return { action: 'swap', to };
    } finally { running.delete(name); }
  }
  return { tick };
}
