# TASK-283 — Compact usage dialog

Goal: deploy the owner's approved compact usage mockup.

Done when:
1. Live dialog uses compact width, aligned columns, short reset dates and inline status dots.
2. Relevant tests and integration checks pass.
3. Desktop and phone checks pass on the deployed dashboard.

Time box: 2 hours.

The dialog is capped at 1080px, grows only to its content (up to 90dvh), and keeps its top edge stable
when filtering. Existing window reporting and account-specific plans are preserved. Missing-window
explanations and complete timestamps stay in tooltips. Unknown/custom window columns remain supported.

Verification: renderer regression tests and read-only Playwright checks on desktop and phone; screenshot
artifacts stay outside the public repository. Update the service-worker shell cache for the new UI.
