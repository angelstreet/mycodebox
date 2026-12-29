// A choice tapped in the reader's question panel (POST /api/choose/:session, owner 2026-12-29): walk the terminal menu's cursor to it, then
// Enter. The screen is read again before every key, so Enter is only pressed on the choice that was tapped, in the prompt it was tapped in.
import { promptBoxOf, menuOf } from './public/reader-prompt.js';

const refuse = (message) => Object.assign(new Error(message), { status: 409 });
const FREE_TEXT_RE = /^Type something/i;   // Claude's own-words choice: the cursor on it takes text, an Enter would send it empty
const busy = new Set();

// deps: { screen() -> plain pane text, key(name), sleep(ms) }; pick: { index, label, ask } -> { ok, label, typing, stillOpen? }
export async function chooseOption(session, pick, { screen, key, sleep }) {
  const index = Number(pick.index);
  if (busy.has(session)) throw refuse('a choice is already being sent');
  busy.add(session);
  try {
    const read = async () => menuOf(promptBoxOf(await screen()));
    const same = (m) => !!m && m.ask === pick.ask && m.options[index]?.label === pick.label;
    let menu = await read();
    for (let step = 0; step <= 40; step++) {
      if (!same(menu)) throw refuse('the question on the terminal changed: nothing was confirmed');
      const at = menu.options.findIndex((o) => o.cur);
      if (at < 0) throw refuse('no cursor on the terminal menu: nothing was confirmed');
      if (at === index) {
        const typing = FREE_TEXT_RE.test(pick.label);
        if (typing) return { ok: true, label: pick.label, typing };
        await key('Enter');
        // a CLI that is still starting can drop the key: say so instead of pressing again, which could answer the next prompt
        for (let i = 0; i < 30; i++) { await sleep(100); if (!same(await read())) return { ok: true, label: pick.label, typing }; }
        return { ok: true, label: pick.label, typing, stillOpen: true };
      }
      await key(at < index ? 'Down' : 'Up');
      for (let i = 0; i < 15; i++) {   // until the terminal has drawn the move
        await sleep(80);
        menu = await read();
        if (same(menu) && menu.options.findIndex((o) => o.cur) !== at) break;   // a half-drawn screen is read again
      }
      if (same(menu) && menu.options.findIndex((o) => o.cur) === at) break;
    }
    throw refuse('the terminal cursor did not reach that choice: nothing was confirmed');
  } finally { busy.delete(session); }
}
