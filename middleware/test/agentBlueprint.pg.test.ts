/**
 * #2088 — `agents.blueprint` and the blueprint registry against a real
 * Postgres, on a database that went through the whole history of the column:
 *
 *   0067  `agents.kind`, a closed CHECK (`standard`, `facilitator`)
 *   0070  `agents.archetype` next to it, with a registry (expand)
 *   0071  the registry is the vocabulary
 *   0079  `kind` goes (contract)
 *   0155  `archetype` -> `blueprint`, `agent_archetypes` -> `agent_blueprints`
 *   0156  the seeded blueprint `facilitator` -> `moderator`
 *
 * The rows are written the way an instance of 0067 wrote them (the old names
 * appear here for that reason), and the store of this release works on the
 * result:
 *  - rows that existed before keep their blueprint under its new id;
 *  - the blueprint never changes; an unregistered blueprint is refused;
 *  - a third blueprint exists once it is registered;
 *  - nothing of `kind` is left.
 *
 * The steps between 0070 and 0079 (two columns kept equal by a trigger) are
 * history no release reads any more; the store of this release cannot run on
 * them, so they are not replayed here.
 */

import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Pool } from 'pg';

import { probePgTest } from './_helpers/pgTestDb.js';

import { ConfigStore } from '../packages/harness-agent-runtime/src/registry/configStore.js';
import { blueprintOf, blueprintOmits } from '../packages/harness-agent-runtime/src/registry/blueprint.js';

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'agentBlueprint',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const SCHEMA = `agent_blueprint_${String(process.pid)}`;
const BEFORE = ['0001_multi_orchestrator.sql', '0002_fix_notify_trigger.sql', '0067_agent_kind.sql'];
const HISTORY = [
  '0070_agent_archetypes.sql',
  '0071_agent_archetypes_open.sql',
  '0079_drop_agents_kind.sql',
  // 0156 renames a trigger of the default-agent table.
  '0081_agent_default_entries.sql',
  '0155_agent_blueprints.sql',
  '0156_moderator_moderation.sql',
];

describe('agents.blueprint (pg, migrations 0067 to 0156)', { skip: !pgAvailable }, () => {
  let pool: Pool;
  let store: ConfigStore;
  const sql = (file: string): Promise<string> => readFile(resolve(MIGRATIONS_DIR, file), 'utf8');
  const blueprints = async (): Promise<[string, string][]> =>
    (
      await pool.query<{ slug: string; blueprint: string }>('SELECT slug, blueprint FROM agents ORDER BY slug')
    ).rows.map((r) => [r.slug, r.blueprint]);

  before(async () => {
    const bootstrap = new Pool({ connectionString: PG_URL, max: 1 });
    await bootstrap.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await bootstrap.query(`CREATE SCHEMA ${SCHEMA}`);
    await bootstrap.end();
    pool = new Pool({ connectionString: PG_URL, max: 2, options: `-c search_path=${SCHEMA},public` });
    for (const file of BEFORE) await pool.query(await sql(file));
    // The live instance of 0067: standard agents and facilitators.
    await pool.query(
      `INSERT INTO agents (slug, name, kind) VALUES
         ('legacy-hr', 'HR', 'standard'),
         ('legacy-mona', 'Mona', 'facilitator'),
         ('legacy-theo', 'Theo', 'facilitator')`,
    );
    for (const file of HISTORY) await pool.query(await sql(file));
    store = new ConfigStore(pool);
  });

  after(async () => {
    await pool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await pool.end();
  });

  beforeEach(async () => {
    await pool.query(`DELETE FROM agents WHERE slug NOT LIKE 'legacy-%'`);
  });

  it('existing rows keep their blueprint under its new id, and the registry holds the two seeded ones', async () => {
    assert.deepEqual(await blueprints(), [
      ['legacy-hr', 'standard'],
      ['legacy-mona', 'moderator'],
      ['legacy-theo', 'moderator'],
    ]);
    const registry = await pool.query<{ id: string; source: string }>('SELECT id, source FROM agent_blueprints ORDER BY id');
    assert.deepEqual(registry.rows, [
      { id: 'moderator', source: 'kernel' },
      { id: 'standard', source: 'kernel' },
    ]);
  });

  it('a second application of both renames changes nothing and does not trip the immutability trigger', async () => {
    const before = await blueprints();
    for (const file of ['0155_agent_blueprints.sql', '0156_moderator_moderation.sql']) {
      await pool.query(await sql(file));
      await pool.query(await sql(file));
    }
    assert.deepEqual(await blueprints(), before);
    const triggers = await pool.query<{ tgname: string }>(
      `SELECT tgname FROM pg_trigger
        WHERE tgrelid = 'agents'::regclass AND NOT tgisinternal
          AND (tgname LIKE '%blueprint%' OR tgname LIKE '%kind%' OR tgname LIKE '%arche%')
        ORDER BY tgname`,
    );
    assert.deepEqual(triggers.rows.map((r) => r.tgname), ['agents_blueprint_immutable']);
  });

  it('the store of this release creates and reads agents of both blueprints', async () => {
    const mara = await store.createAgent({ slug: 'mara', name: 'Mara', blueprint: 'moderator' });
    const hr = await store.createAgent({ slug: 'hr', name: 'HR' });
    assert.deepEqual([mara.blueprint, hr.blueprint], ['moderator', 'standard']);
    assert.deepEqual((await blueprints()).filter(([slug]) => !slug.startsWith('legacy-')), [
      ['hr', 'standard'],
      ['mara', 'moderator'],
    ]);
    // What the code decides on.
    assert.equal(blueprintOf(mara), 'moderator');
    assert.equal(blueprintOmits(mara, 'memory'), true);
    assert.equal(blueprintOmits(hr, 'memory'), false);
  });

  it('refuses an unregistered blueprint, the former id included', async () => {
    for (const unregistered of ['coach', 'facilitator']) {
      await assert.rejects(
        pool.query(`INSERT INTO agents (slug, name, blueprint) VALUES ('x', 'X', $1)`, [unregistered]),
        (err: { constraint?: string }) => err.constraint === 'agents_blueprint_fkey',
      );
      await assert.rejects(store.createAgent({ slug: 'y', name: 'Y', blueprint: unregistered }));
    }
    assert.deepEqual((await blueprints()).filter(([slug]) => !slug.startsWith('legacy-')), []);
  });

  it('refuses to change the blueprint after insert, in both directions; other updates work', async () => {
    const hr = await store.createAgent({ slug: 'hr', name: 'HR' });
    await store.createAgent({ slug: 'mara', name: 'Mara', blueprint: 'moderator' });
    for (const [slug, target] of [
      ['hr', 'moderator'],
      ['mara', 'standard'],
      ['legacy-mona', 'standard'],
    ] as const) {
      await assert.rejects(
        pool.query('UPDATE agents SET blueprint = $2 WHERE slug = $1', [slug, target]),
        (err: { constraint?: string; message?: string }) =>
          err.constraint === 'agents_blueprint_immutable' && /agents\.blueprint is fixed at creation/.test(err.message ?? ''),
      );
    }
    const renamed = await pool.query<{ name: string; blueprint: string }>(
      `UPDATE agents SET name = 'People' WHERE id = $1 RETURNING name, blueprint`,
      [hr.id],
    );
    assert.deepEqual(renamed.rows[0], { name: 'People', blueprint: 'standard' });
  });

  it('a third blueprint can exist once it is registered; unregistered stays refused', async () => {
    await assert.rejects(
      pool.query(`INSERT INTO agents (slug, name, blueprint) VALUES ('c1', 'C1', 'coach')`),
      (err: { constraint?: string }) => err.constraint === 'agents_blueprint_fkey',
    );
    await pool.query(`INSERT INTO agent_blueprints (id, source) VALUES ('coach', '@acme/blueprint-coach')`);
    const coach = await store.createAgent({ slug: 'c1', name: 'C1', blueprint: 'coach' });
    assert.equal(coach.blueprint, 'coach');
    // Fixed at creation, like every blueprint.
    await assert.rejects(
      pool.query(`UPDATE agents SET blueprint = 'standard' WHERE slug = 'c1'`),
      (err: { constraint?: string }) => err.constraint === 'agents_blueprint_immutable',
    );
    // A registry row that agents reference cannot be removed from under them.
    await assert.rejects(pool.query(`DELETE FROM agent_blueprints WHERE id = 'coach'`));
    await pool.query(`DELETE FROM agents WHERE slug = 'c1'`);
    await pool.query(`DELETE FROM agent_blueprints WHERE id = 'coach'`);
  });

  it('nothing of the predecessor column and of the old names is left', async () => {
    const columns = await pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'agents'
          AND column_name IN ('kind', 'archetype', 'blueprint')`,
    );
    assert.deepEqual(columns.rows.map((r) => r.column_name), ['blueprint']);
    const functions = await pool.query<{ proname: string }>(
      `SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = current_schema()
          AND p.proname IN ('agents_sync_kind_archetype', 'agents_refuse_kind_change', 'agents_refuse_archetype_change')`,
    );
    assert.deepEqual(functions.rows, []);
    const tables = await pool.query<{ tablename: string }>(
      `SELECT tablename FROM pg_tables WHERE schemaname = current_schema() AND tablename IN ('agent_archetypes', 'agent_blueprints')`,
    );
    assert.deepEqual(tables.rows.map((r) => r.tablename), ['agent_blueprints']);
  });
});
