# 0007 — Client ID Metadata Documents coexist permanently with manual OAuth clients

- **Date:** 2026-07-30
- **Deciders:** idaria maintainers
- **Replaces:** —

## Context

idaria's MCP OAuth 2.1 + PKCE stack obtained the OAuth client it presents to an authorization
server in two ways: RFC 7591 Dynamic Client Registration (DCR), or a client an administrator registers
once per issuer by hand. The MCP authorization spec now deprecates DCR, on a 12-month clock, in
favour of Client ID Metadata Documents (CIMD): the `client_id` is an https URL the authorization
server itself fetches. Issue #546 framed CIMD as "the enterprise answer" and the manual client as a
stopgap. Should CIMD become the default and the manual path be sunset?

## Considered Options

- **A — CIMD as one link in an explicit, ordered chain; the manual client stays permanently.**
- **B — CIMD as the default, manual deprecated behind a compatibility flag:** lost because it
  deprecates the only mode Microsoft Entra ID and Okta can use. Those IdPs, the real ones in
  enterprise instances, do not support CIMD and work with pre-registered app registrations, so
  for them the manual client is the protocol-correct path, not a workaround.
- **C — A vendor-hosted (byte5) metadata relay, so every install gets a working `client_id`
  regardless of inbound reachability:** rejected outright. Every customer's `client_id` would be a
  URL on a byte5 domain, so every customer's OAuth client would identify byte5 to that customer's
  identity provider, and byte5 would sit in the customer's authorization path. It is not offered by
  default and not planned.

## Decision

Chosen option: **A**, because CIMD removes a registration step where it works without breaking
the IdPs and the installs where it cannot work. CIMD inverts the network direction: every other
mode only needs idaria to reach out, while CIMD needs the identity provider to reach in and fetch a
URL on idaria's own host. Many installs are on-premises or behind a firewall with no inbound HTTPS
route at all, so a design that needs one cannot be the only path.

The client is acquired by one ordered chain: a stored client, then CIMD, then DCR (still working,
with a deprecation notice), then the manual per-issuer client, otherwise the administrator is asked to
register one. CIMD is tried only when the authorization server advertises support, a public origin
is configured, and the document is verifiably reachable; any failing condition makes the chain
fall through, never fail. The metadata URL comes from explicit configuration of a public https
origin and never from the request, so an unconfigured install lands in a clean degraded state
instead of publishing a `client_id` no provider can fetch. A CIMD client is public: the document
is world-readable, carries no secret, and PKCE alone protects the exchange. One install serves one
organization, and its MCP OAuth clients are keyed by issuer alone, so a CIMD `client_id`
identifies the install as a whole.

## Consequences

- 🟢 **Good:** CIMD removes the app-registration step at MCP-native brokers without changing
  anything for IdP-backed servers.
- 🟢 **Good:** A firewalled install degrades cleanly: the metadata endpoint answers with an
  actionable message, and the manual path keeps working untouched.
- 🟢 **Good:** DCR keeps working with a deprecation notice, so no broker breaks on our timeline.
- 🔴 **Bad (accepted residual):** Three acquisition modes are more surface than two; mitigated by
  one ordered chain and by showing the resolved mode and its reason in the UI.
- 🔴 **Bad (accepted residual):** Reachability cannot be proven from inside the process; only the
  IdP's own network can answer it. The probe checks the conditions that make the answer
  definitely "no" and treats a "yes" as a strong necessary condition, not a guarantee.

## Rules

The rules that implement this decision: [AUT-12](../areas/auth-secrets.md#aut-12),
[MCP-40](../areas/mcp-oauth.md#mcp-40), [MCP-41](../areas/mcp-oauth.md#mcp-41),
[WUI-31](../areas/web-ui-admin.md#wui-31).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
