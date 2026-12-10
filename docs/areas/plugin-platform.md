# Plugin platform — rules (packages, capabilities, lifecycle)

<!-- Part 1 of the plugin-platform spec. Parts: plugin-platform.md (packages, capabilities,
kinds, lifecycle, ingest, registries, setup fields), plugin-platform-services.md (services,
archetype plugins, graph services, plugin-api versioning, boilerplate), plugin-platform-access.md
(database, HTTP routes, network, trust), plugin-platform-tools.md (tool invocation, kernel
capabilities, bundled-only names, activation leases, turn context), plugin-platform-identity.md
(a turn's identity), plugin-platform-io.md (uploads, sends, conductor-only tools),
plugin-platform-scopes.md (access scopes, MCP dependencies, caller-bound services),
plugin-platform-data.md (plugin data after uninstall), plugin-platform-purge.md (the user purge
reaches plugin data). Rule ids are unique across
the parts. -->

**Code:** `middleware/src/plugins`, `middleware/src/platform` (service grants, plugin context,
egress guard), `middleware/packages/plugin-api`, `middleware/src/api/admin-v1.ts`
**Decisions:** [ADR-0001](../adr/0001-plugin-distribution-via-signed-zip.md) plugin distribution as
SHA-256-pinned ZIPs, [ADR-0003](../adr/0003-capability-based-multi-provider-middleware.md)
capability-based middleware, [ADR-0014](../adr/0014-plugins-are-only-the-delivery-form.md) plugins
are only the delivery form, [ADR-0017](../adr/0017-model-gateway-and-execution-contexts.md)
model gateway, execution contexts and the plugin sandbox

## Packages and registries

<a id="plg-1"></a>**PLG-1** — A plugin ships as a self-contained ZIP with its dependencies vendored;
install is one download plus unpack, with no dependency resolution at install time. A registry is
"dumb": it serves bytes and an index; verification and unpack live in the kernel. A download is
accepted only when its SHA-256 matches the index (`registry.sha256_mismatch`); index entries without a
64-hex `sha256` are dropped. "Signed" means pinned by SHA-256: there is no publisher signature and no
trust root, and the catalog reports `signed: false` for every plugin. The manifest, not
`package.json`, is the canonical id, version, licence and author. A version is immutable
(`package.duplicate_version`).
*Source: ADR 0001.*

<a id="plg-2"></a>**PLG-2** — Registries are runtime config (`RegistryConfigStore`): name and URL in the
platform settings (`registry.list`), bearer tokens in the vault under owner `__registries__`, listed
only as `has_token`. URLs must be `http:` or `https:` (`400 registry_config.invalid_url`); a duplicate
name is `409 registry_config.duplicate`. The list is seeded once on first boot from `REGISTRY_URLS` (if
set; `[]` = none), else `idaria-public` → `https://registry.idaria.ai`; afterwards the variable is not
read and an emptied list stays empty; a seed where every entry failed is not written, so the next boot
retries. `hub.idaria.ai` stays a valid URL: the website forwards `/registry/*` to the registry service, which
(`HUB_ALIAS_URLS`) lists `registry.url` and every `download_url` on the hub host, so an older instance's host pin
matches without a redirect; no migration rewrites stored lists. Without a database
the list is in memory.
*Source: ADR 0051; ADR 0365.*

<a id="plg-3"></a>**PLG-3** — `listAll` fetches all registries in parallel; on an id collision the
earlier registry in the configured order wins and the other entry is dropped with a log line. A
failure is data: the result carries `plugins`, `errors` and one `sources` status per registry. The
index fetch has one deadline for headers and body, 5 s by default, at most 8 s; a good index is
reused for 5 minutes, a failure for 1 minute; concurrent callers share one fetch; a changed list
clears the cache. An index is at most 5 MiB; entries of a kind not in `PLUGIN_KINDS` are dropped.
Downloads come only from the registry's own host and port (`registry.host_mismatch`; the scheme is not
compared, and the bearer token is sent on `http:` too), refuse redirects, are capped at 50 MiB and
120 s, and enter the same ingest pipeline as an upload.
*Source: ADR 0051; ADR 0001.*

<a id="plg-4"></a>**PLG-4** — Accepted by the maintainers: integrity rests on the index SHA-256 and the
transport, without publisher signature, and the host pin ignores the scheme; authors must vendor
dependencies; the order of registries is a trust decision (an earlier one can shadow an id, logged,
not shown); an index may be up to 5 minutes stale; two public registry URLs serve one catalog, and
`hub.idaria.ai` depends on the website forwarding correctly.
*Source: ADR 0001; ADR 0051; ADR 0365.*

## Capabilities and services

<a id="plg-5"></a>**PLG-5** — Every shared service (LLM, embeddings, graph store, renderers, document
tools, …) is a named capability with a typed interface; providers register under the name and
consumers resolve by name at run time. The core boots with no mandatory provider; an instance is
assembled from plugins. Capability interfaces are a public contract: changing one breaks every
provider. At most one active provider per capability: a second `provide` of a live name throws. At
boot the provider with the older `installed_at` wins and the younger plugin is dropped whole and
recorded `errored` with `provider_conflict` (equal or missing dates: the first eligible id); install
time throws (`409 install.capability_already_provided`). A consumer whose `requires` has no provider
is dropped the same way, cascading; install answers `409 install.missing_capability` with
`available_providers`. Decoration is the one sanctioned stacking: `replace` wraps the current provider
and restores it on dispose (LIFO). Several LLM providers coexist only through the model catalog.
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

<a id="plg-7"></a>**PLG-7** — Names no declaration buys: `KERNEL_ONLY_SERVICE_NAMES` (the privacy
guard's field samples, `mcp`) and `RAW_MODEL_SERVICE_NAMES` (`anthropicClient`, `llm`,
`llmProviderPool`), which only kind `model` and bundled system modules may resolve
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
embeddings and transcription); `archetype` (install needs `confirmedArchetype`, else `409
install.archetype_confirmation_required`); `system-module` (install needs the same explicit
confirmation, else `409 install.system_module_confirmation_required`); `agent-template`. Retired:
`agent` and `extension` (still loadable as retired; `extension` reads as `system-module`), `provider`
and `ui` (manifest rejected). Installing attaches nothing to an agent.
*Source: ADR 0014.*

<a id="plg-9"></a>**PLG-9** — At ingest a manifest with kind `agent`, a persona, speaker,
`personality`, `system_prompt`, a `prompt_partial` skill or a non-template `AGENT.md` is rejected
(`package.retired_kind`, `package.persona_declared`); packages installed earlier keep running as
legacy and are recorded `errored`/`kind_retired`. No plugin may register a persona, speaker, channel
identity or conversation endpoint answering on its own behalf; channel plugins only transport for
kernel-managed agent identities. This boundary is checked at ingest only. Known deviation: see [#2789](https://github.com/byte5ai/idaria/issues/2789). Capability plugins hold only technical state, never conversation memory; their
internal model calls run in the caller's agent turn and appear in its trace and usage.
*Source: ADR 0014; ADR 0048.*

## Execution contexts and the sandbox

<a id="plg-10"></a>**PLG-10** — Every model call runs in exactly one kernel-known execution context;
a call without one is refused (`no_context`). Kinds: agent turn (its helpers, its capability calls,
draft previews; charged to the agent's envelope); execution scope (an archetype plugin's process;
bounded by the scope's deadline and budget); inbound processing (for example transcribing a voice
message before a turn; outside a turn charged to the channel plugin); operator job (operator-tools
budget, `OPERATOR_TOOLS_DAILY_MODEL_CALLS` 20,000 per day); maintenance run (only `embed`,
`MAINTENANCE_DAILY_MODEL_CALLS` 200,000). "Never posts" is declared per kind (`effects`), not checked
at run time. Known deviation: see [#2786](https://github.com/byte5ai/idaria/issues/2786). An archetype plugin's `ctx.llm` runs only under an
execution scope (`LlmScopeRequiredError`); a capability plugin's `ctx.llm` runs in the calling turn's
context and, in a guarded turn, is masked and restored through the turn's privacy handle.
*Source: ADR 0017; ADR 0165.*

<a id="plg-11"></a>**PLG-11** — Raw model clients and provider pools are never granted to plugins;
plugins reach models only through `ctx.llm`. Exceptions: model plugins, and bundled system modules,
which build providers from `llmProviderPool@1`. Only model plugins hold model credentials. Known
deviation: see [#2787](https://github.com/byte5ai/idaria/issues/2787).
*Source: ADR 0017; ADR 0165; ADR 0215.*

<a id="plg-12"></a>**PLG-12** — A non-model plugin's network permission is its manifest targets
(`permissions.network.outbound`, including `$config.*` hosts), operator targets (`host_list` in
allowlist mode) and, optionally, `public-web` with the private-range blocklist, minus every endpoint of
an installed model provider. It applies to `ctx.http` and to the global `fetch` and `node:http(s)` and
is enforced from boot (`plugin.egress_refused`, reasons `model_provider`, `not_allowed`,
`private_address`); redirects are checked hop by hop. Packages bundled in the image count as kernel
code. Known deviation: see [#2788](https://github.com/byte5ai/idaria/issues/2788). Accepted: every model call site must map to a context;
uncovered sites are listed at `GET /api/v1/admin/model-gateway`.
*Source: ADR 0017.*

## Activation and lifecycle

<a id="plg-13"></a>**PLG-13** — An installed plugin is `active`, `inactive` or `errored`. A failed boot
activation is counted; at 3 consecutive failures the entry becomes `errored` and is skipped on later
boots; a success resets the count. An activation an operator just triggered (install, config save,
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
with `origin: 'bundled'` and its non-secret manifest defaults, unless the operator uninstalled it, it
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
(`bundled` | `installed`) is asserted by the loader's caller, never read from the manifest; the registry
`origin` (`bundled` | `operator`) says who wrote the install and is unknown on old entries. Catalog
precedence: `PLUGIN_DEV_DIR` (unset by default) over uploaded over built-in over examples. Accepted: a
restore without the opt-out file brings uninstalled built-ins back; seeded defaults are copied once.
*Source: ADR 0047.*

## Ingest

<a id="plg-19"></a>**PLG-19** — Every door (ZIP upload, registry install, `depends_on` chain, Plugin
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
an archetype, adds kernel capabilities or removes conductor-only marks needs confirmation
(`package.archetype_confirmation_required` and the update confirmation reasons). The new version's
`onMigrate` runs under a timeout; a throw aborts and the old version stays (`package.migration_failed`,
`package.migration_timeout`); its vault and memory writes are not rolled back. Status: 409 when the
package is fine but this host says no (the conflict codes, `package.incompatible_core`,
`package.install_review_stale`, `package.grant_cleanup_failed`); 413 for size caps; 422 for everything
else. Body `{ code, message, params?, details? }`, `message` in one fixed language. Known deviation: see [#2790](https://github.com/byte5ai/idaria/issues/2790). `activated: true` appears only when this ingest started the plugin; `activation_error`
and `activation` only when it tried and failed. Accepted: no publisher signature or import scan; some
messages are German.
*Source: ADR 0048.*

## Setup fields, secrets and config

<a id="plg-21"></a>**PLG-21** — Setup field types: `string`, `url`, `secret`, `oauth`, `enum`,
`boolean`, `integer`, `host_list`, `json_file`. `secret` and `oauth` values go to the vault under the
plugin's id; everything else to the entry's `config`. Vault invariants: namespaced by plugin id, no
handle crosses a namespace, values are never listed (only `listKeys`), uninstall purges the namespace.
`ctx.secrets` offers `get`, `require` (`MissingSecretError`) and `keys`; `ctx.config` offers `get` and
`require` (`MissingConfigError`). Known deviation: see [#2791](https://github.com/byte5ai/idaria/issues/2791). Runtime writes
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
