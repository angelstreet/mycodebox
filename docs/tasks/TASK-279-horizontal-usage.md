# TASK-279 — Horizontal usage dialog

Goal: implement the owner's selected horizontal mockup (A).

Done when:
1. Each account is one row with its own plan, status, and quota-window percentages/reset times; no bars or duplicate blocked-until lines.
2. Touched tests pass, and the change is integrated and deployed.
3. Deployed desktop and phone browser checks pass with screenshots.

Time box: 2 hours.

Implementation: wider quota dialog, semantic account rows, keyboard-scrollable tables with pinned identities,
account metadata preserved in configuration, compact API organization rows. No login files are read.

Validation: renderer and account persistence tests; temporary-state browser check before integration;
read-only deployed browser check after deployment. Service worker shell version advances for the new renderer and styles.
