# 0014 — Plugins are only the delivery form; one manifest kind per plugin

- **Date:** 2026-11-19
- **Deciders:** Owner (byte5); spec author iret77
- **Replaces:** the plugin kinds `agent`, `extension`, `provider` and `ui`, and persona-bearing agent
  plugins reached as hidden `query_<short>` tools

## Context

Plugins of kind `agent` ran their own model loop with a persona and appeared as `query_<short>` tools
of whichever agent they were attached to; nobody could address them, and the Plugin Builder generated
exactly such plugins. Kind `extension` covered unrelated things, kernel infrastructure and the model
plugins alike. "Plugin" named what something does instead of how it is delivered. Only agents are
actors ([ADR-0012](0012-agents-are-virtual-employees.md)); administrators must see at install time what a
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
`archetype` (a blueprint; the administrator creates agents of it, [ADR-0015](0015-agent-archetypes-and-archetype-plugins.md)),
a `system-function` (install needs explicit confirmation) or `agent-template` (presets
the administrator turns into agents). The old kinds are retired: `agent` becomes a capability plugin,
optionally with agent templates; `extension` becomes `system-function`, the model plugins `model`, and the kind
itself is removed: a package that still declares it is refused by name
([ADR-0458](0458-the-plugin-kind-extension-is-gone.md)); `provider` becomes `model`; any plugin may bring a UI. No plugin registers a persona, speaker, bot
or chat endpoint answering on its own behalf; channel plugins only transport for
kernel-managed agent identities, and a manifest with a persona, speaker or kind `agent` is rejected.
Capability results go to the calling agent as data, calls run in the caller's envelope, and a
capability plugin's own model calls run in the caller's turn and show in its trace and usage.
Capability plugins hold only technical state (configuration, caches, sync cursors), never
chat memory; secrets stay in the vault and agents never see them. Builders are admin
tools, never agents: the Agent Builder creates agents, never code; the Plugin Builder creates
capability plugins as code, never agents, personas or kind `agent` or `archetype`; their model steps
run as operator jobs, and previews are turns of a draft agent in the administration only. Hub categories
follow the kinds.

## Consequences

- 🟢 **Good:** An administrator sees exactly what an install adds.
- 🟢 **Good:** Domain plugins stay valuable: an "HR colleague" is an agent from a template plus the
  HR capability.
- 🔴 **Bad (accepted residual):** A breaking manifest change for 16 plugin repositories (seven of
  kind `agent`, one persona in an integration, six model plugins of kind `extension`, dev-platform, the moderator plugin), the
  plugin starter and the boilerplates; plugin-api, Hub and kernel had to ship as one release train,
  and every existing agent plugin had to be rebuilt.

## Rules

The rules that implement this decision: [PLG-8](../areas/plugin-platform.md#plg-8),
[PLG-9](../areas/plugin-platform.md#plg-9), [PLG-125](../areas/plugin-platform.md#plg-125),
[MOD-16](../areas/models-gateway.md#mod-16),
[AUT-54](../areas/auth-access.md#aut-54).

## Changes

- 2026-12-11, #2978: the kind `extension` is no longer read as another kind; a package that
  declares it is refused by name (ADR-0458). The kind `system-module` is `system-function` (ADR-0459). Wording follows the glossary (docs/terminology.md;
  "system function" per ADR-0465); no other change of the decision.
