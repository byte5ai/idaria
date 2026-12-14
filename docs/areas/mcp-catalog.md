# MCP — rules (the curated catalog on the idaria Hub, servers reserved for plugins)

<!-- Part 6 of the mcp spec; see mcp.md for the parts. Paths are relative to `kernel/`. The plugin side of
reserved servers (declarations, per-tool grants, consent) is PLG-88 and PLG-89; the workflow side is CON-7. -->

**Code:** `src/services/{mcpCuratedCatalog,mcpGrantPolicy,mcpSourceClient}.ts`, `src/routes/mcpCatalogRoutes.ts`,
`src/conductor/mcpServerUsage.ts`, `packages/harness-agent-runtime/src/registry/agentGraphStore.ts`
**Decisions:** [ADR-0418](../adr/0418-remote-mcp-servers-come-from-a-curated-hub-catalog-and-a-plugin-is-granted-named-tools.md) the curated catalog and plugin-only servers,
[ADR-0474](../adr/0474-what-the-store-is-fed-from-is-a-source-in-code.md) plugin source and MCP source in code

## The catalog

<a id="mcp-42"></a>**MCP-42** — The curated MCP catalog is a static document the idaria Hub (the standard source, "the Hub" below) serves next to the plugin index,
`<source>/registry/mcp-catalog.json`, read from the plugin sources the instance has configured (default
`registry.idaria.ai`), never from the administrator's MCP sources, with no environment variable of its own. Only an entry
from the Hub is a catalog entry (shown as checked or as the vendor's): the source URL must be the canonical origin
`https://registry.idaria.ai` or its alias `https://hub.idaria.ai` (the same source), with no path beyond `/`, no query,
fragment or credentials. An entry from another configured source is listed after the Hub's, marked as not from the
vendor, and is never `verified`. No catalog file is part of the kernel image or the repository and none is persisted:
the document is fetched per source under the administrator outbound host rule through the connect-time guarded fetch, with
a 10 s timeout, a 1 MiB cap and `redirect: 'error'`, and held only in memory (5 minutes; a failure 30 s). A source
answering `404` serves no entries; that is not an outage. When no source answers the kernel reports
`catalog_unavailable` with a reason, or `no_catalog_source` when no source is configured; an entry lookup whose Hub
did not answer is `catalog_unavailable`, never "not found". Manual URL entry stays available, the metadata check still
runs on an entered URL, and such a server is never labelled the vendor's. Accepted by the owner: the Hub becomes a
trust source for MCP endpoints, so whoever can publish the catalog decides which endpoint is shown as the vendor's (the
document is fetched over TLS, not signed; the metadata check, the administrator's own sign-in and the read-only test bound
the damage of a wrong entry, they do not prevent it); the catalog is curated by hand and goes stale when a vendor
changes its server; without the Hub there is no recognition and no "checked" mark, only the manual path.
*Source: ADR 0418.*

<a id="mcp-43"></a>**MCP-43** — The document is the registry format (`{ servers: [...] }`, entries in `server.json` shape)
plus `catalog_version`, which must be `1` (else the source is unavailable, `unsupported_catalog_version`), and a
`catalog` object per entry: `id`, `aliases`, `vendor`, `vendor_verified` (boolean), `auth` (`{ kind: 'oauth', issuer }`
with an https issuer, or `{ kind: 'none' }`), `recommended_sign_in_mode` (`service` | `per_user`), `recommended_access`
(`plugin_only` | `open`), `tools.read` and `tools.write` (disjoint; a tool the entry does not list counts as writing),
`test_tools` (each also in `tools.read`) and `plugin` (an id or `null`). Every entry is untrusted: an entry whose
`catalog` object does not parse in full is dropped, never completed from defaults, except that an absent `aliases`
reads as `[]` and an absent `plugin` as `null`; only a Streamable-HTTP remote on a public https host qualifies (no SSE,
no stdio); of duplicate ids the first is kept. A query (`GET /mcp-catalog?q=`, the builder's `suggestedQuery`) matches
an entry's id, name or aliases exactly after trimming and case folding (`'en'`), never by similarity; an empty query
matches nothing.
*Source: ADR 0418.*

<a id="mcp-44"></a>**MCP-44** — The metadata check reads the endpoint's protected-resource metadata (RFC 9728) and its
authorization server's metadata (RFC 8414) through the discovery client's guarded fetch (public hosts only,
[AUT-10](auth.md#aut-10)), and registers and stores nothing at the provider. It starts with `trusted_source`. An
`oauth` entry passes only when the `resource` is the catalog endpoint or that endpoint's origin, the authorization
server is the issuer the entry expects and is readable, PKCE `S256` is supported, and a client can be obtained (CIMD
advertised, or a registration endpoint). A `none` entry is `verified` only when the endpoint advertises no
protected-resource metadata. Results: `verified`, `mismatch` (the failed checks by name), `unavailable` (metadata not
readable; retry).
*Source: ADR 0418.*

<a id="mcp-45"></a>**MCP-45** — A server is created from a catalog entry only after a `verified` check:
`POST /api/v1/admin/mcp-servers/from-catalog` `{ catalogId, name? }` answers `409 catalog_entry_not_verified` with
the checks otherwise, `400 invalid_catalog_id`/`invalid_name`, `404 catalog_entry_not_found`, `503`
`catalog_unavailable`/`no_catalog_source`, `409 mcp_server_exists` for a taken name. The server gets the entry's
endpoint (Streamable HTTP, enabled, author the vendor), records `mcp_servers.catalog_id` (so the catalog id is only
ever on the entry's endpoint), starts reserved for plugins when the entry's `recommended_access` is `plugin_only`, and
is audited `mcp_server.create`. A checked Hub entry, a hit from an administrator's MCP source and an address typed by hand
stay distinguishable. `POST /api/v1/admin/mcp-servers/:id/catalog-test` `{ toolName, args? }` calls a tool only
when the server was created from a catalog entry, the entry is readable from the Hub at call time, and it lists the tool
in both `test_tools` and `tools.read`; everything else is refused before anything is sent (`400 invalid_tool_name`,
`404 mcp_server_not_found`, `409 mcp_server_disabled`, `409 mcp_server_not_from_catalog`, `503`
`catalog_unavailable`/`no_catalog_source`, `404 catalog_entry_not_found`, `403 not_a_catalog_test_tool`,
`409 mcp_server_endpoint_mismatch`, checked in that order). A sent call answers `200` with the typed `status` of
[MCP-7](mcp.md#mcp-7) (`ok` = status `ok`) whatever the tool said, works on a `plugin_only` server, and is audited
`mcp_server.catalog_test` with catalog id, tool and status, never arguments or result. A server without an entry is
tested only through discovery; the administrator's Control Center test call is a separate surface. The catalog routes
(`GET /mcp-catalog`, `GET /mcp-catalog/:catalogId/verify`, `POST /mcp-servers/from-catalog`,
`POST /mcp-servers/:id/catalog-test`, `PUT /mcp-servers/:id/plugin-only`) sit under `/api/v1/admin` behind the
session gate and enforce every check, so an API client gets the same refusals as the connect wizard. Accepted by the owner: these routes and the
other admin MCP routes answer errors as `{ error }`, not `{ code, message }`, until one migration moves the whole router family; the
session gate in front of them still answers `{ code, message }` (`auth.missing`). The public MCP bindings router
(`/public-mcp-bindings`) mixes shapes: its 401, 500 and 503 answer `{ code, message }`, its 400, 404 and 409
carry `error` (`invalid_request`, `not_found`, `conflict`), mostly with `code` and `message`. Accepted by the owner: "reading" is the catalog's statement about a tool, so a test tool the entry
wrongly lists as reading would be called; with the Hub down a connected server cannot be tested through this route.
*Source: ADR 0418.*

## Servers reserved for plugins

<a id="mcp-46"></a>**MCP-46** — `mcp_servers.plugin_only` reserves a server for plugins with a granted tool list.
`PUT /api/v1/admin/mcp-servers/:id/plugin-only` `{ pluginOnly }` switches it (`400 invalid_plugin_only`,
`404 mcp_server_not_found`). The refusal for agents sits in the grant store and the grant policy, not in single routes:
writing an agent, helper or skill grant on such a server is refused (`config.mcp_server_plugin_only`; revokes stay
possible), hydration leaves its tools out of every agent's and helper's model context, and the runtime call guard
refuses every call that is not a plugin's call for a tool on that plugin's granted list (an unattributed call is
refused). The admin router's own manager (Control Center test call) keeps only the scan and disable policy. The guard
readers are written never to throw; if a guard throws anyway, `McpManager` refuses the call (fail closed) with the fixed
sentence `MCP_GUARD_FAILED_REFUSAL`, records it as a failed call and logs the error with server and tool. Switching a server to `plugin_only` is refused `409 mcp_server_has_other_holders` while anyone else
holds it, naming them: agents with grants on the server, helper grants, skill bindings, server-wide plugin grants, and
published (active-version) workflows with a step `mcp:<serverId>:*` (without a database pool no workflows are checked).
Every effective switch is audited `mcp_server.plugin_only_change` with before and after and refreshes the call guard and
the agents' tool surface. Accepted by the owner: a `plugin_only` server cannot serve an agent directly; an administrator who
wants both lifts the mark for the whole server or connects the service a second time.
*Source: ADR 0418.*

<a id="mcp-60"></a>**MCP-60** — `PUT /api/v1/admin/plugin-mcp-grants` writes only a server-wide plugin grant on an
open server: a `plugin_only` server is `409 mcp_server_plugin_only`, a grant that already names tools
`409 plugin_grant_has_tool_list` (both `code: use_plugin_grants`); named tools go through the plugin's consent route
([PLG-88](plugin-platform-scopes.md#plg-88)). The `409 mcp_server_has_other_holders` of MCP-46 carries `agents[]`
(slugs), `workflows[{ slug, name }]`, `helperGrants` and `skillBindings` (counts) and `serverWidePluginGrants[]`
(plugin ids). The server list carries `catalogId` and `pluginOnly` per server.
*Source: ADR 0418.*

<a id="mcp-50"></a>**MCP-50** — Where MCP servers are looked up is an MCP source in code: table `mcp_sources`,
column `mcp_servers.mcp_source_id` (not `source_id`: `mcp_servers.source` is the origin of the row), field
`mcpSourceId`, `mcpSourceClient`, routes `/api/v1/admin/mcp-sources` and `/mcp-servers/from-source`, codes
`mcp_source_*`. Core migration `0159_plugin_and_mcp_sources.sql` renames table, column, constraints and indexes and
keeps the rows `official` and `smithery` with their URLs. Frozen: the vault owner `@idaria/mcp-registry` (it keys
the stored tokens of private sources), the catalog path `/registry/mcp-catalog.json`
([MCP-42](#mcp-42)), and third-party names (`registry_type`, `registry_name`,
`io.modelcontextprotocol.registry/official`, `registry.modelcontextprotocol.io`, `registry.smithery.ai`, the CLI
tool `SearchMcpRegistry`). `mcp_registries` stays in `kernelSqlRelations.ts` next to `mcp_sources`. Audit rows
written before keep `mcp_server.registry_create` and `mcp-registry:<id>`. The plugin side is
[PLG-136](plugin-platform-data.md#plg-136). Tests: `pluginSourceVocabularyGuard.test.ts` ("the third-party MCP
registry API keeps its field names"), `sourceRenameMigration.pg.test.ts`, `mcpSourceSchema.pg.test.ts`.
*Source: ADR 0474.*
