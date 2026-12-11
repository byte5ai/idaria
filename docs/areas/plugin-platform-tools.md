# Plugin platform — rules (tool invocation, kernel services, activation leases, turn context)

<!-- Part 4 of the plugin-platform spec; see plugin-platform.md for the list of parts. -->

**Code:** `middleware/src/platform/toolInvokeGate.ts`, `…/toolInvokeGrant.ts`,
`…/pluginKernelCapabilityGrants.ts`, `…/pluginServiceGrants.ts`, `…/kernelServiceNames.ts`,
`…/turnContextService.ts`, `middleware/src/channels/pluginServiceFacades.ts`,
`middleware/src/plugins/activationLease.ts`, `middleware/src/plugins/toolPluginRuntime.ts`,
`middleware/src/channels/channelRegistry.ts`, `middleware/packages/plugin-api/src/turnContext.ts`
**Decisions:** [ADR-0393](../adr/0393-a-plugin-runs-a-tool-only-inside-a-grant.md) a plugin runs a tool
only inside a grant, [ADR-0411](../adr/0411-plugins-run-in-the-kernel-process-until-the-hub-opens-to-third-parties.md)
plugins run in the kernel process

## `ctx.tools.invoke`

<a id="plg-54"></a>**PLG-54** — A plugin's own tool always runs through `ctx.tools.invoke`. Kernel tools
bound to one agent's own loop never run there, whoever asks and whatever grant
(`KERNEL_NATIVE_TOOL_NAMES`: `ask_user_choice`, `suggest_follow_ups`, `get_chat_participants`,
`find_free_slots`, `book_meeting`, `query_knowledge_graph`; reason `bound_to_the_agents_own_loop`).
Order of refusals: the naming check (PLG-55); `memory` only in the caller's own scope and only with
`permissions.memory` (#909); a `modelDispatchOnly` tool never (#2319); a `conductor_only` tool
([PLG-86](plugin-platform-io.md#plg-86)); then the grant; then the access-scope egress check.
Which agent a call runs for: a named agent, else the acting agent, else the agent turn, else none; a gate
the kernel did not build acts for no agent. For an agent, that agent's grant alone decides
([AGT-132](agent-model-access.md#agt-132)). With no agent, no kernel tool runs, the base set's tools included
(`kernel_tool_needs_an_agent`), except under an administrator's grant (PLG-56); another plugin's tool runs only
when the caller lists its plugin in `depends_on`, directly or transitively (`plugin_not_a_dependency`);
no plugin kind is exempt (a system function plugin naming no agent: `system_module_names_no_agent`, one log line
per activation, no transition). A refusal is a kernel-local `ToolInvokePermissionError` naming the
calling plugin, the tool and the rule, and never reaches the handler.
*Source: ADR 0393 items 1–2, 4–6, T2; ADR 0423; ADR 0424; ADR 0447.*

<a id="plg-55"></a>**PLG-55** — Only a plugin whose installed catalogue entry says `kind: system-module`
may name an agent (the removed kind `extension` does not count,
[PLG-125](plugin-platform.md#plg-125)): `ctx.tools.invoke(name, input, { agentId })`
(`ToolInvokeOptions`, plugin-api 1.118.0) with the `agents.id` from `AgentEnvelope.agentId`. The kind
is read when the context is built, never from the call; any other plugin passing `agentId` is refused on
every call before any tool is looked at (`naming_an_agent_not_allowed`). The kernel serves the call only
for an enabled registry agent (`named_agent_unavailable` otherwise). A system function plugin enters only on the
administrator's confirmation (`install.system_module_confirmation_required`, update reason
`becomes_system_module`). `agentToolInvoker@1` is retired: no plugin may publish it and `get` answers
`undefined`. The rule binds the plugin API, not code that bypasses it. Accepted by the owner: a system
function plugin chooses the agent it names (bounded by that agent's grants); `depends_on` is the plugin's own
declaration and an update may add to it without confirmation; a refusal reveals that a tool exists and
whether the agent holds it.
*Source: ADR 0393 items 3, N1; ADR 0458.*

<a id="plg-56"></a>**PLG-56** — A plugin runs a kernel capability without an agent only on an administrator's
grant. It declares `permissions.kernel_capabilities` with grant ids (`kernel:<capability>`); the loader
keeps valid entries (at most 32) in `permissions_summary.kernel_capabilities` and drops others with a
warning. Grantable is the hand-kept `AGENTLESS_GRANTABLE_KERNEL_CAPABILITIES`, today only `sandbox`
(`execute`); a capability joins only by a change that gives it an owner for the agentless call; a new
capability is never grantable by default. The gate reads the grant at exactly one point (a call for no
agent, for a kernel tool of a capability the caller holds a grant for), on every such call
(`readKernelCapabilityGrant`, 2,000 ms, fail closed), so a grant or revoke counts from the next call.
Agent-bound and `modelDispatchOnly` tools are refused before; the base set's tools are no capabilities. Plugin
code inside the turn of an agent that does not hold the plugin acts on its own account. Bundled modules
are not exempt; `onMigrate` runs without the grant.
*Source: ADR 0407.*

<a id="plg-57"></a>**PLG-57** — Consent is `GET|PUT /api/v1/admin/runtime/installed/:id/grants`: the view
carries `declared.kernel_capabilities`, `granted.kernel_capabilities` and
`orphaned_kernel_capabilities`, and `missing[]` lists `{ kind: 'kernel_capability', capability }`
(the install job's `activation_state.missing` uses the same derivation). `PUT { kernel_capabilities }` is
the complete set: an absent key leaves it alone, a left-out entry is revoked in one statement that fails
loudly, an undeclared id is `400 runtime.kernel_capability_not_declared`, no database is `503
runtime.kernel_capabilities_unavailable`; the granter comes from the session. Rows live in
`plugin_kernel_capability_grants` with `granted_by` and `granted_at`; each change writes
`plugin.grants_change`. A missing grant does not fail the activation; the capability is refused when
used. A grant survives a version change only for a capability both versions declare (deleted before the
swap; a failed delete is `409 package.grant_cleanup_failed`); activation repeats the clean-up; an update
that declares a new capability needs confirmation (reason `adds_kernel_capabilities`) and grants nothing.
Uninstall deletes the grants and lists them in the audit; a fresh install deletes stale grants first. Any
future automatic update path must use the same ingest and grant reading.
*Source: ADR 0407.*

<a id="plg-58"></a>**PLG-58** — A plugin granted `kernel:sandbox` runs `execute` in a sandbox of its own:
the kernel states the scope `plugin:<plugin id>`, which the plugin cannot choose; the prefix `plugin:` is
reserved (`execute`, `publish`, `publish_rollback` refuse a turn scope under it, `reserved_scope`); a
call of these tools outside any turn is refused unless the kernel states the scope (`no_turn`). The
sandbox's command rules and `sandbox_execute_enabled` apply. The container is torn down (best effort,
logged) on uninstall, on a fresh install under the same id, and whenever the grant ends; one that cannot
be removed stays listed in `/admin/sandboxes`. Accepted: once granted, the plugin decides when and with
which input it runs the capability, and the sandbox profile's network reach is wider than the plugin's
own.
*Source: ADR 0407.*

## Kernel service names and facades

<a id="plg-59"></a>**PLG-59** — A kernel service without a plugin-api contract
is bundled-only (`BUNDLED_ONLY_SERVICE_NAMES`): only a module the image ships may resolve, replace or
publish it, whatever a manifest declares, also while the name is free; `get`, `getOptional` and
`replace` answer as undeclared (`ServiceNotDeclaredError`) and `provide` refuses. The set holds
`nativeToolRegistry`, `orchestratorRegistry`, `consultation`, `discretion`, `configStore`,
`agentIdentityStore`, `agentTeamsIdentityStore`, `agentTeamsInstallStore`, `teamsDelegatedTokenStore`,
`teamsDelegatedSignInService`, `teamsProvisioningJobRunner`, `teamsProvisioningEventStore`,
`teamsAppPackageAssetLoader`, `installedPluginConfigReader`, `audienceGrants`, `attachmentBindings`,
`conductorChannelBindings`, `conductorEventRouter`, `turnHookRegistry`, `eventCatalogRegistry`,
`llmProviderCatalog`, `humanNames`, `turnReceiptStore`, `kernelBuiltMark`. A new such service joins
before it is registered; one a plugin needs gets a contract and a facade or a bounded form, never by
leaving the set. "Bundled" is the catalogue origin: the kernel found the package in its image's store,
asserted only in the catalogue wiring; a manifest cannot claim it; an upload on a bundled id reads as
installed; an unknown plugin gets nothing. Accepted: nothing fails when a new service is registered
without an entry; the set covers the services the audit found, and further kernel services were left to a
follow-up review against this rule (#2707, see [PLG-60](#plg-60)).
*Source: ADR 0393; ADR 0444.*

<a id="plg-60"></a>**PLG-60** — `KERNEL_PUBLISHED_SERVICE_NAMES` lists every name the kernel registers
with `provide`, and the prefix family `subAgent:<agentId>` counts the same; a plugin that is not bundled
may neither `provide` nor `replace` such a name. `kernelServiceNames.test.ts` parses every `.provide(…)`
in `middleware/src/`, resolves each name (string literal or exported constant), and fails on a missing,
stale or unresolvable name; exemptions are listed with a reason. Known deviation: see [#2800](https://github.com/byte5ai/idaria/issues/2800).
`provide` and `replace` judge a versioned key by its capability name, and `replace` must name the
declared major. Reading is unchanged (grant gate and facades).
*Source: ADR 0445.*

<a id="plg-61"></a>**PLG-61** — A kernel service handed to a plugin is a facade with exactly the members
of its SDK contract, directly, through `perCallerService` or through a `decorateOnProvide` wrapper; never
a `Proxy`, never the kernel object (the kernel's own reads keep it). `chatAgent@1` gives `{ agent }` with
`chat`, `chatStream`, `holdsContentUntilVerdict`, and `offeredToolNames` / `offeredToolDefinitions`
where present; every turn input passes the origin check first; definitions are copies whose `invoke`
repeats the model turn's checks (still this agent's tool, offered, plugin ready and granted).
`channelResolver@1` gives `resolve` (and `resolveAgent`); arguments are read once into plain values and
answers carry only `ChannelResolveResult` fields (an unknown decision becomes `reject`). A turn a plugin
states is copied into plain data before any check, identity fields (`origin`, `channelIdentity`,
`userRef`) cloned. No plugin may `replace` a decorated name (`chatAgent`, `channelResolver`,
`processMemory`, `bulkPromotion`), and only `@idaria/orchestrator` may `provide` `chatAgent` and
`channelResolver`. A member the kernel adds stays invisible until the contract names it.
`pluginServiceFacades.test.ts` checks exact members, no reachable kernel object, inert writes and no
`Proxy`. Accepted: a facade is a contract boundary, not isolation.
*Source: ADR 0408.*

## Activation leases

<a id="plg-62"></a>**PLG-62** — Each activation gets its own lease (generation
grows; at most one current lease per plugin). Once it is revoked, every registering call of that
activation (`ctx.services.provide`/`replace`, `ctx.tools.register`/`registerHandler`,
`ctx.routes.register`, `ctx.jobs.register`, `ctx.notifications.registerChannel`,
`ctx.uiRoutes.register`/`registerNav`, `ctx.status.report`) throws `ActivationRevokedError` (`code:
'activation_revoked'`) and registers nothing; `ctx.status.clear` becomes a no-op; its dispose handles
become no-ops, and registries remove only the entry a handle was issued for. Reads and actions are not
refused. A lease is revoked on a failed activation before its rollback, on a timeout, and on deactivation
after `close()`; then the runtime releases by plugin id once more, each step in its own `try`, logged by
name.
*Source: ADR 0448.*

<a id="plg-63"></a>**PLG-63** — Budgets: `activate()` 10 s (tool) or 30 s (channel), `close()` and closing
a plugin's own pool 5 s, a plugin's database setup and migrations 60 s; a timed-out activation fails with
rollback; a timed-out close is logged and the deactivation goes on. A handle a timed-out activation
returns late is closed only when no newer activation runs; otherwise left open and logged. One lifecycle
call per id at a time: a second `activate()` or `deactivate()` joins the running one; `deactivate()` waits
for a running activation, `activate()` for a running deactivation; a deactivation revokes only the lease
it found. An uninstall wins over a restart: from its start until the entry is gone the plugin is marked,
`mayActivate` is false for it and for one not installed (`ActivationNotAllowedError`, `code:
'activation_not_allowed'`), a running activation is taken down, a failed uninstall lifts the mark, and a
second uninstall joins the first. Known deviation: see [#2802](https://github.com/byte5ai/idaria/issues/2802). Accepted: a revoked activation's
actions still run as the plugin, and services are bound to the plugin id, not the activation; a timed-out
`selfExtend.apply` stays live; a timed-out `close()` may meet the next activation on shared state; the
lease guards honest code only.
*Source: ADR 0448; ADR 0046.*

## Turn context

<a id="plg-64"></a>**PLG-64** — `turnContext@1` (`TurnContextService`, plugin-api 1.128.0, declared under
`optional_requires`) has `turnId()`, `isUnattended()` and `toolCall(): { agentSlug, channelType?,
conversationId?, callerPrincipalId? }`; no member selects a turn, opens or changes a scope, or writes.
`turnId()` and `toolCall()` answer for the agent turn the calling code runs in, from the kernel's record,
while it is open, and `undefined` outside every agent turn, after it ended (also for work started in
it), on a plugin's own account, where kernel code acts for another agent, for an acting agent without a
turn, and in every handler started through `ctx.tools.invoke` (a turn started inside answers for
itself). A placeholder id (`http-chat-<scope>`, an empty outer id) is never answered; `toolCall()`
answers exactly where `turnId()` does. The caller principal is in chat form; a CLI agent without a
slug reads `default`. `isUnattended()` reads only the kernel's record: true when the turn's identity
carries the mark or unattended work runs, so also outside a turn; the mark only restricts; a reader that
decides by a turn asks `turnId()` first. Plugins get frozen closures and frozen copies; the name is
decorated with no provider. Known deviation: see [#2801](https://github.com/byte5ai/idaria/issues/2801). Accepted: fewer places have a turn id
than a scope (fast lane, invoked handlers, after the end), so a reader needing one refuses.
*Source: ADR 0427 rules 1, 3–6; ADR 0442 rules 4–7.*

<a id="plg-65"></a>**PLG-65** — The object a plugin resolves for `turnContext` also carries, for one step,
the turn scope accessor's members (`current`, `currentTurnId`, `run`, …) beside the contract, never
shadowing it, for channel plugins and bundled modules; any other plugin gets a read-only view without
`run*` or `enter`, whose `current()` returns a frozen copy without discretion state. Readers still to
move off the bridge: `idaria-integration-odoo`, `@idaria/knowledge-graph-*`, `@idaria/diagrams`,
`@idaria/orchestrator-extras`, `@idaria/transcription-adapter-openai`; after that the service is the
facade alone. Accepted: while the bridge exists, a channel or bundled plugin can open turn scopes and
`current()` hands out the live scope.
*Source: ADR 0427 rule 7; ADR 0446 rule 4.*

## Workflow action results

<a id="plg-123"></a>**PLG-123** — The workflow action result types are the kernel's, in `@idaria/plugin-api`
(`WorkflowActionResult`, `WorkflowResultItem`, `WorkflowResultMessage`, `WORKFLOW_ITEM_STATUSES`,
`WORKFLOW_ACTION_RESULT_KIND`); the rules are [CON-18](conductor-results.md#con-18). A plugin states `person.email` wherever
it knows it, and its own store is the source of `history` and of repeat-safety. The label locale map is plugin-api
1.132.0, additive; a plugin raises its compat to 1.132.0 when it sends a map.
*Source: ADR 0417; ADR 0434.*

<a id="plg-124"></a>**PLG-124** — A plugin route under a granted public prefix must not trust loopback peers (`req.ip`,
`127.0.0.1`): the kernel's in-process attachment reads arrive from loopback ([CHN-16](channels-turns.md#chn-16)). Integration
and tool plugins are asked (boilerplate guides) to report failures in structured results as a stable `code` and a fixed
sentence of their own, never `err.message` or a foreign body, the original to `ctx.log`; for channel plugins this is the
contract of [CHN-19](channels-providers.md#chn-19). The `channelResolver@1` answer also passes `uploadIngest`.
*Source: ADR 0222; ADR 0406; ADR 0433.*
