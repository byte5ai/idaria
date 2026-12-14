# 0015 — Agent blueprints, delivered by blueprint plugins

- **Date:** 2026-11-19
- **Deciders:** Owner (byte5); spec author iret77; database part: owner, 2026-11-25 (ADR 0166)
- **Replaces:** the closed agent-kind column of #2092, retired in the contract step

## Context

Some agents are a different kind of colleague, not a different personality: a moderator must be
impartial, so it deliberately lacks business capabilities, memory and consultation. #2092 modelled
this as a closed kind with omissions hard-coded in about 15 files, and bound the engine through a
SQL grant on the shared kernel pool. More blueprints will follow, and a plugin can neither be trusted
to limit itself nor be let near kernel tables.

How does idaria add a new kind of agent without forking the kernel, while the kernel stays
responsible for every agent?

## Considered Options

- **A — Blueprint registry in the kernel; blueprint plugins with an enforced descriptor:**
  extensible and enforceable; the most kernel work up front.
- **B — Closed kind enum in the kernel** (the #2092 state): simple and built; lost because every
  new blueprint is a kernel change and omissions stay hard-coded.
- **C — Blueprints as configuration presets of a standard agent:** no new concept; lost because a
  preset can be edited away, so impartiality would depend on configuration discipline.

For a blueprint plugin's database, ADR 0166 weighed three ways to reach the confinement:

- **Opt-in, the shared pool deprecated for blueprints until plugin-api 2.0.0:** ADR 0166's choice;
  lost because the kernel refused the pool from plugin-api 1.72.0 on and 2.0.0 has shipped.
- **Own roles mandatory:** chosen; it breaks plugins on the shared pool and instances without
  `CREATEROLE` or PostgreSQL 16, and moves a plugin's prefixed tables from `public` into its
  schema at setup.
- **Opt-in with no end date:** lost because the confinement would never become the rule.

## Decision

Chosen option: **A**, because new colleague types should ship as plugins while every kernel
guarantee stays uniform and enforced by the kernel.

An agent's blueprint (default `standard`) is set at creation and never changes. The kernel keeps a
registry: `standard` is built in, and blueprint plugins register the others, today the moderator
([ADR 0022](0022-native-facilitators-as-an-archetype-plugin.md)). Each blueprint declares a
descriptor the kernel enforces: what it inherits, adds and deliberately omits (grants, memory,
consultation, default-agent job, fast lane), its role contract and its personality bounds; an
unregistered blueprint omits everything. The kernel's own moderator descriptor (omitting all but
working modes) stays as the fallback after the plugin is uninstalled, whose guard has disabled those
agents. For every blueprint the kernel stays responsible for identity, speaker, the agent-model invariants, refusing omitted grants, discretion and every model
turn. Every action of a blueprint plugin's process needs a kernel execution authorization under a
bounded execution scope (deadline, budget, run counter, allowed targets). Installing a blueprint
plugin needs explicit confirmation; uninstalling it is kernel-guarded and runs the end-of-service
procedure, as disabling or deleting one agent does: processes end, scopes, grants and jobs are
revoked, home chats get a `system` notice, agents are disabled, never converted.

The target for the database is confinement: a blueprint plugin owns its own schema with a runtime
role and a migration role limited to it, and kernel tables are unreachable. No blueprint plugin gets the shared pool of
[ADR 0050](0050-plugin-database-access-declared-granted-and-kernel-run-migrations.md), whatever it
declares or the administrator granted.

## Consequences

- 🟢 **Good:** New colleague types ship as plugins; omissions are data in a descriptor instead of
  scattered special cases.
- 🔴 **Bad (accepted residual):** The kernel needed schema-scoped database roles, execution scopes
  and a guarded uninstall before any third-party blueprint is safe.
- 🔴 **Bad (accepted residual):** An instance without `CREATEROLE` or PostgreSQL 16 cannot run a
  blueprint plugin with a database, the cost ADR 0166 meant to avoid; only tables under the plugin's prefix in
  `public` move into its schema.

## Rules

The rules that implement this decision: [AGT-12](../areas/agent-model.md#agt-12), [AGT-13](../areas/agent-model.md#agt-13), [AGT-14](../areas/agent-model.md#agt-14), [AGT-15](../areas/agent-model.md#agt-15), [PLG-23](../areas/plugin-platform-services.md#plg-23), [PLG-24](../areas/plugin-platform-services.md#plg-24), [PLG-25](../areas/plugin-platform-services.md#plg-25).

## Changes

- 2026-12-14, #3032 (#2792): pool refused outright, as the code already did; the expired 2.0.0 date dropped.
- 2026-12-14, #3032 (#2773): owner kept the moderator seed as fallback; uninstall disables its agents.
