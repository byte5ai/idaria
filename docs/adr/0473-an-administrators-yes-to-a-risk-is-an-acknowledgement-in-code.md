# 0473 — An administrator's yes to a risk is an acknowledgement in code and schema

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), kernel maintainers
- **Replaces:** the code name `ack` for an administrator's explicit yes to the risk verdict of a
  skill, an MCP tool or a plugin package

## Context

When a scan gives a skill, an MCP tool or a plugin package a risk verdict, an administrator can
accept the risk explicitly. The code called that an `ack`: two tables, three columns, the routes
and the fields of a grant. The glossary says acknowledgement and keeps it apart from two
neighbours: an approval (a person's yes at a workflow step) and the privacy evidence, whose
stored record has the code name `receipt`. The German UI had used "Quittung" for both the yes and
the record. The owner decided on 2026-12-11 that the code follows
([ADR-0464](0464-the-glossary-keeps-industry-english-and-one-word-per-thing.md)) as a hard cut.
What is renamed, and does `receipt` change with it?

## Considered Options

- **A — `ack` for the administrator's yes becomes `acknowledgement`; `receipt` stays.**
- **B — Rename `receipt` to `evidence` in the same change:** lost because the record is
  hash-chained and signed, its name is in the plugin API and the administrator routes, and
  the glossary leaves that code name open.
- **C — Keep `ack`:** lost because the abbreviation is also used for other things (a WebSocket
  ack, pacing), and the routes are read by administrators.

## Decision

Chosen option: **A**.

The administrator's yes is an acknowledgement: the two tables of acknowledged verdicts, the
columns of who acknowledged what and when, the routes (`…/verdict/acknowledgement` for skills,
MCP tools and store plugins, answering `{ acknowledgement }`), the grant fields that say whether
a risk is acknowledged and whether that has gone stale, the error codes and the audit action.

One core migration renames the tables, their constraints and indexes and the columns. An
acknowledgement keeps its row, its content hash and its time; no administrator has to acknowledge
again.

Frozen or kept, pinned by a test:

- **Every `receipt` name:** privacy evidence, not an acknowledgement.
- **Other acknowledgements** that are not an administrator's yes to a risk: acknowledging an
  incident, an agent's reaction `acknowledge`, protocol acks.
- **Audit rows** written before keep `mcp_server.verdict_ack`.

## Consequences

- 🟢 **Good:** The yes to a risk, the approval of a step and the privacy evidence have three
  names in code as in the product.
- 🔴 **Bad:** Breaking for idaria Admin (routes, fields, codes).
- 🔴 **Bad (accepted residual):** No rollback across the migration; an older kernel fails on the
  verdict tables.
- 🔴 **Bad (accepted residual):** The privacy evidence keeps the code name `receipt`; product
  word and code name differ there until that rename is decided.

## Rules

The rules that implement this decision: [MCP-49](../areas/mcp-servers.md#mcp-49),
[DOC-31](../areas/product-docs.md#doc-31).

## Changes
