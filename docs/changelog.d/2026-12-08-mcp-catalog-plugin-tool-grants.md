### Added — curated MCP catalog, plugin grants with a tool list, servers reserved for plugins (ADR-0418) (2026-12-08)

The kernel reads a curated MCP catalog (`/registry/mcp-catalog.json`, `catalog_version: 1`) from
the configured plugin registries; only entries from `registry.idaria.ai` (alias `hub.idaria.ai`)
count as catalog entries. New operator routes under `/api/v1/operator`: `GET /mcp-catalog?q=`
(exact match on id, name or alias; a typed `catalog_unavailable` / `no_catalog_source` answer
lets the UI offer the manual URL), `GET /mcp-catalog/:catalogId/verify` (RFC 9728 + RFC 8414
check: resource, issuer, PKCE S256, client registration), `POST /mcp-servers/from-catalog`
(only after `verified`), `PUT /mcp-servers/:id/plugin-only` (409 `mcp_server_has_other_holders`
naming agents and published workflows with `mcp:<id>:*` steps) and the wizard's read-only test
route `POST /mcp-servers/:id/catalog-test` (only the entry's reading test tools).

A plugin's MCP grant can name tools: `mcp_tools: [{ server_id, tools }]` on
`PUT /api/v1/admin/runtime/installed/:id/grants` (ADR-0407 surface, `missing[]` gains
`kind: 'mcp_tools'`, audit `plugin.grants_change`). Manifests may declare
`mcp_dependencies: [{ catalog_id, tools }]` (needs `permissions.mcp`; read strictly), which
bounds consent and is mandatory on `plugin_only` servers. A `plugin_only` server is closed to
agents, helpers, skills and Conductor `mcp:<id>:*` actions in five places (grant store, agent
hydration, runtime call guard, action catalog, action invoker), also under `service`
delegation. The package ingest drops tools a new version no longer declares. New setup field
type `mcp_server` (optional `catalog_id`), checked on install and on edit. New audit actions
`mcp_server.plugin_only_change` and `mcp_server.catalog_test` (tool name and status, no arguments).
The catalog is fetched through `guardedOutboundFetch` and trusted only at the Hub's canonical base
URL; an empty `mcp_tools` list never removes a server-wide grant (409
`runtime.mcp_grant_server_wide`). `@idaria/plugin-api` 1.125.1 documents the accessor rules
(documentation only).

Core migration **0141** (`0141_mcp_catalog_plugin_tool_grants.sql`): `mcp_servers.catalog_id`,
`mcp_servers.plugin_only` (default false, existing servers stay open), `plugin_mcp_grants.tools`
(NULL = the pre-0141 server-wide grant; CHECK non-empty). No new environment variable. The
catalog document lives in `byte5ai/idaria-hub` (`catalog/mcp-catalog.json`, first entry Pleo).
