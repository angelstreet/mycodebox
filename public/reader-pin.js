// Reader pinned prompt (owner 2026-12-05: "my previous prompt first sentence visible like in terminal so that when scrolling I understand
// the context"). While a reply is read, a one-line bar at the top of the reader shows the first sentence of the owner's prompt it answers.
// Pure helpers; app.js wires the bar (a sibling of .reader, so a reader repaint never wipes it).

export const PIN_MAX = 140;

// The first sentence of a prompt, on one line, at most PIN_MAX characters (ellipsis when cut).
export function firstSentenceOf(text, max = PIN_MAX) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  if (!flat) return '';
  const m = flat.match(/^.+?[.!?](?=\s|$)/);
  const s = m ? m[0] : flat;
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

// tops: each owner prompt's top and bottom, in reader scroll coordinates, in page order. scrollTop: the reader's position.
// -> index of the prompt to pin: the last one whose bottom has scrolled above the top edge, or -1 (none above, or the prompt
// the reader is in is still on screen, so the bar would repeat it).
export function pinnedIndexOf(boxes, scrollTop) {
  let idx = -1;
  for (let i = 0; i < boxes.length; i++) {
    if (boxes[i].top >= scrollTop) break;
    idx = i;
  }
  if (idx < 0 || boxes[idx].bottom > scrollTop) return -1;
  return idx;
}
