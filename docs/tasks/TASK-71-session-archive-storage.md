# TASK-71: Preserve all sessions, logs and original evidence

Created: 2026-12-03. Product: mycodebox.
Status: Planning brief recorded; implementation not started.
Source: the owner's session-retention discussion and [retention review](../LOG-RETENTION-PLAN.md).

## Goal

Preserve every available mycodebox session record, log and original screenshot/attachment without automatic archive
expiry, with reliable retrieval, an independent recoverable backup, and storage that can grow beyond the full Proxmox
node. Account for local, subagent, archived, failed, retried and remote sessions. Historical data already deleted is
not recoverable by promise; record known coverage dates and gaps honestly.

The current request creates this task and summarizes the plan. It does not start a rollout, buy hardware or cloud
capacity, create credentials, change services, or authorize deleting any existing data.

## Done when — implementation acceptance

1. A versioned source registry covers every enabled provider, application/service log and evidence producer. Each
   source has a collector, owner, coverage start, checkpoint and tested retrieval path; missing or unreachable sources
   are explicitly visible rather than silently omitted. All surviving historical sources have a reconciliation report.
2. Complete records and original files are stored durably with stable session/run/attempt links, byte counts and
   hashes. Tests prove that rotation, compaction, reused names, retries, restarts, storage outages and full disks do not
   silently lose accepted data or retire an unacknowledged original.
3. A storage and cost decision records usable capacity, physical redundancy, free-space reserve, projected growth,
   independent backup capacity, recurring charges and any approved purchase. The starting planning target is **10 TB
   of retained payload**, with room to expand; the chosen backing capacity exists outside the exhausted node pool.
4. An isolated recovery drill restores an older complete session, a failed attempt's log and an original screenshot
   with matching hashes, and restores Langfuse databases plus event/media objects with working references. New uploads
   and access to old files work through the chosen storage configuration before any local reclamation is considered.
5. After rollout, seven consecutive days of reconciliation show no unexplained missing registered artifacts or log
   ranges; transfer/backup lag, unsupported sources, capacity pressure and ingestion failures are monitored. The user
   guide, operating runbook, rollback procedure and release note describe the deployed behavior and its actual limits.

## Why the task is needed

The 2026-12-02 review found:

- Langfuse receives selected usage/evaluation records, not complete session transcripts, command output or all logs.
  The mycodebox project had no configured expiry, but **zero uploaded media records**. Unlimited retention does not
  preserve content that was never collected.
- Original uploads live outside the application state directory. UI review retries can replace prior outputs; inline
  log trimming, history compaction, temporary-file cleanup and health-report expiry can discard evidence.
- Langfuse backups kept seven daily database/config copies, omitted object storage and were one source snapshot behind
  because source and pull schedules used different timezones. Restore completeness was not proven.
- The owner reports no spare capacity on the Proxmox node. Moving data between VMs on that same pool does not create
  physical storage capacity or an independent backup.

These are dated findings, not a claim that today's configuration has been rechecked. The implementation starts by
revalidating them. Detailed sources, paths and prior measurements are in [LOG-RETENTION-PLAN](../LOG-RETENTION-PLAN.md).

## What must be preserved

| Source family | Required content |
|---|---|
| Agent sessions | Full available Claude, Codex, MiniMax and OpenCode conversation/tool records; subagents, archived sessions, command-task output, launch/session history and configured alternate roots |
| Application and operations | Manager decisions/actions/asks, reporter and audit records, usage, integration/deploy/test/build logs, service stdout/stderr and journal entries, and V2 events when enabled |
| Original evidence | Screenshots, uploaded attachments, reports, trace archives and recordings; include failed/cancelled/retried attempts and files currently created in temporary directories or worktrees |
| Remote sources | Authenticated exports from the machine that owns the session; a stop report or URL is not the full transcript or original image |
| Recovery data | Consistent provider-database snapshots where required, Langfuse PostgreSQL and ClickHouse, raw-event/media objects, manifests and protected restore configuration |

Preserve original bytes or lossless segments; thumbnails and resized images are additional derivatives. Keep secrets
and credential-bearing homes out of general collection. Necessary recovery secrets belong in a separately protected
recovery bundle, never in the public repository or searchable log metadata.

## Storage requirements and known limits

The latest discussed target is **10 TB retained payload**, not a requirement to fill or purchase it immediately.
Distinguish payload bytes, billed object bytes, disk redundancy, historical object versions and independent backups.

- With a 25% free-space reserve, 10 TB payload alone needs at least **13.3 TB usable pool capacity** before the reserve;
  a roughly **16 TB usable pool after redundancy** is a practical initial sizing target. Metadata, versions, other
  workloads and backups need their own allowance. Raw installed disk capacity will be higher with redundancy.
- A separate backup must cover the entire retained dataset. Mirrored disks on one NAS are not an independent copy.
- Prior measured local sources totalled roughly 17 GiB before compression/deduplication, excluding several temporary,
  remote and Langfuse sources. This is a seed estimate, not the eventual full footprint.
- Prior scans found about 0.435 GiB/day of dated surviving logs and 0.137 GiB/day of surviving media by modification
  date. Missing timestamps, deleted/replaced artifacts and other sources make those incomplete. The earlier **1–2
  GiB/day physical growth** range, with a 5 GiB/day stress case, is an assumption to replace with rollout measurements.
- The Langfuse data disk was provisioned at 60 GiB, with about 16 GiB used and 39 GiB available. The inspected storage
  VM's main data volume had only about **72 GB available** at the last check; installed MinIO does not supply 10 TB of
  spare hardware by itself. Recheck all figures and any other existing storage before purchasing capacity.

## Cost comparison to complete

Both MinIO and Cloudflare stacks already exist. Compare their **additional** costs, not the cost of installing a new
stack. The owner's latest preference is to investigate expanding existing MinIO because cloud costs at 10 TB are high;
neither a hardware purchase nor a paid storage plan has been chosen.

| Option | Planning comparison for 10,000 billable GB stored throughout a month |
|---|---|
| Existing MinIO | Additional disks/NAS or hosting, redundancy, electricity, maintenance, networking and any software/support licence change; obtain an actual quote and identify reusable capacity |
| R2 Standard | About **$150/month / $1,800/year**, plus billable requests and tax; direct R2 outbound transfer has no egress fee |
| R2 Infrequent Access | About **$100/month / $1,200/year**, plus requests, tax and **$0.01/GB retrieval**; reading all 10,000 GB adds about $100 in retrieval charges; minimum storage duration applies |

R2 rates are the 2026-12-02 comparison snapshot from [official pricing](https://developers.cloudflare.com/r2/pricing/).
Recheck prices, billing units, account-wide free allowances, existing use and any negotiated plan before commitment.
R2 bills actual stored volume; an empty 10 TB future capacity target does not cost the same as 10 TB already occupied.

For self-hosting, calculate `additional hardware cost / expected service life + additional operating costs`, then add
the independent backup to **both** designs. Do not equate an illustrative amortization with a vendor quote or compare
different resilience levels as if they were identical. Confirm the installed MinIO edition and licensing before sizing.

## Proposed implementation

1. **Inventory and cost:** enumerate producers and destructive retention paths; measure source history/growth and usable
   storage; inventory current MinIO/R2 configurations without exposing credentials. Obtain a costed capacity/backup
   proposal outside the full Proxmox pool. Resolve purchase, physical-installation and account decisions before they
   become necessary; read-only investigation can proceed independently.
2. **Capture:** introduce stable session/run/attempt identities, a durable local spool and checkpoints. Register new
   artifacts before the producer reports success. Capture full streams at source, not just existing UI tails or token
   summaries. Backfill surviving history with hashes and a manifest; record irrecoverable gaps.
3. **Storage and access:** prefer reusing MinIO with adequate external backing storage if total cost and maintenance
   are acceptable; retain R2 as a costed alternative. Keep active databases local initially. Store immutable, losslessly
   compressed log segments and original media in S3-compatible storage, with searchable structured observations and
   stable references in Langfuse. Validate installed-version compatibility; storage capacity alone does not add capture.
4. **Cleanup and durability:** gate log trimming/compaction, review-output replacement, temporary/task-log cleanup and
   worktree removal on verified archival receipts. Handle rotation and repeated lines without dropping versions.
   Check per-event ingestion errors and media acknowledgements. Retain originals on failure and stop admitting new
   work before a bounded spool fills; never silently discard accepted records.
5. **Daily archiving and backups:** seal completed log segments, transfer/reconcile objects, verify hashes and create
   versioned incremental/deduplicated backups. Prefer ongoing uploads with durable retries to an overnight-only copy.
   Include databases, raw-event **and** media objects, and protected restore material. Correct backup scheduling and
   reject stale/incomplete snapshots. Daily transfer alone does not guarantee zero data loss; define and prove the
   acknowledgement/recovery guarantees before retiring local originals.
6. **Migration, recovery and rollout:** make a consistent initial copy, coordinate a final delta and switch reviewed
   configuration. Verify new uploads, old references and an isolated restore; retain rollback sources. Monitor lag,
   coverage and capacity, and complete the seven-day evidence window. Ship code through the integration lane.

Do not move live database files or MinIO internals behind the running service's back. A scheduled export is a separate
archive, not a transparent query tier: deleting source traces removes them from normal Langfuse search. Preserve the
metadata/references required to keep old evidence accessible. Any future database cold tier needs its own supported,
version-tested storage policy; it is not the first step while the larger object store is the main capacity consumer.

## Decisions and boundaries

- Confirm whether 10 TB means an immediately occupied dataset or a future capacity ceiling, and whether the same
  storage will also serve VM backups, videos or other lab projects.
- Establish whether suitable external disks/NAS capacity already exists; obtain real expansion and independent-backup
  quotes. Choose a budget and location before any spending or physical work.
- Confirm current software editions, storage compatibility, access controls and acceptable availability. Credentials
  remain private; do not generate or change them as part of this planning brief.
- Default archive retention is indefinite, with capacity alerts and expansion rather than scheduled deletion. Local
  reclamation is considered only after proven preservation and an explicit authorized deletion decision.
- This task records proposed implementation. No collector, migration, purchase, retention change or deletion has been
  performed merely by creating it. Historic figures and quoted rates must be refreshed during execution.

## Implementation work packages

| Work package | State | Exit evidence |
|---|---|---|
| Source inventory, capacity and costed decision | Planned | Registry, dated measurements and storage/backup decision |
| Durable collectors and surviving-history import | Planned | Hash manifests, reconciliation and temporary-state failure tests |
| Langfuse/S3 access and cleanup acknowledgements | Planned | Original-file retrieval and no-loss behavior under rotation/outages |
| Complete backup and isolated recovery | Planned | Restored session/log/image and database/object recovery report |
| Rollout and ongoing proof | Planned | Seven-day reconciliation, operational alerts and updated runbooks |
