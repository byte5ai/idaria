# 0462 — The code says helper; a plugin no longer asks an agent, and the plugin API is 2.0.0

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), kernel maintainers
- **Replaces:** the code names "sub-agent" and "internal helper"; the plugin-to-agent call of the
  plugin API 1.x

## Context

What one agent runs inside its own envelope had two names in code, "sub-agent" and "internal
helper", across the schema, the administrator API, environment variables, three published
packages and the texts a model reads. The glossary has one word: helper. Under the old name the
plugin API also carried a way for a plugin to ask an agent; nothing published the service behind
it, and a plugin is never an actor. The owner decided on 2026-12-11 that the code follows the
glossary ([ADR-0464](0464-the-glossary-keeps-industry-english-and-one-word-per-thing.md)) as a
hard cut.

Which names change, what is removed, and what happens to a deployment or a plugin that still
uses an old name?

## Considered Options

- **A — Hard cut:** rename everything, remove the plugin-to-agent call, refuse what still carries
  an old name.
- **B — Rename with deprecated aliases for one release:** lost because every alias is a second,
  permanent spelling in a codebase many agents edit in parallel.
- **C — Rename the prose only:** lost because schema, API and types keep the two old words.

## Decision

Chosen option: **A**.

"Helper" is the one word: in the tables and stored values, the administrator routes and fields,
the audit action, the environment variables, the model role, the run trace of the channel SDK and
the texts a model reads. The plugin-to-agent call is removed with its permission and its errors;
a plugin returns data to the agent that calls it. The plugin API is therefore 2.0.0
([ADR-0049](0049-plugin-api-semver-snapshot-and-compat-core.md)): a published plugin must release
a version whose declared kernel range admits 2.x before this kernel installs or updates it.

An old name is refused by name, never aliased and never dropped silently:

- A retired environment variable that is set, even empty, stops the kernel at start with a message
  that names the new variable.
- A retired key in the stored configuration of the agent runtime does not stop the kernel, because
  a plugin that does not start never does. The runtime is blocked at once with a code of its own
  and a message that names the new key, and it is checked again at every start. Until then the
  kernel is up and no agent answers.
- A manifest with the removed permission or an old manifest word is refused at upload, install and
  start ([ADR-0460](0460-a-skill-an-agent-works-by-is-a-working-mode-in-code-and-schema.md)).

Stored data is migrated; audit rows written before keep the old action.

## Consequences

- 🟢 **Good:** One word in product, API, schema and code; the dead plugin-to-agent path is gone.
- 🟢 **Good:** A deployment or plugin with an old name learns it at start, activation or upload,
  with the name to use instead.
- 🔴 **Bad:** Every consumer breaks at once: the Operator UI, every plugin repository, model
  adapters, the moderator plugin's manifest.
- 🔴 **Bad (accepted residual):** No rollback across the migration. An older kernel put back by
  the self-updater fails on every graph read; the way back is the database backup taken before
  the update.
- 🔴 **Bad (accepted residual):** A manifest that states no kernel range is read as admitting
  2.x; that is no proof the package was built against it.
- 🔴 **Bad:** An administrator's privacy exemption that names the old pseudo-tool has to be
  rewritten by hand; the audit log holds two spellings of one action.

## Rules

The rules that implement this decision: [AGT-154](../areas/agent-model-workforce.md#agt-154),
[PLG-132](../areas/plugin-platform.md#plg-132), [PLG-133](../areas/plugin-platform-services.md#plg-133),
[PLG-134](../areas/plugin-platform-services.md#plg-134), [DOC-30](../areas/product-docs.md#doc-30).

## Changes
