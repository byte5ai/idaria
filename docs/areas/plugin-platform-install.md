# Plugin platform — rules (readiness, connection checks, versions, the store, grants to agents)

<!-- Part 10 of the plugin-platform spec; see plugin-platform.md for the list of parts. -->

**Code:** `kernel/src/plugins/connectionProbe.ts`, `…/readiness.ts`, `…/packagelessEntries.ts`,
`…/versionDirection.ts`, `…/uploadedPackageStore.ts`, `…/ingestErrorContract.ts`, `…/zipExtractor.ts`,
`…/installService.ts`, `…/capabilityPlugins.ts`, `…/agentTemplateManifest.ts`, `…/pluginTemplates.ts`,
`kernel/src/routes/{runtime,store,packages,pluginSourceInstall,adminPluginSources,profiles,agentTemplates}.ts`,
`kernel/src/platform/{moderatorEngineAttach,providerCredentialVerifier,pluginLlmReadiness}.ts`,
`kernel/src/services/{pluginScanner,pluginVerdict}.ts`
**Decisions:** [ADR-0001](../adr/0001-plugin-distribution-via-signed-zip.md) plugin distribution as
SHA-256-pinned ZIPs, [ADR-0014](../adr/0014-plugins-are-only-the-delivery-form.md) plugins are only the
delivery form, [ADR-0016](../adr/0016-least-privilege-and-the-agent-envelope.md) least privilege and the
agent envelope

## Readiness and the tool gate

<a id="plg-137"></a>**PLG-137** — A plugin's tools are offered to a model and run at dispatch only while
`installedPluginToolsReadyReader(pluginId)` is true: `PluginStatusRegistry.isReady` (no `needs_action` or
`error` status reported through `ctx.status`) and `OAuthReadinessTracker.isConnected` (every `oauth` setup
field connected, derived from the vault tokens `ctx.oauthTokens` reads, refreshed on every activation). The
agent runtime asks it (`isToolAvailable`) in the tool list, at dispatch, for prompt docs and the helper roster,
and for the consult obligation; `ToolDispatchService` asks the same. A tool without an owning plugin, or a host
without the reader, is always available. MCP servers have their own sign-in gate.
*Source: #474 (no ADR).*
Tested by: `test/agentRuntime/pluginToolsReadyGate.test.ts`

<a id="plg-138"></a>**PLG-138** — A package may export `verifyConnection(ctx)` returning a
`PluginConnectionVerdict`: `connected`, `rejected` or `inconclusive`, with the plugin's own `title`/`detail`
(the kernel writes no copy). `rejected` counts only with a `cause` of `http_401`, `http_403_auth` or
`protocol_auth_failure`; without one it becomes `inconclusive` (`unexplained_rejection`). Plugins classify HTTP
with `classifyHttpAuthFailure(status, body)` from `@idaria/plugin-api`. `runConnectionProbe` runs it after a
successful activation without awaiting it, bounded by 5 s (`CONNECTION_PROBE_TIMEOUT_MS`); a throw, timeout or
malformed answer is `inconclusive`, and a probe never fails an activation. The verdict goes through the
plugin's `ctx.status`: `rejected` reports `error` (which closes PLG-137's gate), `connected` reports `ok`
(with a title) or clears, `inconclusive` writes nothing.
*Source: #1453 (no ADR).*
Tested by: `test/pluginConnectionProbe.test.ts`, `test/toolPluginRuntimeConnectionProbe.test.ts`

<a id="plg-139"></a>**PLG-139** — A decided verdict is cached 5 minutes (`CONNECTION_PROBE_CACHE_TTL_MS`) under
plugin id plus `credentialFingerprint` (SHA-256 over the plugin's vault keys and values and its non-secret
config, never the secret); `inconclusive` is never cached; without a fingerprint nothing is. `POST
/api/v1/admin/runtime/installed/:id/verify` probes again with `force`, without reactivation, and answers the
verdict; `404 runtime.not_installed`, `409 runtime.not_active`, `502 runtime.verify_failed` (kernel wiring
threw); a plugin without `verifyConnection` answers `{ status: 'inconclusive', reason: 'no_probe' }`, never a
positive verdict. `GET /api/v1/admin/runtime/installed` carries `action_status`.
*Source: #1453 (no ADR).*

<a id="plg-140"></a>**PLG-140** — `computeReadiness` decides in order: `not_installed`, `errored` (with
`error_code`, `unknown` for old entries), `config_required` (a required checkable field empty),
`connection_failed` (pushed status `error`; `needs_action` stays `ready`), `awaiting_llm` (the plugin's provider
has no verified credential; a keyless provider's `not_checked` does not count), `ready`. A failing vault, status
or LLM probe degrades to `ready`, never to an invented problem. `verified_at` is the last activation, not a
check.
*Source: #1453 (no ADR); #1460 (no ADR).*
Tested by: `test/pluginReadiness.test.ts`, `test/pluginLlmReadiness.test.ts`

<a id="plg-141"></a>**PLG-141** — An installed-registry entry with no package in the uploaded or built-in store
(a `PLUGIN_DEV_DIR` package counts; a manifest without code does not) runs nowhere. Each boot logs one warning
naming them; `GET /api/v1/admin/runtime/installed[/:id]` answers `status: "package_missing"`,
`package_missing: true` and the stored status as `registry_status` (both fields on every row); the admin agent
plugin lists carry `package_missing` per grant. Derived on every read: the registry is not rewritten and nothing
is deleted automatically.
*Source: #1942 (no ADR).*
Tested by: `test/packagelessEntries.test.ts`

## Versions and ingest

<a id="plg-142"></a>**PLG-142** — `versionDirection(from, to)` compares with the self-update's semver comparator:
`upgrade`, `downgrade` or none (first upload, equal precedence, build metadata only); prereleases order by
semver §11. The downgrade gate compares against the store entry the ingest would replace, not the installed
registry, and refuses whole (`409 package.downgrade_blocked`, `params: { pluginId, fromVersion, toVersion }`):
index, folder and running instance untouched, no migration. Consent is `allow_downgrade` (query on `POST
/api/v1/install/source/:id`, query or multipart field on `POST /api/v1/install/packages/upload`, read by
`isTruthyFlag`). A swap answers `direction`; `onMigrate` runs on every version change. The replaced version moves
to `<packagesDir>/<id>/.retired-<version>/` and is removed after a clean `onPackageReady` (at once when the
plugin is not active); after a failed activation it stays and the log names it. One copy per plugin, removed at
the next swap and by `DELETE /packages/:id`; the catalog reads the store index, so a retired folder never
loads. A dependency-chain parent newer locally is refused by the ingest and treated as present.
*Source: #1455 (no ADR); ADR 0048.*
Tested by: `test/versionDirection.test.ts`

<a id="plg-143"></a>**PLG-143** — The archive reader's own refusals become `ZipExtractionError`:
`zip.path_escape` with `params.entry`, else `zip.invalid`; file-system errors (with `syscall`) pass unchanged.
No mimetype gate: the bytes decide (`zip.invalid`, 422); the multipart fallback code is `upload.multipart`. The
Builder derives its reason from the ingest status (409 `conflict`, 413 `too_large`, 422 `manifest_invalid`) and
passes `params`; `DependencyChainError` carries the refused parent's `params` and `details`.
*Source: #1477, #1488, #1489 (no ADR); ADR 0048.*

<a id="plg-144"></a>**PLG-144** — `install.validation_failed` returns the install job to `awaiting_config` with
the field errors and the next `configure` on the same job runs; other refusals (`install.template_invalid`,
activation) end the job. A source install whose version and SHA-256 already sit in the upload store answers
`200 already_present: true` without download or ingest. A package in the upload store whose plugin is not
installed is `removable_package: true` (`DELETE /api/v1/install/packages/:id`, removing empty id and scope
folders); an upload replacing another version answers `replaced_version`.
*Source: #1490, #1494, #1495 (no ADR).*
Tested by: `test/storeCatalogProjection.test.ts`

## Store and plugin sources

<a id="plg-145"></a>**PLG-145** — A local plugin carries `source` only when its package was downloaded from that
source (`uploaded_by: source:<name>`) and the source still lists that version; the checksum is the one recorded
at ingest. A plugin that is not installed, whose package is that source's download and older than the source's
latest version, is shown as the source's entry (still `removable_package`); an administrator's own upload stays.
*Source: #1459 (no ADR).*
Tested by: `test/storeCatalogProjection.test.ts`

<a id="plg-146"></a>**PLG-146** — `GET /api/v1/store/plugins` answers `sources` (one status per source: `ok`,
`checked_at`, `plugin_count` or `error.code`/`error.message`; absent without sources); the list is partial on a
failure, local and installed plugins always present. `GET /api/v1/admin/plugin-sources` adds `status` per row.
`POST /api/v1/install/source/:id` answers `502 source_install.source_unavailable` with `params.sources` when the
plugin is not found and a source could not be read. Writes to plugin sources are audited
`plugin_source.create|update|delete` (`url`, `has_token` before and after, never the token), best effort.
*Source: #1458, #1482, #1483 (no ADR); ADR 0051.*
Tested by: `test/pluginSourceResilience.test.ts`, `test/pluginSourceConfig.test.ts`

## Grants to agents

<a id="plg-147"></a>**PLG-147** — Only capability plugins are granted to agents: `isCapabilityPlugin` is kind
`integration`, `tool` or `skill`, not `@idaria/orchestrator`, not `is_reference_only`. A new grant of anything
else is `400 not_a_capability_plugin` (`plugin_ids`); allowed besides are `kernel:<capability>` ids and the
blueprint plugin of the agent's own blueprint; rows the agent holds stay. Install attaches nothing
([AGT-17](agent-model.md#agt-17)); the only automatic grant is the moderation engine to moderator agents.
*Source: ADR 0014; ADR 0016.*
Tested by: `test/pluginContextToolsInvokeGrants.test.ts`, `test/agentReachRoute.test.ts`

<a id="plg-148"></a>**PLG-148** — A grant of a blueprint plugin held by an agent of another blueprint is
removed at boot and on every plugin or grant change, before the engine is attached
(`revokeForeignBlueprintGrants`, a warning per removal). `PUT /api/v1/admin/agents/:slug/plugins` removes such a
held grant whether the request names it or not (answer `removed_invalid_grants`, audit
`agent.plugin_grant_revoked` with `reason: 'foreign_blueprint'`); a new one is refused.
*Source: ADR 0014.*
Tested by: `test/foreignBlueprintGrants.test.ts`

<a id="plg-149"></a>**PLG-149** — `POST /profiles/:id/apply` skips a plugin a capability of which an active
plugin already provides (`skipped[].reason: 'capability_provided'`); shipped profiles name no memory or graph
provider and no channel. The store's `built_in_uninstall` (`persistent` | `reinstalled_at_boot`, image packages
only) says whether an uninstall sticks ([PLG-17](plugin-platform.md#plg-17)).
*Source: #1481, #1484 (no ADR); ADR 0047.*
Tested by: `test/profilesRouter.test.ts`; none for `built_in_uninstall`

<a id="plg-150"></a>**PLG-150** — Agent templates (`agent_templates:`) are inactive data, read strictly (a
template not read in full rejects the manifest), carried only by kinds `integration`, `tool`, `skill`,
`blueprint`, `agent-template`. `GET /api/v1/admin/agent-templates` lists them and `…/prefill?plugin=&template=`
returns form bodies; nothing there creates an agent or grants anything.
*Source: ADR 0014.*
Tested by: `test/agentTemplates.test.ts`

<a id="plg-151"></a>**PLG-151** — Plugin workflow templates are data only: `permissions.templates` lists
package-relative `.json` files; no runtime template API exists. `InstallService.configure` gates them before any
write: the real path (after `realpath`) inside the package root, id `plugin:<pluginId>:<name>`,
`checkTemplateManifest({ strict: true })` (undeclared concrete refs refused), every cron value `isValidCron`;
any violation fails the install `install.template_invalid` with the findings. Accepted ones are read-only
`source: 'plugin'` catalog entries (writes `403 conductor.template_forbidden`), unregistered on uninstall and
re-registered at boot fail-open per template; instantiation validates live refs.
*Source: #478 (no ADR).*
Tested by: `test/pluginTemplates.test.ts`

## Checks around installation

<a id="plg-152"></a>**PLG-152** — A keyless provider (`requiresApiKey: false`) is verified by `GET
{baseURL}/models`, without `Authorization` when no key is stored; a 401 or 403 without a key is `unverified`
(`forbidden`), never `invalid`. The read path shows the last result this process got
(`getKeylessVerification`, no TTL) or `unverified`/`not_checked`; it is never persisted; `invalidate(providerId)`
drops it.
*Source: #1460 (no ADR).*

<a id="plg-153"></a>**PLG-153** — The scanner force-includes the manifest's entry file when its directory walk
skipped it, else records `scan_failed`. An acknowledgement keeps `acknowledged_severity` and is cleared when a
later scan is worse than that severity ([PLG-120](plugin-platform-services.md#plg-120)).
*Source: ADR 0061.*
Tested by: `test/pluginScanner.test.ts`, `test/pluginVerdict.test.ts`

<a id="plg-154"></a>**PLG-154** — Installed plugin code never comes from npm. What a package does not bundle,
peers and `@idaria/plugin-api` included, resolves from the image's `node_modules` through a link at the packages
root (`ensureHostNodeModulesLink`), so a ZIP's hash covers only the ZIP. The kernel runs npm only for the Builder
template ([BLD-22](builder-plugin-builder.md#bld-22)), the administrator's vendor-CLI install (backend ids from a
fixed allowlist, `cliInstallService`) and MCP servers started with `npx`.
*Source: ADR 0001; ADR 0405.*
