# 0065 — A plugin may propose to extend itself; the kernel refuses any widening, and an administrator can only narrow

- **Date:** 2026-11-25
- **Deciders:** idaria maintainers (implemented in #254 and #255; recorded retroactively)
- **Replaces:** —

## Context

A capability plugin meets its own limits at runtime: a row cap, a missing operation, a page that is
cut off, and the agent using it cannot finish the task. The fix is usually a small new tool on top
of access the plugin already has. Having an administrator rebuild the plugin by hand each time is slow;
letting a plugin or an agent change code on its own is how a system grants itself rights. No
extension may add write access, egress or a data source the plugin does not already hold
([ADR-0016](0016-least-privilege-and-the-agent-envelope.md)), a human decides without being able to
approve an escalation by accident, there is no second build or install path, and every step is on
record.

Under which rule may a plugin's tool set grow at runtime?

## Considered Options

- **A — Declarative proposals, a kernel escalation guard before the administrator, administrator approval that
  can only narrow, materialisation through the existing install path.**
- **B — Agents generate and hot-load code for a plugin:** no waiting for a human; lost because
  capabilities become self-granted, with no review and no reproducible artefact.
- **C — Administrator approval alone decides, escalations shown and approvable:** most flexible; lost
  because one click on a long diff grants write access and the administrator becomes the only control.
- **D — No self-extension; every change is a manual Builder session or a release:** nothing new to
  secure; lost because agents keep failing on structural limits a ten-line tool would lift.

## Decision

Chosen option: **A**, because an escalation becomes impossible to approve, the administrator's question
shrinks to "is this useful", and no new install path appears.

A tool that hits a limit says so with a `LimitSignal` from the plugin API. A plugin, or an agent on
its behalf, may then propose an extension, and the proposal never carries code: either patches to
the plugin's own Builder spec, or a template the plugin itself exports under `selfExtend`. Before
any person sees it, the kernel reduces the proposal to its permission surface and refuses it if the
surface is not provably within what the plugin already holds; unprovable coverage counts as
widening. Only what passes reaches the administrator, who may approve, deny, or approve with further
narrowing, never widening. Agents may only ask, through the `request_self_extension` tool, with a
small cap on pending proposals per plugin. An approved spec goes through the normal Builder install;
an approved template is replayed into the plugin's `selfExtend.apply(ctx)` with the same scoped
context as `activate()`, and the package stays read-only. Every step is audited.

## Consequences

- 🟢 **Good:** A plugin can grow new tools without a release; it cannot grow new rights. In the
  template path that guarantee is structural.
- 🟢 **Good:** The administrator's decision is small: "is this useful", not "is this safe to grant".
- 🔴 **Bad (accepted residual):** Extensions are limited to what the current surface already allows.
- 🔴 **Bad (accepted residual):** Pending proposals and the audit trail live in memory; a restart
  loses them. Only approved template extensions persist.
- 🔴 **Bad (accepted residual):** The surface vocabulary still names retired concepts, and a new
  permission dimension that is not added to it is invisible to the guard.
- 🔴 **Bad (accepted residual):** In the spec path the new tool's code is model-written at build time;
  the guard proves the manifest surface, not what the code does inside it.
- 🔴 **Bad (accepted residual):** `request_self_extension` is a kernel tool for every agent, not
  granted per agent.

## Rules

The rules that implement this decision: [BLD-8](../areas/builder.md#bld-8),
[BLD-9](../areas/builder.md#bld-9), [PLG-121](../areas/plugin-platform-services.md#plg-121).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
