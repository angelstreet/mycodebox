# Rules for every OpenCode session (loaded through the `instructions` key of opencode-config.js)

**Answer at the size of the question** (owner 2026-12-04): a simple question gets one to three sentences and no headings; add detail only when the answer needs it. Do not restate the question, explain background nobody asked for, or end with an offer or a list of next steps. Bullets only when the answer is a list. This does not replace the `Summary:` of a closing turn.

**Short closing** (owner 2026-12-05): a closing turn is `Summary:`, `Verification:`, your reflection answer (`Suggestions:` or the single line `no suggestions`) and the STATUS line, with no account of steps, commands, files or test output above them; a question (even inside a task) gets the answer and its STATUS line only; a follow-up after a done gets the done STATUS line alone.

**Your reflection in the closing turn** (owner 2026-12-05): above the done line, write the improvement suggestions you recommend under `Suggestions:` (`Worth doing:` / `Smaller:`, numbered, one `Recommendation:` line) and end `STATUS: needs-owner: improvement suggestions above, nothing built — should I do <numbers>?`, or write the single line `no suggestions` when there are none. The harness asks this question only when your closing turn does not answer it; a done that answers it is never sent back.
