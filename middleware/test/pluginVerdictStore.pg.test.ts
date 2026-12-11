import { strict as assert } from 'node:assert';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';

import { Pool } from 'pg';

import { AgentGraphStore, runMultiOrchestratorMigrations } from '@idaria/orchestrator';

import { probePgTest } from './_helpers/pgTestDb.js';

/**
 * PG-gated coverage for the plugin_verdicts store surface (issue #453,
 * second-review fix): the SQL upsert must clear an operator acknowledgement whenever a
 * re-scan under the same verifier_version WORSENS the severity relative to
 * the severity that was acknowledged, and keep it when the result is equal or
 * better — including across the scheduler's interim `pending` write.
 * Skips when no test Postgres is reachable, mirroring the other pg tests.
 */
const HASH_PREFIX = 'plugin-verdict-test-';
const VERIFIER = 'skillspector-test';
const migrationsDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'pluginVerdictStore',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'WS5_PG_TEST_URL'],
});
const probePool = new Pool({ connectionString: PG_URL });

type Severity =
  | 'no_signals'
  | 'flagged'
  | 'high_risk'
  | 'scan_failed'
  | 'pending'
  | 'too_large_to_scan';

describe('AgentGraphStore plugin verdicts (pg)', { skip: !pgAvailable }, () => {
  const pool = probePool;
  let store: AgentGraphStore;

  function row(contentHash: string, severity: Severity) {
    return {
      contentHash,
      verifierVersion: VERIFIER,
      pluginId: '@test/plugin',
      severity,
      findings: [],
      scannerVersion: VERIFIER,
      rationale: null,
      computedAt: new Date(),
      acknowledgedBy: null,
      acknowledgedAt: null,
    };
  }

  async function cleanup(): Promise<void> {
    await pool.query('DELETE FROM plugin_verdicts WHERE content_hash LIKE $1', [
      `${HASH_PREFIX}%`,
    ]);
  }

  before(async () => {
    await runMultiOrchestratorMigrations(pool, undefined, migrationsDir);
    await cleanup();
    store = new AgentGraphStore(pool);
  });

  after(async () => {
    await cleanup();
    await pool.end();
  });

  it('clears the acknowledgement when a re-scan worsens the severity', async () => {
    const hash = `${HASH_PREFIX}worse`;
    await store.upsertPluginVerdict(row(hash, 'scan_failed'));
    const acknowledgement = await store.upsertPluginVerdictAcknowledgement(hash, VERIFIER, 'op@example.com');
    assert.ok(acknowledgement);

    // Scheduler retry: interim pending, then a WORSE final verdict.
    await store.upsertPluginVerdict(row(hash, 'pending'));
    await store.upsertPluginVerdict(row(hash, 'high_risk'));

    const verdict = await store.getPluginVerdict(hash, VERIFIER);
    assert.equal(verdict?.severity, 'high_risk');
    assert.equal(verdict?.acknowledgedBy, null);
    assert.equal(verdict?.acknowledgedAt, null);
  });

  it('keeps the acknowledgement when a re-scan is equal or better', async () => {
    const hash = `${HASH_PREFIX}better`;
    await store.upsertPluginVerdict(row(hash, 'scan_failed'));
    assert.ok(await store.upsertPluginVerdictAcknowledgement(hash, VERIFIER, 'op@example.com'));

    // Interim pending must not destroy the comparison baseline: the acknowledged
    // severity (scan_failed) is the reference, not the live `pending`.
    await store.upsertPluginVerdict(row(hash, 'pending'));
    await store.upsertPluginVerdict(row(hash, 'no_signals'));

    const verdict = await store.getPluginVerdict(hash, VERIFIER);
    assert.equal(verdict?.severity, 'no_signals');
    assert.equal(verdict?.acknowledgedBy, 'op@example.com');
    assert.ok(verdict?.acknowledgedAt);
  });

  it('keeps the acknowledgement on an equal re-scan result', async () => {
    const hash = `${HASH_PREFIX}equal`;
    await store.upsertPluginVerdict(row(hash, 'scan_failed'));
    assert.ok(await store.upsertPluginVerdictAcknowledgement(hash, VERIFIER, 'op@example.com'));

    await store.upsertPluginVerdict(row(hash, 'scan_failed'));

    const verdict = await store.getPluginVerdict(hash, VERIFIER);
    assert.equal(verdict?.severity, 'scan_failed');
    assert.equal(verdict?.acknowledgedBy, 'op@example.com');
  });
});
