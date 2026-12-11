import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { CLOSING_SCOPE_PURPOSES, type ExecutionPurpose } from '@idaria/plugin-api';

import { blueprintDatabaseNames } from '../src/platform/blueprintDatabase.js';
import { KERNEL_SQL_RELATIONS } from '../src/platform/kernelSqlRelations.js';
import { MINIMUM_STARTABLE_VERSIONS } from '../src/plugins/coreCompat.js';
import { currentBlueprintIdOf } from '../src/plugins/formerBlueprintNames.js';
import { MODERATOR_BLUEPRINT, getBlueprint } from '../packages/harness-agent-runtime/src/registry/blueprint.js';
import { findWorkingModeIdentityReplacement } from '../packages/harness-agent-runtime/src/workingModeIdentity.js';

import { findings, leftovers, readScanned, staleAllowances, type WordGuard } from './_helpers/vocabularyGuard.js';

// ADR 0456 — the agent that leads a group through a process is a `moderator`
// and the process a `moderation`, in code, schema, manifest and HTTP. Before
// that the code said `facilitator` and `facilitation`. The cut was hard, so
// this guard fails when the old words come back in `middleware/src`,
// `middleware/packages`, `middleware/test` or a new migration.
//
// The guard forbids the stem in every spelling and lists what keeps it: the
// id of the engine plugin (it keys stored data), history, and the places that
// read the word in text people wrote.

const SELF = 'test/moderatorVocabularyGuard.test.ts';
const ENGINE = '@idaria/agent-facilitator';

const GUARD: WordGuard = {
  word: /facilitat/i,
  frozen: [
    // Frozen name: the plugin id and what is derived from it (npm name,
    // repository, schema `plg_idaria_agent_facilitator`, its two roles), also
    // under the former brand in the fixtures of the instance migration.
    /agent[-_]facilitator/g,
    // Frozen name: the audit action of rows the removed Conductor lens wrote.
    /conductor\.facilitation_terminate/g,
    // History: the spec directory, applied migration files, accepted ADRs.
    /2043-native-facilitators/g,
    /\b0\d{3}_[a-z0-9_]*facilitat[a-z0-9_]*/g,
    /\b\d{4}-[a-z0-9-]*facilitat[a-z0-9-]*/g,
    /areas\/facilitators\.md/g,
  ],
  allowed: {
    // History: applied migration files are never edited; 0155 and 0156 name
    // the old objects to rename them.
    // Each file by name: a new migration that spells the old word is found.
    'migrations/0048_observed_invites.sql': 'applied file, never edited',
    'migrations/0067_agent_kind.sql': 'applied file, never edited',
    'migrations/0068_conversation_messages.sql': 'applied file, never edited',
    'migrations/0069_agent_identity_language.sql': 'applied file, never edited',
    'migrations/0070_agent_archetypes.sql': 'applied file, never edited',
    'migrations/0071_agent_archetypes_open.sql': 'applied file, never edited',
    'migrations/0073_execution_scopes.sql': 'applied file, never edited',
    'migrations/0075_process_bound_messages.sql': 'applied file, never edited',
    'migrations/0076_execution_grants.sql': 'applied file, never edited',
    'migrations/0078_release_stale_discussion_reservations.sql': 'applied file, never edited',
    'migrations/0080_end_first_major_subscriptions.sql': 'applied file, never edited',
    'migrations/0081_agent_default_entries.sql': 'applied file, never edited',
    'migrations/0093_agent_triggers.sql': 'applied file, never edited',
    'migrations/0096_agent_fast_lane.sql': 'applied file, never edited',
    'migrations/0100_discussion_consultation_grants.sql': 'applied file, never edited',
    'migrations/0106_agent_archetype_settings.sql': 'applied file, never edited',
    'migrations/0107_session_conversations.sql': 'applied file, never edited',
    'migrations/0122_context_memory_off_to_members.sql': 'applied file, never edited',
    'migrations/0128_kernel_capability_grants_for_existing_agents.sql': 'applied file, never edited',
    'migrations/0155_agent_blueprints.sql': 'names the old objects to rename them',
    'migrations/0156_moderator_moderation.sql': 'names the old objects to rename them',
    'src/conductor/migrations/0009_ephemeral_workflows.sql': 'applied file, never edited',
    'src/conductor/migrations/0010_ephemeral_attachments.sql': 'applied file, never edited',
    'src/conductor/migrations/0012_ephemeral_run_state.sql': 'applied file, never edited',
    'packages/plugin-api/CHANGELOG.md': 'history of the plugin API',
    // Frozen names.
    'src/platform/kernelSqlRelations.ts': 'the old function names stay protected from plugins (derived from the migration files)',
    // False friends: the word in text people write, not a name of the code.
    'packages/harness-plugin-privacy-shield/src/roleNouns.ts': 'role nouns the Privacy Shield recognises in user text',
    'packages/harness-agent-runtime/src/workingModeIdentity.ts': 'matchers over administrator-written working modes',
    'test/moderatorWorkingModes.test.ts': 'feeds those matchers the word administrators still write',
    // The cut itself: code and tests that name the retired spelling to refuse or migrate it.
    'src/plugins/formerBlueprintNames.ts': 'the former blueprint id, spelled once to refuse it by name',
    'src/plugins/retiredChatManifestNames.ts': 'the retired service name of the moderator chats, spelled once to refuse it by name',
    'test/retiredManifestNames.test.ts': 'proves the former blueprint id is refused in manifests',
    'test/moderatorEngineRoutes.test.ts': 'proves the former blueprint id is refused on create',
    'test/blueprintModeratorRenameMigrations.pg.test.ts': 'seeds old-shaped rows for the rename migrations',
    'test/agentBlueprint.pg.test.ts': 'replays the history of the column from 0067',
    'test/kernelCapabilityGrantsMigration.pg.test.ts': 'seeds rows in the names of the time migration 0128 ran',
    'test/contextMemoryOffToMembers.pg.test.ts': 'seeds rows in the names of the time migration 0122 ran',
    'test/consultation/discussionRollout.pg.test.ts': 'seeds rows in the names of the time migration 0100 ran',
    'test/conductorPatternCatalog.test.ts': 'pins that the pattern id of the plugin era is absent',
    'test/moduleOwnTurnStores.test.ts': 'the global key of the time before ADR 0442, forged as attack input',
    [SELF]: 'this guard',
  },
};

describe('ADR 0456 — the code says moderator and moderation', () => {
  it('the old words are left nowhere outside the allow-list', () => {
    assert.deepEqual(leftovers(GUARD), [], 'say moderator / moderation (ADR 0456), or add the place to the allow-list with its reason');
  });

  it('every allow-list entry still exists and still needs its place', () => {
    assert.deepEqual(staleAllowances(GUARD, SELF), [], 'remove the entry');
  });

  it('the scan finds every spelling and leaves the frozen names alone', () => {
    const old = [
      "import { wrapFacilitatorAgent } from '@idaria/orchestrator';",
      "if (agent.blueprint === 'facilitator') return;",
      'FACILITATION_FOLLOWUP_SERVICE_NAME',
      "context_kind = 'facilitation'",
      "router.get('/facilitation-engine', handler);",
      "res.status(422).json({ error: 'facilitator_contract_violation' });",
      '// Facilitatoren antworten nur als sie selbst.',
    ];
    for (const line of old) assert.equal(findings(GUARD, 'x.ts', line).length, 1, line);

    const kept = [
      "const ENGINE = '@idaria/agent-facilitator';",
      "schema: 'plg_idaria_agent_facilitator',",
      "runtimeRole: 'idaria_plg_idaria_agent_facilitator_rt',",
      "  | 'conductor.facilitation_terminate'",
      '// spec: specs/2043-native-facilitators/spec.md §2.3',
      "const purpose: ExecutionPurpose = 'moderation';",
      "{ severity: 'moderate' }",
    ];
    for (const line of kept) assert.deepEqual(findings(GUARD, 'x.ts', line), [], line);
  });
});

// Every name of the old words the code keeps on purpose, pinned: a change of
// one of them is a decision, not a clean-up.
describe('ADR 0456 — the frozen names of the old words', () => {
  it('the engine plugin keeps its id, and with it its schema and roles', () => {
    assert.deepEqual(blueprintDatabaseNames(ENGINE), {
      schema: 'plg_idaria_agent_facilitator',
      runtimeRole: 'idaria_plg_idaria_agent_facilitator_rt',
      migrationRole: 'idaria_plg_idaria_agent_facilitator_mig',
      tablePrefix: 'plg_idaria_agent_facilitator_',
    });
    assert.equal(typeof MINIMUM_STARTABLE_VERSIONS[ENGINE], 'string', 'the minimum startable version is keyed by the same id');
  });

  it('the audit action of the removed Conductor lens stays a known action', () => {
    assert.match(readScanned('src/auth/adminAuditLog.ts'), /\| 'conductor\.facilitation_terminate'/);
  });

  it('the function names of the applied migrations stay reserved next to the new one', () => {
    for (const name of [
      'settings_refuse_facilitator_fallback',
      'agent_default_entries_refuse_facilitator',
      'agent_default_entries_refuse_moderator',
    ]) {
      assert.ok(KERNEL_SQL_RELATIONS.has(name), name);
    }
  });

  it('the former blueprint id is refused, never read: the registry knows `moderator` only', () => {
    assert.equal(MODERATOR_BLUEPRINT, 'moderator');
    assert.ok(getBlueprint('moderator'));
    assert.equal(getBlueprint('facilitator'), undefined);
    assert.equal(currentBlueprintIdOf('facilitator'), 'moderator');
  });

  it('a moderation is the process; `moderation` stays one of its purposes', () => {
    // The value existed before the rename and keeps its meaning: the live
    // read and post while a group is being moderated. A closing never has it.
    const purpose: ExecutionPurpose = 'moderation';
    assert.ok(!CLOSING_SCOPE_PURPOSES.includes(purpose));
  });

  it('administrator text may still say "facilitator" for the own role of a moderator', () => {
    const mode = (body: string) => ({ name: 'Retro', description: null, body });
    assert.deepEqual(findWorkingModeIdentityReplacement(mode('You are the facilitator of this retrospective. Keep every timebox.')), []);
    assert.deepEqual(findWorkingModeIdentityReplacement(mode('You are the moderator of this retrospective. Keep every timebox.')), []);
  });
});
