// Preloaded by test-run.js into the runner and each test file's process (node hands --import on to them). A file reports its results
// to the runner over stdout, and --test-force-exit ends it with writes still queued: results were lost, the failing test's name among
// them (2026-11-29: 6 of 12 runs of one 3000-test file). Blocking writes leave nothing queued.
for (const s of [process.stdout, process.stderr]) s._handle?.setBlocking?.(true);
