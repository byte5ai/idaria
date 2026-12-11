# 0020 — Agents act unasked only through bounded triggers; there are no heartbeats

- **Date:** 2026-11-19
- **Deciders:** Owner (byte5); spec author iret77
- **Replaces:** the `facilitation` pattern's hourly model tick, and unbounded routines and plugin jobs

## Context

A colleague who notices something but speaks only when asked is of little use. Proactivity
existed only in unbounded pieces: routines were user-owned cron jobs without end date or cost cap;
plugin jobs ran until deactivation and kept ticking after failures; Conductor triggers were
administrator-authored. An agent could not wake itself or subscribe to an event, and no model spend cap
existed. Agents should decide from context when to watch or wake, yet most firings should never
reach a model, and every trigger needs a deadline, limits and a budget enforced deterministically,
surviving restarts and firing each occurrence at most once.

How do agents act unasked without any trigger ever running on blindly?

## Considered Options

- **A — Agent-owned hooks, wakeups and timers with bounds the harness enforces:** proactive and
  safe, most firings model-free; significant kernel work.
- **B — A fixed heartbeat per agent** (a periodic model turn: "anything to do?"): trivial to build,
  but lost because of constant spend around the clock, no context, and runaway cost when something
  goes wrong.
- **C — Administrator-authored triggers only** (Conductor, routines): fully controlled, but lost
  because agents cannot react to what they notice; that is not a colleague.

## Decision

Chosen option: **A**, because it lets agents be proactive at predictable cost, and the bounds hold
whatever the prompt or plugin says.

An agent creates its own triggers through harness tools: a hook on an event (preferred wherever an
event exists), a one-shot wakeup, or a recurring timer that runs only while needed. A firing does
the cheapest thing that works: a check, a templated post or a side-channel delivery runs without a
model; a model turn only where judgement or language is needed. The harness, not the prompt,
enforces every bound: a mandatory deadline within instance caps, run limits, a context that ends
the trigger, minimum intervals, a maximum of active triggers, cost caps per firing, trigger, agent
and instance checked before each firing, a kill switch, a circuit breaker, and at-most-once
durable firing. A firing obeys the same rules as any turn (envelope, discretion labels of the
creating context, recipient grants, quiet hours, rate limits). Administrators see every active trigger
with purpose, deadline and cost; people can ask an agent what it watches; every creation, firing
and end is audited. Routines are user-requested triggers with human ownership; plugin jobs stay
for maintenance, never call a generative model and back off after failures; Conductor triggers
stay for administrator processes; learning and consolidation are bounded batch triggers. No fixed
heartbeats anywhere.

## Consequences

- 🟢 **Good:** Agents can be genuinely proactive (month-end reminders, meeting time-keeping,
  watching an approval) at predictable cost.
- 🟢 **Good:** One bounded mechanism replaces several unbounded ones.
- 🔴 **Bad (accepted residual):** The kernel carries a new durable scheduler with leases, budgets
  and an administrator view.

## Rules

The rules that implement this decision: [AGT-30](../areas/agent-model.md#agt-30),
[AGT-31](../areas/agent-model.md#agt-31), [AGT-32](../areas/agent-model.md#agt-32),
[AGT-33](../areas/agent-model.md#agt-33), [PLG-118](../areas/plugin-platform-services.md#plg-118),
[CON-34](../areas/conductor-actions.md#con-34).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
