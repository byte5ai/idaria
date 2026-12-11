# 0012 — Agents are virtual employees; no orchestrator agent

- **Date:** 2026-11-19
- **Deciders:** Owner (byte5); spec author iret77
- **Replaces:** the orchestrator-owns-every-turn model of #332 (never recorded as an ADR)

## Context

idaria grew up around one "orchestrator" agent that received every turn and delegated to hidden
specialists: tools of Builder-generated agent plugins, database sub-agents, persona skills that
swapped the identity per turn, and Direct Line `#token` addressing patched on top. In the beta a
user worked with a Builder-created "Strategist", and the orchestrator answered in its place without
ever calling it. Pilot customers expect named colleagues whose permissions they can audit; a
person who addresses an agent must get exactly that agent, who answers must never be decided by a
model, and a silent substitute erodes trust faster than an error.

What is the unit a person talks to, and who decides which unit answers?

## Considered Options

- **A — Agents as virtual employees under a deterministic management layer:** speaker and
  envelope follow from routing, which no model can change; needs an explicit default-agent
  configuration per instance.
- **B — Keep the orchestrator, add guards** (identity checks, better delegation footers): least
  churn; lost because a hidden intermediary stays, guards only detect impersonation after a model
  produced it, and the orchestrator stays a super-agent with every plugin attached.
- **C — One orchestrator per team or channel:** smaller blast radius; lost because the same hidden
  intermediary exists per team and a model still picks who answers.

## Decision

Chosen option: **A**, because only A makes "who answers" a property of routing instead of model
behaviour, and there were no customer installations yet, so the change could be made cleanly.

The agent is the only actor: a virtual colleague with identity, personality, instructions,
boundaries, model policy, capability grants, memory and bots. Only agents and
`system` speak to people. Below them runs the management layer (routing, identity, permissions,
discretion, Privacy Shield, scheduling, audit, Conductor); it never answers, has no personality and
never uses a model to choose who answers. "Orchestrator" is no longer a product term. Routing is a
fixed order: explicit addressing, the sender's stored selection, the chat's binding, the
default-agent table (a fresh instance starts with its instance entry `off`), and otherwise a
`system` notice. Availability (who may use an agent, where) is checked before every turn, explicit
addressing included, and a fresh agent is available to nobody. Three later decisions add bounded
exceptions: a lead asking a direct member of its team
([ADR 0384](0384-an-agent-may-lead-a-team-of-agents.md)), a person addressing a member that came
along with its lead into a room (ADR 0386), and the people an inviter gave an agent to in that room
([ADR 0389](0389-inviting-an-agent-into-a-room-lets-the-people-in-that-room-use-it-there.md)).
A disabled, deleted, unavailable or failing agent produces a `system` notice naming the agent and
the reason; there is never a silent fallback, and a deleted agent leaves a tombstone. Direct Line,
the fallback agent's special role and the delegating default identity are gone. What was worth
keeping lives on inside one agent's envelope: sub-agents as helpers, persona skills as
working modes, the fast path as the agent's fast lane
([ADR 0016](0016-least-privilege-and-the-agent-envelope.md)). Every answer is stamped with its
speaker ([ADR 0013](0013-speaker-stamping-and-identity-guard.md)); agents work together only by
consultation ([ADR 0018](0018-consultation-instead-of-delegation.md)).

## Consequences

- 🟢 **Good:** The "Strategist" class of incident is impossible by construction: a turn addressed
  to an agent runs in its envelope or produces a `system` notice.
- 🟢 **Good:** Every answer is attributable to one accountable agent, and the model matches how
  teams and auditors already think about colleagues.
- 🔴 **Bad:** A large rewrite of routing, prompt assembly, onboarding and every UI that said
  "Orchestrator".
- 🔴 **Bad (accepted residual):** Users who relied on "ask the one bot anything" must know which
  colleague to address, or an administrator must configure default agents.
- 🔴 **Bad (accepted residual):** No compatibility layers, deprecation periods or upgrade paths for
  customers, because none existed; only the instances byte5 runs live get expand/contract schema
  changes.

## Rules

The rules that implement this decision: [AGT-1](../areas/agent-model.md#agt-1), [AGT-2](../areas/agent-model.md#agt-2), [AGT-3](../areas/agent-model.md#agt-3), [AGT-4](../areas/agent-model.md#agt-4), [AGT-5](../areas/agent-model.md#agt-5), [AGT-6](../areas/agent-model.md#agt-6), [TRN-35](../areas/turn-pipeline-origin.md#trn-35), [DEP-14](../areas/deployment.md#dep-14).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
