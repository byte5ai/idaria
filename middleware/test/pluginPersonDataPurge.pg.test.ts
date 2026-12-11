import { strict as assert } from 'node:assert';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Pool } from 'pg';
import type { SqlTableDeclaration } from '@idaria/plugin-api';

import { runMultiOrchestratorMigrations } from '../packages/harness-orchestrator/src/registry/migrator.js';
import { deleteKeptObjectKeyPrefixes, recordKeptObjectKeyPrefix } from '../src/platform/keptObjectKeyPrefixes.js';
import {
  createPersonDataDeclarationStore,
  type PersonDataDeclarationStore,
} from '../src/platform/personDataDeclarationStore.js';
import type { EvidenceIndex, PluginEvidence } from '../src/platform/pluginDataMigrationScan.js';
import { PLUGIN_MIGRATION_LOCK_NS } from '../src/platform/pluginMigrations.js';
import { buildPersonValueSets } from '../src/services/personIdentityValues.js';
import {
  PluginDataPurgeError,
  createPluginPersonDataLayer,
  type PluginDataPlan,
} from '../src/services/pluginPersonDataPurge.js';
import { applyChatRename } from './_helpers/chatRenamedSql.js';
import { endAndDisconnect, probePgTest } from './_helpers/pgTestDb.js';

/**
 * ADR 0426 on real Postgres: migration 0149, the declaration store and its
 * version rule, and the plugin layer of a user purge — delete, anonymise
 * with one pseudonym per run, jsonb paths, contested and unreachable tables,
 * undeclared plugin tables, the kernel's own declarations for teams_* and
 * dev_* with the attachment files, and the rollback of the whole layer when a
 * statement fails; declarations the live table refuses (length, json, array,
 * unique indexes, a longer prefix), a count that fails and a lock held
 * elsewhere. The own-database case (ADR 0166) with a non-superuser kernel is
 * `pluginPersonDataArchetype.pg.test.ts`. Runs in a schema of its own, owned by a
 * NON-superuser kernel role that runs the migrations, the fixtures and the purge (a superuser
 * would pass every privilege check and hide a fault); needs a Postgres in
 * `GRAPH_PG_TEST_URL` or `MEMORY_PG_TEST_URL` and skips without one.
 */

const { url: PG_URL, reachable: pgUp } = await probePgTest({
  label: 'pluginPersonDataPurge',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL'],
});

const HERE = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = resolve(HERE, '..', 'migrations');
const GRAPH_MIGRATIONS = resolve(HERE, '..', 'packages', 'harness-knowledge-graph-neon', 'src', 'migrations');
const SCHEMA = `n0426_${String(process.pid)}`;
const KERNEL_ROLE = `n0426_kernel_${String(process.pid)}`;
// Own database: the shared test database holds other suites' kernel tables,
// owned by the superuser; a migration's unqualified `to_regclass` would find
// them through `public` and the non-superuser kernel role would be refused.
const DATABASE = `n0426_db_${String(process.pid)}`;
const KERNEL_PASSWORD = randomBytes(18).toString('base64url');

// The person: fictional, with every form the fixtures store.
const IDARIA_USER = '4c1d7e20-0000-4000-8000-00000000c0de';
const AAD = 'aad1aad1-0000-4000-8000-0000000000a1';
const EMAIL = 'testperson.alpha@example.test';
const OTHER_AAD = 'aad2aad2-0000-4000-8000-0000000000a2';
const PRINCIPAL = `user:${AAD}`;

const sets = buildPersonValueSets({
  idariaUserId: IDARIA_USER,
  accountIds: [],
  identities: [{ channelKind: 'teams', channelUserId: AAD }],
  emails: [EMAIL],
});

const VOTES = '@fixture/votes';
const OTHER = '@fixture/other';
const VOTES_LEDGER = 'plg_fixture_votes_migrations';

const votesTables: SqlTableDeclaration[] = [
  {
    name: 'plg_fixture_votes_ballots',
    person: { keys: [{ column: 'voter', form: 'principal' }], action: 'delete' },
  },
  {
    name: 'plg_fixture_votes_members',
    person: {
      keys: [
        { column: 'principal_id', form: 'principal' },
        { column: 'email', form: 'email' },
      ],
      action: 'anonymize',
      set: { principal_id: 'pseudonym', display_name: { value: 'removed' }, email: null },
      free_text: ['note'],
    },
  },
  {
    name: 'plg_fixture_votes_meetings',
    person: {
      keys: [
        { column: 'state', json_path: ['organizer', 'aadObjectId'], form: 'aad_object_id' },
        { column: 'state', json_path: ['attendees', '*', 'id'], form: 'idaria_user_id' },
      ],
      action: 'delete',
    },
  },
  {
    name: 'plg_fixture_votes_badcol',
    person: { keys: [{ column: 'missing', form: 'email' }], action: 'delete' },
  },
  { name: 'fixture_shared_notes', person: { keys: [{ column: 'author', form: 'email' }], action: 'delete' } },
  { name: 'fixture_contested_notes', person: { keys: [{ column: 'author', form: 'email' }], action: 'delete' } },
  { name: 'plg_fixture_votes_runtime', person: 'none' },
];

class RecordingObjects {
  deleted: string[] = [];
  delete(key: string): Promise<void> {
    this.deleted.push(key);
    return Promise.resolve();
  }
}

async function count(pool: Pool, sql: string, values: unknown[] = []): Promise<number> {
  const res = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, values);
  return res.rows[0]?.n ?? 0;
}

describe('plugin person data (ADR 0426) on real Postgres', { skip: !pgUp }, () => {
  let superuser: Pool;
  let superuserInDb: Pool | undefined;
  let pool: Pool;
  let store: PersonDataDeclarationStore;

  before(async () => {
    superuser = new Pool({ connectionString: PG_URL, max: 1 });
    await superuser.query(`DROP DATABASE IF EXISTS ${DATABASE} WITH (FORCE)`);
    await superuser.query(`DROP ROLE IF EXISTS ${KERNEL_ROLE}`);
    await superuser.query(`CREATE ROLE ${KERNEL_ROLE} LOGIN NOSUPERUSER PASSWORD '${KERNEL_PASSWORD}'`);
    await superuser.query(`CREATE DATABASE ${DATABASE} OWNER ${KERNEL_ROLE}`);
    const suUrl = new URL(PG_URL as string);
    suUrl.pathname = `/${DATABASE}`;
    superuserInDb = new Pool({ connectionString: suUrl.toString(), max: 1 });
    await superuserInDb.query('CREATE EXTENSION IF NOT EXISTS pgcrypto');
    await superuserInDb.query(`CREATE SCHEMA ${SCHEMA} AUTHORIZATION ${KERNEL_ROLE}`);
    const kernelUrl = new URL(PG_URL as string);
    kernelUrl.username = KERNEL_ROLE;
    kernelUrl.password = KERNEL_PASSWORD;
    kernelUrl.pathname = `/${DATABASE}`;
    pool = new Pool({ connectionString: kernelUrl.toString(), max: 4, options: `-c search_path=${SCHEMA},public` });
    const role = await pool.query<{ su: boolean }>('SELECT rolsuper AS su FROM pg_roles WHERE rolname = current_user');
    assert.equal(role.rows[0]?.su, false, 'the kernel role of this suite is no superuser');
    await runMultiOrchestratorMigrations(pool, () => undefined, MIGRATIONS_DIR);
    // CI applies every core migration twice: 0149 must be idempotent.
    await pool.query(await readFile(resolve(MIGRATIONS_DIR, '0149_plugin_person_data_declarations.sql'), 'utf8'));
    for (const file of ['0013_teams_attachments.sql', '0031_teams_conversation_refs.sql']) {
      await pool.query(await readFile(resolve(GRAPH_MIGRATIONS, file), 'utf8'));
    }
    // The Teams tables carry today's names (knowledge-graph 0043).
    await applyChatRename(pool, 'graph');
    store = createPersonDataDeclarationStore(pool);
  });

  after(async () => {
    // Wait for the sessions to close before the forced drop (57P01 otherwise).
    if (pool) await endAndDisconnect(pool);
    if (superuserInDb) await endAndDisconnect(superuserInDb);
    await superuser.query(`DROP DATABASE IF EXISTS ${DATABASE} WITH (FORCE)`).catch(() => undefined);
    await superuser.query(`DROP ROLE IF EXISTS ${KERNEL_ROLE}`).catch(() => undefined);
    await superuser.end();
  });

  it('PG: the version activated last wins; what it drops stays, withdrawn', async () => {
    const base = { pluginId: '@fixture/versions', schemaName: null, ledger: 'plg_fixture_versions_migrations', personPaths: [] };
    const a: SqlTableDeclaration = { name: 'plg_fixture_versions_a', person: 'none' };
    const b: SqlTableDeclaration = { name: 'plg_fixture_versions_b', person: 'none' };
    await store.record({ ...base, pluginVersion: '1.0.0', tables: [a, b], personPaths: ['fixture/{email}'] });
    const second = await store.record({ ...base, pluginVersion: '2.0.0', tables: [a] });
    assert.equal(second.withdrawn, 2);
    let rows = (await store.list()).tables.filter((t) => t.pluginId === '@fixture/versions');
    assert.deepEqual(
      rows.map((t) => [t.table, t.pluginVersion, t.withdrawn]),
      [
        ['plg_fixture_versions_a', '2.0.0', false],
        ['plg_fixture_versions_b', '1.0.0', true],
      ],
    );
    assert.equal((await store.list()).paths.find((p) => p.template === 'fixture/{email}')?.withdrawn, true);
    // A downgrade is an activation like any other.
    await store.record({ ...base, pluginVersion: '1.0.0', tables: [a, b] });
    rows = (await store.list()).tables.filter((t) => t.pluginId === '@fixture/versions');
    assert.ok(rows.every((t) => !t.withdrawn && t.pluginVersion === '1.0.0'));
    assert.equal(await store.withdrawAll('@fixture/versions'), 2);
  });

  describe('the purge layer', () => {
    let plan: PluginDataPlan;
    const objects = new RecordingObjects();
    const layer = () =>
      createPluginPersonDataLayer({
        pool,
        declarations: store,
        knownPlugins: () => [{ id: VOTES, ledger: VOTES_LEDGER }],
        objectStore: () => objects,
        objectKeyPrefix: 'teams-attachments',
        sharedSchema: SCHEMA,
        log: () => undefined,
      });

    before(async () => {
      await pool.query(`
        CREATE TABLE plg_fixture_votes_migrations (filename text PRIMARY KEY, checksum text);
        CREATE TABLE plg_fixture_votes_ballots (id serial PRIMARY KEY, voter text, meeting text);
        CREATE TABLE plg_fixture_votes_members (id serial PRIMARY KEY, principal_id text NOT NULL,
          email text, display_name text, note text);
        CREATE TABLE plg_fixture_votes_meetings (id serial PRIMARY KEY, state jsonb);
        CREATE TABLE plg_fixture_votes_badcol (id serial PRIMARY KEY, author text);
        CREATE TABLE plg_fixture_votes_old (id serial PRIMARY KEY, voter text);
        CREATE TABLE plg_fixture_votes_extra (id serial PRIMARY KEY, anything text);
        CREATE TABLE fixture_shared_notes (id serial PRIMARY KEY, author text);
        CREATE TABLE fixture_contested_notes (id serial PRIMARY KEY, author text);
        CREATE TABLE fixture_nosql_notes (id serial PRIMARY KEY, author text);
      `);
      await pool.query(
        `INSERT INTO plg_fixture_votes_ballots (voter, meeting) VALUES ($1, 'm1'), ($1, 'm2'), ('user:someone-else', 'm1'), (upper($1), 'm3')`,
        [PRINCIPAL],
      );
      await pool.query(
        `INSERT INTO plg_fixture_votes_members (principal_id, email, display_name, note) VALUES
           ($1, $2, 'Testperson Alpha', 'prefers mornings'), ('user:testperson-beta', 'testperson.beta@example.test', 'Testperson Beta', 'n'),
           ('user:legacy-row', upper($2), 'Testperson A.', '')`,
        [PRINCIPAL, EMAIL],
      );
      await pool.query(
        `INSERT INTO plg_fixture_votes_meetings (state) VALUES
           (jsonb_build_object('organizer', jsonb_build_object('aadObjectId', $1::text))),
           (jsonb_build_object('attendees', jsonb_build_array(jsonb_build_object('id', 'x'), jsonb_build_object('id', $2::text)))),
           (jsonb_build_object('attendees', 'not-an-array')),
           (jsonb_build_object('organizer', jsonb_build_object('aadObjectId', $3::text)))`,
        [AAD, IDARIA_USER, OTHER_AAD],
      );
      await pool.query(`INSERT INTO plg_fixture_votes_old (voter) VALUES ($1), ('user:testperson-beta')`, [PRINCIPAL]);
      for (const table of ['fixture_shared_notes', 'fixture_contested_notes', 'fixture_nosql_notes']) {
        await pool.query(`INSERT INTO ${table} (author) VALUES ($1)`, [EMAIL]);
      }
      // Kernel tables of the two Hub plugins.
      await pool.query(
        `INSERT INTO teams_attachments (tenant, chat_id, user_id, storage_key, file_name, content_type, size_bytes, sha256, source)
         VALUES ('t', 'c1', $1, 'teams-attachments/t/c1/a.png', 'a.png', 'image/png', 1, 'h1', 'teams.file'),
                ('t', 'c1', $1, 'teams-attachments/t/c1/kept.png', 'kept.png', 'image/png', 1, 'h2', 'teams.file'),
                ('t', 'c1', upper($1), 'elsewhere/a.png', 'x.png', 'image/png', 1, 'h3', 'teams.file'),
                ('t', 'c1', $2, 'teams-attachments/t/c1/other.png', 'o.png', 'image/png', 1, 'h4', 'teams.file')`,
        [AAD, OTHER_AAD],
      );
      await pool.query(
        `INSERT INTO generated_objects (storage_key, producer) VALUES ('teams-attachments/t/c1/kept.png', 'fixture')`,
      );
      await pool.query(
        `INSERT INTO teams_chat_refs (chat_id, ref) VALUES
           ('c-dm', jsonb_build_object('user', jsonb_build_object('aadObjectId', $1::text, 'name', 'Testperson Alpha'))),
           ('c-other', jsonb_build_object('user', jsonb_build_object('aadObjectId', $2::text)))`,
        [AAD, OTHER_AAD],
      );
      const repo = await pool.query<{ id: string }>(
        `INSERT INTO dev_repos (owner, name, clone_url, credential_kind, credential_ref, created_by)
         VALUES ('acme', 'site', 'https://example.test/acme/site.git', 'pat', 'repo/x', $1) RETURNING id`,
        [EMAIL],
      );
      const job = await pool.query<{ id: string }>(
        `INSERT INTO dev_jobs (repo_id, kind, brief, source, backend, created_by)
         VALUES ($1, 'analyze', 'look at the login page', 'chat', 'local', $2) RETURNING id`,
        [repo.rows[0]!.id, AAD],
      );
      await pool.query(
        `INSERT INTO dev_job_gates (job_id, principal_kind, principal_ref, resolved_by)
         VALUES ($1, 'user', $2, $3)`,
        [job.rows[0]!.id, IDARIA_USER, AAD],
      );
      await pool.query(`INSERT INTO plugin_sql_grants (plugin_id, ledger, granted_by) VALUES ($1, $2, 'fixture')`, [
        VOTES,
        VOTES_LEDGER,
      ]);
      // v1 declared `plg_fixture_votes_old`; v2 (the current one) does not.
      await store.record({
        pluginId: VOTES,
        pluginVersion: '1.0.0',
        schemaName: null,
        ledger: VOTES_LEDGER,
        tables: [{ name: 'plg_fixture_votes_old', person: { keys: [{ column: 'voter', form: 'principal' }], action: 'delete' } }],
        personPaths: [],
      });
      await store.record({ pluginId: VOTES, pluginVersion: '2.0.0', schemaName: null, ledger: VOTES_LEDGER, tables: votesTables, personPaths: [] });
      await store.record({
        pluginId: OTHER,
        pluginVersion: '1.0.0',
        schemaName: null,
        ledger: 'plg_fixture_other_migrations',
        tables: [
          { name: 'fixture_shared_notes', person: 'none' },
          { name: 'fixture_contested_notes', person: { keys: [{ column: 'author', form: 'email' }], action: 'delete' } },
        ],
        personPaths: [],
      });
      // A version without `permissions.sql` (no ledger) that owns no database:
      // a row stored before activation refused such declarations.
      await store.record({
        pluginId: '@fixture/nosql',
        pluginVersion: '1.0.0',
        schemaName: null,
        ledger: null,
        tables: [{ name: 'fixture_nosql_notes', person: { keys: [{ column: 'author', form: 'email' }], action: 'delete' } }],
        personPaths: [],
      });
    });

    it('PG: plans counts per table, what it cannot reach and what nobody declared', async () => {
      plan = await layer().plan(sets);
      const byTable = Object.fromEntries(plan.counts.map((c) => [c.table, c.rows]));
      assert.equal(byTable['plg_fixture_votes_ballots'], 3, 'principal compared without case');
      assert.equal(byTable['plg_fixture_votes_members'], 2, 'principal or e-mail');
      assert.equal(byTable['plg_fixture_votes_meetings'], 2, 'organizer and array element');
      assert.equal(byTable['plg_fixture_votes_old'], 1, 'a withdrawn declaration is still used');
      assert.equal(byTable['teams_attachments'], 3);
      assert.equal(byTable['teams_chat_refs'], 1);
      assert.equal(byTable['dev_jobs'], 1);
      assert.equal(byTable['dev_job_gates'], 1);
      assert.equal(byTable['dev_repos'], 1);
      assert.deepEqual(
        plan.unreachable.filter((u) => u.pluginId.startsWith('@fixture/')).map((u) => `${u.pluginId}/${u.table}:${u.reason}`).sort(),
        // Two keyed claims make a table contested. `@fixture/other`'s
        // `person: none` on fixture_shared_notes claims nothing. A plugin
        // without database access does not reach a table through the kernel.
        [
          '@fixture/nosql/fixture_nosql_notes:sql_not_declared',
          '@fixture/other/fixture_contested_notes:contested',
          '@fixture/votes/fixture_contested_notes:contested',
          '@fixture/votes/plg_fixture_votes_badcol:column_missing',
        ],
      );
      assert.equal(byTable['fixture_shared_notes'], 1, 'a person: none of another plugin does not block it');
      assert.deepEqual(plan.undeclared.filter((u) => u.pluginId === VOTES), [{ pluginId: VOTES, tables: 1 }]);
      assert.deepEqual(plan.freeText.find((f) => f.pluginId === VOTES), {
        pluginId: VOTES,
        table: 'plg_fixture_votes_members',
        columns: ['note'],
      });
      // The kernel names the prose of dev-platform's tables without person keys.
      assert.deepEqual(
        plan.freeText.filter((f) => f.pluginId === '@idaria/dev-platform').map((f) => `${f.table}:${f.columns.join(',')}`).sort(),
        ['dev_job_artifacts:content', 'dev_job_events:payload', 'dev_job_gates:answers', 'dev_jobs:brief,error'],
      );
    });

    it('PG: executes in one transaction, with one pseudonym, and deletes the files after the commit', async () => {
      plan = await layer().plan(sets);
      const outcome = await layer().execute(plan, sets);
      assert.ok(outcome.rowsDeleted >= 3 + 2 + 1 + 3 + 1);
      assert.equal(await count(pool, 'plg_fixture_votes_ballots'), 1);
      assert.equal(await count(pool, 'plg_fixture_votes_meetings'), 2);
      assert.equal(await count(pool, 'plg_fixture_votes_old'), 1);
      // Contested: nobody touches it. Claimed by a keyed declaration and a
      // `person: none` one: the keyed one runs. No database access: untouched.
      assert.equal(await count(pool, 'fixture_contested_notes'), 1);
      assert.equal(await count(pool, 'fixture_shared_notes'), 0);
      assert.equal(await count(pool, 'fixture_nosql_notes'), 1);
      // Group data keeps the row and loses the person.
      const members = await pool.query<{ principal_id: string; email: string | null; display_name: string; note: string }>(
        `SELECT principal_id, email, display_name, note FROM plg_fixture_votes_members ORDER BY id`,
      );
      assert.equal(members.rows[1]?.principal_id, 'user:testperson-beta');
      const pseudonym = members.rows[0]!.principal_id;
      assert.match(pseudonym, /^purged:[A-Za-z0-9_-]{16,}$/);
      assert.equal(members.rows[0]?.email, null);
      assert.equal(members.rows[0]?.display_name, 'removed');
      assert.equal(members.rows[2]?.principal_id, pseudonym, 'one pseudonym per run');
      // dev_* is anonymised with the same pseudonym.
      const job = await pool.query<{ created_by: string; brief: string }>('SELECT created_by, brief FROM dev_jobs');
      assert.equal(job.rows[0]?.created_by, pseudonym);
      const gate = await pool.query<{ principal_ref: string; resolved_by: string }>('SELECT principal_ref, resolved_by FROM dev_job_gates');
      assert.deepEqual([gate.rows[0]?.principal_ref, gate.rows[0]?.resolved_by], [pseudonym, pseudonym]);
      assert.equal((await pool.query<{ created_by: string }>('SELECT created_by FROM dev_repos')).rows[0]?.created_by, pseudonym);
      // The pseudonym is written nowhere else.
      assert.ok(!JSON.stringify(outcome).includes(pseudonym));
      // Teams: rows gone, files deleted after the commit by the attachment
      // rules — a key a kernel row still references and a key outside the
      // prefix stay.
      assert.equal(await count(pool, 'teams_attachments'), 1);
      assert.equal(await count(pool, 'teams_chat_refs'), 1);
      assert.deepEqual(objects.deleted, ['teams-attachments/t/c1/a.png']);
      // A count only: the keys carry chat ids.
      assert.equal(outcome.filesLeft, 2);
      assert.equal(outcome.filesDeleted, 1);
    });

    it('PG: ADR 0446 — a file under the prefix recorded at the uninstall is deleted with the row', async () => {
      await pool.query(
        `INSERT INTO teams_attachments (tenant, chat_id, user_id, storage_key, file_name, content_type, size_bytes, sha256, source)
         VALUES ('t', 'c1', $1, 'own-files/t/c1/b.png', 'b.png', 'image/png', 1, 'h5', 'teams.file')`,
        [AAD],
      );
      // What the uninstall records from the setup field (`recordKeptData`).
      await recordKeptObjectKeyPrefix(pool, '@idaria/channel-teams', 'own-files', SCHEMA);
      try {
        const before = objects.deleted.length;
        const outcome = await layer().execute(await layer().plan(sets), sets);
        assert.deepEqual(objects.deleted.slice(before), ['own-files/t/c1/b.png']);
        assert.equal(outcome.filesDeleted, 1);
      } finally {
        await deleteKeptObjectKeyPrefixes(pool, '@idaria/channel-teams', SCHEMA);
      }
    });

    it('PG: a failing statement rolls the whole layer back', async () => {
      await pool.query(`
        CREATE TABLE plg_fixture_fk_parents (id serial PRIMARY KEY, owner text);
        CREATE TABLE plg_fixture_fk_children (id serial PRIMARY KEY,
          parent int NOT NULL REFERENCES plg_fixture_fk_parents(id) ON DELETE RESTRICT);
      `);
      const parent = await pool.query<{ id: number }>(`INSERT INTO plg_fixture_fk_parents (owner) VALUES ($1) RETURNING id`, [EMAIL]);
      await pool.query(`INSERT INTO plg_fixture_fk_children (parent) VALUES ($1)`, [parent.rows[0]!.id]);
      await pool.query(`INSERT INTO plg_fixture_votes_ballots (voter, meeting) VALUES ($1, 'm9')`, [PRINCIPAL]);
      // The failing plugin sorts after @fixture/votes; its author listed the parent first.
      const scoped: PersonDataDeclarationStore = {
        ...store,
        list: async () => {
          const all = await store.list();
          return { tables: all.tables.filter((t) => t.pluginId === VOTES), paths: [] };
        },
      };
      await store.record({
        pluginId: '@fixture/zz-fk',
        pluginVersion: '1.0.0',
        schemaName: null,
        ledger: 'plg_fixture_zz_fk_migrations',
        tables: [{ name: 'plg_fixture_fk_parents', person: { keys: [{ column: 'owner', form: 'email' }], action: 'delete' } }],
        personPaths: [],
      });
      const both: PersonDataDeclarationStore = {
        ...store,
        list: async () => {
          const all = await store.list();
          return {
            tables: all.tables.filter((t) => t.pluginId === VOTES || t.pluginId === '@fixture/zz-fk'),
            paths: [],
          };
        },
      };
      const failing = createPluginPersonDataLayer({
        pool,
        declarations: both,
        kernelDeclarations: {},
        objectKeyPrefix: 'teams-attachments',
        sharedSchema: SCHEMA,
        log: () => undefined,
      });
      const failingPlan = await failing.plan(sets);
      await assert.rejects(failing.execute(failingPlan, sets), (err: unknown) => {
        assert.ok(err instanceof PluginDataPurgeError);
        assert.equal(err.code, 'plugin_data_purge_failed');
        assert.equal(err.table, 'plg_fixture_fk_parents');
        assert.equal(err.sqlState, '23503');
        assert.ok(!err.message.includes(EMAIL));
        return true;
      });
      // @fixture/votes ran first and deleted its ballot; the rollback undid it.
      assert.equal(await count(pool, 'plg_fixture_fk_parents'), 1);
      assert.equal(await count(pool, `plg_fixture_votes_ballots WHERE voter = $1`, [PRINCIPAL]), 1);
      // Without the failing plugin the same layer runs.
      const ok = createPluginPersonDataLayer({
        pool,
        declarations: scoped,
        kernelDeclarations: {},
        objectKeyPrefix: 'teams-attachments',
        sharedSchema: SCHEMA,
      });
      const outcome = await ok.execute(await ok.plan(sets), sets);
      assert.ok(outcome.rowsDeleted >= 1);
      assert.equal(await count(pool, `plg_fixture_votes_ballots WHERE voter = $1`, [PRINCIPAL]), 0);
    });
  });

  describe('declarations the live table refuses, failed counts and busy locks', () => {
    const SHAPES = '@fixture/shapes';
    const SHAPES_LEDGER = 'plg_fixture_shapes_migrations';
    const anonymizePrincipal = (extra: Record<string, unknown> = {}) => ({
      keys: [
        { column: 'principal_id', form: 'principal' as const },
        { column: 'email', form: 'email' as const },
      ],
      action: 'anonymize' as const,
      set: { principal_id: 'pseudonym' as const, email: null, ...extra },
    });
    const shapesTables: SqlTableDeclaration[] = [
      // varchar(10) cannot hold the pseudonym; varchar(5) not the value.
      { name: 'plg_fixture_shapes_short', person: anonymizePrincipal() },
      {
        name: 'plg_fixture_shapes_short_value',
        person: { keys: [{ column: 'email', form: 'email' }], action: 'anonymize', set: { email: { value: 'removed-for-good' } } },
      },
      { name: 'plg_fixture_shapes_json', person: { keys: [{ column: 'state', form: 'aad_object_id' }], action: 'delete' } },
      { name: 'plg_fixture_shapes_arr', person: { keys: [{ column: 'members', form: 'principal' }], action: 'delete' } },
      // A fixed value in a unique index: the second person collides, always.
      { name: 'plg_fixture_shapes_static', person: anonymizePrincipal({ display_name: { value: 'removed' } }) },
      // A pseudonym in a unique index: two of this run's rows in one meeting collide.
      { name: 'plg_fixture_shapes_dup', person: anonymizePrincipal() },
      // The common case — one row per person under a primary key — runs.
      { name: 'plg_fixture_shapes_ok', person: anonymizePrincipal() },
      // Under the longer prefix of `@fixture/shapes-x`: not this plugin's.
      { name: 'plg_fixture_shapes_x_rows', person: { keys: [{ column: 'voter', form: 'principal' }], action: 'delete' } },
      // A delete has no unique check: a count that fails leaves it in the plan.
      { name: 'plg_fixture_shapes_slow', person: { keys: [{ column: 'voter', form: 'principal' }], action: 'delete' } },
    ];
    const scoped: () => PersonDataDeclarationStore = () => ({
      ...store,
      list: async () => {
        const all = await store.list();
        return { tables: all.tables.filter((t) => t.pluginId === SHAPES), paths: [] };
      },
    });
    const layer = () =>
      createPluginPersonDataLayer({
        pool,
        declarations: scoped(),
        kernelDeclarations: {},
        // `fixture` has a SHORTER prefix (`plg_fixture_`): it never takes a
        // name of @fixture/shapes (ADR 0426 D1, the longest prefix owns it).
        knownPlugins: () => [{ id: SHAPES, ledger: SHAPES_LEDGER }, { id: '@fixture/shapes-x' }, { id: 'fixture' }],
        objectKeyPrefix: 'teams-attachments',
        sharedSchema: SCHEMA,
        log: () => undefined,
      });

    before(async () => {
      await pool.query(`
        CREATE TABLE plg_fixture_shapes_short (id serial PRIMARY KEY, principal_id varchar(10), email text);
        CREATE TABLE plg_fixture_shapes_short_value (id serial PRIMARY KEY, email varchar(5));
        CREATE TABLE plg_fixture_shapes_json (id serial PRIMARY KEY, state jsonb);
        CREATE TABLE plg_fixture_shapes_arr (id serial PRIMARY KEY, members text[]);
        CREATE TABLE plg_fixture_shapes_static (id serial PRIMARY KEY, meeting text, principal_id text,
          email text, display_name text, UNIQUE (meeting, display_name));
        CREATE TABLE plg_fixture_shapes_dup (id serial PRIMARY KEY, meeting text, principal_id text,
          email text, UNIQUE (meeting, principal_id));
        CREATE TABLE plg_fixture_shapes_ok (principal_id text PRIMARY KEY, email text);
        CREATE TABLE plg_fixture_shapes_x_rows (id serial PRIMARY KEY, voter text);
        CREATE TABLE plg_fixture_shapes_slow (id serial PRIMARY KEY, voter text);
      `);
      // Matched by principal in one row and by e-mail in another, same meeting.
      await pool.query(
        `INSERT INTO plg_fixture_shapes_dup (meeting, principal_id, email) VALUES ('m1', $1, NULL), ('m1', 'user:legacy', $2), ('m2', 'user:testperson-beta', NULL)`,
        [PRINCIPAL, EMAIL],
      );
      await pool.query(`INSERT INTO plg_fixture_shapes_ok (principal_id, email) VALUES ($1, $2), ('user:testperson-beta', NULL)`, [PRINCIPAL, EMAIL]);
      await pool.query(`INSERT INTO plg_fixture_shapes_x_rows (voter) VALUES ($1)`, [PRINCIPAL]);
      await store.record({ pluginId: SHAPES, pluginVersion: '1.0.0', schemaName: null, ledger: SHAPES_LEDGER, tables: shapesTables, personPaths: [] });
    });

    it('PG: reports length, json, array, unique-index and prefix problems as unreachable; the rest runs', async () => {
      const plan = await layer().plan(sets);
      assert.deepEqual(
        Object.fromEntries(plan.unreachable.map((u) => [u.table, u.reason])),
        {
          plg_fixture_shapes_short: 'set_too_long',
          plg_fixture_shapes_short_value: 'set_too_long',
          plg_fixture_shapes_json: 'json_column_without_path',
          plg_fixture_shapes_arr: 'array_column',
          plg_fixture_shapes_static: 'set_unique_conflict',
          plg_fixture_shapes_dup: 'set_unique_conflict',
          plg_fixture_shapes_x_rows: 'contested',
        },
      );
      assert.deepEqual(plan.targets.map((t) => t.table), ['plg_fixture_shapes_ok', 'plg_fixture_shapes_slow']);
      assert.deepEqual(plan.countFailures, []);
      const outcome = await layer().execute(plan, sets);
      assert.equal(outcome.rowsAnonymized, 1);
      const rows = await pool.query<{ principal_id: string }>('SELECT principal_id FROM plg_fixture_shapes_ok ORDER BY principal_id');
      assert.match(rows.rows[0]?.principal_id ?? '', /^purged:/);
      assert.equal(await count(pool, 'plg_fixture_shapes_x_rows'), 1, 'the other plugin\'s table stays');
      assert.equal(await count(pool, 'plg_fixture_shapes_dup WHERE principal_id = $1', [PRINCIPAL]), 1, 'skipped, untouched');
    });

    it('PG: a count that fails is reported and still run; a unique check that fails skips its table', async () => {
      await pool.query(`INSERT INTO plg_fixture_shapes_ok (principal_id) VALUES ($1)`, [PRINCIPAL]);
      await pool.query(`INSERT INTO plg_fixture_shapes_slow (voter) VALUES ($1)`, [PRINCIPAL]);
      const holder = await pool.connect();
      try {
        await holder.query('BEGIN');
        await holder.query('LOCK TABLE plg_fixture_shapes_ok, plg_fixture_shapes_slow IN ACCESS EXCLUSIVE MODE');
        const plan = await layer().plan(sets);
        // The count of a table without unique checks: reported, the delete runs it.
        assert.deepEqual(plan.countFailures, [{ pluginId: SHAPES, table: 'plg_fixture_shapes_slow', sqlStateClass: '57' }]);
        assert.equal(plan.counts.find((c) => c.table === 'plg_fixture_shapes_slow')?.rows, null);
        // The unique check of a pseudonym index: not ruled out, so not run —
        // a 23505 there would roll back every other plugin's table too.
        assert.deepEqual(
          plan.unreachable.find((u) => u.table === 'plg_fixture_shapes_ok'),
          { pluginId: SHAPES, table: 'plg_fixture_shapes_ok', reason: 'unique_check_failed' },
        );
        assert.deepEqual(plan.targets.map((t) => t.table), ['plg_fixture_shapes_slow']);
        await holder.query('ROLLBACK');
        const outcome = await layer().execute(plan, sets);
        assert.equal(outcome.rowsDeleted, 1);
        assert.equal(outcome.rowsAnonymized, 0);
        assert.equal(await count(pool, 'plg_fixture_shapes_ok WHERE principal_id = $1', [PRINCIPAL]), 1, 'skipped, untouched');
      } finally {
        await holder.query('ROLLBACK').catch(() => undefined);
        holder.release();
      }
    });

    it('PG: a plugin lock held elsewhere answers busy, naming the lock; nothing is deleted', async () => {
      // The skipped row of the test before may still be there.
      await pool.query(`INSERT INTO plg_fixture_shapes_ok (principal_id) VALUES ($1) ON CONFLICT DO NOTHING`, [PRINCIPAL]);
      const plan = await layer().plan(sets);
      const holder = await pool.connect();
      try {
        await holder.query('SELECT pg_advisory_lock($1::int, hashtext($2)::int)', [PLUGIN_MIGRATION_LOCK_NS, SHAPES_LEDGER]);
        await assert.rejects(layer().execute(plan, sets), (err: unknown) => {
          assert.ok(err instanceof PluginDataPurgeError);
          assert.equal(err.code, 'plugin_data_busy');
          assert.equal(err.step, 'lock');
          assert.equal(err.sqlState, '55P03');
          assert.match(err.message, /@fixture\/shapes.*ledger lock/);
          return true;
        });
        assert.equal(await count(pool, 'plg_fixture_shapes_ok WHERE principal_id = $1', [PRINCIPAL]), 1);
      } finally {
        await holder.query('SELECT pg_advisory_unlock_all()');
        holder.release();
      }
    });
  });
  describe('K5: D6 reads ADR 0425 evidence (b) for tables outside the prefix', () => {
    const CARDS = '@fixture/cards';
    const CARDS_LEDGER = 'plg_fixture_cards_migrations';
    // What ADR 0425's scanner reads from the package: 0001 is applied, 0002 is not.
    const evidence: EvidenceIndex = new Map([
      [
        CARDS,
        {
          ledger: CARDS_LEDGER,
          files: new Map([
            ['0001_init.sql', { unqualified: new Set(['fixture_question_cards', 'plg_fixture_cards_rows', 'agents']), publicQualified: new Set<string>() }],
            ['0002_later.sql', { unqualified: new Set(['fixture_later_cards']), publicQualified: new Set<string>() }],
          ]),
          ownsDatabase: false,
          warnings: [],
        },
      ],
    ]);
    const scoped = (): PersonDataDeclarationStore => ({
      ...store,
      list: async () => {
        const all = await store.list();
        return { tables: all.tables.filter((t) => t.pluginId === CARDS), paths: [] };
      },
    });
    const layer = () =>
      createPluginPersonDataLayer({
        pool,
        declarations: scoped(),
        kernelDeclarations: {},
        evidence: () => Promise.resolve(evidence),
        objectKeyPrefix: 'teams-attachments',
        sharedSchema: SCHEMA,
        log: () => undefined,
      });

    before(async () => {
      await pool.query(`
        CREATE TABLE ${CARDS_LEDGER} (filename text PRIMARY KEY, checksum text);
        INSERT INTO ${CARDS_LEDGER} (filename, checksum) VALUES ('0001_init.sql', 'x');
        CREATE TABLE fixture_question_cards (id serial PRIMARY KEY, asked_by text);
        CREATE TABLE plg_fixture_cards_rows (id serial PRIMARY KEY);
        CREATE TABLE fixture_later_cards (id serial PRIMARY KEY);
      `);
    });

    it('PG: names an undeclared table the applied migrations create outside every prefix; a declared one not', async () => {
      let plan = await layer().plan(sets);
      // fixture_question_cards (outside, applied) + plg_fixture_cards_rows (prefix).
      // Not: the ledger, the unapplied 0002's table, a kernel relation.
      const mine = (p: PluginDataPlan) => p.undeclared.filter((u) => u.pluginId === CARDS);
      assert.deepEqual(mine(plan), [{ pluginId: CARDS, tables: 2 }]);
      await store.record({
        pluginId: CARDS,
        pluginVersion: '1.0.0',
        schemaName: null,
        ledger: CARDS_LEDGER,
        tables: [{ name: 'fixture_question_cards', person: { keys: [{ column: 'asked_by', form: 'principal' }], action: 'delete' } }],
        personPaths: [],
      });
      plan = await layer().plan(sets);
      assert.deepEqual(mine(plan), [{ pluginId: CARDS, tables: 1 }], 'only the prefix table is left');
      assert.deepEqual(plan.targets.map((t) => t.table), ['fixture_question_cards']);
      assert.deepEqual(plan.ledgerUnreadable, []);
      assert.equal(plan.evidenceUnavailable, false);
    });

    it('PG: a ledger locked elsewhere is skipped and named; the purge still plans and runs', async () => {
      await pool.query('INSERT INTO fixture_question_cards (asked_by) VALUES ($1), ($2)', [PRINCIPAL, `user:${OTHER_AAD}`]);
      const holder = await pool.connect();
      try {
        await holder.query('BEGIN');
        await holder.query(`LOCK TABLE ${CARDS_LEDGER} IN ACCESS EXCLUSIVE MODE`);
        const started = Date.now();
        const plan = await layer().plan(sets);
        assert.ok(Date.now() - started < 4_000, 'the short lock_timeout skips the ledger, not the statement budget');
        assert.deepEqual(plan.ledgerUnreadable, [{ pluginId: CARDS, sqlStateClass: '55' }]);
        // D6 outside the prefix is incomplete for it; what is declared still runs.
        assert.deepEqual(plan.targets.map((t) => t.table), ['fixture_question_cards']);
        assert.deepEqual(plan.counts.map((c) => [c.table, c.rows]), [['fixture_question_cards', 1]]);
        const outcome = await layer().execute(plan, sets);
        assert.equal(outcome.rowsDeleted, 1);
        assert.equal(await count(pool, 'fixture_question_cards WHERE asked_by = $1', [PRINCIPAL]), 0);
        assert.equal(await count(pool, 'fixture_question_cards WHERE asked_by = $1', [`user:${OTHER_AAD}`]), 1);
      } finally {
        await holder.query('ROLLBACK').catch(() => undefined);
        holder.release();
      }
    });

    it('PG: evidence that cannot be built is named; a declared table outside the prefix is then contested', async () => {
      await pool.query('INSERT INTO fixture_question_cards (asked_by) VALUES ($1)', [PRINCIPAL]);
      const logged: string[] = [];
      const blind = createPluginPersonDataLayer({
        pool,
        declarations: scoped(),
        kernelDeclarations: {},
        evidence: () => Promise.reject(new Error('catalog unreadable')),
        objectKeyPrefix: 'teams-attachments',
        sharedSchema: SCHEMA,
        log: (m) => void logged.push(m),
      });
      const plan = await blind.plan(sets);
      assert.equal(plan.evidenceUnavailable, true);
      assert.deepEqual(plan.targets, [], 'fail closed: no plugin-declared table outside its prefix runs');
      assert.deepEqual(plan.unreachable.filter((u) => u.pluginId === CARDS), [
        { pluginId: CARDS, table: 'fixture_question_cards', reason: 'contested' },
      ]);
      assert.ok(logged.some((m) => m.includes('migration evidence could not be read')));
      await blind.execute(plan, sets);
      assert.equal(await count(pool, 'fixture_question_cards WHERE asked_by = $1', [PRINCIPAL]), 1, 'untouched');
    });

    it("PG: another plugin's migration evidence, or its unreadable migrations, contest a declared table", async () => {
      const RIVAL = '@fixture/rival';
      const rivalFiles = (created: string[], warnings: PluginEvidence['warnings'] = []): PluginEvidence => ({
        ledger: 'plg_fixture_rival_migrations',
        files: new Map([['0001.sql', { unqualified: new Set(created), publicQualified: new Set<string>() }]]),
        ownsDatabase: false,
        warnings,
      });
      const withRival = (rival: PluginEvidence) =>
        createPluginPersonDataLayer({
          pool,
          declarations: scoped(),
          kernelDeclarations: {},
          evidence: () => Promise.resolve(new Map([...evidence, [RIVAL, rival]])),
          objectKeyPrefix: 'teams-attachments',
          sharedSchema: SCHEMA,
          log: () => undefined,
        });
      // The rival's migration file creates the table (not applied anywhere: no ledger is read for this).
      let plan = await withRival(rivalFiles(['fixture_question_cards'])).plan(sets);
      assert.deepEqual(plan.targets, []);
      assert.deepEqual(plan.unreachable.filter((u) => u.pluginId === CARDS).map((u) => [u.table, u.reason]), [
        ['fixture_question_cards', 'contested'],
      ]);
      // The rival's migrations cannot be read: outside the prefix, fail closed.
      plan = await withRival(rivalFiles([], [{ code: 'migration_unparsed', file: '0002.sql' }])).plan(sets);
      assert.deepEqual(plan.targets, []);
      // A rival naming something else leaves the declaration its own.
      plan = await withRival(rivalFiles(['plg_fixture_rival_rows'])).plan(sets);
      assert.deepEqual(plan.targets.map((t) => t.table), ['fixture_question_cards']);
    });
  });
});
