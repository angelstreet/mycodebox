# GOAL-02 — Autonomy by default

**Status:** done
**Arbitrator:** the owner

Sessions do not stop for routine confirmations. Merge, push, deploy and "the recommended option" are decided by the manager with an evaluation and recorded; the owner corrects afterwards. The owner's words (2026-10-14, in the [goals index](README.md)): the same questions — yes merge, yes push, yes deploy, yes do the recommended one — and a correction that can come at the end, because waiting stops development.

## End state (success criteria)

- Sessions do not stop for routine confirmations.
- Merge, push, deploy and "the recommended option" are decided by the manager with an evaluation and recorded.
- The owner corrects afterwards.
- Waiting for the owner is the exception, reserved for the remaining hard floors.

## Exists today / Gap

- **Exists:**

  | Part | Status |
  |---|---|
  | Merge decisions (clean merge, tests green, no sensitive files, Jev or reasoning; journaled, feed notice) | Shipped in round 7 ([REFERENCE](../REFERENCE.md#merge-decisions-and-mixed-questions-owner-2026-10-14)) |
  | Information parts of mixed questions answered, only the rest escalated | Shipped in round 7 |
  | Push and deploy decisions (deploy through the deploy queue, leases free, tests green, no migration, one-line rollback) | Round 8 ([REFERENCE](../REFERENCE.md#autonomy-by-default-push-deploy-and-recommended-options-owner-2026-10-14)) |
  | "Do the recommended option" on by default | Round 8 |
  | "Correct at the end": the "Decided for you" list and daily digest with revert / correct | Round 8 |
  | Stops from the owner's Mac reach the manager (Stop hook; the answer goes back while the hook waits) | Round 9 ([MAC-HOOK](../MAC-HOOK.md)), installed by the owner side |
  | The manager reads the approved action, takes safe unmarked first options, answers what it can check, wakes sessions when their own job ends | Round 9 |
  | One central lease service: no waiting on leases that do not apply, never asking about a lease | Round 10 ([LEASES-CENTRAL](../v2/LEASES-CENTRAL.md)), switched over by the owner side |

  Decision record: [OWNER_DECISIONS §14 and §15](../tasks/v2/OWNER_DECISIONS.md).

- **Gap:** none stated. The hard floors below stay with the owner by design.

## Guardrails

- Waiting for the owner is the exception, reserved for the remaining hard floors: deletions of data, credentials and secrets, money, customers, sudoers and units on hosts, production database migrations, plus force-push / history rewrites, tag pushes and publishing.
- The full list is in [REFERENCE](../REFERENCE.md#autonomy-by-default-push-deploy-and-recommended-options-owner-2026-10-14).

## Arbitration gates

- Deletions of data, credentials and secrets, money, customers, sudoers and units on hosts, and production database migrations.
- Force-push / history rewrites, tag pushes and publishing.

## Active tasks

- none yet.

## Log

- 2026-10-14 — Owner's words, and the decision record in [OWNER_DECISIONS §14 and §15](../tasks/v2/OWNER_DECISIONS.md).
