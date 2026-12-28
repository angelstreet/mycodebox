// The levels of the quota bar and the quota sheet, in one place.
//
// They used to live twice (public/app.js and public/quota-sheet.js): change one and not the other and the bar
// said "amber" while the sheet said "green" for the same number. The browser loads this file, the tests read it,
// and both read the same thresholds.
//
//   qLevel    a percentage -- how full a window is. Amber at 80 %, red at 95 %.
//   usdLevel  a balance in $ -- how much credit is left. Red at $0, amber under the provider's low mark.

// How full a window is: 'ok' | 'warn' | 'crit' | 'na' (nothing read).
export const qLevel = (p) => (p == null ? 'na' : p >= 95 ? 'crit' : p >= 80 ? 'warn' : 'ok');

// The low marks the providers warn at: OpenRouter at $2 (the server's credits.js LOW_USD), RunPod at $5.
export const OPENROUTER_LOW_USD = 2;
export const RUNPOD_LOW_USD = 5;

// How much credit is left: red when it is gone, amber under the low mark, green above it.
export const usdLevel = (v, low) => (v == null ? 'na' : v <= 0 ? 'crit' : v <= low ? 'warn' : 'ok');

// A plan, account or provider is full when one of its windows is at 100% (or the payload says so).
export const isFull = (a) => !!a?.exhausted || (a?.windows || []).some((w) => w.usedPercent != null && w.usedPercent >= 100);
// A plan with seats is full only when every seat is: one full seat leaves the others usable.
export const planFull = (p) => (p?.accounts?.length ? p.accounts.every(isFull) : isFull(p));

// A provider error that means its login is gone, rejected or expired (as opposed to a network/HTTP outage):
// "not signed in", "key rejected — sign in again", "HTTP 401/403", "login expired". Shown red, never muted grey.
export const isAuthExpiredError = (error) => /\b(?:login|logged[ -]?out|sign[ -]?in|signed[ -]?in|expired|unauthori[sz]ed|rejected)\b|HTTP\s+(?:401|403)\b/i.test(String(error || ''));
