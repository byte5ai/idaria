# 0143 — The public MCP endpoint is stateless, dark by default, and a key reaches only the tools an administrator named

- **Date:** 2026-11-25
- **Deciders:** idaria maintainers; issue #542 (wave W2-3 of the MCP 2026-07-28 readiness work),
  implemented in #550
- **Replaces:** —

## Context

idaria consumes MCP servers; issue #542 asked for the other direction, idaria's own tools offered
to an external MCP client. The kernel already had a local MCP server, but it binds loopback,
authenticates one static bearer and exposes the whole process-wide tool registry, with no
per-agent or per-caller allowlist. This is the surface with the largest blast radius in the MCP
cluster: a read problem must never become a grant, several instances behind a load balancer must
serve any request, and even a tool name a caller cannot use discloses which integrations an
install runs. On what footing may the tool layer, write tools included, be reachable from the
internet?

## Considered Options

- **A — A separate public server:** stateless Streamable HTTP, mounted only when enabled, four
  independent gates and a per-key binding an administrator writes.
- **B — A flag that binds the local loopback server publicly:** least code; lost because its trust
  boundary is "any local process that can read the bearer file", and none of that transfers to an
  internet route. The dangerous default would be one boolean away.
- **C — Stateful MCP sessions with per-session authorization:** fewer handshakes for chatty
  clients; lost because it needs session affinity behind a load balancer and server-side state to
  expire and protect.

## Decision

Chosen option: **A**, because it is default deny at every step, needs no sticky sessions, and
shares one key store and one revoke with the public chat API.

The public MCP endpoint does not exist until an administrator enables it: disabled, no route is mounted
at all, which is stronger than one that answers 403. When enabled it is one route,
`POST /api/v1/mcp`, and every request is answered on its own, without `initialize` and without a
session. A request passes four gates in order: a valid API key of the public API (the endpoint can
only verify keys, never mint or revoke them); an enabled binding that ties the key to one agent;
the tool named in that binding by exact name and advertised by that agent; and the scope
`mcp:list`, `mcp:invoke`, plus `mcp:write:<tool>` for each write tool, which `*` never grants. The
scope and the binding live in different stores with different write paths, so one mistake is not
enough. `tools/list` returns exactly what the key can call, never a catalogue. Bodies, call time,
concurrency and writes per binding are budgeted; an idempotency key gives retry safety, not
exactly-once. Every call and refusal is audited under the key, without arguments or results; a scope
refusal of `tools/list` is recorded in the key's usage log only, not the call log.

## Consequences

- 🟢 **Good:** Integration-backed and write tools stay unreachable until an administrator names them for
  one key.
- 🟢 **Good:** Any instance serves any request; no sticky sessions.
- 🔴 **Bad (accepted residual):** Idempotency is process-local: two requests with the same
  idempotency key can both run on different instances.
- 🔴 **Bad (accepted residual):** A revoked or changed binding can stay visible in a client's
  cached tool list for up to 60 s; the call itself is checked every time.
- 🔴 **Bad (accepted residual):** Building a server per request costs more than a pooled session,
  and the stateless transport lifecycle is copied from the loopback server, not shared with it.

## Rules

The rules that implement this decision: [MCP-29](../areas/mcp-public.md#mcp-29),
[MCP-30](../areas/mcp-public.md#mcp-30), [MCP-31](../areas/mcp-public.md#mcp-31).

## Changes

- 2026-12-14, #3032 (#2908): the `tools/list` refusal is logged per key only; the key's usage log
  already audits it.
