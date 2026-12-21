# Plugin platform — rules (blueprint plugins, graph services, SDK and package contract)

<!-- Part 2 of the plugin-platform spec; see plugin-platform.md for the list of parts. -->

**Code:** `kernel/src/execution`, `kernel/src/platform/blueprintDatabase.ts`,
`kernel/src/platform/blueprintUninstallGuard.ts`, `kernel/src/platform/boundedGraphServices.ts`,
`kernel/src/platform/graphBoundaryImplementers.ts`, `kernel/src/platform/borrowedPool.ts`,
`kernel/src/platform/sqlTableGuard.ts`, `kernel/src/platform/kernelSqlRelations.ts`,
`kernel/src/platform/memoryTrees.ts`, `kernel/src/plugins/envSeededConfig.ts`,
`kernel/src/plugins/coreCompat.ts`, `kernel/packages/plugin-api`, `kernel/assets/boilerplate`
**Decisions:** [ADR-0015](../adr/0015-agent-archetypes-and-archetype-plugins.md) agent blueprints,
[ADR-0044](../adr/0044-plugins-read-the-graph-through-bounded-services.md) bounded graph services,
[ADR-0049](../adr/0049-plugin-api-semver-snapshot-and-compat-core.md) plugin-api versioning,
[ADR-0462](../adr/0462-the-code-says-helper.md) helper, plugin-api 2.0.0,
[ADR-0469](../adr/0469-the-check-of-an-answer-is-the-fact-check-in-code-and-its-plugin-a-new-id.md) fact check in code, [ADR-0475](../adr/0475-the-fast-lane-is-spelled-fast-lane-in-code-its-plugin-keeps-its-id.md) fast lane in code, [ADR-0478](../adr/0478-the-code-that-runs-an-agents-turns-is-the-agent-runtime.md) agent runtime in code

## Blueprint plugins

<a id="plg-23"></a>**PLG-23** — Every action of a blueprint plugin's process (model turns, posts,
direct messages, card updates, checks, deliveries) needs a kernel execution authorization under a
bounded execution scope: deadline, budget (actions and model calls, at most 1,000,000), run counter
and allowed targets (at most 2,000), lifetime at most 365 days. Only the plugin that delivers the
agent's blueprint is answered, and only about its own processes and scopes; without a database
`agentTurn@2` refuses (`not_authorized`, `unavailable`). Execution grants (`protocol_dispatch`,
`followup_scheduling`, `followup_reminders`) live only while their scope is open.
*Source: ADR 0015.*

<a id="plg-24"></a>**PLG-24** — A blueprint plugin owns its database: schema `plg_<plugin id>`, a
runtime login role limited to that schema and a migration role that owns schema and tables, reached
only through `ctx.sql`; kernel tables are unreachable. Setup failure fails the activation
(`no_database`, `postgres_too_old` below PostgreSQL 16, `cannot_create_roles`, `not_isolated`,
`login_failed`); the plugin never runs with more. A blueprint plugin never gets the shared pool:
`graphPool` throws `SharedPoolRefusedError` whatever it declares or the administrator granted, and then it
gets no `ctx.sql` either. An update that moves a blueprint's database needs confirmation. Accepted: an
instance without `CREATEROLE` or PostgreSQL 16 cannot run a blueprint plugin with a database, and only the plugin's own prefixed tables, types and routines in `public` (not those
under another plugin's longer prefix) move into its schema at setup, owned by the migration role and granted to the
runtime role.
*Source: ADR 0015; ADR 0166.*

<a id="plg-25"></a>**PLG-25** — Installing a blueprint plugin needs explicit confirmation that a new
kind of agent is added (`confirm_blueprint: true` → `confirmedBlueprint`; else `409
install.blueprint_confirmation_required` with the descriptor in the params). Uninstalling one is
kernel-guarded before the plugin's own `onUninstall`, while it is still installed: every enabled agent
of the blueprint runs the end-of-service procedure (the plugin ends its processes, outcome recorded;
message subscriptions end; scopes end and reservations are released; one `system` notice per home
chat through the outbox, never under the agent's bot; audit) and is then disabled, never
converted or deleted; afterwards every remaining scope and reservation of the plugin is revoked; plugin
jobs stop on deactivate. The guard never throws. The plugin's own tables keep their last state.
*Source: ADR 0015.*

## Graph services

<a id="plg-26"></a>**PLG-26** — Raw graph services are held only by `GRAPH_BOUNDARY_IMPLEMENTERS`, a closed
set honoured only for catalog origin `bundled`: the providers `@idaria/knowledge-graph-neon`,
`@idaria/knowledge-graph-inmemory`, `@idaria/memory`, `@idaria/memory-postgres` and the boundary
implementers `@idaria/orchestrator`, `@idaria/orchestrator-extras`. An upload claiming one of these ids
gets the bounded form. A provider reading back its own registration gets it unchanged; every other
plugin gets the bounded form of `knowledgeGraph`, `processMemory`, `memoryStore`, `topicClustering` and
`entityRefBus`, and only an implementer may `replace` them (`GraphServiceRefusedError`, `kernel-only`).
Outside a turn plugins get no tenant read; a future need comes with a manifest permission and an ADR.
*Source: ADR 0044.*

<a id="plg-27"></a>**PLG-27** — `knowledgeGraph@1`: every contract method is classified in
`KG_METHOD_ACCESS` (the compiler forces a class for a new method); provider methods beyond the
contract are unreachable. `stats` passes. `findEntities` outside a turn or in `off`/`enforce` returns
all hits; in a context-bound turn only entities no turn captured plus entities captured by a turn the
boundary admits; inside a turn without the kernel's boundary only uncaptured entities. Turn reads
(`searchTurns`, `findEntityCapturedTurns`, `searchTurnsByEmbedding`, `getSession`, `getNeighbors`) go
through the turn's boundary. Plans: only inside a turn and only the turn's own chat; another
scope's plan reads as missing and a write throws `out-of-scope`; `listPlansForScope` answers only in
`off`/`enforce` for the own chat. Kernel-only methods (curated memory and its ACL, purges,
topics, review queues, datasets, run traces, `ingestTurn`, `listSessions`, `listRecentPlans`, channel
identities) throw `kernel-only`. `topicClustering@1` is kernel-only.
*Source: ADR 0044; ADR 0167.*

<a id="plg-28"></a>**PLG-28** — `processMemory@1` reads see what `query_processes` sees (this agent's
processes; none in a context-bound `enforce-strict`/`members` turn); an edit of a process the turn may
not read is `not-found`; writes land only in this agent's scopes, inside a turn (`out-of-scope`
otherwise); the creator is the turn's caller. No boundary set fails closed: turn, session, neighbour,
plan and process reads throw `no-boundary`, `boundTurnSearch` answers nothing, and process tools return
nothing (public MCP endpoint included); a turn whose boundary box is empty counts as no boundary.
`entityRefBus@1`: `publish` passes (the bus tags the ref with the calling turn and drops it outside
one); `beginCollection` is `kernel-only`.
*Source: ADR 0044; ADR 0257.*

<a id="plg-29"></a>**PLG-29** — `memoryStore@1` never reaches the private trees (`private`, where
every plugin's `ctx.memory` lives, `agents`, `contexts`, `sessions`, `chat-sessions`, `ui-prefs`,
`_plugin-trees`) or loose files at the root (a root listing is allowed and shows only readable trees).
Reads: `core`, the `_*` trees and the plugin's own trees; writes: only its own trees; this holds in and outside a
turn, and tree names compare case-insensitively (private-tree and ownership checks included). A plugin declares
trees in `permissions.memory.trees` (lower-case slugs `^[a-z0-9][a-z0-9_-]{0,62}$`; private, `core` and
`_*` names are dropped). Another plugin's or an undeclared tree is refused (`MemoryPathError`, naming
the tree at most). The first plugin to use a declared tree claims it (`/memories/_plugin-trees/<tree>.json`,
`{ pluginId, claimedAt }`); claims are serialised in process and by the store's unique path across
processes; an unreadable record owns the tree for nobody; a confirmed ownership is cached until
restart; uninstall keeps the record. Legacy row: `pairings` → `@idaria/channel-telegram`. Accepted:
first come, first served, with no release UI (an administrator deletes the record); a tree that already held data
with no record is adopted with its data by the first declarer.
*Source: ADR 0256; ADR 0044.*

<a id="plg-30"></a>**PLG-30** — `BOUNDARY_ONLY_SERVICE_NAMES` (`contextRetriever`,
`sessionBriefing`, `palaiaExcerpt`, `bulkPromotion`, `bulkInconsistencyDetect`, `bulkMergeDetect`,
`bulkExcerptMergeDetect`, `inconsistencyDetector`, `mergeCandidateDetector`, `nudgeProviders`,
`graphLifecycle`, `chatContext`) are `kernel-only` for every plugin that does not hold raw graph
services; the plugin sees `ServiceNotDeclaredError`, also on `replace`. Per-turn helpers of the same
provider (`captureFilter`, `factExtractor`, `topicDetector`, status services) stay declarable. A plugin
that needs recall gets a bounded form and an ADR first. Accepted: `provide` stays ungated for bounded
names, so on a host without a provider a plugin may register one itself.
*Source: ADR 0257; ADR 0044.*

<a id="plg-31"></a>**PLG-31** — `graphPool` has no bounded form: it needs a declaration, `permissions.sql`
and an administrator grant. Every plugin whose catalog origin is not `bundled` gets it behind the SQL table
guard: a frozen facade offering only `query`, `connect`, `end` (pool) and `query`, `release` (client);
`end()` of a borrowed pool and `query` after `release()` throw `PoolLifecycleError`. The guard
tokenises the statement (skipping comments and string literals), compares every identifier case-folded
with `KERNEL_SQL_RELATIONS` and refuses the whole statement on one hit (`SqlTableRefusedError`) before
Postgres sees it. It also refuses unterminated strings, quoted identifiers or comments, dollar quoting,
`U&` escapes, `DO`, `CREATE [OR REPLACE] FUNCTION|PROCEDURE`, `SQL_TEXT_FUNCTIONS` (`query_to_xml`,
`table_to_xml`, `ts_stat`, `crosstab`, `dblink`, …), `REFUSED_SQL_NAMES` (`standard_conforming_strings`,
`backslash_quote`, `set_config`, the `pg_stats*` and `pg_statistic*` views, `pg_notify`), `LISTEN` /
`NOTIFY`, non-string query text and submittables. The checked text runs: the query config is copied
into a frozen plain object. Plugin-owned kernel tables are usable only by their plugin
(`@idaria/channel-teams` → `teams_chat_refs`, `teams_attachments`; `@idaria/dev-platform` → the
nine `dev_*` tables); a `plg_…` name outside the plugin's own namespace is refused.
`kernelSqlRelations.test.ts` fails when a kernel relation is missing from the list.
*Source: ADR 0255; ADR 0044.*

<a id="plg-32"></a>**PLG-32** — Accepted by the owner: a plugin column or alias named like a kernel table
is refused (rename it); the guard does not contain a hostile upload in the kernel's process (it can
read the connection string and open its own pool); it reads names, not meaning (a kernel function no
migration created, an extension function running SQL text, or catalog views like
`pg_stat_activity` and `information_schema` stay reachable); plugin-owned rows are keyed by an id that
is no secret. In a context-bound `enforce-strict`/`members` room the plan runner finds no earlier
plans and `findEntities` drops entities only another chat captured; a job calling
`searchTurns` gets an error.
*Source: ADR 0255; ADR 0044.*

<a id="plg-33"></a>**PLG-33** — An entity's `system`, and the system prefix of every id in a fact's
`mentionedEntityIds`, must be one of the plugin's `permissions.graph.entity_systems`, and a fact's
`factId` must be a fact id; otherwise the write throws `KgEntityNamespaceError` and nothing reaches the
graph. With no declared system every entity and every fact is refused; an empty batch passes. One
function, `entityWriteGuard`, serves the `ctx.knowledgeGraph` accessor (present only with a declared
system) and the bounded service. Kernel namespaces are never an entity system: `session`, `turn`,
`plan`, `planstep`, `user`, `mk`, `excerpt`, `inconsistency`, `merge`, `excerpt-merge`, `topic`, `run`,
`agent`, `tool`, `fact`, `process`, `dataset`, every channel kind, and any value with a colon; the
loader drops them. `odoo` and `confluence` are declarable; no system belongs to one plugin. Raw-service
holders are not bound. Accepted: any plugin may declare `odoo` or `confluence` (the administrator, who sees
the declaration before install, is the bound); a fact's `sourceTurnId` is not checked.
*Source: ADR 0167; ADR 0169.*

## Environment seeds

<a id="plg-34"></a>**PLG-34** — Boot-seeded plugin settings follow `applyEnvSeeds`, with ownership in the
hidden config key `_env_seeded` (a corrupt marker owns nothing). A variable counts as unset when absent
or blank. Set variable and boot-owned key → the variable's value; set variable and a differing administrator
value → the value stays and the boot logs that the variable is ignored; unset variable and boot-owned
key → the key is removed, or the seed's `fallback` is written and recorded. Before the marker existed a
value equal to the built-in default or to the set variable counts as boot-owned. Seeds are strings and
run on first install and every boot (`reconcileEnvSeeds`): memory (`seed_dir` with fallback the resolved
`MEMORY_SEED_DIR` default, `seed_mode`), embeddings (`ollama_base_url`, `ollama_model`, `max_concurrent`
with fallback `2`), orchestrator-extras (`fact_extractor_model`, `topic_classifier_model`, both from
`TOPIC_CLASSIFIER_MODEL`, and the topic thresholds), knowledge-graph-neon (the four
`GRAPH_EMBEDDING_BACKFILL_*`). Accepted: on an install without the marker, a model or threshold that differs from both the built-in default
and the current variable counts as the administrator's, so a changed variable is logged as shadowed, not applied;
an administrator who saved exactly the default before the marker is
treated as not having chosen; an editor replacing the whole config drops the marker.
*Source: ADR 0193; ADR 0264.*

## plugin-api and the SDK packages

<a id="plg-35"></a>**PLG-35** — SemVer of `@idaria/plugin-api` is over its exported type surface:
removing or renaming a symbol, adding a parameter, narrowing a type or making an optional field required
is a major; adding a symbol, widening a type or making a required field optional is a minor; every change
gets a `CHANGELOG.md` entry. `api-snapshot/plugin-api.d.ts.snap` holds every emitted declaration
(comments stripped, whitespace collapsed, files in sorted order); `test/apiSnapshot.test.ts` regenerates
it from `src/` into a temporary directory and fails on any difference; an intended change runs `npm run
api:update` and bumps the version. `channel-sdk`, `plugin-ui-helpers` and `llm-provider-api` follow the
same rule without a snapshot. A published version is immutable in content.
*Source: ADR 0049; ADR 0405 item 6.*

<a id="plg-36"></a>**PLG-36** — `compat.core` is a semver range over the host's plugin-api version,
default `>=1.0 <2.0`, prereleases included; an invalid range is refused (`invalid_range`). Every ingest
refuses a mismatch with `409 package.incompatible_core` before storing; `InstallService.create` refuses
`409 install.incompatible_core`; profile apply and the boot of installed plugins are not gated.
`MINIMUM_STARTABLE_VERSIONS` lists published versions the host admits but cannot start (today
`@idaria/integration-odoo` 0.2.1, `@idaria/agent-odoo-hr` 0.2.8, `@idaria/agent-odoo-accounting` 0.1.4,
`@idaria/agent-confluence` 0.3.3, `@idaria/agent-facilitator` 1.0.0); refused `below_minimum` at ingest,
and the tool runtime's `assertStartable` runs before `activate()`. Accepted: major 1 holds only while
every change is additive; plugins raise their floor by hand; the list is hand-kept; an installed plugin
whose range no longer admits the host still boots and fails at first use.
*Source: ADR 0049.*

<a id="plg-37"></a>**PLG-37** — Exactly four SDK packages are published to npm: `@idaria/plugin-api`,
`@idaria/channel-sdk`, `@idaria/plugin-ui-helpers`, `@idaria/llm-provider-api`
(`.github/scripts/sdk-packages.mjs`). They are not `private`, declare `repository`, `publishConfig`
(`access: public`, `provenance: true`), licence MIT and `files`; a tarball holds only `dist/` JS and
declarations, `package.json`, `README.md`, `LICENSE` and (plugin-api) `CHANGELOG.md`; no `dependencies`,
no lifecycle scripts, every peer has a range. No other package is published. A plugin needing a symbol
from another kernel package gets it moved into one of the four in a kernel PR of its own
(`idaria-ui-support` is the one exception). Plugins consume them as exact `devDependencies` plus
`peerDependencies`, bundlers keep them external, ZIPs carry no `node_modules`; the exact plugin-api
version equals the lower bound of `compat.core`. The kernel never installs from npm: the image carries
the workspace packages and exposes them to uploaded packages. `scripts/plugin-sdk-setup.mjs` stays until
no plugin repository uses it. Accepted: the content check enforces a bump, not its kind; a plugin can
use a host feature only after the release containing it is published.
*Source: ADR 0405 items 1–2, 7–10.*

## The capability-plugin package contract

<a id="plg-38"></a>**PLG-38** — The package contract of every capability plugin is
`kernel/assets/boilerplate/integration/CLAUDE.md` (ten points); `tool/CLAUDE.md` names the
differences. `PluginContext` is duplicated in the package's `./types.ts` and the package compiles
standalone, so a breaking change to `PluginContext` is carried into both boilerplates, both reference
plugins and every external plugin. A manual integration copy requires `API_TOKEN` (secret) and
`base_url` (URL). Its entry point exports `verifyConnection` for the authenticated `/ping` after
activation (PLG-138). Generated integrations use their own setup fields and omit this example probe.
Accessors: `ctx.agentId` readonly string; `ctx.secrets.get` /
`require` / `keys` async; `ctx.config.get<T>` / `require<T>` sync; `ctx.log(...args)`. `package.json`
`name` and `version` equal the manifest's (checked at ingest); `"type": "module"`, `main`, peers and
`"private": true` are convention; the runtime entry is manifest `lifecycle.entry`. `tsconfig.json` uses
`NodeNext`, `strict`, nothing outside the package. The ZIP holds runtime artefacts only. Tools register
through `ctx.tools.register`; `activate(ctx)` returns `{ close }`. No system prompt, `AGENT.md`, persona
keys or `prompt_partial` skills. Input schemas are converted by `z.toJSONSchema` (unions → `anyOf`,
discriminated unions → `oneOf`, intersections → `allOf`, records → `additionalProperties`, tuples →
`prefixItems`). Budgets: `activate` 10 s, `verifyConnection` 5 s, `close` 5 s. `scripts/build-zip.mjs`
writes `out/<id>-<version>.zip`. The contract itself imports nothing from the kernel packages, its
examples included; it lists the conversion per Zod type, and a type `z.toJSONSchema` cannot represent
becomes `{}`.
*Source: ADR 0060 points 1–10.*

<a id="plg-39"></a>**PLG-39** — Two reference plugins live in the repository:
`kernel/packages/agent-reference-maximum` (kind `integration`, every plugin-API pattern,
`INTEGRATION.md` as index, `is_reference_only: true`) and `kernel/packages/agent-seo-analyst` (kind
`tool`, installable). A manifest with `is_reference_only: true` stays out of the catalog (detail `404
store.plugin_not_found`), out of activation and is never a capability. Both run in CI: `npm run
check:integration-md` validates the file references of `INTEGRATION.md`, and `npm run manifest:i18n:check`
fails when an in-tree manifest text (`identity.description`, `setup.guide`, field `label`, `help`,
`pattern_hint`, enum labels) is not an `{ en, de }` map; Hub packages only warn, once per version.
*Source: ADR 0060; ADR 0159.*

<a id="plg-40"></a>**PLG-40** — The Dev Platform is a plugin in its own repository
(`byte5ai/idaria-dev-platform`), not gated but absent: no import, route, config key or i18n key here,
and the `ctx.devJobs` accessor is gone. What a plugin needs is built as a generic feature: plugin
navigation (`ctx.uiRoutes.registerNav`, served by `GET /api/v1/ui/navigation`, labels resolved on the
server per locale, every field validated as untrusted), administrator-granted public paths, plugin-owned SQL
migrations in the ZIP, disposal of routes and services on deactivation, a plugin UI host and the
plugin-api snapshot. The plugin owns its images, compose overlay, runner protocol and API types. The
historical kernel migrations 0022–0030 still create the `dev_*` tables, which the kernel lists as
plugin-owned, and migration 0154 follows the glossary there: it rewrites
`dev_job_gates.principal_kind` values `role` → `group` (with a new CHECK) and renames the column
`dev_repos.approver_role_key` → `approver_group_key`,
guarded by `to_regclass` so an instance without the tables is untouched. Accepted: no machine guard keeps Dev Platform code
from returning.
*Source: ADR 0063.*

## Jobs, instances and graph reads

<a id="plg-117"></a>**PLG-117** — A plugin manifest may declare `multi_instance: false` (default `true`);
`false` requires `multi_instance_justification` (Builder lint `multi_instance_justification_missing`), and
a configuration snapshot that enables such a plugin on more than one agent is rejected
([AGT-44](agent-model.md#agt-44)).
*Source: ADR 0163.*

<a id="plg-118"></a>**PLG-118** — Plugin jobs are for maintenance and never call a generative model: a run
is metered with a limit of zero model calls, so a completion request inside it is refused (embeddings are
not model calls of that gate). A failure never ends a job but backs off: after consecutive failures the job
runs only as a recovery probe, at most once per window, the window doubling up to one hour (a cron job's
base window is one minute, an interval job's its interval); the first success resets it; a run that
returns normally is a success. Each job's last run, status, error, failure streak and next probe are kept
for the administrator view.
*Source: ADR 0020.*

<a id="plg-119"></a>**PLG-119** — The bounded graph reads (`getSession`, `getNeighbors`, turn searches) hand
out Turn nodes without the stored colleague contributions; no plugin reads that property.
*Source: ADR 0390.*

<a id="plg-120"></a>**PLG-120** — Plugin packages get an advisory risk verdict from an optional
SkillSpector sidecar (`--no-llm`, compose network only, pinned commit). With `SKILLSPECTOR_URL` unset there
is no scanner, no scheduler and no verdict row. `scheduleScan` runs fire-and-forget after every successful
ingest (upload, Hub, Builder); the verdict is cached by ZIP SHA-256 and `PLUGIN_SCANNER_VERSION`. `scan()`
never throws: an outage, timeout, non-zero exit, non-JSON output or unknown report schema is `scan_failed`,
never `no_signals`, and the install is unaffected. A `lifecycle.entry` the scanner would skip is refused at
upload (`package.entry_unscannable`). The administrator acknowledges a verdict at `POST /:id/verdict/acknowledgement` (Store).
Accepted: the scan runs after install and activation and informs; it does not prevent.
*Source: ADR 0061.*

<a id="plg-121"></a>**PLG-121** — A tool that read incompletely says so with a `LimitSignal` from
`@idaria/plugin-api` (`row_cap`, `page_truncated`, `unsupported_operation`, `rate_limited`,
`missing_capability`); the result text carries a `[tool-limit:<kind>] …` note.
*Source: ADR 0065.*

<a id="plg-122"></a>**PLG-122** — Ingest checks a downgrade pair inside its per-plugin swap lock, which
coordinates concurrent uploads only within one process. The Store is the entry point for a first
activation and for explicit grants.
*Source: ADR 0237.*

## plugin-api 2.0.0 and retired names

<a id="plg-133"></a>**PLG-133** — `@idaria/plugin-api` is 2.0.0. Removed: `PluginContext.subAgent`,
`SubAgentAccessor`, its four error classes, `ExtensionRequiredSurface.subAgentCalls`, the manifest
permission `permissions.subAgents` and the reserved service-name prefix `subAgent:`; a plugin returns
data to the agent that calls it. Renamed: `LocalHelperTool{,Spec,Result}`, `HelperNode`,
`AgentGraph.helpers`, `ToolGrantNode.helperId`, `EdgeKind` `'helper'`, `PrivacyHelperResultV4Request`,
`PrivacyShieldService.helperResultV4`; `TargetedSendResult.resolution` answers `{ kind: 'group', members,
partial }`. With it: `@idaria/llm-provider-api` 0.2.0 (`ModelRole` `'helper'`) and `@idaria/channel-sdk`
0.5.0 (peer `^2.0.0`, `RunAgentInvocation.helper`, `Principal.groupKey`, `GroupSource*`, `GroupMember*`).
Built-in manifests, the boilerplates and the Builder's manifests declare `compat.core: ">=2.0 <3.0"`,
and that is the range of a manifest that states none (`DEFAULT_COMPAT_CORE`). A range that ends below
2.0 is refused where a package comes in (`409 package.incompatible_core`, `409
install.incompatible_core`); an installed plugin keeps running. Accepted: the default admits a package
that states no range, which is no proof it was built against 2.x.
*Source: ADR 0462; ADR 0049; ADR 0463.*

<a id="plg-134"></a>**PLG-134** — A retired configuration name is refused by name. Environment: a set
`SUB_AGENT_MODEL`, `SUB_AGENT_MAX_TOKENS`, `SUB_AGENT_MAX_ITERATIONS`, `SUB_AGENT_EFFORT` or
`LONG_RUNNING_SUBAGENT_TOOLS` (even empty) stops `loadConfig` with `renamed to HELPER_…`
(`src/retiredHelperEnv.ts`); the kernel does not boot. Stored configuration: `sub_agent_model` in the
configuration of `@idaria/orchestrator` throws `RetiredConfigKeyError` as the first statement of its
`activate()`, so nothing is published; the tool runtime records the plugin blocked at once with the
activation code `config_key_retired` and a message naming `helper_model` (not after three failed
starts), other plugins start, and the record is cleared and the check repeated at every boot. The
kernel is up and no agent answers until the key is removed. Each retired name is spelled in one module
per package. The same two mechanisms carry the renames of 2026-12-11: the retired variables of
[PRV-37](privacy-shield.md#prv-37), [TRN-41](turn-pipeline.md#trn-41), [TRN-44](turn-pipeline-loop.md#trn-44),
[AUT-57](auth-api.md#aut-57), [CHN-28](channels-turns.md#chn-28) and
[PLG-136](plugin-platform-data.md#plg-136) stop `loadConfig`; a stored `orchestrator_model`,
`orchestrator_max_tokens` or `orchestrator_model_routing` (`@idaria/orchestrator`), `verifier_*`
(`@idaria/fact-check`) or `fast_path_*` (`@idaria/fast-path`) key that the pre-bootstrap rewrite
([PLG-135](plugin-platform-data.md#plg-135)) did not move blocks that plugin with `config_key_retired`. Tests:
`retiredConfigKeyActivate.test.ts`, `retiredConfigKeyActivation.test.ts`, `helperRetiredNames.test.ts`,
`agentRuntimeRetiredNames.test.ts`, `retiredSafetyNames.test.ts`, `fastLaneStoredConfig.test.ts`.
*Source: ADR 0462; ADR 0469; ADR 0475; ADR 0478.*
