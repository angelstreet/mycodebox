# TASK-281 — Fast check after a deploy

Goal: the check the lane runs after a deploy must take about a minute, not eight, for a normal change.

Done when:
1. A normal change (no critical path) is checked after the deploy by a headless browser on the live dashboard, one screenshot per view it touches, in under two minutes.
2. A critical change (authentication, a database, a deploy, the infrastructure, the lane's own rules, the dependencies, `server.js`) still runs the changed-only suite.
3. The lane entry is tracked in the repo (`config/integration-repos/mycodebox.json`) and registered in the live lane configuration.
4. The touched tests pass, and the change is integrated and deployed.

Time box: 2 hours.

Owner (2026-12-03): "we cannot afford 8 min test all time; if we do something critical maybe, but a simple browser check to see if delivered with a screenshot in 1m should be done max".

Measured before (2026-12-03): the after-deploy run of this repo was the whole changed-only suite — 154 of 639 test files — and the result came 6.3 min after the deploy (median over 6 merges, up to 8.6 min). The session waits for that result, so that was the wait the owner saw on every merge. The merge, the push and the deploy were never the slow part: 12 to 50 s.

Implementation: `scripts/lane_fast_check.js` decides with the repo's own merge policy (`sensitivePath` / `laneControlPath` in `merge-policy.js`, plus `server.js`, `package.json` and `package-lock.json`), so the fast path can never let through a change the merge floor already treats as sensitive. A normal change runs `scripts/lane_browser_check.py`: headless chromium on the live dashboard, the views of `scripts/ui-pages.json` that the change touches, every write blocked by `scripts/live_check.py`, one screenshot per view in `<state>/integration/screenshots/<request id>/`. It waits first for the live service to run the **merged** commit (`GET /api/health` → `runningCommit`, the ancestry rule of `restart-check.js`): the deploy restarts the service, and a check that ran before the restart would look at the old code and call it a pass. The wait is 10 min, because the restart itself waits up to 40 min for a running lane test (a busy box must not be a red); the happy path is seconds. A critical change runs `npm test` as before. The lane entry is `config/integration-repos/mycodebox.json` (`test: null`, `testAfter: "node scripts/lane_fast_check.js"`), registered with `node scripts/lane-add-repo.js mycodebox config/integration-repos/mycodebox.json`.

Measured after: the fast path checks the live dashboard and writes its screenshots in about 3 s (9 views: 29 s).

Also met on the way: a pre-existing red on main — `test/doubt.test.js` made its temp folder with `mkdtempSync` instead of the shared mark, so `test/health-watch.test.js` ("every temp folder of test/ and scripts/ is made with the shared mark") failed on main. Main fixed it while this branch was in the lane (`9724e305`), so this branch dropped its own copy of that fix and kept main's.
