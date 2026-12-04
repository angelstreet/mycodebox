# GOAL-01 — The owner never answers about leases or deployments

**Status:** done
**Arbitrator:** the owner

First goal, 2026-10-18. The owner never answers about leases or deployments. Agents are orchestrated to claim, hold, queue and release leases, and to push and deploy, so that other agents can work. A blocked agent waits in the queue, or the orchestrator asks the holder to release or narrow its lease. The owner is never asked.

## End state (success criteria)

- The owner never answers about leases or deployments.
- Agents claim, hold, queue and release leases, and push and deploy, so that other agents can work.
- A blocked agent waits in the queue, or the orchestrator asks the holder to release or narrow its lease.
- The owner is never asked.

## Exists today / Gap

- **Exists:** A deploy waiting on a lease is queued and runs when the lease is released. A holder that keeps a lease longer or broader than its purpose is asked by the manager to release or narrow it. Leases expire and are reclaimed on their own. No lease or deploy question reaches the owner (a session's lease or deploy "needs-owner" is a manager item). Status: [V2_PROGRESS](../../V2_PROGRESS.md) Round 12.
- **Gap:** none stated.

## Guardrails

- No lease or deploy question reaches the owner.
- A session's lease or deploy "needs-owner" is a manager item.

## Arbitration gates

- none yet. A lease or a deploy is not an owner question.

## Active tasks

- none yet.

## Log

- Round 12 — status recorded in [V2_PROGRESS](../../V2_PROGRESS.md).
- 2026-10-18 — Stated as the first goal.
