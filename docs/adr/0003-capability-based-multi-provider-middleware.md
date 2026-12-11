# 0003 — Services are capabilities: an empty kernel, one active provider per capability, reached only by manifest declaration

- **Date:** 2026-06-03
- **Deciders:** Core maintainers; declaration gate and provider rule by the idaria maintainers
  (epic #470, OM-87)
- **Replaces:** the open service locator, in which any installed plugin could resolve any service

## Context

The kernel needs many concrete services: a language model, embeddings, a knowledge-graph store,
diagram rendering, document generation. Wired in as hard dependencies, they would tie the kernel to
one vendor and make every extension a kernel change. Once services were registered by name, the
registry was a bare locator: any installed plugin could take the administrator's database pool or a raw
model client without a manifest line and without anything in the install dialog, and nothing said
which provider answers when two plugins provide the same capability.

How does the kernel depend on services, who may resolve one, and which provider answers?

## Considered Options

- **A — Capability registry with one active provider per capability, reached by manifest
  declaration:** each service is a named capability with a typed interface; plugins provide and
  consume it; a plugin's declaration is its grant.
- **B — One hard-coded provider per service, compiled into the kernel:** lost because it couples the
  kernel to vendors, cannot be self-hosted on another stack, and every swap edits the kernel.
- **C — Several active providers per capability, selected by configuration:** the choice of
  2026-06; ended because every consumer would need a selection rule while consumers ask for one name
  and expect one object. Per-agent model choice, its main reason, is served by the model catalogue
  instead.
- **D — Keep the open locator and trust installed plugins:** lost because any plugin would hold the
  administrator's database pool and raw model clients.
- **E — Police callers inside the registry itself:** lost because the kernel resolves its own
  services through the same registry, and a registry that polices its callers cannot serve both.

## Decision

Chosen option: **A**, because the kernel stays empty and vendor-neutral, each service is swappable and
fakeable in isolation, plugins deliver providers through the normal plugin mechanism
([ADR-0001](0001-plugin-distribution-via-signed-zip.md)), and a plugin's reach is readable from its
manifest before install.

The kernel boots with no mandatory provider; an administrator assembles an instance by installing plugins.
A plugin resolves a service only if its manifest declares it (`requires`, `optional_requires`, or
`provides` while it holds the registration); an undeclared read fails with a message naming the
manifest field that would grant it. Some names, such as raw model clients and the Privacy Shield's
field samples, no declaration buys. Only one provider of a capability is active: at boot the older
install wins and the younger plugin is dropped whole with a named conflict, so a collision
costs one plugin, not the boot. Wrapping the current provider (`replace`) is the one sanctioned
stacking. Several language-model providers coexist only through the model catalogue, outside this
registry. Undeclared uses found by the audit of 2026-08-20 are grandfathered on a dated, closed
allowlist that is drained by declaring them.

## Consequences

- 🟢 **Good:** A plugin's reach is its manifest; a provider collision names both sides.
- 🔴 **Bad (accepted residual):** Every service call goes through resolution, and a misconfigured
  install can boot with an unsatisfied optional capability that only fails when first used.
- 🔴 **Bad (accepted residual):** Capability interfaces are a public contract; changing one breaks
  every provider.
- 🔴 **Bad (accepted residual):** Alternative backends of one capability (several embedding,
  knowledge-graph and memory providers ship in the image) are mutually exclusive; switching means
  uninstalling one.
- 🔴 **Bad (accepted residual):** The allowlist is keyed by plugin id, which is not a credential; its
  bundled half applies only to packages of bundled origin, and its Hub half is drained. The
  privacy-redaction capability is registered under a key that differs from its name, so that pair
  cannot be declared and stays allowlisted.
- 🔴 **Bad (accepted residual):** Asking whether a provider exists stays ungated; it reveals only that.

## Rules

The rules that implement this decision: [PLG-5](../areas/plugin-platform.md#plg-5),
[PLG-6](../areas/plugin-platform.md#plg-6), [PLG-7](../areas/plugin-platform.md#plg-7),
[MOD-16](../areas/models-gateway.md#mod-16).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
