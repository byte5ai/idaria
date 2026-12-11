# 0022 — Native moderators: a blueprint delivered by a blueprint plugin, with neutrality enforced by the kernel

- **Date:** 2026-11-19
- **Deciders:** Owner (byte5); spec author iret77
- **Replaces:** the `facilitation` Conductor pattern with its hourly model tick, and the moderator as
  a capability attached to a normal agent (`idaria-agent-facilitator` up to 0.7.x)

## Context

Teams need an impartial moderator for group processes: decisions, prioritisation, assignment,
retrospectives, meetings. The first moderator was a capability attached to a normal agent plus a
Conductor pattern; it lost state on restarts, ran an hourly model tick, and inherited its host
agent's business access and memory, which makes a moderator partial. A moderator must be neutral by
construction, not by prompt; every action, model or not, must be bounded by deadline, budget and
kill switch; and it must work in Teams first and in plain text in every channel.

Where does the moderator live, what may it do, and what does the kernel guarantee?

## Considered Options

- **A — A moderator blueprint whose engine is a blueprint plugin, on kernel-guarded services.**
- **B — The engine in the kernel** (the first draft of the spec): fewest trust boundaries, but lost
  because every moderation change would be a kernel release and the kernel would grow a domain
  engine.
- **C — A working mode or capability of a standard agent** (the old model): no new concept, but lost
  because it inherits the host agent's access and memory, so neutrality cannot be guaranteed.

## Decision

Chosen option: **A**, following [ADR-0015](0015-agent-archetypes-and-archetype-plugins.md), because
it keeps as much logic as possible in the plugin while the kernel keeps what a plugin cannot safely
own.

The moderator is the blueprint `facilitator`, and its engine is the blueprint plugin
`idaria-agent-facilitator`. The kernel owns the blueprint registry, the enforced omissions, the
neutrality block and personality bounds, the stored inbound messages and process-bound reads, delivery of
every group message of an active moderation, posting and direct messages as the moderator's own
identity (never another bot), every model turn, and the execution authorization of every action. The
plugin owns its tables, lifecycle, contributions, decision methods, scheduler and outbox,
transparency, retention, quotas, sessions and the media-adaptive playbook; calendar, invitation and
protocol-mail work runs with the Microsoft 365 integration under kernel-issued scoped grants.

A moderator deliberately lacks business capabilities, acting for a user, memory across
moderations, help outside a moderation, consulting or being consulted, the default-agent job,
identity switching, the fast lane, and private channels to the initiator the group does not know
about. A neutrality contract is compiled into every moderator prompt and cannot be removed by
identity, instructions or personality: no opinion on content, never votes or weights, names who is
missing only neutrally, discloses report targets, stops on the group's "stop". Every action runs in
one of five execution scopes with its own deadline, budget and allowed targets, and an expired scope
never reopens moderation. Decision methods count deterministically; the model never counts votes.
The owner decided (OD-F1 to OD-F4): a moderator needs its own bot; the group, not the
initiator, changes the definition of done or the method, by consent; private reminders by direct
message are allowed where the channel allows; retention is an instance setting, default 90 days.

## Consequences

- 🟢 **Good:** Neutrality is enforced by the kernel, so groups can trust the moderator.
- 🟢 **Good:** The engine evolves in its own repository and release cycle.
- 🔴 **Bad (accepted residual):** A large contract surface between kernel and plugin (stored
  messages, model turns, execution authorization, scoped grants), versioned in `@idaria/plugin-api`.
- 🔴 **Bad (accepted residual):** No Teams test tenant: contract tests run against a simulated
  transport, plus a manual checklist on a real instance.
- 🔴 **Bad (accepted residual):** The plugin is fully safe only with schema-limited database roles
  and the network sandbox of [ADR-0017](0017-model-gateway-and-execution-contexts.md).

## Rules

The rules that implement this decision: [FAC-1](../areas/facilitators.md#fac-1),
[FAC-2](../areas/facilitators.md#fac-2), [FAC-3](../areas/facilitators.md#fac-3),
[FAC-7](../areas/facilitators.md#fac-7), [FAC-11](../areas/facilitators.md#fac-11),
[FAC-19](../areas/facilitators.md#fac-19), [FAC-26](../areas/facilitators.md#fac-26).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
