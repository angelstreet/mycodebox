// The header button that shows the voice speed; each tap moves to the next one.
import { speedOf } from './voice-speed.js';

export const speedButtonHtml = (id) => `<button type="button" class="cm-ico cm-speed" id="${id}"></button>`;

export function paintSpeedButton(el, speed) {
  const label = `${speedOf(speed)}x`;
  el.textContent = label;
  el.setAttribute('aria-label', `Voice speed ${label}`);
  el.title = `Voice speed ${label}`;
}
