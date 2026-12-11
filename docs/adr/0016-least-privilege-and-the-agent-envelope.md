# 0016 — Least privilege by default; everything inside one agent's envelope

- **Date:** 2026-11-19
- **Deciders:** Owner (byte5); spec author iret77; instance default part: owner, 2026-12-01 (ADR 0366)
- **Replaces:** auto-attach of plugins to the default agent (#1491, #1498)

## Context

First boot and every later install path attached every attachable plugin to the default agent,
which also received all unbound traffic: whoever reached it held the master key to every connected
ERP, CRM, HR or mail system. Kernel-registered tools (sandbox code, publishing, process memory,
routines, triggers, calendar, self-extension) were ungated for every agent, and a boot without a
registry offered every tool. Sub-agents, persona skills and the fast path ran "inside" an agent,
some presenting themselves as someone else, yet their cost and context isolation are worth keeping.

What may an agent use, how is that set, and what may run inside one agent's turn?

## Considered Options

- **A — Explicit grants for plugin and kernel capabilities; one envelope per agent, helpers
  inside it; a base-only instance default.**
- **B — Auto-attach with an opt-out per plugin:** convenient demos; lost because every forgotten
  opt-out is a master key.
- **C — Role-based bundles** ("admin", "sales" profiles with broad grants): faster setup; lost
  because bundles drift toward broad access and reach becomes implicit again.
- **D — A as first decided, where an agent with all-system access may become the instance default
  after a confirmation, and only kernel tools get gated:** lost (ADR 0366)
  because a confirmation does not shrink the blast radius: an unaddressed message still reaches
  every system the default holds.
- **E — Restrict the default agent by convention** (a UI warning): lost because nothing
  stops an API call, an import or a forgotten click; the kernel is the only reliable place for a
  security rule.

## Decision

Chosen option: **A**, because least privilege must be the default, not a hardening step, and
nothing inside an agent may speak as someone else or use more than the agent may.

An agent's envelope is its identity, instructions, personality, boundaries, model policy, skills,
capability grants and memory scope, capped by the audience's rights; every path that answers for
it renders under its identity, boundaries and AI disclosure. Nothing is granted by installing; the
administrator picks agents, including the first one's capabilities at onboarding. Kernel
tools that write, execute, publish or start later work are kernel capabilities, granted, audited
and refused like plugin grants; a kernel tool on no list is refused (fail closed). Every
agent's reach (read and write separated) is shown in the UI, and granting all-system access or
making such an agent a per-user or per-channel default needs a confirmation and is audited. The
instance default agent, and every surface without its own agent, holds only the fixed base
modules: no system outside the instance, no write outside the agent's envelope, no code, no
publishing, nothing that runs later; the kernel refuses grants to it. Adding a base module changes
this decision. Helpers, working modes and the
fast lane run inside the agent's envelope, have no name towards people and show in the
trace as the agent's work. The audience floor is on by default. Anything that needs another
envelope is a consultation ([ADR 0018](0018-consultation-instead-of-delegation.md)).

## Consequences

- 🟢 **Good:** One compromised chat reaches one agent's grants; an unaddressed message
  reaches no third-party system and runs no code.
- 🟢 **Good:** Cost and context isolation of helpers and the fast lane survive.
- 🔴 **Bad (accepted residual):** More setup for administrators: every capability is a deliberate
  grant, and the agent editor and onboarding carry one more grant kind.
- 🔴 **Bad (accepted residual):** Instances that ran their work on the default agent lost those
  tools on upgrade until the administrator creates a named agent and binds channels or routines to it.
- 🔴 **Bad (accepted residual):** Canvas deterministic actions on plugin tools do not work on the
  default agent; the canvas needs a binding to a named agent.

## Rules

The rules that implement this decision: [AGT-6](../areas/agent-model.md#agt-6), [AGT-16](../areas/agent-model.md#agt-16), [AGT-17](../areas/agent-model.md#agt-17), [AGT-18](../areas/agent-model.md#agt-18), [AGT-19](../areas/agent-model.md#agt-19), [AGT-20](../areas/agent-model.md#agt-20), [AGT-21](../areas/agent-model.md#agt-21), [AGT-22](../areas/agent-model.md#agt-22), [AGT-23](../areas/agent-model.md#agt-23), [AGT-24](../areas/agent-model.md#agt-24), [AGT-25](../areas/agent-model.md#agt-25), [AGT-26](../areas/agent-model.md#agt-26), [TRN-35](../areas/turn-pipeline-origin.md#trn-35), [WUI-11](../areas/web-ui-agents.md#wui-11).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
