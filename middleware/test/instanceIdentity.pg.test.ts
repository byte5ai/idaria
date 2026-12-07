/**
 * #2461 (ADR-0397) — migration 0139: one installation id per database, created
 * once, stable across re-runs of the migration and reads.
 */
import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Pool } from 'pg';

import { createInstanceIdentity } from '../src/platform/instanceIdentity.js';
import { probePgTest } from './_helpers/pgTestDb.js';

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'instanceIdentity',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const MIGRATION = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'migrations', '0139_instance_identity.sql');
const SCHEMA = `instance_identity_${String(process.pid)}`;

describe('instance identity (pg, migration 0139)', { skip: !pgAvailable }, () => {
  let pool: Pool;

  before(async () => {
    const bootstrap = new Pool({ connectionString: PG_URL, max: 1 });
    await bootstrap.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await bootstrap.query(`CREATE SCHEMA ${SCHEMA}`);
    await bootstrap.end();
    pool = new Pool({ connectionString: PG_URL, max: 2, options: `-c search_path=${SCHEMA},public` });
  });

  after(async () => {
    await pool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await pool.end();
  });

  it('creates one id and keeps it when the migration runs again', async () => {
    const sql = await readFile(MIGRATION, 'utf8');
    await pool.query(sql);
    const first = await createInstanceIdentity(pool).get();
    assert.match(first, /^[0-9a-f-]{36}$/);
    await pool.query(sql);
    assert.equal(await createInstanceIdentity(pool).get(), first);
    const { rows } = await pool.query<{ n: string }>('SELECT count(*)::text AS n FROM instance_identity');
    assert.equal(rows[0]?.n, '1');
  });

  it('allows no second row', async () => {
    await assert.rejects(pool.query('INSERT INTO instance_identity (id) VALUES (false)'));
  });

  it('repairs a deleted row with a new id', async () => {
    const before = await createInstanceIdentity(pool).get();
    await pool.query('DELETE FROM instance_identity');
    const after = await createInstanceIdentity(pool).get();
    assert.match(after, /^[0-9a-f-]{36}$/);
    assert.notEqual(after, before);
  });
});
