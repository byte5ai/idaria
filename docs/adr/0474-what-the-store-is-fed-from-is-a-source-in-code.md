# 0474 — What the store is fed from is a plugin source or an MCP source in code; the Hub's wire format stays

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), kernel maintainers
- **Replaces:** the code name "registry" for the places the store reads plugin packages and MCP
  servers from, in [ADR-0001](0001-plugin-distribution-via-signed-zip.md) and
  [ADR-0418](0418-remote-mcp-servers-come-from-a-curated-hub-catalog-and-a-plugin-is-granted-named-tools.md)

## Context

The product says the store is fed from sources; the standard one has the proper name "idaria
Hub". The code said "registry" for a plugin source and for an MCP source, and also for a dozen
unrelated things: the registries of installed plugins, services, tools, routes, channels,
sandboxes, agents and models. "Source" has many meanings too; an MCP server row already has a
column `source` that says where the row came from. The owner decided on 2026-12-11 that the code
follows the glossary
([ADR-0464](0464-the-glossary-keeps-industry-english-and-one-word-per-thing.md)) as a hard cut.
What is renamed, to which word, and what must the kernel keep reading from a published source?

## Considered Options

- **A — Two qualified names, "plugin source" and "MCP source"; everything a source serves and
  every stored secret owner stays.**
- **B — Bare `source`:** lost because it collides with the origin of an MCP server row and with
  the many other sources in code.
- **C — Rename every registry:** lost because the others are lookup tables inside the kernel,
  not what the store is fed from.
- **D — Rename the path and the top-level key of the index a source serves:** lost because every
  published source, the idaria Hub included, serves that format; the kernel would stop reading
  them.
- **E — Move the vault owners to new names:** lost because it means moving stored tokens in
  every instance's vault, with no gain a person sees.

## Decision

Chosen option: **A**.

Plugin side: the administrator routes (`/api/v1/admin/plugin-sources`, install by
`…/install/source/:id`), the fields, the error codes (`plugin_source.*`, `source_install.*`,
`source_config.*`), the stored list of sources and the environment variables (`PLUGIN_SOURCES`,
`PLUGIN_SOURCE_FETCH_TIMEOUT_MS`). MCP side: the table of MCP sources, the column that links a
server to its source, the routes (`/mcp-sources`, `/mcp-servers/from-source`) and the codes
(`mcp_source_*`).

One core migration renames the table, the column, constraints and indexes and moves the stored
list of plugin sources to its new settings key. The kernel moves that key once more before it
seeds a first start, so an updated instance keeps its private sources instead of being reset to
the public default. The mark of where an uploaded package came from is rewritten in the upload
index. The two old environment variables, when set, stop the kernel at start.

Frozen, each pinned by a test:

- **The wire format of a source:** the index at `/registry/index.json` with its top-level key
  `registry`, and the MCP catalog at `/registry/mcp-catalog.json`.
- **The hosts** `registry.idaria.ai` and `hub.idaria.ai`, stored as the default source, and the
  proper name "idaria Hub".
- **The vault owners** `__registries__` and `@idaria/mcp-registry`, which key the stored tokens
  of private sources.
- **Third-party names:** the official MCP registry and its field names, and the hosts of other
  public MCP registries.
- **The old table name** stays reserved from plugin SQL; **audit rows** keep `registry.*`.

## Consequences

- 🟢 **Good:** "Registry" in code is always a lookup table of the kernel; what the store is fed
  from is a source, as in idaria Admin.
- 🔴 **Bad:** Breaking for idaria Admin (routes, fields, codes) and for deployments that set the
  old environment variables.
- 🔴 **Bad (accepted residual):** No rollback across the migration; an older kernel reads the
  old table, column and settings key.
- 🔴 **Bad (accepted residual):** The word stays in the wire format, the host and two vault
  owners for good; an audit query has to ask for both action names.

## Rules

The rules that implement this decision: [PLG-136](../areas/plugin-platform-data.md#plg-136),
[MCP-50](../areas/mcp-catalog.md#mcp-50), [DOC-31](../areas/product-docs.md#doc-31).

## Changes
