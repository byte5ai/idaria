# Deployment — rules (the build stamp and /health, the self-hosted stack, self-update, releases, images, cloud targets, byte5's instance, SDK publishing)

<!-- Paths are relative to the repository root. -->

**Code:** `kernel/src/update/`, `kernel/sidecars/updater/`, `docker-compose*.yaml`, `Dockerfile`,
`docker-entrypoint.sh`, `kernel/compose.defaults.env`, `kernel/compose.host.env`, `render.yaml`, `fly/`,
`.github/workflows/{auto-release,release,publish-images}.yml`, `.github/scripts/sdk-packages.mjs`
**Decisions:** [ADR-0150](../adr/0150-compose-minimal-core-with-opt-in-overlays-and-prebuilt-images.md) the three-service core and overlays, [ADR-0156](../adr/0156-operator-triggered-self-update-through-an-isolated-updater.md) notify-only
self-update, [ADR-0363](../adr/0363-byte5s-own-instance-runs-released-images-on-azure.md) byte5's own instance, [ADR-0158](../adr/0158-tag-only-automated-releases-with-two-phase-publish.md) releases from Conventional Commits, [ADR-0453](../adr/0453-releases-are-cut-by-hand-by-a-code-owner.md) releases cut by hand, [ADR-0479](../adr/0479-the-kernel-source-lives-in-the-folder-kernel-deployment-names-stay.md) the folder `kernel/` and the frozen deployment names, [ADR-0480](../adr/0480-the-images-and-toolchain-track-the-newest-release-of-one-node-major.md) one Node major, newest release, [ADR-0481](../adr/0481-idaria-ships-as-a-server-only.md) server only, no desktop app

## Version and health

<a id="dep-1"></a>**DEP-1** — A running process learns its version only from its build stamp; `package.json` is never a
fallback. The kernel (`resolveAppVersion`, `kernel/src/update/version.ts`) reads the image's `/app/build-version`; an
existing file decides alone, even when empty, and the variable `IDARIA_VERSION` counts only without it, so a line in
`kernel/.env` cannot change the reported version. The UI reads the variable. Three kinds: `release` (a semver tag,
comparable against GitHub), `floating` (`latest`, `edge`, `sha-<short>`: "newer release available" is undecidable) and
`unknown` (unstamped, reported as `unknown`). `publish-images.yml` stamps the release tag, or `sha-<short>` for an edge
build, as build argument `IDARIA_VERSION`; both Dockerfiles turn it into image `ENV`, the kernel's also into that
file, and an empty argument prints a warning banner without failing the build. Compose does not pass the stamp through:
`IDARIA_VERSION` selects the image tag only and is under no service's `environment:`, and when the updater recreates a
container it drops a stale `IDARIA_VERSION` env entry so the new image's value wins. Accepted by the maintainers: the running release is visible to
unauthenticated callers on `/health` (release tags are public); an unstamped build is only warned about.
*Source: ADR 0148.*

<a id="dep-2"></a>**DEP-2** — The kernel's `GET /health` needs no session. It answers `200` with `status: 'ok'`, or
`503` with `status: 'error'` when the graph pool is dead. The body holds `status`, `version`, `checks` (the database
verdict), `kg` (capability states), `disclosure` (the AI-Act marking posture: levels and booleans only) and
`attachments` (backend kind only); new fields are additive only. The updater's health gate keys on the HTTP code and
`version`, not on the body's `status` (a dead pool answers `503`). The first `kg.warnings` line of a dead pool asks
for a restart only when the pool itself was ended. For a failure the probe identifies as transient (its own timeout, a
network error code, Postgres starting up or shutting down) it says that the kernel reconnects by itself. For any other
error, such as rejected credentials or a missing database, it promises neither and points to the database and its
connection settings. Where the master keys come from is not on `/health`
([AUT-23](auth-secrets.md#aut-23)). The UI's `/health` is static liveness JSON `{ status, service, version }`, rendered
per request and independent of the kernel ([WUI-1](web-ui.md#wui-1)).
*Source: ADR 0148.*

## The self-hosted stack

<a id="dep-3"></a>**DEP-3** — `docker-compose.yaml` starts `middleware`, `web-ui` and `postgres` (`pgvector/pgvector:pg17`)
and nothing else, from the prebuilt images `ghcr.io/byte5ai/idaria-middleware` and `ghcr.io/byte5ai/idaria-web-ui`
tagged `${IDARIA_VERSION:-latest}` (multi-arch, amd64 and arm64); building from source is itself an overlay
(`docker-compose.build.yaml`). Every optional feature is one overlay file that adds its sidecar and sets the env on
`middleware` that activates the plugin: `storage` (SeaweedFS), `diagrams` (Kroki, needs storage), `embeddings`
(Ollama), `pii-detector`, `skillspector`, `update`; without its overlay a feature reports itself unconfigured and does
not fail the boot. All host ports bind to `127.0.0.1`, and the compose file says not to expose the stack without an
external reverse proxy and auth layer. The published image bakes `NODE_ENV=production`; the compose stack defaults it
to `development`, so the dev fallback (master keys on the data volume) keeps a local `up` configuration-free, and a
non-local deploy sets `NODE_ENV=production` and both `VAULT_KEY` and `CREDENTIAL_KEYCHAIN_KEY`
([DEP-12](#dep-12)). `DEV_ENDPOINTS_ENABLED` is
never set in the compose files or the cloud blueprints. Accepted by the maintainers: the local default runs in
`development` with the keys on the data volume, safe only because the ports are loopback-only; overlay dependencies are
documented, not enforced, and a plain `docker compose up -d` recreates `middleware` without an overlay's env
(`docs/upgrading.md` says to list the files once in the project-root `.env`).
*Source: ADR 0150.*

## Self-update

<a id="dep-4"></a>**DEP-4** — Self-update is notify-only by default. `GET /api/v1/admin/update/status` (behind the
session) answers with the running version, the latest release (cached 30 minutes, failures backed off, stale answers
flagged) and the platform; the update check reads `GET /repos/<repo>/releases` (30 entries, newest first) and takes the
highest published version that is neither a draft nor a prerelease, never `releases/latest`. Without an updater,
`POST /api/v1/admin/update` answers `409 updater_not_configured`. The executor is the opt-in overlay
`docker-compose.update.yaml`: `updater` (`ghcr.io/byte5ai/idaria-updater`, a zero-dependency `.mjs` service) and
`docker-socket-proxy`; setting `IDARIA_UPDATER_URL` on the kernel switches the admin page to update-capable (without
`IDARIA_UPDATER_TOKEN` the kernel does not boot). Reachability is the boundary: the Docker socket is mounted into
the proxy alone, which joins only the `internal` network `idaria-control`, whose only other member is the updater; the
proxy's flags narrow what a compromised updater can do and are not a sandbox. The updater refuses to start without a
bearer token of at least 16 characters, accepts version tags `X.Y.Z` only (`v` optional, an optional `-<suffix>` of letters, digits,
dots and hyphens, so not strict SemVer: `v1.2.3-01` passes; floating tags are refused) and keeps the
hard-coded protected list `postgres`, `updater`, `docker-socket-proxy`.
*Source: ADR 0156; ADR 0372.*

<a id="dep-5"></a>**DEP-5** — `POST /api/v1/admin/update` sits behind `requireAuth`; the administrator retypes the exact target
tag, checked server-side (`400 confirmation_mismatch`); a malformed target is `400 invalid_target_version`, the running
one `400 already_on_target`, an unreachable updater `502 updater_unreachable`, a running update
`409 update_in_progress`, and without an audit store it refuses (`409 audit_unavailable`); otherwise it answers `202`
without waiting and the UI polls. The updater resolves the targets, pulls every image before stopping anything, pins
`IDARIA_VERSION` in the project-root `.env` (a failed pin write refuses the update), recreates each service from its
own inspect output with only `Image` changed, and gates on the kernel's `/health` reporting the new version
(default window 300 s, `UPDATER_HEALTH_TIMEOUT_MS`, redirects not followed); on any failure it restores the pin and
recreates the replaced containers on the previous image in reverse order. Ordering, gate, rollback and the protected
list live in `updateJob.mjs`; an engine owns only what differs: `docker` (default) and `fly` (Machines API, one
app-scoped deploy token per managed app, no public address, enabled with `IDARIA_WITH_UPDATER=1` in `fly/deploy.sh`).
Accepted by the maintainers: with the overlay on the updater is host-root-equivalent, and anything controlling the
kernel process holds its token and can start an update to any release tag, an older one included; rollback does
not undo forward-only migrations, so administrators snapshot the Postgres volume before a major bump; the Fly engine cannot
persist the pin, so a later `fly deploy` from a local `fly.toml` overrides it; a version that needs a new boot secret
fails the gate as `never_reachable` and rolls back.
*Source: ADR 0156.*

## Releases and image tags

<a id="dep-6"></a>**DEP-6** — `auto-release.yml` runs only on `workflow_dispatch`: a code owner starts it on `main`
(`gh workflow run auto-release.yml --ref main`), and merging into `main` releases nothing. Before the version is computed,
the `release` job fails unless `GITHUB_REF` is `refs/heads/main` and the actor is listed as an `@login` in
`.github/CODEOWNERS` (case-insensitive), so a refused run leaves no tag. The file keeps its name because npm's trusted
publishers are bound to it. The run reads the commit subjects and bodies since the last `vX.Y.Z` tag: `fix:` gives a patch, `feat:` a minor, any type with `!` or a `BREAKING CHANGE` a minor while the
major is 0 (there is no path to a major; a 1.0 release is a new decision), anything else no release. The tag is the version of record: no `package.json` is bumped. The same job writes
Added/Changed/Fixed notes from the commit subjects (`.github/scripts/generate-changelog.mjs`) before the tag is pushed,
so nothing is tagged without notes; GitHub Releases are the changelog's source of truth. A release made with
`GITHUB_TOKEN` fires no `release` event, so `publish-images.yml` runs as a job of the same workflow. The release is
created as a draft and `publish-release` publishes it once `publish-images` succeeded; if an image leg failed, it
stays a draft and the job fails red. A separate step then gives GitHub's latest flag to the highest published version
(releases can publish out of order): it re-reads the release list after each write and writes again, up to five
times. The step is best effort (`continue-on-error`), so a failed `gh` call or a release that keeps changing leaves
the flag on an older release with a warning in the run while the job and `sdk-pack` go on; the next release or
`gh release edit "$(gh release list --exclude-drafts --exclude-pre-releases --limit 100 --json tagName --jq '.[].tagName' | sort -V | tail -1)" --latest` repairs it. The kernel's update check never reads the flag
([DEP-4](#dep-4)); only readers of `releases/latest`, such as kernels older than the release-list lookup, see the
older release meanwhile. Accepted: a merged fix reaches nobody until
a code owner releases it; the CODEOWNERS check lives in the workflow file, so it stops mistakes, not a writer who can
already run workflow code (a tag ruleset would close that); a wrong commit type
releases too much or nothing, and `chore`, `docs`, `test` and `ci` never appear in release notes; a stuck draft's commits
appear in no published notes until someone publishes it (the recovery command is printed in the run); a kernel older
than the release-list rule reads `releases/latest` and is moved once by an update to any release; a burst of more than
30 releases between two checks could hide a higher version.
*Source: ADR 0158; ADR 0372; ADR 0453.*

<a id="dep-7"></a>**DEP-7** — Every push to `main` gets image tags `:edge` and `:sha-<short>` (`release.yml`). A release
build pushes only `:X.Y.Z` and `:vX.Y.Z`; the separate `floating` job then points `:latest` at the highest version that
has an image and `:X.Y`/`:vX.Y` at the highest of that minor that has one, never at "this run's version". There are three
images (middleware, web-ui, updater), each for `linux/amd64` and `linux/arm64`.
*Source: ADR 0158; ADR 0370.*

## Image builds

<a id="dep-8"></a>**DEP-8** — Releases are tagged one at a time: the `release` job (read the last tag, push the next, create
the draft) is the only job in the concurrency group `auto-release-tag` (`cancel-in-progress: false`). Artifacts build in
parallel: `publish-images` of different releases run side by side, and every release builds all three images. `build`
runs for every image on `ubuntu-latest` (amd64) and `ubuntu-24.04-arm` (arm64), builds one platform and pushes it by
digest, untagged, each leg with its own cache scope (`publish-<image>-<arch>`). `manifest` takes the two digests per
image and creates the exact tags on the image that joins them; with one digest it fails and tags nothing, with none it
tags nothing, so a version tag never names an image one architecture cannot pull. Provenance and SBOM attestations are
made per architecture and carried into the joined image. `floating` ([DEP-7](#dep-7)) runs after
`manifest`, one at a time per image; a tag list that cannot be read fails it, it looks at the newest 8 version tags
only (none with an image: it warns and moves nothing), and a non-`vX.Y.Z` version leaves the pointers alone. Only the
`publish-images` legs on `main` and releases write the build cache (`mode=max`; a cache-export error does not fail a
pushed build). Accepted by the owner and platform engineering: a waiting `floating` or `release` job can be cancelled by
the next one (the survivor re-reads the registry or every commit since the last tag); releases can be published out of
version order; six build and three manifest jobs per run, with untagged per-architecture manifests in the registry; the
build depends on GitHub's hosted arm64 runners.
*Source: ADR 0370; ADR 0373; ADR 0374.*

<a id="dep-9"></a>**DEP-9** — Image dependency layers survive code changes: a `manifests` stage keeps only the
`packages/*/package.json` files, both `npm ci` steps run on those plus the lockfile, and sources and compiled packages
are copied after the install. The stamp is the last layer: `ARG IDARIA_VERSION`, its `ENV`, the `build-version` file
and the empty-stamp warning come after everything else in the runtime stage, and nothing that changes per build stands
above a layer that does not.
Everything under `/app` belongs to `node`: `/app` is handed over while empty, every COPY into it says
`--chown=node:node`, the runtime install runs as `node` (through `gosu`; the image user stays unset), and no recursive
`chown` runs over installed or copied trees. Accepted by the owner: a change to the lockfile or any workspace manifest
still reinstalls everything.
*Source: ADR 0374.*

<a id="dep-10"></a>**DEP-10** — Release CI checks out idaria Admin at the commit `admin-ui.json` pins into `./web-ui`
and builds `./web-ui/Dockerfile` with the same `IDARIA_VERSION` stamp and the same tags as the kernel image, so the
UI's `/health` reports the kernel's version; a pinned commit without a `Dockerfile` fails the web-ui leg and is never
skipped (a tag cut before the split builds its own in-tree `web-ui/`). The image name `ghcr.io/byte5ai/idaria-web-ui`, the
Compose service `web-ui`, `UPDATER_SERVICES` (`middleware,web-ui`), `fly/web-ui.fly.toml` and `render.yaml` stay. The
Dockerfile's `INSTALL_SUBSCRIPTION_CLIS` (default `false`) decides whether the subscription CLI is built in, at a pinned version; the release pipeline builds the published kernel
image with it `false`, so no released image bundles a vendor CLI ([MOD-12](models.md#mod-12)).
*Source: ADR 0364; ADR 0086.*

## The image and the entrypoint

<a id="dep-11"></a>**DEP-11** — The kernel image creates the system user `idaria-mcp` (own group, home
`/home/idaria-mcp` mode 0700, shell `nologin`), installs `sudo` with exactly `node ALL=(idaria-mcp) NOPASSWD:SETENV: ALL`
and `Defaults:node !use_pty, !lecture, runcwd=~` (`/etc/sudoers.d/idaria-mcp`, 0440, checked by `visudo -c`), and sets
`ENV MCP_STDIO_RUN_AS=idaria-mcp`: `node` may start commands as `idaria-mcp` only, never as root
([MCP-19](mcp-servers.md#mcp-19)); the Fly and Render templates inherit it. The image sets `/home/node` to 0700 and
creates `/data` 0700 owned by `node`; the entrypoint (as root) re-applies `chown node:node` and `chmod 0700 /data` on
every start, sets the Fly Machines API socket `/.fly/api` to 0600 when it is a socket (a failure only logs, never stops
the boot), and drops to `node` through `gosu`. The web-ui image mounts nothing and runs as `USER node`. Accepted by the
owner: the image grows by `sudo` (about 2 MB); `/proc` is not mounted with `hidepid`, so other processes' command lines
stay visible to a stdio child (they carry no secrets; an instance may remount with `hidepid=2`); whether `/.fly/api` is
reachable by a non-root user on Fly is an open check, and the private Machines API needs a Fly token the child lacks. The entrypoint creates no `/data/memory`: memory is Postgres- or RAM-backed.
*Source: ADR 0270; ADR 0150.*

<a id="dep-17"></a>**DEP-17** — The in-tree images build on `node:<major>` tags (`node:26-slim` in the root `Dockerfile`,
`node:26-alpine` for the updater sidecar), the major that `.nvmrc` and `engines` name. `.nvmrc` holds only the major:
`.agents/setup` installs that line's newest release, nvm takes the newest one installed locally, and `setup-node` takes a
26.x cached on the runner before it downloads one. `publish-images.yml` and the kernel build in
`docker-compose.build.yaml` build with `pull: true`, so a release and a Compose source build get the newest Node patch
of the line; a plain `docker build` without `--pull` keeps the base image it cached. Dependabot has no `docker` entries.
Both `npm ci` stages of the root `Dockerfile` copy `kernel/.npmrc` (`engine-strict`), so the kernel build fails
when the base image's major leaves `engines`; the updater image installs nothing, so its `FROM` is not checked; `engines` is checked on install only, not by `npm run build` or `npm test`. A Node major bump changes `.nvmrc`, `engines` and every `FROM` in one PR. Accepted by the
maintainers: two builds of the same commit can run different Node patch releases of that line.
*Source: ADR 0480.*

## Compose defaults

<a id="dep-12"></a>**DEP-12** — The Compose stack ships stdio MCP servers off: `MCP_STDIO_ENABLED=false` in
`kernel/compose.defaults.env`, loaded before `kernel/.env` (which overrides it) and not under the service's
`environment:` key; turning stdio on by default in Compose is a separate decision, and every other target keeps the
built-in `true` ([MCP-17](mcp-servers.md#mcp-17)); `composePublicUrls.test.ts` pins it. The same file sets
`NODE_ENV=development` so the dev key-file fallback works. `NODE_ENV`, `VAULT_KEY`, `CREDENTIAL_KEYCHAIN_KEY` and
`AUTH_PASSWORD_POLICY` are never under `environment:` either: `kernel/compose.host.env`, loaded last, lists them as
bare names, so a value from the shell or the project-root `.env` wins (an empty one too), and without one
`kernel/.env` and then the defaults apply. An instance beyond local development sets `NODE_ENV=production` and both
keys before the first boot, each from `openssl rand -base64 32`, two different values (never reuse `VAULT_KEY` for
the keychain), kept stable because losing them loses the data ([AUT-23](auth-secrets.md#aut-23)). Object storage in Compose is the overlay
`docker-compose.storage.yaml`: SeaweedFS (`weed mini`, S3 on port 9000 published only on `127.0.0.1`) plus a one-shot
`amazon/aws-cli` container that creates the bucket and its 90-day expiration rule before the kernel starts, both
images pinned to a version tag and the overlay's credentials local-only defaults ([MEM-9](memory.md#mem-9)). The default
stack runs without the PII name detector and sets no `PRIVACY_C1_DETECTOR_URL`, so only C0 runs; with
`docker-compose.pii-detector.yaml` the kernel points at `http://pii-detector:8812` ([PRV-8](privacy-shield.md#prv-8)).
*Source: ADR 0211; ADR 0139; ADR 0270; ADR 0112; ADR 0115; ADR 0090.*

<a id="dep-18"></a>**DEP-18** — An empty or blank numeric configuration variable (`FOO=`, as an `.env` line or a Compose
interpolation of an unset shell variable leaves it) counts as unset: the kernel uses the variable's default instead of
reading the blank as 0. This holds for every numeric field of the config schema (`emptyNumbersAreUnset` in
`kernel/src/config.ts` wraps the whole shape, so a new field cannot miss it). A non-numeric or out-of-range value
still stops the boot with `Invalid configuration`. Where 0 has a meaning of its own (no grace, no budget, no ceiling),
a blank now yields the default, so `0` must be written out; `docs/upgrading.md` lists those settings.
Tested by: `test/configEmptyNumericEnv.test.ts`.
*Source: #2970 (bug fix, no ADR).*

## Cloud targets

<a id="dep-13"></a>**DEP-13** — Cloud targets mirror the core: `render.yaml` (one-click blueprint) and `fly/deploy.sh` (one
command, three apps, a private pgvector Postgres) provision the same three services from the same GHCR images and
generate both master keys; overlays are not part of either, except that `fly/deploy.sh` provisions the updater app with
`IDARIA_WITH_UPDATER=1`. Fly stays a deployment target of the product (`fly/deploy.sh`, the `fly/*.fly.toml` templates,
the updater's Fly engine). `update/platform.ts` reports `fly` when `FLY_APP_NAME` is set, else `unknown`;
`IDARIA_DESKTOP_EMBEDDED` is ignored (ADR 0481). Shipped targets run one kernel process per database (one `middleware` service in
Compose, `fly deploy --ha=false`, no `numInstances` in `render.yaml`, and the Compose updater stops the old container
before it starts the new one); several kernel processes on one database are not supported until the broad-reach gate is
serialised database-wide ([AGT-120](agent-model-workforce.md#agt-120)).
*Source: ADR 0150; ADR 0156; ADR 0363; ADR 0410; ADR 0481.*

## byte5's own instance

<a id="dep-14"></a>**DEP-14** — byte5's own instance is `idaria.byte5.net` (API `api.idaria.byte5.net`) on Azure. It runs
only the published release images and is updated only through Admin → Update ([DEP-5](#dep-5)), so its
`/health` reports a release tag, never `sha-<8>`; a change is live there only after it is merged to `main`, tagged in
a release a code owner cuts ([DEP-6](#dep-6)) and applied by an update, and deploying a commit to it is not a supported path. The Fly instance and its
deploy script (`scripts/fly-deploy.sh`, `docs/fly-deploy.md`) are gone. The infrastructure description of the Azure host
(Bicep, cloud-init, runbook) stays outside the public repository. On instances byte5 runs live, schema changes ship
expand/contract so a running machine is never broken mid-update; there are no compatibility layers, deprecation periods
or upgrade paths for customers. Accepted by the owner: no instance runs an unreleased commit, so live verification
happens only after a release, and a merge alone produces no update; the deploy script's live checks
(`wss://` upgrade answered 401 without a session, `Secure` cookies on both hosts) no longer run after every deploy.
*Source: ADR 0363; ADR 0148; ADR 0012.*

## The kernel folder and the names that stay

<a id="dep-16"></a>**DEP-16** — The kernel's source lives in the top-level folder `kernel/` (packages, migrations, sidecars,
scripts, tests, `kernel/.env.example`, `kernel/compose.defaults.env`); no tracked path starts with `middleware/`. The
npm name of the workspace is `idaria-kernel`, the root constants are `KERNEL_ROOT` / `kernelRoot` / `KERNEL_DIR`, the
log prefix is `[kernel]`, the composite action is `.github/actions/kernel-setup`. Compose
reads the optional local environment file from `kernel/.env`; a file left at `middleware/.env` is not read and nothing
warns about it. The image layout (`/app`) does not contain the folder name, so the move needs no migration and an
updated instance does not notice it. Frozen, because an installed instance or branch protection holds them: the
Compose service `middleware` with its DNS name (`http://middleware:8080`), the volume `middleware-data`, the image
`ghcr.io/byte5ai/idaria-middleware` (with the local tags `idaria-middleware:ci-<sha>` and `idaria-dev/middleware`), the
Render service `idaria-middleware`, the Fly apps `idaria-middleware-<suffix>` with `fly/middleware.fly.toml` and
`IDARIA_FLY_MIDDLEWARE_TOML`, `UPDATER_SERVICES` and the `UPDATER_FLY_APP_MIDDLEWARE` / `UPDATER_FLY_TOKEN_MIDDLEWARE`
derived from it, `MIDDLEWARE_URL` of idaria Admin, the Teams app template placeholder `MIDDLEWARE_HOST`, the CI job ids and check names
of [CIP-8](ci-process.md#cip-8) and [CIP-5](ci-process.md#cip-5), the build cache scope `publish-middleware-amd64` and
the Dependabot label `middleware`. "Middleware" as a function in a request handler chain is not the product word and
stays. Not rewritten: applied migrations, package changelogs, upgrade notes of released versions, and the file names of earlier
ADRs; a path `middleware/…` there reads as `kernel/…`. `kernel/test/kernelFolderVocabularyGuard.test.ts` fails when a
tracked path starts with `middleware/` or the word returns outside its allow-list, which states each reason, and pins
the frozen names where they are set. Accepted by the owner: the word stays in the deployment names; a pull request
opened before the move that adds a file under the old folder recreates it, and only the guard reports that.
*Source: ADR 0479.*

## SDK packages on npm

<a id="dep-15"></a>**DEP-15** — Only `auto-release.yml` publishes the four SDK packages ([PLG-37](plugin-platform-services.md#plg-37)),
after `publish-release` published the release, from the release tag: for each package the `package.json` version npm
does not have yet, so every npm version is in a published kernel release; a version npm already has (also one that
appeared meanwhile, `E409`) counts as done. A version older than the current `latest` is published under the dist-tag
`previous`, so `latest` never moves backwards. Nobody publishes by hand and no plugin repository publishes SDK packages,
except the owner's one-off bootstrap. The npm organisation `idaria` belongs to byte5 and requires two-factor
authentication; each package names this repository, `auto-release.yml` and the GitHub environment `npm-publish` (which
allows `main` only) as its trusted publisher; the publishing job runs in that environment, publishes with its OIDC token
and provenance, and the repository holds no npm token. The job that holds `id-token: write` runs no install scripts and
no build: a read-only job installs with `--ignore-scripts`, builds, checks and hands over the tarballs, the publishing
job checks that each tarball is the package and version it expects, actions in both jobs are pinned to commit SHAs, and
the workflow runs on pushes to `main` only. Before publishing, `sdk-pack` refuses a version npm already has with
different content. Both jobs run only while the repository variable `NPM_PUBLISH_ENABLED` is `true`, set by the owner
after the bootstrap (organisation, a `0.0.0-placeholder` per package, four trusted publishers, the environment, token
publishing disallowed); the first release replaces the placeholder as `latest`. Accepted by the owner: a published
version practically cannot be withdrawn, only deprecated; provenance proves where a version was built, not that it is
harmless (lockfile review is the guard); "nobody publishes by hand" is enforced by npm settings, not code.
*Source: ADR 0405; ADR 0158.*
