// Speeds of the spoken voice in companion mode, and the pure steps through them.
export const SPEEDS = [1, 1.2, 1.5, 2];
export const speedOf = (v) => (SPEEDS.includes(v) ? v : SPEEDS[0]);
export const nextSpeed = (v) => SPEEDS[(SPEEDS.indexOf(speedOf(v)) + 1) % SPEEDS.length];
