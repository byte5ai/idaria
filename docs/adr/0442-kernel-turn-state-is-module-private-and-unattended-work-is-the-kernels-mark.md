# 0442 — Kernel turn state lives in module-private stores, unattended work is the kernel's own mark, and only a boot handle opens the Conductor action scope

## Status

Accepted; superseded in part by [ADR-0447](0447-only-holders-the-kernel-built-write-kernel-turn-state.md) (rule 12, the last sentence on the CLI binder; rule 14, the closing paragraph on exported holders and the order of the two tool call carriers); superseded in part by [ADR-0450](0450-the-model-gateways-state-is-module-private-and-its-setters-are-boot-handles.md) (rule 3 and the last sentence of rule 11, for the gateway state only)

- **Date:** 2026-12-09
- **Deciders:** Owner (byte5), kernel maintainers
- **Supersedes:** in part, three records:
  - [ADR-0427](0427-plugins-read-the-turns-id-unattended-mark-and-tool-call-through-a-facade.md)
    rule 4 (`isUnattended()` is true by the identity **or the turn scope**; two marked entry
    points; a Conductor step and an engine turn without an inbound message are not marked;
    `false` outside a turn). Replaced by rules 4–7 here. The other rules of ADR-0427 stand.
  - [ADR-0368](0368-running-turns-are-a-process-local-list-read-by-operators.md) rule 1, the
    words "kept on `globalThis`". The list stays one per process; where it is kept is rule 1
    here.
  - [ADR-0409](0409-a-turns-identity-is-the-kernels.md) rule 3, for the facade path only: "the
    scope may add `mcpUnattended`". `turnContext@1.isUnattended()` no longer reads the scope
    (rule 5 here). For `ctx.mcp` and rebuilt scopes ADR-0409 rule 3 stands.

## Context and Problem Statement

The kernel kept much of its turn state in `AsyncLocalStorage` stores under `Symbol.for(…)`
keys on `globalThis` (`processWideStore`): the engine turn's stated context, the tool call
context of the subscription-CLI path, the consultation run, the routed sender, the list of
running turns. Any code in the kernel's process reads the global symbol registry. A plugin
that entered such a store and then started a turn got a real turn whose `toolCall()` named a
conversation and caller of its choosing; ADR-0427 recorded that as a residual risk with the
follow-up "module-private stores" (#2602, #2662).

ADR-0427 left two more gaps. `isUnattended()` answered from the kernel's identity **or the
turn scope**, and the kernel took the mark of a routine run or trigger firing from the entry
point's scope, which plugin code that runs before the turn opens could change (#2603). And
two kinds of turn nobody attends were not marked at all: a Conductor agent step and an engine
turn without an inbound message.

The Conductor action scope (ADR-0420, ADR-0423) was already module-private (#2658), but the
module exported its opener. An uploaded plugin resolves `@idaria/orchestrator` to the kernel's
module instance, imports the module and opens a scope with a `runId` and `stepId` of its
choosing (#2663).

Where does kernel turn state live, who states that nobody is there to answer, and who opens a
Conductor action scope?

## Decision Drivers

- State a kernel reader decides by must not be writable through a key every module in the
  process can look up.
- A second copy of a package must fail closed: it grants nothing, instead of sharing the
  host's state.
- The unattended mark only restricts (ADR-0206). A missing mark is the dangerous side: a
  turn nobody attends would park a sign-in request or ask a question nobody reads.
- Plugins run in the kernel's process (ADR-0411). What is built here is a control against
  honest over-reach, not isolation, and the record has to say so.
- No published plugin may break: the `turnContext@1` contract of ADR-0427 keeps its members.

## Considered Options

Kernel state:

- **A — Module-private stores:** each store is a `const` of the module that owns it; the
  module exports the functions that enter and read it, never the store.
- **B — Keep the global stores, guard the entry:** stores stay under `Symbol.for`; entering
  one checks a token.

Unattended mark:

- **C — A kernel store of its own, recorded on the agent turn:** kernel entry points enter
  "unattended work"; the agent turn opened inside records the mark; the facade reads record
  and store only.
- **D — Keep the scope read:** `isUnattended()` stays "identity or scope" (ADR-0427 rule 4).

Engine turn without an inbound event:

- **E — Unattended in full (variant A of the owner decision):** kernel record, turn scope and
  turn input all carry the mark.
- **F — Mark the record only (variant B):** `isUnattended()` answers `true`, but the turn
  scope and the turn input are left as they were.

Conductor action scope:

- **G — A boot handle:** one call returns the opener, a second call throws; the kernel takes
  it before any plugin loads.
- **H — An `exports` map** in `@idaria/orchestrator` that hides the module.

## Decision Outcome

Chosen options: **A**, **C**, **E** and **G**. A and C take the state out of every place a
plugin reaches through a name. E is the owner decision of 2026-12-09: a turn nobody attends is
treated as one everywhere, not only where a plugin asks. G closes the opener without changing
how the package is imported.

**Kernel state**

1. **Kernel turn state is module-private.** `processWideStore` is gone. Each of these is an
   `AsyncLocalStorage` or a variable of its module, under no global key:
   - the engine-turn scope (`facilitatorAgent.ts`);
   - the tool call context of the subscription-CLI path (`toolCallContext.ts`);
   - the consultation run (`consultation/consultationScope.ts`);
   - the routed sender (`routing/routedSender.ts`);
   - the list of running turns with its origin store and current-turn store (`liveTurns.ts`).
     ADR-0368 rule 1 otherwise stands: one list per process;
   - the room, team-room, role and principal-role lookups of the `managementRouter`;
   - the state of the plugin egress guard (`src/platform/pluginEgressGuard.ts`).

   Earlier changes of the same kind: the attested channel turn (#2649,
   `attestedChannelTurn.ts`) and the Conductor action scope (#2658).
2. **One copy grants, a second copy grants nothing.** The kernel loads `@idaria/orchestrator`
   once. A second copy of the package (a plugin that bundles it, a test that imports `src`
   beside `dist`) gets stores of its own. What it enters there no kernel reader sees. Tests
   that combine kernel modules with these stores import `@idaria/orchestrator/dist/…`.
3. **What stays process-wide, on purpose.** The slot of the model-call gate
   (`llm-provider-api/modelCallGate.ts`) and the usage meters (`harness-usage-telemetry`:
   cost meter, model-call meter, gateway state) stay under `Symbol.for`. Provider plugins
   bundle their own copy of these packages and must reach the host's one check and one meter;
   a private store there would let a bundled copy call a model past the gate, unmetered. This
   record does not change them.

**Unattended work**

4. **The kernel states unattended work in a store of its own.**
   `runAsUnattendedWork(fn)` and `isUnattendedWork()` (`harness-orchestrator/src/unattendedWork.ts`,
   module-private store). Four kernel entry points enter it:
   - a routine run (`routineRunner.ts`);
   - a trigger firing (`triggers/kernelExecutors.ts`);
   - a Conductor agent step (`conductor/realStepEffects.ts`);
   - an engine turn without an inbound event (`agents/agentTurnService.ts`).

   The agent turn opened inside records the mark in its identity
   (`AgentTurnIdentity.mcpUnattended`, set by `turnIdentityOf` and by the orchestrator's
   `openAgentTurn` calls).
5. **`isUnattended()` reads the kernel's record only.** `kernelTurnUnattended()`, the answer
   of `turnContext@1.isUnattended()`, is `true` when the identity of the agent turn carries
   the mark or unattended work is running. It does not read the turn scope. It is therefore
   also `true` outside an agent turn while unattended work runs (a routine's code before its
   turn opens, a handler the kernel runs on a plugin's own account from such a run). A reader
   that decides by a turn still asks `turnId()` first (ADR-0427 rule 3).
6. **Entering unattended work needs no handle.** The mark only restricts (ADR-0206): work
   started inside it is unattended too, and no function lifts it. Code that marks its own work
   takes only from itself. The turn scope keeps its `mcpUnattended` field for the MCP client;
   a scope may still add it there (ADR-0409 rule 3) and no rebuilt scope drops it.
7. **An engine turn without an inbound event is unattended** (owner decision, 2026-12-09). A
   turn an archetype engine starts from a timer or a phase change has nobody to answer.
   Accepted consequences:
   - an MCP sign-in or input request in such a turn ends as a typed refusal (ADR-0206) and is
     not parked for a person;
   - no team-lead consultation starts from it (`mayLeadForSender` is `false`);
   - its `ChatTurnInput.unattended` is set: the tool list drops the interactive tools
     (`ask_user_choice`, `suggest_follow_ups`; `UNATTENDED_DROPPED_TOOLS`) and the turn carries
     the unattended directive (ADR-0242).

   An engine turn that answers a recent inbound event is attended, as before (the bound is
   rule 13).

**Conductor action scope**

8. **Only the boot handle opens a Conductor action scope.** `conductorActionScope.ts` exports
   the readers and the clearing (`currentConductorAction`, `outsideConductorAction`,
   `outsideConductorActionGenerator`). `installConductorActionScope()` returns the one opener
   (`open`, `run`); a second call throws. `src/index.ts` takes the handle when the module
   loads, before `main()` loads uploaded plugins, and passes it through `wireConductor` to the
   run executor (`RealStepEffectsDeps.conductorActions`). An earlier install by other code
   fails the boot. The workflow-step turn scope of ADR-0438 opens the same way:
   `installWorkflowStepTurns()` (`discretion/workflowStepTurn.ts`) returns the one opener
   (`run`), the package index exports only the readers (not the writers
   `claimWorkflowStepTurn` and `exportWorkflowStepLabels` the orchestrator calls), and the
   executor gets it as `RealStepEffectsDeps.workflowStepTurns`. Without it a labelled run's
   agent step fails before its turn starts.
9. **No handle, no scope.** An executor without the handle runs its actions without a scope:
   a `conductor_only` action is refused (ADR-0423) and the kernel services an action calls
   read no run and no step (ADR-0420). Fail closed.
10. **No `exports` map for `@idaria/orchestrator`.** Tests and one kernel module import
    `@idaria/orchestrator/dist/…` paths, and the handle already closes the opener.

**Addendum (2026-12-09, #2696, #2697, #2698)**

11. **The last `globalThis` state slots are module-private too (#2696).** None of them has to
    be seen by a second package copy:
    - the CLI profile directory (`cliProfile.ts`): a module variable. Its setter is a boot
      handle, `installCliProfile()`;
    - the archetype registry (`registry/archetype.ts`, ADR-0015/0023): a module `Map` seeded
      with the kernel's descriptors. Its writer is a boot handle, `installArchetypeRegistry()`,
      which the kernel hands to the archetype sync (`createArchetypeRegistrySync({ register })`);
    - the model gateway's record of the wrappers it made (`src/platform/modelGatewayServices.ts`,
      ADR-0194): a module `WeakSet`, not a property the object carries. An object is gated
      because this module wrapped it, not because it says so.

    Rule 3 is unchanged: the model-call gate and the usage meters stay process-wide. Brand
    symbols that mark an object (`agentSpeaker`, `agentEmitter`, `turnFailureCause`,
    `perCallerService`, the agent-turn execution brand) stay under `Symbol.for` as #2696 scoped
    them out; a pre-marked object can skip a kernel decoration, which needs a kernel-built
    object to begin with.
12. **Setters and runners are one-time boot handles (#2697).** Like rule 8, each returns its
    writer once and throws on a second call; none of them is in the package index, which keeps
    the readers (`currentConsultation`, `isConsultationRunOf`, `currentEngineTurn`,
    `currentToolCallContext`, `installedPrincipalRoles`, `getArchetype`, `cliProfileDir`):
    - `installRouterLookups()` (`routing/managementRouter.ts`) returns the four lookup setters
      (`setRoleMembership`, `setPrincipalRoles`, `setRoomAccess`, `setTeamRoomAccess`);
    - `installEngineTurns()` (`facilitatorAgent.ts`) returns the engine-turn opener, passed to
      the `agentTurn` service (`AgentTurnServiceDeps.engineTurns`);
    - `installConsultationRuns()` (`consultation/consultationScope.ts`) returns the consultation
      opener, passed to the consultation broker (`ConsultationBrokerDeps.consultationRuns`);
    - `installToolCallContext()` (`toolCallContext.ts`) returns the CLI tool call binder. Its
      only user is in the package: `cliChatAgent.ts` takes it when that module loads, which is
      when the kernel loads the package, before any plugin. It binds only the context a CLI
      turn builds from its own turn input, inside the class's ES-private turn capture
      (`#captureTurnContext`); nothing outside the class reaches the bound context except by
      running a CLI turn. Code that constructs and runs a CLI turn itself states that turn's
      input, as it could for any turn it runs (ADR-0411).

    `src/index.ts` takes the other handles (and those of rule 11) when it loads, through
    `src/platform/bootHandles.ts`, which imports each installer from its module path; with
    `src/conductor/actionScope.ts` that makes two kernel modules importing `dist/…` paths
    (rule 10). Tests take
    the `dist` handles once per process (`test/_helpers/kernelBootHandles.ts`) and bind a CLI
    tool call through the CLI runtime (`test/_helpers/cliToolCallBinding.ts`).
13. **An inbound event makes an engine turn attended only while it is recent (#2698).** Rule 7
    reads: an engine turn is attended when it answers an inbound event the kernel stored at most
    **ten minutes** before the turn starts (`ATTENDED_INBOUND_EVENT_MS`), measured by the
    kernel's own `receivedAt` (stamped by the store that recorded the event: the database clock
    with Postgres), not the platform's `occurredAt`. No plugin or platform sets that stamp, so
    a stamp up to the same ten minutes ahead of the kernel process's clock is clock skew and
    counts as fresh; one further ahead counts as not attended. Outside the bound the turn is not refused: it still answers the event and
    its author stays the caller (tool call context, principal), but it runs as unattended work
    with the consequences of rule 7 (typed MCP refusal, no team-lead consultation, no
    interactive tools, the unattended directive). Like a Conductor agent step, such a turn —
    and one without an inbound event — also carries `mcpUnattended` on its turn scope, so
    readers that ask the scope (the MCP client, the team-lead check, the consultation broker)
    see it on every backend, the subscription CLI included. A turn that needs a person's answer to an
    older message waits for that person's next one.

    Why ten minutes and not the channel's reply window (`replyWindowMs`, channel-sdk pace
    profile): the reply window is how long a channel waits for a synchronous answer, seconds,
    and the kernel does not know it per conversation; an engine that debounces or batches
    events (a vote round) answers later than that while the person is still there. Ten minutes
    covers a debounce and a short backlog after a restart; an engine that replays older events
    (a long outage) answers them unattended. No bound (as before) let an event of any age make
    a turn attended.

**Addendum (2026-12-09, #2716)**

14. **The remaining writers of kernel turn state are boot handles too (#2716).** Rule 12
    covered the writers #2697 named. The same treatment now applies to every remaining writer
    in `@idaria/orchestrator` whose value a kernel decision reads: the agent-turn record
    (opening a turn and recording its graph read and its audience), the acting agent, the
    stated run audience, the web session's account, the channel attestation, the seeded
    discretion of a trigger turn, the routed sender, the dispatch caller, the answer record
    gate, the recorder of minted MCP connect prompts, the per-server MCP sets (privacy bypass,
    knowledge-graph ingest), the plugin sandbox scope, the upload-ingest runners, the tool
    access authority, the MCP input replayer and the dataset key fallback. The package index
    exports none of them; it keeps the readers.

    - **One slot per holder.** A writer with several holders hands itself out through
      `consumerHandles` (`bootHandles.ts` in the package): every holder has a named slot and
      takes it once, when its module loads; another name, or a second take, throws. The
      package's own holders (orchestrator, CLI runtime, fast lane, management layer, identity
      guard, dispatch service, MCP client, verifier) load with the package index. The kernel's
      holders (Conductor step effects, consultation broker, public MCP endpoint, routine
      runner, trigger executors and tools, web chat routes, MCP grant policy, channel
      dispatcher, origin guard, `ctx.tools.invoke` gate, plugin context) take theirs from the
      module path (rule 10) when `src/index.ts` loads them statically, before any plugin. The
      writer stays in a module-private constant of its holder; no module re-exports it.
    - **The `kernel` slot.** Every slotted writer also has a `kernel` slot. `src/index.ts`
      closes it at load (`closeKernelSlots`, `src/platform/bootHandles.ts`); tests take it
      instead (`test/_helpers/kernelBootHandles.ts` for the `dist` instance,
      `kernelBootHandlesSrc.ts` for `src`). The three setters only `src/index.ts` calls
      (authority, replayer, dataset key fallback) are single handles, like rule 12.
    - **What stays exported, and why.** Writers of the turn scope (`runInTurnScope`,
      `runGeneratorInTurnScope`, `runGeneratorInAgentTurn`, `runWithKernelIdentity`) write
      only what `turnContext.run` lets any caller write; no kernel decision reads identity or
      reach from the scope (ADR-0409, rules 1 and 5). Entries that only restrict stay too
      (`runAsUnattendedWork`, `runForNoAgent`, `outsideAgentTurn`, `runAsPluginInvokedHandler`,
      rule 6). A fresh prompt mint (`runWithMcpAuthPromptMint`) only records; recording is the
      handle. The list of running turns (ADR-0368) is shown to operators and decides nothing.
    - **The tool call context reads the record.** `currentToolCallContext()` answers, outside
      the CLI runtime's binding, from the kernel's record of the agent turn
      (`kernelTurnRecord()`), no longer from the turn scope's `toolCall` copy. Where there is no
      record (a handler a plugin started through `ctx.tools.invoke`, another agent's acting
      scope, no agent turn) a handler is told only its agent.

    `test/kernelStateBootHandles.test.ts` loads the package index, every kernel holder and the
    kernel's boot step, and asserts that every slot of every installer is taken, that the
    index exports no installer, and that `src/index.ts` reaches every kernel holder through
    static imports and closes the `kernel` slots at module level.

    What the handles close is a direct write: no code outside a holder gets the writer. A
    holder writes what it computes from its own inputs, and several holders are exported
    classes or factories (the orchestrator, the CLI runtime, the fast-lane wrapper, the tool
    dispatch service, the verifier service, and kernel factories reachable by module path).
    Code that constructs a holder of its own chooses what that holder writes, within what the
    holder computes. Rule 12 accepted this for the CLI runtime; it holds for every exported
    holder. Closing it needs the kernel to recognise the objects it built itself and is left
    to the follow-up #2722.

### Consequences

- 🟢 **Good:** the residual risk ADR-0427 named for `toolCall()` is closed as far as a key
  goes: no global key leads to the engine turn's context or the CLI tool call store.
- 🟢 **Good:** the unattended mark of the entry points is carried outside the turn scope
  (the follow-up of ADR-0427). Plugin code that runs under the entry point's scope before the
  turn opens cannot remove it.
- 🟢 **Good:** every turn the kernel knows nobody attends is marked, so a person-bound
  decision (ADR-0421 rule 3) no longer rests on the missing caller principal alone.
- 🟢 **Good:** a plugin that resolves the kernel's `@idaria/orchestrator` finds no opener for
  the run and step ADR-0420 services read.
- 🟢 **Good:** additive for plugins. `turnContext@1` keeps its three members; no published
  plugin changes.
- 🔴 **Bad (accepted):** an engine turn from a timer or phase change that reached an MCP
  server needing sign-in used to park the request; it now gets a typed refusal, offers no
  choice card and consults no member as lead. An engine that needs a person's answer has to
  start from that person's message.
- 🔴 **Bad (accepted):** `isUnattended()` can be `true` where `turnId()` is `undefined`
  (rule 5). ADR-0427 said `false` outside a turn; a reader that took `false` as "attended"
  without asking for the turn would now refuse. No bundled reader does.
- 🔴 **Bad (accepted residual risk):** rules 1, 8 and 9 are controls under ADR-0411, not
  isolation. Code in the kernel's process can patch the runtime it shares
  (`AsyncLocalStorage.prototype`), import a module path of the kernel's package instance, or
  call `runAsUnattendedWork` — the last only restricts.
- 🟢 **Good (addendum):** the lookup setters and the runners of the module-private stores
  are no longer package exports (rule 12, #2697), and an old inbound event no longer makes
  an engine turn attended (rule 13, #2698).
- 🔴 **Bad (accepted residual risk):** the addendum covers the writers #2696 and #2697 named.
  The package index still exports further openers and setters of kernel turn state. Module
  privacy keeps a second package copy out; code that holds the kernel's own instance can
  still call them. Reviewing them for the same treatment is the follow-up #2716.
- 🟢 **Good (addendum #2716):** the remaining writers whose values a kernel decision reads are
  boot handles held by named modules (rule 14); a caller that reaches an installer by module
  path after boot gets an error. The bad consequence above stays as the record of the state
  before #2716.
- 🔴 **Bad (accepted residual risk, #2716):** an exported holder writes what its constructor's
  caller hands it (rule 14). Code in the kernel's process that builds its own orchestrator,
  CLI runtime or dispatch service can state turn values through it. Same class as ADR-0411;
  a kernel mark on the objects it built is the follow-up #2722.
- 🔴 **Bad (accepted):** a new holder of a slotted writer needs a slot name in the installer
  and has to load before plugins; one that loads later finds its slot open until then.
  `test/kernelStateBootHandles.test.ts` fails when a holder is not loaded statically from
  `src/index.ts`.
- 🔴 **Bad (accepted):** an engine turn that answers a message older than ten minutes no
  longer parks a sign-in request or offers a choice card (rule 13).
- 🔴 **Bad (accepted residual risk):** the process-wide slots of rule 3 stay reachable by
  every module in the process. A plugin could replace the gate's check or feed a meter.
  Same class as ADR-0411; the alternative (private slots) breaks metering for bundled copies.
- 🔴 **Bad:** a second package copy fails closed silently (rule 2). A test or a plugin that
  mixes `src` and `dist` imports reads empty stores and sees refusals, not an error that
  names the cause. `middleware/test/moduleOwnTurnStores.test.ts` pins the behaviour.
- ⚪ **Neutral:** the turn scope still carries `mcpUnattended`, set by the same entry points,
  for the MCP client. Two carriers of one fact; the kernel's record is the one a plugin's
  question is answered from.
- ⚪ **Neutral (open, not decided here):** #2601. The pre-S+8 bridge on the `turnContext`
  service (ADR-0427 rule 7) stays. Its readers have not moved (`idaria-integration-odoo`
  `current()`, `@idaria/orchestrator-extras` `current().privacyHandle`, the knowledge graph
  plugins, diagrams, the transcription adapter), and the facade answers no turn in a handler
  started through `ctx.tools.invoke`, where some of them still need the turn the scope
  names. A follow-up decides what those handlers read.

## Pros and Cons of the Options

### A — Module-private stores

- 🟢 No name leads to the store; a reader of the kernel sees only what kernel code entered.
- 🟢 A second copy fails closed by construction.
- 🔴 Tests must import the same package instance as the kernel modules they combine.

### B — Keep the global stores, guard the entry

- 🟢 A package loaded twice keeps working as one.
- 🔴 The token needs a private home of its own, which is option A for one more value.
- 🔴 The store object stays reachable; `enterWith` and `run` on it need no token.

### C — A kernel store of its own, recorded on the agent turn

- 🟢 The mark is set where the kernel knows the fact and read where no plugin writes.
- 🟢 Covers code that runs before the turn opens and outside any turn.
- 🔴 Two carriers (record and scope) until the MCP client reads the record too.

### D — Keep the scope read

- 🟢 No change; a scope that adds the mark only restricts.
- 🔴 The entry point's mark stays on an object plugin code can change before the turn opens.
- 🔴 Leaves the facade with one answer that does not come from the kernel's record.

### E — Engine turn without an inbound event unattended in full

- 🟢 One meaning of "unattended" for MCP, consultation, tool list and plugins.
- 🟢 No parked sign-in request and no choice card that nobody will ever answer.
- 🔴 Changes what such a turn can do (see consequences).

### F — Mark the record only

- 🟢 Smallest behaviour change: plugins get the right answer, the turn runs as before.
- 🔴 The kernel would know the turn is unattended and still park requests and offer
  interactive tools in it: two answers to one question.

### G — A boot handle

- 🟢 One opener, held by the run executor; every other caller gets an error, at boot if it
  came first.
- 🟢 No change to how the package is resolved or imported.
- 🔴 Order matters: the install must run before plugin code. It runs at module load of
  `src/index.ts`.

### H — An `exports` map

- 🟢 Hides every internal module, not only this one.
- 🔴 Breaks the `dist/…` imports of tests and of one kernel module.
- 🔴 A plugin in the same process reads the file by path anyway (ADR-0411); the handle is
  what closes the opener.

## More Information

- Issues: #2602 and #2662 (module-private stores), #2603 (unattended mark on the kernel's
  record), #2663 (boot handle), #2601 (bridge readers, open). Earlier: #2649, #2658, #2578.
  Addendum: #2696 (remaining slots), #2697 (boot handles), #2698 (attended bound),
  #2716 (remaining writers).
- Related: ADR-0206 (unattended callers get typed outcomes),
  [ADR-0242](0242-unattended-turns-for-routines-and-triggers.md),
  [ADR-0368](0368-running-turns-are-a-process-local-list-read-by-operators.md),
  [ADR-0408](0408-plugin-facing-kernel-services-are-contract-facades.md),
  [ADR-0409](0409-a-turns-identity-is-the-kernels.md),
  [ADR-0411](0411-plugins-run-in-the-kernel-process-until-the-hub-opens-to-third-parties.md),
  [ADR-0420](0420-an-operator-process-lets-an-agent-write-to-directory-people-on-an-operator-grant.md),
  [ADR-0423](0423-a-plugin-capability-can-be-conductor-only.md),
  [ADR-0427](0427-plugins-read-the-turns-id-unattended-mark-and-tool-call-through-a-facade.md).
- Code: `middleware/packages/harness-orchestrator/src/unattendedWork.ts`,
  `.../src/kernelTurnIdentity.ts` (`kernelTurnUnattended`, `turnIdentityOf`),
  `.../src/conductorActionScope.ts` (`installConductorActionScope`), `.../src/liveTurns.ts`,
  `.../src/toolCallContext.ts`, `.../src/facilitatorAgent.ts`,
  `.../src/consultation/consultationScope.ts`, `.../src/routing/routedSender.ts`,
  `.../src/routing/managementRouter.ts`, `.../src/toolsOffTurn.ts`
  (`UNATTENDED_DROPPED_TOOLS`), `middleware/src/platform/pluginEgressGuard.ts`,
  `middleware/src/agents/agentTurnService.ts` (`ATTENDED_INBOUND_EVENT_MS`,
  `inboundEventIsAttended`), `middleware/src/conductor/realStepEffects.ts`,
  `middleware/src/platform/bootHandles.ts`, `middleware/src/platform/modelGatewayServices.ts`,
  `.../src/cliProfile.ts`, `.../src/registry/archetype.ts`,
  `middleware/src/conductor/actionScope.ts`, `middleware/src/index.ts`.
- Tests: `middleware/test/moduleOwnTurnStores.test.ts`, `middleware/test/kernelStateBootHandles.test.ts`, `middleware/test/modelGateway.test.ts`,
  `middleware/test/turnContextFacade.test.ts`,
  `middleware/test/agentTurnService.test.ts`, `middleware/test/conductorOnly.test.ts`,
  `middleware/test/conductorAgentStepUnattended.test.ts`,
  `middleware/test/triggerKernelPieces.test.ts`, `middleware/test/routineRunner.test.ts`.
- Operator-facing text: `docs/security-architecture.md` (the `turnContext@1` facade and the
  Conductor action scope).
