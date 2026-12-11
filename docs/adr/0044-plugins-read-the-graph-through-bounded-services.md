# 0044 — Plugins read the graph, memory and the kernel's pool only through bounded services

- **Date:** 2026-11-25
- **Deciders:** Owner (Marcel), 2026-11-25; pool guard, tree ownership and recall services:
  owner and maintainers, 2026-11-26
- **Replaces:** raw services for any plugin naming them in `requires:`

## Context

[ADR-0040](0040-one-graph-read-boundary-per-turn.md) gave every turn one graph read boundary, but a
plugin that declared a graph, memory, pool or recall service got it raw. A `requires:` line costs
an upload nothing, and bought reads of every turn, session, process and `/memories` tree of the
tenant, writes to another plugin's tree, and any SQL on the kernel's pool; with no boundary
(jobs, the public MCP endpoint) plugin reads returned all. What does a plugin get, inside and
outside a turn?

## Considered Options

- **A — A bounded form of each service at the grant seam;** only bundled providers and boundary
  implementers keep it raw.
- **B — Withdraw the grants, offer only `ctx.knowledgeGraph`:** lost; breaks the Odoo
  integration, Telegram pairings and the fact check.
- **C — Keep the grants as reviewed capabilities:** lost; a manifest line is no review.
- For `graphPool`: a kernel-table deny list on the borrowed pool (chosen); own schema and role
  per plugin (lost for now: a data migration and release in both holder plugins; the
  stronger form); pass through (leaves the read open).
- For memory trees: declared trees, first user owns (chosen); declared trees only (lost: any
  upload declares another's tree); one tree per plugin id (lost: breaks stored pairings). Ended:
  every non-private tree writable by every plugin.
- For recall and curation services: boundary implementers only, a publish-only entity-ref bus
  (chosen); kernel-only for all (lost: the agent runtime needs rewiring); bounded forms per
  service (lost: no caller).

## Decision

Chosen option: **A**, because services follow the graph tool's boundary and no shipped
plugin breaks.

Only the bundled graph and memory providers and agent-runtime modules hold raw services; an upload
claiming their id gets nothing more. Others get bounded forms: turn, session, plan and process
reads go through the turn's boundary, cross-user methods are kernel-only; with no boundary
reads fail closed. Outside a turn a plugin gets no tenant read; a need comes with an
administrator-visible permission and ADR. A plugin reads `core`, the administrator-seeded trees and the
trees it declares and owns, and writes only its own. Plugins
only publish entity refs; recall services are the boundary implementers'. A non-bundled plugin's
SQL on its granted `graphPool` may not name a kernel table; unreadable SQL is refused.

## Consequences

- 🟢 **Good:** A `requires:` line buys no read past the boundary; the canary sweep probes it.
- 🔴 **Bad (accepted residual):** In a context-bound `enforce-strict`/`members` room the plan
  runner finds no earlier plans (duplicate clean-up and fact-check-blocked marker skipped) and
  entity lookups drop entities only another chat captured. A plugin job searching turns
  gets an error.
- 🔴 **Bad (accepted residual):** `provide` stays ungated: on a host with no provider a plugin
  may register such a service.
- 🔴 **Bad (accepted residual):** Recall for a plugin first needs a bounded form and ADR.
- 🔴 **Bad (accepted residual):** A plugin column or alias named like a kernel table is refused.
- 🔴 **Bad (accepted residual):** The pool guard does not contain a hostile in-process upload,
  which can read the connection string and open a pool; that needs isolation
  ([ADR-0017](0017-model-gateway-and-execution-contexts.md)) or own schemas.
- 🔴 **Bad (accepted residual):** The guard reads names, not meaning: kernel functions no
  migration created, unlisted extension functions running SQL text, and metadata catalog views
  stay reachable.
- 🔴 **Bad (accepted residual):** Plugin-owned tables and the legacy tree owner are keyed by
  plugin id, which is no credential.
- 🔴 **Bad (accepted residual):** A plugin using an undeclared tree or writing `core` is refused.
- 🔴 **Bad (accepted residual):** Tree ownership is first come, first served; a tree holding data
  without a record goes to the first declarer; release means deleting the record manually;
  confirmed ownership is cached until restart.

## Rules

The rules that implement this decision: [MEM-6](../areas/memory.md#mem-6),
[MEM-34](../areas/memory-recall.md#mem-34), [PLG-26](../areas/plugin-platform-services.md#plg-26),
[PLG-27](../areas/plugin-platform-services.md#plg-27),
[PLG-28](../areas/plugin-platform-services.md#plg-28),
[PLG-29](../areas/plugin-platform-services.md#plg-29),
[PLG-30](../areas/plugin-platform-services.md#plg-30),
[PLG-31](../areas/plugin-platform-services.md#plg-31),
[PLG-32](../areas/plugin-platform-services.md#plg-32), [WUI-17](../areas/web-ui-plugins.md#wui-17).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
