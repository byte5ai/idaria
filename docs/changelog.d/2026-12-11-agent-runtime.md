### Changed — the code says "agent runtime" and "management layer" (2026-12-11)

**Breaking.** The former word for the code that runs an agent's turns is gone from the code, as
a hard cut without aliases. The runtime is the **agent runtime** (`AgentRuntime`,
`buildAgentRuntime`, `AgentRuntimeRegistry`, service `agentRuntimeRegistry@1`, directories
`packages/harness-agent-runtime` and `harness-agent-runtime-extras`, tests under
`test/agentRuntime/`); what is deterministic below it is the **management layer**
(`management_layer_unavailable`, `createChannelDispatcher`, `applyCoreMigrations`, ledger
`_core_migrations`). Stored data follows: core migration `0162` moves the per-agent private
memory tree to `/memories/private/<slug>/` with its discretion labels, knowledge-graph migration
`0045` moves the usage source and the tool-call context to `agent-runtime` and the paths quoted
in graph properties, routines migration `0016` renames the routine target's profile key to
`agentProfile`, and the migrator renames the core ledger before it reads it. The environment
variables are `AGENT_RUNTIME_MODEL`, `AGENT_RUNTIME_MAX_TOKENS`, `AGENT_RUNTIME_MODEL_ROUTING`
and `CORE_MIGRATIONS_DIR`; an old name that is still set refuses boot. The plugin's setup keys
are `model`, `max_tokens` and `model_routing`; the keys the first boot had seeded under the old
names are moved before the plugin is activated, and an old key written afterwards leaves the
plugin not started with `config_key_retired`. A memory seed directory with the old per-agent folder is refused by
name. The memory scope is `private:<slug>:*`, the `ModelRole` value is `agent`, run traces
answer `agentToolCalls`, the routes answer `/mcp-agents`, `agent_not_found` and
`agent_runtime_failure`. The plugin ids and npm names `@idaria/orchestrator`,
`@idaria/orchestrator-extras` and `@idaria/ui-orchestrator` stay, because they key installed
plugins, grants and vault scopes; `test/agentRuntimeVocabularyGuard.test.ts` keeps the word out
of everything else and pins those ids. Rollback past the data step is not possible without the
database backup; `docs/upgrading.md` lists what an administrator has to change.
