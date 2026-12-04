// Is a manager able to answer an approval ask now? (owner 2026-12-04, hold expiry in integration-lane.js)
// True when at least one manager session has a live pane and is not paused. panes: () => Promise<Map<name, {dead}>>.
export function managerAvailable({ names, panes, isPaused }) {
  return async () => {
    const list = typeof names === 'function' ? names() : names;
    const live = await panes();
    return list.some((n) => { const p = live.get(n); return !!p && !p.dead && !isPaused(n); });
  };
}
