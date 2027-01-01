# Boss cover

Boss's scheduled routines stop when Grok Bot runs out of usage. mycodebox records Boss's heartbeats, mirrors its
background-work ledger, and lets Hermes shadow those routines or take them over.
Code: `boss-cover.js` (state, seats, jobs), `boss-cover-routes.js` (HTTP), `boss-cover-host.js` (model call, launches),
`public/boss-cover.js` (banner and panel). Panel: Discovery page, "Hermes Cover".

## Set up

Give Boss a token of its own (never another token), at least 16 characters, in `$STATE_DIR/secrets/boss-token`
(mode 0600) or `MYCODEBOX_BOSS_TOKEN`. It is read on every call, so no restart is needed. Without it, every call with a
bearer token answers 503. Boss sends `Authorization: Bearer <boss-token>`.

## API

| Call | Caller | Body |
|---|---|---|
| `POST /api/boss/heartbeat` | Boss | `{ routine, at?, expectedEverySec?, nextExpectedAt? }` |
| `GET /api/boss/status` | Boss or dashboard | — |
| `POST /api/boss/status` | Boss or dashboard | `{ outOfUsage?, reason?, graceSec? }` |
| `POST /api/boss/mode` | Boss or dashboard | `{ hermesCover?: off\|shadow\|takeover, graceSec?, queuePaused? }` |
| `GET /api/boss/ledger?date=&limit=` | Boss or dashboard | — |
| `POST /api/boss/ledger` | Boss or dashboard | one entry, an array, or `{ entries }` (2 MB, 2000 entries) |
| `GET/POST /api/boss/queue` | Boss or dashboard | `{ title, prompt?, cwd, provider?, local?, localReason?, id? }` or `{ items }` |
| `POST /api/boss/queue/pause`, `/resume` | Boss or dashboard | `{}` |
| `POST /api/boss/run` | Boss or dashboard | `{ job, force? }` |
| `GET /api/boss/runs?limit=` | Boss or dashboard | — |

A ledger entry without `id` gets one from `date`, `repo`, `session`, `start`, so reposting is harmless. Every field is
kept; a repost merges over the stored entry. The newest 20000 entries are kept.

## Rules

- **Routine names.** A heartbeat covers a job when its `routine` is the job's name: `daily-report` (19:00 Europe/Paris),
  `alignment-question` (09:00, Monday to Friday), `session-monitor` and `bg-queue` (every 15 min).
- **Overdue.** Now is later than `nextExpectedAt` (or last beat + `expectedEverySec`) plus the grace (30 min by default).
- **Shadow** (default). Every job runs on schedule; outputs go to the dashboard. No notification, park or launch.
- **Takeover.** A job acts only while Grok Bot is out of usage or that job's routine is overdue; otherwise it runs as a
  shadow. It then notifies once per job and window (periodic jobs only when they did something).
- **Off.** No job runs, forced or not. `force` only repeats a window that already ran.
- **Covering** (the banner): takeover mode, and out of usage or any tracked routine overdue.
- **Seats.** Subscriptions only, never a metered API or the AI Gateway. Claude `default` only inside an active holiday
  boost, and then only as the last Claude fallback: MiniMax stays first. Quota limits (`discovery-budget.js`) still apply.
- **Model calls.** Only the alignment question calls a model (`claude -p`, no tools): MiniMax M3, then Claude Team1, Team2,
  `default`, then a fixed local rule. It falls through on a missing login, an error or an unusable answer. The daily report
  and the session monitor use no model.
- **MiniMax M3.** The one-shot call is built like a `minimax:main` session (`unified-launch.js`,
  [UNIFIED-CLAUDE-CODE](UNIFIED-CLAUDE-CODE.md)): every model variable is `MiniMax-M3[1m]`, with a throwaway Claude config
  dir and no Claude credential in its environment. It is skipped unless unified sessions are on and the seat is enabled,
  signed in, on the MiniMax subscription endpoint and lists M3; never another MiniMax model.
- **Models on record.** Each run has `model`: what Claude Code reported, else what was invoked, `null` when no model ran
  (report, monitor, local question, shadow queue). A queue run lists each start in `items`; a shadow preview lists
  `planned`. A Codex start with no named model reads `codex default`.
- **Parking.** `idle-park.js` rules; never the owner's (`-O`) sessions. `autoParkDone: "off"` also stops takeover parks.
- **Queue.** Cloud by default; `local` needs `localReason` and waits for the session cap. At most 2 starts per run,
  3 attempts per item. A named `provider` is kept. With none, a local item starts MiniMax M3 on `minimax:main`, else
  Codex, Claude Team1, Team2, `default`.
- **No MiniMax in the cloud.** There is no MiniMax cloud runner (`scripts/cloud-start` is Claude, `codex-cloud-start` is
  Codex), so a cloud item goes to Codex first, Claude only when Codex is not eligible.
