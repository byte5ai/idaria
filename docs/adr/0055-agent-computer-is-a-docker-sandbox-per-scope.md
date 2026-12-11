# 0055 — An agent's computer is a Docker container per scope, off by default, with wired limits and a command floor

- **Date:** 2026-11-25
- **Deciders:** idaria maintainers (issue #576; implemented in #776, #777, #779; limits hardened
  in #1256 and #1286; recorded retroactively)
- **Replaces:** —

## Context

Some tasks need a shell: run a script, transform a file, install a tool and use it again in the
next turn. The kernel process must never run a model-written command itself, and the "plugin
sandbox" of [ADR-0017](0017-model-gateway-and-execution-contexts.md) is a network policy for plugin
code in the kernel process, not a place to execute commands. A declared restriction must be an
applied one, no missing flag, policy or limit may mean "allowed" or "unlimited", work must survive
between tool calls of one chat, and other backends must fit later without touching the tool.

Where do agent-issued commands run, and what bounds them?

## Considered Options

- **A — A narrow sandbox contract, a local-Docker backend with one container per scope, and an
  `execute` tool that is off by default and applies an org command floor itself.**
- **B — Run commands in the kernel container behind a deny list:** no extra runtime; lost
  because one missed pattern reaches the vault and the database.
- **C — A model provider's hosted code-execution service:** no infrastructure; lost because it binds
  the feature to one provider and data leaves the instance outside the Privacy Shield.
- **D — A fresh container per command:** nothing to clean up; lost because installed tools and files
  do not survive between calls and every command pays a container start.

## Decision

Chosen option: **A**, because the restriction is enforced and testable, model-written commands never
touch the kernel process, and the backend can be replaced without changing the tool.

An agent's computer is one Docker container per chat scope, re-found after a restart without
any kernel state; a turn without a scope gets a container of its own, never a shared one. The
default profile is closed: no network, not persistent, short run time, capped output. Every
container gets memory, CPU and process ceilings that an administrator can tune but never switch off; a
value Docker would not enforce falls back to the next source, and a container whose limits are not
visibly in force runs nothing. File paths are clamped, not re-rooted. The `execute` tool exists only
when the administrator turns on `sandbox_execute_enabled` on the agent runtime; before it touches a
sandbox it refuses the org floor (recursive delete, force-push, destructive SQL, fork bombs,
pipe-to-shell), any policy it cannot resolve, any command it cannot fully normalise, and anything
that would need approval. The sandbox registry is wired and idle containers are removed only when an
administrator acts (ADR 0361).

## Consequences

- 🟢 **Good:** A model-written command never runs in the kernel process, has no network by default
  and cannot exhaust the host.
- 🟢 **Good:** Installed tools and files persist per chat scope without any state in the
  kernel.
- 🔴 **Bad (accepted residual):** The kernel needs a `docker` CLI and a daemon it can drive. An
  instance without one cannot enable the tool, and access to a Docker daemon is host-level power
  the administrator hands to the kernel.
- 🔴 **Bad (accepted residual):** Containers of finished scopes stay until an administrator removes them or
  starts a sweep; nothing cleans up on a schedule.
- 🔴 **Bad (accepted residual):** Commands that would need approval have no approval flow; they are
  refused.
- 🔴 **Bad (accepted residual):** A container isolates by kernel namespaces, not by a VM; the contract
  leaves room for a stronger backend.
- 🔴 **Bad (accepted residual):** `execute` declares no write capabilities; its effects are untyped and
  not deduplicated on replay.

## Rules

The rules that implement this decision: [BLD-1](../areas/builder.md#bld-1),
[BLD-2](../areas/builder.md#bld-2), [BLD-3](../areas/builder.md#bld-3),
[BLD-4](../areas/builder.md#bld-4), [BLD-5](../areas/builder.md#bld-5).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
