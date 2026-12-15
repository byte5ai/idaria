# Getting started

Run idaria on your own machine, take the first run from prompt to receipt, and
switch on the optional features. To run it anywhere else, read
[Deployment](deployment.md) first: production needs two secrets.

## Prerequisites

The quickstart runs entirely in containers, so the host stays light:

- **Docker 24+** with the Docker Compose v2 plugin (the `docker compose`
  subcommand, not the legacy `docker-compose` binary)
- **Git**, to clone the repository

That is the whole list for running idaria. A local Node toolchain is only
needed when you build the services from source or develop plugins:

- **Node 26.x** for the kernel and admin UI outside Docker. The major
  version lives in `.nvmrc`, so `nvm use` picks it up. The kernel blocks
  installation on a mismatched major version, so the kernel is built and
  tested on the one Node line the images ship.

See [`CONTRIBUTING.md`](../CONTRIBUTING.md) for the full from-source setup.

## Quickstart

```bash
git clone https://github.com/byte5ai/idaria.git && cd idaria

# 1. Bring up the minimal core: postgres + kernel + admin UI.
#    Images are pulled prebuilt from GHCR, so first boot is a download,
#    not a source build. No config needed to start.
docker compose up -d

# 2. Copy the one-time setup token the kernel printed at start.
#    The first-admin wizard only accepts it, so nobody else can claim
#    your fresh install.
docker compose logs middleware | grep "setup token"

# 3. Open the admin UI and complete the first-admin wizard with that token.
open http://localhost:3333
```

`docker compose up -d` pulls exactly three services and nothing else. Open the UI,
create the first admin with the setup token, connect your LLM under
**System → LLM access** (`/system/llm`), and run your first agent team. Diagrams, embeddings, and
object storage are opt-in (see [Optional features](#optional-features)). Prefer
to choose the token yourself? Set `ADMIN_SETUP_TOKEN` (16+ characters) in
`kernel/.env` before the first start.

Pin a specific release instead of the latest with the `IDARIA_VERSION` shell
variable (or a project-root `.env` file, not `kernel/.env`: a line there neither
pins the image nor changes the version the instance reports), or build the
images from source instead of pulling:

```bash
IDARIA_VERSION=v0.3.0 docker compose up -d                              # pin a release

# build locally: fetch the admin UI source first, then build both images
node scripts/admin-ui-checkout.mjs
docker compose -f docker-compose.yaml -f docker-compose.build.yaml up -d --build
```

The admin UI source is not part of this repository: it lives in
[`byte5ai/idaria-admin`](https://github.com/byte5ai/idaria-admin).
`node scripts/admin-ui-checkout.mjs` (needs Node and `git`) clones it into
`./web-ui` at the commit pinned in `admin-ui.json`. Without that directory the
build stops with `unable to prepare context: path ".../web-ui" not found`.

> **Pull fails with `manifest unknown`?** The GHCR images publish on each
> release, so a brand-new checkout can briefly predate the first published
> image. Build from source with the two build lines above until a release lands.

## Let your AI assistant set it up

Prefer not to type the commands yourself? If you use an AI assistant that can
run commands on your machine (Claude Code, the Claude app, Codex), paste the
prompt below into a chat. The assistant fetches a public skill file, checks
that Docker and Git are there, runs the quickstart above and opens the
first-admin wizard for you. idaria ships as a server only; there is no desktop
app ([ADR 0481](adr/0481-idaria-ships-as-a-server-only.md)).

```text
Install idaria on my machine by following this skill file, step by step:
https://raw.githubusercontent.com/byte5ai/idaria/main/docs/onboarding/SKILL.md
```

On a **Claude Pro/Max** subscription you can pick the CLI-subscription provider
instead of a metered API key; the admin UI installs and signs in the `claude` CLI
inside the kernel's container. Otherwise the API-key option always works. See [`onboarding/SKILL.md`](onboarding/SKILL.md) for exactly
what it runs.

## First run: from prompt to audit receipt

idaria clicks once you watch a team of agents do real work and hand you a receipt
for it:

1. Run **`docker compose up -d`**. The minimal core (postgres, kernel, admin UI) comes up together.
2. **Open `http://localhost:3333`** and finish the first-admin `/setup` wizard
   with the setup token from `docker compose logs middleware`.
3. **Start a demo agent team** from a single prompt in the web chat.
4. **Watch it work.** The agent runtime streams turns and dispatches tools across
   the agents in the team.
5. **Open the run's trace.** The per-run call-stack viewer shows every step, tool
   call and decision of the run. The trace is telemetry. The audit record is the
   hash-chained receipt under `/admin/receipts` (Postgres backend), written
   best-effort for each turn in which the Privacy Shield acted. A turn whose
   receipt write failed has none, and the server log records the failure.

What the Privacy Shield, the fact check and the receipts cover, and where
they stop, is listed in [Trust & privacy](trust-and-privacy.md).

**Users are all administrators.** Every account you add under **Access → Users** (`/access/users`)
gets full access: user management, API keys and the danger zone included.
Role-based permissions are not available yet, and the user API refuses any
other role (`400 admin_users.invalid_role`). Who did what is recorded in the
admin audit trail under **Access → Audit log** (`/access/audit`).

## Optional features

The minimal core is postgres + kernel + admin UI. Everything else is off by
default. Each optional feature is an overlay file you add with `-f`, which
starts the sidecar and sets the environment that connects the kernel to it.
The table says where a feature needs a further step.

| Overlay | What it adds |
|---|---|
| `docker-compose.storage.yaml` | Object storage (SeaweedFS) for chat attachments. |
| `docker-compose.diagrams.yaml` | Diagram rendering (Kroki). Needs the storage overlay too. |
| `docker-compose.embeddings.yaml` | In-tenant embeddings (Ollama). |
| `docker-compose.pii-detector.yaml` | Person-name detection for the Privacy Shield (GLiNER sidecar). The overlay only connects the detector: masking of what a user types stays off until an administrator switches it on in the Privacy Shield setup (`mask_user_prompt`, default off, see [Trust & privacy](trust-and-privacy.md)). Switch it on for a locale only after the committed harness has passed for that locale on `c0+c1` ([PRV-8](areas/privacy-shield.md#prv-8)); the switch is instance-wide. Without a detector (this overlay, or `PRIVACY_C1_DETECTOR_URL` set to one of your own), masking runs on the regex baseline and does not mask person names. A detector URL entered in the Privacy Shield setup (`c1_detector_url`) takes precedence over the overlay's: clear that field, or point it at `http://pii-detector:8812`, so the kernel uses the new sidecar. |
| `docker-compose.skillspector.yaml` | Advisory code scanning of plugins (SkillSpector sidecar). Scans run when a scanner URL is configured (this overlay, or `SKILLSPECTOR_URL` in `kernel/.env`) and Postgres holds the verdicts; without a scanner URL no scan runs. Installs are never blocked either way. |
| `docker-compose.update.yaml` | Lets Admin → Update apply a new release. Without it the page only reports that one exists. Setup and risks: [Upgrading](upgrading.md#enabling-one-click-updates). |
| `docker-compose.build.yaml` | Not a feature: builds kernel and admin UI from source instead of pulling the released images. Run it with `up -d --build`, as in the build command above; without `--build` Compose can pull the released images instead. |

```bash
# Object storage (SeaweedFS, S3 API on localhost:9000): chat attachments
docker compose -f docker-compose.yaml -f docker-compose.storage.yaml up -d

# Diagram rendering (Kroki). Needs object storage, so add both overlays:
docker compose -f docker-compose.yaml \
  -f docker-compose.storage.yaml -f docker-compose.diagrams.yaml up -d

# In-tenant embeddings (Ollama). First boot pulls nomic-embed-text (~270 MB),
# so it needs network access the first time it starts.
docker compose -f docker-compose.yaml -f docker-compose.embeddings.yaml up -d

# Person-name detection for the Privacy Shield. The sidecar image is built on your
# machine from kernel/sidecars/pii-detector, so this needs the repository checkout.
# Masking of user prompts is a separate setting (mask_user_prompt, default off).
docker compose -f docker-compose.yaml -f docker-compose.pii-detector.yaml up -d

# Plugin code scanning. Also built locally, from kernel/sidecars/skillspector.
docker compose -f docker-compose.yaml -f docker-compose.skillspector.yaml up -d

# Storage, diagrams and embeddings at once
docker compose -f docker-compose.yaml \
  -f docker-compose.storage.yaml -f docker-compose.diagrams.yaml \
  -f docker-compose.embeddings.yaml up -d
```

The update overlay needs a token and a `.env` file before its first start;
follow [Upgrading](upgrading.md#enabling-one-click-updates) instead of adding it by hand. Whichever overlays
you run, pass the same `-f` files on every later `docker compose up -d`: a plain
`up` recreates the kernel without their environment.

> **Diagrams and Office files** need a signing secret. Generate one and add it to
> `kernel/.env` as `DIAGRAM_URL_SECRET` before starting the storage and
> diagrams overlays: `openssl rand -hex 32`. Both plugins stay inactive until it is
> set; the boot log names any variable that is still missing. Behind a reverse
> proxy, also set `DIAGRAM_PUBLIC_BASE_URL` there (default `http://localhost:8080`).
> The secret is read once, on the first boot; to rotate it later, enter a new
> value in each plugin's setup field in the Store.
>
> **Download links answer 404 until you grant them.** Diagram images live under
> `/diagrams/dl`, Excel and Word files from Headless Office under `/documents/dl`.
> Grant each path once in the admin UI: Store → *Diagrams* / *Headless Office* →
> **Grants**.

## Troubleshooting

**Port already in use.** The core publishes three host ports: `3333` for the
admin UI, `8080` for the kernel API and `5432` for Postgres. If another process
holds one of them, the affected container exits on start. Free the port, or remap it in your own compose override, then
re-run `docker compose up -d`. If you remap `8080` and use diagrams or Headless Office, set
`DIAGRAM_PUBLIC_BASE_URL` in `kernel/.env` to the new address (for example
`http://localhost:18080`): their download links are built from it and otherwise keep pointing
at `8080`. Where the plugins are already installed, change the base URL in each plugin's
setup field in the Store, because the value is stored at first install.

**Optional overlay not found.** Optional features are overlay files added with
repeated `-f` flags, not Compose profiles. Pass the full filename, for example
`-f docker-compose.yaml -f docker-compose.storage.yaml`. A bare `--profile
storage` matches nothing here.

**Storage overlay fails with `pull access denied for minio/minio`.** Your
checkout predates #1506. MinIO's images were removed from Docker Hub, and the
overlay now runs SeaweedFS (`chrislusf/seaweedfs`) with an `aws-cli` bucket-init
step. Pull the latest `docker-compose.storage.yaml` and start it with
`--remove-orphans` so the old `minio` / `minio-init` containers go away:
`docker compose -f docker-compose.yaml -f docker-compose.storage.yaml up -d --remove-orphans`.
Objects in the old
`minio-data` volume are not migrated: diagram PNGs are rendered again on demand,
but attachments stored before the switch can no longer be read (the bucket
expires every object after 90 days, so this only affects recent ones). Once you
no longer need it, remove the old volume with
`docker volume ls | grep minio-data` and `docker volume rm <name>`.

**Node version mismatch from source.** The kernel names its Node major
version in `.nvmrc` and `engines`, and `npm install` stops with `EBADENGINE` on
a different one. Run `nvm use` in the repository root before installing.

**Missing secrets or a rolled-back update on a deployed instance?** See
[Deployment troubleshooting](deployment.md#troubleshooting).
