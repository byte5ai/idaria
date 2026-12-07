### Added — the SDK packages are ready to publish to npm (ADR 0405, #2493) (2026-12-07)

`@idaria/plugin-api`, `@idaria/channel-sdk`, `@idaria/plugin-ui-helpers` and
`@idaria/llm-provider-api` are no longer `private`: each declares `repository`,
`publishConfig` (`access: public`, `provenance: true`), a `LICENSE` and a `files` list that
packs only the built JavaScript and declarations (no sources, tests, source maps or build
info); `channel-sdk` peers on `@idaria/plugin-api` `^1.0.0` instead of `*`. No version
changes and nothing runs differently in the kernel. `auto-release.yml` gains two jobs after
`publish-release`: `sdk-pack` (read-only, installs with `--ignore-scripts`, builds and checks
the tarballs) and `publish-sdk` (environment `npm-publish`, `id-token: write`, actions pinned
to commit SHAs, publishes versions npm does not have yet
through npm trusted publishing with provenance; an older version than `latest` goes under the
dist-tag `previous`). Both stay off until the repository variable `NPM_PUBLISH_ENABLED` is
`true`, which the owner sets after the one-off bootstrap (npm organisation `idaria`, a
placeholder version per package, trusted publishers bound to the environment, the
environment limited to `main`); there is no npm token. The disabled `npm-publish` job in `release.yml` is
removed. `middleware checks` runs `.github/scripts/sdk-packages.mjs check`: it fails on a
tarball with unexpected files, unfit metadata, or a version npm already has with different
content (a change needs a version bump). ADR 0405 supersedes in part ADR 0049 (package not
published) and ADR 0158 (npm publishing gated off). `docs/creating-plugins.md` §0/§5
describe consuming the packages as exact `devDependencies` whose plugin-api version is the
`compat.core` floor; the plugin repositories move in their own pull requests.
