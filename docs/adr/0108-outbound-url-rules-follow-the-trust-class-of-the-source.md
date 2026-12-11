# 0108 — Outbound requests: the rule follows who chose the URL; untrusted targets are checked at connect time

- **Date:** 2026-11-25
- **Deciders:** idaria maintainers (recorded retroactively from the code on main; connect-time
  guard #91, MCP OAuth guard #459, administrator outbound rule #1341 / #1342, Conductor webhooks #437)
- **Replaces:** —

## Context

The kernel opens connections to URLs from different sources: an administrator types an MCP
server endpoint, a third-party MCP server names its OAuth authorization server, a registry catalog
lists endpoints, a web-scanner plugin fetches whatever a user pasted, a Conductor workflow posts a
webhook. Each is a server-side request forgery vector toward loopback, the private network and the
cloud metadata address. One strict rule would forbid legitimate setups (an intranet MCP server, a
Compose service name); one loose rule would let a hostile authorization server collect
authorization codes on `127.0.0.1`. A check on the hostname alone is defeated by DNS rebinding.

Which rule applies to which outbound request, and when is the address checked?

## Considered Options

- **A — Rules by the trust class of whoever chose the URL, with a connect-time guard for untrusted
  sources:** strict where a stranger chose the URL, permissive where the administrator did; several
  rules to know; a new call site must pick its class consciously.
- **B — One strict rule, public https only, everywhere:** lost because it forbids the intranet MCP
  server and the Compose service name.
- **C — A hostname check before the request only:** lost because two lookups give two answers,
  public for the check and `169.254.169.254` for the fetch.
- **D — No in-process rule, rely on the instance's network policy:** lost because the desktop app
  and a default Compose install have none.

## Decision

Chosen option: **A**, because tokens, codes and secrets must never reach an address a third party
steered inward, while an administrator's intranet targets must keep working, and each trust class
gets one shared predicate.

- **A URL a stranger chose** (plugin `ctx.http` in `public-web` mode, Conductor webhooks and
  `webhook.post`, MCP OAuth and discovery traffic) may reach public addresses only. The check runs
  when the connection opens: the guard resolves the name, refuses if any address is non-public,
  fails closed on a lookup error and connects to exactly the address it checked. A cheaper https
  pre-check stays at these call sites for a better error; it does not enforce the boundary.
  Endpoints from a registry catalog keep the stricter public-https rule.
- **A URL the administrator configured** (an MCP registry, a manual `http`/`sse` MCP endpoint) is
  refused only for the cloud metadata pivot (link-local ranges, metadata addresses and
  hostnames); private ranges, Compose names and loopback stay allowed. It is checked on save and
  every connect, so a row saved before the rule existed is refused.
- **Plugins are confined first** to their declared and administrator-listed hosts, with any public host
  only for web-scanner plugins; the process-wide egress guard of
  [ADR-0017](0017-model-gateway-and-execution-contexts.md) applies the same permission to global
  network calls.
- **Brokered credentials** go only to their declared host and never follow redirects
  ([ADR-0102](0102-credential-broker-stamps-secrets-and-owner-only-asks.md)).
- **stdio is not a URL:** a stdio MCP server is a command the kernel starts, off with
  `MCP_STDIO_ENABLED=false`.

## Consequences

- 🟢 **Good:** OAuth codes, PKCE verifiers and refresh tokens cannot be steered to an internal
  address by a rebinding name.
- 🟢 **Good:** Intranet MCP servers and registries work without an escape hatch.
- 🔴 **Bad (accepted residual):** The administrator rule has a rebinding gap: the MCP SDK transports and
  the registry fetch resolve the name again on connect and expose no way to pin the checked
  address. Redirect handling there is the SDK's default, not an idaria control.
- 🔴 **Bad (accepted residual):** The administrator rule is a meaningful control only with stdio MCP
  servers off; with stdio on, the same administrator can start any process.
- 🔴 **Bad (accepted residual):** Two guard modules carry separately written address-range
  predicates.
- ⚪ **Neutral:** A pooled MCP connection is reused without a new check; changing the rule needs a
  restart.

## Rules

The rules that implement this decision: [AUT-10](../areas/auth.md#aut-10),
[AUT-11](../areas/auth.md#aut-11), [MCP-17](../areas/mcp-servers.md#mcp-17),
[PLG-12](../areas/plugin-platform.md#plg-12).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
