# 0211 — stdio MCP servers run as their own OS user, out of reach of the kernel's secrets; the Compose stack ships them off

- **Date:** 2026-11-26
- **Deciders:** idaria maintainers (#1914); owner (byte5), 2026-11-27 (#2306) for the isolation
- **Replaces:** the stdio trust model of ADR 0139 and the Compose default it left open

## Context

A stdio MCP server is a child process of the kernel. Under the kernel's OS user it can read
the kernel's environment and data directory, enough to decrypt every stored secret, users'
OAuth tokens included (#1914), and a catalog entry runs third-party npm code nobody read. Existing
stdio installs must keep working, the kernel must stay unprivileged, and from-source runs and
the desktop app have no second OS user. How is a stdio child kept from the kernel's secrets,
and what happens where that is impossible?

## Considered Options

- **A — Accept and document the shared trust domain, ship Compose with stdio off:** chosen on
  2026-11-26 as it needed no privileged component; its trust model lost on 2026-11-27, because
  wherever stdio was on, a server could read every secret. Its Compose default stays.
- **B — Own OS user via `sudo` with one narrow rule in the image,** switched by the administrator
  setting `MCP_STDIO_RUN_AS`.
- **C — Root kernel spawning the child under another uid:** lost; any kernel bug becomes
  root.
- **D — Set-uid capabilities on the node binary:** lost; they allow becoming any user, root
  included, and a node child inherits them on exec.
- **E — A sandbox binary (bubblewrap, nsjail) per child:** lost; needs user namespaces or privileges
  Fly and many Docker hosts do not grant. Possible later behind the same launch.
- **F — Remove stdio:** lost; breaks every install using a local MCP server.

## Decision

Chosen option: **B**, with the Compose default of **A**: B removes the access while the
kernel stays unprivileged, keeps the child's environment off the command line, and costs one
package and one rule in the image.

Every stdio child gets a small curated environment plus its own server's configuration and
secrets, never the kernel's environment. On the container image it also runs as a dedicated
user that cannot read the data directory or the kernel's process; the kernel may start
commands as that user only. A configured switch that fails refuses the
connect: no silent fallback to the kernel's user. With the switch unset (from-source, desktop,
or by the administrator) a stdio server is inside the kernel's trust domain: saving one trusts that
code with every stored secret, and the operator UI says so. Compose ships stdio off; elsewhere the
built-in default stays on.

## Consequences

- 🟢 **Good:** On the container image a stdio server cannot read the kernel's keys or data;
  a broken switch refuses.
- 🔴 **Bad (accepted residual):** With stdio on and the switch unset, a stdio server can read every
  stored secret; on desktop and from-source runs isolation is the environment scrub only.
- 🔴 **Bad (accepted residual):** All stdio children share one run-as user: a hostile one can read
  the others' environments (secrets included), files and npm caches, and signal them. A user per server
  is the follow-up.
- 🔴 **Bad (accepted residual):** The child shares the container's network and CPU and can reach
  Postgres, sidecars and the kernel's port on loopback, without their credentials.
- 🔴 **Bad (accepted residual):** A server that used the kernel's data directory or home must
  get what it needs through its configuration.
- 🔴 **Bad (accepted residual):** A runtime forbidding setuid makes stdio refuse until it allows it
  or the switch is unset. The image grows by `sudo` (~2 MB); isolation relies on sudo's
  environment handling.
- 🔴 **Bad (accepted residual):** Other processes' command lines (no secrets) stay visible to the
  child; Fly Machines API socket reachability by non-root is unchecked.
- 🔴 **Bad (accepted residual):** A Compose administrator who used stdio servers must turn stdio on after
  the upgrade; until then they are refused on connect.

## Rules

The rules that implement this decision: [MCP-17](../areas/mcp-servers.md#mcp-17),
[MCP-18](../areas/mcp-servers.md#mcp-18), [MCP-19](../areas/mcp-servers.md#mcp-19),
[MCP-20](../areas/mcp-servers.md#mcp-20), [WUI-31](../areas/web-ui-admin.md#wui-31),
[DEP-11](../areas/deployment.md#dep-11), [DEP-12](../areas/deployment.md#dep-12).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
