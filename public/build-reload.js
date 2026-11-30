// Reload an open tab onto a deploy (server frontend-build.js sends {type:'build', build} on /ws/status). Pure, tested in
// test/build-reload.test.js. The first id a page sees is the code it runs; a different one later means the files changed under it:
// reload once, through the same guard as a new service worker (typing or a phone keyboard shows the toast instead).
// lastReloadAt (sessionStorage) keeps a deploy that rewrites files in steps from reloading the page in a loop.
export const RELOAD_GAP_MS = 60000;
export function buildStep({ loaded, incoming, lastReloadAt = 0, now = Date.now() }) {
  if (!incoming) return { loaded, reload: false };
  if (!loaded) return { loaded: incoming, reload: false };
  if (incoming === loaded) return { loaded, reload: false };
  return { loaded, reload: now - (Number(lastReloadAt) || 0) >= RELOAD_GAP_MS };
}
