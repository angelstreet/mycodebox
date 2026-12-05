# TASK-301 — A bug the drain cannot start reaches the owner now

Status: done 2026-12-05 (approved improvement suggestion of the session `now-manager-stopped-all-sug7192`; Opus triage).

## Goal

`bug-drain-cannot:<bug id>` read backwards as session `bug-drain-cannot` and kind `bug-1`, so with the manager paused a bug the
drain could not start waited hours in the digest. Classify the key as the drain's escalation, give it one owner-notice rule, and make
the tick hand the line to the dashboard so the rules executor acts on it.

## Done when

1. `classifyKey('bug-drain-cannot:<bug id>')` returns `{ kind: 'bug-drain-cannot', bugId }`; the recorded line keeps the filing
   session named on the event and the bug id.
2. A `bug-drain-cannot` event gets an `owner-notify` rule keyed by the bug id (one owner notice per bug per 6 h), never the digest.
3. The bug drain hands its escalation to the dashboard (`POST /api/manager/event`, loopback only) so the rules executor acts while the
   AI manager is paused; a dashboard that is down or too old is a direct file append, as before.

## Notes

- `manager-events.js`: the `bug-drain-cannot` marker in `classifyKey`; `build()` copies `bugId` and falls back to the event's
  `session` when the key names the bug instead of a session.
- `manager-rules.js`: rule `bug-drain-cannot` → `owner-notify`, `subject: rec.bugId` (two bugs of one filing session stay two notices).
- `manager-rules-exec.js`: `ownerNotify` accepts the rule's `subject` before the session, so the notice key is
  `manager-rules:bug-drain-cannot:<bug id>`.
- `server.js`: `POST /api/manager/event` (loopback only, `key` required) records the line through `managerEvents.record`, whose
  `onRecord` is what the rules executor listens to.
- `scripts/bug-drain-tick.js`: `tick()` takes a `postEvent` dep; the default posts to `${url}/api/manager/event` and falls back to
  appending `manager-events.jsonl` when the dashboard does not answer.
