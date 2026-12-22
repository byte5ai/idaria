# Deployment

Run idaria beyond your own machine: one click on Render, one command on Fly.io,
or any host that runs Node and Postgres. For a local install, see
[Getting started](getting-started.md).

## Required production secrets

The shipped image runs with `NODE_ENV=production`, which makes **two** keys
mandatory at boot: `VAULT_KEY` (secret vault) and, since v0.115,
`CREDENTIAL_KEYCHAIN_KEY` (credential keychain, a separate trust domain, so a
separate key). Without either the kernel refuses to start (this is
intentional; the dev fallback writes the master keys into the data volume, which
is not safe at rest). Generate each with `openssl rand -base64 32` (two
different values, never rotated casually) and wire both as platform secrets
before the first deploy. The Render blueprint and `fly/deploy.sh` generate both;
on a self-managed host set them yourself before first boot.

Upgrading an existing instance from a version older than v0.115? Add
`CREDENTIAL_KEYCHAIN_KEY` **before** pulling the new image, or the boot health
gate fails and the rolling updater rolls back. The bundled `docker-compose.yaml`
defaults to `NODE_ENV=development` so the dev fallback stays available for local
`docker compose up` without configuration. When you re-use the compose file as
a starting point for a non-local deploy, set `NODE_ENV=production`, `VAULT_KEY`
and `CREDENTIAL_KEYCHAIN_KEY` in `kernel/.env` before the first boot. The
project-root `.env` and the shell work as well, and a value set there wins over
`kernel/.env`. `docker compose logs middleware | grep 'master key'` then shows
`loaded from VAULT_KEY env`.

## Password policy for local accounts

Under `NODE_ENV=production` local passwords follow the strict policy: at least
15 characters, not a commonly used password or a repeating pattern, and the
e-mail address, the name, `idaria` and the host name do not count towards the
length. There are no digit or symbol rules. The first admin's password in the
setup wizard, every password an admin sets, and `ADMIN_BOOTSTRAP_PASSWORD` must
meet it. Under `NODE_ENV=development` (the bundled compose file) the policy is
relaxed to 8 characters; the kernel warns about that on every boot and the
admin UI shows it. `AUTH_PASSWORD_POLICY=strict` or `relaxed` overrides either
default; with the compose file, set it in `kernel/.env`. Existing accounts keep signing in after an update; an account whose
password is below the policy is marked in the user list at its next sign-in,
and an admin password reset clears the mark
([ADR-0396](adr/REDIRECTS.md#0396)).

## Targets

- **One-click cloud**: deploy the minimal core into your own Render
  workspace. [`render.yaml`](../render.yaml) provisions the kernel,
  admin UI, and Postgres (pgvector), and generates `VAULT_KEY` and
  `CREDENTIAL_KEYCHAIN_KEY`. On first boot the kernel log shows the one-time
  setup token the first-admin `/setup` wizard asks for; your LLM is connected
  afterwards under **System → LLM access** (`/system/llm`). Runs on paid instance types (the
  kernel needs a persistent disk).

  [![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/byte5ai/idaria)

- **One-command Fly.io**: Fly has no blueprint-style deploy button, so the
  equivalent is one command. [`fly/deploy.sh`](../fly/deploy.sh) provisions
  three apps in your Fly org: kernel (persistent `/data` volume),
  admin UI, and a private [`pgvector/pgvector`](https://hub.docker.com/r/pgvector/pgvector)
  Postgres (the same image the compose stack uses; Fly's own Postgres
  offerings either lack pgvector or gate it behind a dashboard toggle). It
  generates `VAULT_KEY`, `CREDENTIAL_KEYCHAIN_KEY` and the database password,
  and deploys the GHCR images. Needs a logged-in `flyctl`; roughly $10/month.
  The `/setup` wizard then asks for the setup token from
  `fly logs -a <middleware-app>`:

  ```bash
  git clone https://github.com/byte5ai/idaria.git && cd idaria
  ./fly/deploy.sh
  ```

- **Bring-your-own**: the runtime is a stock Node + Postgres app; any host
  that can run both works (Kubernetes, ECS, plain VM).

To move a running deployment to a newer version, follow the
[upgrade guide](upgrading.md).

## Subscription CLIs (Claude Pro/Max and others)

The published `idaria-middleware` image bundles no vendor CLI: redistributing a
proprietary CLI in a public image is a licence risk ([MOD-12](areas/models.md#mod-12)).
To run agents on a subscription instead of an API key, add the CLI yourself:

- **In the admin UI (recommended):** open **System → LLM access** (`/system/llm`), pick the
  subscription CLI and install it. The kernel runs `npm install` from the public npm
  registry into `CLI_TOOLS_DIR` (default `<PLATFORM_DATA_DIR>/cli-tools`). The shipped
  Compose, Render and Fly configs set `PLATFORM_DATA_DIR=/data`, so the install lands on the
  persisted volume and survives restarts and updates. On your own host, point
  `PLATFORM_DATA_DIR` (or `CLI_TOOLS_DIR`) at a directory on a persistent volume; setting the
  variable without mounting a volume there does not help, and the install goes with the
  container. It takes the latest version unless a version is given
  (`POST /api/v1/admin/cli-backends/claude/install` with `{ "version": "2.1.312" }`
  pins the version the image used to bundle). Then sign in on the same page; the in-app
  sign-in supports Claude only (Codex and Gemini can be installed but not signed in there).
- **A derived image:** check out the release you run, then build the kernel image with the
  switch on, which installs the pinned `CLAUDE_CODE_VERSION`:

  ```bash
  git checkout vX.Y.Z
  docker build --build-arg INSTALL_SUBSCRIPTION_CLIS=true \
    --build-arg IDARIA_VERSION=vX.Y.Z -t my-idaria-middleware:vX.Y.Z .
  ```

  With Compose, point the `middleware` service at it in a `docker-compose.override.yaml`
  next to `docker-compose.yaml`. Take the tag from the same `IDARIA_VERSION` pin as the
  other services, so the override never keeps an old release:

  ```yaml
  services:
    middleware:
      image: my-idaria-middleware:${IDARIA_VERSION:?set IDARIA_VERSION in .env}
  ```

  Compose loads this file on its own only when you name no files; if you list them in
  `COMPOSE_FILE` or with `-f`, add `docker-compose.override.yaml` to that list. Set
  `IDARIA_VERSION=vX.Y.Z` in the project-root `.env`, then run
  `docker compose up -d middleware web-ui`, so the admin UI runs the same release. Update
  such a stack by hand: build the new release the same way, set its tag in `.env`, and run
  the same command. The one-click updater
  pulls the running image's repository at the new release tag; a locally built image is
  not in any registry, so the update stops while pulling, before any container is
  replaced. It works only if you publish each derived release under that repository
  name. Check the vendor's licence terms before you push such an image anywhere others
  can pull it.

  A CLI installed earlier in the admin UI still takes precedence: the kernel runs
  `<CLI_TOOLS_DIR>/bin/claude` when it is executable and falls back to the image's copy
  only otherwise. To use the version pinned in the image, delete that file (with
  Compose: `docker compose exec middleware rm /data/cli-tools/bin/claude`).

Sign-ins live on the volume (`CLAUDE_CONFIG_DIR=/data/claude-cli`), never in the image.

## Developer endpoints

`/api/dev` (graph and memory browser) shows every account's data to any signed-in
administrator. `DEV_ENDPOINTS_ENABLED=true` turns both browsers on at boot; never
set that on a public deployment. Under `NODE_ENV=production`, or with
`DEV_ENDPOINTS_LOOPBACK_ONLY=true`, they answer only requests that reach the kernel
over its own loopback interface.

In Docker Compose that means from inside the `middleware` container. A request to
the published port on the host, also through an SSH tunnel, reaches the kernel from
the Docker bridge address, and one from idaria Admin comes from the `web-ui`
container. Even with a valid session both get `403 dev.loopback_only`, so idaria
Admin cannot show the knowledge graph there.

To ask from inside the container, sign in to idaria Admin as an administrator, copy
the value of the `idaria_session` cookie from the browser's developer tools and paste
it when `read` waits (nothing is shown):

```bash
read -rs SESSION
docker compose exec -e SESSION="$SESSION" middleware node -e '
  fetch("http://127.0.0.1:8080/api/dev/graph/stats", {
    headers: { cookie: "idaria_session=" + process.env.SESSION },
  }).then(async (res) => console.log(res.status, await res.text()))'
unset SESSION
```

## Troubleshooting

**`VAULT_KEY` or `CREDENTIAL_KEYCHAIN_KEY` missing at boot.** A production
image (`NODE_ENV=production`) refuses to start without both keys, on purpose
(`CREDENTIAL_KEYCHAIN_KEY is required when NODE_ENV=production` is the
message since v0.115). Generate each with `openssl rand -base64 32` and set
them as secrets before deploying.

**Update rolled back with `health gate failed: never_reachable`.** The new
image never answered `/health` within the gate window, so the updater restored
the previous version, and the instance keeps running. The most common cause is a
secret the new version requires at boot that the old one did not, above all
`CREDENTIAL_KEYCHAIN_KEY` when coming from a version older than v0.115. Check
the kernel logs from the failed boot right away (hosted log retention is
short), add the missing secret, and re-run the update. See
[Required production secrets](#required-production-secrets).
