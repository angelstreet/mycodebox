# mycodebox logs, screenshots and Langfuse retention

Review date: 2026-12-02. **Assessment and implementation plan; archiving is not implemented by this document.**
The [TASK-71 session archive and storage task](tasks/TASK-71-session-archive-storage.md), created 2026-12-03, consolidates the
latest **10 TB payload** target, existing MinIO versus R2 comparison, execution steps and implementation acceptance.
Its current requirements supersede earlier sizing examples here; the dated measurements remain review evidence.
The requested outcome is to preserve every mycodebox log and original screenshot, with Langfuse as the proposed
primary store and an independent backup on the storage VM, without automatic expiry. Existing history that has
already been deleted cannot be promised back.

## Finding

**Langfuse does not currently keep everything.** The mycodebox project keeps the records sent to it without a configured
expiry, but the integration sends selected usage/evaluation records, not complete transcripts, service logs or screenshot
files. The live project contains **zero media records**. A complete capture and durable storage path is required.

**Follow-up, 2026-12-02: make Langfuse the primary store and viewing interface.** Send full logs as immutable attachments
and structured observations, and upload original screenshots into Langfuse's object storage. Keep an independent
backup on the storage VM. This is feasible; the existing usage-only integration is the limitation. Extending the disk
alone does not close the capture or backup gaps. The dedicated archive layout below remains an alternative to storing
the original artifacts through Langfuse, not a required second primary store.

**Storage constraint, 2026-12-02:** the owner reports no spare capacity on the Proxmox node. The recommended deployment
is therefore **external network object storage**, with Langfuse's active databases local and an independent backup.
The earlier 1 TiB local-data-disk recommendation below is a capacity benchmark, not the current rollout choice.

## Evidence and how long data is kept today

Read-only checks on the live application, Langfuse host and storage VM were made around 06:30–06:40 UTC. Counts and
sizes below are snapshots, not monitoring promises. Only aggregate findings are recorded here; no credentials,
infrastructure addresses, project-private text or captured session output belongs in this public repository.

| Data | Current storage / evidence | Retention and gap |
|---|---|---|
| Langfuse mycodebox events | Installed web version **3.225.11**; project `codebox-usage`; PostgreSQL `projects.retention_days` is NULL; no TTL in the ClickHouse traces, observations or scores table definitions | No configured automatic expiry for this project. A nightly custom retention service targets a different project only. This is not a guarantee against deletion, disk failure or missed ingestion |
| Langfuse raw ingestion objects | Event and media uploads share the configured object-storage bucket. Read-only lifecycle export has 30-day rules scoped to another project's event prefix | No lifecycle rule found for mycodebox's event prefix. Raw objects are **omitted from backup** |
| Langfuse screenshots / media | PostgreSQL media count for the mycodebox project: **0** | Screenshot bytes are not archived through this integration |
| Langfuse database backups | Live `/opt/langfuse/bin/langfuse_backup.sh`: PostgreSQL dump, individual ClickHouse MergeTree table exports, private compose/config archive. Storage-side pull script keeps **7 daily directories** | Seven recovery points, not seven-day event retention. Object storage is excluded; table-by-table live exports are not proven to be one consistent restore point |
| Backup freshness | Source completion marker: 2026-12-02 02:20 UTC. Storage's directory dated 2026-12-02 contains a marker from **2026-12-01 02:20 UTC** | Pull cron runs at 02:50 in Europe/Zurich, before the source's 02:20 UTC job. `TZ=UTC` in the command sets the command's timezone, not cron scheduling. The successful copy is one snapshot behind |
| CLI transcripts | Claude `~/.claude/projects/`, Codex `~/.codex/sessions/` and `~/.codex/archived_sessions/`, MiniMax `~/.minimax/v2/sessions/`, OpenCode data | Local originals, outside Langfuse. No complete cross-provider archive was demonstrated; do not assume agent CLI homes have permanent retention |
| Usage ledger | `$GHOSTY_STATE_DIR/usage-ledger.jsonl`; [ingester](../usage/ingest.js) | Older rows are retained, but repeated IDs are compacted to their selected record. The default **14 days** is the ingestion/backfill/summary window, not a Langfuse retention limit |
| Manager / operational logs | `$GHOSTY_STATE_DIR`; [cleanup policy](../scripts/disk-cleanup-policy.json) | Listed logs lose their head above size caps: stalls 64 MiB → 16 MiB; six other named logs 20 MiB → 5 MiB. No archive acknowledgement is required |
| Upload diagnostic log | `$GHOSTY_STATE_DIR/uploads.jsonl`; [writer](../upload-log.js) | Above 256 KiB, rewritten to the latest 400 lines; older events disappear |
| Integration history | `$GHOSTY_STATE_DIR/integration/requests.jsonl`; [compaction](../integration-log.js) | Rewritten to latest request state when compaction thresholds are met; one `.prev` copy is replaced at the next compaction. Final state is preserved, every intermediate version is not |
| UI review evidence | `$GHOSTY_STATE_DIR/integration/ui-review/`; [review runner](../ui-review-lane.js) | `reviewNow` removes an existing request/mode output directory before recreating it; a repeated review can replace previous screenshots. Reviewer source exports are separately disposable |
| Attachments | `~/.ghosty/uploads/`; [persistent-data map](MAP.md#persistent-data-and-boundaries) | Outside the state directory; backing up only the state directory misses these originals |
| Health reports | `$GHOSTY_STATE_DIR/health-reports/`; [health watcher](../scripts/health-watch.js) | Markdown reports older than **7 days** are deleted |
| Temporary evidence / command logs | `/tmp`, worktree output, `~/.minimax/background-tasks/`; [cleanup rules](DISK-CLEANUP.md) | Daily policy can remove unused temporary files after 48 h and MiniMax background-task folders after 30 days. Health cleanup also removes eligible stale test folders; worktree cleanup can remove ignored build/output directories |
| Service stdout/stderr | systemd journal; measured journal footprint about 319 MiB | Local rotating journal, not a permanent archive. No explicit retention/size override was found in the inspected configuration files; effective defaults, rate limiting, drop counts and forwarding still need rollout validation |

The application and usage services were active. The live cleanup switch was true, but the named daily/hourly cleanup
timers were not installed in the inspected system/user managers. That does **not** disable inline truncation, health
cleanup, manual cleanup or other schedulers, and is not evidence that old logs are safe.

Live ClickHouse `FINAL` aggregates for mycodebox: **7,310 traces**, **459,124 observations**, **2,369 scores**. Earliest
trace/observation: 2026-09-17; earliest score: 2026-10-04. These prove that records older than 14 days exist; they do not
prove that every original event was captured. Counts came from separate queries while ingestion continued.

### What the current integration sends

[usage/ingest.js](../usage/ingest.js) extracts assistant token usage, model, attribution and cost into deterministic
generation IDs. Ordinary Claude parsing discards non-assistant entries and does not copy the full prompt, answer,
tool output or embedded image. Other providers similarly contribute selected usage records. Manager calls and the
[evaluation sync](../usage/lfeval.js) can additionally send selected input, output, labels and closing text.

The integration uses the REST ingestion API; it has no screenshot upload path. It also logs per-event rejection errors
without throwing in `postBatch`, so a successful HTTP response is not proof every batch item landed. Archive capture
must be independent of Langfuse availability and must verify individual acknowledgements if Langfuse replay is added.

### Official Langfuse behavior

- Self-hosted event data is retained indefinitely by default unless a retention policy is configured. Retention is per
  project; the managed retention feature is Enterprise Edition on self-hosted installations.
  [Data retention](https://langfuse.com/docs/administration/data-retention).
- Image and other media support exists, but files must be uploaded or explicitly referenced. An external image URL is
  rendered from its source; it does not create an independent copy. A media-capable product does not imply the current
  mycodebox integration uploads screenshots.
  [Multi-modality](https://langfuse.com/docs/observability/features/multi-modality).
- A self-hosted backup strategy must cover ClickHouse, PostgreSQL and blob storage. The current guide is marked v4:
  apply its component-level guidance, but use restore procedures verified for the installed v3.225.11 deployment.
  [Backup strategies](https://langfuse.com/self-hosting/configuration/backups).

## Langfuse-primary design and disk extension

### Measured VM capacity

Read-only `lsblk`, `df`, filesystem usage and ClickHouse system-table checks around 08:04–08:10 UTC:

| Volume | Provisioned disk | Filesystem capacity | Used | Available |
|---|---:|---:|---:|---:|
| Langfuse system disk | 32 GiB | 31.3 GiB | 1.6 GiB | 28.4 GiB |
| Langfuse data disk, mounted at `/var/lib/docker` | **60 GiB** | **58.8 GiB** | **16.3 GiB** | **39.4 GiB** |

Available space excludes the filesystem's reserve, which is why used plus available is less than total. All four
persistent service volumes (ClickHouse, PostgreSQL, MinIO and Redis), Docker files and the local backup snapshot are
on the data disk. Extend **that disk**, rather than assuming free system-disk space already belongs to Langfuse data.
The data disk is shared by all Langfuse projects; the numbers are not mycodebox-only usage.

Read-only allocated-size measurements of the persistent service volumes:

| Component | Current physical space |
|---|---:|
| MinIO object storage | **12.0 GiB** |
| ClickHouse data directory | 446 MiB |
| PostgreSQL data directory | 82 MiB |
| Redis data directory | Less than 1 MiB |

These are component sizes inside the 16.3 GiB total, not additional usage. Container images/layers, backup files and
other Docker storage account for the remainder. Object-storage allocation currently dominates the footprint.

Active ClickHouse table parts across the deployment occupy roughly 0.4 GiB at this check: observations about 133 MiB,
blob-object metadata about 179 MiB, traces about 32 MiB, query logs about 54 MiB and smaller tables. This is not the
whole VM footprint: object storage, other database files, container images/logs and filesystem allocation matter too.
The local database/config backup snapshot is about 169 MiB of logical file content and still excludes object storage.

### Why not send everything now?

There is no architectural prohibition. Langfuse's media API accepts original images and log-file attachments, linked
to a trace or observation. The work is to replace usage-only capture with the following reliable collection path:

1. Link each session, command, UI review attempt and artifact to its own stable identity. Collect full messages,
   command stdout/stderr, application logs and every registered output file before existing cleanup can discard them.
2. Keep searchable structured events in Langfuse. Upload full raw logs as losslessly compressed immutable segments,
   with byte ranges, sequence, timestamps and hashes, plus original screenshots as media. Do not copy an entire growing
   transcript on every poll or create one tiny object for every log line; batch sealed log segments, initially around
   1–8 MiB before compression. Preserve ordering, including repeated identical lines.
3. Use a durable local spool, per-event ingestion error checks, media upload verification and retries. Producer success
   and source retirement follow the durability contract below; a local queue alone is not protection from host loss.
4. Keep mycodebox's project retention unlimited. Preserve raw event and media objects too; use explicit upload APIs,
   rather than a URL pointing at an original that will later disappear. Confirm the flow against installed v3.225.11.
5. Back up PostgreSQL, ClickHouse, object storage and protected restore configuration to the storage VM, then prove a
   full isolated restore. Langfuse is the primary store; a copy on the same VM is not an independent backup.

Logs stored as attachments preserve complete bytes; their full text is not automatically a general-purpose indexed
log-search service. Define which operational fields must be searchable and index those as observations/metadata.
Preserve the complete original alongside the index. The official [media API flow](https://langfuse.com/docs/observability/features/multi-modality#api)
documents upload, media identity and linking; no new media has been uploaded during this review.

### Measured input volume and sizing assumptions

For the seven complete days **2026-11-25 through 2026-12-01**, a read-only scan of surviving recently modified JSONL
files attributed **3.04 GiB** to dated Claude, Codex and application-state records: **0.435 GiB/day**, peak **0.823
GiB/day**. The scan used the first recognized ISO date field (`timestamp`, `ts`, `created_at`, `t` or `at`) per record;
this is an estimate, not a complete event-time ledger. Records without a recognized date included roughly 1.2 GB of
scanned Claude/state content and 104 MB of MiniMax content, so they cannot be silently counted as zero activity.

Surviving review images/recordings/archives and uploads with modification dates in that period total **0.96 GiB**, or
**0.137 GiB/day**, with a peak of **0.457 GiB/day**. Modification time is only a surviving-file proxy: deleted/replaced
images, temporary/worktree output, remote machines, database growth and journal streams are not fully represented.

Use **1–2 GiB/day of additional physical Langfuse disk use** as an initial planning range and **5 GiB/day** as a stress
case. These are assumptions, not measured post-extension ingestion rates. They allow for missing streams, raw-event
copies, indexed records and object/filesystem overhead; compression and batching can reduce usage. Measure actual
physical growth after full capture starts, including the other projects, then replace these assumptions.

### Capacity benchmark if local expansion is available

For comparison, a fully local layout would start with **a 1 TiB data disk, 964 GiB above the current 60 GiB**. This is a
capacity benchmark, not the rollout choice under the node constraint or a promise to retain growing data forever.
Keep **25% unfilled** for ClickHouse merges, backfills and spikes;
budget **50 GiB initially occupied** for current data plus the first full-capture backfill. The latter is a planning
allowance based on the approximately 17 GiB local source inventory, not a measured import result.

| Data-disk target | Increase from 60 GiB | Runway at 1 GiB/day | At 2 GiB/day | At 5 GiB/day |
|---|---:|---:|---:|---:|
| 500 GiB | +440 GiB | 325 days | 162 days | 65 days |
| **1 TiB (1,024 GiB)** | **+964 GiB** | **718 days** | **359 days** | **144 days** |
| 2 TiB (2,048 GiB) | +1,988 GiB | 1,486 days | 743 days | 297 days |

Runway is `(target × 0.75 − 50 GiB) / total daily physical growth`. Thus 1 TiB gives approximately **12–24 months** at
the planning range; frequent large recordings could shorten this substantially. This table is a disk-only model, not
a performance guarantee. Size worker throughput and query resources from the real ingestion workload too.

For the independent backup, reserve space for at least **one full retained copy plus version/change overhead**. A
practical planning allowance alongside a 1 TiB primary target is **1–1.5 TiB of dedicated backup capacity**, with
deduplicated/incremental snapshots; measure compressibility and change rate before treating it as sufficient. The
storage VM follow-up check found only about 67.7 GiB available, so it cannot accommodate that target without extension or
another backup destination. Keeping the current seven full daily copies could approach seven times the dataset;
do not apply the 1–1.5 TiB estimate to that unchanged backup method.

Before a resize, check actual hypervisor/storage-pool free capacity and thin-provisioning headroom; guest free space
does not prove backing capacity exists. No VM disk, filesystem, money, retention rule or capture behavior has been
changed by this assessment. Long-term retention needs growth alerts and later extensions, not automatic deletion.

## Recommended network-storage layout

The owner reports that the Proxmox node cannot supply the proposed local extension; the hypervisor pool has not been
independently audited here. A new NAS/object-storage service must have **real capacity outside that full pool**.
Another VM or virtual disk backed by the same exhausted pool does not add space or a separate failure domain.

| Location | Data | Handling |
|---|---|---|
| Existing Langfuse VM | PostgreSQL, ClickHouse indexes/observations, Redis and a bounded persistent upload spool | Keep active databases on reliable local storage initially; monitor their growth and merge headroom |
| External S3-compatible service on a NAS/separate storage host, or a managed object-storage service | Langfuse raw events, original screenshots and immutable full-log attachments | Make this the configured primary event/media storage; preserve object identities so old references remain resolvable |
| A separate backup destination/failure domain | Versioned database backups, complete event/media objects, manifests and protected recovery configuration | Incremental/deduplicated backups, deletion isolation and tested recovery; the only NAS copy is primary storage, not its own backup |

Langfuse supports configurable S3-compatible storage, including MinIO and SeaweedFS. The installed v3.225.11 web and
worker containers were read-only checked: event/media endpoint and bucket settings are already configured. Confirm
migration behavior against that version; current official documentation is marked v4. Browser media uploads and
downloads must also reach the private storage endpoint with the required TLS/CORS/presigned-URL configuration.
[Blob storage configuration](https://langfuse.com/self-hosting/deployment/infrastructure/blobstorage).

This changes where Langfuse stores large files; they can remain accessible through its normal media references.
The earlier measurement found about 12 GiB of object storage versus less than 1 GiB of active database directories,
so moving object storage is the first useful target. It does not bound future database growth or replace full capture.

### Daily cold-data handling

Use a scheduled job to seal completed log segments, reconcile new/changed objects, verify checksums and create the
independent backup. Prefer uploading large original files directly to the network primary store from the start,
with a durable local retry queue, rather than relying on one overnight copy as the only protection. If uploads fail,
retain originals and alert; stop admitting new work before the spool exhausts local space instead of dropping data.

There are two distinct outcomes:

- **Remote primary objects:** Langfuse continues to serve old screenshots/log attachments from the configured remote
  object store. Preserve references, and keep the required trace/media metadata. Remote storage must be available
  for those reads; do not transition these objects to a restore-required archive class if immediate access is needed.
- **Exported archive:** periodic JSONL/Parquet exports preserve selected records outside Langfuse. Deleting their
  source traces removes them from ordinary Langfuse queries; an export is not a transparent cold-query tier. Export
  manifests/media references do not substitute for copying the actual image and attachment objects. The current
  [scheduled export documentation](https://langfuse.com/docs/api-and-data-platform/features/export-to-blob-storage)
  describes daily and more frequent schedules; verify availability and fields on installed v3 before relying on it.

Do not implement daily offloading by moving files out of ClickHouse/PostgreSQL data directories, or by deleting local
MinIO files after an rsync without changing and testing the serving/storage configuration. Keep database table parts
managed by the database. If their growth later requires a queryable remote tier, assess and test a version-compatible
[ClickHouse storage policy](https://clickhouse.com/docs/reference/engines/table-engines/mergetree-family/mergetree),
including local metadata/cache, performance and restore behavior. It is not a required first migration step.

### Initial network capacity and migration proof

Use **1 TiB usable external primary capacity as the initial baseline; 2 TiB gives more growth room**. This is usable
space after redundancy, not the sum of drive labels. Keep the 25% headroom and 1–2 GiB/day planning assumptions above;
calculate capacity separately for backups and unrelated workloads sharing the NAS. Network throughput, latency,
reliability and independent backing capacity must be measured before choosing hardware or a paid provider.

Migration sequence: prepare the external service and access controls; back up the current stack; make a consistent
initial object copy; coordinate writers for a final delta; verify keys, sizes and checksums; switch the reviewed
application configuration; test new uploads, old screenshots and a database/object restore; retain the local source
for rollback. Only consider reclaiming local source space after those checks and an explicit authorized deletion
decision. A successful copy alone does not release Proxmox allocation: any later reclamation also needs guest/pool
discard or virtual-disk handling verified for the actual storage backend. No move, deletion, purchase, credential
creation or service change is performed by this plan.

## Proposed preservation contract

**Archive retention: indefinite; no scheduled expiry and no automatic propagation of source deletions.** Local working
copies may remain bounded only after an archive receipt proves the exact data is safe and the deletion is authorized.
No existing data, lifecycle policy, job or credential is changed by this assessment.

If the dedicated archive alternative is chosen, use this layout. With Langfuse-primary, implement the same identity,
hash, version and acknowledgement guarantees using Langfuse observations/media and the independent backup catalog.

```text
/data/codebox-archive/mycodebox/
  objects/sha256/<prefix>/<hash>          original file bytes, immutable
  logs/<source-id>/<date>/<segment>       lossless compressed sealed log segments
  manifests/<date>/<batch-id>.json        paths, hashes, byte ranges, times, relationships
  catalogs/                              source registry, journal cursors, restore index
  snapshots/<date>/                      versioned state and consistent database backups
  langfuse/<snapshot-id>/                 databases, event/media objects, private restore material
  health/                                archive receipts, lag, failures and reconciliation
```

These are proposed directories, not claims that they already exist. Directory access is private; raw records can
contain sensitive content. Exclude credentials/config homes from general log collection. The small set of secrets
needed to restore Langfuse belongs in an encrypted, separately access-controlled recovery bundle, never in the log
catalog or Git. Reuse existing authorized credentials without displaying or copying them into documentation.

### Capture coverage

Maintain a versioned **source registry**: logical source ID, owning host role, source paths, collector type, retention
behavior, expected heartbeat, checkpoint and evidence status. Initial entries must cover:

1. All application state logs/ledgers, manager events/actions/asks/reviews, reporter records, session history, bug and
   lease records, usage, deployment and integration request/test/build logs, V2 events when enabled. Enumerate existing
   state files and code writers; alert on previously unknown log/data files rather than silently excluding them.
2. Complete CLI conversation/tool records and command-task output for every enabled provider, including subagents,
   archived sessions and configured alternate roots. Preserve provider databases with supported consistent SQLite
   backups, not a plain copy of a live database that ignores WAL contents. Do not copy entire credential-bearing homes.
3. Original uploads and all screenshot/image/video/trace/report output: UI reviews, headless verification, temporary
   results, and output currently placed in worktrees. Keep original bytes; thumbnails and resized copies are additional
   derivatives. Include failed, retried and cancelled attempts with distinct attempt IDs.
4. Journal entries for the application, usage tailer, manager/helper jobs, archiver and Langfuse containers/services,
   using persistent cursors and boot IDs. Capture full streams at their source where existing code keeps only tails.
   Browser-side diagnostics need an explicit reliable collector; events never delivered by a disconnected client
   cannot be recovered from server logs.
5. Langfuse PostgreSQL, ClickHouse, object-storage event **and** media prefixes, deployment configuration and versioned
   restore instructions. Preserve old object versions if enabled; do not treat a live bucket mirror as a backup.
6. Mac, remote and cloud agent evidence via authenticated export from the machine that owns it. A remote stop report
   alone is not the remote transcript or screenshot. A source without a reachable export remains visibly uncovered.

Filesystem discovery is a safety net, not a lossless collection strategy. A periodic scan cannot recover a file created
and deleted between scans. Send new artifacts through a durable registration path before their producer reports
completion; wrap unmanaged commands so stdout, stderr and output artifacts go into a managed spool from creation.
Record gaps for existing unwrapped sources; do not silently label them fully covered.

### Durability, acknowledgement and cleanup

- Keep the running application's working state local. Use a private, fsynced local write-ahead spool with durable
  checkpoints; independently retry transfer to storage. A storage outage must not make live state an unreliable
  network mount, and a pending transfer must survive collector/application restarts.
- Seal log segments by inode/generation and byte range; handle rename, rotation and truncation without deduplicating
  away real repeated lines. Journal checkpoints advance only after durable acknowledgement. Preserve changing JSON
  state as versions and record deletions as metadata rather than deleting archive objects.
- Upload to a temporary destination, validate length and SHA-256, durably finalize the object and manifest, then issue
  an acknowledgement. Verify the second independent copy before retiring a local original. A zero-byte file or an
  rsync exit code alone is not proof of a complete backup.
- Make upload-log trimming, request/usage compaction, UI review directory replacement, health report removal,
  temporary-file cleanup, task-log cleanup and worktree removal consult the archive receipt. Archive the complete
  pre-change content first. On missing/failed acknowledgement retain the source and alert; do not bypass the gate
  under disk pressure. Preserve original attempts with unique directories, not repeated paths.
- A collector running every minute offers a **target of at most one minute of unreplicated data**, not zero possible
  data loss. For strict preservation of every accepted event/artifact through a source-host failure, producer success
  must wait for durable remote acknowledgement and the chosen independent-copy guarantee. If it cannot be saved,
  report failure or stop admitting new work before the spool fills; never silently drop it.
- Detect journal rate limiting, missing cursors, watcher overflow, unsupported sources, ingest rejection, permission
  failures and disappearing source files. Surface a durable gap record; report the coverage start time per source.

## Implementation order and acceptance

| Step | Work | Pass evidence before proceeding |
|---|---|---|
| 1 — Inventory and protect | Register sources, classify secrets, measure logical/physical sizes and daily growth; preserve existing originals before enabling cleanup changes | Coverage table with source owner/collector, retained-history start, exclusions and missing sources; explicit source-to-archive mapping |
| 2 — Correct Langfuse recovery | Schedule the pull using a verified UTC scheduler after a successful source completion; verify marker age and snapshot identity; include event/media object storage; use version-compatible coordinated database snapshots or a proven replay protocol | Storage contains the new source marker, database artifacts and object manifests for the same recovery set; stale/incomplete copies fail and alert rather than count as success |
| 3 — Seed the primary store | Add the spool and lossless collectors, register original media/log attachments and structured observations in Langfuse, preserve hashes/manifests and backfill everything still available | Every inventoried surviving source has a matching byte count/hash or a recorded reason it cannot be read; source files are preserved |
| 4 — Capture before cleanup | Integrate producer registration and acknowledgement gates at every destructive rewrite/cleanup boundary; capture full command and artifact output | Temporary-state tests cover rotation during writes, truncation, reused paths, duplicate names, large files, partial upload, disconnect, restart, permission error and storage-full conditions; no premature source retirement |
| 5 — Independent copy and recovery | Replicate to a different host/storage failure domain with deletion isolation; protect the recovery bundle | Restore an older transcript, original screenshot, operational log segment and entire Langfuse recovery set to an isolated environment; compare hashes, rows/media and relations; verify no jobs target live services |
| 6 — Prove ongoing coverage | Reconcile inventory daily, monitor transfer lag and capacity, exercise recurring recovery drills | Seven consecutive days with no unexplained missing registered artifacts or log byte ranges, no stale source heartbeat, and a successful recovery report |

Use the integration lane for code and deployment changes. Tests use synthetic records and temporary state; never
truncate a live log or delete a live artifact to test an acknowledgement gate. This plan has no UI change.

## Storage-VM alternative and retention decisions

The first storage data-filesystem check measured **336.4 GiB total, 266.3 GiB used, 68.5 GiB available**; the follow-up
found **267.1 GiB used and 67.7 GiB available** on the same filesystem. It is already around
79% used. Maintaining 20% free leaves effectively no comfortable budget for a new permanent archive. Do not count the
entire free space as safely usable, and do not mistake the storage VM's small root filesystem for its data disk.

Measured local source footprint: state about **7.7 GiB**, Claude transcripts **5.9 GiB**, Codex current/archived transcripts
**0.05 GiB**, MiniMax sessions/background tasks **0.67 GiB**, MiniMax SQLite directory **2.5 GiB**, uploads **0.15 GiB**,
and OpenCode directory **0.02 GiB**: roughly **17 GiB before deduplication/compression**, excluding temporary/worktree
evidence, journal, Langfuse data and independent backup copies. UI review evidence is about **1.14 GiB within state**,
not an additional item. Whole-directory measurements include files that the eventual collector must classify/exclude.

Measure growth for seven days before buying or assigning capacity:

`required capacity = existing retained data + initial archive + (measured daily growth × planning days) + backup/version overhead + free-space reserve`

For illustration only, 1 GiB/day adds 365 GiB/year; 5 GiB/day adds about 1.8 TiB/year, before the independent copy.
Indefinite retention requires continuing capacity expansion. Configure early warnings from projected days remaining
and 75/85/90% use, including inode/object-count pressure; never solve exhaustion by expiring the permanent archive.

The requested default is to keep raw logs and original screenshots indefinitely. Budget approval is needed only if
additional storage must be purchased or allocated at cost; selecting a different retention period or deleting retained
data also requires an explicit owner decision. No purchase, new credential or deletion is part of this review.

## Assessment boundary

The review verifies the current loss paths and produces the extension plan. It does not certify complete historical
capture, all possible external output locations, an existing offsite backup, or a working restore. Those are explicit
rollout acceptance checks above. The seven-day backup listing and successful source job are not a restore test.

Related: [storage audit](CODEBOX-STORAGE.md), [cleanup policy](DISK-CLEANUP.md), [usage and Langfuse](REFERENCE.md#usage-langfuse).
