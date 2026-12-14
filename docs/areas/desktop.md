# Desktop — rules (the shell and its supervisor, secrets and the embedded database, the renderer bridge, installers and updates)

<!-- Paths are relative to the repository root. The kernel halves of the desktop exemptions are AUT-36, AUT-26 and MEM-1;
the SCRAM rule for the kernel's own connections is MEM-41. -->

**Code:** `desktop/src/` (`supervisor`, `kernelEnvDefaults`, `embeddedDb*`, `scramOnlyConnect`, `secrets*`, `bridgeSurface`,
`ipc`, `ipcSender`, `navigation*`, `shellView`, `updater`, `dbSnapshot`, `snapshotRetention`, `updateAttempts`,
`updateHoldBack`, `shellLocale`, `shellStrings`), `desktop/scripts/`, `desktop/electron-builder.yml`,
`.github/workflows/{desktop-apps,desktop-upgrade-smoke}.yml`
**Decisions:** [ADR-0153](../adr/0153-desktop-secret-custody-and-shell-trust-boundaries.md) the shell holds the master keys, [ADR-0154](../adr/0154-desktop-shell-supervises-the-unmodified-stack-with-bundled-postgres.md) the shell supervises the
unmodified kernel

## The shell and its supervisor

<a id="dsk-1"></a>**DSK-1** — The desktop app is an Electron shell that supervises, never reimplements: `supervisor.ts` owns
the lifecycle embedded database → kernel → web UI. Kernel and web UI are the ordinary builds (`middleware/dist`, Next
`output: 'standalone'`), staged by `desktop/scripts/stage-runtime.mjs` and shipped as unpacked `extraResources`
outside the asar; the web UI is built from the idaria-admin commit `admin-ui.json` pins (`desktop-apps.yml` checks it
out into `./web-ui` through `.github/actions/checkout-admin-ui`, and `stage-runtime.mjs`, `desktop/src/paths.ts` and
`electron-builder.yml` read `./web-ui`; a tag cut before the split builds its own in-tree `web-ui/`). `stage-runtime.mjs`
replaces each `@idaria/*` workspace symlink with a copy of its target and fails on a dangling one. Children run from
Electron's own binary with `ELECTRON_RUN_AS_NODE=1` (`spawn(process.execPath)`), so the kernel runs on Electron's Node
while servers, development and the kernel's CI jobs run Node 26 (the desktop shell's own CI test job runs Node 24). The database is a real PostgreSQL: `embeddedDb.ts` drives the bundled
`initdb`/`postgres` and pgvector (`resourcesPath/idaria-pg`), and the kernel connects through its normal `DATABASE_URL`
and runs all existing migrations. Accepted by the maintainers: two Node majors run the same kernel, and on Electron's
Node it is checked only by the native-module load step and by starting a built app; the installer carries a Postgres
engine of about 130 MB and per-architecture native modules, which rules out a universal macOS binary.
*Source: ADR 0154; ADR 0364; ADR 0442.*

<a id="dsk-2"></a>**DSK-2** — The shell starts the kernel with `NODE_ENV=production`, `HOST=127.0.0.1`,
`IDARIA_DESKTOP_EMBEDDED=true`, `IDARIA_EMBEDDED_DB=1`, `IDARIA_DB_REQUIRE_SCRAM=1`, `IDARIA_VERSION=v<app version>` and,
in a packaged app, `BUILT_IN_PACKAGES_DIR=<kernel>/node_modules/@idaria` (so the orchestrator plugin and the kernel
share one module instance), all set after `...process.env`, so an inherited value cannot override them. The literal
loopback `HOST` with `IDARIA_DESKTOP_EMBEDDED` is the desktop exemption of the setup token
([AUT-36](auth-api.md#aut-36)); `NODE_ENV=production` makes the password policy `strict`
([AUT-26](auth-identity.md#aut-26)); `IDARIA_EMBEDDED_DB=1` makes the knowledge graph read the live `DATABASE_URL`
([MEM-1](memory.md#mem-1)). `kernelEnvDefaults.ts` turns the kernel's mDNS advertiser off (`IDARIA_UI_MDNS_ENABLED=false`)
unless the user set it; an explicit `true` or `false` wins, any other value is logged and ignored. One start, restart or
stop runs at a time; a generation token keeps intentionally killed children from being reported as crashes; quit blocks
until the database is flushed and closed (not during an update install, which electron-updater drives). There is one
`BrowserWindow`, and every navigation goes through the arbiter in `shellView.ts`, so a finishing boot cannot overwrite
an open wizard and a superseded navigation does not commit. Setup counts only after a successful boot: the wizard
stores `configured` but `completed: false` and marks `completed` after the stack came up; a failed first boot offers
"Re-run setup" instead of a boot loop. A wizard switch changes the kernel or does not exist: the one switch,
Attachments, reaches the kernel as environment (`ATTACHMENT_STORE_DIR`), an inherited value cannot turn it on, and the
shell checks `/health` against it. Accepted by the maintainers: free-port selection has a TOCTOU window.
*Source: ADR 0154; ADR 0153; ADR 0103.*

## Secrets and the embedded database

<a id="dsk-3"></a>**DSK-3** — One OS-encrypted file, `secrets.enc` in the data folder, holds `VAULT_KEY`,
`CREDENTIAL_KEYCHAIN_KEY`, the wizard's provider keys and the two database passwords, encrypted with Electron
`safeStorage` (Keychain, DPAPI, Secret Service). A packaged build refuses to store, and to read plaintext, secrets when OS
encryption is unavailable. New keys are created only when the file is missing; an existing file that cannot be read,
decrypted or parsed throws `SecretsUnreadableError` and is never replaced. Every rewrite is backup (`<file>.bak`; a
failing copy aborts), temp file, rename. Accepted by the maintainers: the recovery key is `VAULT_KEY` itself and
display-only, with no import path, so a lost or unreadable `secrets.enc` without a snapshot means lost data; `VAULT_KEY`,
provider keys and the kernel role's password travel in the child environment, readable by same-user processes.
*Source: ADR 0153.*

<a id="dsk-4"></a>**DSK-4** — Two database roles, SCRAM only. `idaria` (the bootstrap superuser) is used by the shell
alone, and its password never leaves the shell process; the kernel connects as `idaria_kernel`, which owns the database
and is `NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`. The shell owns `pg_hba.conf` (`scram-sha-256`
rules for exactly these two roles, nothing else) and rewrites it only while the server is stopped. On macOS and Linux
the server listens only on a Unix socket in a directory no other OS user can enter (0700, no TCP listener); on Windows on
loopback TCP (`127.0.0.1`). Clients accept SCRAM only: the shell through `scramOnlyConnect.ts`, the kernel through
`IDARIA_DB_REQUIRE_SCRAM=1` ([MEM-41](memory-stores.md#mem-41)). Accepted by the maintainers: on Windows the loopback
port is shared, and another local user who binds it fails the boot (and learns no password).
*Source: ADR 0153.*

## The renderer bridge and navigation

<a id="dsk-5"></a>**DSK-5** — The renderer bridge is gated twice. The preload classifies the document (`bridgeSurface.ts`:
`wizard`, `boot`, `app`, `none`) as defence in depth; the boundary is the main process: every channel is registered for
one surface and checked against `event.senderFrame` (the real install path of the bundled page, or the web UI's exact
origin) and the navigator's current view. Setup channels answer only the bundled wizard while the wizard is the view;
the web UI gets `uiReady` and `setUiLocale` only, and it calls only these two when it runs in the desktop app; no other
document gets any channel. The main frame stays on the app's own loopback origins (web UI, kernel); other web links open
in the system browser; `javascript:`, `data:`, `file:` and custom schemes are refused; no permission, `openExternal`
included, is granted by default (only an allowlist for the main frame of the app's own documents). A foreign sign-in page
reached by server redirect may continue its own web hops and gets no bridge. The shell keeps its own string tables
(`shellStrings.ts`, `renderer/wizard-i18n.js`); its dialogs, tray and updater follow the language the web UI pushes
(`setUiLocale`, exactly `en` or `de`, persisted for dialogs before the renderer is up), while the first-run wizard, which
runs before the UI, follows the OS locale. The shell's UI locales are a literal pinned in
`desktop/test/shellLocale.test.mts` (`['de', 'en']`, mirroring `SHELL_UI_LOCALES`), moved together with the UI in the pin
bump.
*Source: ADR 0153; ADR 0159; ADR 0364.*

## Installers and updates

<a id="dsk-6"></a>**DSK-6** — Installers are built on request: `desktop-apps.yml` is started by hand (`workflow_dispatch`,
input `tag` of a published release) and attaches installers and update feeds to that release, apart from the image
pipeline so neither blocks the other; `auto-release.yml` does not call it. Targets: macOS `dmg` and `zip`, Windows `nsis`,
Linux `AppImage` and `deb`. One runner per architecture (macOS arm64 on `macos-latest`, x64 on `macos-26-intel`; no
cross-arch mac build). The GitHub "latest" flag belongs to the desktop installers: only `flag-latest` moves it, to the
highest published non-prerelease release that carries the merged `latest-mac.yml`, and only when `mac-update-feed`
reports the feed and all referenced installers attached. Each mac job holds back its `latest-mac.yml`; `mac-update-feed`
merges both (`merge-mac-update-feed.mjs`) and adds `minimumSystemVersion` as a Darwin kernel version, and a missing mac
artifact fails the job; `afterPack.js` fails a mac build whose `LSMinimumSystemVersion` does not match that floor. The
version comes from the tag: `desktop/package.json` stays a placeholder in git, `set-desktop-version.mjs` writes the
release version before packaging, and CI refuses to build when it did not land. `afterPack` runs
`check-packaged-runtime.mjs` on every platform, and a release step checks that the middleware's native modules load
under Electron's Node. Accepted by the maintainers: GitHub retires x86_64 macOS runners in August 2027, and the Intel leg
then goes or moves to a self-hosted runner.
*Source: ADR 0152; ADR 0372.*

<a id="dsk-7"></a>**DSK-7** — Signing is fail-soft, verification is not. Without secrets the build still produces
installers (ad-hoc on macOS); with Apple secrets it signs, notarizes and staples; Windows uses Azure Trusted Signing (the
legacy `.p12` path only for certificates issued before 2023-06-01). When signing is configured and an artifact comes out
unsigned, the build fails (a partial Azure configuration fails too), and the Windows publisher name from the signing
certificate is pinned into `app-update.yml` and checked. The macOS Developer-ID check runs with notarization; a hand-started
`notarize=false` build is marked not releasable. Known deviation: see [#2942](https://github.com/byte5ai/idaria/issues/2942). Accepted by the maintainers: until
Windows signing secrets exist in a repository, its Windows installers ship unsigned and SmartScreen warns.
*Source: ADR 0152.*

<a id="dsk-8"></a>**DSK-8** — Updates: electron-updater reads the GitHub Release feed (`publish: provider: github`), with
`autoDownload` on and `autoInstallOnAppQuit` off; the shell installs only after the user accepted and after a pre-update
snapshot of `pgdata` plus `secrets.enc` (the stack stopped first). Snapshots have unique names; three are kept
(`SNAPSHOTS_TO_KEEP`), pruning runs before the copy, and a partial snapshot is removed. After two failed install attempts
for one version (`MAX_INSTALL_ATTEMPTS = 2`) the app stops prompting for that version and explains why. A held-back Mac
is told so: `updateHoldBack.ts` tells "below the macOS floor" from "already current". `desktop-upgrade-smoke.yml`
installs a build on clean macOS, Windows and Linux runners, completes the wizard and upgrades over a baseline release.
Accepted by the maintainers: snapshots are full cluster copies, up to three on the user's disk, and `platform-data/` is
not in them; the smoke does not cover Gatekeeper, installs through the auto-updater, the `.deb` package or Intel Macs,
and is dispatched by hand.
*Source: ADR 0152.*
