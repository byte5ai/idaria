# 0482 — A business step commits its rows and its audit row together, or none of them

- **Date:** 2026-12-14
- **Deciders:** idaria maintainers, after #2998
- **Replaces:** the best-effort audit write after a committed change

## Context

An admin request often writes more than one row: the change itself, a revision counter, a second
table, and the row in the admin audit trail. The kernel wrote them one after another. When a later
write failed, the earlier ones had already committed. Depending on the route the admin then saw an
error for a change that had happened, and a retry failed for real (#2998), or saw success while
the audit trail silently missed the action. Either the answer was wrong or the trail was
incomplete. How should a request that changes several rows behave when one of the writes fails?

## Considered Options

- **A — One transaction per business step, audit row included:** every database write of the
  step commits together or not at all; effects outside the database run after the commit.
- **B — Best-effort audit after the change:** the change stands, a failed audit write is only
  logged. Loses because an action can exist without its record, unnoticed.
- **C — Audit row first, then the change:** the record exists before the action. Loses for
  database changes because a refused or failed change leaves a record of something that never
  happened.
- **D — A shared connection made implicit for the request:** stores join the open transaction
  without being told. Loses because plugin code on the same pool would be drawn into kernel
  transactions unasked, and a store that opens its own connection would wait on a lock its own
  step holds.

## Decision

Chosen option: **A**, because the answer the admin gets and the state of the instance must agree,
and an action that cannot be recorded should not happen.

A request that changes several rows runs them in one transaction, the audit row with them. If any
write fails, all of them roll back, the admin gets an error, and a retry starts from the old state.
A store takes part only when the step hands it the transaction. In-memory follow-ups (a registry,
a cache, a listener, a session notice) run after the commit and never before it. Work outside the
database (a vault file, the plugin registry file, a container, an external service, a model) is
not inside the transaction: it runs before the step when the step needs its result, after the
commit when it follows from the change, and its failure after the commit is logged without undoing
the change. Where the main effect of an action is outside the database and cannot be rolled back,
the audit row is still written first, as the record that the attempt was made.

A transaction on one connection is transaction-scoped state, which the pooled connection keeps
together ([ADR-0034](0034-no-session-state-behind-a-transaction-pooler.md)). Where a store sits
behind a plugin contract that cannot take the transaction yet, the area rule states the order the
route uses instead and the residual that remains.

## Consequences

- 🟢 **Good:** A failure before the commit means nothing changed, and success means the change
  and its record are both there.
- 🟢 **Good:** A retry after such a failure works instead of failing with "already exists" or
  "not found".
- 🔴 **Bad (accepted residual):** When the audit trail cannot be written, the admin actions that
  record into it fail too.
- 🔴 **Bad (accepted residual):** A step holds one pooled connection until it commits.
- 🔴 **Bad (accepted residual):** Effects outside the database can still fail after the commit.
  The change then stands without them, and where the request answers that failure with an error,
  the retry meets the changed state.
- 🔴 **Bad (accepted residual):** Transactions make a request atomic, not idempotent: a commit
  whose answer is lost and then retried can still create a duplicate.

## Rules

The rules that implement this decision: [AUT-33](../areas/auth-api.md#aut-33),
[AUT-114](../areas/auth-api.md#aut-114), [CON-74](../areas/conductor.md#con-74),
[MCP-63](../areas/mcp-servers.md#mcp-63), [PLG-196](../areas/plugin-platform-access.md#plg-196),
[MEM-23](../areas/memory-purge.md#mem-23).

## Changes

- 2026-12-14, #3059: the error and retry guarantees are limited to failures before the commit;
  an error after it is named as a residual.
