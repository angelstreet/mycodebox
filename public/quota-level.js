// The levels of the quota bar and the quota sheet, in one place.
//
// They used to live twice (public/app.js and public/quota-sheet.js): change one and not the other and the bar
// said "amber" while the sheet said "green" for the same number. The browser loads this file, the tests read it,
// and both read the same thresholds.
//
//   qLevel    a percentage -- how full a window is. Amber at 80 %, red at 95 %.

// How full a window is: 'ok' | 'warn' | 'crit' | 'na' (nothing read).
export const qLevel = (p) => (p == null ? 'na' : p >= 95 ? 'crit' : p >= 80 ? 'warn' : 'ok');
