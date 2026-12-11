# 0460 — A skill an agent works by is a working mode in code and schema; "persona skill" is gone

## Status

Proposed

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), kernel maintainers
- **Supersedes:** in part, one record.
  [ADR-0023](0023-facilitator-working-modes-settings-and-channel-readiness.md): the names it
  fixes, the omission value `persona_skill` ("The omission stays in the vocabulary") and the
  route `/builder/agents/:slug/persona-skills`. The rules of that record stand.
  [ADR-0012](0012-agents-are-virtual-employees.md) and
  [ADR-0016](0016-least-privilege-and-the-agent-envelope.md) say "persona skills become
  working modes" in prose; this record completes that sentence in the code.

## Context and Problem Statement

An agent can carry skills as working modes: per turn a classifier picks at most one, and its
text is placed beneath the agent's identity for that turn. The product has called this a
working mode since spec 2042, and the classifier, the stream event and the run trace already
say so (`routeTurnWorkingMode`, `turn_working_mode`, `RunTrace.workingMode`). The storage and
the operator API did not follow: the link table was `agent_persona_skills`, the routes ended
in `/persona-skills`, the graph edge and the archetype omission were `persona_skill`, and the
orchestrator exported `PersonaSkillRow` and `OrchestratorPersonaSkill`. Comments explained
that the old name was kept on purpose.

The glossary of 2026-12-08 has one word for the thing, and the owner decided on 2026-12-11
that the code follows the product words as a hard cut: old names disappear, with no alias and
no dual read. Which names change, and what happens to what is stored?

## Decision Drivers

- One word per thing. Two names for one concept cost every reader a lookup, and "persona"
  also named a second, different thing (ADR-0461).
- A working mode never replaces who answers (ADR-0023). A name with "persona" in it says the
  opposite.
- No alias: a second accepted spelling is a second contract to test and to keep.
- An operator and a plugin author must learn from the error what to change.

## Considered Options

- **A — Rename everything, stored names included, and reject the old manifest value by name**
- **B — Rename the code, keep the table and the routes**
- **C — Rename and accept the old names as aliases for a release**

## Decision Outcome

Chosen option: **A**.

1. **Storage.** Migration `0151_agent_working_modes.sql` (core series) renames the table
   `agent_persona_skills` to `agent_working_modes`, with its two indexes, its primary key and
   its two foreign keys. Columns and rows are unchanged. The migration is idempotent; applied
   migration files are not edited.
2. **Operator API.** The routes are `POST /api/v1/operator/agents/:slug/working-modes` and
   `DELETE /api/v1/operator/agents/:slug/working-modes/:skillId`. `GET …/agents/:slug/graph`
   answers `agent.workingModeIds`, and the edge of a mode has `kind: "working_mode"` and the
   id `working_mode:<agentId>:<skillId>`. The old paths answer 404, as any unknown path does.
3. **Archetype omission.** The value is `working_mode`: in `ARCHETYPE_OMISSIONS`, in a
   manifest's `archetype.omits` and `archetype.omission_reasons`, and as `omission` in the
   `409 facilitator_omission` answer. A manifest that still names `persona_skill` is rejected
   with a message that names the new value (`readArchetypeManifest`). The kernel reads no
   alias and rewrites no manifest on load. The message reaches the person at every door
   (`src/plugins/retiredManifestNames.ts`): an upload answers
   `422 package.retired_manifest_name`, an install `422 install.retired_manifest_name`, and
   an installed plugin is recorded at boot as `errored` with the activation code
   `manifest_name_retired`; each carries the field, the old value and the new one. An upload
   of a corrected version lifts that record and starts the plugin. Such a package has no
   store record (unlike a package of a retired kind, ADR 0458): until it is replaced, the
   kernel log is where an administrator finds it.
4. **Exports of `@idaria/orchestrator`.** `WorkingModeLinkRow`, `OrchestratorWorkingMode`,
   `workingModesFor`, `GraphIndex.workingModesByAgent`, `ConfigSnapshot.workingModeLinks`,
   `OrchestratorOptions.workingModes`, `BuildOrchestratorConfig.workingModes`, and on
   `AgentGraphStore` `listAllWorkingModeLinks`, `listWorkingModes`, `addWorkingMode`,
   `removeWorkingMode`, `listAgentsByWorkingModeSkillId`. The row type is a link row
   (`agentId`, `skillId`, `position`); `WorkingModeCandidate` and `WorkingModeSkill` keep
   their meaning.
5. **Audit.** New rows of the admin audit log carry the action `agent.working_mode_change`.
   Rows written before keep `agent.persona_skill_change`: audit history is not rewritten.
6. **A guard keeps the word out.** `middleware/test/personaVocabularyGuard.test.ts` fails when
   "persona" comes back in `middleware/src`, `middleware/packages` or `middleware/test`
   outside a short list of files that each state their reason.

### Consequences

- 🟢 **Good:** the table, the route, the edge, the omission and the type say what the product
  says, and no comment has to explain a kept name.
- 🔴 **Bad:** breaking for every client of the two routes and of the graph answer. The
  Operator UI (`byte5ai/idaria-admin`) has to switch in the same release.
- 🔴 **Bad:** an installed archetype plugin whose manifest names `persona_skill` no longer
  loads. Its archetype is then not registered, and an agent of an archetype nobody registered
  is never run as a standard agent. The built-in facilitator does not name the value. `docs/upgrading.md` states
  the check.
- 🔴 **Bad (accepted residual risk):** no rollback across migration `0151`. If the
  self-updater rolls the image back after the migration ran, the older kernel selects
  `agent_persona_skills` and fails on every config load. The fix is forward: install the
  release again.
- ⚪ **Neutral:** rows of the audit log keep the old action string, so a reader of the log
  sees two spellings of one action.
- ⚪ **Neutral:** `SubAgentToolHydrationDeps` keeps its type name (it belongs to the rename of
  ADR-0462); its field is `workingModes`.

## Pros and Cons of the Options

### A — Rename everything, reject the old manifest value by name

- 🟢 One name everywhere, and the one external input that can still carry the old word gets
  an answer that says what to change.
- 🔴 Breaking for API clients and for a manifest that names the omission.

### B — Rename the code, keep the table and the routes

- 🟢 No migration, no API break.
- 🔴 Keeps the two names the owner decided against, at the two places operators and
  integrators see.

### C — Aliases for a release

- 🟢 No client breaks on the day of the update.
- 🔴 Two contracts to test, and a second release that breaks the same clients later.

## More Information

- Code: `middleware/migrations/0151_agent_working_modes.sql`,
  `middleware/packages/harness-orchestrator/src/registry/{agentGraphStore,applyDiff,configStore,index,archetype}.ts`,
  `middleware/packages/harness-orchestrator/src/{orchestrator,buildOrchestrator,workingModes}.ts`,
  `middleware/src/routes/agentBuilder.ts`, `middleware/src/plugins/archetypeManifest.ts`,
  `middleware/src/auth/adminAuditLog.ts`, `middleware/src/platform/kernelSqlRelations.ts`.
- Tests: `middleware/test/personaVocabularyGuard.test.ts` (the guard and the rejected manifest
  value), `skillLifecycleStore.pg.test.ts`, `agentBuilderDiff.test.ts`,
  `facilitatorOmissionsRoutes.test.ts`, `facilitatorOmissionsRuntime.test.ts`,
  `buildForAgentWorkingModes.test.ts` (renamed from `buildForAgentPersonaSkills.test.ts`; the
  acceptance matrix in `idaria-agent-facilitator` follows the new file name).
- The other meaning of the old word: [ADR-0461](0461-how-an-agent-speaks-is-its-personality-in-code-and-schema.md).
- Upgrade notes: [`docs/upgrading.md`](../upgrading.md), "persona skills are working modes".
