# 0446 — Plugin-facing services bind to the caller

## Status

Accepted

- **Date:** 2026-12-09
- **Deciders:** Owner (decision of 2026-12-09 on the responder, the retirement of the first
  major of `conductorAwaitResolver`, the Teams key prefix, `keyPrefix` and the kind gate)
- **Supersedes:** none. Extends [ADR-0408](0408-plugin-facing-kernel-services-are-contract-facades.md)
  (which fixes the members of a facade) by what a member acts on, and takes up the follow-up
  [ADR-0444](0444-kernel-services-without-a-plugin-contract-are-bundled-only.md) left open for
  the kernel services that plugins outside the image consume. Refines
  [ADR-0115](0115-binary-objects-in-an-optional-s3-compatible-store.md) for plugins: the
  kernel names a plugin's key prefix in the object store.

## Context and Problem Statement

ADR-0444 made a kernel service without a plugin contract bundled-only, and
[ADR-0445](0445-only-bundled-modules-provide-or-replace-a-kernel-service-name.md) reserved
`provide` and `replace` on the kernel's names. Both left out the kernel services that
published plugins consume: those need a contract and a facade first (ADR-0444, option C).
ADR-0408 says what such a service looks like to a plugin: a facade with exactly the members
of its SDK contract. It does not say on whose behalf a member acts.

The review of #2707 lists five kernel services that plugins of the sibling repositories
resolve:

| Service | Consumed by | Acts on |
|---|---|---|
| `tigrisStore` | `@idaria/channel-teams` | stored objects, by key |
| `conductorAwaitResolver` | `@idaria/channel-teams` | a pending human step of a workflow run, for a person |
| `channelDirectoryRegistry` | `@idaria/channel-teams`, `@idaria/channel-telegram`, `@idaria/channel-imessage`, and the bundled `@idaria/channel-api` | the key directory of a channel type |
| `uiRouteCatalog` | `@idaria/channel-teams` (reads `list`) | the UI routes every plugin registered |
| `canvasOutputRegistry` | `@idaria/ui-orchestrator` (reads `has`) | the tools whose manifests declare canvas output |

Each acts on something that belongs to one party: an object to the plugin that stored it, a
channel type to the plugin that holds it, an answer to the person who gave it, a catalogue
entry to the plugin that registered it. `TigrisStore` and `ConductorAwaitResolver` are
plugin-api contracts; for the other three the consumers carry a local shim of the members
they call.

Which rule decides what a kernel service binds to the calling plugin, and what are the
contracts of these five?

## Decision Drivers

- Who is calling is the kernel's knowledge (`ServiceCaller`, filled from the id the kernel
  activated the plugin under). An argument is a statement, not an identity (epic #470,
  [ADR-0302](0302-a-turn-origin-channel-type-is-checked-against-the-calling-plugin.md),
  [ADR-0409](0409-a-turns-identity-is-the-kernels.md)).
- The rule must answer for the next plugin-facing service, not only for these five.
- The SDK types and the run-time surface are the same thing (ADR-0408,
  [ADR-0049](0049-plugin-api-semver-snapshot-and-compat-core.md)).
- Published plugins keep working, without a release wherever their calls already stay inside
  what they own.
- One notion of "holds a channel type" (ADR-0302) and of "bundled"
  ([ADR-0393](0393-a-plugin-runs-a-tool-only-inside-a-grant.md)); no second one.
- A facade is a contract boundary, not isolation
  ([ADR-0411](0411-plugins-run-in-the-kernel-process-until-the-hub-opens-to-third-parties.md)).

## Considered Options

- **A — A caller-bound contract facade per service:** each service has an SDK contract; the
  kernel mints the facade per calling plugin and binds what a member acts on to that caller.
- **B — Bundled-only for the five** (the rule of ADR-0444).
- **C — Generic caller binding in the registry:** one wrapper scopes every service by the
  calling plugin's id.
- **D — A kind gate alone:** only channel plugins resolve the five; the contracts bind nothing
  beyond the kind.
- **E — Move the five behind `ctx` accessors** (`ctx.objects`, `ctx.channelDirectory`, …) and
  close the service names.

## Decision Outcome

Chosen option: **A**. It is the shape ADR-0408 and
[ADR-0044](0044-plugins-read-the-graph-through-bounded-services.md) already chose, it keeps the
service names published manifests declare, and what each service has to bind differs too much
for one wrapper (C) or one gate (D).

### The rule

1. **Contract and facade.** A kernel service that a plugin outside the image may resolve has
   a contract in the SDK (`@idaria/plugin-api`, or `@idaria/channel-sdk` for a channel
   contract) and reaches a plugin as a facade with exactly that contract (ADR-0408). A kernel
   service without one stays bundled-only (ADR-0444).
2. **Bound to the caller.** The facade is minted per calling plugin (`perCallerService`).
   Whatever a member acts on belongs to that caller, and the kernel names the owner itself:
   from `ServiceCaller` and from what the kernel records for that plugin (its key space, the
   channel types it holds, the entries it registered). An argument selects within what the
   caller owns; it never widens it.
3. **Reading the whole is a read-only contract.** Where a plugin has a use for what every
   plugin contributed, the contract has the read members only and answers with copies. A
   contribution is written through the surface that already binds the caller (`ctx.uiRoutes`,
   a manifest declaration).
4. **A kind gate where the facts are a kind's.** A service that acts on what only one kind of
   plugin can state is resolved only by that kind. The kind is the catalogue's
   (`plugin.kind`). A module whose catalogue origin is bundled (ADR-0393) passes the gate
   whatever its kind; an upload on a bundled id is judged as an upload. This is the gate the
   kernel already applies to the turn scope of `turnContext`
   (`middleware/src/platform/readOnlyTurnContext.ts`).
5. **Refusals.** Outside what the caller owns, a read answers as for something that does not
   exist. A write throws a typed refusal, except where the contract has an outcome for it
   (`conductorAwaitResolver`: `already_resolved`) or where removing nothing is the answer
   (`unregister`). A refused write is a `[security-audit]` log line that names the plugin, as
   in ADR-0409.
6. **Who keeps the kernel object.** The kernel's own reads (`KERNEL_SERVICE_CALLER`) do. A
   bundled module gets the same facade as every other plugin, unless a record names it
   (below: the agent runtime for `tigrisStore`).
7. **Kept by a test.** Each service joins `middleware/test/pluginServiceFacades.test.ts`:
   exactly the contract's members, no kernel object reachable, and one case per member that a
   call outside the caller's own is refused.

### The five contracts

- **`tigrisStore@1`** (contract `TigrisStore`, plugin-api: `exists`, `put`, `getStream`, and
  `delete` where the store has it; new, optional and read-only: `keyPrefix`).
  - Every plugin has one key space: a key prefix the kernel derives from the plugin's id,
    under a root of its own (`plugins/<encoded plugin id>/`). No key space is a prefix of
    another or of a prefix the kernel writes under. The facade states it as `keyPrefix`.
  - Keys stay complete keys, as a plugin stores them in its rows and states them on a turn
    ([ADR-0178](0178-attachments-come-only-from-channel-adapters-and-bind-at-upload.md)). The
    facade serves a key only inside the caller's key space. Outside it, `exists` answers
    `false`, `getStream` fails as for a missing object (`isNotFound`), `put` and `delete` are
    refused.
  - The key space of `@idaria/channel-teams` is its attachment prefix followed by `/`: the
    plugin's setup field `teams_attachment_key_prefix`, else `TEAMS_ATTACHMENT_KEY_PREFIX`,
    default `teams-attachments`. The kernel reads it from the instance's configuration, not
    from a call. A configured prefix that equals or overlaps another key space is not a key
    space. The deletion of
    [ADR-0425](0425-plugin-data-outlives-the-uninstall-deleting-it-is-a-separate-audited-action.md)
    reads the prefix from the same source.
  - A plugin reads a file another producer stored through the kernel paths that check the
    conversation: `turnUploads@1`
    ([ADR-0415](0415-a-plugin-tool-reads-the-bound-uploads-of-its-turn-through-a-kernel-service.md))
    and the signed links of generated files
    ([ADR-0137](0137-generated-files-are-content-addressed-behind-signed-urls.md)).
  - The agent runtime (`@idaria/orchestrator`), when its catalogue origin is bundled
    (ADR-0393), reads the bound attachments of a conversation for the kernel (ADR-0178) and
    keeps the store without a key space.
- **`conductorAwaitResolver`** (plugin-api; channel plugins only, rule 4). A channel plugin
  reports a person's answer to a pending human step
  ([ADR-0130](0130-conductor-human-steps-awaits-roles-and-approval.md)).
  - The facade answers only for an await whose channel type the caller holds (the notion of
    ADR-0302, as `routinesIntegration@1` binds a routine's card button to the channel that
    holds it). Any other await reads as one that is no longer pending (`already_resolved`).
  - **`conductorAwaitResolver@2`**, a new contract next to the first. The plugin states who
    answered as the channel user of its own channel (`ChannelUserRef`), the way it states the
    sender of a turn (ADR-0302, rule 4 of ADR-0409). The kernel reads `kind` and `id` of the
    reference only; a `kind` that names a channel type names the await's. The responder is
    the user principal ([ADR-0110](0110-principal-is-a-typed-user-or-role.md)) of the person
    the kernel resolves for that channel user: the directory person
    ([ADR-0300](0300-entra-directory-people-anchor-channel-identities-and-per-person-tokens.md))
    or the linked account
    ([ADR-0280](0280-channel-account-link-is-an-operator-offer-redeemed-by-the-channel.md)),
    canonicalised as a holder is. A channel user the kernel cannot resolve is `not_a_holder`.
    The holder check, the quorum and the outcomes (`ConductorAwaitOutcome`) are unchanged.
  - **`conductorAwaitResolver@1`** is retired with the kernel release that brings `@2`;
    there is no transition in which both majors answer. The kernel no longer registers the
    first major, and a read of it answers `undefined`, which the consumer treats as "no
    Conductor". The name stays the kernel's through `@2` (ADR-0445);
    `RETIRED_KERNEL_SERVICE_NAMES` is for names without a live major and is not used.
- **`channelDirectoryRegistry@1`** (new contract in channel-sdk, next to
  `ChannelKeyDirectory`: `register(directory)`, `unregister(channelType)`; channel plugins
  only, rule 4). The facade binds the channel type to the caller.
  - `register` takes a directory only for a channel type the caller holds. "Holds" is the
    notion of ADR-0302: what the plugin claimed, else what its manifest derives; a type
    nobody holds yet is claimed by the call, as `routinesIntegration@1` does for a channel
    that registers a sender. `originPluginId` is the caller's kernel-known id.
  - `unregister` removes the caller's own entry. For a type without an entry of the caller it
    is a no-op; it never removes another plugin's entry.
  - The kernel drops a plugin's entries when it deactivates.
  - The aggregate (`listAll`, `types`, `size`) is not in the contract; the operator routes
    read it as the kernel.
- **`uiRouteCatalog@1`** (new contract in plugin-api: `list()`, answering copies of
  `UiRouteDescriptor`). Read-only (rule 3). A plugin registers and removes its own routes and
  navigation entries through `ctx.uiRoutes`, which binds the plugin id. The navigation
  entries are not in the contract; `GET /api/v1/ui/navigation` serves them.
- **`canvasOutputRegistry@1`** (new contract in plugin-api: `CanvasOutputLookup` with `has`).
  Read-only (rule 3). The entries come from manifests (`canvas_output: true` on a
  capability), which the kernel reads when a plugin activates and deactivates.

### Migration

- **SDK.** A minor bump of `@idaria/plugin-api` (the `uiRouteCatalog` and
  `canvasOutputRegistry` contracts, the `@2` contract of `conductorAwaitResolver`, `keyPrefix`
  on `TigrisStore`, the typed refusal) and a minor bump of `@idaria/channel-sdk` (the
  `channelDirectoryRegistry` contract). Nothing is removed
  from either package; the type `ConductorAwaitResolver` stays exported and is marked
  deprecated. Releases follow
  [ADR-0405](0405-sdk-packages-are-published-to-npm-plugins-run-against-the-hosts-copy.md).
- **Service keys.** `tigrisStore`, `channelDirectoryRegistry`, `uiRouteCatalog` and
  `canvasOutputRegistry` keep their key and their members as published plugins call them.
  The second major of `conductorAwaitResolver` is asked for by its versioned key
  (`conductorAwaitResolver@2`, #2090) and declared under `optional_requires`.
- **Published plugins, without a release.** `@idaria/channel-teams` writes and reads only
  keys under its attachment prefix, registers and removes the directory of `teams` and reads
  `list()`. `@idaria/channel-telegram` and `@idaria/channel-imessage` register and remove the
  directory of their own type. `@idaria/ui-orchestrator` reads `has`. The bundled
  `@idaria/channel-api` registers the directory of its own type through the same facade.
- **One package for the await contract.** The kernel release that brings `@2` retires the
  first major. The version of `@idaria/channel-teams` that answers through `@2` is prepared
  with it and is published and installed directly after that kernel release; the two ship as
  one package.
- **Follow-up releases.** The four plugins replace their local shims with the SDK contracts.
  A release that imports a new contract raises the lower bound of its `@idaria/plugin-api`
  peer range (ADR-0405).
- **Order.** SDK and kernel release, then at once the release of `@idaria/channel-teams`
  against `@2`, then the other plugin releases.

### Consequences

- 🟢 **Good:** What a plugin-facing kernel service acts on is decided by who calls it, with
  one rule for the five and for every later one.
- 🟢 **Good:** The five services have SDK contracts; the local shims in four repositories can
  go.
- 🟢 **Good:** Attachments, channel directories, the Teams hub and the canvas tools of the
  published plugins keep working without a release (audit 2026-12-09 of the sibling
  repositories at their `main`, see Migration).
- 🔴 **Bad:** Five facades and their tests are more code to keep, and a contract member
  appears to plugins only once the facade maps it (as in ADR-0408).
- 🔴 **Bad:** A plugin's key layout is the kernel's to fix; a plugin that needs another
  layout needs a new record. The objects of `@idaria/channel-teams` are inside its key space.
- 🔴 **Bad:** With `@2`, an answer in a chat needs a person the kernel can resolve (the
  directory of ADR-0300 or a link of ADR-0280). Where it cannot, the answer is given in the
  admin UI.
- 🔴 **Bad (accepted residual risk):** An installation of `@idaria/channel-teams` that is not
  updated with the kernel has no approval in the chat until the plugin is updated; the
  approval card answers that the Conductor is not available, and the answer is given in the
  admin UI. Kernel and plugin are released as one package to keep that time short.
- 🔴 **Bad (accepted residual risk):** Which person of its own channel answered an await is
  the channel plugin's statement, trusted as far as ADR-0302 and ADR-0409 trust a channel for
  the sender of a turn. A facade remains a contract boundary, not isolation (ADR-0411).
- ⚪ **Neutral:** Further kernel services that plugins consume are reviewed against this rule
  in #2707; the default of ADR-0444's option C follows once they are covered.

## Pros and Cons of the Options

### A — A caller-bound contract facade per service

- 🟢 Fails closed per member and per owner; the precedents are `generatedObjects@1` (bound to
  the producer), `conductorEphemeralRuns` (bound to the owning agent), `routinesIntegration@1`
  (bound to the channel type the calling channel plugin holds) and the origin check of
  ADR-0302.
- 🟢 Keeps the service names and members published plugins use.
- 🔴 One facade and one binding per service to write and to keep.

### B — Bundled-only for the five

- 🟢 One line per name, no new contract.
- 🔴 Takes attachments, in-chat approvals, the Teams hub and the channel listing away from
  four published plugins, and the manifest-declared canvas tools from the canvas helper.

### C — Generic caller binding in the registry

- 🟢 One mechanism, nothing to write per service.
- 🔴 A wrapper cannot know what to bind: a key prefix, a channel type, a person and a
  read-only view are four different things. It would scope by plugin id where the owner is a
  channel type, and pass through whatever it does not understand.

### D — A kind gate alone

- 🟢 Small; the catalogue already knows the kind.
- 🔴 Says which kind of plugin may call, not whose object, channel type or person a call
  names. `@idaria/ui-orchestrator` is not a channel.

### E — Move the five behind `ctx` accessors

- 🟢 The shape of `ctx.tools`, `ctx.mcp` and `ctx.uiRoutes`: the plugin id is bound by
  construction.
- 🔴 A new plugin-api surface for each service, and every consumer needs a release before the
  service names can close; until then both paths exist.
- ⚪ Stays open for a later record per service; a facade under the same name does not prevent
  it.

## More Information

- [ADR-0408](0408-plugin-facing-kernel-services-are-contract-facades.md) (facades),
  [ADR-0444](0444-kernel-services-without-a-plugin-contract-are-bundled-only.md) and
  [ADR-0445](0445-only-bundled-modules-provide-or-replace-a-kernel-service-name.md) (the
  names without a contract; `provide` and `replace`),
  [ADR-0053](0053-service-access-by-declaration-one-provider-per-capability.md) (the
  declaration gate, unchanged),
  [ADR-0409](0409-a-turns-identity-is-the-kernels.md) (a plugin names a person only for a
  channel it holds),
  [ADR-0115](0115-binary-objects-in-an-optional-s3-compatible-store.md) (the object store).
- Code the implementation builds on: `perCallerService` and `ServiceCaller`
  (`middleware/packages/plugin-api/src/pluginContext.ts`); the facades in
  `middleware/src/channels/pluginServiceFacades.ts` and `generatedObjectsFacade`
  (`middleware/src/services/generatedObjects.ts`); `createOriginTypeCheck`
  (`middleware/src/channels/turnOriginGuard.ts`) and `claimChannelType`
  (`middleware/src/channels/channelRegistry.ts`) for the channel types a plugin holds;
  `versionedServiceRef` (`middleware/src/platform/pluginServiceGrants.ts`) for a second major;
  `CHANNEL_TYPE_BY_USER_KIND` (`turnOriginGuard.ts`) for the channel type a user kind names.
- Where the services live: `middleware/src/platform/attachmentStore.ts` and
  `middleware/packages/plugin-api/src/objectStore.ts`;
  `middleware/packages/plugin-api/src/conductorApproval.ts`;
  `middleware/src/channels/channelDirectoryRegistry.ts`;
  `middleware/src/platform/uiRouteCatalog.ts`; `middleware/src/platform/canvasOutputRegistry.ts`.
- Issue #2707.
