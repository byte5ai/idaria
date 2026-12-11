# 0418 — Remote MCP servers come from a curated Hub catalog; a plugin is granted named tools of a server closed to agents

- **Date:** 2026-12-08
- **Deciders:** Marcel Wege (owner, 2026-12-08: catalog only on the Hub, "take nothing
  into the core"; manual URL entry when the Hub is unreachable)
- **Replaces:** the plugin MCP grant that always covered the whole server (still valid on
  ordinary servers)

## Context

To connect an external service ("fetch the receipts from Pleo") an administrator had to know its MCP
server's address. Registries return unrelated hits; guessing `mcp.<domain>` invites typo domains. Once connected with a shared sign-in, a plugin's grant covered every tool, every
workflow could call every tool of a `service` server, and any agent could be granted any tool: one
connection made for one plugin became write access for the whole instance.

Which server is the vendor's, how does an administrator reach a tested connection, and what may use it?

## Considered Options

- **D1 — A curated catalog only:** lost: an entry is believed without looking at the
  server, so a wrong address is shown as checked.
- **D2 — The service's own metadata only:** lost as the source: it needs the host first,
  and metadata proves consistency, not that the vendor operates it. Kept as the check inside D3.
- **D3 — A curated catalog on the Hub, confirmed against the server's metadata.**
- **D4 — D3 plus a catalog copy in the kernel:** lost (owner: "take nothing into the core"): every
  correction needs a release and old instances keep stale addresses.
- **D5 — Public MCP registries only:** lost: entries are self-published, say nothing about
  who operates the endpoint and carry no tool effects. They stay as a marked fallback.

## Decision

Chosen option: **D3**, with a per-tool plugin grant on a server closed to agents:
"official" needs one accountable source, the kernel ships nothing vendor-specific, and a connection
made for one plugin should serve only that plugin's declared tools.

The Hub serves the curated catalog; the kernel keeps no copy. An entry is shown as the vendor's
only after the server's OAuth metadata matched it; registry hits and typed addresses stay visibly
different. A connect wizard, enforced by kernel routes, tests only the entry's reading tools. A
plugin declares the tools it needs (`mcp_dependencies`) and is granted those; a `plugin_only`
server is refused to agents and to direct workflow actions, which reach it only through the
plugin's code. Without the Hub, an administrator connects by URL, unlabelled.

## Consequences

- 🟢 **Good:** From a service's name to a tested connection; a sign-in made for one plugin serves
  only its declared tools; the test cannot write; the catalog changes without a release.
- 🔴 **Bad (accepted residual):** The Hub is a trust source for endpoints: whoever publishes the
  catalog decides which endpoint is shown as the vendor's. It is fetched over TLS, not signed; the
  metadata check, the administrator's sign-in and the read-only test bound a wrong entry's damage, they
  do not prevent it.
- 🔴 **Bad (accepted residual):** The catalog is curated by hand and goes stale. A tool the vendor
  adds counts as writing and cannot be granted on a `plugin_only` server until a plugin version
  declares it.
- 🔴 **Bad (accepted residual):** Tool list and `plugin_only` are in-process checks
  ([ADR-0411](0411-plugins-run-in-the-kernel-process-until-the-hub-opens-to-third-parties.md)): they
  bind honest code, not a malicious plugin. Installing a plugin is the trust decision.
- 🔴 **Bad (accepted residual):** "Reading" is the catalog's statement; a test tool wrongly listed
  as reading is called by the test.
- 🔴 **Bad (accepted residual):** Without the Hub, no recognition and no "checked" mark (air-gapped:
  manual path only), and the wizard cannot test a connected server.
- 🔴 **Bad (accepted residual):** A `plugin_only` server cannot serve an agent directly; lift the
  mark or connect the service twice.
- 🔴 **Bad (accepted residual):** The plugin grant has two shapes: server-wide on ordinary servers,
  by tool where a list is given and always on `plugin_only` servers.

## Rules

The rules that implement this decision: [PLG-88](../areas/plugin-platform-scopes.md#plg-88),
[PLG-89](../areas/plugin-platform-scopes.md#plg-89), [CON-7](../areas/conductor.md#con-7),
[MCP-42](../areas/mcp-catalog.md#mcp-42), [MCP-43](../areas/mcp-catalog.md#mcp-43),
[MCP-44](../areas/mcp-catalog.md#mcp-44), [MCP-45](../areas/mcp-catalog.md#mcp-45),
[MCP-46](../areas/mcp-catalog.md#mcp-46), [WUI-32](../areas/web-ui-admin.md#wui-32),
[WUI-17](../areas/web-ui-plugins.md#wui-17), [WUI-20](../areas/web-ui-plugins.md#wui-20).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
