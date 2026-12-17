# Models — rules (gateway, kernel credentials, transcription, usage, consumers)

<!-- Part 2 of the models spec; see models.md for the list of parts. -->

**Code:** `kernel/packages/harness-usage-telemetry` (`modelCallMeter.ts`, `recorder.ts`, `pricing.ts`,
`costMeter.ts`), `kernel/src/platform/modelGatewayServices.ts`, `…/kernelProviderCredentials.ts`,
`…/providerDependents.ts`, `…/modelWorkKinds.ts`, `kernel/packages/plugin-api/src/transcription*.ts`,
`kernel/packages/transcription-adapter-openai`, `kernel/src/routes/adminTranscriptionProvider.ts`,
`kernel/src/routes/usage.ts`, `…/harness-agent-runtime/src/{cliChatAgent.ts,cliProfile.ts}`
**Decisions:** [ADR-0017](../adr/0017-model-gateway-and-execution-contexts.md) model gateway and
execution contexts, [ADR-0083](../adr/0083-neutral-llm-contract-and-wire-format-adapters.md) one neutral LLM
contract, [ADR-0003](../adr/0003-capability-based-multi-provider-middleware.md) capability-based kernel

## Several model providers, one gateway

<a id="mod-16"></a>**MOD-16** — Several providers of one capability coexist only for generative models, outside the
service registry: descriptors in the `LlmProviderCatalog` (built-ins plus manifests' `llm_provider`
blocks, registered at manifest load), built lazily per provider id by the kernel pool, chosen per plugin
(`POST /api/v1/admin/providers/assignment`) and per agent (model policy). Embedding, transcription and other
registry model capabilities have one active provider ([PLG-5](plugin-platform.md#plg-5)). A `model` plugin
attaches to no agent and is used only through the gateway.
*Source: ADR 0003; ADR 0053; ADR 0014.*

<a id="mod-17"></a>**MOD-17** — The model gateway is the admission check `admitModelCall(operation)` every
wire-format adapter calls before sending, plus a service-registry proxy that gates the published embedding,
transcription and decision-model services (`gateModelService`); a new adapter that does not call it is a
bug, and `modelGatewayCallSites.test.ts` lists the call sites. Operations: `complete`, `embed`,
`transcribe` (batch and live), `run_loop`. The gate refuses a call with no execution context (`no_context`,
in `enforce`), an operation the context does not allow (`operation_not_allowed`), a cancelled context
(`cancelled`), a context past its deadline (`deadline`), any call under the instance or the agent's kill
switch (`kill_switch`), and a call beyond a metered limit; in `observe` an uncovered call is only recorded
(listed at `GET /api/v1/admin/model-gateway`). When a provider's registration of a gated service is
disposed, the wrapper is withdrawn and every later call through a held reference (also per-caller handouts)
rejects with `ModelServiceWithdrawnError` without reaching the adapter; a `replace()` dispose restores the
previous provider and withdraws only its own wrapper. Accepted: no single place reads every model call;
coverage rests on the call-site test.
*Source: ADR 0017; ADR 0165; ADR 0194 item 3.*

<a id="mod-18"></a>**MOD-18** — `run_loop` (the subscription CLI) runs only inside an execution context and
with: built-in CLI tools off, only the kernel's loopback MCP server, every tool call through kernel dispatch
with the agent's grants and the Privacy Shield, an exact tool-set check at start (no foreign tool, no idaria
tool not offered this turn, loopback connected; otherwise nothing runs), an empty temp working directory, and
the prompt masked before spawn. The CLI loop is part of the agent runtime (a system function) against the built-in
`claude-cli` descriptor and is admitted in any execution context, also admin jobs (the Builder preview).
Every spawn runs in an isolated profile: `HOME` and `CLAUDE_CONFIG_DIR` point at one kernel-managed directory
holding only the login (the deployment's `CLAUDE_CONFIG_DIR`, else `<data dir>/claude-cli-profile`, seeded once from
`~/.claude/.credentials.json`), and a spawn that finds an instruction file there is refused. `IDARIA_CLI_PROFILE`
accepts `auto` (default) and `isolated`, which mean the same; the removed `inherit` refuses the boot by name. When
the boot cannot prepare the profile (for example the login file cannot be copied), every CLI spawn is refused
(`CliProfileUnavailableError`), never started in the inherited environment; the Settings login and logout of the
subscription CLI are refused the same way, so they never change the host's own login. A login
held in the macOS keychain does not follow: the administrator signs in once more in Settings. Runaway protection, not cost metering: a CLI turn keeps its
wall-clock deadline and idle timeout and is ended by the instance or agent kill switch (polled); one CLI run
is one `run_loop` call; there is no per-call budget inside the loop. A CLI turn that must be shielded (an
installed Privacy Shield, a shield that fails to answer, or `IDARIA_PRIVACY_FORCE_SHIELDED`) and has neither its own
privacy handle nor a caller's is refused before the spawn, and the log names the cause; otherwise it runs
masked (masking rules are in the privacy spec). Exception: an admin job's CLI helper (Builder agent,
preview chat) is refused only under `IDARIA_PRIVACY_FORCE_SHIELDED`; with only a shield installed it runs unmasked
([BLD-27](builder-plugin-builder.md#bld-27)).
*Source: ADR 0017; ADR 0195; ADR 0196.*

## Kernel provider credentials

<a id="mod-19"></a>**MOD-19** — Provider API keys (`provider:<id>/api_key`, legacy `anthropic_api_key`) and
OAuth tokens live in `KERNEL_PROVIDER_CREDENTIAL_SCOPE` (`@idaria/orchestrator`); model access, the device
flow (`POST /api/v1/admin/providers/oauth/poll`) and the token store write and read only there. The
agent runtime, the fact check and `orchestrator-extras` build providers from `llmProviderPool@1` (their own scope
only on a host without a pool); the fact check refuses `claude-cli` before asking the pool. A key change
through model access or the agent runtime's editor invalidates the pool entry and rebuilds every installed model
plugin in `rebuildOrder` (agent runtime last). OM-102 precedence: a usable Anthropic key in the kernel scope (a
paid key) keeps the system functions on it whatever the agent runtime's assignment says, so they are never moved onto
the subscription CLI by it; the candidate chain is unchanged (the function's own `llm_provider`, that key, the
agent runtime's provider, `anthropic`).
A provider key written to the fact check's or extras' scope is refused `400
runtime.provider_key_in_kernel_scope`. The `/setup` seed writes the Anthropic key once into the kernel scope
and reactivates consumers; its failure is logged, not rolled back.
*Source: ADR 0215; ADR 0275.*

<a id="mod-20"></a>**MOD-20** — `consolidateProviderCredentials` runs on every boot before any plugin
activates: per provider key in the fact check's or extras' scope, a copy equal to the kernel's is dropped,
another is renamed `superseded:<key>` (`#<n>` when taken), kept but no longer read, and never promoted into
the kernel scope (the boot log asks the administrator to enter it); empty values are deleted; for OAuth a system function's
copy with a newer `oauth_updated_at` (or where the kernel holds none) replaces the kernel's, then the system functions' OAuth
keys are deleted; logs name scope and key or provider only; it is idempotent. A revoke under model access
also deletes the system functions' copies and their `superseded:` copies; a provider plugin's uninstall purge removes its
`superseded:` copies. Accepted: no dedicated key for background jobs; a system function losing a key it alone held
loses that provider until the administrator enters it; the fact check shares the pool's retry budget; a newer but
broken system-function token wins once.
*Source: ADR 0215; ADR 0275.*

## Transcription

<a id="mod-21"></a>**MOD-21** — `TranscriptionService` (`transcribeFile`, `transcribeStream`) takes hints
(languages, literal terms, context), a per-call `maxDurationMs` and a `signal`; a transcript is timestamped
segments with an optional speaker from the channel or a diarizing provider, never from a caller's
self-attribution. The registry key is the bare `transcription`; `transcription@1` is only the manifest ref.
One active provider; consumers resolve per call and degrade (`transcribe_recording` returns a readable error).
The install is the consent: `@idaria/transcription-adapter-openai` has a `secret` field, is not
auto-installed, and publishes nothing without a key. `GET/POST /api/v1/admin/transcription-provider(/switch)`
says before a switch that raw audio goes to the configured endpoint and switches like the embedding page,
serialised, without confirmation. Every call passes the gateway as `transcribe`; a channel's
`transcribeFile` before a turn runs as inbound processing; `transcribeStream` outside a turn or execution
scope is refused. `transcribe_recording` takes at most 25,000,000 bytes and writes speaker-attributed
session-log entries.
*Source: ADR 0087.*

<a id="mod-22"></a>**MOD-22** — Guardrails: per-call cap `max_call_minutes` (default 240) and per-agent quota
`agent_quota_minutes` (default 600); an exceeded quota throws `TranscriptionQuotaExceededError` before the
call; billed minutes go to the administrator log; the cap only tightens a caller's `maxDurationMs`; the agent key
is read at call time. A stream is cut at the cap by a wall-clock timer, also when the provider sends nothing more
or the consumer is still busy with the last piece: the timer aborts the `opts.signal` the provider got (linked to the
caller's own signal, so a realtime session closes its socket even during a pending read), tells the provider stream to
stop and bills the cap's minutes, once; a piece arriving past the cap is dropped. A cap longer than Node's timer limit
is armed in steps. A consumer that stops early ends the provider stream too. For files the cap is advisory and billed
minutes count afterwards. The quota is in
memory per process. Live transcription (`gpt-live-transcribe`) runs only with
`TRANSCRIPTION_REALTIME_EXPERIMENTAL` = `1`/`true` (else `TranscriptionRealtimeDisabledError`); batch is not
gated. Accepted: the quota resets on restart and is per process, and minutes are not in `token_usage`; the
batch cap cannot stop a long file before it is billed; one provider for the instance.
*Source: ADR 0087.*

## Usage ledger

<a id="mod-23"></a>**MOD-23** — One recorder per process writes `token_usage`; `recordUsage` never throws
into the caller, buffers in memory, flushes every 5 s or at 100 rows, and drops rows beyond 10,000 buffered
or without a Postgres pool (then the dashboard route is not mounted). A row holds source, model, input,
output, cache read, cache write and 1-hour cache write tokens, `cost_usd`, `reference_cost_usd`, tenant,
session, `turn_id`, the provider that ran, and the call time; turn and session come from an ambient context
(explicit ids win; outside a turn NULL; a throwing provider leaves the row unattributed). Recording happens
at the provider boundary; self-recording providers (`claude-cli`) are skipped. Prices are a code table in USD
per million tokens, matched by exact id then family keyword, with each entry's cache convention and an
optional long-context tier; cache writes bill 1.25× (5-minute) and 2× (1-hour); older rows are not repriced.
An unknown model costs 0 (logged once); at read time a zero-cost row with tokens whose model still has no
price is "price unknown" and left out of every cost figure, and one whose model has a price now is priced
with today's table. Subscription rows bill 0 with the vendor figure in `reference_cost_usd`, summed by no
total.
*Source: ADR 0088.*

<a id="mod-24"></a>**MOD-24** — The ledger stays in USD; EUR is presentation (ECB daily rate, served 6 h,
last good rate kept, retry after 10 min, named with its date; no rate means USD). Cache saving is reported per
model for metered calls (`computeCacheSavingsUsd`), net of the cache-write surcharge, so it is negative when more
is written to the cache than read from it. The cache hit rate is cache reads over all prompt tokens (uncached
input, reads and writes), summed per model with that model's input convention (OpenAI's input tokens include the
reads). `GET /api/usage/dashboard?since&until&bucket&tz` cuts
buckets in an explicit IANA zone (default UTC; an invalid zone is refused) and its sources are not split by
session or routine. Budgets settled with real usage read the cost meter, not the table. Accepted: rows can be
lost; the price table is hand-kept and rows carry different price dates; the saving understates long-context
calls; EUR uses today's rate for every row.
*Source: ADR 0088; ADR 0243.*

## Consumers, endpoints and aborts

<a id="mod-25"></a>**MOD-25** — A consumer that holds an embedding client or a class-ref model longer than
one call resolves it at the call (`EmbeddingClientSource`): the context retriever, inconsistency and
merge-candidate detectors, bulk merge services, topic detector, `search_turns_semantic` and durable-rules
promotion, which answer "embeddings not configured" or promote without a vector after an uninstall. The topic
detector is published whenever a model is available and answers continue-default without embeddings, and
`memoryFeatureStatus@1` reports its state at read time; the recall judge's default model resolves `class:fast` per call (an administrator-set model stays fixed). Accepted:
one registry lookup per call; extras use the registry's client, not the graph gate's approved one; a new
consumer capturing the client at activation regresses this.
*Source: ADR 0194 item 1.*

<a id="mod-26"></a>**MOD-26** — A model adapter with a configurable endpoint declares the provider's default
host and `"$config.allowed_hosts"` in `permissions.network.outbound`; `allowed_hosts` is a setup field
(hosts or URLs, empty by default); at activation the adapter checks every endpoint it will call (base URL,
and the live URL when enabled) and publishes nothing for an undeclared host, reporting `ctx.status` `error`
"Endpoint nicht freigegeben" with a detail naming the host. Provider descriptors (`LlmProviderDescriptor`) carry fixed base URLs and are not covered. Accepted: an install
already using a custom endpoint stops publishing until the host is listed; the plugin rate limit and the
audience-host prohibition do not apply to these adapters' own clients.
*Source: ADR 0200.*

<a id="mod-27"></a>**MOD-27** — `LlmRequest.signal?: LlmAbortSignal` (the part of `AbortSignal` the contract
uses, no DOM or Node types) is optional. An adapter that can cancel passes the object unchanged to its
transport (SDK option `signal`, ending retries; `fetch` for Responses; the CLI provider ends its process);
the signal is never in the body; an adapter without cancellation ignores it, and a caller that must stop
waiting keeps its own bound. Wrappers pass it through; admission is unchanged (a cancelled context is still
refused). Accepted: cancellation depends on the adapter; an aborted call records no usage row although the
vendor may bill.
*Source: ADR 0399.*

<a id="mod-28"></a>**MOD-28** — Admin jobs with their model budgets: `PLUGIN_BUILDER_TURN` (150 calls, 20
minutes), `PLUGIN_BUILDER_AUTOFIX` (300, 30), `PLUGIN_BUILDER_PREVIEW` (60, 10, no effects),
`SKILL_VERIFICATION` (5, 5, effect `skill_verdict`), `ISSUE_PREVIEW` (3, 2, effect `draft`), each tied to its
routes in `adminJobRoutes.ts`.
*Source: ADR 0056; ADR 0059; ADR 0061; ADR 0069.*

## Gateway state

<a id="mod-29"></a>**MOD-29** — Gateway state (mode, instance halt, agent halts, ambient context provider,
uncovered-call list and listener) is module state of `modelCallMeter.ts` under no global key, and the check
in the gate slot is that module's function. A second `@idaria/usage-telemetry` copy decides nothing (default
mode, no halt, no ambient provider, never installs over the kernel's check). Setters are one-time boot
handles imported from the module path and taken before `main()` loads a plugin: `installModelGatewayMode()`
(held by `src/index.ts`), `installModelCallHalts()` (`src/execution/modelCallHalts.ts`, whose mirror factory
is itself a handle), `installAmbientExecutionContext()` (`@idaria/orchestrator`'s `plugin.ts`, taken at module
level and called on every activation). `installModelGatewayReset` resets the module's variables;
`onUncoveredModelCall` stays a diagnostic export, and a throwing listener changes nothing. The gate slot
(`Symbol.for('idaria.llm.modelCallGate')`), the model-call meter and the cost meter stay process-wide; the
kernel claims the slot at load and the boot fails if it already holds a foreign check; without a kernel the
lazy install only fills an empty slot. The wrapper record is a module `WeakSet`. The CLI profile directory is a
module variable set by the one-time handle `installCliProfile()`. A later change to the slot or meters repeats
the published-package check for its names. Accepted: the slot stays assignable by in-process code after boot;
the meters stay reachable under their keys; a second telemetry copy's readers report no halt and `observe`.
*Source: ADR 0442 items 3, 11; ADR 0450.*

## Gateway mode and model work

<a id="mod-55"></a>**MOD-55** — The kernel sets the gateway to `enforce` at boot before any plugin can call a model;
`MODEL_GATEWAY_MODE` and `PLUGIN_EGRESS_MODE` are not read. Admin jobs and maintenance runs are rows in `model_work_runs`
(core migration `0089`, kinds in `modelWorkKinds.ts`): `GET /api/v1/admin/model-work?limit` (default 50, at most 200)
lists the newest; `POST /api/v1/admin/model-work/:id/cancel` cancels a running admin job (`404
model_work.not_running` otherwise), after which its next model call fails.
*Source: ADR 0017.*

## Embedding provider administration

<a id="mod-56"></a>**MOD-56** — `GET /api/v1/admin/embedding-provider/status` answers from the registry alone:
`capabilityPublished`, `activeProviderId`, `activeModel`, `installedProviderIds` and `memoryFeatures` (`factExtractor`,
`topicDetector`, `scratchReaper`: `active | disabled`; `providerId`; per disabled feature a reason from the closed set
`no_llm_provider`, `no_embedding_provider`, `no_graph_pool`, `disabled_by_config`, `plugin_inactive`,
`no_batch_job_registry`; English `detail`). Without `memoryFeatureStatus@1` all three are `plugin_inactive`. `/health`
counts an active adapter without a published client as embeddings off.
*Source: ADR 0080.*

<a id="mod-57"></a>**MOD-57** — `POST /api/v1/admin/embedding-provider/reactivate` (no body) shares `/switch`'s
serialisation (`409 embeddingProvider.switch_in_progress`): `409 no_active_provider`; `409
corpus_not_empty` when the current tenant's count is above 0 (`vectorsToDiscard`, `columnDimensions`; `/switch` refuses the active provider with `409 already_active`); otherwise
deactivate, activate, then re-evaluate the gate with `allowEmptyColumnMigration: true`, `allowDestructiveMigration:
false` (no re-evaluator: `gateReevaluated: false`, `gateWarning`). Another tenant's vectors or an uncountable corpus
pass the 409; the gate then blocks a width mismatch (route still succeeds) when `auto_migrate_vector_columns` is false or
the table-wide check finds vectors or cannot tell (MOD-59), and a same-width model change past the cooldown clears the
tenant's vectors for re-embedding (a failed or capped clear stays owed and the backfill resumes it). An activation that throws is retried once: `500 reactivate_failed` (`capabilityPublished`, `gateReevaluated:
false`); a throwing re-evaluation is `500 gate_reevaluation_failed` and the graph keeps the previous verdict, unless the
backfill sync threw, which turns vector writes off. Success
returns `reactivated`, `capabilityPublished`, `gateReevaluated`, `gateWarning?`, `dedupThreshold` and the `GET /` snapshot.
*Source: ADR 0080.*

<a id="mod-58"></a>**MOD-58** — `GET /api/v1/admin/embedding-provider` adds `capabilityGap` (`no-active-provider`,
`missing-credentials`, `missing-weights`, `weights-ready-reactivate` when the active keyless adapter has complete weights
and is the only installed provider, else `not-published`), `widthCollision` (`providerDimensions`, `columnDimensions`, `columnsEmpty`; `null` =
not countable, and no rebuild is offered), `installableProviders` and `dedupThresholdProvenance` (`default`,
`recommended`, `admin`). `/switch`, and `/reactivate` only when a client got published (else `dedupThreshold: null`), reconcile `process_dedup_threshold` with the new provider and mark it
in `_process_dedup_threshold_recommended_by` (reasons `applied`, `unchanged`, `cleared`, `admin-set`, `no-recommendation`,
`no-knowledge-graph`); an administrator value is never overwritten; uninstalling a provider removes its recommended value;
the value applies at the knowledge graph's next activation.
*Source: ADR 0080.*

<a id="mod-59"></a>**MOD-59** — The vector columns are shared by every tenant, so the non-destructive rebuild's emptiness
check is table-wide (no `tenant_id` predicate) and is taken again inside the DDL transaction after `LOCK TABLE … IN SHARE
ROW EXCLUSIVE MODE`; a probe that cannot be taken is `emptiness-unknown` (retryable, never `corpus-not-empty`). The rebuild holds the global advisory lock `LOCK_NS_COLUMN_REBUILD` (4401, key
`vector-column-migration`) before the tenant lock, both try-locks. A hand-written width migration takes neither lock and
runs with the kernel stopped.
*Source: ADR 0121.*
Tested by: `test/embeddingColumnMigrationGuard.test.ts` › refuses when ANOTHER tenant holds the vectors — Cato-Audit Runde 5 / OM-98 · FAILS CLOSED when emptiness could not be established · aborts without DDL when vectors appeared after the pre-lock check · serialises the rebuild on a key no tenant owns
Tested by: `test/embeddingModelGateMigrationGuards.pg.test.ts` › refuses the non-destructive rebuild when a NEIGHBOUR tenant holds vectors · serialises the rebuild on a GLOBAL key, so two tenants cannot race

## Transcription provider state

<a id="mod-60"></a>**MOD-60** — The kernel publishes `transcriptionProviderState@1`: `ready` (`transcription` published),
`not_configured` (an installed adapter publishes nothing), `not_installed`; the agent runtime lists it under
`optional_requires` so `transcribe_recording` names the next step. The OpenAI adapter without a key reports `ctx.status`
`needs_action` "Nicht konfiguriert"; its `verifyConnection` probes `GET /v1/models` and is `inconclusive` without a key or
for an undeclared host. A switch whose target publishes nothing answers `409 transcriptionProvider.target_unavailable`
with `previousProviderId` (`null` when none was active) and `restoredProviderId` (`null` when nothing was restored,
including a failed rollback of an active provider); a rollback that throws (e.g. a registry write) is `500
transcriptionProvider.switch_failed` with empty `details`.
*Source: ADR 0087.*

## Usage dashboard

<a id="mod-61"></a>**MOD-61** — Subscription rows are counted by the exhaustive source list `SUBSCRIPTION_SOURCES`
(`claude-cli` for CLI chat turns, `claude-cli-completion` for completions; `referenceCostUsd`, `subscriptionCalls`), never
a prefix; skipping self-recording providers is by provider id. The buffered agent-runtime path writes one row per model
call with the provider that answered; plugin `ctx.llm` writes `plugin <id>`; Builder turns open a turn scope
(`builder:<draftId>`). Dashboard: `bucket=hour` needs `since`; `since` rounds down to the bucket start in `tz`; a zone
Postgres does not know falls back to UTC; the series has no gaps; `bySource` folds `helper builder-*` into one row (`group:
'builder'`, `members`) and, from 12 rows on, folds all after the first 10 (`BY_SOURCE_LIMIT`) into `other` (11 rows
stay as they are). The EUR rate is awaited at most 1.5 s, else
`fx: null`; `USAGE_FX_DISABLED=true` turns the fetch off.
*Source: ADR 0088.*
