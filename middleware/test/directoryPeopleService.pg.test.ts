/**
 * ADR-0416 — `directoryPeople@1` against a real Postgres (`GRAPH_PG_TEST_URL` /
 * `DATABASE_URL`; skipped without one), on migration 0123 in a schema of its
 * own: the rows the sync writes, read through `DirectoryStore.findByAddresses`
 * and the facade. Mail hit, UPN only, deprovisioned and disabled, ambiguous,
 * no completed sync, the sender of the turn.
 */
import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Pool } from 'pg';

import type { DirectoryResolveResult } from '@idaria/plugin-api';

import { createDirectoryPeopleService } from '../src/directory/directoryPeopleService.js';
import { DirectoryStore } from '../src/directory/directoryStore.js';
import { probePgTest } from './_helpers/pgTestDb.js';

const { url: PG_URL, reachable: pgUp } = await probePgTest({
  label: 'directoryPeopleService',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const MIGRATION = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'migrations', '0123_directory_people.sql');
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
