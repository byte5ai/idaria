# 0410 — A default-agent confirmation binds its entry; the broad-reach lock stays per process

## Status

Accepted

- **Date:** 2026-12-07
- **Deciders:** Marcel Wege (owner), kernel maintainers
- **Supersedes:** — (extends [ADR-0388](0388-a-broad-reach-confirmation-never-covers-a-check-the-operator-has-not-seen.md) and [ADR-0401](0401-broad-reach-checks-run-serialised-and-bind-what-each-system-is-reached-for.md))

## Context and Problem Statement

[ADR-0388](0388-a-broad-reach-confirmation-never-covers-a-check-the-operator-has-not-seen.md)
ties a broad-reach confirmation to the checks the operator was shown, through a digest
(`confirmToken`), and [ADR-0401](0401-broad-reach-checks-run-serialised-and-bind-what-each-system-is-reached-for.md)
(`brc2:`) made the digest bind read and write per system. Two follow-ups of #2459 remain.

For `PUT /api/v1/operator/default-agents` the `default_agent` check bound the change, the agent
and its reach, but not the entry the agent becomes the default of (principal and channel type).
A refusal shown for one entry could be sent back with another entry of the same agent and pass
(#2513). No rights are gained, since agent and reach are the same, but the operator confirmed
one entry and another was written; the 409 did not name the entry either.

ADR-0401 item 2 serialises gated requests with an in-process lock and names the gap: several
kernel processes on one database each hold their own lock (#2517). Is that gap closed now, and
what does a default-agent confirmation bind?

## Decision Drivers

- A confirmation covers what the operator read (ADR-0388); the entry is part of what is
  confirmed when an agent becomes a default agent.
- Existing clients keep working: they read `change`, `slug`, `reach`, and confirm with the
  flag alone or with the token they got.
- The token stays a pure digest of the refusal: no state, no secret (ADR-0388).
- One kernel serves one instance today; the hosted database may sit behind a transaction
  pooler, where session-level advisory locks do not hold.

## Considered Options

For the entry (#2513):

- **A — Bind the entry in the check and the token (`brc3:`)**
- **B — Leave the token as it is; name the entry in the prose only**

For the lock (#2517):

- **C — Accept the per-process lock as residual risk until multi-replica is planned**
- **D — One transaction over check, write and audit with `pg_advisory_xact_lock`**
- **E — Refuse to start a second kernel process on the same database**

## Decision Outcome

Chosen options: **A** and **C**.

1. **The `default_agent` check names its entry.** The check carries
   `target: { principal, channel_type }` (`null` = everyone / every channel), flat on the
   refusal body like every field of the first check and inside `changes`; the message names
   the entry. Other checks carry no `target`.
2. **The token binds the entry (`brc3:`).** Per check the digest holds, next to what ADR-0401
   item 1 lists, the `target` (principal and channel type) or `null`. The prefix changes with
   the content, as ADR-0388 provides: a `brc2:` token is answered with a fresh refusal and
   `staleConfirmation: true`. A confirmation shown for one entry and sent with another is
   refused the same way, with the other entry named.
3. **The audit names the entry.** `agent.broad_reach_default` carries `target` in `after`.
4. **The operator UI shows the entry** in the confirmation dialog (follow-up in
   `byte5ai/idaria-admin`; the kernel field is additive, so older UIs keep working).
5. **The broad-reach lock stays per process (owner decision, 2026-12-07).** Check and write
   of gated requests stay serialised by `withBroadReachLock` inside one kernel process
   (ADR-0401 item 2). That is accepted as long as one instance runs one kernel process. The
   database-wide serialisation (option D, or a successor) is decided in the ADR that allows
   several kernel processes on one database, and is a precondition of that ADR. Until then
   #2517 stays open as the tracking issue.

### Consequences

- 🟢 **Good:** A default-agent confirmation that sends its token back passes only for the entry
  it was shown for. A client that confirms with the flag alone stays as ADR-0388 item 6 describes.
- 🟢 **Good:** The operator reads which entry a confirmation is for, in the 409 and in the audit.
- 🟢 **Good:** No change to the gated routes' structure, the registry reload or the audit
  order for the lock; no new state.
- 🔴 **Bad:** A client that kept a `brc2:` refusal across the update sees one more refusal.
- 🔴 **Bad (accepted):** With two kernel processes on one database, two concurrent gated
  requests on different processes can each pass their check against the state before the
  other's write (ADR-0401). A deployment with several kernel processes is not supported until
  the ADR named in item 5 exists.
- ⚪ **Neutral:** Operator UI follow-up: show `target` in the confirmation dialog.

## Pros and Cons of the Options

### A — Bind the entry in the check and the token

- 🟢 Closes the gap in the place that decides; one additive field each way.
- 🔴 One more refusal for clients that hold a `brc2:` token.

### B — Name the entry in the prose only

- 🟢 No token change.
- 🔴 The prose is not bound; the confirmation still passes for another entry.

### C — Accept the per-process lock until multi-replica

- 🟢 No change for a risk that needs two kernel processes serving gated requests on one
  database at the same time; a supported deployment runs one, apart from the hand-over of an
  update.
- 🔴 The gap returns the day several processes run; the multi-replica ADR has to close it first.

### D — One transaction with `pg_advisory_xact_lock`

- 🟢 Holds across processes and behind a transaction pooler.
- 🔴 The routes, the registry reload and the audit do not run in one transaction today; every
  gated route would change, for a deployment that does not exist yet.

### E — Refuse a second kernel process on the same database

- 🟢 Makes the assumption explicit.
- 🔴 An update (ADR-0156) hands over from the old kernel container to the new one; if the two
  overlap, a refusal at start could break the update. Whether they overlap was not checked for
  this decision.

## More Information

- #2513 (entry binding), #2517 (per-process lock), #2459 (the review both come from).
- [ADR-0388](0388-a-broad-reach-confirmation-never-covers-a-check-the-operator-has-not-seen.md),
  [ADR-0401](0401-broad-reach-checks-run-serialised-and-bind-what-each-system-is-reached-for.md),
  [ADR-0366](0366-the-instance-default-agent-holds-only-the-base-modules.md),
  [ADR-0156](0156-operator-triggered-self-update-through-an-isolated-updater.md).
- Code: `middleware/src/agents/broadReachGate.ts` (`confirmTokenOf`, `broadReachCheck`),
  `middleware/src/routes/managementLayer.ts` (default-agent `PUT`),
  `middleware/src/agents/broadReachLock.ts`.
- Tests: `middleware/test/defaultAgentBroadReach.test.ts`.
