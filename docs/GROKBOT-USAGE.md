# Grok Bot usage snapshot

The owner's Grok Bot platform (the chat bots: voicebox, virtualpytest, mycodebox, Boss, ...) is not readable by an API here.
Its coordinator bot reads its own usage report and pushes **one** snapshot to the dashboard on request. Nothing polls: no cron,
no timer, no background fetch. Pushing again replaces the snapshot (the file keeps the latest one only).

The numbers are **shares of the Grok Bot included usage**, a weekly limit in percent — not tokens and not dollars.

## Push one snapshot

```bash
scripts/grokbot-usage-push.sh snapshot.json
# or
curl -sS -X POST -H 'content-type: application/json' \
  --data-binary @snapshot.json \
  "${GHOSTY_URL:-http://127.0.0.1:7777}/api/grokbot-usage"
```

The reply is `{"ok":true,"receivedAt":"..."}`; a bad snapshot is `400` with `{ok:false,error}`. The body is at most 64 KB.

## Read it back

```bash
curl -sS "${GHOSTY_URL:-http://127.0.0.1:7777}/api/grokbot-usage"
```

`{ok:true,snapshot}` once pushed, `404 {ok:false,error:"no snapshot yet"}` before. The Usage & cost page (`/?usage-page=1`) shows
the card; it is hidden entirely while no snapshot exists.

## Schema (placeholders)

```json
{
  "updatedAt": "2026-12-11T09:15:00Z",
  "plan": "Premium",
  "weeklyLimitUsedPct": 4.9,
  "sharedWithOtherApps": true,
  "resetsAt": "2026-12-18T07:44:00Z",
  "additionalCreditsUsd": 0,
  "onDemandNote": "<1% over last 30 days",
  "pageUrl": "https://example.invalid/grokbot-usage-page",
  "windows": {
    "thisWeek":   [{ "bot": "bot-a", "sharePct": 52, "detail": "optional string" }],
    "last7Days":  [{ "bot": "bot-a", "sharePct": 65 }],
    "last30Days": [{ "bot": "bot-a", "sharePct": 38 }]
  },
  "byDayLast30Days": [{ "date": "2026-12-05", "sharePct": 53 }]
}
```

`sharePct` is `0` to `100`, or the string `"<1"` for a tiny share (shown as `<1%`). `pageUrl` must be `https`. The real snapshot
lives only in the state dir (`<GHOSTY_STATE_DIR>/grokbot-usage.json`), never in this repository.
