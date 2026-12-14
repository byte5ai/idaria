# Plugin platform — rules (a turn's identity, kernel state and boot handles)

<!-- Part 5 of the plugin-platform spec; see plugin-platform.md for the list of parts. -->

**Code:** `…/harness-agent-runtime/src/kernelTurnIdentity.ts`, `…/turnContext.ts`, `…/actingAgent.ts`,
`…/kernelBuilt.ts`, `…/bootHandles.ts`, `…/unattendedWork.ts`, `kernel/src/channels/turnOriginGuard.ts`,
`kernel/src/channels/handedTurn.ts`, `kernel/src/channels/scopedCoreApi.ts`,
`kernel/src/platform/bootHandles.ts`, `kernel/src/platform/toolInvokeGate.ts`,
`kernel/test/kernelStateBootHandles.test.ts`, `kernel/test/kernelBuiltRefusal.test.ts`
**Decisions:** [ADR-0409](../adr/0409-a-turns-identity-is-the-kernels.md) a turn's identity is the
kernel's, [ADR-0411](../adr/0411-plugins-run-in-the-kernel-process-until-the-hub-opens-to-third-parties.md)
plugins run in the kernel process

## Whose turn and whose user

<a id="plg-66"></a>**PLG-66** — `kernelTurnIdentity()`, `AgentTurnIdentity`, the agent-turn opener and the
acting-agent identity are kernel code only, in no published package or service. A handler reached
through `ctx.tools.invoke` runs for the agent the grant decision ran it for, in the kernel's record and
the turn scope alike: a named agent runs as acting agent with its slug and no person; a call on the
plugin's own account (declared dependency, administrator grant, a named agent unknown or without slug) runs
outside every agent turn and acting scope with the identity fields removed (`runForNoAgent`); otherwise
the acting agent or agent turn. Grant and identity never name two agents. `NativeToolCallContext` is not
rebuilt there; the scope's identity fields are.
*Source: ADR 0409 items 1–2.*

<a id="plg-67"></a>**PLG-67** — `ctx.memory` and the plugin memory tool take the per-agent namespace from
`kernelTurnIdentity()`, never the scope; outside any agent it is the `default` tree (on the CLI runtime
too; older notes in `default` are not moved). `ctx.mcp` takes the agent and the MCP token identity
(`mcpUserKey`) from `kernelTurnIdentity()`; a scope may add `mcpUnattended` but never lift it, and no
scope the kernel rebuilds drops it. The `manage_routine` context (agent, `mcpUserKey`), the trigger tools
and `deliver_data` (agent) read `kernelTurnIdentity()` too, not the scope.
*Source: ADR 0409 item 3.*

<a id="plg-68"></a>**PLG-68** — A plugin names the user of a turn only for a channel it holds. For
`chatAgent@1`, including the `chatAgent` of a `channelResolver@1` answer, `userId` is kept only when the
caller's installed kind is `channel` and nothing it stated was dropped (its origin and channel identity
passed the origin check, or it states neither: an origin-less turn counts as its own channel's).
Otherwise the user is the kernel's: the agent turn's canonical user (`resolvedIdariaUserId`), else,
while its stream runs, the sender of the turn the kernel's dispatcher handed out (`handedTurn.ts`), else
none; a replaced or dropped user is a `[security-audit]` line. A plugin-stated turn
(`chatAgent@1`, `CoreApi.handleTurnStream`) runs in the caller's scope minus its identity fields
(`agentSlug`, `userId`, `resolvedIdariaUserId`, `accountUserId`, `mcpUserKey`); other fields pass.
`agentEnvelope@1` gives a system function the guarded `chatAgent@1` facade, so these rules apply there.
`fastLaneCall` is never taken from a plugin: its only producer is the kernel's fast-lane wrapper, and a
stated one is dropped with a `[security-audit]` line.
*Source: ADR 0409 items 4–5, 7.*

<a id="plg-69"></a>**PLG-69** — `CoreApi.handleTurnStream` refuses a turn stating the origin of a channel
type another plugin holds (`http` and `api` count as reserved), and a sender whose `userRef.kind` names
another channel's type; an API-key sender (`userRef` kind `custom`, id prefix `key:`) is accepted only
from `@idaria/channel-api`; refusals are `[security-audit]` lines. The raw services that act on a
caller-stated identity are closed: `mcp` is kernel-only (plugins use `ctx.mcp`), `consultation` is
bundled-only. Accepted by the owner: a channel plugin's origin-less `userId` is still read as the
canonical id of a turn without origin, until published channels state their origin; "channel plugin" is
the installed manifest's kind; the dataset viewer and the long-running task owner still read the turn
scope's identity; the rule binds the plugin API, not code that goes around it.
*Source: ADR 0409 items 6, risks; ADR 0302.*

## Kernel state and boot handles

<a id="plg-70"></a>**PLG-70** — Kernel turn state lives in module-private stores (`AsyncLocalStorage` or
module variables) under no global key; a module exports the functions that enter and read it, never the
store; the plugin egress guard's state included. The kernel loads `@idaria/orchestrator` once; a second
copy gets stores of its own whose entries no kernel reader sees, and a copy sharing the host's
`@idaria/usage-telemetry` throws on load; tests combining kernel modules import `dist/…`. The package has
no `exports` map. Brand symbols that mark an object (`agentSpeaker`, `agentEmitter`, `turnFailureCause`,
`perCallerService`, the agent-turn execution brand) stay under `Symbol.for`. Accepted: a second copy
fails closed silently.
*Source: ADR 0442 items 1–2, 10–11; ADR 0450.*

<a id="plg-71"></a>**PLG-71** — Every writer of state a kernel decision reads is a one-time boot handle:
the installer returns the writer once and throws on a second call, and no installer is in the package
index (which keeps readers such as `currentConsultation`, `isConsultationRunOf`, `currentEngineTurn`,
`currentToolCallContext`, `installedPrincipalGroups`, `getBlueprint`, `cliProfileDir`). `src/index.ts`
takes the kernel's handles at module load through `src/platform/bootHandles.ts`, before `main()` loads
any uploaded plugin; an earlier take fails the boot. A writer with several holders hands itself out
through `consumerHandles`: each holder takes its named slot once when its module loads (package holders
with the package index, kernel holders from the module path, statically imported by `src/index.ts`);
an unknown name or second take throws; every slotted writer has a `kernel` slot that `src/index.ts`
closes at load (`closeKernelSlots`) and tests take instead. A holder whose entry point repeats takes the
handle once at module level and calls the setter as often as needed; a holder never hands its setter on
(where its factory would, the factory is itself a handle). Still exported, because they write only what
any caller may or only restrict: `runInTurnScope`, `runGeneratorInTurnScope`, `runGeneratorInAgentTurn`,
`runWithKernelIdentity`, `runAsUnattendedWork`, `runForNoAgent`, `outsideAgentTurn`,
`runAsPluginInvokedHandler`, `runWithMcpAuthPromptMint`, and the running-turns list. Unattended work needs
no handle and nothing lifts the mark.
*Source: ADR 0442 items 6, 12, 14; ADR 0450.*

<a id="plg-72"></a>**PLG-72** — The kernel records the holders it built in a module-private `WeakSet`;
`isKernelBuilt(object)` is exported from its module, the marker is the one-time handle
`installKernelBuiltMark()`. The marker travels only through the kernel's wiring: as a dependency the
kernel passes to its own holders, or through the bundled-only service `kernelBuiltMark` for the bundled
agent runtime; a receiver keeps it in a module-private constant, closure or `#private` field. Every
writer of kernel turn state called by an object of an exported class or factory checks the mark in its
own module before writing; the agent and grants a holder was built with are fixed at build. An unmarked
holder is refused: `NotKernelBuiltError` (`code: 'holder_not_kernel_built'`) naming its kind, one
`[security-audit]` line (repeats folded per kind for an hour), nothing written; the classes stay
constructible for everything that writes no kernel state. A kernel-built holder reaches plugin code only
behind a facade. The call-audience and upload-ingest slots held by kernel modules are not yet checked.
*Source: ADR 0447 items 1–5.*

<a id="plg-73"></a>**PLG-73** — Kernel modules under `kernel/src` follow the same rule: the
access-scope answers (`installAccessScopeAnswers()`) and the plugin egress guard (whose installer returns
`{ apply, reset }`) are one-time handles. No production module exports a reset or replacement of state a
kernel decision reads (MCP grant policy, egress guard, access-scope answers, pending MCP input store,
model gateway); such a function is a member of the handle's writer. Resets of counters, log folds and
caches, injection seams of administrator actions and resets that only remove state stay exported; every
`reset…`, `…ForTests`, `__set…`, `__reset…` export is sorted into one class, and an unsorted one fails
`kernelStateBootHandles.test.ts`. That test reads which modules `src/index.ts` loads statically from the
emitted JavaScript with the compiler's import scanner and asserts the marker handle is taken and not
exported, every holder built without the marker is refused, the handles are taken at boot with installers
in no index, and `src/index.ts` hands the marker to each builder; the build runs before tests in CI.
*Source: ADR 0447 items 6–7, 10.*

<a id="plg-74"></a>**PLG-74** — Until the later step of ADR 0447 rule 5 lands, the subscription-CLI
backend and the fast lane read a turn's identity from the scope they were called in; after it, a marked
holder states identity only from kernel-written state. Accepted: all of this is control under ADR 0411,
not isolation (in-process code can patch the runtime or prototypes, import kernel module paths, or call
the restricting entries); a bundled module holding the marker is trusted; a mark does not catch an
error in what kernel code computed; a new kernel-built holder not handed the marker fails at its first
turn; code outside the image that constructs a holder itself stops working with a typed error.
*Source: ADR 0447 items 5, 11; ADR 0442.*

## Channel-turn attestation

<a id="plg-187"></a>**PLG-187** — Only kernel code attests that a starting turn answers a person in a channel (room and
channel user, `attestedChannelTurn.ts`, module-private store): the dispatcher for every turn it advances that has a room and a channel identity (a `custom` user id without `key:`
has none, so its turn is not attested), and the
`chatAgent@1` facade only for a turn a plugin of kind `channel` states for its own channel type and room. Every other
plugin-stated turn runs with the attestation cleared, also inside a real person turn. Upload facts
(`AgentTurnIdentity.uploadTurn`) are recorded only when the turn's input matches the attestation; without one
`turnUploads@1` reads nothing ([PLG-75](plugin-platform-io.md#plg-75)). A plugin-stated turn whose scope names no channel attests nothing.
*Source: ADR 0415; ADR 0409.*
Tested by: `test/turnUploadsAttestation.test.ts` › a channel plugin attests the turn it states for its own channel (chat and stream) · a plugin that is not the channel gets no attestation, also inside a real person turn · a channel plugin stating another channel's room attests nothing (S4) · the dispatcher helper attests every advance of the stream
