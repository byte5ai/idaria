# 0119 — Schema changes are forward-only SQL files in independent series, applied at boot

- **Date:** 2026-11-25
- **Deciders:** idaria maintainers (recorded retroactively); plugin runner in #787 (epic #470
  C7/G4), kernel schema applied by the kernel in #796, legacy graph directory pinned in #875.
- **Replaces:** —

## Context

The kernel has no migration framework and no administrator-run migration step: a version bump must
also migrate, on one machine or on several booting at once, and a one-click update or a deploy must
leave no manual step. Subsystems (auth, conductor, knowledge graph, memory store, routines,
profiles) are developed and extracted independently, and plugins bring tables of their own. Plugin
authors who copied a migrator each repeated the same concurrency bug, and CI must catch a broken SQL
file before a deploy does.

Where does a schema change go, who applies it, and what must every migration file satisfy?

## Considered Options

- **A — One series per subsystem with its own ledger, applied by its owner at boot;** one shared
  kernel runner for plugin-owned schema.
- **B — One global series and one ledger for the whole repository:** one ledger and one order;
  lost because extracting a subsystem into a plugin would split its history, and parallel pull
  requests across all subsystems would collide on numbers.
- **C — A migration tool (Prisma, Knex, Flyway) with generated or administrator-applied migrations:**
  checksums, tooling and down migrations; lost because it adds a build or administrator step, and raw
  SQL with pgvector and guarded DDL is what the files need.

## Decision

Chosen option: **A**, because deploying then is migrating, a subsystem's schema depends on no other
subsystem's numbering or activation, and a subsystem can be extracted together with its series and
ledger.

Each kernel subsystem owns a series of plain, forward-only SQL files with its own ledger; a new table
goes into the series of its owner. A file is never edited after release, is identified by its name
and applied in name order, and must be safe to apply twice; CI applies every series to a fresh
pgvector database and then again. Each owner applies its pending files at boot, one transaction per
file under a transaction-scoped lock ([ADR-0034](0034-no-session-state-behind-a-transaction-pooler.md)),
so two replicas booting together apply each file once; a lock timeout with work still owed fails the
boot. The kernel schema is applied before any plugin activates. Plugins do not write a migrator: the
kernel's runner gives them locking, a ledger named in their manifest, ordering and checksums, and
moving a series into a plugin seeds the plugin's ledger only from objects found in the live catalog.
A directory no migrator reads stays inert and may hold only identical copies.

## Consequences

- 🟢 **Good:** Deploying is migrating; two replicas booting together apply each file once.
- 🟢 **Good:** A subsystem can be extracted with its series and ledger.
- 🔴 **Bad (accepted residual):** No down migrations; rolling back the image meets a newer schema.
- 🔴 **Bad (accepted residual):** Eight near-identical kernel migrators; a fix (as for ADR-0034) is
  made eight times.
- 🔴 **Bad (accepted residual):** Kernel files carry no checksum, so an edited applied file goes
  unnoticed; only plugin migrations are checked.
- 🔴 **Bad (accepted residual):** Where one series depends on another, the order exists only as
  the list in the CI schema job.
- 🔴 **Bad (accepted residual):** Known exceptions: one audit table is created by its service, not
  by a series, and the Postgres memory store still runs its own migrator.

## Rules

The rules that implement this decision: [CIP-8](../areas/ci-process.md#cip-8),
[MEM-14](../areas/memory-context.md#mem-14), [PLG-43](../areas/plugin-platform-access.md#plg-43).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
