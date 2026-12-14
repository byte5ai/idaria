# 0478 — The code that runs an agent's turns is the agent runtime, the layer below it the management layer; the plugin ids stay

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), kernel maintainers
- **Replaces:** the code name "orchestrator" for the agent runtime and for the management layer:
  packages, classes, the model role, environment variables, config keys, the memory tree

## Context

[ADR-0012](0012-agents-are-virtual-employees.md) decided that idaria has no orchestrator agent,
and the glossary retired the word: the code that runs one agent's turns is the agent runtime, the
deterministic part below the agents is the management layer. The code still said "orchestrator"
for both, in two package directories, about a thousand files, a model role, the per-agent memory
tree and the ledger of the core migrations. The owner decided on 2026-12-11 that the code follows
([ADR-0464](0464-the-glossary-keeps-industry-english-and-one-word-per-thing.md)) as a hard cut,
and that plugin ids that key stored data stay.
Which thing gets which word, and what is moved in storage?

## Considered Options

- **A — Classify every use as agent runtime or management layer and rename it; keep the plugin
  ids; move stored names.**
- **B — One word for both:** lost because the management layer never answers and never uses a
  model to choose who answers; the two must not share a name.
- **C — Rename the plugin ids:** lost because installed-plugin records, vault scopes and the
  manifests of other repositories are keyed on them.
- **D — A deprecated re-export or alias for a release:** lost; an alias is a second spelling in
  a codebase many agents edit in parallel.
- **E — Keep the memory tree's name:** lost because the path is shown to administrators and
  names the retired concept.

## Decision

Chosen option: **A**.

What runs one agent's turns is the agent runtime (its registry is the service
`agentRuntimeRegistry@1`). The registry of agents, the configuration store and the core
migrations belong to the management layer and are named for what they hold. The model role of an
agent's own call is `agent`; the usage source and the context a tool call is recorded with are
`agent-runtime`. A routine's target carries an agent profile; a run trace lists the agent's tool
calls. Errors an administrator sees say `agent_not_found`, `management_layer_unavailable`,
`agent_runtime_failure`.

Stored names move: the ledger of the core migrations is renamed before it is read; a core
migration moves an agent's private memory tree to `/memories/private/<slug>` with the labels
keyed by those paths and stops on a clash; the knowledge graph's usage source, recorded tool-call
context and memory paths are rewritten; the routines series renames the key in stored targets and
run traces; the config keys the kernel seeded are moved before activation.

Refused by name: the three model environment variables (now `AGENT_RUNTIME_*`) and the directory
variable of the core migrations stop the kernel at start; an old config key blocks the runtime's
activation with a named code; a memory seed directory with the old top-level folder is refused.

Frozen, each pinned by a test:

- **The plugin ids and package names `@idaria/orchestrator`, `@idaria/orchestrator-extras` and
  `@idaria/ui-orchestrator`**, and the vault scopes keyed by them. The directories and everything
  around them are renamed; the id is all that is left of the word.
- **The applied first migration's file name and the relation it created** stay reserved.

Privacy evidence and audit chains are never rewritten.

## Consequences

- 🟢 **Good:** The code no longer suggests an orchestrator agent; runtime and management layer
  have separate names.
- 🔴 **Bad:** Breaking for idaria Admin, for every plugin that imports from the runtime package
  or names the service, the model role or the memory scope, and for deployments that set the old
  variables.
- 🔴 **Bad (accepted residual):** No rollback: an older kernel finds neither its ledger nor the
  memory tree. The way back is the database backup.
- 🔴 **Bad (accepted residual):** Three plugin ids keep the word for good.

## Rules

The rules that implement this decision: [TRN-44](../areas/turn-pipeline-loop.md#trn-44),
[MEM-42](../areas/memory.md#mem-42), [PLG-134](../areas/plugin-platform-services.md#plg-134),
[DOC-31](../areas/product-docs.md#doc-31).

## Changes
