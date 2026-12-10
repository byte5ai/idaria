# 0447 — Only holders the kernel built write kernel turn state, and kernel modules hand out their writers, resets and shared stores as boot handles

## Status

Accepted

- **Date:** 2026-12-09
- **Deciders:** Owner (byte5), kernel maintainers
- **Supersedes:** in part, two records.
  [ADR-0409](0409-a-turns-identity-is-the-kernels.md) rule 1, the sentence that the
  subscription-CLI backend and the fast-lane wrapper take a turn's identity from the scope
  they were called in. Replaced by rule 5 here; the rest of ADR-0409 stands.
  [ADR-0442](0442-kernel-turn-state-is-module-private-and-unattended-work-is-the-kernels-mark.md):
  - rule 12, the last sentence on the CLI tool call binder ("Code that constructs and runs a
    CLI turn itself states that turn's input"), and rule 14, the closing paragraph (an
    exported holder writes what its constructor's caller hands it; left to #2722) with the
    consequence "accepted residual risk, #2716". Replaced by rules 1–5 here;
  - rule 14, "The tool call context reads the record", for the order of the two carriers:
    the CLI runtime's binding no longer answers on its own (rule 9 here).

  The other rules of ADR-0442 stand, including the handle pattern itself (rules 8, 12, 14),
  which this record applies to further state (rules 6–8).

## Context and Problem Statement

ADR-0442 rule 14 (#2716, #2721) turned the writers of kernel turn state into one-time boot
handles. A writer is now held in a module-private constant of its holder: the orchestrator,
the CLI runtime, the fast-lane wrapper, the tool dispatch service, the verifier service and
a few kernel modules. No code outside a holder gets the writer.

Several of these holders are exported classes or factories. The writer belongs to the
holder's module, so every instance of the holder uses it, whoever constructed the instance
and with whatever constructor arguments. ADR-0442 records this as an accepted residual risk
and names the follow-up #2722: the kernel has to recognise the objects it built itself.

The review of #2721 found four smaller items of the same kind outside the writers rule 14
covers:

- the MCP grant policy (`src/services/mcpGrantPolicy.ts`) is a kernel module, not part of
  `@idaria/orchestrator`. Its refresh takes the store it reads from as an argument, and the
  module exports a reset meant for tests;
- other kernel modules export test resets or repeatable setters of state a kernel decision
  reads;
- the shared store of pending MCP input requests is reached through an accessor in the
  package index;
- the tool call context of the subscription-CLI path answers from the CLI runtime's binding
  before it asks the kernel's record of the turn.

The test that keeps rule 14 (`test/kernelStateBootHandles.test.ts`) finds the modules
`src/index.ts` loads by matching import statements in the sources with a regular expression.

Which objects may write kernel turn state, how do the remaining exported setters, resets and
shared stores reach their users, and what does the guarding test read?

## Decision Drivers

- A kernel decision reads only what kernel code stated (ADR-0409, ADR-0442). Who constructed
  an object is a fact the kernel knows; a constructor argument is a statement.
- One pattern for every piece of kernel state: the boot handle of ADR-0442. No second
  mechanism where the first one fits.
- Fail closed and say why. ADR-0442 notes that a silent fail-closed path is hard to
  diagnose.
- No published plugin may break. Plugins reach the agent runtime through contract facades
  (ADR-0408, ADR-0446), not through its classes.
- Plugins run in the kernel's process (ADR-0411). What is built here is a control against
  honest over-reach, not isolation, and the record has to say so.
- A guarding test must judge the module graph as the runtime loads it.

## Considered Options

Exported holders:

- **A — A kernel mark on holders:** the kernel records the holders it built in a
  module-private set; a writer acts only for a recorded holder.
- **B — A mark on the values** (grants, identity) instead of the holders.
- **C — Stop exporting holders:** remove the classes and factories from the package index
  and close the module paths with an `exports` map.
- **D — Process isolation** of plugins (ADR-0411, options B and C) instead of a mark.
- **E — Status quo:** keep the residual risk ADR-0442 rule 14 accepted.

A write from a holder the kernel did not build:

- **F — A typed refusal:** the writer throws and logs.
- **G — No effect:** the holder runs without kernel state, as an executor without a handle
  does (ADR-0442 rule 9).

State kept by kernel modules (grant policy, resets, pending input store):

- **H — Boot handles**, as in ADR-0442 rules 12 and 14.
- **I — Leave them exported.**

Tool call context on the CLI path:

- **J — The binding answers only when the kernel's record agrees.**
- **K — The binding keeps precedence** (ADR-0442 rule 14).

The guarding test:

- **L — Read the import graph from the JavaScript the build emits.**
- **M — Keep matching the sources with a regular expression.**

## Decision Outcome

Chosen options: **A**, **F**, **H**, **J** and **L**. A is the shape ADR-0442 rule 11 already
uses for the model gateway's wrappers: an object counts because a kernel module recorded it,
not because of what it carries. F names the cause where G would leave a half-working turn.
H, J and L apply rules that exist to the places they did not reach yet. D stays the answer to
a different question (rule 11).

Names of new functions below are proposals; the implementation may refine them. The rules
bind.

**The kernel mark**

1. **The kernel records the holders it built.** A module of `@idaria/orchestrator`
   (`kernelBuilt.ts`) keeps a module-private `WeakSet`. It exports the reader
   (`isKernelBuilt(object)`), never the set. The function that adds an object, the marker,
   is a one-time boot handle (`installKernelBuiltMark()`): `src/index.ts` takes it when it
   loads, through `src/platform/bootHandles.ts`, before any plugin is loaded; a second call
   throws. Not in the package index. A second copy of the package has a set of its own
   (ADR-0442 rule 2).
2. **The marker travels only through the kernel's wiring.** A builder marks what it builds
   only with the marker its caller handed it; without one it builds the same object,
   unmarked. The marker reaches a builder in two ways and no other:
   - as a dependency the kernel passes when it wires its own holders (the public MCP
     endpoint's dispatch service, the `ctx.tools.invoke` gate, the origin guard, the channel
     dispatcher, the chat routes, the trigger executors, the plugin context, the MCP
     managers, the Builder's CLI sub-agents, the agent registry);
   - through a kernel service without a plugin contract, which is bundled-only (ADR-0444),
     for the bundled agent runtime that builds an agent's orchestrator, fast-lane wrapper,
     dispatch service, CLI runtime, verifier service, identity guard, upload-ingest wrapper
     and management agent.

   No module keeps the marker where an export or a module path leads to it. A module that
   receives it holds it in a module-private constant or a closure, like a writer
   (ADR-0442 rule 14).
3. **A writer acts only for a marked holder.** Every writer of kernel turn state that an
   object built by an exported class or factory calls takes that object and checks the mark
   in the writer's own module, before it writes. For the holders of `@idaria/orchestrator`:
   the agent-turn opener and the recording of a turn's graph read and audience, the acting
   agent, the dispatch caller, the routed sender, the call audience, the answer record gate,
   the recorder of minted MCP connect prompts, the upload-ingest decision a wrapper writes
   for its turn, and the CLI tool call binder. For the kernel's factories under
   `middleware/src`, which a module path reaches: the channel attestation, the seeded
   discretion of a trigger turn, the web session's account and the plugin sandbox scope;
   the object such a factory returns is the holder. The rule is general: a new exported
   holder of a slotted writer joins it. The mark covers construction: the agent and the
   grants a marked holder was built with are fixed at the build and are not arguments of a
   later call.
4. **A holder the kernel did not build is refused (option F).** The writer throws a typed
   error that names the holder's kind, and writes a `[security-audit]` log line (repeated
   refusals of one kind are logged once with a count). Nothing is written: no turn record, no acting agent, no caller. The exported
   classes and factories stay exported and constructible; an instance built without the
   marker can do everything that writes no kernel state. Tests mark the holders they build
   through the test helpers that take the kernel's handles
   (`test/_helpers/kernelBootHandles.ts`, `kernelBootHandlesSrc.ts`).
5. **A marked holder states a turn's identity from kernel-written state.** The identity of
   an agent turn a holder opens (ADR-0409 rule 1) comes from the kernel's record of the turn
   in progress, or from the state a kernel entry point wrote through a handle (the web
   session's account, the channel attestation, the routed sender, unattended work). The
   identity fields of the turn scope are not a source. Where an entry point hands a value
   only through the turn scope today (the fast lane and the CLI runtime read the scope they
   are called in), the implementation gives that value a kernel-written carrier first. A
   kernel-built holder reaches plugin code only behind a contract facade (ADR-0408), never as
   the object itself.

   Owner decision 2026-12-09: the identity change of this rule lands as its own, later
   change. The first implementation (#2722) covers rules 1–4 and 6–10; until the second
   lands, the fast lane and the CLI runtime keep reading the identity of the scope they are
   called in, as before. (The facade half of this rule already holds: `chatAgent@1` hands a
   plugin only the guarded `agent`, never the bundle's raw orchestrator.)

**State kept by kernel modules**

6. **The boot-handle rule covers kernel modules too.** ADR-0442 rule 14 names the writers in
   `@idaria/orchestrator`. The same rule applies to a module under `middleware/src` that
   keeps state a kernel decision reads: the module exports its readers; its writer is a
   one-time handle (or a slotted one, where it has several holders) taken at boot. Known
   today:
   - **the MCP grant policy** (`src/services/mcpGrantPolicy.ts`). `installMcpGrantPolicy()`
     returns the writer once: binding an accessor of the store the policy reads
     (`bindGraph`; the kernel's store is resolved late) and the reset. `src/index.ts` binds
     it at boot, before it constructs the MCP manager (today the first refresh runs after
     it). `refreshMcpGrantPolicy()` stays
     exported and takes no argument: it re-reads the bound store, which only repeats what
     the kernel stored. Before a store is bound the policy is empty, and an empty policy
     refuses every MCP call as unscanned and names no server for the privacy bypass or the
     knowledge-graph ingest. The readers (`mcpDispatchDenial`, `mcpReachDenial`,
     `runtimeMcpCallDenial`, `isMcpGrantBlocked`, `isMcpServerPluginOnly`,
     `isMcpGrantHiddenFromAgents`) stay exported;
   - **the access-scope answers** (`src/accessScopes/facade.ts`): the setter becomes a
     one-time handle;
   - **the plugin egress guard** (`src/platform/pluginEgressGuard.ts`): its installer,
     which a second call may use to change mode, source and listener, becomes a one-time
     handle that returns that updater.
7. **No production module exports a reset of decision state.** A function that resets or
   replaces state a kernel decision reads is not an export of a production module. It is a
   member of the writer the module's handle returns, and tests reach it through the helpers
   that take the kernel's handles, as they already do for the MCP input replayer (#2721).
   This covers the reset of the MCP grant policy and of the plugin egress guard. Resets of
   counters, log folds and caches that decide nothing (metrics, diagnostics) stay exported.
   The implementation sorts every `reset…`, `…ForTests` and `__set…` export of
   `middleware/src` and the kernel packages into one of the two classes, and the guarding
   test keeps the list.
8. **The pending MCP input store is a slotted handle.** `sharedPendingMcpInputStore()`
   leaves the package index. `installPendingMcpInputStore(consumer)`
   (`mcp/pendingMcpInput.ts`, `consumerHandles`) returns an accessor of the one store per process
   to its named holders: the kernel's MCP manager, which parks requests, the agent
   runtime's build, which reads them, and the `kernel` slot for tests. Every holder reads
   the store through the accessor, so all of them see the same one after a reset. Dropping
   the store is a member of the `kernel` slot's writer (rule 7); the replayer's handle
   (#2721) keeps registering the replayer.

**Tool call context on the CLI path**

9. **The CLI binding answers only when the kernel's record agrees.** The CLI binder records,
   with the context it binds, the agent turn it was bound in, or that there was none (a CLI
   turn without agent grants, such as a Builder sub-agent, opens no record).
   `currentToolCallContext()` returns the bound context only while `kernelTurnRecord()`
   agrees: it names that same agent turn, or it is absent and the binding was made without
   one. Where the record names another turn, or hides the turn the binding was made in (a handler a plugin started through
   `ctx.tools.invoke`, another agent's acting scope, a nested in-process turn), the binding
   is not read and the answer is the record's, as on the in-process path: a handler without
   a record is told only its agent (ADR-0442 rule 14). The binder itself is a writer under
   rule 3.

**The guarding test**

10. **The import graph comes from emitted JavaScript.** `test/kernelStateBootHandles.test.ts`
    reads which modules `src/index.ts` loads statically from the JavaScript the build emits
    for the kernel (its `dist`, or an in-memory emit of the same program with the build's
    compiler options), with the compiler's own import scanner. Type-only and elided imports
    are then judged as the runtime loads them. A per-file transpile is not enough where it
    keeps an import the build elides. The test additionally asserts:
    - the marker handle is taken and not exported, and no module exports the marker;
    - an instance of every exported holder class or factory, built without the marker, is
      refused by each writer it calls (rule 4);
    - the handles of rules 6 and 8 are taken at boot and their installers are not in an
      index;
    - no production module exports a reset from the decision-state list of rule 7.

**What this is not**

11. **Still a control under ADR-0411, not isolation.** The mark, the handles and the
    refusals hold against code that uses the kernel's modules as exported. Code in the
    kernel's process can still patch the runtime it shares or the prototypes of a kernel
    class. Process isolation (option D) is the subject of ADR-0411 and its review trigger;
    this record neither replaces nor anticipates that decision.

### Consequences

- 🟢 **Good:** the residual risk ADR-0442 rule 14 accepted for exported holders is closed as
  far as construction goes: a holder the kernel did not build (orchestrator, fast-lane
  wrapper, dispatch service, CLI runtime, verifier service, identity guard, upload-ingest
  wrapper, management agent, MCP manager, or the object of a kernel factory) writes none of
  the turn state rule 3 lists. The call-audience and upload-ingest slots held by kernel
  modules under `middleware/src` (conductor step effects, consultation broker, public MCP
  server, routines, trigger tools, trigger executors) are not among them and stay unchecked
  slots of ADR-0442 rule 14; a follow-up brings them under rule 3.
- 🟢 **Good:** one pattern. Kernel modules outside `@idaria/orchestrator` follow the same
  handle rule as the package, and test resets stop being a production surface.
- 🟢 **Good:** the two carriers of the tool call context cannot disagree: the kernel's
  record decides on both tool loops.
- 🟢 **Good:** additive for plugins. No SDK contract changes; `turnContext@1`, `chatAgent@1`
  and the service facades keep their members.
- 🔴 **Bad (accepted):** code outside the image that constructs a holder class itself and
  runs turns through it stops working with a typed error. No published plugin is known to
  do so; the implementation checks the sibling repositories before the change lands. A
  plugin with that need gets a contract (ADR-0446 rule 1), not the class.
- 🔴 **Bad (accepted):** tests that construct holders directly have to mark them through the
  helpers. This touches many test files once.
- 🔴 **Bad (accepted):** the marker is one more value the kernel has to pass through its
  wiring, and a new kernel-built holder that is not handed the marker fails at its first
  turn. The refusal names the holder's kind; the guarding test covers the known builders.
- 🔴 **Bad (accepted):** `refreshMcpGrantPolicy()` before the store is bound leaves the
  policy empty, so MCP calls are refused until the boot has bound it and refreshed once.
- 🔴 **Bad (accepted residual risk):** rule 11. A bundled module resolves the marker service
  and is trusted with it, as with every bundled-only service (ADR-0444). A marked holder
  writes what kernel code computed; an error in that computation is not caught by the mark.
- ⚪ **Neutral:** `docs/security-architecture.md` (the paragraph on ADR-0442 rule 14 and its
  follow-up #2722) is updated by the implementing change, not by this record.
- ⚪ **Neutral:** ADR-0409 and ADR-0442 are edited only in their status lines, which point
  here.

## Pros and Cons of the Options

### A — A kernel mark on holders

- 🟢 Follows an existing precedent (the model gateway's `WeakSet`, ADR-0442 rule 11).
- 🟢 Decides by who built the object, which only the kernel can state.
- 🟢 The exported classes keep their shape; nothing is removed from an index.
- 🔴 The marker has to reach every kernel build path; a missed one is a refused turn.

### B — A mark on the values

- 🟢 Marks exactly what a decision reads (the grants, the identity).
- 🔴 These values are plain data that the code copies and derives (`turnIdentityOf`, spread
  objects); every derivation would have to carry the mark over, and one that does not is
  either a refusal or a gap.
- 🔴 Several value types instead of one kind of object.

### C — Stop exporting holders

- 🟢 Nothing to construct, nothing to mark.
- 🔴 ADR-0442 rule 10 decided against an `exports` map: tests and kernel modules import
  module paths, and a file path is readable in the same process anyway.
- 🔴 The bundled agent runtime and the tests need the classes.

### D — Process isolation

- 🟢 A real boundary; the question of who constructed an object disappears with the shared
  module instance.
- 🔴 Needs the plugin-API redesign ADR-0411 describes (async-only service calls, no live
  objects) and a migration of every published plugin.
- 🔴 ADR-0411 ties that decision to the Hub opening to other publishers; that has not
  happened.

### E — Status quo

- 🟢 No change, no test churn.
- 🔴 Leaves ADR-0442 rule 14 with a stated gap right beside the writers it closed.

### F — A typed refusal

- 🟢 The first write fails with the cause in the error and in the audit log.
- 🔴 A caller that built a holder for a harmless purpose and then runs a turn gets an error,
  not a degraded turn.

### G — No effect

- 🟢 Nothing throws.
- 🔴 A turn without a record runs half-way: tools are told only their agent, grant checks
  refuse one by one, and nothing names the cause (the drawback ADR-0442 lists for rule 2).

### H — Boot handles for kernel-module state

- 🟢 The rule of ADR-0442 without an exception for where a module lives.
- 🔴 Call sites of the grant policy refresh change (they drop their argument), and tests
  move to the handle helpers.

### I — Leave them exported

- 🟢 No change.
- 🔴 A test seam stays part of what every module in the process can call.

### J — The binding answers only when the record agrees

- 🟢 One authority for the tool call context on both tool loops.
- 🔴 The binder has to remember the turn it was bound in; a CLI dispatch that loses the
  turn's record is told only its agent.

### K — The binding keeps precedence

- 🟢 No change on the CLI path.
- 🔴 A handler in a nested scope can read the context of the outer CLI turn where the record
  would answer nothing.

### L — The import graph from emitted JavaScript

- 🟢 Judges what the runtime loads; no pattern to keep in step with import syntax.
- 🔴 The test needs an emit (or the build output) and is slower than a text scan.

### M — A regular expression over the sources

- 🟢 Fast, no build.
- 🔴 Reads syntax, not the module graph: a form of import the pattern does not match, or an
  import the compiler elides, is judged wrongly.

## More Information

- Issue byte5ai/idaria#2722; follow-up of #2716 and #2721.
- Related:
  [ADR-0442](0442-kernel-turn-state-is-module-private-and-unattended-work-is-the-kernels-mark.md)
  (rules 8, 10, 11, 12 and 14),
  [ADR-0411](0411-plugins-run-in-the-kernel-process-until-the-hub-opens-to-third-parties.md),
  [ADR-0408](0408-plugin-facing-kernel-services-are-contract-facades.md),
  [ADR-0409](0409-a-turns-identity-is-the-kernels.md),
  [ADR-0444](0444-kernel-services-without-a-plugin-contract-are-bundled-only.md),
  [ADR-0445](0445-only-bundled-modules-provide-or-replace-a-kernel-service-name.md),
  [ADR-0446](0446-plugin-facing-services-bind-to-the-caller.md),
  [ADR-0393](0393-a-plugin-runs-a-tool-only-inside-a-grant.md) (what "bundled" means),
  [ADR-0418](0418-remote-mcp-servers-come-from-a-curated-hub-catalog-and-a-plugin-is-granted-named-tools.md)
  (the reach check the grant policy serves), ADR-0206 (unattended callers get typed outcomes).
- Code this record will change: `middleware/packages/harness-orchestrator/src/bootHandles.ts`,
  `.../src/turnContext.ts` (`installAgentTurns`), `.../src/actingAgent.ts`,
  `.../src/toolCallerContext.ts`, `.../src/routing/routedSender.ts`,
  `.../src/toolAccessScope.ts`, `.../src/identityGuard/answerRecordGate.ts`,
  `.../src/uploadIngest.ts`, `.../src/toolCallContext.ts`, `.../src/kernelTurnIdentity.ts`
  (`turnIdentityOf`), `.../src/buildOrchestrator.ts`, `.../src/orchestrator.ts`,
  `.../src/fastPathAgent.ts`, `.../src/toolDispatchService.ts`, `.../src/cliChatAgent.ts`,
  `.../src/mcp/pendingMcpInput.ts`, `middleware/src/services/mcpGrantPolicy.ts`,
  `middleware/src/accessScopes/facade.ts`, `middleware/src/platform/pluginEgressGuard.ts`,
  `.../src/mcp/mcpClient.ts`, `.../src/cliSubAgent.ts`, `.../src/identityGuard/`,
  `middleware/src/channels/{orchestratorDispatcher,turnOriginGuard}.ts`,
  `middleware/src/triggers/kernelExecutors.ts`, `middleware/src/routes/chat.ts`,
  `middleware/src/platform/{pluginContext,toolInvokeGate}.ts`,
  `middleware/src/platform/bootHandles.ts`, `middleware/src/index.ts`.
- Tests: `middleware/test/kernelStateBootHandles.test.ts`,
  `middleware/test/_helpers/kernelBootHandles.ts`, `kernelBootHandlesSrc.ts`,
  `middleware/test/_helpers/cliToolCallBinding.ts`.
- Implementation notes (2026-12-09):
  - The check lives in the holder slots of `consumerHandles` (a slot named as a holder slot
    returns `(holder) => writer` and calls `assertKernelBuilt` before the writer runs) and,
    for the two writers that are not slotted, inline: the CLI tool call binder and the
    upload-ingest wrapper. `NotKernelBuiltError` carries `code: 'holder_not_kernel_built'`
    and the holder's kind; the `[security-audit]` line is folded per holder kind. A holder may
    be a function object (the chat routes' express `Router`).
  - Where a holder catches the refusal on a path that already degrades (the fast lane's
    triage falls back to the agent's own turn, which its marked orchestrator runs; the
    verifier's judge reports no verdict), nothing is written and the refusal is logged.
  - The kernel takes the marker in `src/index.ts` at module level and provides it to the
    bundled agent runtime as the bundled-only service `kernelBuiltMark` (ADR-0444). Every
    other builder receives it from the kernel's wiring, as a `markKernelBuilt` option or
    (`guardChatAgent`, `withIdentityGuard`, `managementChatAgent`,
    `wrapChatAgentWithUploadIngest`) as a trailing parameter; a builder without it builds
    unmarked holders, which are refused. The guard test checks that `src/index.ts` hands it
    to each builder it calls.
  - Rule 6: `installMcpGrantPolicy()` returns `{ bindGraph, reset }`, `installPluginEgressGuard()`
    returns `{ apply, reset }`, `installAccessScopeAnswers()` returns the setter.
  - Rule 7: the model gateway's reset is `installModelGatewayReset()`, a one-time handle the
    kernel closes in `closeKernelSlots`. The guard test keeps both lists. Besides counters,
    log folds and caches, two further kinds stay exported because they cannot widen what a
    turn may do: the injection seams of operator actions a turn cannot reach (CLI install
    and CLI sign-in), and resets that only remove state (the provider OAuth token store's
    reset drops bindings; a turn then has fewer credentials, never more).
  - Rule 8: every holder of `installPendingMcpInputStore` reads a frozen view that forwards to
    the current store; only the `kernel` slot's writer has `dropStore`.
  - Rule 8, follow-up #2743: the replayer's handle is slotted too, and the `agentRuntime` slots
    of the store and the replayer are holder slots (rule 3) that an orchestrator reads at each
    use. Rule 5, follow-up #2744: `src/http/kernelAppStandIn.ts`.
  - Rule 10: the guard test parses `dist/**.js` and the export declarations of the production
    sources with the TypeScript parser; the build runs before the tests in CI. The refusal of
    every holder built without the marker is `test/kernelBuiltRefusal.test.ts`; rule 9 is
    `test/cliToolCallBinding0447.test.ts`.
  - Rule 9: a binding made outside an agent turn answers only while there is also no
    acting agent and no handler a plugin started through `ctx.tools.invoke`; inside either,
    the answer is the record's. This is stricter than "absent" alone and covers no path that
    binds a turn-less CLI agent inside such a scope today.
  - The marker is held in closures or in ECMAScript private fields (`#…`) of the kernel's
    holders and builders, never in a property a member exposes.
  - Rule 5's identity change is deferred to a later step (owner decision, see rule 5).
  - The check of the sibling repositories (owner decision, 2026-12-09) found no `idaria-*`
    plugin that constructs a holder class or factory, or imports one of the removed exports.
- Drift noted while implementing: the model gateway's state is still process-wide rather
  than module-private, and the gateway exports repeatable setters of decision state
  (`setModelGatewayMode`, `setModelCallHalts`, `setAmbientExecutionContext`) that rule 6
  does not list; follow-up.
