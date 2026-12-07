# 0401 — Broad-reach checks run serialised and bind what each system is reached for

## Status

Proposed

- **Date:** 2026-12-07
- **Deciders:** Marcel Wege (owner), kernel maintainers
- **Supersedes:** — (extends [ADR-0388](0388-a-broad-reach-confirmation-never-covers-a-check-the-operator-has-not-seen.md) and [ADR-0366](0366-the-instance-default-agent-holds-only-the-base-modules.md))

## Context and Problem Statement

[ADR-0388](0388-a-broad-reach-confirmation-never-covers-a-check-the-operator-has-not-seen.md)
ties a broad-reach confirmation to the checks the operator was shown, through a digest
(`confirmToken`). The re-review of the team checks (#2459) found three gaps. The digest held
only the system keys, while the refusal shows read and write per system: a write tool added on
an already reached system between refusal and confirmation kept the token valid. Check and
write of a request were not one step: two concurrent requests ("add member", "grant on that
member") each passed their check against the state before the other's write, and together
skipped a confirmation. And [ADR-0366](0366-the-instance-default-agent-holds-only-the-base-modules.md)
left open how the reach (#2423) and the checks treat kernel capabilities and the stored but
unused grants of the instance default. What does a check bind, when does it run, and what does
it count?

## Decision Drivers

- A confirmation covers what the operator read, including read and write per system.
- No interleaving of two gated requests may skip a check that their sum needs.
- The reach the operator sees and the reach the runtime builds are the same (ADR-0366).
- A check never asks less than what can become live without a check of its own.

## Considered Options

- **A — Bind read/write and kernel capabilities in the digest; serialise gated requests in process; count stored grants of the instance default in the checks**
- **B — Leave the digest as it is and name the gaps as residual risk**
- **C — Serialise through a database lock**

## Decision Outcome

Chosen option: **A**.

1. **What the token binds (`brc2:`).** Per check: change, agent, lead(s), members, `broad`,
   every system of the reach with whether it is read and/or written, the granted kernel
   capabilities shown, and per exposed team member its grants and every system with read and
   write. The prose and display names stay out. The prefix changes with the content, as
   ADR-0388 provides; a `brc1:` token is answered with a fresh refusal.
2. **Gated routes are serialised.** Every route that runs a broad-reach check runs its handler
   inside one in-process lock (`agents/broadReachLock.ts`, `withBroadReachLock`), from before
   the check until the handler settles, not until the response closes. A new gated route takes
   the same lock. A handler that hangs releases it after 60 s, logged.
3. **Kernel capabilities are reach, not systems.** A granted `kernel:<capability>` row is
   listed in the reach next to the systems (`kernel_capabilities`) and is bound by the token,
   but it is no connected system: it does not count towards "every connected system" and never
   makes a reach broad by itself. Broad stays a statement about the systems outside the
   instance.
4. **The instance default.** Its reach is the base modules (`instance_default: true`, no
   systems); its stored rows are reported as `inactive_grants`. The checks still count those
   stored rows wherever the instance default is a holder (a plugin MCP grant, a team member):
   they become live the moment another agent becomes the instance default, and that move runs
   no check for the outgoing agent. Over-asking there is accepted.

### Consequences

- 🟢 **Good:** A change of access on a reached system, or a capability shown, asks again.
- 🟢 **Good:** Two concurrent gated requests can no longer pass a check their sum needs.
- 🟢 **Good:** Reach view and runtime agree for the instance default.
- 🔴 **Bad:** The lock is per process. Several kernel processes on one database would each hold
  their own; the gap of item 2 stays open there. One kernel serves one instance today, so this
  is accepted. A deployment with several kernels needs a database lock (option C) first.
- 🔴 **Bad:** All gated writes of an instance wait for each other; they are rare operator
  actions.
- 🔴 **Bad:** A client that kept a `brc1:` refusal across an update sees one more refusal.
- ⚪ **Neutral:** Operator UI follow-up in `idaria-admin`: show `kernel_capabilities`, the
  base-only state and `inactive_grants` (#2423).

## Pros and Cons of the Options

### A — Bind, serialise in process, count stored grants

- 🟢 Closes the gaps in code, in the place that decides.
- 🟢 No new state, no schema change; the token stays a pure digest.
- 🔴 In-process only (see Consequences).

### B — Name as residual risk

- 🟢 No code.
- 🔴 A confirmation keeps covering access the operator was not shown; the interleaving stays.

### C — Database lock

- 🟢 Holds across processes.
- 🔴 The instance runs on a transaction pooler where session locks do not hold; a
  transaction-scoped lock would have to span check and write in one transaction, which the
  routes, the registry reload and the audit do not do today. More change than the risk needs
  for one kernel per instance.

## More Information

- #2459 (findings 2e, N6a and the atomicity note), #2423, ADR-0366, ADR-0384, ADR-0387, ADR-0388.
- `middleware/src/agents/broadReachGate.ts` (`confirmTokenOf`, `evaluateBroadReach`),
  `middleware/src/agents/broadReachLock.ts`, `middleware/src/agents/agentReach.ts`.
