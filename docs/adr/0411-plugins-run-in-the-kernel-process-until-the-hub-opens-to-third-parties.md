# 0411 — Plugins run in the kernel process until the Hub opens to third-party publishers

## Status

Accepted

- **Date:** 2026-12-07
- **Deciders:** owner (Marcel, decision of 2026-12-07: A, reviewed when the Hub opens to third-party publishers)
- **Supersedes:** —

## Context and Problem Statement

A plugin's server half is loaded by a dynamic `import()` in the kernel's Node process
(`middleware/src/plugins/toolPluginRuntime.ts`, `activate`; channel plugins in
`middleware/src/channels/dynamicChannelResolver.ts`, Builder previews in
`middleware/src/plugins/builder/previewRuntime.ts`, migrations in
`middleware/src/plugins/migrationRunner.ts` and `middleware/src/platform/pluginMigrations.ts`).
No worker, child process or isolate sits between plugin code and the kernel. Several records
say so in passing: ADR-0050 ("not a boundary against hostile code"), ADR-0059 (a Builder
preview runs draft code "with the kernel's privileges"), ADR-0066 ("a consent-and-contract
boundary, not isolation") and ADR-0408, which accepts as residual risk that a facade is not
isolation and names process isolation "a separate decision". The Docker sandbox of ADR-0055
runs model-written commands, not plugin code.

Issue #2528 asks for that decision: do plugins keep running in the kernel's process, and if
so, until when?

## Decision Drivers

- Every plugin on the default registry today is published by byte5. The Hub accepts a publish
  only with one bearer token (`HUB_PUBLISH_TOKEN`, `docs/creating-plugins.md` §8); there are no
  publisher accounts.
- The plugin API is synchronous in places a message boundary cannot serve
  (`ctx.services.get` returns live objects; services pass closures, e.g. a tool definition's
  `invoke`, ADR-0408).
- The grant model (ADR-0016, 0393, 0407) and the service contracts (ADR-0044, 0053, 0408) are
  built as contracts between cooperating code. They are worth keeping whatever the process model.
- A stated trust model is better than an implied one (precedent: ADR-0211 for stdio MCP
  servers, isolated later by ADR-0270).

## Considered Options

- **A — Keep the rule:** every plugin runs in the kernel's process; no separation now.
- **B — Isolate third-party plugins only:** a separate process, worker or isolate for packages
  that are not byte5's.
- **C — Isolate every plugin.**

## Decision Outcome

Chosen option: **A**, because all code on the default registry comes from the kernel's own
publisher today, and B and C need a plugin-API redesign that no current publisher needs.

- **Trust model.** A plugin is trusted code with the kernel's privileges. Installing a plugin
  means trusting its publisher like the kernel itself. This holds for every way a package
  arrives: the registry, an uploaded ZIP, a profile bundle import, a Builder draft or preview,
  a self-extension proposal, and the bundled packages in the image. For model-written code
  (Builder, self-extension) the operator's approval is that trust decision.
- **What a plugin can reach, whatever it declares.** The process environment (`DATABASE_URL`,
  provider keys, `IDARIA_UPDATER_TOKEN` where the updater is enabled), the vault master key
  (from the environment or its key file), every secret the kernel has decrypted in
  memory, the database with the kernel's connection string, the data directory, other plugins'
  objects, and the shared built-ins and prototypes, through which it can observe kernel calls.
- **Controls that apply today** (against mistakes and over-reach of honest code):
  - contract facades and bounded services: ADR-0408, ADR-0044, ADR-0053;
  - tool and capability grants: ADR-0393, ADR-0407; database grant: ADR-0050;
  - the `ctx.http` allow-list with its guarded dispatcher, and the egress guard on global
    `fetch` and `node:http(s)` for installed (not bundled) packages
    (`middleware/src/platform/pluginEgressGuard.ts`, ADR-0017);
  - the SHA-256 pin and the host pin of a registry download (ADR-0001; no publisher signature
    exists, the catalog reports `signed: false`);
  - every ingest route (registry install, package upload, Builder, profile import) is
    session-gated (`requireAuth`, `middleware/src/index.ts`).
- **Controls that do not hold against a malicious plugin.** All in-process checks: facades,
  bounded services, grants and the egress guard can be bypassed or patched away by code in the
  same process (own `node:net` socket, own database connection from `DATABASE_URL`, patched
  built-ins). The SHA-256 pin proves the bytes are the ones the registry lists, not that they
  are benign. What remains is the operator's decision to install and the registry's control
  over who publishes.
- **Review trigger.** Before a plugin from a publisher other than byte5 can be installed from
  the default registry (`DEFAULT_REGISTRY`, ADR-0365), a new ADR revisits this decision: A with
  further controls (publisher identity, signatures, review), B or C.
- **Latest review date: 2027-06-07**, if the trigger has not fired by then.
- **No new mechanism.** This record changes no code.

### Consequences

- 🟢 **Good:** The trust model is one sentence an operator can act on, and it matches what
  plugin code can actually do.
- 🟢 **Good:** The plugin API keeps its synchronous service access and live objects; published
  plugins are unaffected.
- 🟢 **Good:** The isolation decision is tied to the event that changes the risk, not to a
  guess about it.
- 🔴 **Bad (accepted residual risk):** One malicious or compromised plugin, or a compromised
  dependency bundled into its ZIP, is a full compromise of the instance: every stored secret,
  all of the instance's data, every other plugin. No kernel control limits the damage.
- 🔴 **Bad:** The same holds for a compromised publish token or registry, and for an operator
  who adds a private registry or uploads a ZIP from someone else. The kernel cannot tell these
  from byte5's packages; the trust statement is their only guard.
- 🔴 **Bad:** A plugin fault (unhandled crash, memory leak, blocked event loop) is a kernel
  fault. There are no per-plugin resource limits.
- ⚪ **Neutral:** `docs/security-architecture.md` (§4) carries the trust sentence from this
  record. The operator UI should carry it where a package is installed or uploaded, as ADR-0211
  did for stdio servers; that is follow-up work.
- ⚪ **Neutral:** In-process controls keep being built and tested as contracts. A record that
  adds one states that it is not isolation and may point here.

## Pros and Cons of the Options

### A — Keep the rule

- 🟢 No API change; no cost per call; debugging and stack traces stay simple.
- 🟢 Honest for the current publisher set.
- 🔴 No containment of hostile or compromised plugin code.
- 🔴 Sets a deadline: the Hub cannot open to others without a further decision.

### B — Isolate third-party plugins only

- 🟢 Containment where the publisher is not the kernel's; byte5's plugins keep today's path.
- 🔴 Needs a plugin API that works over a message boundary: async-only service calls,
  serialisable contracts (no closures, no live objects), a bridge for every `ctx.*` accessor,
  and per-plugin resource limits.
- 🔴 Two execution paths to build, test and document; "third-party" needs a verifiable
  publisher identity, which does not exist (no signatures, ADR-0001).

### C — Isolate every plugin

- 🟢 One execution path; the facades become a real boundary; faults are contained too.
- 🔴 The same API work as B, plus a migration of every published plugin and of the bundled
  system modules that hold raw services (ADR-0044).
- 🔴 Latency and memory cost on every plugin call, including the turn path.

## More Information

- Issue byte5ai/idaria#2528; follow-up of ADR-0408.
- Related: ADR-0001 (distribution, SHA-256 pin), ADR-0014 (plugins are the delivery form),
  ADR-0016 and ADR-0017 (envelope, network sandbox), ADR-0044, ADR-0050, ADR-0053, ADR-0055
  (sandbox for commands, not plugins), ADR-0059, ADR-0066, ADR-0211 and ADR-0270 (the same
  question for stdio MCP servers: trust stated first, isolation later), ADR-0365, ADR-0393,
  ADR-0405, ADR-0407.
- Residual risks of the egress guard and the SQL guard against in-process code:
  `docs/security-architecture.md` ("Residual risks of the sandbox"; ADR-0255 residuals).
- Code: `middleware/src/plugins/toolPluginRuntime.ts`, `middleware/src/channels/dynamicChannelResolver.ts`,
  `middleware/src/plugins/builder/previewRuntime.ts`, `middleware/src/plugins/registryClient.ts`,
  `middleware/src/plugins/packageUploadService.ts`, `middleware/src/plugins/registryConfigStore.ts`.
