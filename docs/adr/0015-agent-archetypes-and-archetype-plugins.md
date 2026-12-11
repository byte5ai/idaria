# 0015 — Agent archetypes, delivered by archetype plugins

- **Date:** 2026-11-19
- **Deciders:** Owner (byte5); spec author iret77; database part: owner, 2026-11-25 (ADR 0166)
- **Replaces:** the closed agent-kind column of #2092, retired in the contract step

## Context

Some agents are a different kind of colleague, not a different persona: a facilitator must be
impartial, so it deliberately lacks business capabilities, memory and consultation. #2092 modelled
this as a closed kind with omissions hard-coded in about 15 files, and bound the engine through a
SQL grant on the shared core pool. More archetypes will follow, and a plugin can neither be trusted
to limit itself nor be let near kernel tables.

How does idaria add a new kind of agent without forking the kernel, while the kernel stays
responsible for every agent?

## Considered Options

- **A — Archetype registry in the kernel; archetype plugins with an enforced descriptor:**
  extensible and enforceable; the most kernel work up front.
- **B — Closed kind enum in the kernel** (the #2092 state): simple and built; lost because every
  new archetype is a kernel change and omissions stay hard-coded.
- **C — Archetypes as configuration presets of a standard agent:** no new concept; lost because a
  preset can be edited away, so impartiality would depend on configuration discipline.

For an archetype plugin's database, ADR 0166 weighed three ways to reach the confinement:

- **Opt-in now, the shared pool deprecated for archetypes** until plugin-api 2.0.0 refuses it:
  chosen, because it breaks no live plugin and keeps instances without `CREATEROLE` running.
- **Own roles mandatory at once:** lost because it breaks plugins already on the shared pool and
  instances without `CREATEROLE` or PostgreSQL 16, and moves tables on live data.
- **Opt-in with no end date:** lost because the confinement would never become the rule.

## Decision

Chosen option: **A**, because new colleague types should ship as plugins while every kernel
guarantee stays uniform and enforced by the kernel.

An agent's archetype (default `standard`) is set at creation and never changes. The kernel keeps a
registry: `standard` is built in, and archetype plugins register the others, today the facilitator
([ADR 0022](0022-native-facilitators-as-an-archetype-plugin.md)). Each archetype declares a
descriptor the kernel enforces: what it inherits, adds and deliberately omits (grants, memory,
consultation, default-agent role, fast lane), its role contract and its persona bounds; an
unregistered archetype omits everything. For every archetype the kernel stays responsible for
identity, speaker, the agent-model invariants, refusing omitted grants, discretion and every model
turn. Every action of an archetype plugin's process needs a kernel execution authorization under a
bounded execution scope (deadline, budget, run counter, allowed targets). Installing an archetype
plugin needs explicit confirmation; uninstalling it is kernel-guarded and runs the end-of-service
procedure, as disabling or deleting one agent does: processes end, scopes, grants and jobs are
revoked, home conversations get a `system` notice, agents are disabled, never converted.

The target for the database is confinement: an archetype plugin owns its own schema with a runtime
role and a migration role limited to it, and kernel tables are unreachable. ADR 0166 decided that
an archetype plugin requiring the shared pool keeps it under the grant rules of
[ADR 0050](0050-plugin-database-access-declared-granted-and-kernel-run-migrations.md) until
plugin-api 2.0.0. The code went further: since plugin-api 1.72.0 no archetype plugin gets the
shared pool, whatever it declares or the operator granted, and no migration path for archetype
tables exists. Known deviation: see [#2792](https://github.com/byte5ai/idaria/issues/2792).

## Consequences

- 🟢 **Good:** New colleague types ship as plugins; omissions are data in a descriptor instead of
  scattered special cases.
- 🔴 **Bad (accepted residual):** The kernel needed schema-scoped database roles, execution scopes
  and a guarded uninstall before any third-party archetype is safe.
- 🔴 **Bad (accepted residual, ADR 0166):** Until plugin-api 2.0.0 an archetype plugin that requires
  the shared pool could read kernel tables like any other SQL-granted plugin. The code has closed
  this early ([#2792](https://github.com/byte5ai/idaria/issues/2792)).
- 🔴 **Bad (deviation [#2792](https://github.com/byte5ai/idaria/issues/2792), not decided):** An instance without `CREATEROLE` or PostgreSQL 16
  cannot run an archetype plugin with a database, the cost ADR 0166 meant to avoid, and no
  migration path for archetype tables exists.

## Rules

The rules that implement this decision: [AGT-12](../areas/agent-model.md#agt-12), [AGT-13](../areas/agent-model.md#agt-13), [AGT-14](../areas/agent-model.md#agt-14), [AGT-15](../areas/agent-model.md#agt-15), [PLG-23](../areas/plugin-platform-services.md#plg-23), [PLG-24](../areas/plugin-platform-services.md#plg-24), [PLG-25](../areas/plugin-platform-services.md#plg-25).

## Changes
