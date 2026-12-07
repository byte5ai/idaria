# 0405 — The plugin SDK packages are published to npm; plugins build against a pinned version and still run against the host's copy

## Status

Proposed

- **Date:** 2026-12-07
- **Deciders:** Owner (byte5), decision of 2026-12-07 on issue #2493
- **Supersedes:** in part [ADR-0049](0049-plugin-api-semver-snapshot-and-compat-core.md)
  (the statement that the package is `private: true` and not published, and the rejection of
  its option C) and [ADR-0158](0158-tag-only-automated-releases-with-two-phase-publish.md)
  (the statement that npm publishing is gated off until the scope is decided). Everything
  else in both records stays in force.

## Context and Problem Statement

About thirty plugin repositories compile against `@idaria/plugin-api` and, for channels and
plugin UIs, against `@idaria/channel-sdk` and `@idaria/plugin-ui-helpers`; the model
provider plugins compile against `@idaria/llm-provider-api`. None of these packages is on a
registry, so each repository points at a built core checkout in a sibling directory. Four
sibling names are in use (`../odoo-bot`, `../_idaria-main`, `../idaria`, `../middleware`),
wired by tsconfig `paths`, `file:` dependencies or hand-made symlinks. A fresh clone does
not build, only three repositories have CI that fetches the core, and those build against
an unpinned `main`. `scripts/plugin-sdk-setup.mjs` (#2436) made the sibling path stable but
kept the dependency on a full core build.

How does a plugin repository get the SDK it compiles and tests against, without a core
checkout, and without changing how a plugin is delivered or what it links against at
runtime?

## Decision Drivers

- A fresh clone of a plugin repository builds and tests with `npm ci`, locally and in CI,
  without credentials.
- Tests of channel plugins import SDK values, so declarations alone are not enough.
- A plugin is still delivered as a ZIP without `node_modules`
  ([ADR-0001](0001-plugin-distribution-via-signed-zip.md)) and links against the host's
  copy of the SDK at runtime; `compat.core` stays the only compatibility gate
  ([ADR-0049](0049-plugin-api-semver-snapshot-and-compat-core.md)).
- The `@idaria` npm scope is named in the `peerDependencies` of every plugin and must not
  be left for someone else to register.
- One place publishes, with a verifiable link from a published version to the commit and
  workflow that built it, and without a long-lived credential.
- Old and new wiring must work side by side while the repositories move one by one.

## Considered Options

- **A — Publish the SDK packages to the public npm registry under `@idaria`**
- **B — Publish them to GitHub Packages**
- **C — Check a copy of the declarations into every plugin repository, with a drift check**
- **D — Attach `npm pack` tarballs to every core release**
- **E — Keep the sibling checkout and agree on one sibling name**

## Decision Outcome

Chosen option: **A**, because it is the only option that needs no credentials to install,
carries the JavaScript that plugin tests import, and gives plugin repositories version
ranges and a lockfile instead of whatever happens to lie next to them.

1. **What is published.** Exactly four packages: `@idaria/plugin-api`,
   `@idaria/channel-sdk`, `@idaria/plugin-ui-helpers` and `@idaria/llm-provider-api`
   (the list lives in `.github/scripts/sdk-packages.mjs`). They drop `private: true`,
   declare `repository` (this repository and their directory), `publishConfig`
   (`access: public`, `provenance: true`) and `files`. A tarball holds the built
   JavaScript and declarations under `dist/`, `package.json`, `README.md`, `LICENSE` and,
   for `plugin-api`, `CHANGELOG.md`, nothing else: no sources, tests, source maps or build info. An SDK package has no
   `dependencies` and no lifecycle scripts, and every peer has a range (`channel-sdk`
   peers on `@idaria/plugin-api` `^1.0.0`, no longer `*`). No other package under
   `middleware/packages/` is published.
2. **Kernel packages outside the four.** A plugin that needs a symbol from a kernel
   package (`orchestrator`, `verifier`, `diagrams`, …) gets it by that symbol moving into
   one of the four, in a core pull request of its own; an import that is not used is
   removed. `idaria-ui-support` is the one exception and keeps building against a core
   checkout.
3. **Who publishes.** Only `.github/workflows/auto-release.yml`, after `publish-release`
   has published the release
   ([ADR-0372](0372-a-release-is-published-with-its-images-desktop-installers-on-request.md)),
   from the release tag: for each of the four packages it publishes the version in
   `package.json` if npm does not have it yet. Every version on npm is therefore contained
   in a published core release. Nobody publishes by hand and no plugin repository
   publishes SDK packages. The one exception is the owner's one-off bootstrap (item 5). A version older than the current `latest` (releases finish out
   of order, [ADR-0370](0370-releases-are-tagged-one-at-a-time-and-built-in-parallel.md))
   is published under the dist-tag `previous`, so `latest` never moves backwards.
4. **How it authenticates.** The npm organisation `idaria` belongs to byte5 and requires
   two-factor authentication. Each package names this repository, the workflow file
   `auto-release.yml` and the GitHub environment `npm-publish` as its trusted publisher;
   the publishing job runs in that environment, publishes with its OIDC token, and npm
   attaches a provenance attestation. The repository holds no npm token. npm trusts the
   workflow file name, not the branch, so a pushed branch carrying its own copy of the
   file could otherwise mint an accepted token; the environment, which allows deployments
   from `main` only, is what binds publishing to `main`. The job that holds
   `id-token: write` runs no install scripts and no build: a read-only job installs with
   `--ignore-scripts`, builds and checks the four packages and hands over the tarballs;
   the publishing job checks that each tarball is the package and version it expects and
   only publishes them. The actions in both jobs are pinned to commit SHAs. The workflow
   runs on `push` to `main` only, never for a pull request.
5. **Off until the owner switches it on.** The two jobs run only when the repository
   variable `NPM_PUBLISH_ENABLED` is `true`; until then a release publishes nothing to
   npm. The owner sets it after a one-off bootstrap: create the organisation, publish a
   placeholder `0.0.0-placeholder` of each package by hand (npm accepts a trusted
   publisher only for an existing package), register the four trusted publishers, create
   the environment `npm-publish` limited to `main`, and disallow token publishing on each
   package. The placeholder is the only version not built by the release workflow; the
   first release replaces it as `latest`.
6. **A version is immutable in content.** CI (`middleware checks`) packs each of the four
   packages and fails when npm already has the same version with different content: files
   byte for byte except `README.md` and `CHANGELOG.md`, `package.json` in every field but
   the ones no consumer resolves through (scripts, devDependencies, description, …). A
   released version can sit unpublished for minutes and releases build in parallel, so
   comparing with npm alone would let a second change slip in under the same number; once
   publishing is on, CI therefore also fails a pull request that changes a package's
   sources or consumer fields against its base without raising the version. A toolchain
   update that changes the emitted files of a published version needs a raise as well.
   The release job applies the npm comparison again before it publishes.
   `@idaria/plugin-api` keeps its declaration snapshot and its bump rule from ADR-0049;
   the other three follow the same major/minor rule without a snapshot.
7. **How a plugin consumes them.** As `devDependencies` with an exact version, and as
   `peerDependencies` as before. Bundlers keep them `external`; the packaging script keeps
   `node_modules` and `devDependencies` out of the ZIP. tsconfig `paths`, `file:`
   dependencies and link scripts that point at a core checkout are removed as a
   repository moves. As it moves, the plugin starter drops its checked-in declaration
   copies and its weekly drift check and depends on the packages.
8. **Build version and `compat.core`.** The exact `devDependency` version of
   `@idaria/plugin-api` equals the lower bound of the manifest's `compat.core`; each
   plugin's packaging script checks that once its repository has moved. A plugin thus compiles against the oldest host
   it claims to support and cannot name an export that host lacks.
9. **What does not change.** The kernel never installs from npm: the image carries the
   workspace packages, `ensureHostNodeModulesLink` exposes them to uploaded packages, and
   `checkCoreCompat` refuses a package whose range excludes the host. The packages keep
   their entry points, so the host resolves them exactly as before. Plugins are
   distributed as ZIPs through registries (ADR-0001). The boilerplates and the Builder
   keep compiling standalone against their local `types.ts`
   ([ADR-0060](0060-capability-plugin-package-contract-and-reference-plugins.md)).
10. **Transition.** `scripts/plugin-sdk-setup.mjs` and the sibling checkout stay supported
    until no byte5 plugin repository uses them; a tsconfig `paths` entry wins over
    `node_modules`, so an unmigrated repository is unaffected.

### Consequences

- 🟢 **Good:** `npm ci` is the whole setup of a plugin repository; CI needs no core
  checkout, no core build and no secret.
- 🟢 **Good:** A plugin builds against a pinned SDK version until it raises it on purpose;
  a core change can no longer turn an untouched plugin repository red.
- 🟢 **Good:** The scope belongs to byte5, and each version carries a provenance
  attestation pointing at the release workflow run.
- 🟢 **Good:** Third-party authors get the SDK the way they get every other dependency.
- 🔴 **Bad:** The four packages become a public artefact that practically cannot be
  withdrawn: npm allows an unpublish only shortly after publishing and while nothing
  depends on the version; after that a version published by mistake can only be
  deprecated.
- 🔴 **Bad:** Provenance proves where a version was built, not that it is harmless. The
  read-only job runs `tsc` and the toolchain from the lockfile; a malicious
  devDependency or a merged lockfile change could alter `dist/` and still ship with a
  valid attestation. Review of lockfile changes stays the guard.
- 🔴 **Bad:** "Nobody publishes by hand" is enforced by npm settings (two-factor, token
  publishing disallowed, few owners), not by the code: an owner with a local login can
  still publish.
- 🔴 **Bad:** `channel-sdk`, `plugin-ui-helpers` and `llm-provider-api` now need the
  version discipline `plugin-api` already has; the content check enforces a bump, not the
  right kind of bump.
- 🔴 **Bad:** A plugin that uses a new host feature must raise the `devDependency` and the
  `compat.core` floor together, and cannot do so before the core release that contains the
  feature is published.
- 🔴 **Bad:** Building plugins depends on the availability of the public npm registry;
  running and installing them does not. The CI content check needs the registry too and
  fails, rather than passes, when it cannot reach it.
- ⚪ **Neutral:** The shipped JavaScript carries `sourceMappingURL` comments whose maps
  are not in the tarball; tools fall back to the JavaScript.
- ⚪ **Neutral:** Repositories that import kernel packages outside the four keep a core
  checkout for those until the symbols they need have moved into the SDK.
- ⚪ **Neutral:** The disabled `npm-publish` job in `release.yml` is removed.
  [ADR-0029](0029-facilitator-acceptance-matrix-and-ci.md) and ADR-0060 describe
  `@idaria/plugin-api` as unpublished; that becomes stale with the first publish.

## Pros and Cons of the Options

### A — Public npm under `@idaria`

- 🟢 No credentials to install; standard tooling, ranges, lockfile, automated updates.
- 🟢 Ships JavaScript and declarations, so tests with value imports run.
- 🟢 Closes the unclaimed scope.
- 🔴 Publication is irreversible; three more packages need version discipline.

### B — GitHub Packages

- 🟢 Same package format; the scope is tied to the GitHub organisation.
- 🔴 Installing needs a token even for public packages, in every CI and on every
  developer's and third-party author's machine.

### C — Checked-in declaration copy with a drift check

- 🟢 No registry; builds offline; ADR-0049 already names it.
- 🔴 No JavaScript, so tests with value imports still need a core checkout.
- 🔴 Two files of several thousand lines per repository, copied by hand; no generator
  exists; drift is found by a weekly job, not at build time.

### D — Tarballs as core release assets

- 🟢 No scope, no credentials, same tarball as A.
- 🔴 A dependency is a URL bound to a core tag: no ranges, no automated updates, and the
  scope stays unclaimed.

### E — One sibling name

- 🟢 Almost no work.
- 🔴 Keeps the full core build as a precondition, builds against an unpinned checkout, and
  leaves most repositories without usable CI.

## More Information

- Issue: byte5ai/idaria#2493. Predecessor: byte5ai/idaria#2436
  (`scripts/plugin-sdk-setup.mjs`).
- Related: [ADR-0001](0001-plugin-distribution-via-signed-zip.md),
  [ADR-0029](0029-facilitator-acceptance-matrix-and-ci.md),
  [ADR-0049](0049-plugin-api-semver-snapshot-and-compat-core.md),
  [ADR-0060](0060-capability-plugin-package-contract-and-reference-plugins.md),
  [ADR-0158](0158-tag-only-automated-releases-with-two-phase-publish.md),
  [ADR-0370](0370-releases-are-tagged-one-at-a-time-and-built-in-parallel.md),
  [ADR-0372](0372-a-release-is-published-with-its-images-desktop-installers-on-request.md).
- Paths: `.github/scripts/sdk-packages.mjs` (package list, tarball and metadata rules,
  content check, publish), `.github/workflows/auto-release.yml` (`sdk-pack`,
  `publish-sdk`), `.github/workflows/ci.yml` (`middleware checks`),
  `middleware/packages/{plugin-api,harness-channel-sdk,harness-ui-helpers,llm-provider-api}/package.json`,
  `middleware/src/plugins/coreCompat.ts`, `middleware/src/plugins/uploadedPackageStore.ts`,
  `docs/creating-plugins.md`.
- Tests: `.github/scripts/sdk-packages.test.mjs`.
- Migration of the plugin repositories, the `compat.core` check in their packaging
  scripts and the plugin starter follow in their own pull requests (plan in the issue).
- Fallback if the scope cannot be obtained: option D with the same tarballs.
