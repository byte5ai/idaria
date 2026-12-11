# 0454 — "System function" replaces "system module" as the product term

## Status

Proposed

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), glossary of 2026-12-08 (Confluence "idaria - Glossar", proposal PR #2666)
- **Supersedes:** the term "system module" / "Systemmodul" in the vocabulary of [ADR-0014](0014-plugins-are-only-the-delivery-form.md), [ADR-0215](0215-system-modules-use-the-kernel-provider-pool.md) and [ADR-0413](0413-a-system-module-brings-no-model-facing-tools.md). Their rules stay.

## Context and Problem Statement

The glossary called idaria's own infrastructure "system module" / "Systemmodul". The UI
used the word for three things: the infrastructure, the base set of the instance default
("Basis-Module") and, as "Erweiterung", an old plugin kind. "Module" also suggests
something an administrator adds or removes, while part of this infrastructure is built
into the kernel. What is the infrastructure called towards people?

## Decision Drivers

- One word per thing ([ADR-0453](0453-the-glossary-keeps-industry-english-and-one-word-per-thing.md)).
- The word must hold whether the infrastructure is built in or delivered as a plugin.
- "Plugin" stays only the delivery form (ADR-0014).

## Considered Options

- **A — Keep "system module".**
- **B — "System function" / "Systemfunktion".**
- **C — "Extension" / "Erweiterung".**

## Decision Outcome

Chosen option: **B**.

- **System function** ("Systemfunktion") is infrastructure of idaria itself that serves all
  agents and administrators, whether built into the kernel or delivered as a plugin:
  Conductor, memory, fact check, idaria Proof.
- The plugin kind is shown in the store as "System". "Basis-Module" becomes
  "Grundausstattung". "Erweiterung" and the plugin kind "Agent" leave the store filter.
- **The rules of the earlier records stay, read with the new word:** a plugin is only the
  delivery form (ADR-0014); system functions use the kernel provider pool (ADR-0215); a
  system function brings no model-facing tools (ADR-0413).
- **Code:** the plugin kind `extension` goes away (decided; it was already retired by
  ADR-0014 and is still accepted today). Whether the manifest kind `system-module` becomes
  `system-function` is open. Both are changes of the manifest contract and come in a pull
  request of their own with their own ADR. This record renames no identifier.

### Consequences

- 🟢 **Good:** one word for the infrastructure, independent of how it is delivered.
- 🔴 **Bad:** the manifest kind stays `system-module` for now, so product word and kind
  differ.
- ⚪ **Neutral:** ADR-0014, ADR-0215 and ADR-0413 keep their wording; only their status line
  points here. ADR-0366 ("base modules") is read with "Grundausstattung".

## Pros and Cons of the Options

### A — Keep "system module"

- 🟢 Matches the manifest kind.
- 🔴 Keeps the three meanings in the UI apart only by context.

### B — "System function"

- 🟢 Says what it is for, not how it is packaged.
- 🔴 Differs from the manifest kind until that is decided.

### C — "Extension"

- 🔴 The retired plugin kind; says nothing about being infrastructure.

## More Information

- [`docs/terminology.md`](../terminology.md) carries the terms; its sections "Naming rules",
  "Split words", "Retired terms" and "Open points" are the working form of this record.
- Order of the change: glossary (this pull request), then the UI texts in
  `byte5ai/idaria-admin` (`messages/de/`, `messages/en/`) with a pin bump here, then the
  code, one pull request per term, with an ADR where a contract is touched (plugin-api,
  channel-sdk, manifest kinds, HTTP fields, migrations).
