# 0001 — Plugins are distributed as SHA-256-pinned ZIP packages through dumb plugin sources

- **Date:** 2026-06-03
- **Deciders:** Core maintainers
- **Replaces:** —

## Context

idaria is extended by plugins (capabilities, channels, integrations) that the kernel loads at run
time. Administrators must discover, install and update them, third-party and private ones included,
without rebuilding or redeploying the kernel, and must be able to run the whole system, plugin
distribution included, without a vendor-controlled service. Plugins are not all JavaScript
libraries, and an install must be checkable: the bytes installed are the bytes published.

How is a plugin packaged, distributed and installed?

## Considered Options

- **A — ZIP packages from a dumb plugin source, checked by a smart client in the kernel:** the plugin is
  built into one ZIP whose manifest carries id, version, licence and author; a source serves bytes
  plus an index; the kernel checks the SHA-256 the index lists and installs. Sources are
  administrator-managed and can be stacked (public plus private).
- **B — npm discovery and install at run time:** lost because it couples the product to npm's
  availability and trust model, excludes non-JavaScript and closed plugins, and installing arbitrary
  npm trees at run time is a large, hard-to-audit supply-chain surface.
- **C — Git clone and source build at install time:** lost because every host would need a build
  toolchain, installs are not reproducible, there is no natural integrity check, and it is slow and
  failure-prone in production.

## Decision

Chosen option: **A**, because the source stays trivial to self-host (anything that serves bytes,
object storage or a local directory, will do), it is neutral to the language a plugin is written in,
private plugins work by construction, and the integrity check does not depend on npm.

A plugin is a ZIP with its dependencies vendored; installing it is one download plus unpack, with no
dependency resolution at install time. The source only serves bytes and an index; verification and
unpack live in the kernel. A download is accepted only when its SHA-256 matches the index. "Signed"
in this record's original wording means pinned by SHA-256: there is no publisher signature and no
trust root, and the catalogue and the store page show every plugin as unsigned. Publisher-signed
packages are a roadmap item. The manifest, not `package.json`, is the canonical source of id,
version, licence and author, and a published version never changes in place: a change ships as a new
version.

## Consequences

- 🟢 **Good:** Installing is a single checked download plus unpack.
- 🟢 **Good:** Private and commercial plugins are first-class: they live in a source the administrator
  controls, next to the public one, and the idaria Hub and an air-gapped install use the same
  mechanism.
- 🔴 **Bad (accepted residual):** Integrity rests on the SHA-256 in the source index and on the
  transport, without a publisher signature. The download is pinned to the source's host and port,
  not its scheme: an `http://` source, or an `http://` download URL listed by an `https://`
  source, is fetched in clear, with the source's bearer token when one is configured.
- 🔴 **Bad (accepted residual):** Plugin authors must run a packaging step that vendors dependencies
  into the ZIP instead of relying on a package manager to resolve them.
- 🔴 **Bad (accepted residual):** Authors and tooling must treat the manifest as the source of truth
  for licence, author and version, not `package.json`.

## Rules

The rules that implement this decision: [PLG-1](../areas/plugin-platform.md#plg-1),
[PLG-3](../areas/plugin-platform.md#plg-3), [PLG-4](../areas/plugin-platform.md#plg-4),
[WUI-17](../areas/web-ui-plugins.md#wui-17).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
