# 0150 — The self-hosted stack is a three-service core from prebuilt images; every optional feature is an overlay file

- **Date:** 2026-11-25
- **Deciders:** Marcel Wege (spec 336, issue #336)
- **Replaces:** a compose file that started nine services unconditionally and built the
  kernel and the web UI from source

## Context

The tracked compose file used to start nine services and build the kernel and web UI from
source: a first `docker compose up -d` ran a full source build, then waited for bucket provisioning
and a 270 MB model pull before the kernel started, and the README described opt-in profiles that
did not exist. Yet the kernel already degrades cleanly without Ollama, object storage and Kroki,
each a built-in plugin switched on by its environment. A first boot should take about a minute on a
cold clone, enabling a feature must start its sidecar *and* set the matching environment on the
always-on `middleware` service, no kernel change should be needed, and a local default must not become an
unsafe public instance by copy and paste.

What is the default self-hosted stack, how are optional sidecars added, and how do the cloud
targets relate to it?

## Considered Options

- **A — Minimal core plus one override file per feature, composed with `-f`.**
- **B — One file with `profiles:` and `.env` toggles:** one file; lost because it takes two coupled
  manual steps, since a profile cannot set environment on a different, always-on service.
- **C — Profiles with always-set environment and a kernel that gates on reachability:** one file,
  one step; lost for v1 because it requires kernel changes.

## Decision

Chosen option: **A**, because each overlay is self-contained and additive, one mechanism couples
"start the sidecar" with "tell the kernel", and the kernel stays unchanged.

The default stack is three services, `middleware`, `web-ui` and `postgres` (pgvector), pulled as
prebuilt multi-arch images tagged with the release version; building from source is itself an
overlay. Each optional feature is one overlay file that adds its sidecar and the environment that
activates its plugin (`storage`, `diagrams`, `embeddings`, `pii-detector`, `skillspector`, `update`); without
it the feature reports itself unconfigured and the boot still succeeds. Host ports bind to loopback
only, and the compose file says not to expose the stack without a reverse proxy and auth layer.
The published image runs in production mode, which demands both master keys; the local compose
file switches to development mode so a local start needs no configuration, and a non-local deploy
drops that switch and sets both keys. Developer endpoints are never switched on by a shipped file.
The one-click Render blueprint and the Fly deploy script provision the same three services from the
same images and generate both keys. The images drop root privileges before the application runs.

## Consequences

- 🟢 **Good:** A cold install pulls three images; optional features cost nothing until chosen.
- 🟢 **Good:** One mechanism couples "start the sidecar" with "tell the kernel".
- 🔴 **Bad (accepted residual):** Multi-`-f` invocations are verbose, and a plain
  `docker compose up -d` later recreates `middleware` without any overlay's environment; administrators
  list their files once in the project-root `.env`.
- 🔴 **Bad (accepted residual):** Overlay dependencies are documented, not enforced: diagrams
  without storage yields a half-configured plugin.
- 🔴 **Bad (accepted residual):** The local default runs in development mode with the master keys
  on the data volume; that is safe only because the ports are loopback-only.
- ⚪ **Neutral:** Compose uses Postgres 17, the CI service container 16. Render and Fly need paid
  instance types because the kernel needs a persistent disk.

## Rules

The rules that implement this decision: [DEP-3](../areas/deployment.md#dep-3),
[DEP-11](../areas/deployment.md#dep-11), [DEP-13](../areas/deployment.md#dep-13).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
