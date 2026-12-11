# 0465 — "System function" replaces "system module" as the product term

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), glossary of 2026-12-08 (proposal PR #2666)
- **Replaces:** the product term "system module" / "Systemmodul" in the vocabulary of
  [ADR-0014](0014-plugins-are-only-the-delivery-form.md); its rules stay

## Context

The glossary called idaria's own infrastructure "system module" / "Systemmodul". The UI used the
word for three things: the infrastructure, the base set of the instance default ("Basis-Module")
and, as "Erweiterung", an old plugin kind. "Module" also suggests something an administrator adds
or removes, while part of this infrastructure is built into the kernel. Each thing gets one word
([ADR-0464](0464-the-glossary-keeps-industry-english-and-one-word-per-thing.md)), the word must
hold whether the infrastructure is built in or delivered as a plugin, and "plugin" stays only the
delivery form (ADR-0014).

What is the infrastructure called towards people?

## Considered Options

- **A — "System function" / "Systemfunktion".**
- **B — Keep "system module":** matches the manifest kind, but lost because the UI keeps its three
  meanings apart only by context.
- **C — "Extension" / "Erweiterung":** lost because it is the name of the removed plugin kind and
  says nothing about being infrastructure.

## Decision

Chosen option: **A**, because it says what the thing is for, not how it is packaged.

A **system function** ("Systemfunktion") is infrastructure of idaria itself that serves all agents
and administrators, whether built into the kernel or delivered as a plugin: Conductor, memory,
fact check, idaria Proof. The store shows the plugin kind as "System". "Basis-Module" becomes
"Grundausstattung". "Erweiterung" and the plugin kind "Agent" leave the store filter.

The rules about these plugins stay and are read with the new word: a plugin is only the delivery
form, a system function delivered as a plugin uses the kernel's provider pool, and it brings no
tools a model sees.

The manifest kind stays `system-module` for now; whether it becomes `system-function` is open.
That is a change of the manifest contract and comes in a pull request of its own with its own
ADR. The plugin kind `extension` is removed
([ADR-0458](0458-the-plugin-kind-extension-is-gone.md)). This record renames no identifier.

## Consequences

- 🟢 **Good:** One word for the infrastructure, independent of how it is delivered.
- 🔴 **Bad (accepted residual):** The manifest kind stays `system-module`, so product word and
  kind differ until that point is decided.

## Rules

The rules that implement this decision: [DOC-26](../areas/product-docs.md#doc-26).

## Changes
