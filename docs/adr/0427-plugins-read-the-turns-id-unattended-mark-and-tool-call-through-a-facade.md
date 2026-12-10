# 0427 — Plugins read the turn's id, unattended mark and tool call through the `turnContext@1` facade

## Status

Accepted; superseded in part by [ADR-0442](0442-kernel-turn-state-is-module-private-and-unattended-work-is-the-kernels-mark.md) (rule 4: the unattended mark is read from the kernel's record only, and Conductor agent steps and engine turns without an inbound event are marked)

- **Date:** 2026-12-08
- **Deciders:** Owner (byte5), kernel maintainers
- **Supersedes:** —

## Context and Problem Statement

A plugin that decides by the turn it runs in has no contract to ask. ADR-0421 needs two turn
facts in the CRM plugin: the turn id (a draft is never confirmed in the turn that proposed it)
and the unattended mark (no propose or confirm in a routine run or a trigger firing).
`NativeToolCallContext` carries neither. The plugin reads them from the service `turnContext`,
which is the kernel's turn scope accessor handed out as it is (the "pre-S+8 bridge" in
`middleware/src/index.ts`): `@idaria/plugin-api` types none of its members, and it includes
`run` and `enter`, so code holding it opens a turn scope of its own making.

Two earlier records already point away from that object. ADR-0408: a kernel service a plugin
resolves is a facade with exactly the members of its SDK contract. ADR-0409: the turn scope is
no authority for whose work this is; the kernel's record of the agent turn is, and
`kernelTurnIdentity()` reads it, kernel code only. The turn id and the tool call context,
however, existed only on the scope. And any plugin that declared `turnContext@1` could
`replace` the name, putting its own object in front of every other reader.

Which turn facts does a plugin get, from where, and what is the service allowed to do?

## Decision Drivers

- A plugin must not be able to state a turn: not its id, not that someone is there to answer,
  not where a tool call comes from (ADR-0409, ADR-0421 rule 3).
- A plugin must not read another turn's facts: no lookup by id, conversation or agent.
- The run-time surface is the SDK contract (ADR-0408), and a missing fact fails closed.
- `idaria-integration-odoo` 0.9.0, the knowledge-graph plugins and other bundled readers use
  the bridge today and must keep working until they have moved.

## Considered Options

- **A — Facade over the kernel's turn record:** `turnContext@1` gets a typed contract with
  three read-only members; the kernel records the turn's id and tool call context on the agent
  turn it opens and the facade answers from there.
- **B — Facade over the turn scope:** the same three members, read from `turnContext.current()`
  with the placeholder check.
- **C — Put the facts into `NativeToolCallContext`:** a tool handler gets turn id and
  unattended mark as fields of its second argument.
- **D — Type the bridge:** describe `current()` and the scope fields in `@idaria/plugin-api`.

## Decision Outcome

Chosen option: **A**, because it is the only one where what a plugin reads about its turn
comes from a store the plugin API hands to no plugin, and it applies ADR-0408 and ADR-0409 as
they stand.

1. **Contract.** `TurnContextService` (`@idaria/plugin-api` 1.128.0,
   `TURN_CONTEXT_SERVICE_NAME = 'turnContext'`, capability `turnContext@1`):
   - `turnId(): string | undefined`
   - `isUnattended(): boolean`
   - `toolCall(): { agentSlug, channelType?, conversationId?, callerPrincipalId? } | undefined`

   No member takes an argument that selects a turn, none opens or changes a scope, none
   writes. A plugin declares the capability under `optional_requires`.
2. **The agent turn carries its id and tool call context.** `openAgentTurn(grants, identity,
   record)` takes an `AgentTurnRecord` (`turnId`, `toolCall`), copied field by field (text
   values only) and frozen at turn start.
   The in-process turn (`chat`, `chatStream`) records the id it generates and the context it
   builds from the turn input; the subscription-CLI turn records the id it generates for
   itself. The fields of the same names on the turn scope stay as the scope's copy.
   `kernelTurnRecord()` reads the record, kernel code only.
3. **Whose question is answered.** `turnId()` and `toolCall()` answer for the agent turn the
   calling code runs in, while that turn is open. They answer `undefined`:
   - outside every agent turn (a route, a job, a hook after the answer, activation);
   - once the turn ended, also for work started in it;
   - on a plugin's own account (`ctx.tools.invoke` on a declared dependency or an operator
     grant, `runForNoAgent`);
   - where kernel code acts for another agent than the turn's (`ctx.tools.invoke` naming
     another agent, a consulted agent's fast lane): that agent has no turn here;
   - for an acting agent without a turn (the fast lane before a turn);
   - in every handler a plugin started through `ctx.tools.invoke`, also in the turn of an agent
     that holds both plugins (`runAsPluginInvokedHandler` in `runHandler`). The turn's model did
     not dispatch that call, and the handler gets no `NativeToolCallContext` either; answering
     the turn's id and caller there would let one plugin run another plugin's confirming tool
     in a later turn of the same person, with nobody having said yes. A turn that starts inside
     such a handler answers for itself.

   A placeholder id of an entry point (the web chat's `http-chat-<scope>`, the empty id of a
   channel's outer scope) is never answered: those exist only on the scope. `toolCall()`
   answers wherever `turnId()` does and nowhere else.
4. **Unattended.** `isUnattended()` is `true` when `kernelTurnIdentity()` carries the mark of
   ADR-0206, or the turn scope does. The kernel sets the mark at two entry points: the routine
   runner and the trigger executor. Other turns nobody attends (a Conductor workflow step, an
   engine-run turn without an inbound message, a turn a plugin starts from a job) are not
   marked and answer `false`; what keeps a person-bound decision from passing there is the
   missing caller principal, not this member. The scope may add the restriction and never lifts it
   (ADR-0409 rule 3): a handler the kernel runs on a plugin's own account from an unattended
   run keeps the mark through the scope the kernel rebuilt for it. Outside a turn the answer
   is `false`; a reader that decides by a turn asks `turnId()` first and refuses without one.
5. **What the tool call carries.** Agent slug, channel type, conversation id and the caller
   principal in the conversation form (ADR-0032): what a plugin needs to bind a state to the
   asking person and the conversation. The inbound event id, the caller's display name and the
   replied-to message stay with `NativeToolCallContext`, the argument of the handler they
   belong to.
6. **Facade and name.** Plugins get a frozen object whose contract members are closures over
   the kernel's record (`middleware/src/platform/turnContextService.ts`); answers are new
   frozen copies. The kernel's own reads keep the turn scope accessor. The name is decorated
   (`decorateOnProvide` with an empty provider list), so no plugin `provide`s or `replace`s it.
7. **The bridge stays for one step.** Until its readers have moved, the object a plugin
   resolves carries, beside the three contract members, the members of the turn scope accessor
   as before (`current`, `currentTurnId`, `run`, …). They are not part of `turnContext@1`; a
   bridge member never shadows a contract member. Readers to move: `idaria-integration-odoo`
   (`readTurnScope`), `@idaria/knowledge-graph-*`, `@idaria/diagrams`,
   `@idaria/orchestrator-extras`, `@idaria/transcription-adapter-openai`. After that the
   service is the facade alone, and this record is the precondition ADR-0421 names for
   applying ADR-0408 to the bridge.

### Consequences

- 🟢 **Good:** ADR-0421 rule 3 rests on a contract: turn id and unattended mark come from the
  kernel's record, and opening a scope over the bridge moves neither.
- 🟢 **Good:** one plugin can no longer answer another plugin's question about its turn by
  replacing the service.
- 🟢 **Good:** additive. No published plugin changes; a plugin that reads the facade on an
  older kernel finds no `turnId` function and refuses, as `idaria-integration-odoo` does today.
- 🔴 **Bad (accepted):** fewer places have a turn id than a scope has. On the fast lane,
  in every handler reached through `ctx.tools.invoke`, and after the turn ended there is none,
  so a reader that requires one refuses there. For CRM writes that is the intended answer:
  nobody confirms a draft on those paths.
- 🔴 **Bad (accepted residual risk):** while the bridge is on the same object (rule 7), a
  plugin still opens turn scopes over it, and `current()` hands out the kernel's live scope
  object, which the plugin can change. The scope's remaining readers are those ADR-0409 lists
  as residual; the facade's answers are not among them, with two exceptions. A scope can add
  the unattended mark, which only restricts. And the kernel takes the mark of a routine run or
  trigger firing from the entry point's scope when it opens the turn, so plugin code that runs
  in that scope before the turn opens (an inbound screener, a privacy provider) could remove
  it. Follow-up: carry the mark of the entry points outside the scope.
- 🔴 **Bad (accepted residual risk):** the tool call context is built from the turn input and,
  for engine-run turns, from the engine turn's stated context (`buildToolCallContext`). That
  engine context and the CLI tool call store live in process-wide stores keyed by
  `Symbol.for(…)`, which code in the kernel's process reaches without the plugin API. A plugin
  that enters such a store and then starts a turn through `chatAgent@1` gets a real turn whose
  `toolCall()` names a conversation and caller of its choosing. Same class as the next point
  (ADR-0411); the turn id is not affected. Follow-up: module-private stores.
- 🔴 **Bad (accepted):** not every turn without a person is marked unattended (rule 4).
  Follow-up: mark Conductor agent steps and engine turns without an inbound message.
- ⚪ **Neutral:** a streamed turn ends when its generator finishes or is returned. A caller
  that never advances its own stream keeps that turn, and its id, open; it cannot obtain
  another turn's id that way.
- 🔴 **Bad (accepted residual risk):** a facade is a contract boundary, not isolation
  (ADR-0408, ADR-0411). Code in the kernel's process that imports `@idaria/orchestrator`
  reaches `openAgentTurn` and can open an agent turn with a record of its choosing.
- 🔴 **Bad:** on the subscription-CLI runtime the recorded id is the CLI turn's own, while the
  scope's `turnId` (audit rows) is the asking turn's when a real one surrounds it. Two ids for
  one turn there; the facade's is the one that is unique per turn.
- ⚪ **Neutral:** `toolCall().agentSlug` of a CLI agent without a slug is `default`, as in
  `NativeToolCallContext`.
- ⚪ **Neutral:** follow-ups: move the readers of rule 7 and drop the bridge half; the
  attribution readers of the scope's `turnId` inside the kernel (MCP audit, usage rows) are
  unchanged and not decided here.

## Pros and Cons of the Options

### A — Facade over the kernel's turn record

- 🟢 The answer cannot be moved by a scope; fails closed where the kernel opened no turn.
- 🟢 Same shape and test as the other facades.
- 🔴 The turn openers state id and tool call twice (record and scope).

### B — Facade over the turn scope

- 🟢 No kernel change below the service; a turn id wherever a scope has one.
- 🔴 A plugin runs code under a scope it built (the bridge today, an imported module always),
  so the facade would vouch for values a plugin stated.
- 🔴 Needs the placeholder flag to be honest; a scope without the flag reads as a turn.

### C — Fields on `NativeToolCallContext`

- 🟢 No service; the handler has the facts in hand.
- 🔴 Only tool handlers get them; hooks, jobs and services of a plugin do not.
- 🔴 The context is not rebuilt for `ctx.tools.invoke` (ADR-0409) and such a handler gets no
  second argument at all; the question what it may read about the turn stays open (A answers
  it in rule 3: nothing).

### D — Type the bridge

- 🟢 Smallest change.
- 🔴 Makes the turn scope, with `run` and every field on it, a published contract — the
  opposite of ADR-0408 and ADR-0409.

## More Information

- Issue #2578. Related: [ADR-0408](0408-plugin-facing-kernel-services-are-contract-facades.md),
  [ADR-0409](0409-a-turns-identity-is-the-kernels.md),
  [ADR-0411](0411-plugins-run-in-the-kernel-process-until-the-hub-opens-to-third-parties.md),
  [ADR-0421](0421-crm-writes-go-through-a-preview-draft-bound-to-the-asking-person.md) (rule 3),
  [ADR-0393](0393-a-plugin-runs-a-tool-only-inside-a-grant.md),
  [ADR-0032](0032-tool-caller-principal-is-the-conversation-form.md), ADR-0206 (unattended).
- Code: `middleware/packages/plugin-api/src/turnContext.ts` (contract),
  `middleware/src/platform/turnContextService.ts` (facade, wiring),
  `middleware/packages/harness-orchestrator/src/turnContext.ts` (`AgentTurnRecord`,
  `openAgentTurn`), `.../src/kernelTurnIdentity.ts` (`kernelTurnRecord`,
  `kernelTurnUnattended`, `runAsPluginInvokedHandler`),
  `middleware/src/platform/toolInvokeGate.ts` (`runHandler`), the openers in `.../src/orchestrator.ts` and `.../src/cliChatAgent.ts`.
- Tests: `middleware/test/turnContextFacade.test.ts`, `middleware/test/kernelTurnIdentity.test.ts`, `middleware/test/orchestrator/agentTurn.test.ts`,
  `middleware/test/cliGraphBoundary.test.ts`.
