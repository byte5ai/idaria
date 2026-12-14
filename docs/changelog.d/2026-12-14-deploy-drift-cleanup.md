### Fixed — deploy and CI drift: entrypoint, release comments, merge-queue wording (2026-12-14)

`docker-entrypoint.sh` no longer creates `/data/memory`; memory is Postgres- or RAM-backed and
the Dockerfile already said there is none (DEP-11). Stale comments follow the code: the version
stamp is baked into the image and not mirrored by compose, `auto-release` builds the versioned
images and `floating` moves `:latest`, the empty-stamp banner recommends a release tag instead of
`sha-<8>`, and the admin-UI checkout action names its real users (`publish-images` and the
`ci.yml` pin job, CIP-10). `main` has no merge queue (ADR 0437), so the merge-queue comments in
`ci.yml`, `ci-scope.mjs` and its test now call the `merge_group` handling the dormant safety net
CIP-12 keeps; the trigger and its tests stay. CIP-12, CIP-14 and `AGENTS.md` name the ruleset
"Main", its name on GitHub. No behaviour change in CI.
