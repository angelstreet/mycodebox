// The timer of the suggestion sweep (bug-b1fc499a): a bare 5-min interval never fired while deploys restarted the dashboard every few minutes.
// A run is due `periodMs` after the last one began, on disk so a restart keeps it: overdue runs shortly after a start, and restarts never run
// the sweep's own steps more often than the period. One run at a time. steps: (async) functions, each its own chain, so a slow model call holds no reminder.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const SWEEP_PERIOD_MS = 5 * 60000;
export const SWEEP_START_MS = 30000;   // lets the start settle (tmux list, polls)

export function createSuggestionSweep({ stateDir, steps, startSteps = [], periodMs = SWEEP_PERIOD_MS, startDelayMs = SWEEP_START_MS, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, log = console }) {
  const file = join(stateDir, 'suggestion-sweep.json');
  const lastAt = () => { try { return Number(JSON.parse(readFileSync(file, 'utf8')).lastAt) || 0; } catch { return 0; } };
  let running = null, timer = null, startTimer = null, began = 0, stopped = false;
  const runStep = async (step) => { try { await step(); } catch (e) { log.error?.('[suggestions] sweep', e.message); } };
  // ms until the next run is due; a stamp from the future (clock set back) waits one period at most
  const dueIn = () => { const t = Math.max(began, lastAt()); return t ? Math.max(0, Math.min(periodMs, t + periodMs - now())) : 0; };
  function run() {
    if (running) return running;
    began = now();   // stamped as it begins: a run cut by a restart is not repeated at once
    try { mkdirSync(stateDir, { recursive: true }); writeFileSync(file, JSON.stringify({ lastAt: began })); } catch (e) { log.error?.('[suggestions] sweep stamp', e.message); }
    running = Promise.all(steps.map(runStep))
      .finally(() => { running = null; });
    return running;
  }
  function schedule(ms) {
    if (stopped) return;
    timer = setTimer(() => {
      const wait = running ? periodMs : dueIn();
      if (!wait) run();
      schedule(wait || periodMs);
    }, ms);
    timer?.unref?.();
  }
  // startSteps run once shortly after every start, whatever the stamp says: only steps that cost nothing when there is no pending work
  function start() {
    stopped = false;
    if (startSteps.length) { startTimer = setTimer(() => { Promise.all(startSteps.map(runStep)); }, startDelayMs); startTimer?.unref?.(); }
    schedule(Math.max(startDelayMs, dueIn()));
  }
  return { run, start, stop: () => { stopped = true; clearTimer(timer); clearTimer(startTimer); } };
}
