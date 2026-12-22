# Models — rules (contract, catalog, fallback, credentials, hints, subscriptions)

<!-- Part 1 of the models spec. Parts: models.md (model contract, model catalog, fallback,
provider credentials, hints, subscription logins), models-gateway.md (model gateway and pools,
embeddings consumers, transcription, usage and pricing, aborts, rules deferred here), models-subscription.md
(subscription CLI: login, spawn, loopback boundary, CLI turns). Rule ids are unique across the parts. -->

**Code:** `kernel/packages/llm-provider-api`, `kernel/packages/llm-provider`,
`kernel/packages/llm-adapter-*`, `kernel/packages/embedding-adapter-*`,
`kernel/packages/harness-embeddings`, `kernel/src/platform/builtinLlmProviders.ts`,
`…/llmProviderManifest.ts`, `…/modelCatalogSync.ts`, `…/claudeCliAdapter.ts`, `…/cliBackendDetector.ts`,
`…/cliAuthService.ts`, `…/harness-agent-runtime/src/{streaming.ts,cliSpawnGate.ts,cliChatAgent.ts,registry/modelPolicy.ts}`,
`kernel/src/routes/adminEmbeddingProvider.ts`, `kernel/src/routes/adminProviders.ts`
**Decisions:** [ADR-0083](../adr/0083-neutral-llm-contract-and-wire-format-adapters.md) one neutral LLM contract,
[ADR-0003](../adr/0003-capability-based-multi-provider-middleware.md) capability-based kernel,
[ADR-0017](../adr/0017-model-gateway-and-execution-contexts.md) model gateway and execution contexts,
[ADR-0486](../adr/0486-native-openai-speaks-the-responses-api.md) native OpenAI on the Responses API

## The model contract

<a id="mod-1"></a>**MOD-1** — Three layers: `@idaria/llm-provider-api` is the contract (neutral DTOs,
`LlmAdapter`/`LlmAdapterRegistry`, `LlmProviderDescriptor`, model types); `@idaria/llm-provider` is the
runtime (adapter registry, provider catalog, factory, pool, model registry) and imports no vendor SDK;
`@idaria/llm-adapter-*` packages hold SDKs and wire mapping. Importing `@anthropic-ai/sdk` or `openai` is an ESLint error except in
`packages/llm-adapter-anthropic` and `packages/llm-adapter-openai`; `npm run lint` covers `src/` and the package
sources it lists (not `test/`, not every package, e.g. `conductor-core`), so tests may import a vendor SDK;
other adapters (the ChatGPT subscription's Responses over SSE, embeddings, transcription) write their requests by hand. Adapters are keyed by wire format (`openai-compatible`, `anthropic`,
`claude-cli`, `openai-responses`); a provider on an existing format is a descriptor only (id, label,
`baseURL`, `quirks`, `policy`, models, optional `discovery`) from a manifest's `llm_provider` block or the
built-ins; vendor deviations are `ProviderQuirks` (`maxTokensField`, `dropToolChoice`, `checkBaseResp`,
`extraBody`, `api`, [MOD-62](#mod-62); `extraBody` never sets `model`, `messages`, `max_tokens` or `max_completion_tokens`, which stay the
caller's). `resolveLlmProvider` looks up the adapter for the descriptor's format (a missing adapter
throws) and calls `build()`, returning the raw provider or `undefined` when a needed credential is missing;
usage tracking is layered by the caller.
*Source: ADR 0083.*

<a id="mod-2"></a>**MOD-2** — The agent runtime keeps its Anthropic-shaped internal format and translates only
at the provider boundary (`toLlmRequest`, `fromLlmResponse`). Every provider calls `admitModelCall(operation)`
before reaching its backend, once per `complete()` and once per `stream()` (its own retries are one call);
the function lives in the contract package and the host installs its behaviour. Gate refusals
(`ModelCallNotCoveredError`, `ModelCallRefusedError`, `LlmScopeRequiredError`) are never retried and never
become a helper's silent fallback; the security screener rethrows one (`isModelCallNotCovered`) instead of
reporting the turn `unscreenable`. The contract is versioned (`LLM_PROVIDER_API_VERSION`, major `2` since the
`ModelRole` members became `agent`, `helper`, `factCheck`; `2.1.0` added `ProviderQuirks.api`): major on a breaking change to an exported type, minor on
an addition. Accepted by the maintainers: every request crosses two mappings; vendor
previews pass through `LlmRequest.betas`; a third-party adapter that does not call `admitModelCall` runs past
the gateway undetected.
*Source: ADR 0083.*

<a id="mod-62"></a>**MOD-62** — The `openai-compatible` adapter calls one of two OpenAI endpoints, chosen per provider
by `quirks.api` (manifest `quirks.api`, `chat-completions` or `responses`, anything else is a manifest error). Absent,
the provider `openai` calls the Responses API and every other id Chat Completions; the built-in `openai` descriptor sets
`responses`, and the provider is stamped `openai`. On the Responses API: `system` → `instructions`, tool calls and
results are `function_call`/`function_call_output` items, function tools always carry `strict` (default `false`),
`maxTokens` → `max_output_tokens` (raised to 16, the API's minimum, so a classifier's 8-token budget is not a 400),
`effort` → `reasoning.effort` on reasoning models only, and `store: false` on every request, which `extraBody` cannot change (nor `model`, `input`, `instructions`, `max_output_tokens`, `stream`).
`dropToolChoice` and `extraBody` apply to both endpoints, `maxTokensField` and `checkBaseResp` to Chat Completions
only. Reasoning items are not echoed back. A streamed `response.failed` is thrown with its code (`server_error`
retryable, `rate_limit_exceeded` a rate limit); `response.incomplete` for the output cap ends as `max_tokens`. The
reasoning-model allowlist (`isOpenAiReasoningModel`) covers the o-series and `gpt-5` onwards; the ChatGPT subscription
adapter shares it, so gpt-6+ models there also get the effort and lose a non-default `temperature`.
*Source: ADR 0486.*

## Model catalog

<a id="mod-3"></a>**MOD-3** — A model's key is `<provider>:<modelId>`; the adapter receives only the bare
`modelId`. Classes `fast`, `balanced`, `frontier`; roles map to a default class (agent, helper,
codegen → frontier; classifier, factCheck → fast; preview → balanced); builder slugs `opus`, `sonnet`,
`haiku` (and `fable`) are aliases. On every registration (kernel and plugin models together): unique ids,
globally unique aliases, no alias equal to an id, nothing starting with `class:`, exactly one `classDefault`
per class per provider with several models; a violation throws. The registry ships empty; the app registers
the built-ins (Anthropic, OpenAI, Mistral, `claude-cli`, experimental `openai-chatgpt`) before any plugin
activates; MiniMax comes only as a plugin. `resolveConfiguredModel` is the one resolver for configured refs;
a class ref is never passed raw; a provider serving no model of the class falls to the first served class in
the order frontier, balanced, fast, then any model it serves. Prices live in `@idaria/usage-telemetry`.
*Source: ADR 0082.*

<a id="mod-4"></a>**MOD-4** — A descriptor may declare `discovery` rules; `modelCatalogSync` asks the
vendor's list-models API through the adapter's `listModels()` and applies `include`/`exclude` and ordered
`classify` rules naming a family, never a version (the newest match holds the rule's aliases, rule order is
the class-default preference, dated snapshots collapse onto their undated twin, retired ids drop). The static
list is the offline seed; an `empty` or `failed` run keeps the previous set; `listModels()` throws on auth or
network failure. Triggers: boot (not awaited), a verified key, `POST
/api/v1/admin/providers/:id/refresh-models`, and `LLM_MODEL_DISCOVERY_INTERVAL_MS` (default 6 h, 0 = boot
only); changed class defaults call `onDefaultsChanged`. Missing capabilities come from the seed entry, then
the rule, then conservative defaults. Accepted: `class:frontier` can change without a deploy within 6 hours;
the nearest-class fallback can run a `class:fast` request on a frontier model; the built-in descriptors
duplicate the provider plugins' blocks and are synced by hand.
*Source: ADR 0082.*

## Model policy and fallback

<a id="mod-5"></a>**MOD-5** — `agents.model_policy` holds `{ primary: 'auto' | ModelRef, fallback: 'none' |
'auto' | ModelRef }` (default `auto`/`none`; an unrecognised shape reads as default). `validateModelPolicy`
gates writes: the provider is registered and has a credential (or is keyless), the model is in the catalog,
a named effort is one the model declares, fallback differs from primary, a `claude-cli` ref is refused
(`400 model_policy_tool_incompatible`). Providers are pooled by id (built on first use, concurrent first
calls share one resolution, dropped when a key changes). The platform's per-turn routing
(`AGENT_RUNTIME_MODEL_ROUTING`) serves only agents without a model choice of their own: an explicit primary or
the agent's `model_routing.main` switches it off; the agent's own `triage` mode routes on its own models.
*Source: ADR 0081.*
Tested by: `test/agentRuntimeRegistry.test.ts` › #3469: the platform's per-turn routing serves only agents without a model choice of their own

<a id="mod-6"></a>**MOD-6** — One fallback hop per turn, before any text was forwarded; a hop to another
provider only before the turn's first model call, later iterations only within the provider; the fallback
has its own retry budget; the agent runtime builds the full fallback request (model, effort,
family-specific system prompt) and the stream layer decides only when; the buffered path follows the same
rule. A `fallback` event names provider, model and reason, and the ledger row carries the provider that
ran. Fallback only for availability failures: `auth`; `rate_limit` or `overloaded` after 5 attempts;
`unreachable`; `model_not_found`; content and tool errors never switch. A helper's same-provider fallback
takes only `model_not_found`; the agent runtime's, on the streamed and the buffered path, takes `model_not_found`,
`rate_limit` and `overloaded`, never `auth` or `unreachable` (`acceptsSameProviderFallback`). A fallback is withheld when the turn
carries images the fallback cannot read; a pinned primary that cannot be served raises
`PrimaryModelUnavailableError` (`no_fallback`, `fallback_no_vision`, `fallback_unavailable`). Per-provider
breaker (cooldown 60 s, in memory): the first provider-wide switch marks the provider; turns in the cooldown
start on their fallback; the first after it tries the primary; `model_not_found` does not open it.
*Source: ADR 0081.*

<a id="mod-7"></a>**MOD-7** — Helpers fall back to the model the agent runs this turn on
(`TurnContextValue.agentRuntimeExecution`, moved after the agent's own hop; none outside an
agent turn or when equal to the helper's own); after `model_not_found` or `auth` a helper skips
its primary for 10 minutes; transient failures hop only the run they hit. A helper's configured model must be
one its agent's policy allows (the primary's or explicit fallback's provider, no stronger class than the
primary's). CLI helpers take no such fallback. Thinking blocks travel with the messages and the receiving
adapter strips what it cannot read. Accepted: a failure after the first forwarded text fails the turn; the
answer may come from another model, visible only in the event and ledger; breaker state is per process;
`fallback: none` has no second choice; a cheap helper silently runs on the agent's model; a stale helper
configuration pays the failing request once per cooldown.
*Source: ADR 0081.*

## Provider credentials and posture

<a id="mod-8"></a>**MOD-8** — A provider's API key lives under `provider:<id>/api_key`;
`readProviderApiKey` falls back to `anthropic_api_key` (copied to the canonical key at boot, not deleted;
the env seed writes the canonical key). No credential means no provider; the pool memoises the miss until a
key is added or rotated. Keyless providers declare `policy.requiresApiKey: false` (local servers,
`claude-cli`, `openai-chatgpt`). OAuth tokens: one in-memory copy per provider per process, one refresh at a
time, the newest copy wins on restart, a terminal refresh failure parks the provider in
`reconnect_required` without retry; adapters take the bearer from `bearerProvider` per request. Rotated
tokens are written with an `oauth_updated_at` stamp to the kernel credential scope before the refresh
resolves (older copies per system function are folded in at boot); a persist failure keeps the token in
memory and is logged only when the caller passes `oauth.log`, which no kernel caller does today, so it is silent. Accepted: the legacy key has no end date (only the agent runtime's
manifest still declares it); two processes sharing a vault can both refresh.
*Source: ADR 0084; ADR 0215.*

<a id="mod-9"></a>**MOD-9** — Data-protection posture is descriptor data (`ProviderPolicy`):
`requiresAvvDisclosure` default true, `euHosted` default false, `subscriptionNotice` default false; a provider
without a policy is a third-party processor outside the EU with the Art. 28 GDPR disclosure (Anthropic
included); a consumer subscription sets `subscriptionNotice`. The flags are hints for idaria Admin and do
not change what the provider is sent.
*Source: ADR 0084.*

## Hints

<a id="mod-10"></a>**MOD-10** — Hints are optional and normalised on `LlmRequest`: `effort` (one vocabulary,
mapped to Anthropic `output_config.effort` or OpenAI `reasoning_effort`/`reasoning.effort`), `thinking:
'off'`, `outputFormat`, `cacheHints`, `ToolSpec.strict`, `temperature`, and the caller's abort `signal`. An
adapter without the concept ignores the hint and never errors (one warning for `effort` and
`outputFormat`); callers parse tolerantly. Per-model knowledge lives in the adapter as allowlists
(`supportsForcedToolChoice`, `supportsStrictTools`, `supportsThinkingReplay`, `isOpenAiReasoningModel`); an
unnamed model gets the plain request. Forced tool choice degrades to `auto` where rejected, keeping
`disableParallel`. The Anthropic adapter never forwards `temperature`. Effort levels are declared per model
and a policy naming another is refused at write time. A `ReasoningPart` is echoed unchanged by its producing
adapter and dropped by others (a block whose prefix no longer matches under the thinking-binding beta is
dropped and logged). Server tools (`ToolSpec.serverType`) are emitted only by their adapter. Cache breakpoints:
`LlmRequest.system` is a string or a list of `SystemBlock`s, each with an optional `cache` flag; blocks are
authoritative over `cacheHints.system`; `cacheHints.tools` puts the breakpoint on the last tool; one TTL per
request (`CacheHints.ttl`), because Anthropic requires longer-lived entries before shorter ones, so a request
never mixes lifetimes. One escape hatch:
`LlmRequest.betas` as documented constants. An adapter whose vendor takes only string tool results raises on
image parts. Accepted: a caller cannot tell whether a hint applied; allowlists are hand-kept and a new model
loses features until added; `outputFormat` schemas are forwarded unchecked.
*Source: ADR 0085; ADR 0399; ADR 0077 (breakpoint contract).*

## Subscription logins

<a id="mod-11"></a>**MOD-11** — Completion shape (wire format `claude-cli`): one `claude -p --output-format
json` per call, prompt on stdin, no tools, streaming or caching; a forced single tool is emulated by a JSON
schema in the prompt. Loop shape: the CLI owns the loop and reaches idaria's tools only through the loopback
MCP server. Login is a host capability: `--version` and a read-only auth probe report `loggedIn` as `yes |
no | unknown` and never trigger a login; `claude auth login --claudeai` runs from idaria Admin, code on stdin,
one login at a time; only the Claude CLI counts as subscription billing (Codex and Gemini are detected,
"needs verification"). The CLI is installed on request from the public npm registry into `CLI_TOOLS_DIR`; the
login lives at `CLAUDE_CONFIG_DIR=/data/claude-cli`; `resolveClaudeCliBin()` picks the runtime install, then
`PATH`, per spawn. The ChatGPT subscription (`openai-chatgpt`, device-code login) is experimental, off unless
`CHATGPT_SUBSCRIPTION_EXPERIMENTAL`.
*Source: ADR 0086.*

<a id="mod-12"></a>**MOD-12** — One spawn gate for both shapes (`cliSpawnGate.ts`): built-in tools off
(`--tools ""` plus `--disallowedTools`), `--permission-mode dontAsk`, `--setting-sources ""`,
`--strict-mcp-config`, `--restricted` where the CLI version has it, an empty working directory, and an
environment from an allowlist (`CLI_ENV_ALLOWLIST_KEYS`), so API-key variables never reach the child. The
gate is proven by behaviour (`cliGateLiveProbe.test.ts`, opt-in `IDARIA_CLI_LIVE_PROBE=1`) and a drift guard
on the CLI's tool inventory. Subscription calls write `token_usage` rows with `cost_usd = 0` and the vendor
figure in `reference_cost_usd`, recorded once (`SELF_RECORDING_PROVIDER_IDS`). A CLI-owned turn has 600 s
wall clock and 60 s idle (`cli_turn_seconds`, then `IDARIA_CLI_SPAWN_TIMEOUT_MS`, then the default). A
kernel tool exists for the CLI only with a spec and handler in the dispatch service; `memory` and
`get_chat_participants` are marker-only in the shared registry, and a CLI turn gets `memory` from a
turn-bound handler. The Dockerfile's build switch
`INSTALL_SUBSCRIPTION_CLIS` defaults to `false`, and the published kernel image and its pull-request check are
built with it `false`, so no released image contains a vendor CLI (redistributing it is a licence risk). A
self-host adds the CLI through the in-app install (npm into `CLI_TOOLS_DIR` on the volume; latest unless a
version is given) or a derived image built with the switch `true`, which pins `CLAUDE_CODE_VERSION`.
*Source: ADR 0086.*

<a id="mod-13"></a>**MOD-13** — Accepted by the maintainers: a consumer plan (Claude Pro/Max, ChatGPT
subscription) has no data-processing agreement under Art. 28 GDPR, so prompts built from end-user chat text
and uploaded documents go to the vendor under consumer terms; the UI warns through `subscriptionNotice:
true` (set on `claude-cli` and `openai-chatgpt`, with `requiresAvvDisclosure: false` because the stronger
warning replaces the ordinary one), the system does not block such routing, and the administrator decides whether
to route personal data through such an agent. Also accepted: every CLI release can change flags, login prompt
or tools, and only the bundled build is pinned; the completion shape has no streaming, vision or caching and
spawns per call; on macOS the login sits in the keychain and does not follow into the isolated profile, so the
administrator signs in once more in Settings ([MOD-18](models-gateway.md#mod-18)); the ChatGPT login is a grey area of the vendor's terms.
*Source: ADR 0086.*

## Embedding providers

<a id="mod-14"></a>**MOD-14** — `EmbeddingClient` (`@idaria/plugin-api`, capability `embeddingClient@1`)
has three bundled adapters of kind `model`: `@idaria/embeddings` (Ollama), `@idaria/embedding-adapter-openai`,
`@idaria/embedding-adapter-local` (in-process, no key). Exactly one provider is active. An adapter with a
`secret` field is not auto-installed; an unconfigured adapter activates and publishes nothing, and consumers
use their no-embedding paths. A provider publishes a provider-qualified `modelId` and `dimensions`, never
guessed: a known model uses its verified width, an unknown model the administrator's value or else the width of one
Ollama probe embedding at activation, run as a maintenance run (none at the boot activation; without one, or when the
probe fails or takes longer than 5 s, half the activation budget, it publishes without metadata), a contradiction
refuses to publish;
no manifest default. Without the Ollama overlay
embeddings are off and nothing fails. The local adapter fetches its weights on demand at a pinned revision
with SHA-256 digests (`paraphrase-multilingual-MiniLM-L12-v2`, 384 dimensions). Each adapter names its
`process_dedup_threshold` (0.45 local, default 0.9) and limits concurrency with the contract's wrapper
(`max_concurrent` ≤ 0 = no limit). Every `embed` passes the gateway (`gateModelService`). The kernel imports
no adapter; its catalog mirrors widths and thresholds for preview only. The local adapter runs on transformers.js 4
(onnxruntime 1.30), which ships native binaries for Linux x64/arm64, macOS arm64 and Windows x64/arm64; a model or
runtime bump keeps the vector space only after a before/after check on the pinned model (same sentence ≥ 0.998
cosine, pair scores within 0.01). Accepted: a kernel run natively on an Intel Mac cannot load the local adapter (the
images are Linux, so Docker on any Mac is unaffected).
*Source: ADR 0080.*

<a id="mod-15"></a>**MOD-15** — Switching is live and needs consent: `/api/v1/admin/embedding-provider`
deactivates the current provider, activates the target, checks that it published (else `409
embeddingProvider.target_unavailable` and rollback) and re-evaluates the gate in place (`500
embeddingProvider.gate_reevaluation_failed` is no rollback). A destructive switch (stored vectors, unknown
count, or a width mismatch) is refused without `confirmDiscardVectors: true` (`400
embeddingProvider.confirmation_required` with `vectorsToDiscard`). Plugin activation never rewrites vector
columns; `auto_migrate_vector_columns` is the administrator's switch over the confirmed path; `POST /reactivate`
answers 409 while columns still hold embeddings. Accepted: no per-agent or per-tenant embedding models; a
switch re-earns the whole corpus, full-text only until the backfill is done; the preview table can go stale;
an adapter publishing no metadata cannot be checked by the gate.
*Source: ADR 0080.*

## Tool-less CLI turns

<a id="mod-30"></a>**MOD-30** — `claude-cli` under `toolsOff` binds no memory tool, starts no loopback MCP server, writes an
mcp-config without servers and pre-approves nothing, keeps `buildCliToolGateArgv` otherwise unchanged, and its init check
expects zero idaria tools.
*Source: ADR 0043.*

## Images in tool results

<a id="mod-31"></a>**MOD-31** — The optional provider capability `toolResultImages` (`@idaria/llm-provider-api`) says a
`tool_result` may carry image parts. The Anthropic adapter sets it; unset or `false` means text only, so an OpenAI-family
wire never gets an image part in a tool result. When the agent runtime attaches one is [MCP-12](mcp-content.md#mcp-12).
*Source: ADR 0272.*

## Provider assignment and rebuilds

<a id="mod-32"></a>**MOD-32** — `POST /api/v1/admin/providers/assignment` (`applyProviderAssignment`, also used by the
subscription hand-off) refuses with `providers.unknown_plugin`, `invalid_request` (400), `not_installed` (404),
`tool_incompatible` (a `claude-cli`-wire provider for a plugin with `requiresTools`), `subscription_cli_unsupported`
(`claude-cli` for a plugin with `rejectsSubscriptionCli`, the fact check), `model_class_unavailable` (the provider serves
no model for a class ref, nor a neighbour class) and `model_provider_mismatch` (a known model of another provider), all
400. A class ref is stored verbatim; a qualified id or alias is stored as the bare `modelId`; an unknown id passes
through. A non-`anthropic` provider on the agent runtime also writes `model_routing: 'false'`. After the write: 500
`providers.dependent_rebuild_failed` (`dependentId`, `primaryApplied`), `providers.rebuild_failed` (`primaryApplied:
false`, the plugin itself stayed `errored`), with the config persisted, or `providers.apply_failed` for any other throw,
including a failed config write, so the old config may remain. `GET
/api/v1/admin/providers` gives per assignment `model` (stored ref), `resolvedModel` (resolved against the current
catalog, `null` when unset or unresolvable), `requiresTools`, `rejectsSubscriptionCli`, and per provider
`classDefaults`.
*Source: #1083 (no ADR).*

<a id="mod-33"></a>**MOD-33** — Every write of `llm_provider` (assignment route, `PATCH
/api/v1/admin/runtime/installed/:id/config`, the config branch of `PATCH …/secrets`) runs
`reactivateAfterProviderWrite`. An effective change (`?? 'anthropic'` before vs after; unset → `anthropic` is none)
rebuilds the installed dependents (`inheritsProviderFrom`: agent-runtime-extras) first, then the plugin, then its
`capturedBy` plugin (the agent runtime); a same-provider re-save still rebuilds the plugin and its capturer,
but of the dependents only those still `errored`; a provider key
written to the kernel scope rebuilds every installed LLM plugin (`llmPluginsToRebuild`). A config or secret write to a
provider plugin (manifest `llm_provider` block) rebuilds it first, then `llmPluginsUsingProvider` (the agent runtime
always; the fact check when its provider matches, default `anthropic`; extras when its own, inherited or `anthropic`
matches); a provider plugin left `errored` gets nothing rebuilt onto it (`runtime.dependent_rebuild_failed` with
`dependentId` = the provider plugin, `primaryApplied: false`). A rebuild failed when `reactivate` throws or leaves the
plugin `errored`; a failing dependent does not stop the primary, the first failure is thrown, the rest logged.
`autoAssignSubscriptionCli` handles plugins with dependents last and assigns with `deferCapturerRebuild`: the capturer of
a plugin whose step reached the rebuild (`ok` or `primaryApplied` set) is rebuilt once at the end unless its own step
reached the rebuild, even a failed one, and that failure is only logged.
*Source: #1076; #1891 (no ADR).*

<a id="mod-34"></a>**MOD-34** — The kernel reads no request locale: error `message`s are English and the UI renders by
`code`. `ProviderVerification.code` is set only for a rejected key (`providers.key_rejected`) and surfaces as
`verifyErrorCode` on the provider row, absent otherwise. `PATCH /api/v1/admin/settings` with nothing written answers
`settings.invalid_values` when a value of a known setting failed validation, else `settings.no_valid_changes`; a
rejected provider key carries a field `code` in `errors[]`: `settings.anthropic_key_format` (not `sk-ant-…`),
`settings.openai_key_format` (not `sk-…` or `sk-ant-…`), `settings.api_key_format` (other providers only: whitespace, or shorter than
`MIN_PROVIDER_KEY_LENGTH` 6, Mistral 20).
*Source: #604; #1331 (no ADR).*

<a id="mod-35"></a>**MOD-35** — The kernel provider pool listens to vault writes on the kernel credential scope only
(`createProviderPoolCredentialListener`, before the write settles): `provider:<id>/api_key` and the legacy
`anthropic_api_key` invalidate the provider and reset its breaker; `provider:<id>/oauth_access_token` invalidates only;
other leaves are ignored; a scope purge invalidates all and resets every breaker. Registering or unregistering a provider
from a plugin invalidates its id. The shared host `anthropicClient`/`llm` (plan-runner gate, LocalHelper inner calls, Teams, Builder) is re-sourced on a
change of the Anthropic key and on a reactivation of `@idaria/orchestrator` (serialised; a failed read is logged and
changes nothing); the vault read takes `provider:anthropic/api_key`, then the legacy `anthropic_api_key` (kept after the
migration), so deleting only the canonical key keeps the legacy one; with neither it falls back to `ANTHROPIC_API_KEY`,
else an unauthenticated client. Accepted: host consumers (Builder, Teams) keep the
env key after the vault key is deleted; built dynamic helpers keep their provider until rebuilt.
*Source: #1080; ADR 0215.*

<a id="mod-36"></a>**MOD-36** — `GET`/`PUT /api/v1/admin/agents/:slug/model-policy`: `PUT` answers `503
model_policy_unavailable` without a model catalog, is revision-checked, audits `agent.model_policy_change`, recomposes the
personality per family and reloads the registry (reason `model_policy`), so the next turn runs the new policy. Both
answer `deferredProvider` only without a provider pool and `primaryUnavailable` when the primary's provider is unusable
now. `effective_model` in `GET /api/v1/admin/agents` is the model the agent's turns start on: an explicit primary
on another provider when a pool is wired and that provider is usable now, else the model built on the active provider
(`null` without a live build); `effectiveModel` of the policy route stays the model `auto` resolves to. A turn whose
primary the pool cannot serve starts on the policy's fallback (receipt `fallbackUsed`, chip
`provider_fallback`); with fallback `none` or an unusable fallback it ends with the `system` notice `model_unavailable`.
*Source: ADR 0081.*

<a id="mod-37"></a>**MOD-37** — When a request replays `ReasoningPart`s the Anthropic adapter sends
`thinking.block_binding.prefix_mismatch_behavior: 'drop_block'` with the beta `thinking-binding-controls-2026-08-01`, so an
edited prefix drops the block instead of failing; a drop is logged as `prefix_binding_mismatch` (the kernel edited
the turn) or `model_binding_mismatch` (provider fallback) only when the adapter got a `log`; the host `llm` wrapper
(`createAnthropicLlmProvider`) does not pass its own `log` on, and the Builder and helper hydration build the adapter
without one, so their drops go unlogged. Earlier turns are replayed as text
(`maskPriorTurnsForWire`), so no reasoning block crosses a turn.
*Source: ADR 0085.*

<a id="mod-38"></a>**MOD-38** — The `503 management_layer_unavailable` of `GET /api/v1/admin/agents` carries `cause`:
`no_llm_access` (no provider has a key, OAuth or CLI login), `no_assignment` (one has, but not the agent runtime's
`llm_provider`), `unknown`. Computed from the same credential verdicts as the providers page without a network probe,
shared for 8 s (`READINESS_CAUSE_MEMO_MS`); a rejected computation answers `unknown`; without the dependency the payload
has no `cause`.
*Source: #1000 (no ADR).*

<a id="mod-39"></a>**MOD-39** — Every reactivation of `@idaria/orchestrator` (key save, provider switch, OAuth login, setup
editor) rebinds the kernel tools and the dynamic agents' tools onto the live chat agent and the live agent registry
(`createAgentToolRebinder`), also after a keyless first boot; the domain tools come from the live runtime, not the boot set.
*Source: #1345; #1358 (no ADR).*
