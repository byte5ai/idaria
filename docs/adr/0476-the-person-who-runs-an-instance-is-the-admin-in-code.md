# 0476 — The person who runs an instance is the admin in code; the session routes are under `/api/v1/admin`

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), kernel maintainers
- **Replaces:** the code name `operator` for the administrator: the route prefix
  `/api/v1/operator`, the plugin API's session accessor, two kernel services and the stored
  values

## Context

The glossary calls the person who runs an instance the administrator
([ADR-0464](0464-the-glossary-keeps-industry-english-and-one-word-per-thing.md)). The code said
`operator`: the prefix of every session route, the accessor through which a plugin learns who is
signed in, two kernel services, an environment variable and a dozen stored values. The owner
decided on 2026-12-11 that the code follows as a hard cut. `/api/admin` already exists: the
bearer-token surface for automation. One path under the old prefix is registered outside the
instance: the redirect URI of the MCP OAuth flow, entered at third-party authorization servers.
What is the code word, where do the routes go, and which names cannot move?

## Considered Options

- **A — Code word `admin`, prose "administrator"; every session route moves to `/api/v1/admin`;
  names registered or signed outside the kernel's reach stay.**
- **B — Keep the old prefix as an alias:** lost because two prefixes mean two entries in every
  route guard and public-path list, for as long as one client uses the old one.
- **C — Move the OAuth callback too:** lost because every MCP server registered with the old
  redirect URI would refuse the flow until someone re-registers it there.
- **D — `administrator` as the code word:** lost for length; the product name "idaria Admin"
  already carries the short form.
- **E — Merge with `/api/admin`:** lost because that surface authenticates by token, not by
  session, and has its own throttle.

## Decision

Chosen option: **A**.

Every route `/api/v1/operator/<rest>` is `/api/v1/admin/<rest>`. One clash is resolved by moving:
skill promotion is at `/api/v1/admin/skill-promotions`. The plugin API gives a plugin the admin
session (`ctx.adminSession`, refusal `admin_session.unavailable`); the kernel services are
`adminJobs@1` and `adminDirectSend@1`; the setup audience of a plugin setting is `admin`; the
stored values that named who acted (`admin_job`, `admin_override`, `admin_grant`, `admin_cancel`)
follow.

One core migration renames the table of direct sends and rewrites the stored values with their
checks. Before the plugins start, the kernel rewrites `installed.json`: the origin of an install
and the key of the AI disclosure note, so the note an administrator wrote survives. A manifest
that names an old service or audience is refused by name; the old environment variable for the
daily model-call budget of admin tools stops the kernel at start.

Frozen, each pinned by a test:

- **`/api/v1/operator/mcp-oauth/callback`:** the redirect URI registered at third-party
  authorization servers. The path, its place on the closed list of public paths and the reserved
  root above it stay.
- **The keys `operatorClearedFields` and `operator_setting` of the privacy evidence:** the
  record is hash-chained and signed; old and new records carry them.
- **The key `operator` of the shared MCP token.** Per-user keys are opaque subjects of an
  identity provider, so no other literal is provably free of a collision.
- **The old name of the direct-send table** stays reserved from plugin SQL.
- **`/api/admin`**, the token surface, stays apart from `/api/v1/admin`.

Audit rows and the recorded actor of a Conductor step keep the words of their time. "Operator" in
other senses (a query, shell or formula operator) is untouched.

## Consequences

- 🟢 **Good:** Routes, plugin API and stored values use one word for the person; the UI's name
  and the route prefix agree.
- 🔴 **Bad:** Breaking for idaria Admin (every route), for every plugin that uses the session
  accessor or the two services, and for scripts against the old prefix.
- 🔴 **Bad (accepted residual):** No rollback across the migration; an older kernel cannot read
  the new names.
- 🔴 **Bad (accepted residual):** `/api/admin` and `/api/v1/admin` differ only by the version
  segment and by how they authenticate; the area spec keeps them apart.
- 🔴 **Bad:** The old word stays in one public path, three stored keys and the audit log.

## Rules

The rules that implement this decision: [AUT-57](../areas/auth-api.md#aut-57),
[AUT-58](../areas/auth-api.md#aut-58), [PLG-135](../areas/plugin-platform-data.md#plg-135),
[DOC-31](../areas/product-docs.md#doc-31).

## Changes
