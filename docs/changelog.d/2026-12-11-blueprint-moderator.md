### `archetype` is `blueprint`, `facilitator` is `moderator` (ADR 0456, ADR 0457) — breaking

The code now says what the glossary says: an agent is built from a **blueprint**, the agent
that leads a group through a process is a **moderator**, the process is a **moderation**.
The cut is hard, without alias or dual read. Migration `0155_agent_blueprints` renames the
table `agent_archetypes` to `agent_blueprints`, the columns `agents.archetype` and
`agents.archetype_settings`, their constraints, the immutability trigger with its function,
and the stored values `archetype_process`, `archetype_plugin_removed` and "archetype plugin
removed". Migration `0156_moderator_moderation` moves the blueprint id `facilitator` to
`moderator` (registry row, agents, tombstones), replaces the default-agent refusal by
`agent_default_entries_refuse_moderator`, renames the trigger context `facilitation` to
`moderation` and rewrites the neutrality contract in stored identity prompts. Both declare
their column renames for the CI re-apply pass. The manifest kind `archetype` is a retired
kind (`package.retired_kind`, `install.retired_kind`, `kind_retired` at boot); the block
`archetype:`, the template key `archetype` and the id `facilitator` are refused by name, as
are the body field `archetype` and the value `facilitator` on `POST /operator/agents`.
Renamed in `@idaria/plugin-api` (still 2.0.0): `AgentProfile.blueprint` and
`.blueprintSettings`, `blueprintProcessesServiceName` and the `BlueprintProcess*` types,
`MODERATION_ENGINE_CAPABILITY` (`moderationEngine@1`), `MODERATION_FOLLOWUP_SERVICE_NAME`
(`moderation.followup`), `ModerationFollowupService`, `FollowupGrant.moderationId`, the
reason `blueprint_plugin_removed`; in the channel SDK the decoration id `moderation_poll`.
Operator API: `/operator/blueprints`, `/agents/:slug/blueprint-settings`,
`/agents/moderation-engine`, the fields `blueprint` and `blueprint_settings`, the codes
`blueprint_omission`, `blueprint_omits` and `moderator_contract_violation`. Kept on purpose:
the plugin id `@idaria/agent-facilitator` with its schema and roles, the HMAC label
`idaria:archetype-db:v1:`, rows of the admin audit log, and the old relation names in
`kernelSqlRelations.ts`. `blueprintVocabularyGuard.test.ts` and
`moderatorVocabularyGuard.test.ts` fail when an old word comes back;
`blueprintModeratorRenameMigrations.pg.test.ts` runs both migrations on old-shaped rows.
The operator UI and the moderation engine plugin need their matching release; steps in
`docs/upgrading.md`.
