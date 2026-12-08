/**
 * ADR-0416 — `directoryPeople@1` against a real Postgres (`GRAPH_PG_TEST_URL` /
 * `DATABASE_URL`; skipped without one), on migration 0123 in a schema of its
 * own: the rows the sync writes, read through `DirectoryStore.findByAddresses`
 * and the facade. Mail hit, UPN only, deprovisioned and disabled, ambiguous,
 * no completed sync, the sender of the turn; the daily bound in
 * `directory_resolve_quota` (migration 0142).
 */
import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Pool } from 'pg';

import type { DirectoryResolveResult } from '@idaria/plugin-api';

import { createDirectoryPeopleService } from '../src/directory/directoryPeopleService.js';
import { PgDirectoryResolveQuota, quotaAddressHash } from '../src/directory/directoryResolveQuota.js';
import { DirectoryStore } from '../src/directory/directoryStore.js';
import { probePgTest } from './_helpers/pgTestDb.js';

const { url: PG_URL, reachable: pgUp } = await probePgTest({
  label: 'directoryPeopleService',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const MIGRATION = resolve(MIGRATIONS_DIR, '0123_directory_people.sql');
const QUOTA_MIGRATION = resolve(MIGRATIONS_DIR, '0142_directory_resolve_quota.sql');
const SCHEMA = `directory_people_svc_${String(process.pid)}`;
const TENANT = '11111111-2222-4333-8444-555555555555';
const OTHER_TENANT = '99999999-2222-4333-8444-555555555555';
const PLUGIN = '@acme/integration-expenses';

let pool: Pool | undefined;

before(async () => {
  if (!pgUp) return;
  const admin = new Pool({ connectionString: PG_URL });
  await admin.query(`CREATE SCHEMA IF NOT EXISTS ${SCHEMA}`);
  await admin.end();
  pool = new Pool({ connectionString: PG_URL, options: `-c search_path=${SCHEMA},public` });
  await pool.query(await readFile(MIGRATION, 'utf8'));
  // Applied twice, like the schema CI gate does.
  await pool.query(await readFile(QUOTA_MIGRATION, 'utf8'));
  await pool.query(await readFile(QUOTA_MIGRATION, 'utf8'));
});

after(async () => {
  if (!pool) return;
  await pool.query(`DROP SCHEMA ${SCHEMA} CASCADE`);
  await pool.end();
});

const oid = (n: number): string => `4f0c1d2e-3b4a-4c5d-8e6f-${String(n).padStart(12, '0')}`;

/** `matchedOn:<object id suffix>` or the reason. */
function outcomes(result: DirectoryResolveResult): string[] {
  assert.equal(result.outcome, 'answered', JSON.stringify(result));
  return (result as Extract<DirectoryResolveResult, { outcome: 'answered' }>).results.map((r) =>
    r.outcome === 'resolved' ? `${r.matchedOn}:${String(Number(r.person.objectId.slice(-12)))}` : r.reason,
  );
}

describe('ADR-0416 · directoryPeople@1 (real PG)', () => {
  it('resolves mail, falls back to the UPN, and names every miss', async (t) => {
    if (!pool) return t.skip('no test database');
    const store = new DirectoryStore(pool);
    const run = '00000000-0000-4000-8000-000000000001';
    await store.upsert('entra', TENANT, { externalId: oid(1), displayName: 'Paula', mail: 'Paula.Meier@Contoso.com', upn: 'pm@contoso.com' }, run);
    await store.upsert('entra', TENANT, { externalId: oid(2), displayName: 'Robo', upn: 'robo@contoso.com' }, run);
    const { person: lena } = await store.upsert('entra', TENANT, { externalId: oid(3), displayName: 'Lena', mail: 'lena@contoso.com' }, run);
    await store.markDeprovisioned(lena.id);
    await store.upsert('entra', TENANT, { externalId: oid(4), displayName: 'Dirk', mail: 'dirk@contoso.com', accountEnabled: false }, run);
    await store.upsert('entra', TENANT, { externalId: oid(5), displayName: 'Info A', mail: 'info@contoso.com' }, run);
    await store.upsert('entra', TENANT, { externalId: oid(6), displayName: 'Info B', mail: 'INFO@contoso.com' }, run);
    // A person of a tenant that is not registered is not consulted.
    await store.upsert('entra', OTHER_TENANT, { externalId: oid(7), displayName: 'Elsewhere', mail: 'else@contoso.com' }, run);

    const sources = [{ source: 'entra' as const, tenantId: TENANT }];
    const svc = createDirectoryPeopleService(
      { store: () => store, sources: () => sources, declaresResolve: () => true, turnPersonKey: () => oid(1), log: () => {} },
      PLUGIN,
    );

    // Sync missing: the sync state has no completed run yet.
    await store.markRunStarted('entra', TENANT);
    await store.markRunFailed('entra', TENANT, 'graph 403');
    const missing = await svc.resolveByEmail(['paula.meier@contoso.com']);
    assert.equal(missing.outcome, 'unavailable');
    assert.equal((missing as Extract<DirectoryResolveResult, { outcome: 'unavailable' }>).code, 'never_synced');

    await store.markRunCompleted('entra', TENANT, 'delta-1', true);
    const result = await svc.resolveByEmail([
      'paula.meier@contoso.com',
      'pm@contoso.com',
      'ROBO@contoso.com',
      'lena@contoso.com',
      'dirk@contoso.com',
      'info@contoso.com',
      'else@contoso.com',
      'nobody@contoso.com',
    ]);
    assert.deepEqual(outcomes(result), [
      'mail:1',
      'upn:1',
      'upn:2',
      'inactive',
      'inactive',
      'ambiguous',
      'not_found',
      'not_found',
    ]);
    const first = (result as Extract<DirectoryResolveResult, { outcome: 'answered' }>).results[0];
    assert.ok(first?.outcome === 'resolved');
    assert.equal(first.person.objectId, oid(1));
    assert.equal(first.person.tenantId, TENANT);
    assert.match(first.person.personId, /^[0-9a-f-]{36}$/);

    // The sender of the turn (kernel record → person key oid(1)) is the same person.
    assert.deepEqual(await svc.currentTurnPerson(), first.person);
  });

  it('findByAddresses takes no wildcard and no other tenant', async (t) => {
    if (!pool) return t.skip('no test database');
    const store = new DirectoryStore(pool);
    await store.upsert('entra', TENANT, { externalId: oid(20), displayName: 'Wild', upn: 'wild@contoso.com' }, null);
    assert.deepEqual(await store.findByAddresses('entra', [TENANT], ['%@contoso.com']), []);
    assert.deepEqual(await store.findByAddresses('entra', [], ['wild@contoso.com']), []);
    assert.deepEqual(await store.findByAddresses('entra', [OTHER_TENANT], ['wild@contoso.com']), []);
    assert.equal((await store.findByAddresses('entra', [TENANT.toUpperCase()], ['wild@contoso.com'])).length, 1);
  });
});

describe('ADR-0416 · the daily bound in Postgres (migration 0142)', () => {
  const AT = new Date('2026-12-08T10:00:00.000Z');

  it('survives a restart, counts repeats once, keeps plugins apart, stores no address', async (t) => {
    if (!pool) return t.skip('no test database');
    const first = new PgDirectoryResolveQuota(pool);
    assert.equal((await first.admit('@p/one', ['a@x.de', 'b@x.de'], 3, AT)).admitted, true);
    // A new instance = a restarted kernel: the count is still there.
    const restarted = new PgDirectoryResolveQuota(pool);
    const again = await restarted.admit('@p/one', ['a@x.de', 'b@x.de', 'c@x.de'], 3, AT);
    assert.ok(again.admitted);
    assert.equal(again.used, 3);
    const over = await restarted.admit('@p/one', ['d@x.de'], 3, AT);
    assert.deepEqual(over.admitted ? 'admitted' : [over.used, over.requested], [3, 1]);
    assert.equal((await restarted.admit('@p/two', ['d@x.de'], 3, AT)).admitted, true, 'own count per plugin');
    const rows = await pool.query<{ address_hash: string }>(
      `SELECT address_hash FROM directory_resolve_quota WHERE plugin_id = '@p/one'`,
    );
    assert.equal(rows.rows.length, 3);
    assert.ok(rows.rows.every((r) => /^[0-9a-f]{64}$/.test(r.address_hash)));
    assert.ok(rows.rows.some((r) => r.address_hash === quotaAddressHash('@p/one', '2026-12-08', 'a@x.de')));
  });

  it('concurrent calls of one plugin never pass the bound together', async (t) => {
    if (!pool) return t.skip('no test database');
    const quota = new PgDirectoryResolveQuota(pool);
    const calls = Array.from({ length: 8 }, (_, i) => quota.admit('@p/race', [`r${String(i)}@x.de`, `s${String(i)}@x.de`], 5, AT));
    const decisions = await Promise.all(calls);
    assert.equal(decisions.filter((d) => d.admitted).length, 2, 'two calls of two new addresses fit into 5');
    const count = await pool.query<{ n: string }>(`SELECT COUNT(*)::text AS n FROM directory_resolve_quota WHERE plugin_id = '@p/race'`);
    assert.equal(Number(count.rows[0]?.n), 4);
  });

  it('undo gives the addresses back; a new day deletes the plugin\'s older rows', async (t) => {
    if (!pool) return t.skip('no test database');
    const quota = new PgDirectoryResolveQuota(pool);
    const decision = await quota.admit('@p/undo', ['u@x.de'], 1, AT);
    assert.ok(decision.admitted);
    await decision.undo();
    assert.equal((await quota.admit('@p/undo', ['v@x.de'], 1, AT)).admitted, true);
    await quota.admit('@p/undo', ['w@x.de'], 1, new Date('2026-12-09T00:00:01.000Z'));
    const days = await pool.query<{ day: string }>(
      `SELECT to_char(day, 'YYYY-MM-DD') AS day FROM directory_resolve_quota WHERE plugin_id = '@p/undo'`,
    );
    assert.deepEqual(days.rows.map((r) => r.day), ['2026-12-09']);
  });
});
