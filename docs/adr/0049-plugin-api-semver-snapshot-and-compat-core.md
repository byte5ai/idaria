# 0049 — The plugin SDK is versioned by its type surface and published to npm; `compat.core` is enforced where a package comes in

- **Date:** 2026-11-25
- **Deciders:** idaria maintainers (recorded retroactively from the code); publication to npm:
  Owner (byte5), 2026-12-07
- **Replaces:** an informational `compat.core`; an unpublished SDK

## Context

`@idaria/plugin-api` is the type contract every plugin compiles against. With plugins in their own
repositories, a breaking change surfaces at install time on someone else's instance, and a plugin
naming an export the host lacks fails at link time. `compat.core` was read, never enforced. With
the SDK on no registry, plugin repositories built against a sibling kernel checkout: a fresh clone
did not build, CI built against unpinned `main`. How does the contract change reliably, how do
plugins get it, and how does a host refuse a package it cannot run?

## Considered Options

- **A — SemVer over the exported type surface, a declaration snapshot, an enforced `compat.core`.**
- **B — Convention only:** lost; an administrator finds the break at install time.
- **C — Keep the SDK unpublished** (workspace, `file:` link, vendored declarations, a sibling
  checkout): the first choice, ended because it needs a full kernel build, pins nothing and leaves
  most repositories without CI.
- **D — Publish the SDK to public npm under `@idaria`.** First rejected because the build-time
  version is not the host's runtime one; still true, so the range check stays.
- **E — GitHub Packages:** lost; installing needs a token everywhere.
- **F — A checked-in declaration copy with a drift check:** lost; no JavaScript for tests, copied
  by hand.
- **G — Tarballs on kernel releases:** lost; no ranges, scope unclaimed. The fallback.

## Decision

Chosen options: **A** with **D**. A makes a break visible in its pull request and refuses an unrunnable
package before it is stored; D needs no credentials, ships the JavaScript tests import, and pins
versions.

A removal, rename, new parameter or narrowed type is a major; an addition or widening a minor; a
declaration snapshot fails CI on any unintended difference. `compat.core` is a range over the
host's plugin-api version, checked by every install path; a hand-kept list of minimum startable
versions stops installed plugins the kernel cannot start. Four SDK packages are published, only
by the release workflow, through npm trusted publishing with provenance, once the owner switches it
on; a published version never changes content. A plugin pins the SDK version equal to its
`compat.core` floor, still ships as a signed ZIP without `node_modules`
([ADR-0001](0001-plugin-distribution-via-signed-zip.md)) and runs against the host's copy. The
kernel never installs from npm.

## Consequences

- 🟢 **Good:** A contract change is a reviewable diff; an incompatible package is refused at the door.
- 🟢 **Good:** `npm ci` sets up a plugin repository; byte5 holds the scope.
- 🔴 **Bad (accepted residual):** The contract stays in major 1 only while every change is
  additive; plugins raise their `compat.core` floor and SDK pin together, by hand, only after
  the kernel release with the feature is published.
- 🔴 **Bad (accepted residual):** The minimum-startable list is hand-kept in the kernel and names
  plugin ids; the Hub index has no yank field.
- 🔴 **Bad (accepted residual):** An installed plugin whose range no longer admits the host still
  boots and fails at link time or first use.
- 🔴 **Bad (accepted residual):** A published version practically cannot be withdrawn, only
  deprecated.
- 🔴 **Bad (accepted residual):** Provenance proves where a version was built, not that it is
  harmless; a malicious dev dependency or lockfile change could alter the output. Lockfile review
  is the guard.
- 🔴 **Bad (accepted residual):** "Nobody publishes by hand" rests on npm settings (two-factor,
  token publishing off, few owners), not code.
- 🔴 **Bad (accepted residual):** The three other packages need the same version discipline; the
  content check enforces a bump, not the right kind.
- 🔴 **Bad (accepted residual):** Building plugins depends on the public npm registry (running
  them does not); the CI content check fails without it.

## Rules

The rules that implement this decision: [CIP-13](../areas/ci-process.md#cip-13),
[DEP-15](../areas/deployment.md#dep-15), [PLG-35](../areas/plugin-platform-services.md#plg-35),
[PLG-36](../areas/plugin-platform-services.md#plg-36),
[PLG-37](../areas/plugin-platform-services.md#plg-37).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
