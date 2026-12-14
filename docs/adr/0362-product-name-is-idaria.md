# 0362 — The product name is idaria: a hard cut with a one-time instance migration

- **Date:** 2026-11-29
- **Deciders:** Marcel Wege (owner decisions of 2026-11-29)
- **Replaces:** the product name omadia

## Context

The product is renamed from omadia to idaria. The old name sits in env vars, the npm scope, plugin
ids, cookies, webhook headers, a well-known path, mDNS, MCP tool prefixes, browser storage keys,
container images, compose names, desktop and mobile app ids, domains, repositories, database
objects and every document. No installation serves external users yet, which is the only reason a
clean answer is available now. Existing instances must keep their data, and the rename must be
repeatable, because open pull requests and the plugin repositories carry the old name too.

How far does the rename go, and what happens to installations that already exist?

## Considered Options

- **A — Hard cut, plus a one-time migration per existing instance:** cleanest end state, smallest
  long-term code; every consumer breaks at once and the migration must be right the first time.
- **B — Compatibility window with dual names:** lost because it needs dual reading of env vars,
  cookies, headers, ids and schemas, each with its own removal date and test matrix; such windows
  outlive their date, and it protects consumers that do not exist.
- **C — Rename only user-visible surfaces:** lost because administrators and plugin authors keep
  meeting the old name in env vars, ids, images and schemas, and the rename is later done again at
  higher cost.
- **D — Rename code and configuration, leave history (ADRs, changelog, specs) untouched:** lost
  because hundreds of documents would name a product that no longer exists, and the CI gate would
  need a large allowlist that hides real misses. History was renamed mechanically, brand token only.

## Decision

Chosen option: **A**, because the only reason to carry old names is a consumer that cannot change
at once, and there is none.

The product is `idaria`, lowercase in prose. Every technical name changes
without a window, and the kernel reads no old name. Existing instances move over through a
one-time migration, run once per instance, which is not kept as permanent compatibility code;
already-applied migration files are never edited, and hash-chained, signed evidence rows keep the
old plugin ids as data. Names that are inputs to signatures, key derivation or idempotency keys of
existing data keep the old brand on purpose, because renaming them changes no visible name and
destroys stored state. Azure objects of existing agents' Teams identities are found by immutable
names, so the name prefix is stored per identity: existing ones keep the old prefix, new and reset
ones get the new one (a single kept constant was rejected, because it would name every new agent's
objects with the old brand). A CI gate keeps the old name out of tracked files outside an
allowlist, and a re-runnable codemod is the source of the rename for this repository, the plugin
repositories and open pull requests. Git history, tags, published releases, closed issues and
pull-request text, and the side repositories not yet renamed keep the old name.

## Consequences

- 🟢 **Good:** One name in code, configuration, UI, docs and infrastructure; no alias code to carry.
- 🟢 **Good:** The migration runs once and can then be deleted; the gate stops the old name from
  creeping back through copy-paste or old branches.
- 🔴 **Bad (accepted residual):** Existing desktop installs must be reinstalled: the new app id has
  no auto-update bridge from the old one.
- 🔴 **Bad (accepted residual):** Administrators rename env vars on upgrade; an old name is silently
  ignored. Sessions are invalidated once by the new cookie name.
- 🔴 **Bad (accepted residual):** Registered OAuth and CIMD clients and webhook receivers must be
  re-registered or updated; receivers that check the old headers or well-known path break until
  they do. Old container image names and the old hub domain stop being served.
- 🔴 **Bad (accepted residual):** Open pull requests conflict and are rebased by re-running the
  codemod; history searches need both names.

## Rules

The rules that implement this decision: [DOC-2](../areas/product-docs.md#doc-2),
[DOC-3](../areas/product-docs.md#doc-3), [DOC-4](../areas/product-docs.md#doc-4),
[DOC-5](../areas/product-docs.md#doc-5), [DOC-6](../areas/product-docs.md#doc-6),
[DOC-7](../areas/product-docs.md#doc-7), [DOC-21](../areas/product-docs.md#doc-21).

## Changes
- 2026-12-14, #3079: the one-time instance migration and its runbook are deleted, because every instance has run it
  (owner confirmation); an instance still on the old names needs the tool from git history.
