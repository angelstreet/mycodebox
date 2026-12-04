// Is a manager able to answer an approval ask now? (owner 2026-12-04, hold expiry in integration-lane.js)
// True when at least one manager session has a live pane, is not paused and has acted lately. panes: () => Promise<Map<name, {dead, winAct}>>;
// winAct = tmux window activity (epoch s, last pane output). idleMs (number or function, 0/absent = off): a pane quiet longer than that
// counts as unavailable (alive but not acting). A pane with no activity stamp is not judged idle.
export function managerAvailable({ names, panes, isPaused, idleMs = 0, now = Date.now }) {
  return async () => {
    const list = typeof names === 'function' ? names() : names;
    const limit = Number(typeof idleMs === 'function' ? idleMs() : idleMs) || 0;
    const live = await panes();
    return list.some((n) => {
      const p = live.get(n);
      if (!p || p.dead || isPaused(n)) return false;
      return !(limit > 0 && p.winAct > 0 && now() - p.winAct * 1000 > limit);
    });
  };
}
