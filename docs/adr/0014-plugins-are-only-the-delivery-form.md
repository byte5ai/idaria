# 0014 — Plugins are only the delivery form; one manifest kind per plugin

- **Date:** 2026-11-19
- **Deciders:** Owner (byte5); spec author iret77
- **Replaces:** the plugin kinds `agent`, `extension`, `provider` and `ui`, and persona-bearing agent
  plugins reached as hidden `query_<short>` tools

## Context

Plugins of kind `agent` ran their own model loop with a persona and appeared as `query_<short>` tools
of whichever agent they were attached to; nobody could address them, and the Plugin Builder generated
exactly such plugins. Kind `extension` covered unrelated things, kernel infrastructure and the LLM
plugins alike. "Plugin" named what something does instead of how it is delivered. Only agents are
actors ([ADR-0012](0012-agents-are-virtual-employees.md)); operators must see at install time what a
package adds; vendor domain know-how must stay installable from the Hub; and a capability call must
never widen the calling agent's envelope.

Where is the boundary between an agent and a plugin, and what may a plugin deliver?

## Considered Options

- **A — A plugin is the delivery form; exactly one kind per plugin; agents come from templates.**
- **B — Keep kind `agent`, forbid only the hidden tool path:** no plugin migration, but lost because
  persona-bearing packages would remain a second kind of actor next to agents.
- **C — Treat plugins as agents, each with its own identity:** every package addressable, but lost
  because it mixes delivery and identity: an agent's capabilities could no longer be granted
  independently of who it is.

## Decision

Chosen option: **A**, because it draws a clear boundary between actor and package that the kernel
can enforce at install, and install, grant and audit then speak one language.

A plugin has exactly one manifest kind, and the kind says what it delivers: capabilities
(`integration`, `tool`, `skill`, granted per agent; installing attaches them to no agent), a
`channel`, a `model` (also embeddings and transcription, used only through the model gateway), an
`archetype` (the operator creates agents of it, [ADR-0015](0015-agent-archetypes-and-archetype-plugins.md)),
a `system-module` (infrastructure; install needs explicit confirmation) or `agent-template` (presets
the operator turns into agents). The old kinds are retired: `agent` becomes a capability plugin,
optionally with agent templates; `extension` becomes `system-module`, the LLM plugins `model`;
`provider` becomes `model`; any plugin may bring a UI. No plugin registers a persona, speaker, channel
identity or conversation endpoint answering on its own behalf; channel plugins only transport for
kernel-managed agent identities, and a manifest with a persona, speaker or kind `agent` is rejected.
Capability results go to the calling agent as data, calls run in the caller's envelope, and a
capability plugin's own model calls run in the caller's turn and show in its trace and usage.
Capability plugins hold only technical state (configuration, caches, sync cursors), never
conversation memory; credentials stay in the vault and agents never see secrets. Builders are admin
tools, never agents: the Agent Builder creates agents, never code; the Plugin Builder creates
capability plugins as code, never agents, personas or kind `agent` or `archetype`; their model steps
run as operator jobs, and previews are turns of a draft agent in the admin UI only. Hub categories
follow the kinds.

## Consequences

- 🟢 **Good:** An operator sees exactly what an install adds.
- 🟢 **Good:** Domain plugins stay valuable: an "HR colleague" is an agent from a template plus the
  HR capability.
- 🔴 **Bad (accepted residual):** A breaking manifest change for 16 plugin repositories (seven of
  kind `agent`, one persona in an integration, six LLM `extension`s, dev-platform, facilitator), the
  plugin starter and the boilerplates; plugin-api, Hub and kernel had to ship as one release train,
  and every existing agent plugin had to be rebuilt.

## Rules

The rules that implement this decision: [PLG-8](../areas/plugin-platform.md#plg-8),
[PLG-9](../areas/plugin-platform.md#plg-9), [MOD-16](../areas/models-gateway.md#mod-16),
[AUT-54](../areas/auth-access.md#aut-54).

## Changes
