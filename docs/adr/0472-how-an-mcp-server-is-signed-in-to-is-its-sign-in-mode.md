# 0472 — How an MCP server is signed in to is its sign-in mode in code and schema

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), kernel maintainers
- **Replaces:** the code name `delegation` for the setting that says whether an agent signs in to
  an MCP server as the user it works for or with one shared sign-in

## Context

An MCP server is either signed in to per user (the agent uses the identity of the person it works
for) or with one shared service sign-in. The code called the setting `delegation`. idaria has no
delegation between agents ([ADR-0018](0018-consultation-instead-of-delegation.md)), and the
glossary retired the word: the product says "sign-in as the user". The owner decided on
2026-12-11 that the code follows
([ADR-0464](0464-the-glossary-keeps-industry-english-and-one-word-per-thing.md)) as a hard cut.
What is the setting called, and do its two stored values change?

## Considered Options

- **A — The setting is the sign-in mode; its two values stay.**
- **B — `sign_in_as_user` as a boolean:** the glossary's candidate, lost because the setting has
  two named values and a boolean would need a migration of every row's meaning.
- **C — Rename the values too:** lost because `per_user` and `service` already say what they
  mean; rewriting them re-decides nothing and risks a server changing mode.
- **D — Accept the old request field for a release:** lost; a client that sends a field the
  kernel drops would believe it changed the mode.

## Decision

Chosen option: **A**.

The column, the administrator route (`PUT …/mcp-servers/:id/sign-in-mode`), the request and
answer fields, the recommended mode of a catalog entry, the error codes and the audit action say
sign-in mode. The values `per_user` and `service` are unchanged, and so is the rule that
switching a server to a shared sign-in needs a confirmation.

A request that still sends the field `delegation` is refused by name and nothing is stored. A
catalog entry that still carries the old key is refused as a format error with the key to write.
One core migration renames the column and its check; no row changes, so a server that asked every
caller to sign in still does and a shared one stays shared.

Frozen or kept, pinned by a test:

- **The values `per_user` and `service`**, stored in every row.
- **Microsoft's "delegated" permissions and tokens:** the name of a third party's concept.
- **Audit rows** written before keep the old action and the old key in their before and after.

## Consequences

- 🟢 **Good:** The word "delegation" is gone from the MCP surface; the setting says what it sets.
- 🔴 **Bad:** Breaking for idaria Admin and for the Hub catalog, whose entries carry the
  recommended mode.
- 🔴 **Bad (accepted residual):** No rollback across the migration. An older kernel reads the
  missing column as `per_user`: shared servers stop working for routines and workflows.
- 🔴 **Bad:** The audit log holds two spellings of one action.

## Rules

The rules that implement this decision: [MCP-48](../areas/mcp-oauth.md#mcp-48),
[DOC-31](../areas/product-docs.md#doc-31).

## Changes
