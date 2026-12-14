import { strict as assert } from 'node:assert';
import { after, describe, it } from 'node:test';

import { Pool } from 'pg';

import { runGraphMigrations } from '@idaria/knowledge-graph-neon/dist/migrator.js';
import { FactCheckStore, type FactCheckVerdict } from '@idaria/fact-check';

import { probePgTest } from './_helpers/pgTestDb.js';

/**
 * `fact_check_verdicts.reason` (knowledge-graph migration 0034) against a
 * throwaway pgvector Postgres: the calibration query `docs/upgrading.md`
 * gives before switching from `shadow` to `enforce` runs on the rows
 * `FactCheckStore` writes. `enforce` withholds `blocked`, `unavailable` and an
 * `approved_with_disclaimer` whose every check failed; it releases every
 * `skipped` reason (`verdictReleasesAnswer`).
 *
 * Skipping is per test, not suite-level: this file also matches the plain
 * `test/**\/*.test.ts` glob and must self-skip there without a database.
 */

const TENANT = 'fact-check-store-reason';

const { url: PG_URL, reachable: pgUp } = await probePgTest({
  label: 'factCheckStoreReason',
  vars: ['GRAPH_PG_TEST_URL', 'KG_PG_TEST_URL', 'MEMORY_PG_TEST_URL'],
  requireVector: true,
});

const pool = pgUp ? new Pool({ connectionString: PG_URL }) : undefined;

after(async () => {
  await pool?.end();
});

const CLAIM = {
  id: 'c_1',
  text: '1.234,56 €',
  type: 'amount' as const,
  expectedSource: 'odoo' as const,
  relatedEntities: [],
};

const VERDICTS: readonly FactCheckVerdict[] = [
  { status: 'approved', claims: [{ status: 'verified', claim: CLAIM, source: 'odoo' }], latencyMs: 1 },
  { status: 'skipped', reason: 'no_trigger', claims: [], latencyMs: 1 },
  { status: 'skipped', reason: 'no_claims', claims: [], latencyMs: 1 },
  { status: 'skipped', reason: 'no_checkable_claims', claims: [], latencyMs: 1 },
  { status: 'skipped', reason: 'incomplete_coverage', claims: [], latencyMs: 1 },
  { status: 'unavailable', reason: 'extractor_error', claims: [], latencyMs: 1 },
  {
    status: 'approved_with_disclaimer',
    claims: [{ status: 'unverified', claim: CLAIM, reason: 'no evidence' }],
    unverified: [{ status: 'unverified', claim: CLAIM, reason: 'no evidence' }],
    latencyMs: 1,
  },
];

describe('fact_check_verdicts.reason (knowledge-graph migration 0034)', () => {
  it('the shadow calibration query counts what enforce would withhold', async (t) => {
    if (pool === undefined) {
      t.skip('no test Postgres configured');
      return;
    }
    await runGraphMigrations(pool);
    await pool.query('DELETE FROM fact_check_verdicts WHERE tenant = $1', [TENANT]);
    const store = new FactCheckStore({ pool, tenant: TENANT, log: () => undefined });

    for (const [i, verdict] of VERDICTS.entries()) {
      await store.persist({
        input: { runId: `run-${String(i)}`, userMessage: 'Frage', answer: '' },
        verdict,
        mode: 'shadow',
        retryCount: 0,
      });
    }

    const reasons = await pool.query<{ status: string; reason: string | null }>(
      'SELECT status, reason FROM fact_check_verdicts WHERE tenant = $1 ORDER BY run_id',
      [TENANT],
    );
    assert.deepEqual(
      reasons.rows.map((r) => [r.status, r.reason]),
      [
        ['approved', null],
        ['skipped', 'no_trigger'],
        ['skipped', 'no_claims'],
        ['skipped', 'no_checkable_claims'],
        ['skipped', 'incomplete_coverage'],
        ['unavailable', 'extractor_error'],
        ['approved_with_disclaimer', null],
      ],
    );
    const share = await pool.query<{ withheld_at_least: number; withheld_at_most: number; checked: number }>(
      `SELECT count(*) FILTER (WHERE status IN ('blocked', 'unavailable'))::int AS withheld_at_least,
              count(*) FILTER (WHERE status IN ('blocked', 'unavailable', 'approved_with_disclaimer'))::int AS withheld_at_most,
              count(*)::int AS checked
         FROM fact_check_verdicts
        WHERE tenant = $1`,
      [TENANT],
    );
    assert.deepEqual(share.rows[0], { withheld_at_least: 1, withheld_at_most: 2, checked: 7 });
  });
});
