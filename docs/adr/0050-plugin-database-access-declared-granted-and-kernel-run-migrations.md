# 0050 — Plugin database access is declared, granted by the administrator, and migrated by the kernel's one runner

- **Date:** 2026-11-25
- **Deciders:** idaria maintainers (recorded retroactively from the code)
- **Replaces:** the shared pool for any plugin with a `requires:` line, and a migration loop per plugin

## Context

Some plugins own tables. They reached Postgres through `graphPool`, which is not a service
another plugin offers but the administrator's own pool, the one the kernel writes user data through,
and a `requires:` line, the author's own statement, was enough to get it. Each plugin also carried
its own migration loop; the kernel's migrators had already shown the cost when two replicas
booting together both applied the same files. Moving a subsystem out of the kernel must not re-run
or skip its history, and the kernel's schema must never depend on a plugin activating. When may a
plugin touch the database, and who runs its schema changes?

## Considered Options

- **A — Declaration plus administrator grant, a borrowed pool, one migration runner run by the kernel.**
- **B — `requires: graphPool` is enough, each plugin migrates itself:** lost; the author consents
  on the administrator's behalf, and every plugin re-creates the boot race.
- **C — An own schema and role for every plugin:** real isolation at the database, but existing
  plugins keep their tables in `public` and moving them is a data migration per plugin. Chosen
  only where a plugin opts in (blueprint plugins,
  [ADR-0015](0015-agent-archetypes-and-archetype-plugins.md)).

## Decision

Chosen option: **A** (and C for blueprint plugins that opt in), because consent stays with the
administrator and the replica race is fixed once for all plugins without plugin code.

A plugin gets the pool only with three things: it requires `graphPool`, declares a SQL permission
block in its manifest, and an administrator granted it. A missing piece says whose fix it is: the
author's or the administrator's. Consent has one administration route, shared with the public-path grant; the
administrator's identity comes from the session, never from the request. The plugin's migration ledger
name is the only plugin string that reaches SQL as an identifier, inside a kernel-owned namespace
and owned by one plugin. The pool is borrowed: the plugin cannot close it for everyone. The kernel
runs a plugin's migrations before activation, all-or-nothing under a transaction-scoped lock
([ADR-0034](0034-no-session-state-behind-a-transaction-pooler.md)), so activation may rely on its
tables. A plugin taking over files a kernel ledger applied declares the handoff, and a file counts
as applied only when the live catalog shows its object. The kernel applies its own schema at boot,
before any plugin activates. Bundled plugins pass on a dated ramp.

## Consequences

- 🟢 **Good:** The install dialog shows that a plugin wants schema, and the grant is a recorded
  decision of a named administrator.
- 🟢 **Good:** Plugin migrations are serialized and all-or-nothing without plugin code.
- 🔴 **Bad (accepted residual):** A granted plugin holds the shared pool; only blueprint plugins
  are confined to a schema at the database. Plugin code runs in the kernel's process, so this is a
  rule for the connection the kernel hands out, not a boundary against hostile code (the kernel
  table guard of [ADR-0044](0044-plugins-read-the-graph-through-bounded-services.md) narrows what
  a non-bundled plugin's SQL may name, and does not change this).
- 🔴 **Bad (accepted residual):** A migration batch runs on the boot path with a per-statement
  time limit; a slow backfill blocks that plugin's activation.
- 🔴 **Bad (accepted residual):** Without a database there is no grant store: the consent
  endpoints answer 503 and SQL-owning plugins cannot be granted.

## Rules

The rules that implement this decision: [PLG-41](../areas/plugin-platform-access.md#plg-41), [PLG-42](../areas/plugin-platform-access.md#plg-42), [PLG-43](../areas/plugin-platform-access.md#plg-43), [PLG-44](../areas/plugin-platform-access.md#plg-44).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
