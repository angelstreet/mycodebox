// Top-bar quota chips (owner 2026-12-01): RunPod credit, and "full" for a plan with a used-up window. Pure strings; tested in node.
import { RUNPOD_LOW_USD, qLevel, isAuthExpiredError } from './quota-level.js';
import { escNumeric as esc } from './escape.js';
import { signedUsd as usd } from './format.js';
export { RUNPOD_LOW_USD };

// Without a key it says "no key" (a known open item until the owner supplies one); '' before the first reading or after a failed first pull
export function runpodChip(c) {
  if (c?.noKey) return '<span class="qg" title="RunPod credit: no API key yet. Put RUNPOD_API_KEY in ~/.config/runpod/api.env on the box"><b>runpod</b><span class="qi na">no key</span></span>';
  if (!c?.ok || c.balance == null) return '';
  const lv = c.balance <= 0 ? 'crit' : c.balance <= RUNPOD_LOW_USD ? 'warn' : 'ok';
  const tip = [`RunPod credit left ${usd(c.balance)}`, c.spendPerHr > 0 ? `spending ${usd(c.spendPerHr)} per hour${c.hoursLeft != null ? `, about ${Math.floor(c.hoursLeft)} h left` : ''}` : 'nothing running now', c.stale ? `not live: ${c.stale}` : ''].filter(Boolean).join(' · ');
  return `<span class="qg" title="${esc(tip)}"><b>runpod</b><span class="qi ${lv}${c.stale ? ' old' : ''}">${usd(c.balance)}</span></span>`;
}

// A plan whose window is used up (100 %) is full, whatever its other windows say: "0 % 5h, 100 % wk" blocked the owner's Codex
// while reading as free. Returns the chip, or '' when no window is at 100 %. An unlimited window never counts.
export function fullPlanChip(windows, plan, now = Date.now()) {
  const full = (windows || []).filter((w) => !w.unlimited && w.usedPercent != null && w.usedPercent >= 100);
  if (!full.length) return '';
  const resets = full.map((w) => (w.resetsAt ? w.resetsAt * 1000 : 0)).filter((t) => t > now);
  const back = resets.length ? new Date(Math.max(...resets)).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).replace(',', '') : '';
  const tip = `${plan}: ${full.map((w) => w.name).join(' and ')} used up${back ? `, back ${back}` : ''}`;
  return `<span class="qi crit" title="${esc(tip)}">full${back ? `<small class="qback">until ${esc(back)}</small>` : ''}</span>`;
}

// Grok Bot (owner 2026-12-11): its share of the platform's included weekly usage -- a percentage, never tokens -- from the one
// snapshot its coordinator pushed (GET /api/grokbot-usage). '' without a snapshot; dimmed once the week it describes has reset.
export function grokbotChip(snap, now = Date.now()) {
  const p = snap?.weeklyLimitUsedPct;
  if (!Number.isFinite(p)) return '';
  const reset = Date.parse(snap.resetsAt);
  const old = Number.isFinite(reset) && reset <= now;
  const tip = ['Grok Bot: share of the included weekly usage, not tokens', snap.sharedWithOtherApps ? 'shared with other apps' : '',
    old ? 'snapshot is from before the last reset' : ''].filter(Boolean).join(' · ');
  return `<span class="qg" title="${esc(tip)}"><b>grokbot</b><span class="qi ${qLevel(p)}${old ? ' old' : ''}">${Math.round(p)}%<small>wk</small></span></span>`;
}

// A plan with no usable reading: an auth failure is red "login expired", never the muted grey "?" of a missing value.
export function quotaErrorChip(error) {
  return isAuthExpiredError(error) ? '<span class="qi crit">login expired</span>' : '<span class="qi na">?</span>';
}
