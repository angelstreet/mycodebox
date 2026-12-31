// Speeds of the spoken voice in companion mode, and the pure steps through them. The button steps through SPEEDS; a spoken speed may be any in range.
export const SPEEDS = [1, 1.2, 1.5, 2];
const MIN = 0.5, MAX = 3;
export const speedOf = (v) => (typeof v === 'number' && v >= MIN && v <= MAX ? v : SPEEDS[0]);
export const nextSpeed = (v) => SPEEDS.find((s) => s > speedOf(v)) || SPEEDS[0];
// "speed up" and "speed down": one step, staying at the end
export const stepSpeed = (v, dir) => (dir > 0 ? SPEEDS.find((s) => s > speedOf(v)) : SPEEDS.findLast((s) => s < speedOf(v))) || speedOf(v);
