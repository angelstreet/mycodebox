// Suggestions the Opus triage parked with the owner (suggestion-triage.js, owner 2026-11-27): one chip in the NEEDS YOU strip and a popup with a
// yes / no per item. The session never waits on them; the owner answers at any time. Pure HTML builders; app.js polls and wires the buttons.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// items: GET /api/suggestions/owner .items -> the strip chip, or '' when none.
export function parkedChipHtml(items = []) {
  if (!items.length) return '';
  const title = items.map((i) => `${i.session} ${i.n}. ${i.plain || i.text}`).join('\n');
  return `<button data-parked="1" title="${esc(title)}">suggestions · ${items.length}</button>`;
}

// Under a row whose own technical words show because no everyday text passed the check (suggestions.js unsimplifiedOf)
const unsimplifiedNote = (i) => (i.unsimplified ? '<div class="undnote">Not simplified: it could not be put in everyday words, so this is the original technical text</div>' : '');

// One row per item: session, the suggestion, Opus's proposal (green), then Yes / No; why it is the owner's is the row's hover text.
export function parkedRowsHtml(items = [], { name = (s) => s } = {}) {
  // the everyday-words text when there is one (suggestion-plain.js); the session's own words stay in the hover text
  const said = (i) => i.plain || i.text;
  const why = (i) => (i.open ? 'Not triaged yet; no session waits on it' : i.floor ? `Owner only: ${i.floor}` : `Opus in doubt${i.why ? `: ${i.why}` : ''}`);
  // no header and no proposal line (owner 2026-11-29): the button Opus proposes carries the green border, as the Needs you answers do
  const rec = (i, a) => (!i.open && (i.proposed || 'no') === a ? ' rec' : '');
  return items.map((i) => `<div class="qrow1 prk" data-s="${esc(i.session)}" data-n="${esc(i.n)}" title="${esc(i.plain ? `${why(i)}\n${i.text}` : why(i))}"><b>${esc(name(i.session))} · ${esc(i.n)}</b>${(i.also || []).map((t) => ` <b>+ ${esc(name(t.session))} · ${esc(t.n)}</b>`).join('')} ${esc(said(i))}`
      + unsimplifiedNote(i)
      + (i.doneSince ? '<div class="undnote">Its session reported done after the first approval: the work may be finished, and No would not undo it</div>' : '')
      + (i.open && items.some((x) => !x.open) ? '<div class="undnote">Still being sorted: it may be built without you</div>' : '')
      + `<div class="prkbtns"><button class="prk-yes${rec(i, 'yes')}" data-a="yes">Yes</button><button class="prk-no${rec(i, 'no')}" data-a="no">No</button></div></div>`).join('');
}

// One line above the rows that wait for the owner: what each answer does, and what happens with none. A list still being sorted has none,
// as such an item may be approved without the owner.
// approvedBelow: approved rows follow in the same list, where this does not hold, so the line says which rows it is about.
export const parkedNoteHtml = (items = [], { approvedBelow = false } = {}) => (items.some((i) => !i.open)
  ? `<div class="prknote">${approvedBelow ? 'Rows without an "Approved by" label: ' : ''}Yes: it gets built. No: it is dropped. If you do nothing: it is not built and nothing waits for you.</div>` : '');

// Approved for a Mac session, with no confirmation that it arrived (suggestions.js undelivered). The row says who approved it; an approval that
// is not the owner's takes the owner's Yes (keep) or No (drop), as nothing has reached the session yet (owner 2026-11-30).
const BY = { owner: 'you', manager: 'the manager', 'manager-agent': 'the manager', opus: 'Opus', fable: 'Fable' };
export function undeliveredRowsHtml(items = [], { name = (s) => s } = {}) {
  return items.map((i) => {
    const mine = i.by === 'owner';
    // what each answer does here, and none: the approval stands and the manager, who is reminded, passes it on
    const note = mine ? 'Not delivered to the Mac session yet. Nothing to answer: it stays approved.'
      : 'Not delivered to the Mac session yet. Yes: keep it. No: drop it. If you do nothing: it stays approved, and it may be passed on and built.';
    return `<div class="qrow1 und" data-s="${esc(i.session)}" data-n="${esc(i.n)}"${i.plain ? ` title="${esc(i.text)}"` : ''}><span class="undtag">Approved by ${esc(BY[i.by] || i.by || 'unknown')}</span> <b>${esc(name(i.session))} · ${esc(i.n)}</b> ${esc(i.plain || i.text)}`
      + unsimplifiedNote(i)
      + `<div class="undnote">${note}</div>`
      + `${mine ? '' : '<div class="prkbtns"><button class="prk-yes rec" data-a="yes">Yes</button><button class="prk-no" data-a="no">No</button></div>'}</div>`;
  }).join('');
}
