# 0021 — Deterministic first, side channels for data, natural chat answers

- **Date:** 2026-11-19
- **Deciders:** Owner (byte5); spec author iret77
- **Replaces:** data rows passing through the model, planner and router models running before the
  agent, and answer decorations added without justification

## Context

Many harnesses route nearly everything through a model. In idaria, data answers often passed rows
through the model, the fast path ran planner and router models before the agent, and answers
carried a growing set of chips, footers, buttons and reactions that many channels cannot render
and that break the feeling of talking to a colleague. Deterministic steps are faster, cheaper,
more reliable and uncritical for data protection; the chat of the customer's existing channel is
the primary interface, so every capability must work in plain text everywhere.

Where should a model run at all, how does data reach people, and what does an answer look like?

## Considered Options

- **A — Deterministic first, side-channel data, a decoration registry, channel parity:** cheap,
  reliable, private by default and consistent across channels; requires discipline in every new
  component's design.
- **B — Model-centric answers with richer cards per channel:** flexible presentation, but lost
  because of more cost and data exposure, and Teams-only features creep in.
- **C — Status quo, tuned per channel:** no work, but lost because the clutter keeps growing and
  data keeps flowing through models.

## Decision

Chosen option: **A**, because it lowers latency, cost and data exposure and makes answers read
like a colleague's message in every channel.

- **Model only where needed:** before a step uses a model, its design states why a deterministic
  path is not enough. Routing, permissions, discretion, counting, scheduling, templates, data
  retrieval, formatting, rendering and delivery are deterministic; a model is for free-text
  understanding, judgement, open reasoning and situational language. The agent is chosen first;
  no planner or router model runs before it.
- **Side channel for data:** the agent decides which data action runs; the harness executes it
  under the agent's grants, applies discretion and the audience floor, and renders the result
  under the agent's identity. The model gets a status (success, row count, columns, refusal), not
  the rows, and sees masked fields only when it must reason over them.
- **Natural, uncluttered answers:** the message body holds what a good colleague would say;
  everything else lives in structured fields and on-demand details. Name lines appear only where
  the speaker would otherwise be unclear.
- **Every decoration is justified:** chips, footers, status lines and buttons are declared once
  with a written justification (a legal requirement, or a likely next action that saves typing)
  and the channels that render them; undeclared ones are dropped.
- **Channel parity:** every capability, including choosing an agent, giving consent or voting,
  works through plain text in every channel; rich elements are optional.
- **AI disclosure** stays as the EU AI Act requires, in the most discreet form the channel offers;
  how often visible markers appear is an administrator setting.

What is true now: a data question is answered by the harness, not retyped by the model; an
answer looks like a chat message, not a dashboard; and anything a button does can also be typed.

## Consequences

- 🟢 **Good:** Lower latency and cost, fewer hallucinated figures, less data exposed to models.
- 🟢 **Good:** Answers read like a colleague's message in every channel.
- 🔴 **Bad (accepted residual):** Every channel plugin must render data emissions and drop
  undeclared decorations; Teams cards lose several familiar elements.

## Rules

The rules that implement this decision: [AGT-28](../areas/agent-model.md#agt-28),
[AGT-29](../areas/agent-model.md#agt-29), [TRN-35](../areas/turn-pipeline-origin.md#trn-35),
[PRV-34](../areas/privacy-runtime.md#prv-34), [CHN-20](../areas/channels-adapters.md#chn-20).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
