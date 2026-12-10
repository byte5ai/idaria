# 0409 — A turn's identity and state are the kernel's, out of plugins' reach; a plugin names the user only for a channel it holds

- **Date:** 2026-12-07
- **Deciders:** Owner (byte5), kernel maintainers
- **Replaces:** deciding reach from the plugin-writable turn scope; for `CoreApi.handleTurnStream`,
  ADR 0302's running a turn with a foreign origin dropped

## Context

Kernel code decided reach (memory, MCP token, credentials, attribution, unattended mark) from the
turn scope, published to plugins with `run`. A plugin calling `chatAgent@1` could name the turn's
user and the fast-lane evidence. Kernel turn state sat under global keys; its writers were
importable exports.

Who answers "which agent, which person, attended or not" where plugins cannot write, and what may a
plugin state about a turn's user?

## Considered Options

- **A — Identity on the kernel's agent turn.**
- **B — Freeze the scope:** lost: it carries mutable boxes, and a plugin can run under its own scope.
- **C — Remove `run` from `turnContext`:** lost: breaks plugin-api; readers still trust a shared object.
- **U1 — Only the channel's holder names the user.** **U2 — No origin-less user:** lost for now
  (breaks iMessage). **U3 — Leave it:** any plugin names the user.
- **F2 — `fastLaneCall` from system modules:** lost: no such producer.
- **Token-guarded global stores:** lost: the token needs a private home; the store stays enterable.
- **Unattended mark from the scope:** lost: plugin code changes it before the turn opens.
- **An `exports` map instead of boot handles:** lost: breaks module-path imports; files stay readable.
- **A mark on values, not holders:** lost: values are copied and derived. **Stop exporting holders:**
  runtime and tests need them. **Unmarked holders run stateless:** a half-working turn.
  **Process isolation:** decided in [ADR-0411](0411-plugins-run-in-the-kernel-process-until-the-hub-opens-to-third-parties.md).
- **All gateway state private:** lost: a provider bundling its own contract package runs ungated.

## Decision

Chosen: **A**, **U1**, and `fastLaneCall` never from a plugin: moving authority beats policing a shared
object, and U1 reuses the channel ownership check.

The kernel computes each agent turn's identity at turn start and keeps it in its own record; memory,
`ctx.mcp`, credentials, triggers, attribution and the graph read boundary read that, never the scope.
A handler reached through `ctx.tools.invoke` runs for the agent its grant names. A plugin names a
turn's user only for a channel it holds, else the user is the kernel's or none; `CoreApi.handleTurnStream` refuses a foreign origin.
Routine runs, triggers, Conductor steps and engine turns without a recent inbound event are
unattended by the kernel's own mark. Kernel turn state is module-private. Every writer
is a one-time boot handle taken before plugins load, writing only for kernel-built holders. The gate
slot and meters stay process-wide. Until a later step lands, the subscription CLI and fast lane take
identity from their scope (fail closed: no user).

## Consequences

- 🟢 **Good:** One answer, outside plugins' reach; no plugin-api change.
- 🔴 **Bad (accepted residual):** A channel plugin's origin-less user id is canonical until channels
  state origins; "channel plugin" is the manifest's kind.
- 🔴 **Bad (accepted residual):** Plugin code in a turn can change the scope's identity copy;
  unmoved readers (task owner, dataset viewer) follow it; the tool call context is not rebuilt for
  `ctx.tools.invoke`.
- 🔴 **Bad (accepted residual):** Controls, not isolation: in-process code can patch the runtime,
  import module paths, replace the gate after boot, enter the meters; bundled modules hold the
  marker on trust; kernel-module audience and upload-ingest slots are unchecked.
- 🔴 **Bad (accepted residual):** An unattended engine turn, or one answering a message over ten
  minutes old, parks no sign-in, offers no choice, consults no lead; `isUnattended()` can be true
  without a turn id.
- 🔴 **Bad (accepted residual):** A second package copy fails closed silently; a second
  orchestrator sharing telemetry throws.
- 🔴 **Bad (accepted residual):** A holder loading after plugins finds its slot open; one without
  the marker fails; outside code building a holder gets a typed error; MCP waits for the grant store.

## Rules

The rules that implement this decision: [PLG-54](../areas/plugin-platform-tools.md#plg-54),
[PLG-64](../areas/plugin-platform-tools.md#plg-64), [PLG-66](../areas/plugin-platform-identity.md#plg-66),
[PLG-67](../areas/plugin-platform-identity.md#plg-67), [PLG-68](../areas/plugin-platform-identity.md#plg-68),
[PLG-69](../areas/plugin-platform-identity.md#plg-69), [PLG-70](../areas/plugin-platform-identity.md#plg-70),
[PLG-71](../areas/plugin-platform-identity.md#plg-71), [PLG-72](../areas/plugin-platform-identity.md#plg-72),
[PLG-73](../areas/plugin-platform-identity.md#plg-73), [PLG-74](../areas/plugin-platform-identity.md#plg-74),
[TRN-25](../areas/turn-pipeline-origin.md#trn-25), [TRN-26](../areas/turn-pipeline-origin.md#trn-26),
[TRN-27](../areas/turn-pipeline-origin.md#trn-27), [AUT-54](../areas/auth-access.md#aut-54),
[MEM-34](../areas/memory-recall.md#mem-34), [CHN-6](../areas/channels.md#chn-6),
[CHN-13](../areas/channels-turns.md#chn-13), [CHN-21](../areas/channels-adapters.md#chn-21),
[MCP-38](../areas/mcp.md#mcp-38), [MCP-39](../areas/mcp.md#mcp-39),
[MOD-29](../areas/models-gateway.md#mod-29), [CON-35](../areas/conductor-actions.md#con-35),
[DSK-1](../areas/desktop.md#dsk-1).

## Changes
