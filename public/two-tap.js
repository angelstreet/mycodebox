// The two-tap confirm of the sheets: a tap on a button arms it, the same button tapped again fires.

// -> { arm, fire } for a tap on `key` while `armed` is armed
export function tap(armed, key) { return armed === key ? { arm: null, fire: key } : { arm: key, fire: null }; }

// tap() on a view's own state v = { armed, timer }: an armed button disarms by itself after `ms`, then `onExpire` runs
export function armTap(v, key, ms, onExpire) {
  const t = tap(v.armed, key);
  clearTimeout(v.timer);
  v.armed = t.arm;
  if (t.arm) v.timer = setTimeout(() => { v.armed = null; onExpire(); }, ms);
  return t;
}
