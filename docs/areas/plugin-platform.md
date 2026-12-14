# Plugin platform — rules (packages, capabilities, lifecycle)

<!-- Part 1 of the plugin-platform spec. Parts: plugin-platform.md (packages, capabilities,
kinds, lifecycle, ingest, plugin sources, setup fields), plugin-platform-services.md (services,
blueprint plugins, graph services, plugin-api versioning, boilerplate), plugin-platform-access.md
(database, HTTP routes, network, trust), plugin-platform-tools.md (tool invocation, kernel
capabilities, bundled-only names, activation leases, turn context), plugin-platform-identity.md
(a turn's identity), plugin-platform-io.md (uploads, sends, conductor-only tools),
plugin-platform-scopes.md (access scopes, MCP dependencies, caller-bound services),
plugin-platform-data.md (plugin data after uninstall), plugin-platform-purge.md (the user purge
reaches plugin data). Rule ids are unique across
the parts. -->

**Code:** `kernel/src/plugins`, `kernel/src/platform` (service grants, plugin context,
egress guard), `kernel/packages/plugin-api`, `kernel/src/api/admin-v1.ts`
**Decisions:** [ADR-0001](../adr/0001-plugin-distribution-via-signed-zip.md) plugin distribution as
SHA-256-pinned ZIPs, [ADR-0003](../adr/0003-capability-based-multi-provider-middleware.md)
capability-based kernel, [ADR-0014](../adr/0014-plugins-are-only-the-delivery-form.md) plugins
are only the delivery form, [ADR-0017](../adr/0017-model-gateway-and-execution-contexts.md)
model gateway, execution contexts and the plugin sandbox,
[ADR-0458](../adr/0458-the-plugin-kind-extension-is-gone.md) the plugin kind `extension` is removed,
[ADR-0459](../adr/0459-the-plugin-kind-system-module-is-system-function.md) the kind `system-function`,
[ADR-0466](../adr/0466-an-agents-fixed-form-is-its-blueprint-in-code-schema-and-manifest.md) blueprint in code, [ADR-0467](../adr/0467-the-code-says-moderator-and-moderation.md) moderator and moderation in code, [ADR-0470](../adr/0470-an-agents-account-on-a-channel-is-its-bot-in-code.md) bot in code, [ADR-0475](../adr/0475-the-fast-lane-is-spelled-fast-lane-in-code-its-plugin-keeps-its-id.md) fast lane in code, [ADR-0476](../adr/0476-the-person-who-runs-an-instance-is-the-admin-in-code.md) admin in code, [ADR-0477](../adr/0477-where-people-and-agents-talk-is-a-chat-in-code-and-schema.md) chat in code

## Packages and plugin sources

<a id="plg-1"></a>**PLG-1** — A plugin ships as a self-contained ZIP with its dependencies vendored;
install is one download plus unpack, with no dependency resolution at install time. A plugin source is
"dumb": it serves bytes and an index; verification and unpack live in the kernel. A download is
accepted only when its SHA-256 matches the index (`plugin_source.sha256_mismatch`); index entries without a
64-hex `sha256` are dropped. "Signed" means pinned by SHA-256: there is no publisher signature and no
trust root, and the catalog reports `signed: false` for every plugin. The manifest, not
`package.json`, is the canonical id, version, licence and author. A version is immutable
(`package.duplicate_version`).
*Source: ADR 0001.*

<a id="plg-2"></a>**PLG-2** — Plugin sources are runtime config (`PluginSourceConfigStore`): name and URL in the
platform settings (`plugin_source.list`), bearer tokens in the vault under owner `__registries__`, listed
only as `has_token`. URLs must be `http:` or `https:` (`400 source_config.invalid_url`); a duplicate
name is `409 source_config.duplicate`. The list is seeded once on first boot from `PLUGIN_SOURCES` (if
set; `[]` = none), else `idaria-public` → `https://registry.idaria.ai`; afterwards the variable is not
read and an emptied list stays empty; a seed where every entry failed is not written, so the next boot
retries. `hub.idaria.ai` stays a valid URL: the website forwards `/registry/*` to the Hub service, which
(`HUB_ALIAS_URLS`) lists `registry.url` and every `download_url` on the hub host, so an older instance's host pin
matches without a redirect; no migration rewrites stored lists. Without a database
the list is in memory.
*Source: ADR 0051; ADR 0365.*

<a id="plg-3"></a>**PLG-3** — `listAll` fetches all plugin sources in parallel; on an id collision the
earlier source in the configured order wins and the other entry is dropped with a log line. A
failure is data: the result carries `plugins`, `errors` and one `sources` status per source. The
index fetch has one deadline for headers and body, 5 s by default, at most 8 s; a good index is
reused for 5 minutes, a failure for 1 minute; concurrent callers share one fetch; a changed list
clears the cache. An index is at most 5 MiB; entries of a kind not in `PLUGIN_KINDS` are dropped.
Downloads come only from the source's own host and port (`plugin_source.host_mismatch`; the scheme is not
compared, and the bearer token is sent on `http:` too), refuse redirects, are capped at 50 MiB and
120 s, and enter the same ingest pipeline as an upload.
*Source: ADR 0051; ADR 0001.*

<a id="plg-4"></a>**PLG-4** — Accepted by the maintainers: integrity rests on the index SHA-256 and the
transport, without publisher signature, and the host pin ignores the scheme; authors must vendor
dependencies; the order of plugin sources is a trust decision (an earlier one can shadow an id, logged,
not shown); an index may be up to 5 minutes stale; two public source URLs serve one catalog, and
`hub.idaria.ai` depends on the website forwarding correctly.
*Source: ADR 0001; ADR 0051; ADR 0365.*

## Capabilities and services

<a id="plg-5"></a>**PLG-5** — Every shared service (model, embeddings, graph store, renderers, document
tools, …) is a named capability with a typed interface; providers register under the name and
consumers resolve by name at run time. The kernel boots with no mandatory provider; an instance is
assembled from plugins. Capability interfaces are a public contract: changing one breaks every
provider. At most one active provider per capability: a second `provide` of a live name throws. At
boot the provider with the older `installed_at` wins and the younger plugin is dropped whole and
recorded `errored` with `provider_conflict` (equal or missing dates: the first eligible id); install
time throws (`409 install.capability_already_provided`). A consumer whose `requires` has no provider
is dropped the same way, cascading; install answers `409 install.missing_capability` with
`available_providers`. Decoration is the one sanctioned stacking: `replace` wraps the current provider
and restores it on dispose (LIFO). Several model providers coexist only through the model catalog.
*Source: ADR 0003; ADR 0053.*

<a id="plg-6"></a>**PLG-6** — The manifest declaration is the grant for `ctx.services.get`, decided by
the service grant gate built in `createPluginContext`: `requires: ["name@^1"]` grants `get` and
`getOptional` and is an activation prerequisite; `optional_requires` grants both and creates no
prerequisite or ordering edge; `provides` alone grants `get` only while the plugin holds a live
registration of that name (else `provides-not-registered`). Anything else throws
`ServiceNotDeclaredError` naming the capability and the manifest field that would grant it. `replace`
is gated like `get`; `provide` is not gated except for kernel-published, bundled-only and retired
names. `has(name)` is ungated. The registry itself enforces nothing; the kernel resolves through it as
`KERNEL_SERVICE_CALLER`. Plugins resolve optional services at first use and never cache a result from
`activate()`.
*Source: ADR 0053; ADR 0445.*

<a id="plg-7"></a>**PLG-7** — Names no declaration buys: `KERNEL_ONLY_SERVICE_NAMES` (the Privacy
Shield's field samples, `mcp`) and `RAW_MODEL_SERVICE_NAMES` (`anthropicClient`, `llm`,
`llmProviderPool`), which only kind `model` and bundled system functions (kind `system-function`) may resolve
(`RawModelServiceRefusedError` otherwise). Further sets are in
[PLG-59](plugin-platform-tools.md#plg-59) and [PLG-30](plugin-platform-services.md#plg-30). A dated,
closed allowlist (audit 2026-08-20) grandfathers undeclared (plugin, capability) pairs with one
warning each; its bundled half applies only to catalog origin `bundled`; its Hub half is empty. The
pair `@idaria/plugin-office` → `privacyRedact` stays allowlisted because capability name and key differ.
Accepted: alternative backends of one capability are mutually exclusive.
*Source: ADR 0053.*

## Plugin kinds and the boundary

<a id="plg-8"></a>**PLG-8** — A plugin has exactly one manifest kind: `integration`, `tool`, `skill`
(capabilities, granted per agent, attached to no agent at install); `channel`; `model` (also
embeddings and transcription); `blueprint` (install needs `confirmedBlueprint`, else `409
install.blueprint_confirmation_required`); `system-function` (install needs the same explicit
confirmation, else `409 install.system_function_confirmation_required`); `agent-template`. Retired:
`agent` (still loadable as retired, without a runtime), `provider` and `ui` (manifest rejected).
`extension` and `system-module` are removed and never read as another kind ([PLG-125](#plg-125),
[PLG-131](#plg-131)). Installing attaches
nothing to an agent.
*Source: ADR 0014; ADR 0458.*

<a id="plg-9"></a>**PLG-9** — At ingest a manifest with kind `agent`, a persona, speaker,
`personality`, `system_prompt`, a `prompt_partial` skill or a non-template `AGENT.md` is rejected
(`package.retired_kind`, `package.identity_declared`); packages installed earlier keep running as
legacy and are recorded `errored`/`kind_retired`. No plugin may register a persona, speaker, bot
or chat endpoint answering on its own behalf; channel plugins only transport for
kernel-managed agent identities. This boundary is checked at ingest only. Capability plugins hold only technical state, never chat memory; their
internal model calls run in the caller's agent turn and appear in its trace and usage.
*Source: ADR 0014; ADR 0048.*

## The removed kind `extension`

<a id="plg-125"></a>**PLG-125** — `extension` is no plugin kind: it is in neither `PluginKind` nor
`PLUGIN_KINDS` (`kernel/src/api/admin-v1.ts`), `effectiveKind` no longer exists, and every check
compares the kind directly. The manifest loader rejects a manifest that declares it like any unknown
kind: no catalog entry, never read as `system-function` or `model`. `retiredPluginKinds.ts` holds the one
table of removed kinds with their successor kinds (`extension` → `system-function`, `model`; `system-module` → `system-function`, [PLG-131](#plg-131)); it is read
only to report (PLG-126), and the next removed kind is one row there. `agent` stays the one retired kind
the kernel still reads: its manifest loads, it has no runtime (`kind_retired`), and a manifest without
`identity.kind` still means `agent`. Tests: `retiredKindPackage.test.ts`, `pluginBoundary.test.ts`,
`retiredAgentPlugins.test.ts`, `storeCatalogProjection.test.ts`.
*Source: ADR 0458.*

<a id="plg-126"></a>**PLG-126** — The refusal names the kind; no path loads the package or starts its
code. The catalog keeps which removed kind a rejected package declared (`PluginCatalog.retiredKindOf`).
At boot `blockRetiredAgentPlugins` records an installed one `errored` with `kind_retired` and a message
naming the successor kinds; a reactivation ends in the same code. An `inactive` entry keeps its status,
and the store reports `kind_retired` for it from its kind (`retiredKindReadiness`); an entry already
`errored` with another code (`provider_conflict`, the latch of three failed starts) keeps that record and
is only logged. Both hold for kind `agent` too. An upload answers `422 package.retired_kind` with
`params.kind` (not `package.manifest_invalid`); an install of a package still in the local store answers
`422 install.retired_kind` with `details.kind` (not `404 store.plugin_not_found`).
*Source: ADR 0458.*

<a id="plg-127"></a>**PLG-127** — A package of a removed kind blocks its id. Runtimes resolve a package
by id and take the uploaded one first, so while such a package exists the id has no catalog entry at
all, in whatever order the sources list them, also when a built-in package has the same id (uploaded
before it became built-in, or with `PLUGIN_ALLOW_BUNDLED_ID_OVERRIDE=1`): nothing of the id is activated
and it holds no right of the built-in package. Freeing the id takes two steps: uninstall the plugin
(removes registry entry, config, secrets and grants, leaves the package), then `DELETE /packages/:id`
(`409 package.still_installed` before the uninstall). The built-in plugin is then installed from the
store or by the next start, with its defaults. Accepted: it comes back without the config, secrets and
grants stored under the id.
*Source: ADR 0458.*

<a id="plg-128"></a>**PLG-128** — The store lists such a package. The catalog keeps what the rejected
manifest declares (`RetiredKindPackage.declared`), parsed with the first successor kind in place of the
removed one; it is in no catalog entry. `GET /store` and `GET /store/:id` answer a record with
`retired_kind: "extension"`: an installed one as `installed` with readiness `errored`, `error_code:
"kind_retired"` and the message, and as `update-available` when a source has a newer version; one not
installed as `incompatible` and removable. `kind` on that record is the first successor kind
(`system-function`) and only places the record in the list: no right is derived from it, and `extension`
is never answered as `kind`. A package whose manifest is invalid beyond its kind has no record. A
source entry of kind `extension` is dropped ([PLG-3](#plg-3)), no longer listed as `incompatible`.
*Source: ADR 0458.*

<a id="plg-129"></a>**PLG-129** — An upload or source install of a version of a current kind over an
installed one of a removed kind is an update like any other and needs no restart. The `kind_retired`
block is lifted once the catalog holds the new version, and the plugin is started in the same request
(`PackageUploadService.liftRetiredKindBlock`); every other block and a latch from failed starts stay,
and a plugin that was `inactive` is updated and stays inactive. Config and secrets stay; kernel-capability
grants, the direct-message grant, MCP tool grants and access-scope bindings survive for what both
versions declare, and what only the new version declares is asked anew, with the update confirmation
([PLG-20](#plg-20)). If the old manifest is invalid beyond its kind, the update counts as a fresh
install: every grant and binding of the id is removed.
*Source: ADR 0458.*

<a id="plg-130"></a>**PLG-130** — A model plugin is a plugin of kind `model`. The egress guard no longer
treats a manifest with an `llm_provider:` block as one (`kernel/src/platform/pluginEgressSource.ts`):
a plugin of another kind with such a block is refused at model endpoints ([PLG-12](#plg-12)), and its
hosts are not added to the model endpoints. Registering the provider the block describes
(`registerProviderFromPlugin`) does not depend on the kind. Accepted: breaking for an instance that still
has a version of kind `extension` installed (a model plugin: no model until its current version is
installed; `docs/upgrading.md` has the check to run first).
*Source: ADR 0458.*

<a id="plg-131"></a>**PLG-131** — The kind of a system function delivered as a plugin is `system-function`
(`PluginKind`, `PLUGIN_KINDS`, the built-in manifests, the plugin source client). `system-module` is a row in
`retiredPluginKinds.ts` with the successor `system-function` and gets PLG-126 to PLG-129 unchanged: recorded
`errored`/`kind_retired`, `422 package.retired_kind` and `422 install.retired_kind` naming the kind and
the decision that removed it, the id blocked, a store record with `retired_kind: "system-module"`, the
block lifted by a version of the current kind. A source entry of the old kind is dropped. Four codes
carry the new word: `409 install.system_function_confirmation_required`, the update reason
`becomes_system_function`, `agent_envelope.not_system_function` and `model_passthrough.not_system_function`.
No stored value, route or plugin-api symbol carries the name; there is no migration. Accepted: system
functions delivered as plugins stop at the kernel update until their current version is installed, and
a rolled-back kernel does not know a plugin already updated. Tests: `retiredKindPackage.test.ts` (every
case for both removed kinds), `systemFunctionTools.test.ts`.
*Source: ADR 0459.*

## Renamed manifest words

<a id="plg-132"></a>**PLG-132** — A manifest that still uses a renamed or removed word is refused by name;
the kernel reads no alias and rewrites no manifest. The words: `blueprint.omits` /
`blueprint.omission_reasons` values `persona_skill` (now `working_mode`) and `sub_agent` (now `helper`),
the agent-template key `agent_templates[].persona` (now `personality`), and the removed permission
`permissions.subAgents`; since 2026-12-11 also the block `archetype:` and the template key
`agent_templates[].archetype` (now `blueprint`), the blueprint id `facilitator` (now `moderator`), `requires`
`own_channel_identity` (now `own_bot`), `adds` `own_identity_send` (now `own_bot_send`) and
`conversation_messages` (now `chat_messages`), the omission `fast_path` (now `fast_lane`), the six former chat
services (`conversationMessages` … `facilitatorConversations`, now `chatMessages` … `moderatorChats`),
`operatorJobs` / `operatorDirectSend` (now `adminJobs` / `adminDirectSend`) and the setup audience `operator`
(now `admin`). `src/plugins/retiredManifestNames.ts` finds them; the loader creates no catalog
entry and logs `[catalog] skipped <path>: plugin '<id>' is not loaded: …`. An upload answers `422
package.retired_manifest_name` (the permission: `package.retired_permission`) with `details.field` and
params `field`, `name`, `renamed_to`; an install answers `422 install.retired_manifest_name` /
`install.retired_permission`; an installed plugin is recorded at boot `errored` with the activation code
`manifest_name_retired` and the same message, and nothing of its id runs. An upload of a corrected
version lifts that record and starts the plugin in the same request; an `inactive` plugin and one
blocked for another reason keep their state. Accepted: such a package has no store record (unlike
PLG-128), so the kernel log is where an administrator finds it. Tests: `retiredManifestNames.test.ts`,
`chatRetiredNames.test.ts`, `adminRetiredNames.test.ts`, `fastLaneStoredConfig.test.ts`.
*Source: ADR 0460; ADR 0461; ADR 0462; ADR 0466; ADR 0467; ADR 0470; ADR 0475; ADR 0476; ADR 0477.*

## Execution contexts and the sandbox

<a id="plg-10"></a>**PLG-10** — Every model call runs in exactly one kernel-known execution context;
a call without one is refused (`no_context`). Kinds: agent turn (its helpers, its capability calls,
draft previews; charged to the agent's envelope); execution scope (a blueprint plugin's process;
bounded by the scope's deadline and budget); inbound processing (for example transcribing a voice
message before a turn; until routing names an agent the context names the channel plugin (transcription minutes are metered under
`default`), so the agent's kill switch does not stop it; the instance halt refuses its next call at admission but not a call
already running (the context has no cancel signal), and its operations are an allowlist (`transcribe`; `embed` and
`complete` for topic detection) that refuses anything else, not the transcription itself); admin job (admin-tools
budget, `ADMIN_TOOLS_DAILY_MODEL_CALLS` 20,000 per day); maintenance run (only `embed`,
`MAINTENANCE_DAILY_MODEL_CALLS` 200,000). "Never posts" is declared per kind (`effects`), not checked
at run time. A blueprint plugin's `ctx.llm` runs only under an
execution scope (`LlmScopeRequiredError`); a capability plugin's `ctx.llm` runs in the calling turn's
context and, in a shielded turn, is masked and restored through the turn's privacy handle.
*Source: ADR 0017; ADR 0165.*

<a id="plg-11"></a>**PLG-11** — Raw model clients and provider pools are never granted to plugins;
plugins reach models only through `ctx.llm`. Exceptions: model plugins, and bundled system functions,
which build providers from `llmProviderPool@1`. Only model plugins hold model credentials: a plugin's
`ctx.llm` on a provider other than the Anthropic default is served from the kernel's provider pool (the
kernel credential scope), never from a key in the plugin's own vault. When the pool returns no provider
(no kernel key, no OAuth login, and the provider is not keyless) the call fails with
`LlmServiceUnavailableError`; so does the subscription CLI (`claude-cli`), which is never a `ctx.llm`
backend. A provider descriptor cannot override the model the accessor resolved or the token cap it clamped
([MOD-1](models.md#mod-1)).
Tested by: `test/llmClassRefGate.test.ts` › never reads a provider key from the plugin's own vault (#2787, PLG-11) · refuses the subscription CLI as a ctx.llm backend, even when the pool could build it · concurrent first OpenAI calls share one provider build and both succeed
Tested by: `test/llmProviderMinimaxQuirks.test.ts` › extraBody cannot override the model or the output-token cap
*Source: ADR 0017; ADR 0165; ADR 0215.*

<a id="plg-12"></a>**PLG-12** — A non-model plugin's network permission is its manifest targets
(`permissions.network.outbound`, including `$config.*` hosts), administrator targets (`host_list` in
allowlist mode) and, optionally, `public-web` with the private-range blocklist, minus every endpoint of
an installed model provider except `localhost` names and private IP literals (a local model server shares its host with other local
services, so reaching it is decided by the permission alone and bypasses `ctx.llm`). It applies to `ctx.http` and to the global `fetch` and `node:http(s)` and
is enforced from boot (`plugin.egress_refused`, reasons `model_provider`, `not_allowed`,
`private_address`); redirects are checked hop by hop. Packages bundled in the image count as kernel
code. Accepted: the guard is a policy, not a boundary: a bundled copy of `fetch`, `undici` and raw
`net`/`tls` sockets bypass it, and for `public-web` the global `fetch` and `node:http(s)` check only
literal private addresses, not what a hostname resolves to (`ctx.http` checks that). Every model call site must map to a context;
uncovered sites are listed at `GET /api/v1/admin/model-gateway`.
*Source: ADR 0017.*

## Activation and lifecycle

<a id="plg-13"></a>**PLG-13** — An installed plugin is `active`, `inactive` or `errored`. A failed boot
activation is counted; at 3 consecutive failures the entry becomes `errored` and is skipped on later
boots; a success resets the count. An activation an administrator just triggered (install, config save,
update) sets `errored` at once. `activate()` has 10 s (a channel 30 s); `close()` and closing a
plugin's own pool 5 s; a timeout is a failed activation. What a failed activation registered (routes,
nav entries, services) is rolled back, finally ([PLG-62](plugin-platform-tools.md#plg-62)). A failed
activation never aborts or blocks the boot of the other plugins: the instance boots with what can start.
*Source: ADR 0046; ADR 0448.*

<a id="plg-14"></a>**PLG-14** — Before plugins activate, `retryErroredPlugins` retries an `errored` entry
when its `manifest.yaml` is newer than the last failure, when every recorded `unresolved_requires` now
has an active provider, when the last error matches the fixed transient pattern (network, database
startup), when it was process-local (duplicate service registration), or when its code is
`database_not_available`.
*Source: ADR 0046.*

<a id="plg-15"></a>**PLG-15** — Failure codes: `secret_missing`, `config_missing`,
`capability_not_declared`, `network_not_permitted`, `permission_not_granted`, `dependency_unresolved`,
`provider_conflict`, `target_unreachable`, `database_not_available`, `kind_retired`,
`update_confirmation_required`, `person_data_invalid`, `unknown`. The code comes from the error's `name`
(not `instanceof`), typed fields and errno, never the message; a missing code reads `unknown`. The raw
message is kept as `last_activation_error`, at most 500 characters; older entries carry no code and are
not backfilled. Every write that (re)activates a plugin answers one `PluginActivationResult` (state,
code, missing grants); no error is no claim that it runs.
*Source: ADR 0046; ADR 0426.*

<a id="plg-16"></a>**PLG-16** — After a plugin is updated or reactivated, every installed plugin that
`depends_on` it is reactivated, transitively and parents first, except `inactive` ones; a failure is
recorded per dependent and does not stop the walk. Uninstall is refused `409 install.has_dependents`
while another plugin depends on the target. Accepted: the transient check is a regular expression and
a permanent error matching it is retried once per boot; an unsatisfied capability shows as a degraded
instance, so monitoring reads plugin state; reactivating dependents restarts unchanged plugins.
*Source: ADR 0046.*

## Built-in plugins

<a id="plg-17"></a>**PLG-17** — At boot every built-in missing from the registry gets an `active` entry
with `origin: 'bundled'` and its non-secret manifest defaults, unless the administrator uninstalled it, it
declares a `secret` or `oauth` field (it waits for setup), it is a knowledge-graph or alternative
memory-store provider (opt-in), or a capability it provides already has an active provider.
Auto-installing attaches it to no agent. The boot-managed providers (`BOOT_MANAGED_BUILT_IN_IDS`:
orchestrator, memory, memory-postgres, embeddings, knowledge-graph-inmemory, knowledge-graph-neon) are
selected by the boot; uninstalling one does not stick. An installed knowledge-graph provider is not
flipped by a later environment change.
*Source: ADR 0047.*

<a id="plg-18"></a>**PLG-18** — Uninstalling a bundled plugin records its id in `builtin-uninstalls.json`
beside `installed.json`; seeders skip it; installing it again clears the mark; an unreadable file is
moved to `<file>.corrupt` and the store starts empty. `reconcileBuiltInVersions` sets the installed
version of every bundled entry to the shipped one on every boot, also downwards. The catalog `origin`
(`bundled` | `installed`) is asserted by the loader's caller, never read from the manifest; the installed registry's
`origin` (`bundled` | `admin`) says who wrote the install and is unknown on old entries. Catalog
precedence: `PLUGIN_DEV_DIR` (unset by default) over uploaded over built-in over examples. Accepted: a
restore without the opt-out file brings uninstalled built-ins back; seeded defaults are copied once.
*Source: ADR 0047.*

## Ingest

<a id="plg-19"></a>**PLG-19** — Every door (ZIP upload, source install, `depends_on` chain, Plugin
Builder install, vendored plugin of a profile bundle) hands a buffer to `PackageUploadService.ingest`.
Caps before anything is stored: `PACKAGE_UPLOAD_MAX_BYTES` 15 MiB, `PACKAGE_UPLOAD_MAX_EXTRACTED_BYTES`
80 MiB, `PACKAGE_UPLOAD_MAX_ENTRIES` 2,000. Extraction refuses path escapes, symlinks and extensions
outside the allowlist (`zip.path_escape`, `zip.symlink`, `zip.forbidden_extension`,
`zip.too_many_entries`, `zip.file_too_large`, `zip.total_too_large`, `zip.invalid`). Manifest and
`package.json` shape, id and version agreement and a scannable entry file are checked; then the
ADR 0014 boundary, `compat.core` (`package.incompatible_core`), and id conflicts with built-in or bundled
packages (`package.id_conflict_builtin`, `package.id_conflict_bundled`; overriding needs the host
variable `PLUGIN_ALLOW_BUNDLED_ID_OVERRIDE=1`, never a request parameter).
*Source: ADR 0048.*

<a id="plg-20"></a>**PLG-20** — Versions: the same again is `package.duplicate_version`; an older one
`package.downgrade_blocked` unless the request carries `allowDowngrade`; an update that adds or changes
a blueprint, adds kernel capabilities or removes conductor-only marks needs confirmation
(`package.blueprint_confirmation_required` and the update confirmation reasons). The new version's
`onMigrate` runs under a timeout; a throw aborts and the old version stays (`package.migration_failed`,
`package.migration_timeout`); its vault and memory writes are not rolled back. Status: 409 when the
package is fine but this host says no (the conflict codes, `package.incompatible_core`,
`package.install_review_stale`, `package.grant_cleanup_failed`); 413 for size caps; 422 for everything
else. Body `{ code, message, params?, details? }`, `message` in one fixed language. Every door answers
this way, the profile-bundle import of a vendored plugin too; there the bundle's version pin counts as
`allowDowngrade` (the administrator chose that bundle), the body adds `bundle_pin` (`id`, `version`) of the
refused plugin, and 502 `bundle.vendored_install_failed` remains
only for a host that cannot ingest at all. `activated: true` appears only when this ingest started the plugin; `activation_error`
and `activation` only when it tried and failed. Accepted: no publisher signature or import scan; some
messages are German.
*Source: ADR 0048.*

## Setup fields, secrets and config

<a id="plg-21"></a>**PLG-21** — Setup field types: `string`, `url`, `secret`, `oauth`, `enum`,
`boolean`, `integer`, `host_list`, `json_file`. `secret` and `oauth` values go to the vault under the
plugin's id; everything else to the entry's `config`. Vault invariants: namespaced by plugin id, no
handle crosses a namespace, values are never listed (only `listKeys`), uninstall purges the namespace.
`ctx.secrets` offers `get`, `require` (`MissingSecretError`) and `keys`; `ctx.config` offers `get` and
`require` (`MissingConfigError`). Runtime writes
(`ctx.secrets` writes, `ctx.config.set` for declared non-secret fields) need
`permissions.secrets.runtime_write` and stay in the plugin's namespace. OAuth is kernel-owned: the broker
runs the code flow and stores tokens in the plugin's namespace, and no plugin code runs in the loop.
*Source: ADR 0054.*

<a id="plg-22"></a>**PLG-22** — Typed values have one parser (`setupFieldValue.ts`) for defaults, install
submissions, the post-install patch and old stored values; `boolean` and `integer` reach the plugin as
real types. Validation runs on the server in one module (`setupFieldPattern.ts`). A manifest `pattern`
is screened at load: no backreferences, no quantified group containing alternation or another
quantifier, group depth at most 2, counted repetition at most 100, source at most 512 characters; it is
anchored like an HTML `pattern`; each match runs in a worker under 250 ms (an overrun is a violation);
values over 8,192 characters are refused unmatched; a pattern the screen rejects or that fails to compile
(`RegExp` throws) is dropped, never a 500, and the field marked `pattern_unavailable`. `host_list` widens `ctx.http` only within the plugin's own allowlist; `json_file`
maps an uploaded document onto other fields. Accepted: legitimate patterns may be rejected (visibly
unchecked); the vault is one encrypted blob, and losing `VAULT_KEY` loses every secret; namespacing is no
boundary against hostile in-process code.
*Source: ADR 0054.*
