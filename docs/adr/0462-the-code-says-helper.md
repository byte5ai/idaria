# 0462 — The code says "helper"; a plugin no longer asks an agent; plugin-api 2.0.0

## Status

Proposed

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), kernel maintainers
- **Supersedes:** in part, the naming in five records. Their decisions stand; the identifiers,
  tables and variables they name are the renamed ones below.
  [ADR-0016](0016-least-privilege-and-the-agent-envelope.md): "DB sub-agents (`agent_subagents`)
  → internal helpers" is "helpers (`agent_helpers`)".
  [ADR-0081](0081-model-policy-fallback-and-provider-circuit-breaker.md): `SUB_AGENT_MODEL`,
  `subAgentModelFallback.ts` and the log line of `LocalSubAgent`.
  [ADR-0196](0196-operator-tool-cli-sub-agents-run-outside-the-shield.md) and
  [ADR-0268](0268-guarded-cli-sub-agents-get-v4-verbs-under-the-caller-handle.md): "CLI
  sub-agent", `CALLER_PRIVACY_SUB_AGENT_DIRECTIVE`, `subAgentDatasetSink`.
  [ADR-0445](0445-only-bundled-modules-provide-or-replace-a-kernel-service-name.md): the clause
  that reserves the name family `subAgent:<agentId>` (`KERNEL_SERVICE_NAME_PREFIXES`); the family
  is gone with the accessor that read it.

## Context and Problem Statement

The glossary of 2026-12-08 (`docs/terminology.md`, ADR 0453–0457) names what one agent runs
inside itself a **helper** (Helfer) and retires two words for it: "sub-agent" and "internal
helper". The code used the former in about 3,200 lines of 400 files: a table and a column, HTTP
routes and fields, four environment variables, a model role, exported types of
`@idaria/plugin-api`, log prefixes and text the model reads.

Four things hid under the one word. (A) the configured helper of an agent, a row with a tool
`ask_<name>`. (B) the in-process tool loop that runs it. (C) the `query_<agent>` domain tool of
an agent-kind plugin, which wraps the same loop. (D) `ctx.subAgent.ask(agentId)`, through which
a plugin asked an agent. A, B and C are helper runs from the calling agent's view. D is not: it
is a plugin consulting an agent, which spec 2042 §5.4 excludes, which the builder already
refused, and for which nothing published the service it resolved (ADR-0445 says so).

The owner decided on 2026-12-11 that the code follows the product words as a hard cut: old
names disappear everywhere, including stored data, manifest fields, HTTP fields, environment
variables and the plugin API, with no alias and no dual-read. What exactly is renamed, what is
removed, and what happens to a deployment or a plugin that still uses an old name?

## Decision Drivers

- One word per thing. A reader of the product, the operator UI and the code meets the same
  noun; a second word for the same thing reads as a second thing.
- "Sub-agent" suggests an agent. A helper has no name towards people, no identity and no
  envelope of its own (ADR-0016); the word invited the wrong model.
- A name that silently stops working is worse than one that fails. A deployment that pinned a
  cheaper model through `SUB_AGENT_MODEL` would run its helpers on the frontier class without
  an error if the variable were only ignored.
- `@idaria/plugin-api` is versioned by its type surface (ADR-0049): removing or renaming an
  exported symbol is a major.
- Audit history must stay what was recorded.

## Considered Options

- **A — Hard cut.** Rename everything, remove concept D, refuse what still carries an old name.
- **B — Rename with aliases.** New names, old ones kept as deprecated aliases for one release
  (env fallbacks, re-exported types, dual-read columns or views).
- **C — Rename the prose only.** Comments, docs and model-facing text say "helper"; identifiers,
  schema and wire names stay.

## Decision Outcome

Chosen option: **A — hard cut**, because it is the only option that leaves one word, and
because every alias of option B would be a second, permanent spelling in a codebase that
several agents edit in parallel.

**1. The word.** `sub-agent` in every spelling becomes `helper`; "internal helper" becomes
plain `helper`. In German text the word is "Helfer". Prose that means a separate, addressable
agent says "agent".

**2. Renamed** (the complete list of outward names; inner identifiers follow the same rule):

| Surface | Before | After |
|---|---|---|
| Table | `agent_subagents` | `agent_helpers` |
| Column | `agent_tool_grants.subagent_id` | `helper_id` |
| Constraints, indexes, trigger | `agent_subagents_*`, `agent_tool_grants_subagent_*`, `agent_subagents_notify` | the same names with `helper` |
| Stored value | `mcp_call_log.caller_kind = 'subagent'` | `'helper'` |
| Stored value | `tasks.kind = 'subagent.<name>'` | `'helper.<name>'` |
| Stored value | `token_usage.source = 'sub-agent …'` | `'helper …'` |
| Stored value | privacy pseudo-tool `'sub-agent'` (`privacy_field_candidates.tool_name`, `non_personal_fields` entries) | `'helper'` |
| Routes | `/api/v1/operator/agents/:slug/subagents[/:id]` | `…/helpers[/:id]` |
| HTTP fields | `subAgents`, `subAgentId`, `subAgentName`, `sub_agent_id`, node and edge ids `subagent:<uuid>`, `kind`/`holderKind`/`caller_kind` `'subagent'` | `helpers`, `helperId`, `helperName`, `helper_id`, `helper:<uuid>`, `'helper'` |
| Error code | `subagent_not_found` | `helper_not_found` |
| Audit (new rows) | action `agent.subagent_change`, target `subagent:<id>` | `agent.helper_change`, `helper:<id>` |
| Archetype manifest | `archetype.omits: [sub_agent]`, `omission_reasons.sub_agent` | `helper` |
| Environment | `SUB_AGENT_MODEL`, `SUB_AGENT_MAX_TOKENS`, `SUB_AGENT_MAX_ITERATIONS`, `SUB_AGENT_EFFORT`, `LONG_RUNNING_SUBAGENT_TOOLS` | `HELPER_MODEL`, `HELPER_MAX_TOKENS`, `HELPER_MAX_ITERATIONS`, `HELPER_EFFORT`, `LONG_RUNNING_HELPER_TOOLS` |
| Orchestrator config key | `sub_agent_model` | `helper_model` |
| `@idaria/llm-provider-api` | `ModelRole` value `'subagent'` | `'helper'` (0.2.0) |
| `@idaria/channel-sdk` | `RunAgentInvocation.internalHelper` | `helper` (0.5.0, peer `@idaria/plugin-api ^2.0.0`) |
| `@idaria/plugin-api` | `LocalSubAgentTool{,Spec,Result}`, `SubAgentNode`, `AgentGraph.subAgents`, `ToolGrantNode.subAgentId`, `EdgeKind 'subagent'`, `PrivacySubAgentResultV4Request`, `PrivacyGuardService.subAgentResultV4` | `LocalHelperTool{,Spec,Result}`, `HelperNode`, `AgentGraph.helpers`, `ToolGrantNode.helperId`, `'helper'`, `PrivacyHelperResultV4Request`, `helperResultV4` |
| Model-facing | fallback tool name `ask_subagent`; tool descriptions, refusal notices and the tools-off prompt | `ask_helper`; the same texts with "helper" / "Helfer" |
| Internal | `INTERNAL_HELPER_CONTRACT`, `DomainTool.internalHelper`, `registry/internalHelpers.ts` | `HELPER_CONTRACT`, `DomainTool.helper`, `registry/helperRules.ts` |

Two names collided with existing ones. The run-time refusal of a helper's model is
`HelperModelRefusalError` (`helperModelRefusal.ts`), because `HelperRefusalError` is a refused
helper *write*. Of the two identical `…ToolName` functions one stays (`helperToolName` in
`helperRules.ts`).

**3. Removed, not renamed** (concept D): `PluginContext.subAgent`, `SubAgentAccessor`,
`UnknownSubAgentError`, `SubAgentPermissionDeniedError`, `SubAgentRecursionError`,
`SubAgentBudgetExceededError`, `ExtensionRequiredSurface.subAgentCalls`, the manifest
permission `permissions.subAgents`, the catalog fields `permissions_summary.sub_agents_calls*`,
the self-extension dimension `subAgents.calls`, and the reserved service-name prefix
`subAgent:`. A plugin delivers capabilities and returns data to the agent that calls it.

**4. plugin-api is 2.0.0** (ADR-0049). Built-in manifests, the boilerplates, the builder's
generated manifests and the default for a manifest that states no `compat.core` move to
`">=2.0 <3.0"`. A published plugin must release a version whose `compat.core` admits 2.x before
this kernel installs or updates it; an installed one keeps running (ADR-0049 checks the range
where a package comes in).

**5. An old name is refused by name, never aliased and never dropped silently.**

- *Environment.* A retired variable that is set, even empty, stops `loadConfig` with
  `Invalid configuration: - SUB_AGENT_MODEL: renamed to HELPER_MODEL …`
  (`src/retiredHelperEnv.ts`). The kernel does not boot.
- *Config key.* A stored `sub_agent_model` in the orchestrator's configuration throws
  `RetiredConfigKeyError` at its activation (`retiredConfigKeys.ts`), naming `helper_model`.
  This is a refused activation, not a refused boot: the key lives in a plugin's stored
  configuration, and a plugin that does not start never stops the kernel (ADR 0046). The
  outcome is explicit instead. The check is the first statement of `activate()`, so nothing
  is published; the tool runtime records the plugin as blocked at once with the activation
  code `config_key_retired` and that message, not after three failed boots during which the
  entry would read `active`; and `retryErroredPlugins` clears the record at every boot, so
  the plugin is checked again and runs once the key is gone. Without the agent runtime the
  kernel is up and no agent answers. Accepted because no manifest declared the key and no
  screen writes it; an exit of the process over a plugin's configuration would take the
  Operator UI away from the administrator who has to repair it
  (`test/retiredConfigKeyActivate.test.ts`, `test/retiredConfigKeyActivation.test.ts`).
- *Manifest.* A manifest that declares `permissions.subAgents` is rejected: the loader logs
  `manifest rejected: plugin '<id>': 'permissions.subAgents' was removed with plugin-api 2.0.0 …`
  and creates no catalog entry; an upload answers `422 package.retired_permission` with
  `details.field`, an install `422 install.retired_permission`. The builder refuses a spec
  patch that sets the key and a slot that uses the accessor, as before. An archetype manifest
  that still lists `sub_agent` (in `omits` or as a key of `omission_reasons`) is rejected with
  a message that names `helper`; upload and install answer `package.retired_manifest_name` /
  `install.retired_manifest_name`. An installed plugin with either manifest is recorded at
  boot as `errored` with the activation code `manifest_name_retired` and the same message,
  and an upload of a corrected version lifts that record and starts the plugin
  (`src/plugins/retiredManifestNames.ts`, shared with ADR 0460 and ADR 0461).

Each retired name is spelled in exactly one module per package
(`src/plugins/retiredPluginPermissions.ts`, `src/retiredHelperEnv.ts`,
`packages/harness-orchestrator/src/retiredConfigKeys.ts`).

**6. Stored data is migrated, audit history is not.** Core migration
`0153_agent_helpers.sql` renames the table, the column, their constraints, indexes and the
trigger, replaces `notify_agents_changed()` so it names the new table, and moves
`mcp_call_log.caller_kind`, `tasks.kind` and the privacy pseudo-tool rows. The knowledge-graph
series `0042_helper_usage_source.sql` moves `token_usage.source`. Both are idempotent. Rows of
the admin audit log keep `agent.subagent_change` and `subagent:<id>`: an audit row is what was
recorded then. New rows use the new strings; a reader that filters by action has to know both.

**7. A vocabulary guard keeps it that way.** `middleware/test/helperVocabularyGuard.test.ts`
fails when either former word reappears in `middleware/src`, `middleware/packages` or
`middleware/test`. Its allow-list holds history (package changelogs, applied migrations), the
three refusal modules, and one third-party name: `'SubagentHandback'` on the Claude Code CLI
deny list (`cliSpawnGate.ts`). False friends that share only the new word are untouched:
`ToolErrorHelpers`, `@idaria/plugin-ui-helpers`, `test/_helpers`.

### Consequences

- 🟢 **Good:** one word in product, UI, API, schema and code. A search for the old word finds
  history only.
- 🟢 **Good:** the dead plugin-to-agent path is gone, with its permission, its error classes and
  the reserved service-name prefix that existed only for it.
- 🟢 **Good:** a deployment or a plugin that still uses an old name learns it at boot, at
  activation or at upload, with the name to use instead.
- 🔴 **Bad:** every consumer breaks at once and has to ship together: the operator UI
  (`byte5ai/idaria-admin`, pin bump in the same release), every plugin repository
  (`compat.core`, the renamed types), LLM adapters built on `@idaria/llm-provider-api`, and
  the facilitator plugin's `archetype.omits`.
- 🔴 **Bad, accepted residual risk:** the self-updater rolls back images, not migrations
  (ADR-0156). After `0153` an older kernel reads `agent_subagents` and `subagent_id` and fails
  on every graph read. An update whose health gate fails therefore cannot be repaired by the
  automatic rollback; the way back is a database restore from the backup taken before the
  update. `docs/upgrading.md` says so.
- 🔴 **Bad:** an operator who set one of the five variables cannot start the new version until
  the deployment's configuration is changed. That is the intent, and it is a hard stop.
- 🔴 **Bad:** the admin audit log holds two spellings of one action.
- ⚪ **Neutral:** model-facing text changes once (tool descriptions, refusal notices, the
  fallback tool name `ask_helper`); the `ask_<name>` tool names of existing helpers do not.
- ⚪ **Neutral:** an operator's `non_personal_fields` entry that names the pseudo-tool
  `sub-agent` explicitly has to be rewritten to `helper`; it is plugin configuration the
  kernel does not rewrite.
- ⚪ **Neutral:** the default `compat.core` of a manifest that states none moved with the
  major. Such a package was admitted before and is admitted now; it is not proof that the
  package was built against 2.x.

## Pros and Cons of the Options

### A — Hard cut

- 🟢 One spelling; no alias to remove later; the guard can be a plain absence check.
- 🟢 Failures are loud and named.
- 🔴 All consumers move in one release; no automatic rollback across the migration.

### B — Rename with aliases

- 🟢 Consumers migrate at their own pace; rollback stays possible while views or dual-reads exist.
- 🔴 Two spellings for at least a release in types, env, HTTP and schema; the guard needs a
  second allow-list; aliases outlive their release in practice.
- 🔴 A dual-read schema (view or two columns) is more migration risk than the rename.

### C — Rename the prose only

- 🟢 No break for any consumer.
- 🔴 The code keeps the word the glossary retires, in exactly the places agents and plugin
  authors read most. The decision of 2026-12-11 excludes it.

## More Information

- Glossary: `docs/terminology.md` (rows "Helper / Helfer" and "Words that are not used").
- Migrations: `middleware/migrations/0153_agent_helpers.sql`,
  `middleware/packages/harness-knowledge-graph-neon/src/migrations/0042_helper_usage_source.sql`;
  test `middleware/test/helperRenameMigration.pg.test.ts`.
- Refusals: `middleware/test/helperRetiredNames.test.ts`.
- Package changes: `middleware/packages/plugin-api/CHANGELOG.md` (2.0.0).
- Upgrade steps for operators and plugin authors: `docs/upgrading.md`.
- Sibling records of the same decision: ADR 0459 (`system-function`), 0460 (working mode),
  0461 (personality), 0463 (group).
