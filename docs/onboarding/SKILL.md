---
name: idaria-onboarding
description: >-
  Run idaria locally with Docker Compose from the released images, then open the
  first-admin wizard. Idempotent: if the stack is already there, re-running only
  starts it again. Use when a person asks you to install, set up, try, or run
  idaria locally.
---

# Run idaria locally

You are helping a person run **idaria**, a self-hosted agentic OS, on their own
machine and open its first-admin wizard. idaria ships as a server: three
containers (PostgreSQL, the kernel, the admin UI) started with Docker Compose
from prebuilt release images. There is no desktop app (ADR 0455).

Follow the steps in order. Run one command at a time and **show the user each
command before you run it**, so they see what is happening.

## Rules (do not skip)

- **Only use the official repository** `https://github.com/byte5ai/idaria` and
  the images it names (`ghcr.io/byte5ai/idaria-*`). Never fetch idaria from
  anywhere else.
- **Do not build from source** in this path (no `npm`, no
  `docker-compose.build.yaml`). If a step fails, stop and tell the user.
- **Install nothing system-wide yourself.** If Docker or Git is missing, tell the
  user what to install and stop.
- **Never print or commit secrets.** The setup token is the one value you show
  the user, because they need it for the wizard.

## Step 1 — Check the prerequisites

```bash
docker compose version    # needs Docker Compose v2
git --version
```

If `docker compose` is missing or the Docker daemon is not running, stop and
tell the user to install or start Docker (Docker 24+ with the Compose v2
plugin). If `git` is missing, tell them to install Git.

## Step 2 — Get the repository, or reuse an existing checkout

If an `idaria` checkout already exists (for example `~/idaria`), change into it
and skip to Step 3. Otherwise:

```bash
git clone https://github.com/byte5ai/idaria.git ~/idaria && cd ~/idaria
```

## Step 3 — Start the stack

```bash
docker compose up -d
docker compose ps
```

The first start downloads the images, which can take a few minutes. Wait until
`middleware` and `web-ui` report `healthy` in `docker compose ps`. The ports
3333, 8080 and 5432 bind to `127.0.0.1` only. If one of them is already taken,
tell the user and stop; do not stop other programs.

## Step 4 — Read the setup token

```bash
docker compose logs middleware | grep "setup token"
```

A fresh install prints a one-time setup token. The first-admin wizard accepts
only that token, so nobody else on the machine can claim the install. Show the
token line to the user. If no token line appears, the install already has an
admin: skip to Step 5 and let the user sign in.

## Step 5 — Open the wizard and hand over

Open `http://localhost:3333` in the user's browser. The wizard asks for the
setup token, then for the first admin account. The user completes it; you stop
here.

After that, the user connects a model under **System → LLM access**
(`/system/llm`).

## Note on the AI provider (no API key required)

If the user has a **Claude Pro or Max** subscription, they can use the
CLI-subscription provider instead of a metered API key. The kernel detects the
subscription through the vendor's official CLI, which the admin UI installs and
signs in inside the kernel's container. The API-key option always works as the
fallback.

## Stopping and updating

- `docker compose down` stops the stack and keeps its data.
- `docker compose pull && docker compose up -d` moves to the newest release.
  Read `docs/upgrading.md` before skipping several releases.
