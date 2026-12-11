# 0034 — No session-scoped Postgres state on the shared pool; a notification is only a hint

- **Date:** 2026-11-20
- **Deciders:** Maintainers, after the moderator plugin's lock defect during the native
  moderator rollout (#2043); PRs #2106 and #2134.
- **Replaces:** session-level advisory locks in the migrators and `LISTEN` on the shared pool

## Context

Production reaches Postgres through a transaction-mode pooler: consecutive statements of one client
may run on different server sessions, and a server session may be shared. A plugin's session-level
advisory lock was taken and released on different sessions and stayed on one nobody owned; an
audit found the same construct in every migrator, in the notification listener (whose `LISTEN`
succeeded but never received anything) and in two graph vector operations. A second audit found
that Postgres has no privilege for `NOTIFY`: any role that can log in, a plugin's database role
included, can send any payload on the kernel's channels, and the kernel logged it and reloaded
every time.

What may kernel code rely on from a pooled connection, and what may it take from a notification?

## Considered Options

- **A — Transaction-scoped state only on the shared pool:** a direct connection where session
  state is unavoidable; notifications carry nothing the kernel trusts.
- **B — A direct (session-mode) connection for the whole kernel:** no rule to remember; lost
  because it gives up pooling on Neon, where direct connections are scarce.
- **C — Keep session locks and detect leaked ones with timeouts:** the smallest change; lost
  because two machines sharing a server session both acquire the lock, and detection comes after
  the damage.

## Decision

Chosen option: **A**, because the kernel must behave the same behind a pooler as on a direct
connection, nothing a plugin's database role ([ADR-0022](0022-native-facilitators-as-an-archetype-plugin.md))
can send may steer it, and two machines booting together must still apply each migration once.

On the shared pool, kernel code uses only transaction-scoped locks and settings. Each migrator
applies each pending file in its own transaction under a transaction-scoped lock with a bounded
wait. The few things that need a session (listening for notifications, two vector operations) get
their own direct connection, derived from the pooled address or configured explicitly. A
notification only says "look again": state is read from the tables, the payload is neither trusted
nor logged, and bursts are coalesced into one reload. Execution scopes, reservations, kill switches
and grants use no notification at all and are read at every authorization.

## Consequences

- 🟢 **Good:** Migrations, subscriptions and vector maintenance work behind a transaction pooler;
  no lock is left on a server session nobody owns.
- 🟢 **Good:** A forged or flooded notification changes nothing and writes nothing to the log.
- 🔴 **Bad (accepted residual):** Listening and the vector operations need a second, direct
  address; a pooler that cannot be recognised from its address needs it configured explicitly.
- 🔴 **Bad (accepted residual):** A second real change within 250 ms reaches other machines up to
  250 ms later.
- 🔴 **Bad (accepted residual):** Not run through a real PgBouncer; the pooled behaviour is taken
  from PgBouncer's and Neon's documentation.
- 🔴 **Bad (accepted residual):** Plugin code is expected to follow the same rule, and no guard
  checks it; every new use of session state has to be recognised in review.

## Rules

The rules that implement this decision: [MEM-4](../areas/memory.md#mem-4),
[MEM-5](../areas/memory.md#mem-5).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
