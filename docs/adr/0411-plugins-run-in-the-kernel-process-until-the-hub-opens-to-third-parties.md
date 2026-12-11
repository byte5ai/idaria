# 0411 — Plugins run in the kernel process until the Hub opens to third-party publishers

- **Date:** 2026-12-07
- **Deciders:** owner (Marcel, decision of 2026-12-07: A, reviewed when the Hub opens to third-party publishers)
- **Replaces:** —

## Context

A plugin's server half (tool and channel plugins, Builder previews, migrations) is loaded by a
dynamic `import()` into the kernel's Node process; no worker, child process or isolate sits between
plugin code and the kernel. Several records said in passing that their controls are no boundary
against hostile code (ADR 0050, ADR 0059, ADR 0066, ADR 0408), and the Docker sandbox of ADR 0055 runs
model-written commands, not plugins. Every plugin on the default registry is published by byte5; the
Hub accepts a publish only with one bearer token and has no publisher accounts. The plugin API is
synchronous where a message boundary cannot serve: `ctx.services.get` returns live objects and
services pass closures.

Do plugins keep running in the kernel's process, and if so, until when?

## Considered Options

- **A — Keep the rule:** every plugin runs in the kernel's process; no separation now.
- **B — Isolate third-party plugins only:** lost because it needs a plugin API that works over a
  message boundary (async-only service calls, serialisable contracts, a bridge for every `ctx.*`
  accessor, per-plugin resource limits), two execution paths, and a verifiable publisher identity
  that does not exist (no signatures, [ADR-0001](0001-plugin-distribution-via-signed-zip.md)).
- **C — Isolate every plugin:** lost because it needs the same API work plus a migration of every
  published plugin and of the bundled system functions that hold raw services, and costs latency and
  memory on every plugin call, the turn path included.

## Decision

Chosen option: **A**, because all code on the default registry comes from the kernel's own publisher
today, and B and C need a plugin-API redesign no current publisher needs. A stated trust model is
better than an implied one (precedent: [ADR-0211](0211-stdio-mcp-servers-share-the-middleware-trust-domain.md),
isolated later).

A plugin is trusted code with the kernel's privileges. Installing one means trusting its publisher
like the kernel itself, however the package arrives: registry, uploaded ZIP, profile bundle import,
Builder draft or preview, self-extension proposal, or a bundled package. For model-written code the
administrator's approval is that trust decision. A plugin can reach the process environment, the vault
master key, every secret the kernel has decrypted, the database with the kernel's connection string,
the data directory, other plugins' objects and the shared built-ins. The in-process controls (contract
facades, bounded services, tool, capability and database grants, the `ctx.http` allow-list and egress
guard, the SHA-256 and host pins, session-gated ingest routes) stop mistakes and over-reach of honest
code, not a malicious plugin; a record that adds such a control says it is not isolation. Before a
plugin from a publisher other than byte5 can be installed from the default registry, a new decision
revisits this one (A with publisher identity, signatures or review, B or C), at the latest on
2027-06-07.

## Consequences

- 🟢 **Good:** The trust model is one sentence an administrator can act on, and it matches what plugin
  code can do.
- 🟢 **Good:** The plugin API keeps synchronous service access and live objects; published plugins
  are unaffected.
- 🟢 **Good:** The isolation decision is tied to the event that changes the risk.
- 🔴 **Bad (accepted residual):** One malicious or compromised plugin, or a compromised dependency
  bundled into its ZIP, is a full compromise of the instance: every stored secret, all data, every
  other plugin. No kernel control limits the damage.
- 🔴 **Bad (accepted residual):** The same holds for a compromised publish token or registry, and for
  an administrator who adds a private registry or uploads someone else's ZIP. The kernel cannot tell these
  from byte5's packages; the trust statement is their only guard.
- 🔴 **Bad (accepted residual):** A plugin fault (crash, memory leak, blocked event loop) is a kernel
  fault; there are no per-plugin resource limits.

## Rules

The rules that implement this decision: [PLG-52](../areas/plugin-platform-access.md#plg-52),
[AUT-49](../areas/auth-access.md#aut-49), [WUI-17](../areas/web-ui-plugins.md#wui-17).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
