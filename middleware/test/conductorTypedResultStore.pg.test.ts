import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import { Pool } from 'pg';
import { WORKFLOW_ACTION_RESULT_KIND, type WorkflowActionResult } from '@idaria/plugin-api';

import { probePgTest } from './_helpers/pgTestDb.js';

import { runConductorMigrations } from '../src/conductor/migrator.js';
import { ConductorRunStore } from '../src/conductor/runStore.js';
import { ConductorWorkflowStore } from '../src/conductor/workflowStore.js';
import { createWorkflowResultPurge } from '../src/conductor/typedResultPurge.js';
import type { StoredActionResult } from '../src/conductor/typedActionResult.js';
import { sweepTypedResultPersonalData } from '../src/conductor/typedResultRetention.js';

// ADR 0417 — typed action results live in `conductor_run_steps.result` (Conductor
// migration 0018): the trace reads an overview built in SQL, the items route reads
// the positions scoped to the run's workflow, the retention sweep strips person
// fields once `personal_data_until` has passed, and a user purge (ADR 0186) strips
// one person's positions at once.

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'conductorTypedResultStore',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const MARK = 'typedresult-pg-test';

async function migrateWithRetry(pool: Pool): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await runConductorMigrations(pool);
      return;
    } catch (err) {
      if ((err as { code?: string } | undefined)?.code !== '23505' || attempt >= 5) throw err;
      await new Promise((r) => setTimeout(r, 50 * attempt));
    }
  }
}

const data: WorkflowActionResult = {
  mode: 'report',
  summary: [{ key: 'open', label: 'offen', value: 2 }],
  items: [
    { id: 'e1', subject: 'Lufthansa · 412,30 €', status: 'open', person: { name: 'Max', email: 'max@example.com' } },
    { id: 'e2', subject: 'Bahn · 89,00 €', status: 'open', person: { name: 'Erika', email: 'erika@example.com' } },
  ],
  messages: [{ to: 'Max', channel: 'teams', at: '2026-12-08T07:00:00Z', outcome: 'would_deliver', text: 'Hallo Max', itemIds: ['e1'] }],
};

describe('ConductorRunStore — typed action results (pg)', { skip: !pgAvailable }, () => {
  let pool: Pool;
  let runStore: ConductorRunStore;
  let workflowStore: ConductorWorkflowStore;

  before(async () => {
    pool = new Pool({ connectionString: PG_URL });
    await migrateWithRetry(pool);
    runStore = new ConductorRunStore(pool);
    workflowStore = new ConductorWorkflowStore(pool);
  });

  after(async () => {
    await pool.query(
      `DELETE FROM conductor_runs WHERE workflow_version_id IN (
         SELECT v.id FROM conductor_workflow_versions v
           JOIN conductor_workflows w ON w.id = v.workflow_id
          WHERE w.slug LIKE $1
       )`,
      [`${MARK}%`],
    );
    await pool.query(`DELETE FROM conductor_workflows WHERE slug LIKE $1`, [`${MARK}%`]);
    await pool.end();
  });

  async function newRun(): Promise<{ runId: string; workflowId: string; claimedBy: string }> {
    const slug = `${MARK}-${randomUUID().slice(0, 8)}`;
    const graph = { entryStepId: 's1', steps: [{ id: 's1', kind: 'action', actionId: 'pleo_read' }], transitions: [] };
    const { workflow, version } = await workflowStore.createOrPublish({ slug, name: slug, graph: graph as never, enable: true });
    const claimedBy = randomUUID();
    const run = await runStore.create({ workflowVersionId: version.id, entryStepId: 's1', context: {}, triggerKind: 'manual', claimedBy, discretionLabels: { labels: [] } });
    return { runId: run.id, workflowId: workflow.id, claimedBy };
  }

  async function recordTyped(runId: string, claimedBy: string, personalDataDays: number): Promise<void> {
    await runStore.recordStepAndAdvance({
      runId, seq: 0, stepId: 's1', actor: { kind: 'action', actionId: 'pleo_read' },
      postconditionOutcome: 'met', transitionTaken: null, nextStepId: null,
      context: { steps: { s1: { text: '{}', data: {}, counts: { open: 2 }, mode: 'report' } } },
      status: 'completed', claimedBy,
      result: { kind: WORKFLOW_ACTION_RESULT_KIND, data }, personalDataDays,
    });
  }

  it('the trace carries an overview, never the positions', async () => {
    const { runId, claimedBy } = await newRun();
    await recordTyped(runId, claimedBy, 90);
    const [step] = await runStore.stepsForRun(runId, { withResult: true });
    assert.ok(step?.result);
    assert.equal(step.result.kind, WORKFLOW_ACTION_RESULT_KIND);
    assert.equal(step.result.mode, 'report');
    assert.equal(step.result.itemCount, 2);
    assert.equal(step.result.messageCount, 1);
    assert.deepEqual(step.result.summary, data.summary);
    assert.equal(step.result.personalDataRemovedAt, null);
    const days = (step.result.personalDataUntil!.getTime() - step.endedAt!.getTime()) / 86_400_000;
    assert.ok(Math.abs(days - 90) < 0.01, `until = ended + 90 days (got ${String(days)})`);
    assert.equal(JSON.stringify(step).includes('Lufthansa'), false);
  });

  it('a step without a typed result has none', async () => {
    const { runId, claimedBy } = await newRun();
    await runStore.recordStepAndAdvance({
      runId, seq: 0, stepId: 's1', actor: null, postconditionOutcome: 'n/a', transitionTaken: null,
      nextStepId: null, context: {}, status: 'completed', claimedBy,
    });
    const [step] = await runStore.stepsForRun(runId, { withResult: true });
    assert.equal(step?.result, null);
    const [plain] = await runStore.stepsForRun(runId);
    assert.equal('result' in (plain ?? {}), false, 'the executor’s read carries no overview');
  });

  it('positions are read scoped to the run’s workflow', async () => {
    const { runId, workflowId, claimedBy } = await newRun();
    await recordTyped(runId, claimedBy, 90);
    const rows = await runStore.typedResultsForRun(runId, workflowId);
    assert.equal(rows?.length, 1);
    assert.deepEqual(rows?.[0]?.data, data);
    const other = await newRun();
    assert.equal(await runStore.typedResultsForRun(runId, other.workflowId), null, 'another workflow reads nothing');
    assert.equal(await runStore.typedResultsForRun(randomUUID(), workflowId), null);
  });

  it('the retention sweep strips due rows once', async () => {
    const { runId, workflowId, claimedBy } = await newRun();
    await recordTyped(runId, claimedBy, 1);
    await pool.query(`UPDATE conductor_run_steps SET personal_data_until = now() - interval '1 minute' WHERE run_id = $1`, [runId]);
    assert.ok((await sweepTypedResultPersonalData(runStore)) >= 1);
    const [row] = (await runStore.typedResultsForRun(runId, workflowId)) ?? [];
    assert.ok(row?.personalDataRemovedAt);
    assert.deepEqual(row.data.summary, data.summary);
    assert.equal(JSON.stringify(row.data).includes('Max'), false);
    assert.deepEqual(row.data.items.map((i) => i.id), ['1', '2']);
    const again = await runStore.personalDataDue(500);
    assert.equal(again.some((r) => r.id === row.id), false);
  });

  it('a user purge strips one person, matched by e-mail without case', async () => {
    const { runId, workflowId, claimedBy } = await newRun();
    await recordTyped(runId, claimedBy, 90);
    const purge = createWorkflowResultPurge(runStore);
    assert.ok((await purge.count(['MAX@example.com'])).positions >= 1);
    assert.ok((await purge.purge(['MAX@example.com'])).positions >= 1);
    const [row] = (await runStore.typedResultsForRun(runId, workflowId)) ?? [];
    const json = JSON.stringify(row?.data);
    assert.equal(json.includes('max@example.com'), false);
    assert.equal(json.includes('Hallo Max'), false);
    assert.equal(json.includes('erika@example.com'), true, 'Erika stays');
    assert.equal(row?.personalDataRemovedAt, null, 'the retention of the others is untouched');
  });

  it('a purge never writes over a row the retention stripped meanwhile', async () => {
    const { runId, workflowId, claimedBy } = await newRun();
    await recordTyped(runId, claimedBy, 90);
    // What a purge read before the sweep ran (this run's row only).
    const { rows } = await pool.query<{ id: string; result: StoredActionResult }>(
      `SELECT id, result FROM conductor_run_steps WHERE run_id = $1`,
      [runId],
    );
    const read = rows[0];
    assert.ok(read);
    await pool.query(`UPDATE conductor_run_steps SET personal_data_until = now() - interval '1 minute' WHERE run_id = $1`, [runId]);
    await sweepTypedResultPersonalData(runStore);
    const wrote = await runStore.storePersonRemoved(read.id, read.result, read.result);
    assert.equal(wrote, false);
    const [row] = (await runStore.typedResultsForRun(runId, workflowId)) ?? [];
    assert.equal(JSON.stringify(row?.data).includes('Lufthansa'), false, 'still stripped');
  });

  it('a JSON null in a stored result does not break the trace', async () => {
    const { runId, claimedBy } = await newRun();
    await recordTyped(runId, claimedBy, 90);
    await pool.query(`UPDATE conductor_run_steps SET result = jsonb_set(result, '{data,items}', 'null'::jsonb) WHERE run_id = $1`, [runId]);
    const [step] = await runStore.stepsForRun(runId, { withResult: true });
    assert.equal(step?.result?.itemCount, 0);
  });
});
