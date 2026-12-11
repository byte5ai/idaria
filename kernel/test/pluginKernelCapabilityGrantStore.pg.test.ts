/**
 * ADR-0407 — migration 0137 and the Postgres store of administrator grants of
 * kernel capabilities: one row per plugin and capability, idempotent grant,
 * per-capability revoke, uninstall purge, and reads that fail closed.
 */
import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Pool } from 'pg';

import { PostgresPluginKernelCapabilityGrantStore } from '../src/platform/pluginKernelCapabilityGrantStore.js';
import { probePgTest } from './_helpers/pgTestDb.js';

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'pluginKernelCapabilityGrantStore',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const MIGRATION = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'migrations',
  '0137_plugin_kernel_capability_grants.sql',
);
const SCHEMA = `kernel_cap_grants_${String(process.pid)}`;

describe('plugin kernel-capability grants (pg, migration 0137)', { skip: !pgAvailable }, () => {
  let pool: Pool;
  let store: PostgresPluginKernelCapabilityGrantStore;

  before(async () => {
    const bootstrap = new Pool({ connectionString: PG_URL, max: 1 });
    await bootstrap.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await bootstrap.query(`CREATE SCHEMA ${SCHEMA}`);
    await bootstrap.end();
    pool = new Pool({ connectionString: PG_URL, max: 2, options: `-c search_path=${SCHEMA}` });
    const sql = await readFile(MIGRATION, 'utf8');
    await pool.query(sql);
    await pool.query(sql);
    store = new PostgresPluginKernelCapabilityGrantStore(pool);
  });

  after(async () => {
    await pool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await pool.end();
  });

  it('grants per capability, idempotently, recording who', async () => {
    await store.grant('@t/a', 'kernel:sandbox', 'first@example.test');
    await store.grant('@t/a', 'kernel:sandbox', 'second@example.test');
    assert.deepEqual([...(await store.listForPlugin('@t/a'))], ['kernel:sandbox']);
    const { rows } = await pool.query<{ granted_by: string }>(
      'SELECT granted_by FROM plugin_kernel_capability_grants WHERE plugin_id = $1',
      ['@t/a'],
    );
    assert.deepEqual(rows, [{ granted_by: 'second@example.test' }]);
  });

  it('revokes one capability and purges a plugin without touching another', async () => {
    await store.grant('@t/a', 'kernel:other', 'op@example.test');
    await store.grant('@t/b', 'kernel:sandbox', 'op@example.test');
    assert.equal(await store.revoke('@t/a', 'kernel:other'), true);
    assert.equal(await store.revoke('@t/a', 'kernel:other'), false);
    assert.equal(await store.revokeAllForPlugin('@t/a'), 1);
    assert.equal((await store.listForPlugin('@t/a')).size, 0);
    assert.deepEqual([...(await store.listForPlugin('@t/b'))], ['kernel:sandbox']);
  });

  it('revokes all but the kept capabilities in one statement and names what went', async () => {
    await store.grant('@t/c', 'kernel:sandbox', 'op@example.test');
    await store.grant('@t/c', 'kernel:publish', 'op@example.test');
    assert.deepEqual(await store.revokeAllExcept('@t/c', ['kernel:sandbox']), ['kernel:publish']);
    assert.deepEqual(await store.revokeAllExcept('@t/c', []), ['kernel:sandbox']);
    assert.deepEqual(await store.revokeAllExcept('@t/c', []), []);
  });

  it('a strict revoke that cannot run throws instead of answering "done"', async () => {
    const broken = new Pool({ connectionString: PG_URL, max: 1, options: '-c search_path=no_such_schema_here' });
    try {
      await assert.rejects(new PostgresPluginKernelCapabilityGrantStore(broken).revokeAllExcept('@t/c', []));
    } finally {
      await broken.end();
    }
  });

  it('a read that fails answers "nothing granted"', async () => {
    const broken = new Pool({ connectionString: PG_URL, max: 1, options: '-c search_path=no_such_schema_here' });
    try {
      const empty = await new PostgresPluginKernelCapabilityGrantStore(broken).listForPlugin('@t/b');
      assert.equal(empty.size, 0);
    } finally {
      await broken.end();
    }
  });
});
