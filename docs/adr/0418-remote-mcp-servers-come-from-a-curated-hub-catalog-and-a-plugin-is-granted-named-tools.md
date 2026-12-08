# 0418 — Remote MCP servers are offered from a curated catalog on the Hub, and a plugin is granted named tools of a server closed to agents

## Status

Proposed

- **Date:** 2026-12-08
- **Deciders:** Marcel Wege (owner decisions of 2026-12-08 on the UX concept: catalog only on
  the Hub, "take nothing into the core"; manual URL entry when the Hub cannot be reached)
- **Supersedes:** none
- **Extends:** [ADR-0365](0365-public-registry-default-is-registry-idaria-ai.md),
  [ADR-0125](0125-conductor-action-steps-flat-ids-in-the-operator-trust-class.md),
  [ADR-0238](0238-agent-canvas-writes-configuration-explicitly.md); applies the consent rule
  of [ADR-0393](0393-a-plugin-runs-a-tool-only-inside-a-grant.md) and
  [ADR-0407](0407-a-plugin-runs-a-kernel-capability-without-an-agent-only-on-an-operator-grant.md)
  to a plugin's MCP reach

## Context and Problem Statement

An operator who wants a workflow against an external service ("fetch the receipts from
Pleo") has to know that the service runs an MCP server, find its address, type it in, pick a
delegation and work through a chain of dialogs without a test. Nothing helps to find the
right server. The official MCP registry returns unrelated hits for "pleo", the service
publishes no server card, and guessing `mcp.<domain>` from a name invites typo domains. The
builder chat already knows what is missing (`missingCapabilities[].suggestedQuery`), but no
surface uses it.

Once connected with a shared sign-in, the server is open wider than the use needs. A
plugin's MCP grant covers the whole server (`plugin_mcp_grants`, migration 0012; no record
states this). Under `delegation: service` every workflow may call every tool as
`mcp:<serverId>:<toolName>` (ADR-0125), and any agent can be granted any tool. For a server
with tools that upload receipts, approve expenses or start exports, one connection made for
one plugin becomes write access for everything else on the instance.

Where does the kernel learn which server is the vendor's, how does an operator get from a
service's name to a tested connection, and what may use that connection afterwards?

## Decision Drivers

- "Official" is a trust statement. It needs one accountable source, not a search result.
- Nothing vendor-specific ships in the core (owner decision).
- A connection must not be shown as checked on the strength of a list entry alone.
- Least privilege: a connection made for one plugin serves that plugin's declared tools and
  nothing else.
- Connecting must never write to the remote system, and looking must register nothing there
  (ADR-0208).
- An instance that cannot reach the Hub can still connect a server.

## Considered Options

- **D1 — A curated catalog only**
- **D2 — Discovery from the service's own metadata only** (guess the host, read `.well-known`)
- **D3 — A curated catalog on the Hub, confirmed against the server's metadata before it is
  shown**
- **D4 — D3 plus a copy of the catalog shipped in the core** for instances without network
- **D5 — Public MCP registries only** (the registries an operator has entered)

## Decision Outcome

Chosen option: **D3**, with a per-tool plugin grant on a server closed to agents and to
direct workflow actions.

### The catalog lives on the Hub and nowhere else

- **Source.** A static document the Hub serves next to the plugin index,
  `/registry/mcp-catalog.json`. The kernel reads it from the plugin registries the instance
  has configured, whose default is `registry.idaria.ai` (ADR-0365). It is not one of the
  operator's MCP registries. There is no new environment variable.
- **Only the Hub vouches.** An entry counts as a catalog entry in the sense of this record,
  and can be shown as checked or as the vendor's, only when it comes from the Hub. That is
  decided on the canonical registry URL, `https://registry.idaria.ai`. A registry configured
  as `hub.idaria.ai`, the alias ADR-0365 keeps for older instances, is the same source and is
  read as the canonical one. An entry from any other configured registry is listed like a
  registry hit ("not from the vendor").
- **Not in the core.** No catalog file is part of the kernel image or the repository, and the
  kernel persists none. It fetches the document with the guarded registry client (timeout,
  size bound, outbound host rule). An entry is added or corrected by publishing to the Hub,
  without a kernel release.
- **Format.** The registry format the kernel already reads, `{ "servers": [...] }` with
  entries in `server.json` shape (`name`, `title`, `description`, `version`, `remotes`),
  plus `catalog_version` on the document and a `catalog` object per entry:

| Key | Meaning |
|---|---|
| `catalog_version` (document) | the version of this format, `1`. A document with another or no version is not read (`catalog_unavailable`) |
| `catalog.id` | stable id of the service (`pleo`); what plugins and settings refer to as `catalog_id` |
| `catalog.aliases` | names an operator or the builder may use for the service |
| `catalog.vendor`, `catalog.vendor_verified` | the vendor's name, and whether the Hub's maintainers confirmed that the vendor operates this endpoint |
| `catalog.auth` | `{ kind: "oauth", issuer }` or `{ kind: "none" }`; the issuer is the authorization server the entry expects |
| `catalog.recommended_delegation` | `service` or `per_user` |
| `catalog.recommended_access` | `plugin_only` or `open` (below) |
| `catalog.tools.read`, `catalog.tools.write` | the server's tools by effect, as reviewed for the entry. A tool the entry does not list counts as writing |
| `catalog.test_tools` | tools the connection test may call; each must also be in `tools.read` |
| `catalog.plugin` | the id of the plugin built for this server, or `null` |

  Every entry is untrusted input. An entry whose `catalog` object does not parse in full is
  dropped, never completed from defaults; only a Streamable-HTTP remote on a public https
  host qualifies.
- **When the Hub cannot be reached,** the kernel reports the catalog as unavailable
  (`catalog_unavailable`, or `no_catalog_source` when no registry is configured). The
  wizard then offers what exists today, entering the server's URL by hand, and says that the
  server was not checked against the catalog. The metadata check below still runs on the
  entered URL. A connection made this way is not labelled as the vendor's.

### The server's metadata is checked before an entry is shown as checked

For an entry with `catalog.auth.kind: "oauth"` the kernel reads, through the outbound rules for operator
targets ([ADR-0139](0139-mcp-operator-targets-outbound-host-rule-and-stdio-switch.md)), the
protected-resource metadata of the endpoint (RFC 9728) and the metadata of the authorization
server it names (RFC 8414). The entry passes when the `resource` is the catalog's endpoint,
the authorization server is the issuer the entry expects and is readable, it supports PKCE
with S256, and a client can be obtained (a client-id metadata document,
[ADR-0007](0007-mcp-client-id-metadata-documents.md), or advertised registration). The
check registers nothing and stores nothing at the provider (ADR-0208).

| Result | Shown as | Connect from the catalog |
|---|---|---|
| `verified` | "checked in the catalog", with "vendor verified" as its own mark | offered |
| `mismatch` | the failed check, by name | refused |
| `unavailable` | "could not be checked", retry | refused until a check is `verified` |

The kernel creates a server from an entry only after `verified`, and records the entry on the
server (`mcp_servers.catalog_id`) only when the endpoint is the entry's.

Three sources stay distinguishable in every surface: a catalog entry that passed the check,
a hit from an operator's registry ("not from the vendor"), and an address typed by hand.

### Recognition in the builder

- The builder chat matches `suggestedQuery` of a missing capability against the catalog id,
  the name and the aliases: exact after trimming and case folding, never by similarity. A hit
  becomes a card that opens the wizard; the card follows the precedent of
  [ADR-0412](0412-microsoft-operator-ui-stays-in-the-core-ui-and-offers-a-connect-teams-card.md)
  and appears only where the kernel reports the catalog
  ([ADR-0398](0398-the-operator-ui-shows-microsoft-features-only-where-the-kernel-reports-them.md)).
- A plugin declares what it needs in `manifest.yaml`:
  `mcp_dependencies: [{ catalog_id: pleo, tools: [...] }]`, which presupposes
  `permissions.mcp`. The loader validates it and the install step shows it. An installed
  plugin with an unmet dependency produces the same card.
- Without a catalog hit the search falls back to the operator's registries, marked as above,
  or to entering an address.

### The wizard has five steps

| # | Step | What happens |
|---|---|---|
| 1 | Service | the endpoint, prefilled from the entry, and the result of the metadata check |
| 2 | Sign in | the delegation, prefilled from `recommended_delegation`. Choosing the shared sign-in ("service") states what it affects and sends `confirm: true` ([ADR-0208](0208-mcp-service-delegation-is-confirmed-audited-and-status-reads-register-nothing.md)). OAuth runs by link and only its starter completes it ([ADR-0175](0175-mcp-oauth-callback-completes-only-for-the-starter.md)); the token state is shown ([ADR-0168](0168-mcp-oauth-token-lifecycle-invalidation-marks-and-revoke-on-disconnect.md)) |
| 3 | Test | `tools/list`, then the entry's test tools, through the wizard's own test route (below). The outcome is read from the typed status, never from the text ([ADR-0206](0206-unattended-mcp-callers-get-typed-outcomes-and-start-no-interaction.md)) |
| 4 | Grant | the plugin and the list of tools it gets (below). No agent, no direct workflow action |
| 5 | Continue to the workflow | the server is written into the plugin's setting (below) and the workflow template opens |

The wizard is a surface over kernel routes. The checks, the creation from an entry, the test
and the grant rules below are enforced by those routes, so an API client gets the same
refusals.

**The test route only reads.** The wizard tests through a route of its own,
`POST /api/v1/operator/mcp-servers/:id/catalog-test` with `{ toolName, args? }`. It calls a
tool only when the server was created from a catalog entry, that entry can be read from the
Hub at the time of the call, and the entry names the tool both in `test_tools` and in
`tools.read`. Everything else is refused before anything is sent to the server:

| Refusal | Status | Code |
|---|---|---|
| the tool is not a reading test tool of the entry | 403 | `not_a_catalog_test_tool` |
| the server was not created from a catalog entry | 409 | `mcp_server_not_from_catalog` |
| the entry is no longer in the catalog | 404 | `catalog_entry_not_found` |
| the catalog cannot be read, or no registry is configured | 503 | `catalog_unavailable`, `no_catalog_source` |
| the server's endpoint is no longer the entry's | 409 | `mcp_server_endpoint_mismatch` |
| the server is disabled | 409 | `mcp_server_disabled` |
| unknown server, malformed tool name | 404, 400 | `mcp_server_not_found`, `invalid_tool_name` |

A call that was sent answers 200 with the typed `status` of ADR-0206, whatever the tool
said. A server without an entry gets `tools/list` only, through the existing discovery. The
route works on a `plugin_only` server. Creating a server from an entry whose metadata check
is not `verified` is refused earlier, by `POST …/mcp-servers/from-catalog`
(409 `catalog_entry_not_verified`), so the test route never runs against such a server. The
operator's general test call in the Control Center is a separate surface and keeps its rule
(operator trust class).

The wizard is also the target of "reconnect" from a workflow incident with an authorization
cause (ADR-0419), entering at step 2. A run nobody watches still starts no sign-in
(ADR-0206).

### A plugin is granted named tools; the server is closed to everything else

- **The grant names tools.** A plugin's MCP grant carries a tool list
  (`plugin_mcp_grants.tools`). `ctx.mcp` lists and calls only those tools on that server;
  another tool is refused before anything is sent. A granted tool must be one the server was
  found to offer.
- **On a `plugin_only` server the declaration is mandatory.** There a plugin is granted only
  tools it lists in `mcp_dependencies` for the server's catalog entry. A plugin without that
  declaration gets no grant on such a server, and a server-wide grant is not valid there.
  Consent never exceeds the declaration, as for kernel capabilities (ADR-0407).
- **One consent surface.** The operator answers where every other plugin grant is answered,
  `GET|PUT /api/v1/admin/runtime/installed/:id/grants` (ADR-0407). The view shows the
  declared dependencies and the granted tools per server; `missing[]` names each declared
  tool that is not granted. A missing tool grant does not fail the activation: the tool is
  refused when it is used. Each change writes the `plugin.grants_change` audit row with the
  tool lists before and after.
- **An update cannot keep what it no longer declares.** When a package of the plugin is
  ingested, the kernel removes from its grants every tool the new version does not declare,
  before the version is swapped in, as it does for kernel capabilities. A grant left without
  a tool is deleted.
- **Plugins only.** A server may be marked `plugin_only` (`mcp_servers.plugin_only`); the
  wizard sets it when it connects a server for a plugin. The refusal for agents sits in the
  grant store and the grant policy (`mcpGrantPolicy`), not in single routes, so every way of
  writing or using an agent grant meets it. It bites in five places, each failing closed:

| Where | Ordinary server | `plugin_only` server |
|---|---|---|
| writing an agent, helper or skill grant | as before | refused (`mcp_server_plugin_only`) |
| hydrating an agent's tools | as before | the server's tools are left out |
| the runtime guard of a call | as before | refuses a call that is not a plugin's |
| the workflow action catalog | `service` servers | the server is absent, also under `service` |
| the workflow action invoker (`mcp:<serverId>:<toolName>`) | `service` servers | refused, also under `service` |

  What still reaches such a server: a plugin with a tool list (the listed tools), the
  wizard's test route (the entry's reading test tools) and the operator's test call in the
  Control Center. Catalog and runtime agree, as ADR-0125 requires.
- **Switching to `plugin_only` needs a clean server.** It is refused with 409
  (`mcp_server_has_other_holders`) while agents hold grants on the server or a published
  workflow has a step `mcp:<serverId>:*`; the answer names the agents and the workflows.
  Every switch is audited.
- **Reach through the plugin stays.** An agent that holds the plugin's tools, or a workflow
  that runs the plugin's actions, reaches the server through the plugin's code and its
  granted tools. That is the intended path: the plugin's deterministic code decides what is
  sent, not a model and not a hand-wired step.
- **Existing grants.** A server-wide grant (no tool list) keeps its meaning, every tool, on
  an ordinary server and behind the existing confirmation.

With this, a shared sign-in at a remote service that was made for one plugin belongs to that
plugin's declared tools.

### A plugin setting can be an MCP server

`SetupFieldType` gains `mcp_server`, with an optional `catalog_id`. Its value is the id of a
connected server. The UI offers a choice among connected servers, narrowed to the field's
`catalog_id` when it states one; nobody types an id. The kernel validates the value when the
setting is saved (the server exists and its `catalog_id` matches). The setting grants
nothing: a plugin reaches the server only with the grant above.

### Consequences

- 🟢 **Good:** An operator gets from "Pleo" in a chat to a tested connection without knowing
  an address, and sees what the claim "official" rests on.
- 🟢 **Good:** A shared sign-in made for one plugin serves that plugin's declared tools only.
  Agents and hand-wired workflow steps cannot use it, by refusal and by absence from every
  catalog.
- 🟢 **Good:** The connection test cannot write: the kernel's test route refuses every tool
  the catalog entry does not name as a reading test tool.
- 🟢 **Good:** The catalog changes without a kernel release, and the core carries no vendor
  list.
- 🔴 **Bad:** The Hub becomes a trust source for more than plugin packages. Whoever can
  publish the catalog decides which endpoint is shown as the vendor's. The document is
  fetched over TLS and is not signed. The metadata check, the operator's own sign-in at the
  vendor and the read-only test bound the damage of a wrong entry; they do not prevent it.
- 🔴 **Bad:** The catalog is curated by hand and goes stale when a vendor changes its
  server. A stale test tool fails in the test. A tool the vendor adds counts as writing, and
  on a `plugin_only` server no plugin can be granted it until a version of the plugin
  declares it in `mcp_dependencies`.
- 🔴 **Bad (residual, [ADR-0411](0411-plugins-run-in-the-kernel-process-until-the-hub-opens-to-third-parties.md)):**
  The tool list and the `plugin_only` mark are in-process checks. They keep honest code
  inside what it declared; they do not hold against a malicious plugin, which runs in the
  kernel process and can reach the stored token or open its own connection. Installing a
  plugin remains the trust decision.
- 🔴 **Bad:** "Reading" is the catalog's statement about a tool. A test tool the entry
  wrongly lists as reading would be called by the test.
- 🔴 **Bad:** Without the Hub there is no recognition and no "checked" mark, only the manual
  path. An air-gapped instance has exactly that.
- 🔴 **Bad:** A `plugin_only` server cannot serve an agent directly. An operator who wants
  both lifts the mark for the whole server, or connects the service a second time.
- 🔴 **Bad:** The plugin grant has two shapes (server-wide on ordinary servers, by tool
  wherever a list is given and always on `plugin_only` servers).
- 🔴 **Bad:** The test route depends on the Hub at the time of the call. With the Hub down a
  connected server cannot be tested through the wizard.
- ⚪ **Neutral:** Follow-up work: the catalog document and its first entry in the Hub
  repository (`idaria-hub`), the operator routes under `/api/v1/operator` (`GET /mcp-catalog`,
  `GET /mcp-catalog/:catalogId/verify`, `POST /mcp-servers/from-catalog`,
  `POST /mcp-servers/:id/catalog-test`, `PUT /mcp-servers/:id/plugin-only`), the tool lists
  on the grants surface and in the ingest clean-up, `mcp_dependencies` and `mcp_server` in
  the manifest contract, and the card, the wizard and the setting's picker in
  `idaria-admin`. Reserved migration: Core 0141 (catalog id, `plugin_only`, grant tool list).

## Pros and Cons of the Options

### D1 — A curated catalog only

- 🟢 One accountable source for "official".
- 🔴 An entry is believed without looking at the server: a stale or wrong address is shown
  as checked.

### D2 — Discovery from the service's metadata only

- 🟢 Nothing to curate.
- 🔴 It needs the host first. The service publishes no server card, the official registry
  has no entry, and deriving `mcp.<domain>` from a name opens typo and look-alike domains.
  Metadata proves that a server describes itself consistently, not that it is the vendor's.
  Rejected as the only source; kept as the check inside D3.

### D3 — Catalog on the Hub, confirmed against the metadata

- 🟢 The catalog supplies identity, the metadata confirms the endpoint is what the entry
  says.
- 🔴 Depends on the Hub being reachable and maintained.

### D4 — D3 plus a copy shipped in the core

- 🟢 Recognition works without network.
- 🔴 A vendor list in the kernel image: every correction needs a release, an old instance
  keeps showing a stale address as known, and two copies can disagree. Rejected by the owner
  on 2026-12-08 ("take nothing into the core"). The offline case is served by the manual
  URL entry instead.

### D5 — Public MCP registries only

- 🟢 No catalog of our own.
- 🔴 Registry entries are self-published and carry no statement about who operates the
  endpoint. A search for the service returns only unrelated servers today, and a look-alike
  entry could be published tomorrow. No fields for test tools or tool effects. Rejected as
  the source of "official"; registries stay as the marked fallback.

## More Information

- Related: [ADR-0108](0108-outbound-url-rules-follow-the-trust-class-of-the-source.md)
  (OAuth only for public https servers), ADR-0139, ADR-0007, ADR-0168, ADR-0175, ADR-0206,
  ADR-0208, ADR-0398, ADR-0412. ADR-0238 set per-tool authority for agents; this record sets
  it for plugins.
- In work, referenced only: ADR-0419 (workflow incident and its causes, on the branch of the
  failure-alert change) and ADR-0420 (an operator process lets an agent write to directory
  people, #2567). The display of a workflow that uses such a plugin is
  [ADR-0417](0417-a-workflow-shows-its-steps-phases-and-typed-action-results.md).
- Drift noted while writing: the server-wide plugin MCP grant of migration
  `0012_plugin_mcp_grants.sql` had no record; this one states its rule and narrows it.
- Code today: `middleware/src/services/mcpRegistryClient.ts` (registry format),
  `middleware/src/services/pluginMcpHostService.ts` and
  `middleware/src/platform/pluginContext.ts` (`createPluginMcpAccessor`),
  `middleware/src/services/mcpGrantPolicy.ts`, `middleware/src/conductor/mcpActionInvoker.ts`,
  `middleware/src/conductor/builderCapabilities.ts` (`suggestedQuery`),
  `middleware/src/api/admin-v1.ts` (`SetupFieldType`).
- The confirmation for the shared sign-in in the existing dialog is fixed ahead of the wizard
  (`byte5ai/idaria-admin#61`).
