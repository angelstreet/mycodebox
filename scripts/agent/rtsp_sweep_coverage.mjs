// How much of the grid a tile sweep really read (owner 2026-12-01, bug-81def50d).
//
// The sweep used to stop at the pagination without saying so: on 2026-12-01 it opened 70 of the pi4 grid's 113
// cards, and the report said `status ok` with an empty `not_checked`, so a short sweep was indistinguishable from a
// full one. The grid itself says how many pages it has (MUI's Pagination: the numbered buttons "Go to page N"), so
// the sweep compares the pages it walked with the pages the grid shows. A walk that ends early is a partial sweep
// and the night says so, instead of reading a short sweep as a fleet that plays.

// The aria-labels of the pagination's page buttons -> the number of pages the grid shows.
export const gridPageCount = (labels) => {
  let max = 0;
  for (const l of labels || []) {
    const m = /^Go to page (\d+)$/.exec(String(l || '').trim());
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  return max || null;
};

// -> {status, why, not_checked}: 'ok' when the whole grid was walked, 'partial' when it was not.
// pagesTotal is null when the grid shows no pagination (one page): there is nothing to compare, so the sweep is
// not called partial over a grid that has no pages to walk.
export const sweepCoverage = ({ pagesWalked = 0, pagesTotal = null, why = null } = {}) => {
  if (pagesTotal && pagesWalked < pagesTotal) {
    const w = why || `the grid has ${pagesTotal} pages and the sweep walked ${pagesWalked}: the rest of the grid was not read`;
    return { status: 'partial', why: w, not_checked: [{ name: `(page ${pagesWalked + 1} and the rest)`, why: w }] };
  }
  return { status: 'ok', why: why || null, not_checked: [] };
};
