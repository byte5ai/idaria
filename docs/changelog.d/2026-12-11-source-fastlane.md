### Changed — plugin and MCP registries are sources, the fast path is the fast lane (glossary, 2026-12-11)

**Breaking.** The code follows the glossary in two more places. What the store is fed from is
a plugin source and where MCP servers are looked up is an MCP source; "registry" and, in
places, "hub" are gone from identifiers, files, HTTP routes and fields, error codes, stored
names, environment variables and log prefixes of that meaning. The lane that answers a simple
data question without the full model loop is the fast lane; "fast path" is gone the same way.
No alias. Steps for operators, plugin authors and API clients are in `docs/upgrading.md`.

- **Migration:** core `0159_plugin_and_mcp_sources.sql` renames the table `mcp_registries` to
  `mcp_sources`, the column `mcp_servers.registry_id` to `mcp_source_id` and their constraints
  and indexes, and moves the `platform_settings` key `registry.list` to `plugin_source.list`.
  Admin audit rows keep their old action and target strings. An image rollback across `0159`
  is not possible; restore the backup instead. `scripts/migration-reapply-skips.mjs` learned
  the marker `-- renames-table: <old> <new>`, so the re-apply pass of schema CI skips `0010`,
  `0013` and `0020`, which name the old table.
- **Stored data outside SQL, moved before it is read:** the same settings key once more in the
  kernel before the default source is seeded (the migration runs with the agent runtime, the
  seed may come first); `uploaded_by` of downloaded packages (`registry:<name>` →
  `source:<name>`); the setup keys of `@idaria/fast-path` in `installed.json` (`fast_path_*` →
  `fast_lane_*`), before plugin bootstrap, so an instance that had switched the fast lane off
  keeps it off.
- **Environment:** `REGISTRY_URLS` and `REGISTRY_FETCH_TIMEOUT_MS` are `PLUGIN_SOURCES` and
  `PLUGIN_SOURCE_FETCH_TIMEOUT_MS`. The kernel refuses to boot while an old one is set and
  names the new one.
- **Operator API:** `/api/v1/admin/plugin-sources`, `/api/v1/install/source/:id`,
  `/mcp-sources`, `/mcp-servers/from-source`; fields `sources`, `source`, `mcpSourceId`,
  `origin: 'catalog' | 'plugin_source'`, `sourceName`; codes `plugin_source.*`,
  `source_install.*`, `source_config.*`, `mcp_source_*`; audit actions `plugin_source.*` and
  `mcp_server.source_*`. The operator UI needs the matching release.
- **Fast lane:** package directory `harness-plugin-fast-lane`, service `fastLane@1`, omission
  value `fast_lane` (a manifest that still names `fast_path` is refused by name), setup keys
  `fast_lane_*` (a retired key that reaches the plugin refuses its activation,
  `config_key_retired`), `@idaria/channel-sdk` types `FastLaneDecision`,
  `FastLaneDecisionStep`, `FastLaneDecisionUi` and the stream field `done.fastLaneDecision`,
  decision task ids `fast-lane.*`, privacy jobs `fast-lane-triage`,
  `learned-fast-lane-example`, `fast-lane-answer-cache`, log prefix `[fast-lane]`.
- **Kept on purpose, each pinned by a test:** the plugin id and package name
  `@idaria/fast-path`, the memory paths `fastpath/plans.json` and `fastpath/answer-cache.json`,
  the vault owners `__registries__` and `@idaria/mcp-registry`, the hub wire format
  (`/registry/index.json` with the key `registry`, `/registry/mcp-catalog.json`), the hosts
  `registry.idaria.ai` and `hub.idaria.ai`, and the field names of third-party MCP registry
  APIs.
- **Tests:** `test/fastLaneVocabularyGuard.test.ts` and
  `test/pluginSourceVocabularyGuard.test.ts` keep the old spellings out;
  `test/sourceRenameMigration.pg.test.ts` runs `0159` twice against old-shaped rows;
  `test/fastLaneStoredConfig.test.ts` and `test/pluginSourceStoredNames.test.ts` cover the
  moves and the refusals.

**`@idaria/fast-path` is 0.8.0.** The package keeps its name (frozen plugin id) but its
exports are renamed without an alias (`FAST_PATH_SERVICE` → `FAST_LANE_SERVICE`,
`createFastPathService`, `parseFastPathTools`, `parseFastPathChannels` → the same with
`FastLane`), so the version takes the breaking step of a 0.x package. The canvas plugin
`@idaria/ui-orchestrator` up to 0.8.2 imports the old export as a value; it does not reach
that import, because it declares `kind: system-module` (installed: `kind_retired`) and
`compat.core` `>=1.139.0 <2.0` (upload and install refused). The canvas is out of service
until its current version is installed; `docs/upgrading.md` says so
(`test/fastLanePackageVersion.test.ts`). The fast lane guard no longer exempts files by a
shared file name (`index.ts`, `migrator.ts`, `agentRuntime.ts` are matched by path) and names
the one applied migration it allows.
