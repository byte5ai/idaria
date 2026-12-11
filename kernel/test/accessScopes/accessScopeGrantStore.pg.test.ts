/**
 * ADR 0424 — migration 0144 and the Postgres store of access-scope bindings:
 * one row per plugin, scope and principal, idempotent bind, unbind, uninstall
 * purge, prune on update, a CHECK that refuses anything but a person or a
 * group, and reads that THROW (an unreadable table is an outage, not "no
 * binding").
 */
import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Pool } from 'pg';

import { PostgresAccessScopeGrantStore } from '../../src/accessScopes/accessScopeGrantStore.js';
import { probePgTest } from '../_helpers/pgTestDb.js';

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'accessScopeGrantStore',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const MIGRATION = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'migrations',
  '0144_plugin_access_scope_grants.sql',
);
/** ADR 0463 — 0154 turns the principal CHECK of 0144 from `role:` to `group:`. */
const GROUP_MIGRATION = resolve(dirname(MIGRATION), '0154_group_principals.sql');
const SCHEMA = `access_scope_grants_${String(process.pid)}`;

describe('plugin access-scope bindings (pg, migration 0144)', { skip: !pgAvailable }, () => {
  let pool: Pool;
  let store: PostgresAccessScopeGrantStore;

  before(async () => {
    const bootstrap = new Pool({ connectionString: PG_URL, max: 1 });
    await bootstrap.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await bootstrap.query(`CREATE SCHEMA ${SCHEMA}`);
    await bootstrap.end();
    pool = new Pool({ connectionString: PG_URL, max: 2, options: `-c search_path=${SCHEMA}` });
    const sql = await readFile(MIGRATION, 'utf8');
    await pool.query(sql);
    await pool.query(sql);
    const groupSql = await readFile(GROUP_MIGRATION, 'utf8');
    await pool.query(groupSql);
    await pool.query(groupSql);
    store = new PostgresAccessScopeGrantStore(pool);
  });

  after(async () => {
    await pool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await pool.end();
  });

  it('binds idempotently and keeps who bound it first', async () => {
    await store.bind('@t/a', 'hr.absences', 'user:erika.musterfrau@example.test', 'first@example.test');
    await store.bind('@t/a', 'hr.absences', 'user:erika.musterfrau@example.test', 'second@example.test');
    await store.bind('@t/a', 'hr.absences', 'group:hr', 'first@example.test');
    const rows = await store.listForPlugin('@t/a');
    assert.deepEqual(
      rows.map((r) => [r.scopeId, r.principal, r.grantedBy]),
      [
        ['hr.absences', 'group:hr', 'first@example.test'],
        ['hr.absences', 'user:erika.musterfrau@example.test', 'first@example.test'],
      ],
    );
  });

  it('refuses a principal that is neither a person nor a group, and a scope id off the grammar', async () => {
    await assert.rejects(store.bind('@t/a', 'hr.absences', 'agent:assistent', 'op@example.test'));
    await assert.rejects(store.bind('@t/a', 'hr.absences', ' user:padded@example.test', 'op@example.test'));
    await assert.rejects(store.bind('@t/a', 'HR Absences', 'group:hr', 'op@example.test'));
    await assert.rejects(store.bind('@t/a', 'x'.repeat(65), 'group:hr', 'op@example.test'));
  });

  it('unbinds one binding, prunes undeclared scopes and purges a plugin without touching another', async () => {
    await store.bind('@t/a', 'hr.birthdays', 'group:hr', 'op@example.test');
    await store.bind('@t/b', 'hr.absences', 'group:hr', 'op@example.test');
    assert.equal(await store.unbind('@t/a', 'hr.absences', 'group:hr'), true);
    assert.equal(await store.unbind('@t/a', 'hr.absences', 'group:hr'), false);
    assert.equal(await store.revokeAllExceptScopes('@t/a', ['hr.birthdays']), 1);
    assert.deepEqual((await store.listForPlugin('@t/a')).map((r) => r.scopeId), ['hr.birthdays']);
    assert.equal(await store.revokeAllForPlugin('@t/a'), 1);
    assert.equal((await store.listForPlugin('@t/a')).length, 0);
    assert.equal((await store.listForPlugin('@t/b')).length, 1);
  });

  it('throws on a read it cannot answer', async () => {
    const broken = new Pool({ connectionString: PG_URL, max: 1, options: '-c search_path=no_such_schema_for_scopes' });
    try {
      await assert.rejects(new PostgresAccessScopeGrantStore(broken).listForPlugin('@t/a'));
    } finally {
      await broken.end();
    }
  });
});
