import { strict as assert } from 'node:assert';
import { createHmac } from 'node:crypto';
import { describe, it } from 'node:test';

import { blueprintRolePassword } from '../src/platform/blueprintDatabase.js';
import { KERNEL_SQL_RELATIONS } from '../src/platform/kernelSqlRelations.js';
import { PLUGIN_KINDS } from '../src/api/admin-v1.js';
import { FORMER_BLUEPRINT_KEY } from '../src/plugins/formerBlueprintNames.js';
import { retiredManifestKind } from '../src/plugins/retiredPluginKinds.js';

import { findings, leftovers, readScanned, staleAllowances, type WordGuard } from './_helpers/vocabularyGuard.js';

// ADR 0457 — what an agent is built from is a `blueprint` in code, schema,
// manifest and HTTP. Before that the code said `archetype`. The cut was hard,
// so this guard fails when the old word comes back in `middleware/src`,
// `middleware/packages`, `middleware/test` or a new migration.
//
// The old word had one meaning only, so the guard forbids the word itself, in
// every spelling (`archetype`, `Archetype`, `ARCHETYPE`, German `Archetyp`),
// and lists the few places that keep it, each with its reason.

const SELF = 'test/blueprintVocabularyGuard.test.ts';

const GUARD: WordGuard = {
  word: /archetyp/i,
  frozen: [
    // Frozen name: the label inside the HMAC that derives a plugin role's
    // database password. Another label changes every such password at once.
    /idaria:archetype-db:v1:/g,
    // History: applied migration files and accepted ADRs keep their file names.
    /\b0\d{3}_[a-z0-9_]*archetype[a-z0-9_]*/g,
    /\b\d{4}-[a-z0-9-]*archetype[a-z0-9-]*/g,
  ],
  allowed: {
    // History: applied migration files are never edited; 0155 and 0156 name
    // the old objects to rename them.
    // Each file by name: a new migration that spells the old word is found.
    'migrations/0070_agent_archetypes.sql': 'applied file, never edited',
    'migrations/0071_agent_archetypes_open.sql': 'applied file, never edited',
    'migrations/0073_execution_scopes.sql': 'applied file, never edited',
    'migrations/0079_drop_agents_kind.sql': 'applied file, never edited',
    'migrations/0081_agent_default_entries.sql': 'applied file, never edited',
    'migrations/0100_discussion_consultation_grants.sql': 'applied file, never edited',
    'migrations/0106_agent_archetype_settings.sql': 'applied file, never edited',
    'migrations/0107_session_conversations.sql': 'applied file, never edited',
    'migrations/0109_system_notice_outbox.sql': 'applied file, never edited',
    'migrations/0122_context_memory_off_to_members.sql': 'applied file, never edited',
    'migrations/0128_kernel_capability_grants_for_existing_agents.sql': 'applied file, never edited',
    'migrations/0155_agent_blueprints.sql': 'names the old objects to rename them',
    'migrations/0156_moderator_moderation.sql': 'names the old objects to rename them',
    'packages/plugin-api/CHANGELOG.md': 'history of the plugin API',
    // Frozen names.
    'src/platform/kernelSqlRelations.ts': 'the old relation names stay protected from plugins (derived from the migration files)',
    // The cut itself: code and tests that name the retired spelling to refuse or migrate it.
    'src/plugins/formerBlueprintNames.ts': 'the former block, key and field, spelled once to refuse them by name',
    'src/plugins/retiredPluginKinds.ts': 'the former manifest kind, a row of the retired kinds',
    'test/blueprintRetiredKind.test.ts': 'proves the former kind is refused',
    'test/retiredManifestNames.test.ts': 'proves the former block and template key are refused',
    'test/pluginBoundary.test.ts': 'pins the list of retired kinds',
    'test/moderatorEngineRoutes.test.ts': 'proves the former body field is refused',
    'test/blueprintModeratorRenameMigrations.pg.test.ts': 'seeds old-shaped rows for the rename migrations',
    'test/agentBlueprint.pg.test.ts': 'replays the history of the column from 0067',
    'test/kernelCapabilityGrantsMigration.pg.test.ts': 'seeds rows in the names of the time migration 0128 ran',
    'test/contextMemoryOffToMembers.pg.test.ts': 'seeds rows in the names of the time migration 0122 ran',
    'test/consultation/discussionRollout.pg.test.ts': 'seeds rows in the names of the time migration 0100 ran',
    'test/rebrand/renamedTableLocations.test.ts': 'pins that the rebrand instance migration lists each renamed table under its old and its new name',
    'test/moduleOwnTurnStores.test.ts': 'the global key of the time before ADR 0442, forged as attack input',
    [SELF]: 'this guard',
  },
};

describe('ADR 0457 — an agent is built from a blueprint; the code no longer says archetype', () => {
  it('the old word is left nowhere outside the allow-list', () => {
    assert.deepEqual(leftovers(GUARD), [], 'say blueprint (ADR 0457), or add the place to the allow-list with its reason');
  });

  it('every allow-list entry still exists and still needs its place', () => {
    assert.deepEqual(staleAllowances(GUARD, SELF), [], 'remove the entry');
  });

  it('the scan finds every spelling and leaves the frozen names alone', () => {
    const old = [
      "import { getArchetype } from '@idaria/orchestrator';",
      'const row = await pool.query(`SELECT archetype FROM agents`);',
      "kind: 'archetype'",
      'ARCHETYPE_OMISSIONS.includes(value)',
      "res.status(409).json({ error: 'archetype_omits' });",
      'INSERT INTO agent_archetypes (id) VALUES ($1)',
      '// Ein Archetyp für die Datenbanktests.',
    ];
    for (const line of old) assert.equal(findings(GUARD, 'x.ts', line).length, 1, line);

    const kept = [
      'createHmac(\'sha256\', secret).update(`idaria:archetype-db:v1:${role}`)',
      "const MIGRATION = '0070_agent_archetypes.sql';",
      '// see docs/adr/0015-agent-archetypes-delivered-by-archetype-plugins.md',
      "const descriptor = getBlueprint('moderator');",
    ];
    for (const line of kept) assert.deepEqual(findings(GUARD, 'x.ts', line), [], line);
  });
});

// Every name of the old word the code keeps on purpose, pinned: a change of
// one of them is a decision, not a clean-up.
describe('ADR 0457 — the frozen names of the old word', () => {
  it('the role password is derived with the label of the first release', () => {
    const secret = Buffer.from('an-instance-secret');
    const role = 'idaria_plg_acme_coach_rt';
    const expected = `A1-${createHmac('sha256', secret).update(`idaria:archetype-db:v1:${role}`).digest('base64url')}`;
    assert.equal(blueprintRolePassword(secret, role), expected);
  });

  it('the relation names of the applied migrations stay reserved next to the new ones', () => {
    for (const name of [
      'agent_archetypes',
      'agents_refuse_archetype_change',
      'agents_sync_kind_archetype',
      'agent_blueprints',
      'agents_refuse_blueprint_change',
    ]) {
      assert.ok(KERNEL_SQL_RELATIONS.has(name), name);
    }
  });

  it('the former kind and key are refused, never read: no kind list and no reader holds them', () => {
    assert.equal(FORMER_BLUEPRINT_KEY, 'archetype');
    assert.ok(!(PLUGIN_KINDS as readonly string[]).includes(FORMER_BLUEPRINT_KEY));
    assert.deepEqual(retiredManifestKind(FORMER_BLUEPRINT_KEY)?.successors, ['blueprint']);
  });

  it('the rename migrations rewrite no row of the admin audit log', () => {
    for (const file of ['migrations/0155_agent_blueprints.sql', 'migrations/0156_moderator_moderation.sql']) {
      const statements = readScanned(file)
        .split('\n')
        .filter((line) => !line.trimStart().startsWith('--'))
        .join('\n');
      assert.ok(!/admin_audit/.test(statements), `${file} must not touch admin_audit`);
    }
  });
});
