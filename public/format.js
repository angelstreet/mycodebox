// Formatters used by more than one view (pure, no DOM). Formats that differ between views stay in their view.
// minutes -> "<1m", "42m", "3h05"; not a number -> "—"
export function fmtMin(min) {
  if (min == null || !Number.isFinite(min)) return '—';
  if (min < 1) return '<1m';
  if (min < 60) return `${Math.round(min)}m`;
  return `${Math.floor(min / 60)}h${String(Math.round(min % 60)).padStart(2, '0')}`;
}
// local "HH:MM" of a time; unreadable -> ''
export const clockOf = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : d.toTimeString().slice(0, 5); };
// "$3.20", "-$0.40"; null / undefined -> "?"
export const signedUsd = (v) => (v == null ? '?' : `${v < 0 ? '-' : ''}$${Math.abs(Number(v)).toFixed(2)}`);
// UTC "YYYY-MM-DD" of an epoch in ms
export const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);
