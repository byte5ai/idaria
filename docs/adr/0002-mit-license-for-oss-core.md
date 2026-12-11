# 0002 — The open-source kernel is released under the MIT licence

- **Date:** 2026-06-03
- **Deciders:** Core maintainers
- **Replaces:** —

## Context

idaria is released as open source. The licence shapes who can adopt it, how plugins (commercial
ones included) may build on top, and how much friction enterprises face when they embed it. The
drivers: maximise adoption; let third parties build proprietary plugins without a copyleft
obligation; keep legal review short with a licence enterprise legal teams already approve; combine
cleanly with the permissive licences of the kernel's dependencies.

Which licence should the open-source kernel ship under?

## Considered Options

- **A — MIT:** short, permissive, ubiquitous; trivial compliance.
- **B — Apache-2.0:** permissive with an explicit patent grant; lost because its NOTICE and
  attribution mechanics add friction and it is marginally less ubiquitous for a small kernel.
- **C — AGPL-3.0:** strong copyleft over the network boundary, which would stop a closed hosted
  competitor; lost because network copyleft deters many enterprises and is incompatible with a
  commercial plugin ecosystem.

## Decision

Chosen option: **A — MIT**, because it imposes the least friction on adoption and on building
plugins, commercial ones included, is recognised at once by enterprise legal review, and matches
the permissive licensing of the surrounding ecosystem. The product's value lies in the agentic
platform and the hosted or managed experience, not in licence-enforced exclusivity, so copyleft
would cost adoption without protecting what matters.

The kernel is MIT. Its licence does not dictate plugin licensing: each plugin declares its own
licence in its manifest, and the signed-package distribution of
[ADR-0001](0001-plugin-distribution-via-signed-zip.md) also carries private plugins.

## Consequences

- 🟢 **Good:** Anyone can embed, fork and ship the kernel, closed-source products included, which is
  the right incentive for a young platform seeking adoption.
- 🟢 **Good:** Plugin authors license their plugins as they like; the kernel does not bind them.
- 🔴 **Bad (accepted residual):** No reciprocity: forks need not contribute improvements back, and
  a competitor could build a closed offering on the kernel.
- 🔴 **Bad (accepted residual):** No explicit patent grant, unlike Apache-2.0; patent protection
  rests on the implied licence only.

## Rules

The rules that implement this decision: [DOC-1](../areas/product-docs.md#doc-1),
[DOC-20](../areas/product-docs.md#doc-20).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
