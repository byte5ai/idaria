# 0393 — A plugin runs a tool through `ctx.tools.invoke` only inside a grant: the agent's, or a declared dependency

- **Date:** 2026-12-07
- **Deciders:** Owner (byte5)
- **Replaces:** `ctx.tools.invoke` without a grant question, the follow-up ADR 0366 left open

## Context

`ctx.tools.invoke(name, input)` runs any registered tool handler with no model in the seat, for
deterministic replays such as the fast lane and the canvas. Agents hold tools only through grants
([ADR-0016](0016-least-privilege-and-the-agent-envelope.md)), but this accessor asked no grant
question. A call runs for an agent (its turn or fast lane) or for none (a job, a route). Whose grant covers the call, and
how does the kernel know which agent it is?

## Considered Options

The rule:

- **A — The agent's grant when the call runs for an agent; a declared dependency when for none.**
- **B — Manifest only:** lost: a plugin would reach tools in the turn of an agent holding none.
- **C — Only the plugin's own tools:** lost: removes the fast lane and canvas refresh.
- **D — The calling plugin checks:** lost: a rule every caller must remember is no rule.

Kernel tools with no agent:

- **K1 — Allowed when the manifest lists it:** lost: self-declared, silently extendable, no consent.
- **K2 — Refused for good:** lost: closes a use the issue named as wanted.
- **K3 — Refused until an administrator confirmed the declaration.**

System functions (the canvas helper) that name no agent:

- **T1 — A transition:** lost: exceptions by kind tend to stay.
- **T2 — Refuse at once.**
- **T3 — A permanent exception:** lost: one grant model would not hold for system functions.

Who may name the agent:

- **N1 — System functions only.**
- **N2 — Any plugin granted to that agent:** lost: it could pick among its agents from a job.
- **N3 — Only the kernel:** lost: the canvas helper runs outside any kernel frame.

## Decision

Chosen: **A** with **K3**, **T2** (owner, 2026-12-07) and **N1**: one grant model on every path,
decided on facts no plugin can write.

A plugin's own tool always runs; kernel tools bound to one agent's loop never do. For an agent, that
agent's grant alone decides, as in its tool loop: a plugin in an agent's envelope has the agent's
reach, not its own. The agent is named by a system function (administrator-confirmed at install), stated
by kernel code for the fast lane, or known from its turn, which the kernel records where plugins
cannot write; it lends its reach only to plugins it holds and system functions. With no
agent, another plugin's tool runs only when the caller lists that plugin in `depends_on`, and no
kernel tool runs except under an administrator grant (ADR 0407). No plugin kind is exempt. The kernel's
tool and agent registries are bundled-only services.

## Consequences

- 🟢 **Good:** the grant model of ADR-0016 holds on `ctx.tools.invoke` for every plugin kind; the
  fast lane is checked by the kernel against the answering agent.
- 🟢 **Good:** "whose turn is this" has one answer, kept by the kernel.
- 🔴 **Bad:** canvas helper versions that name no agent lose the fast lane, refresh, row details and
  deterministic actions until updated; non-bundled plugins no longer reach the tool and agent
  registries; agentless calls without `depends_on` are refused.
- 🔴 **Bad (accepted residual):** a system function chooses the agent it names, bounded by that
  agent's grants: the trust `agentEnvelope@1` already places in it.
- 🔴 **Bad (accepted residual):** `depends_on` is the plugin's own declaration, and an update may add
  an entry without a new confirmation; it is not an administrator grant.
- 🔴 **Bad (accepted residual):** a refusal tells the caller that a tool exists and whether the agent
  holds it.
- 🔴 **Bad (accepted residual):** code that bypasses the plugin API in the kernel's process is not
  bound; a streamed turn its consumer neither finishes nor closes is not ended.

## Rules

The rules that implement this decision: [AGT-132](../areas/agent-model-access.md#agt-132), [AGT-133](../areas/agent-model-access.md#agt-133), [PLG-54](../areas/plugin-platform-tools.md#plg-54), [PLG-55](../areas/plugin-platform-tools.md#plg-55), [PLG-59](../areas/plugin-platform-tools.md#plg-59), [TRN-25](../areas/turn-pipeline-origin.md#trn-25), [TRN-35](../areas/turn-pipeline-origin.md#trn-35), [CON-34](../areas/conductor-actions.md#con-34).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
