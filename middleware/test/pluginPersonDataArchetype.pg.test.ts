import { strict as assert } from 'node:assert';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Pool } from 'pg';

import { archetypeDatabaseNames, createArchetypeDatabase } from '../src/platform/archetypeDatabase.js';
import { createPersonDataDeclarationStore } from '../src/platform/personDataDeclarationStore.js';
import { buildPersonValueSets } from '../src/services/personIdentityValues.js';
import { createPluginPersonDataLayer } from '../src/services/pluginPersonDataPurge.js';
import { endAndDisconnect, probePgTest } from './_helpers/pgTestDb.js';

/**
 * ADR 0426 × ADR 0166 on real Postgres: a plugin that owns its database keeps
 * its tables in its own schema, owned by its migration role. The kernel is a
 * member of that role `WITH SET TRUE, INHERIT FALSE`, so it holds none of the
 * role's rights by itself: without `SET LOCAL ROLE` every count and every
 * statement of the purge is refused with 42501. The kernel here is a
 * NON-superuser role with CREATEROLE and its own database, as on a managed
 * Postgres; a superuser would pass every check and hide the fault.
 */

const { url: PG_URL, reachable: pgUp } = await probePgTest({
  label: 'pluginPersonDataArchetype',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL'],
});

const MIDDLEWARE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RUN = randomBytes(4).toString('hex');
const PLUGIN = `@f0426t${RUN}/votes`;
const NAMES = archetypeDatabaseNames(PLUGIN);

// The person: fictional.
const AAD = 'aad1aad1-0000-4000-8000-0000000000a1';
const PRINCIPAL = `user:${AAD}`;
const sets = buildPersonValueSets({
  accountIds: [],
  identities: [{ channelKind: 'teams', channelUserId: AAD }],
  emails: ['testperson.alpha@example.test'],
});

function withUser(url: string, user: string, password: string, database: string): string {
  const u = new URL(url);
  u.username = user;
  u.password = password;
  u.pathname = `/${database}`;
  return u.toString();
}

describe('plugin person data in an own database (ADR 0426, ADR 0166) with a non-superuser kernel', { skip: !pgUp }, () => {
  const adminRole = `f0426_admin_${RUN}`;
  const database = `f0426_db_${RUN}`;
  const password = randomBytes(18).toString('base64url');
  let superuser: Pool;
  let admin: Pool;
  let owner: Pool;

  const layer = () =>
    createPluginPersonDataLayer({
      pool: admin,
      declarations: createPersonDataDeclarationStore(admin),
      kernelDeclarations: {},
      objectKeyPrefix: 'teams-attachments',
      log: () => undefined,
    });
  const rows = async (sql: string, values: unknown[] = []): Promise<Record<string, unknown>[]> =>
    (await owner.query(sql, values)).rows;

  before(async () => {
    superuser = new Pool({ connectionString: PG_URL, max: 1 });
    await superuser.query(`CREATE ROLE ${adminRole} LOGIN PASSWORD '${password}' CREATEROLE`);
    await superuser.query(`CREATE DATABASE ${database} OWNER ${adminRole}`);
    const adminUrl = withUser(PG_URL as string, adminRole, password, database);
    admin = new Pool({ connectionString: adminUrl, max: 2 });
    await admin.query(await readFile(join(MIDDLEWARE, 'migrations', '0149_plugin_person_data_declarations.sql'), 'utf8'));

    const archetype = createArchetypeDatabase({ adminPool: () => admin, connectionString: adminUrl, secret: randomBytes(32) });
    const handle = await archetype.ensure(PLUGIN);
    await handle.withMigrationPool((pool) =>
      pool.query(`
        CREATE TABLE ballots (id serial PRIMARY KEY, voter text NOT NULL);
        CREATE TABLE members (id serial PRIMARY KEY, principal_id text NOT NULL, display_name text);
        INSERT INTO ballots (voter) VALUES ('${PRINCIPAL}'), ('${PRINCIPAL}'), ('user:testperson-beta');
        INSERT INTO members (principal_id, display_name) VALUES ('${PRINCIPAL}', 'Testperson Alpha'), ('user:testperson-beta', 'Testperson Beta');
      `),
    );
    await archetype.closeAll();
    // Reads for the assertions, as the superuser in the test database.
    const su = new URL(PG_URL as string);
    su.pathname = `/${database}`;
    owner = new Pool({ connectionString: su.toString(), max: 1 });

    await createPersonDataDeclarationStore(admin).record({
      pluginId: PLUGIN,
      pluginVersion: '1.0.0',
      schemaName: NAMES.schema,
      ledger: null,
      tables: [
        { name: 'ballots', person: { keys: [{ column: 'voter', form: 'principal' }], action: 'delete' } },
        {
          name: 'members',
          person: {
            keys: [{ column: 'principal_id', form: 'principal' }],
            action: 'anonymize',
            set: { principal_id: 'pseudonym', display_name: { value: 'removed' } },
          },
        },
      ],
      personPaths: [],
    });
  });

  after(async () => {
    // Wait until the sessions are gone: the forced drop below would otherwise
    // terminate one still closing, and its FATAL reaches the pool as an
    // unhandled 'error' (an uncaught exception after the last test).
    if (admin) await endAndDisconnect(admin);
    if (owner) await endAndDisconnect(owner);
    await superuser.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    for (const role of [NAMES.runtimeRole, NAMES.migrationRole, adminRole]) {
      await superuser.query(`DROP ROLE IF EXISTS ${role}`).catch(() => undefined);
    }
    await superuser.end();
  });

  it('PG: the kernel itself is refused on the schema (the fault this guards against)', async () => {
    await assert.rejects(admin.query(`SELECT count(*) FROM ${NAMES.schema}.ballots`), (err: unknown) => {
      assert.equal((err as { code?: string }).code, '42501');
      return true;
    });
  });

  it('PG: counts and purges as the migration role, and is the kernel again afterwards', async () => {
    const plan = await layer().plan(sets);
    assert.deepEqual(plan.countFailures, [], 'no count refused');
    assert.deepEqual(
      plan.counts.map((c) => [c.table, c.rows]),
      [
        ['ballots', 2],
        ['members', 1],
      ],
    );
    const outcome = await layer().execute(plan, sets);
    assert.equal(outcome.rowsDeleted, 2);
    assert.equal(outcome.rowsAnonymized, 1);
    assert.deepEqual(await rows(`SELECT voter FROM ${NAMES.schema}.ballots`), [{ voter: 'user:testperson-beta' }]);
    const members = await rows(`SELECT principal_id, display_name FROM ${NAMES.schema}.members ORDER BY id`);
    assert.match(String(members[0]?.['principal_id']), /^purged:/);
    assert.equal(members[0]?.['display_name'], 'removed');
    assert.equal(members[1]?.['principal_id'], 'user:testperson-beta');
    // The role switch did not leak into the pooled session.
    const who = await admin.query<{ cu: string }>('SELECT current_user AS cu');
    assert.equal(who.rows[0]?.cu, adminRole);
  });
});
