# 0463 — A named set of people is a group in code, its people are members; `group:` replaces `role:`

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), kernel maintainers
- **Replaces:** the code name `role` for a named set of people and `holder` for its people, in
  principals, Conductor, audience grants and access-scope bindings (the code part of
  [ADR-0424](0424-a-plugin-declares-access-scopes-the-operator-binds-them-to-people-and-groups.md))

## Context

The product says "group" for a named set of people an administrator keeps. The code said `role`:
the principal `role:<key>`, the Conductor tables and routes, audience grants, the channel SDK
types; its people were "holders". `role` also means an account role, a model role, a database role
and an agent's job. The owner decided on 2026-12-11 that the code follows the glossary
([ADR-0464](0464-the-glossary-keeps-industry-english-and-one-word-per-thing.md)) as a hard cut.
`group:` is already the written form of another thing: the owner scope of a skill or a memory
partition that belongs to a Teams team.

What is the principal called, what happens to stored principals, and can the two `group:` forms
meet?

## Considered Options

- **A — Hard cut: `group` and `member` everywhere, stored data migrated, the old spelling
  refused.**
- **B — Rename the code, keep reading `role:<key>` as an alias:** lost because two spellings of
  one principal stay in storage and in every comparison.
- **C — Keep `role` in code:** lost because the word keeps five meanings.
- **D — Another prefix (`people:<key>`):** lost because it is a third word for the thing.

## Decision

Chosen option: **A**.

A principal is a user or a group, written `user:<id>` or `group:<key>`; a group's people are its
members. The Conductor routes, the audience-grant routes, the channel SDK and the targeted-send
result of the plugin API say so. "Holder" stays where it never meant a group: whoever may answer
an open human step, the recipient of one delivery, the holder of a lock.

Stored tables, columns, principals, workflow graphs and template manifests are migrated. The old
spelling is refused by name where an author meets it (a workflow graph, a template, a targeted
send, a binding) and never rewritten on load. Audit rows written before keep their action.

`/conductors/groups` is now a reserved path. A live workflow with that slug is renamed by the
migration and the rename is written to the start log. Refusing the update lost: no version can
change a slug, so only hand-written SQL could have unblocked it.

The two `group:` forms cannot meet: they are different types with different parsers, stored in
different columns, and no code compares one with the other. Whether a skill's group and a
Conductor group should be one thing is a separate decision.

## Consequences

- 🟢 **Good:** One word in product, API, database and code; `role` in code is always one of its
  other meanings.
- 🔴 **Bad (accepted residual):** No rollback past the migrations; the upgrade notes ask for a
  database backup first.
- 🔴 **Bad:** Every consumer switches with the kernel: the Operator UI, channel plugins, plugins
  that ship Conductor templates, the dev platform.
- 🔴 **Bad (accepted residual):** Addresses outside the kernel that carry a renamed workflow slug
  stop working.
- 🔴 **Bad (accepted residual):** A plugin that hands a scope string to a targeted send gets "no
  members" instead of "not a principal": a worse message, not a wrong recipient.

## Rules

The rules that implement this decision: [AUT-39](../areas/auth-gates.md#aut-39),
[AUT-56](../areas/auth-gates.md#aut-56), [CON-13](../areas/conductor-runs.md#con-13),
[CON-40](../areas/conductor-runs.md#con-40), [CON-41](../areas/conductor-runs.md#con-41),
[DOC-30](../areas/product-docs.md#doc-30).

## Changes
