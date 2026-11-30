# One central lease service (round 10 design)

Owner (2026-10-14): "We need to rethink the lease process and make sure our new codebox centralises it, because it is a
main point of blocking for dev, test and deployment." Addendum: "you are blocking dev with a lease when you just wait".

Status: design for round 10. The service, the compatible client and the dashboard view are built in this round; the
fleet is **not** switched over by it. The cut-over is an owner-side step described at the end.

## 1. What exists today (inventory, 2026-10-14)

| Mechanism | Where | What it does | Problems it causes |
|---|---|---|---|
| Registry CLI `vpt-lease` | the registry host, `~/bin/vpt-lease` (Python, one global `flock`, JSON files in `~/agent-leases/`) | `claim / release / renew / narrow / list / check [--skip-leased] / events`, and the deploy queue `deploy request / list / approve / cancel / start / finish / wait / record / last`. Exit codes 0 ok, 1 error, 3 busy, 4 deploy pending | Claims have no queue: a busy claim exits 3 and the agent polls; expiry is lazy; no heartbeat (TTL 120 min, manual renew); `--shared` has no semantics; the env string is not validated |
| The `deploy` skill | `~/.claude/skills/deploy/SKILL.md` on each machine | The rules agents follow; a 4-minute polling loop for up to 2 h when busy | Says a full or server deploy is blocked by *any* lease, which contradicts the CLI and `update_core.sh --skip-leased`; the rewrite of 2026-10-14 dropped the `--kind`, agent-name and "narrowest resource" sections that the scripts still refer to |
| `update_core.sh` | VirtualPyTest repo, `setup/proxmox/node/` | Checks the resources its flags touch, then claims them (two calls, not atomic); `--skip-leased` drops leased hosts and prints `SKIPPED_HOSTS=` | Deploys anyway when the registry is unreachable (fails open) |
| `leases.js`, `lease-watch.js`, `deploy-runner.js`, `public/platforms.js` | mycodebox | Read the registry over ssh (`list --json` every 15 s); lease-watch narrows idle `server` holds and releases holds of ended codebox sessions; the deploy runner auto-approves and starts queued deploys | Read-only views over ssh; three more copies of the blocking rules (`blockersOf`, `scopeTouches`); Mac holders (`mac:*`, 59 % of all leases) and free-form agent names are never reclaimed |
| `orchestration/lease-authority.js` | mycodebox V2 | Atomic, fenced (per-resource generation), fail-closed leases with audit, write-ahead ids and `acquireAll`; tests T25–T27 | In-process library with six V2-only resource namespaces; no queue, modes, hierarchy, network API or heartbeat policy |
| VPT device locks | the VPT server, read by `vpt-locks.js` | Take-control and script locks inside the product | A separate system; not covered here (see §9) |

Measured from `lease-events.jsonl` (575 events): resource shapes `<host>` 368, `frontend` 187, `*` 102, `<host>/<dev>` 79;
kinds `server` 408, `host` 167; agents `mac:` 338, `codebox:` 100, scripts 77, free-form 49; median hold 1.3 min, p90
10 min, max 138 min. Most leases are short; a few long `*` / `server` holds cause the waits.

The harness review ([HARNESS-REVIEW-2026-10-14](reviews/HARNESS-REVIEW-2026-10-14.md)) shows the cost: a 75-minute wait
on a lease that was free, a frontend change blocked 70 minutes by a backend lease that does not apply to it,
contradicting rules between sessions, sessions asking the owner about leases instead of checking, and leases held while
the holder only waited.

## 2. One authority

> **Where it runs (manager decision 2026-10-18):** the authority runs on the registry host, next to the legacy registry, as
> `scripts/lease-serve.js` (the same `lease-service.js` and `lease-routes.js`), listening on that host's loopback only
> (`127.0.0.1:17777`, kept alive by cron there). No machine gets a new network link: the registry host's own
> `~/bin/vpt-lease` talks to it locally, and codebox, the Mac and the dashboard keep reaching leases through
> `ssh <registry> ~/bin/vpt-lease ...` as before. The in-process service of the dashboard below stays unused for the fleet.
> Device hosts never call `vpt-lease` and need nothing installed. The text below describes the dashboard-hosted variant.

The mycodebox server is the single writer of every lease and of the deploy queue. `lease-service.js` runs inside the
server process:

- **Engine.** Lease records keep the semantics of `orchestration/lease-authority.js`: a lease id, a per-resource
  generation as the fencing token, identity-before-time checks, fail-closed errors (`E_UNAVAILABLE`, never "free"),
  a mandatory audit line before every grant. Because conflicts are hierarchical (an env-wide lease conflicts with every
  device), the store is one in-memory index behind one async mutex, persisted as an append-only journal
  (`<state>/leases/journal.jsonl`, `fsync` before the reply) plus a periodic atomic snapshot. One process, one writer:
  no cross-file locking is needed.
- **Durability.** Every journal entry has a sequence number; the snapshot records the `journal_seq` it covers and is
  written to a temporary file, fsynced and renamed. Start-up replays the snapshot plus the entries after its sequence.
  The journal is rotated only after a durable snapshot. A torn *last* line is normal (a crash after the append, the
  reply never sent) and is dropped; a torn line anywhere else is corruption and the service starts read-only.
  Per-resource generations, the event cursor and the hold statistics are derived from the journal and stay monotonic
  across restarts. Heartbeat misses and idle times are measured on a monotonic clock, so a wall-clock step (NTP, a VM
  resume) neither expires nor downgrades everything at once; the wall clock is used for TTLs and displayed times only.
- **Restarts.** On every start the heartbeat-miss and idle clocks of all leases are reset to "now": a service outage or
  restart never counts as missed heartbeats.
- **Reach.** HTTP on the existing server under `/api/lease/v1/`, reachable from codebox, the owner's Mac, the registry
  host and the device hosts over the tailnet (the same listener and Tailscale Serve setup as the dashboard). Never
  public: requests from outside loopback and the tailnet range (or `LEASE_ALLOW_CIDRS`) are refused before
  authentication.
- **Authentication.** A bearer token per client machine or script (`Authorization: Bearer ...`), stored hashed in
  `<state>/leases/clients.json` with its name. `node scripts/lease-token.js add <name>` prints a new token once;
  `revoke <name>` removes it. The caller's identity in every record is `<client name>` plus the agent string it sends.
  A token belongs to a machine or a script, so all sessions on one machine are one principal: the agent string
  distinguishes them but is self-asserted. The exemptions of the deploy path (`manager:deploy`, `update_core:*`) bind
  to the token's client name (`exemptAgents` in `clients.json`), never to the agent string alone. Releasing, narrowing
  or downgrading a lease by id requires the holder's client and agent, or an owner identity.
  Owner powers (force-release, downgrade of someone else's lease, import, deploy approval) need a token created with
  `--owner`; any other token gets `E_AUTH`. Deploy start, finish and cancel need the deploy runner's client or the
  requesting client, and only they may join a running deploy's lease. Leases the dashboard takes in-process carry an
  internal client name no token can match; imported leases answer to their agent string or an owner.
  The dashboard itself calls the service in-process. Behind Tailscale Serve every request arrives from loopback, so the
  address allowlist gates nothing in that setup: the bearer token is the real gate (Serve is private, never Funnel).
  Owner actions from the dashboard record the caller: a bare loopback request is `loopback`; a `Tailscale-User-Login` on a
  request that carries the proxy's forwarding headers is recorded as an unverified claim, `claimed:<login>` (never
  `owner:<login>`), because both headers are written by the caller. The record also names the token's client, and the
  login never changes who may perform the action.
- **Client.** `vpt-lease` becomes a thin client (`scripts/vpt-lease`, Python 3 standard library only, so it runs on the
  registry host and the device hosts unchanged): the same subcommands, arguments, output lines and exit codes, plus the
  new options below. Scripts and skills keep working.

## 3. Typed resources and the conflict matrix

A resource is `<env>` plus one typed target. The legacy spellings stay valid and map as shown.

| Type | Spelling | Legacy | Means |
|---|---|---|---|
| env | `<env>/*` | `*` | everything in the env (use only for a full deploy or env-wide maintenance) |
| frontend | `<env>/frontend` | `frontend` | the web frontend build and its deploy |
| server | `<env>/server` | `server` | the backend services on the env's server (a server deploy or restart) |
| host | `<env>/host:<h>` | `<h>` | one device host: its services and every device on it (host deploy, host maintenance) |
| device | `<env>/device:<h>/<d>` | `<h>/<d>` | one device (a set-top box, a phone) |

Each lease also has a **mode** and, for exclusive leases, a **sensitivity**:

- `exclusive`: you drive or change it (remote keys, channel changes, deploys, restarts).
- `observe`: you read its archive, frames or logs. Never conflicts with anything; listed for visibility.
- `pin`: a soft request ("keep this channel / state until T"). Never blocks; shown to others and on the dashboard; when
  someone is granted an exclusive lease that overlaps a pin, the pin holder gets an event (and, for a codebox session, a
  one-line message).
- Sensitivity (`--kind`, legacy): `server` means a server restart breaks you (runs started through the server API, the
  UI, MCP, take-control); `host` means only a restart of your own host's services breaks you. Default: `host` for a
  device lease, `server` otherwise (as today).

**Conflict matrix.** Two exclusive leases of different agents conflict when the table marks either order (the relation
is symmetric: `conflicts(a, b) = M[a][b] or M[b][a]`, with the sensitivity read from the host or device side). `observe`
and `pin` never conflict; the same agent never conflicts with itself; a `shared` exclusive lease conflicts only with
non-shared ones (deploys treat shared leases as busy). The table is the upper triangle:

| New claim \ held | env | frontend | server | host:h | device:h/d |
|---|---|---|---|---|---|
| env | X | X | X | X | X |
| frontend | X | X | - | - | - |
| server | X | - | X | sensitivity `server` only | sensitivity `server` only |
| host:h | X | - | - | same h | same h |
| device:h/d | X | - | - | same h | same h/d |

So a frontend deploy never waits for a device run or a backend lease, and a run on one device never blocks another
device on the same host. A whole-host lease defaults to sensitivity `server` (it blocks full and server deploys); the
client warns when `--kind` is not given for one. `observe` gives no protection against a restart.

**Deploys** claim their scope through the same matrix: `frontend` = frontend; `server` = server; `host` with `--hosts`
= those hosts; `full` = env-wide, except that leased hosts are skipped (the `--skip-leased` behaviour: a held host or
device lease drops that host from the deploy and queues a catch-up `host` deploy for it; only `env` and
`server`-sensitive leases block a full deploy). A deploy restarts pinned devices on the hosts it covers; the pin holder
gets an event and the Leases view and deploy log list the "pins overridden". `deploy start` checks and claims the
deploy's resources atomically and returns the lease; the deploy child gets `VPT_DEPLOY_ID` and `VPT_LEASE_ID`, and a
claim carrying the `deploy_id` of the running deploy joins that deploy's lease instead of conflicting with it.
There is exactly one implementation of these rules, in
`lease-service.js`; the dashboard, the deploy runner and the client ask it instead of keeping copies.

## 4. Never ask, wait: the FIFO queue

- A claim that conflicts gets a **ticket** instead of an error when the client asks for one: `vpt-lease claim ...
  --wait` blocks until granted (it long-polls `GET /tickets/<id>?wait=30`), `--ticket` returns the ticket id and the
  estimate at once so the session continues other work and later runs `vpt-lease ticket <id> --wait`. Without either
  option the legacy behaviour holds: exit 3 when busy.
- Tickets are granted in FIFO order per conflict set: a ticket is granted when it conflicts with no held lease **and**
  with no earlier *conflicting* waiting ticket (never per env), so a stream of short claims cannot starve a waiting
  deploy. To avoid head-of-line convoys (a queued full deploy holding back a free frontend), a later request may pass a
  waiting ticket when its expected hold ends before that ticket's earliest possible grant; a ticket passed 3 times or
  older than 15 minutes becomes strict. A plain claim (no `--wait`) also respects waiting tickets; its busy answer says
  `queued` with the position, and the client prints "free but N waiting: use --wait".
- A granted ticket is a reservation with a 2-minute collection window (the long-poll cadence). Uncollected, it is
  released and the ticket becomes `missed`; collecting it later re-claims with the original queue position.
- **ETA**: for each blocker, the later of now and its expected end: its own `expect_min` if the holder gave one (shown
  as the holder's statement), else the median *remaining* hold of that resource type given how long it has already
  been held (holds are heavy-tailed: median 1.3 min, max 138), falling back to the 75th percentile; the ticket's ETA is
  the latest blocker end plus the expected holds of the tickets ahead. Every answer also carries `eta_latest`, the
  blockers' TTL expiry, an honest upper bound. Answers show `position`, `eta`, `eta_latest` and the holders.
- A claim may carry a client `request_id`; a retry with the same id (the client retries by design) returns the same
  grant or ticket, so a lost reply never creates a second lease.
- A ticket expires when its client stops polling for 10 minutes (a session that went away does not keep a place).
- **The deploy queue** moves into the same service with the registry's semantics: `deploy request / list / approve /
  cancel / start / finish / wait / record / last`, FIFO per env, coalescing of same-ref requests, catch-up host deploys
  from `SKIPPED_HOSTS`, the "deployed now" ledger. The mycodebox deploy runner calls it in-process.
- **Nobody asks the owner about a lease.** The rule text (§7) says so, and the manager answers lease questions from the
  service ("<resource> is held by <agent> for <purpose>, you are #2, expected free at 14:20; wait with `vpt-lease claim
  ... --wait`") instead of escalating them.

## 5. No ghost holds

- **TTL plus heartbeat.** A lease has a TTL (default 120 min, cap 8 h; since 2026-10-27 a hard 60 min per claim for non-system leases, see docs/LEASE-RULES.md; formerly a longer one needed `--ttl` and was shown in
  amber). Heartbeats are opt-in: a lease that declares a heartbeat interval (as `vpt-lease run` does) is released and
  logged when three heartbeats are missed; a plain `claim; work; release` (the legacy pattern, and every imported lease)
  keeps the TTL and the idle rule below as its only reclaimers, so existing scripts keep working.
  `vpt-lease run <claim args> -- <command>` claims (waiting if needed), runs the command, sends *active* heartbeats in
  the background (a wrapped command is driving) and releases when it exits, also on failure or interrupt. Interactive
  holders heartbeat with `vpt-lease heartbeat <id> [--active]`.
- **Session liveness.** A lease records the holder's session (`codebox:<tmux>`, `mac:<id>`, a script name). For codebox
  sessions the dashboard knows which tmux sessions are alive: a gone session loses its leases after a 2-minute grace;
  session end releases them at once. "Gone" is only ever derived from a successful tmux listing (a failed listing is
  "unknown"), sessions are identified by tmux's session id as well as the name (a new session reusing a name does not
  inherit the old one's leases), and after a dashboard restart nothing is declared gone before the first successful
  listing. Mac and other machines rely on the heartbeat (round 9's Mac hook can report
  liveness later).
- **Idle exclusive holds become pins** (addendum). An exclusive lease whose activity the service can observe (it declared
  a heartbeat, or its holder is a codebox session the dashboard tracks) and that shows no activity for `idleMs`
  (default 20 min, configurable per resource type) is downgraded to `pin` and the queue moves on; the holder is told. A
  plain claim from another machine, or an imported lease, has no observable activity: it keeps its exclusivity until its
  TTL (the Mac becomes observable with round 9's Mac intake). Activity is an
  `--active` heartbeat (every `vpt-lease run` heartbeat is active), or a working turn of the holder's codebox session
  (the dashboard reports it). Never downgraded: deploy leases (`manager:deploy`, `update_core:*`, leases made by `deploy
  start`), which are bounded by their TTL and the 90-minute running-deploy limit, and leases whose own `expect_min` has
  not elapsed.
- **Waiting while holding.** A session whose STATUS is `blocked`, or `waiting` on something that is not its leased
  resource (another lease, CI, the owner), and that shows no activity, has its exclusive leases downgraded to pins. A
  session waiting on its own job *on* the leased device ("waiting: script run on stb-1") keeps the lease; it is only
  flagged. Copying archived chunks read-only needs `observe` or no lease at all.
- **Owner force-release** from the Leases view: one tap plus a second tap to confirm, logged with `by: owner`, the
  holder is told.

### Priority, the P2 cap and yielding (owner, 2026-10-20)

"We cannot let coc hold a lease 110 min when coc is not priority and a turn is max 10 min." The service, not each client, enforces it.

- **Priority on everything.** Every lease and ticket carries the holder's priority `P0|P1|P2|P3` (P0 highest, P3 = background for scheduled bots), shown as `priority` (and
  `priority_source`: `claim`, `session-meta` or `default`) in the lease and ticket views, `GET /list`, `vpt-lease list` (`priority=P2`, and
  `YIELD` when a renewal would be refused) and `--json`. Source, in order: the claim's `priority` field (`vpt-lease claim|run --priority`);
  the holder session's priority from session-meta (`sessions.json`, key = tmux name; the in-process service asks `sessions.priority(name)`,
  and the `vpt-lease` client on codebox reads the same file and sends the field, which is how it reaches the registry-host service that
  has no session-meta); else the default **P1** (`defaultPriority`). Note that session-meta itself defaults every session the dashboard
  has seen to **P2** until the owner raises it. Leases from before this change, imports and deploy (system) leases count as P1 and are exempt from the cap.
- **P2/P3 cap.** A lease of priority `lowPriority` (config, default `P2`) or lower (so P2 and P3) is clamped to `lowPriorityMaxTtlMin` (config, default 10) per
  claim and per renewal; the lease view records `ttl_clamped_from`, the claim answers with a warning and the client prints it.
- **Yield.** While a ticket of STRICTLY higher priority waits on a resource the P2/P3 lease blocks (P2 yields to P0/P1, P3 to P0..P2; an equal-priority waiter never forces a yield, FIFO and the 10 min claims stay), `POST /renew` is refused with `409
  E_YIELD_REQUIRED` (`reason: yield_required`, `waiting`; `vpt-lease renew` exits 7) and `POST /heartbeat` answers `yield_required: true` (a
  heartbeat extends nothing, so it stays ok). The holder gets one **`yield`** event per lease the moment such a ticket queues (feed key
  `lease:yield`; a codebox session gets the note "stop at the next turn boundary and release it"); it is cleared and can fire again if the
  waiters go away. `vpt-lease run` prints `YIELD REQUIRED` once and keeps the command running: the lease then simply expires at its ttl, as
  any lease does, so a P2 command is bounded by 10 minutes plus the last renewal. P0 and P1 leases keep today's behaviour.
- **Deploy leases.** `deploy start` creates the deploy's lease with `deployLeaseMin` (12), never `runningMaxMin` (90, which only bounds how long a
  running deploy may go without `finish`, see §5). `update_core.sh` (VirtualPyTest repo) claims its own lease with `DEPLOY_LEASE_TTL_MIN`, default 10.

## 6. Visible

- A **Leases** view on the dashboard (More menu and `/?leases=1`): per env, each held lease with resource, mode,
  holder (session link when known), purpose, since, TTL left, last heartbeat, and the queue with position and ETA;
  owner actions: force-release, downgrade to pin.
- **Voice**: one spoken line in the voice digest and on request ("3 leases held; the frontend queue has 1 waiting, ETA
  2 minutes; no lease is idle").
- **Events**: grants, releases, expiries, downgrades and force-releases are journal events with a cursor
  (`GET /events?after=`), feeding the manager's events and lease-based handoffs as today.

## 7. One rule text

The rules live once, in `docs/LEASE-RULES.md` (what to claim for each kind of work, modes, waiting, heartbeats, what never
to do). `scripts/render-deploy-skill.js` renders that text into `references/lease-rules.md` of the `deploy` skill (SKILL.md keeps a hand-written digest); the owner side
copies the rendered skill to both machines. The manager enforces the same rules: it never escalates a lease question,
it answers it from the service, and it flags a session that holds an exclusive lease while its STATUS says it waits.
This folds in round 9 item 6 ("frontend-only deploys need no backend lease; busy means wait and retry, never ask").

## 8. Failure behaviour

- The service unreachable: `claim`, `check` and every `deploy` subcommand exit 5 (`UNAVAILABLE`); deploy paths treat it
  as busy, never as free. With `--wait` the client retries with backoff (5 s doubling to 2 min) and keeps waiting; it
  never asks the owner. `update_core.sh` must stop deploying without the check when the registry is unreachable (owner
  side change, listed in the cut-over).
- A holder of a live lease keeps acting while the service is unreachable (its lease is time-bounded) and keeps retrying
  heartbeats; `E_UNAVAILABLE` is never read as "lease lost".
- Fencing reaches as far as the client: external systems (systemd, the VPT server) never see the lease token. A holder
  can check its lease right before a protected step (`vpt-lease validate <id>`, `GET /leases/<id>`), and deploy scripts
  should do so before each restart. When a heartbeat answers fenced, gone or downgraded, `vpt-lease run` says so on
  stderr, stops heartbeating and exits non-zero after the command ends (`--on-fence kill` stops the command at once).
- A corrupt or missing journal: the service starts read-only and refuses grants until the owner restores it
  (`E_UNAVAILABLE`), as `lease-authority.js` does today.

## 9. Not in this round

- VPT's in-product device locks (take-control, script locks) stay separate; the Leases view links to them. Unifying them
  is a later step.
- Remote session liveness for the Mac comes with round 9's Mac intake.

## 10. Shadow period, cut-over, rollback

The client has three modes, set per machine in `~/.config/vpt-lease/config` (`KEY=VALUE` lines: `VPT_LEASE_MODE`,
`VPT_LEASE_URL`, `VPT_LEASE_TOKEN_FILE`, `VPT_LEASE_LEGACY`; the same environment variables override it, but
non-interactive ssh commands only see the file). `VPT_LEASE_LEGACY` may be a command line: on a machine that reaches the
registry only over ssh it names a small wrapper that forwards the quoted arguments to the old CLI there.

| Mode | Authoritative | Also |
|---|---|---|
| `legacy` (default) | the old registry | nothing (today's behaviour) |
| `shadow` | the old registry | every command is also sent to the service with `shadow: true` (2-second timeout, never retried; it keeps a separate shadow store, never grants anything real, and the deploy runner never reads it); the client compares the outcomes (exit code, busy or free, lease ids mapped) and posts each disagreement to `POST /shadow-report`, classed `by-design` (the new matrix allows what the old rules refused, e.g. frontend next to a host lease) or `mismatch`; the Leases view shows them. Options that exist only in the new client degrade in legacy and shadow mode (`--wait` becomes a plain claim, `run` claims, executes and releases), and never block |
| `central-through-ssh` | the one central service on the registry host | Round 11 decision (a), completed by the forwarding follow-up. For a machine that reaches the service only through ssh: the local client forwards every call (`claim`, `release`, `renew`, `list`, `check`, `events`, `ticket`, `heartbeat`, `mode`, `validate`, `deploy ...`) to the registry host's own `vpt-lease`, which runs in `central` mode there, so `--wait`, `--ticket`, `--expect` and the central-only commands work with full central semantics and one command on every machine (see "central-through-ssh forwarding" below) |
| `central` | the service | the old registry is not called |

### central-through-ssh forwarding

Config (`~/.config/vpt-lease/config` or env): `VPT_LEASE_MODE=central-through-ssh`, `VPT_LEASE_SSH_TARGET=<registry-host>` (the ssh
destination) and optionally `VPT_LEASE_REMOTE_CMD` (default `~/bin/vpt-lease`). Without `VPT_LEASE_SSH_TARGET` the client uses
`VPT_LEASE_LEGACY` (an existing ssh wrapper that already runs the registry host's `vpt-lease` with its arguments quoted) as the
transport, so a machine that has that wrapper needs no new key.

- Every call runs `ssh -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=30 -o ServerAliveCountMax=4 <target> "VPT_LEASE_MODE=central VPT_LEASE_FORWARDED=1 <remote-cmd> <args>"`
  with each argument `shlex.quote`d. stdin is passed through (`deploy finish --tail-stdin`), stdout and stderr stream back live, and the
  remote exit code is the local exit code exactly (0/1/3/4/5/6). ssh exit 255 (cannot connect) is exit 5 UNAVAILABLE, never "free".
- No recursion: the remote side is forced to `central` and carries `VPT_LEASE_FORWARDED=1`; a client that sees that variable in
  `central-through-ssh` mode refuses (exit 1) instead of forwarding again. `VPT_DEPLOY_ID` and `VPT_LEASE_AGENT` are forwarded.
- `run <claim args> -- <command>` does not send the command anywhere. It forwards `claim ... --wait --heartbeat-s 300` (the lease id is
  the first stdout line), runs the command locally with the usual signal forwarding and exit-code passthrough, forwards
  `heartbeat <id> --active` every 300 s from a thread (exit 1/3 = lease lost, run exits 6; an ssh failure only retries), joins that thread
  before `release <id>` (three attempts if ssh is down; the TTL covers the rest).
- Limits: killing a local `claim --wait` drops the ssh connection but the remote client is not signalled, so its ticket is left to
  expire unpolled; a downgrade of a `run` lease to a pin is noticed only when the next heartbeat is refused.

Cut-over (owner side; nothing here is done by this round). The order matters: the deploy script must fail closed
before any machine trusts the service.
1. Merge, restart mycodebox, create one token per machine (`node scripts/lease-token.js add <name>`). The registry
   host's token runs deploys: add it with `--exempt manager:deploy,update_core:*` (without it the deploy child's joined
   claim is refused and the deploy fails). The token used for the import and for owner actions from a terminal is added
   with `--owner`.
2. Change `update_core.sh` and verify it during the shadow period: treat every exit code other than 0 and 3 as busy
   (no more "registry unreachable, deploying anyway"), make one atomic claim instead of check-then-claim, claim
   `<env>/server` for `--server` instead of `*`, and resolve a host given by IP to its host name.
3. Install the client on the registry host *as* `~/bin/vpt-lease` (the old binary becomes `~/bin/vpt-lease.legacy`, so
   every `ssh <registry> ~/bin/vpt-lease ...` caller follows the client's mode), and on codebox, the Mac and the device
   hosts; write their config files with `VPT_LEASE_MODE=shadow`; render the deploy skill from `docs/LEASE-RULES.md` and copy it to
   both machines.
4. Run 1 hour in shadow (owner, 2026-10-18, OWNER_DECISIONS §18); read the disagreement list on the Leases view; go central only when no mismatch is left unexplained, and tell the manager before the freeze.
5. Freeze briefly (deploy runner off, no claims expected), switch the registry host to `VPT_LEASE_MODE=central`, import the open
   leases and queued deploys (`node scripts/lease-import.js`; legacy lease ids and expiry times are kept, so
   `release <old id>` still works), switch every other machine to `central`, then set `leaseAuthority: "central"` in
   the dashboard and turn the deploy runner back on.

Rollback: set `VPT_LEASE_MODE=legacy` everywhere; the old registry was never modified by the service and takes over again.
`node scripts/lease-export.js` lists the leases, tickets and queued deploys the service granted in the meantime, for the
owner to re-create on the old registry. Event cursors (lease-watch, handoffs) are kept per source, so switching back
and forth neither replays nor skips events.

## Appendix A. API contract (v1)

All routes are under `/api/lease/v1`, JSON in and out, `Authorization: Bearer <token>` (in-process callers skip HTTP).
Errors: `{ ok: false, code, error }` with `code` one of `E_INVALID` (400), `E_AUTH` (401/403), `E_HELD` (409, with
`holders`), `E_DEPLOY_PENDING` (409), `E_NOT_FOUND` (404), `E_FENCED` (409), `E_YIELD_REQUIRED` (409), `E_UNAVAILABLE` (503).

| Route | Body / query | Answer |
|---|---|---|
| `POST /claim` | `{ env, resources: [..], agent, session?, purpose?, mode: exclusive\|observe\|pin, kind?: server\|host, ttl_min?, heartbeat_s?, expect_min?, wait?: false\|"ticket", priority?: P0\|P1\|P2\|P3, shared?, request_id?, deploy_id?, priority_since? }` | granted: `{ ok, lease: { id, env, resources, mode, kind, agent, session, purpose, since, expires_at, generation, heartbeat_s } }`; busy without wait: `E_HELD` + `holders` + `eta` + `eta_latest` (+ `reason: queued`, `position` when only waiting tickets are ahead); with `wait: "ticket"`: `{ ok, ticket: { id, position, eta, holders } }` |
| `GET /tickets/:id?wait=<s>` | long-poll up to 30 s | `{ ok, ticket: { id, state: waiting\|granted\|missed\|expired\|cancelled, position, eta, eta_latest, lease? } }` |
| `GET /leases/:id` | | `{ ok, lease: { id, mode, generation, state, agent, expires_at } }` (validate before a protected step) |
| `DELETE /tickets/:id` | | cancels a ticket |
| `POST /release` | `{ id }` or `{ agent }` (+ `by`, `reason`) | `{ ok, released: [ids] }` |
| `POST /renew` | `{ id, ttl_min? }` | `{ ok, lease }`; `409 E_YIELD_REQUIRED` for a P2/P3 lease while a strictly higher ticket waits |
| `POST /heartbeat` | `{ id, active?: bool }` | `{ ok, lease, yield_required?, yield_message? }` (`active` = control activity, resets the idle clock) |
| `POST /narrow` | `{ id, resources?, kind? }` | one-way narrowing, as `vpt-lease narrow` |
| `POST /mode` | `{ id, mode }` | downgrade only (exclusive -> pin/observe) by the holder; owner may do it for anyone |
| `GET /list?env=` | | `{ ok, leases: [...with ttlLeftMin, idleMin, lastHeartbeatAt], tickets: [...], deploys: [...] }` |
| `GET /check?env=&resources=a,b&ignore_agent=&skip_leased=1&hosts=` | | `{ ok, free: bool, holders, leased_hosts? }` (legacy `check` / `check --skip-leased`) |
| `GET /events?after=<n>&limit=` | | `{ ok, events: [{ n, at, kind: granted\|released\|expired\|downgraded\|forced\|narrowed\|ticket, ... }], next }` |
| `POST /owner/release` | `{ id, by: owner }` | force-release, logged |
| `POST /deploy/request` `/deploy/approve` `/deploy/cancel` `/deploy/start` `/deploy/finish` `/deploy/record` | the registry's arguments as JSON | the registry's answers as JSON |
| `GET /deploy/list`, `GET /deploy/wait?id=&env=&timeout=`, `GET /deploy/last?env=` | | as the registry |
| `POST /shadow-report` | `{ machine, command, legacy: { code, out }, central: { code, out } }` | stored for the Leases view |

The in-process module `lease-service.js` exports `createLeaseService({ dir, now, sessions, onEvent, config })` with the
same operations as methods (`claim, ticket, cancelTicket, release, renew, heartbeat, narrow, setMode, list, check, events,
ownerRelease, deploy: { request, approve, cancel, start, finish, record, list, wait, last }, shadow: { op, report, list },
sessionGone(session), sessionStatus(session, status), tick() })`, all async, all fail closed.

Client exit codes: 0 ok, 1 error / not found, 3 busy, 4 deploy pending, 5 unavailable, 7 `renew` refused with `yield_required`. A rejected token (`E_AUTH`) is exit 1 (an error, never "unavailable" and never "free"); 6 is `run` only (lease lost during the run).
`GET /leases/:id` answers flat `{ ok, id, agent, mode, generation, state: active|reserved }` (404 `E_NOT_FOUND` when gone); `vpt-lease validate` reads it.

## Appendix B. Implementation notes (round 10 build)

Where the build is more specific than the design above:

- **Deploy leases.** `deploy start` claims `<env>/*` for a full deploy (leased hosts skipped and caught up) and, for a
  host deploy without `--hosts`, the known hosts that are not leased (else `<env>/*`). `deploy finish` with skipped hosts
  queues the catch-up host deploy itself; the deploy runner does not queue one in central mode.
- **Host deploys vs server leases.** A host deploy restarts host services only, so it no longer waits for a `server`
  lease (the registry made it wait). This is the matrix of §3, and the one place the service is more permissive than
  the registry; the shadow report classes it `by-design`.
- **Identity.** Releasing, renewing, narrowing or downgrading by id needs the holder's client (the token's name); the
  agent must match only when the caller sends one, so a legacy `release <id>` keeps working. Imported leases have no
  client: they answer to their holder's agent string (the client sends it with `release <id>`) or an owner. "Not the holder" is `E_AUTH` (403).
- **Heartbeats.** Leases have no heartbeat requirement unless they declare `heartbeat_s`; `vpt-lease run` declares 300 s.
- **Import.** Rows that conflict with a live exclusive lease are skipped and reported (the import exits 1); TTLs are
  capped like a claim's. `--ttl` above 8 h is accepted with a warning, up to 24 h (the registry had no maximum).
- **Pending deploys.** A queued or running deploy blocks new claims only where its scope conflicts in the matrix (a
  device claim of kind `host` is not blocked by a server deploy). A manual `update_core.sh` holding its lease blocks the
  deploy runner's start like any other holder.
- **Events.** Besides the kinds in Appendix A: `pin_overlap`, `flag` (a waiting holder kept its lease) and `deploy`.
- **Routes.** Besides Appendix A: `POST /owner/mode` and `POST /import` (used by `scripts/lease-import.js --apply`).
- **Validate.** `GET /leases/:id` answers `{ id, mode, generation, state: active | reserved, agent }`; `vpt-lease
  validate` treats `active` as held and `reserved` (a granted ticket not yet collected) as not yet valid.
- **Exit codes.** 0 ok, 1 error / not found / bad token, 3 busy, 4 deploy pending, 5 unavailable, 6 `run` only: the
  lease was lost while the command ran.
- **Dashboard.** `leaseAuthority` (`legacy` | `central-through-ssh` | `central`) is read once at start (switching needs a restart). `central-through-ssh`
  takes the same read, claim and deploy-runner paths as `legacy` in the dashboard (through the wrapper) and only changes the label shown
  there (the Leases view badge, `authority` in `GET /api/leases/view`); the `vpt-lease` client does not behave like legacy in this mode: it
  forwards every call over ssh to the registry host. While the in-process service is not the authority (any value but `central`) it refuses every read and write (`get`, `list`, `check`, `events`, `deploy list|wait|last`, and the writes `claim`, `ticket`, `release`, `renew`, `heartbeat`, `narrow`,
  `setMode`, `ownerRelease`, `importLegacy`, deploy request/approve/start/finish/cancel/record) with `409 E_NOT_AUTHORITY` naming the
  real authority; `/status` and the view say `authority: false`. Only `status`, `tick` and the shadow store stay open. The service is constructed in both
  modes so shadow reports reach it; liveness is unknown (nothing released) until the first successful tmux listing.


### What is live under `central-through-ssh` (2026-10-19, review findings 11 to 14)

- **Live:** claim, queue and tickets, TTL expiry, heartbeat-miss expiry (3 missed `heartbeat_s`, `lease-serve.js`), deploy leases, lease-watch over ssh,
  the dashboard Leases view with tickets, `idleMin`, `expect_min` and mode (parsed from `vpt-lease list --json`, `leases.js`), lease-ask "you are #N" and
  lease-nudge for waiting tickets and holders past `expect_min`.
- **Not live:** idle exclusive holds becoming pins and the session-gone / session-status downgrades. The registry host service runs with
  `isAlive: () => undefined, trackable: () => false` and `run` heartbeats are always `--active`, so no activity or liveness ever reaches it; ghosty's own
  liveness is forwarded only when `leaseAuthority` is `central`. A hold ends by release, TTL or a missed-heartbeat expiry, not by idleness.
  Forwarding `sessionGone` / `sessionStatus` / `activity` through the wrapper is open work.
- **`vpt-lease run` over ssh:** the heartbeat thread sends `heartbeat --active` then `renew --ttl <run ttl>` every `heartbeat_s` (a heartbeat does not extend
  `expires`), so a run longer than the ttl keeps its lease. If no heartbeat succeeds for 3 x `heartbeat_s` (the service's miss window; ssh 255 and exit 5
  count as failures) the lease is treated as lost: `LEASE LOST`, exit 6, or the command is killed with `--on-fence kill`. A refused heartbeat (exit 1/3) fences at once.
- **Dropped ssh during `claim --wait`** (a forwarded `claim --wait` or the first claim of `run`): backs off (5 s doubling to 120 s), cancels our queued
  tickets for the same env, agent and resources, and queues again; it never exits 5. A plain claim without `--wait` still answers 5.
- **Install:** `scripts/vpt-lease` is a client: install it on codebox (forwarding client) and on the registry host (`~/bin/vpt-lease`), plus every
  other machine that runs `vpt-lease run`.
  Since 2026-11-11 (bug-fb46a741) the dashboard installs it on codebox (`~/bin/vpt-lease`) and on the registry host (`VPT_LEASE_SSH_TARGET`,
  `VPT_LEASE_REMOTE_CMD`) when the live dashboard (the service process, nothing else) starts from its checkout on `main` with an unmodified client, i.e. after every self-deploy
  (`lease-client-sync.js`: sha256 compare, backup `.bak-<stamp>`, syntax check, atomic rename, `lease-client-sync.jsonl`; `GHOSTY_LEASE_CLIENT_SYNC=off`).
  The service files on the registry host (`~/mycodebox-lease`) are still installed by hand; Macs install the client themselves (MAC-HOOK).
