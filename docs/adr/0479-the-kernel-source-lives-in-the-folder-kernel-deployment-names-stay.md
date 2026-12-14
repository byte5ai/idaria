# 0479 — The kernel's source lives in the folder `kernel/`; the names a running instance and CI hold stay

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), kernel maintainers
- **Replaces:** the top-level folder `middleware/`, the identifiers derived from it, the log prefix
  `[middleware]` and the product word "middleware" in code, comments and living documentation

## Context

The glossary retired "middleware" as a product word: the core software is the kernel
([ADR-0464](0464-the-glossary-keeps-industry-english-and-one-word-per-thing.md)). The folder that
holds it, four thousand tracked files, was still called `middleware/`, and so were build
paths, internal identifiers, the npm name of the workspace and the prefix of every log line. The
same word also names things an installed instance and branch protection hold: the Compose
service, the data volume, the image, a variable of the admin UI, the required status checks. The owner decided on 2026-12-11 that the code follows as a hard cut.
What moves with the folder, and what does not?

## Considered Options

- **A — Move the folder and every path, identifier and prose mention; keep the names that live
  outside a checkout.**
- **B — Rename the deployment names too:** lost. The updater pulls the image of the running
  container under its current name, so a renamed image fails every in-place update. A renamed
  volume is a new, empty one: the kernel would start without its vault key. A renamed service
  leaves an orphan that holds the port. A renamed variable leaves every admin UI pointing at
  nothing, because an update keeps the container's old environment. Renamed required checks
  block every open pull request.
- **C — Keep the folder and rename only the prose:** lost; the path is the name contributors and
  agents use most.

## Decision

Chosen option: **A**.

The kernel's source, tests, migrations, packages, sidecars and scripts live under `kernel/`. Build
files, workflows, scripts and documentation name that path. Internal identifiers follow, the
workspace's npm name is `idaria-kernel`, log lines start with `[kernel]`, and "middleware" as the
product's backend reads "kernel" in comments, model texts and living documentation. The local
environment file is `kernel/.env`; a file left at the old path is not read and is moved by hand.

Frozen, each named in the allow-list of a guard test:

- **The Compose service `middleware`, its DNS name and the volume `middleware-data`.** A running
  stack is found and reached by them, and the volume holds the vault key.
- **The image `ghcr.io/byte5ai/idaria-middleware`,** the Render service, the Fly app names and
  configuration file, and the updater settings derived from the service name.
- **The environment variable `MIDDLEWARE_URL`** of the admin UI, and the placeholder
  `MIDDLEWARE_HOST` of the Teams app package template, which another repository fills.
- **The required status checks** `middleware (lint + typecheck + test)` and
  `audit (high+critical block) (middleware)`, and the job ids behind them. Their working
  directories changed; their names did not.
- **The folder `idaria/middleware` inside the desktop app bundle,** held by installed apps.

"Middleware" in its technical sense, a function in a request handler chain, was never the product
word and stays. History is not rewritten: the changelog and its journal, earlier changelog
fragments, upgrade notes of released versions, `specs/`, applied migrations and the file names of
earlier decision records. A path `middleware/…` in them reads as `kernel/…`.

## Consequences

- 🟢 **Good:** One word for the core software in the glossary, the repository, the logs and the
  code. No migration, and nothing an updated instance notices: the image does not contain the
  folder name.
- 🔴 **Bad:** Breaking for everyone who builds from source or works in a checkout (paths, working
  directories, the local environment file), and for repositories that build the SDK from a clone
  or link into this one by path.
- 🔴 **Bad (accepted residual):** The word stays in the deployment names until a separate decision
  with a manual migration per instance. A reader meets `middleware` in a Compose file next
  to a folder called `kernel/`.
- 🔴 **Bad (accepted residual):** A pull request opened before the move that adds a file under
  the old folder recreates it on merge; a guard test fails only then.

## Rules

The rules that implement this decision: [DEP-16](../areas/deployment.md#dep-16),
[CIP-5](../areas/ci-process.md#cip-5), [CIP-8](../areas/ci-process.md#cip-8).

## Changes
