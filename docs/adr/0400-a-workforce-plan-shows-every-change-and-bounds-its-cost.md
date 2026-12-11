# 0400 — A workforce plan shows every identity change to an existing agent, confirms each one on the default agent, and bounds its cost

## Status

Accepted — names superseded by [ADR-0461](0461-how-an-agent-speaks-is-its-personality-in-code-and-schema.md) (`personality`, `personality_notes`)

- **Date:** 2026-12-07
- **Deciders:** Owner, Core
- **Supersedes:** – (adds to [ADR-0385](0385-a-workforce-plan-is-data-compiled-into-operator-route-calls.md) items 4 and 10)

## Context and Problem Statement

ADR-0385 item 10 lets a plan fill an empty identity field of an existing agent without the
operator's confirmation, and lists only overwrites in `proposals`. A plan could therefore fill
role and persona of an existing agent without the preview showing it as a change; the
instance default agent, which everyone uses, would be filled the same way. The model step
(item 4) also had no bound on cost beyond the job budget: the whole inventory (every package
and template, also store offers nobody installed) went into each of up to two calls, a
timeout did not stop the vendor request, and one operator could start any number of plans at
once. Third-party template personas reached the model uncut. How does the preview show every
change, and how is the model step bounded?

## Decision Drivers

- The operator sees everything a plan writes before anything is written (ADR-0385 item 10).
- A run that stopped after "create agent" still continues without new ticks.
- The default agent is shared by everyone ([ADR-0366](0366-the-instance-default-agent-holds-only-the-base-modules.md)).
- A plan nobody waits for costs nothing more; one operator cannot multiply the cost.
- Package texts are third-party data (ADR-0385 residual risk).

## Considered Options

- **A — Fills listed as proposals that need no tick; the default agent is confirmed field by field; the model step is bounded by abort, an inventory cap and one plan per operator**
- **B — Every fill needs a tick**
- **C — Exempt the default agent from plans entirely**

## Decision Outcome

Chosen option: **A**.

1. **A fill is shown.** `proposals` lists every identity field a plan changes on an existing
   agent. A field that is empty today and is filled carries `before: null`,
   `fills_empty: true` and `confirmed: true`: nothing is overwritten, it needs no tick, and the
   step writes it (ADR-0385 item 10 stays). A client shows it as "will be filled", without a
   checkbox. A role that is empty in the identity but shown from the agent's registry
   description is not empty: writing it is an overwrite, and `before` is that description.
2. **The instance default agent is confirmed field by field.** For the agent with
   `isInstanceDefault`, filling an empty identity field is a proposal like an overwrite: not
   confirmed until the operator's token is in `confirmed_changes`, and only confirmed fields
   are written. A plan never created that agent, so the continuation case does not apply to it.
   This covers the identity. The area (grouping only, [ADR-0377](0377-an-agent-may-carry-an-area-for-grouping-only.md))
   and the consultation switches of the default agent stay ordinary steps the operator sees in
   the step list, as for every agent; grants to it stay refused (ADR-0385 item 5).
3. **A plan nobody waits for stops.** `POST /api/v1/operator/workforce/plan` aborts its model
   call when the client closes the connection, when the operator job is cancelled or reaches
   its deadline (`operatorJobSignal`), and at the planner's own timeout. The abort reaches the
   provider request ([ADR-0399](0399-a-model-request-may-carry-the-callers-abort-signal.md)),
   including the subscription-CLI provider, which ends its process; no correction round starts
   after it.
4. **One plan per operator.** While a plan of an operator is being written, another request of
   the same operator (keyed like the operator job) is `409 { code: 'workforce.plan_running' }`.
   The lock is held while the model is asked and released when its calls ended or were
   aborted. It is per kernel process; with several replicas, and for a plugin provider that
   ignores the abort, the job budget remains the bound.
5. **What one call carries is capped.** The inventory in the prompt is at most
   `MAX_INVENTORY_PROMPT_CHARS` (60 000, compact JSON). Above it the inventory is shortened in
   steps, store offers before what the instance has: templates of store offers lose
   instructions and persona, then store offers lose description and templates, then they are
   left out (with a note that tells the model to ask instead of declaring a system missing);
   only then templates of installed capabilities lose instructions and persona, and last
   installed capabilities lose description and templates. Agents (names and roles cut) and
   installed capabilities stay. When even that does not fit, no model is asked:
   `413 { code: 'workforce.prompt_too_large' }`. The draft of a follow-up is the operator's own
   plan and is never shortened; it goes to the model without the operator's choices the model
   cannot change (confirmations, availability, disclosure levels, which `sanitizeModelPlan`
   takes from the draft), and above `MAX_DRAFT_PROMPT_CHARS` (60 000) it is the same 413.
   The check still reads every plan against the whole inventory, so a shorter view only
   narrows what the model knows.
6. **Template personas are data.** The model reads only the known persona sliders with a
   number and the free note cut to 500 characters; the system prompt names personas and their
   notes among the third-party texts.

### Consequences

- 🟢 **Good:** the preview shows every write; the shared agent changes only on a tick.
- 🟢 **Good:** cost per operator is bounded by one running plan, a capped prompt and an abort.
- 🔴 **Bad:** a client built before this shows a fill as a ticked checkbox whose untick does
  nothing, until the admin UI renders `fills_empty`.
- 🔴 **Bad:** on a very large store the model does not see every offer and asks instead; an
  instance with thousands of agents cannot plan from a prompt at all (413).
- ⚪ **Neutral:** an aborted plan answers `502 workforce.model_failed`; nobody reads it.

## Pros and Cons of the Options

### A

- 🟢 Visible without new ticks for the continuation case.
- 🔴 Needs a client change to render fills without a checkbox.

### B — Every fill needs a tick

- 🟢 One rule.
- 🔴 A run that stopped after "create agent" needs ticks for fields the operator already
  approved with the new agent.

### C — Exempt the default agent

- 🟢 Simple.
- 🔴 A request like "give the assistant a friendlier tone" could no longer be planned.

## More Information

Issue #2460 items 7, 8 and N3. Code: `middleware/src/workforce/workforcePlanCompile.ts`
(`fillsWithoutConfirmation`, `identityProposals`), `workforcePlanGenerator.ts`
(`inventoryForModel`, `templatePersona`), `workforcePlanModel.ts` (`withAbort`),
`routes/operatorWorkforce.ts`, `platform/modelWorkRuns.ts` (`operatorJobSignal`).
