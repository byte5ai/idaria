import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import { Pool } from 'pg';

import { probePgTest } from './_helpers/pgTestDb.js';

import { runConductorMigrations } from '../src/conductor/migrator.js';
import { ConductorIncidentStore } from '../src/conductor/incidentStore.js';
import { ConductorRunStore } from '../src/conductor/runStore.js';
import { ConductorWorkflowStore } from '../src/conductor/workflowStore.js';
import { runError } from '../src/conductor/runError.js';

// ADR 0419 — the workflow incident (conductor migration 0017) read back from a
// real Postgres: one open row per workflow, idempotent per run, a new failure
// re-arms the acknowledgement, only a run that started after the failure
// closes it, and removed workflows drop out of the list.

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'conductorIncidentStore',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const MARK = 'incident-pg-test';
const OPERATOR = '6f1d0c3e-1111-4222-8333-944455556666';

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

describe('ConductorIncidentStore (pg)', { skip: !pgAvailable }, () => {
  let pool: Pool;
  let store: ConductorIncidentStore;
  let workflowStore: ConductorWorkflowStore;
  let runStore: ConductorRunStore;

  before(async () => {
    pool = new Pool({ connectionString: PG_URL });
    await migrateWithRetry(pool);
    store = new ConductorIncidentStore(pool);
    workflowStore = new ConductorWorkflowStore(pool);
    runStore = new ConductorRunStore(pool);
  });

  after(async () => {
    await pool.query(
      `DELETE FROM conductor_runs WHERE workflow_version_id IN (
         SELECT v.id FROM conductor_workflow_versions v
           JOIN conductor_workflows w ON w.id = v.workflow_id
          WHERE w.slug LIKE $1)`,
      [`${MARK}%`],
    );
    await pool.query(`DELETE FROM conductor_workflows WHERE slug LIKE $1`, [`${MARK}%`]);
    await pool.end();
  });

  async function newWorkflow(): Promise<{ id: string; slug: string; versionId: string }> {
    const slug = `${MARK}-${randomUUID().slice(0, 8)}`;
    const graph = { entryStepId: 's1', steps: [{ id: 's1', kind: 'action', actionId: 'noop' }], transitions: [] };
    const { workflow, version } = await workflowStore.createOrPublish({ slug, name: slug, graph: graph as never, enable: true });
    return { id: workflow.id, slug, versionId: version.id };
  }

  const auth = runError('action_auth_required', 'pleo: sign in again');

  it('opens one incident per workflow and counts repeat failures once per run', async () => {
    const wf = await newWorkflow();
    const r1 = randomUUID();
    await store.recordFailure({ workflowId: wf.id, runId: r1, triggerKind: 'cron', error: auth, failedAt: new Date('2026-12-08T08:30:00Z') });
    // The run-ended hook is at-least-once: the same run again changes nothing.
    await store.recordFailure({ workflowId: wf.id, runId: r1, triggerKind: 'cron', error: auth, failedAt: new Date('2026-12-08T08:30:00Z') });
    let open = await store.getOpen(wf.id);
    assert.equal(open?.failureCount, 1);
    assert.equal(open?.error.code, 'action_auth_required');
    assert.equal(open?.error.category, 'auth');
    assert.equal(open?.workflowSlug, wf.slug);

    await store.acknowledge(wf.id, OPERATOR);
    assert.equal((await store.getOpen(wf.id))?.acknowledgedBy, OPERATOR);

    const r2 = randomUUID();
    await store.recordFailure({
      workflowId: wf.id, runId: r2, triggerKind: 'event',
      error: runError('action_unreachable', 'pleo did not answer'), failedAt: new Date('2026-12-08T12:30:00Z'),
    });
    open = await store.getOpen(wf.id);
    assert.equal(open?.failureCount, 2);
    assert.equal(open?.lastRunId, r2);
    assert.equal(open?.error.category, 'unreachable');
    assert.equal(open?.acknowledgedAt, null, 'a new failure is highlighted again');

    const rows = await pool.query(`SELECT count(*)::int AS n FROM conductor_workflow_incidents WHERE workflow_id = $1`, [wf.id]);
    assert.equal(rows.rows[0]?.n, 1);
  });

  it('ignores late duplicate reports (at-least-once run-ended hook)', async () => {
    const wf = await newWorkflow();
    const runA = randomUUID();
    const runB = randomUUID();
    const aAt = new Date('2026-01-08T08:30:00Z');
    await store.recordFailure({ workflowId: wf.id, runId: runA, triggerKind: 'cron', error: auth, failedAt: aAt });
    await store.recordFailure({
      workflowId: wf.id, runId: runB, triggerKind: 'cron',
      error: runError('action_unreachable', 'b'), failedAt: new Date('2026-01-08T12:30:00Z'),
    });
    await store.acknowledge(wf.id, OPERATOR);
    // A's report again, after B: no second count, ack kept, B's cause kept.
    await store.recordFailure({ workflowId: wf.id, runId: runA, triggerKind: 'cron', error: auth, failedAt: aAt });
    let open = await store.getOpen(wf.id);
    assert.equal(open?.failureCount, 2);
    assert.equal(open?.lastRunId, runB);
    assert.equal(open?.error.code, 'action_unreachable');
    assert.equal(open?.acknowledgedBy, OPERATOR);

    // Resolved; then A's (or B's) report again opens nothing new.
    assert.equal(await store.resolve(wf.id, randomUUID(), new Date('2026-01-08T13:00:00Z')), true);
    await store.recordFailure({ workflowId: wf.id, runId: runB, triggerKind: 'cron', error: auth, failedAt: new Date('2026-01-08T12:30:00Z') });
    await store.recordFailure({ workflowId: wf.id, runId: randomUUID(), triggerKind: 'cron', error: auth, failedAt: new Date('2026-01-08T12:45:00Z') });
    open = await store.getOpen(wf.id);
    assert.equal(open, null, 'a failure from before the resolution does not reopen');

    // A failed start without a time is stamped on the database clock.
    await store.recordFailure({ workflowId: wf.id, runId: null, triggerKind: 'cron', error: runError('start_failed', 'x') });
    open = await store.getOpen(wf.id);
    assert.ok(open && open.lastFailedAt.getTime() > Date.parse('2026-01-08T13:00:00Z'));
  });

  it('closes only for a run that started after the last failure, then reopens fresh', async () => {
    const wf = await newWorkflow();
    await store.recordFailure({ workflowId: wf.id, runId: randomUUID(), triggerKind: 'cron', error: auth, failedAt: new Date('2026-01-08T08:30:00Z') });
    assert.equal(await store.resolve(wf.id, randomUUID(), new Date('2026-01-08T08:29:00Z')), false);
    assert.equal(await store.resolve(wf.id, randomUUID(), new Date('2026-01-08T09:30:00Z')), true);
    assert.equal(await store.getOpen(wf.id), null);

    // The resolution is stamped on the database clock (now()), and a failure from
    // before it does not reopen. The new failure therefore takes the database
    // clock too, never a fixed date that the calendar overtakes.
    await store.recordFailure({ workflowId: wf.id, runId: null, triggerKind: 'cron', error: runError('start_failed', 'no version') });
    const reopened = await store.getOpen(wf.id);
    assert.equal(reopened?.failureCount, 1);
    assert.equal(reopened?.lastRunId, null);
    const rows = await pool.query(`SELECT count(*)::int AS n FROM conductor_workflow_incidents WHERE workflow_id = $1`, [wf.id]);
    assert.equal(rows.rows[0]?.n, 2, 'the resolved incident stays as history');
  });

  it('a late report of a run parallel to the resolving one reopens; one from before its start does not (#2701)', async () => {
    const wf = await newWorkflow();
    async function insertRun(startedAt: string, endedAt: string, status: 'completed' | 'failed'): Promise<string> {
      const r = await pool.query<{ id: string }>(
        `INSERT INTO conductor_runs (workflow_version_id, status, trigger_kind, started_at, ended_at)
         VALUES ($1, $2, 'cron', $3, $4) RETURNING id`,
        [wf.versionId, status, startedAt, endedAt],
      );
      return r.rows[0]!.id;
    }
    // 09:00 a failure opens the incident. Three runs overlap afterwards:
    //   early    10:00–10:03 fails before the resolving run starts
    //   resolver 10:05–10:10 completes clean and resolves
    //   parallel 10:01–10:20 fails after the resolving run started
    // Both failures are reported only after the resolution (at-least-once hook,
    // late delivery). resolved_at is now(), long after all of them.
    await store.recordFailure({ workflowId: wf.id, runId: randomUUID(), triggerKind: 'cron', error: auth, failedAt: new Date('2026-01-08T09:00:00Z') });
    const early = await insertRun('2026-01-08T10:00:00Z', '2026-01-08T10:03:00Z', 'failed');
    const resolver = await insertRun('2026-01-08T10:05:00Z', '2026-01-08T10:10:00Z', 'completed');
    const parallel = await insertRun('2026-01-08T10:01:00Z', '2026-01-08T10:20:00Z', 'failed');
    assert.equal(await store.resolve(wf.id, resolver, new Date('2026-01-08T10:05:00Z')), true);

    await store.recordFailure({ workflowId: wf.id, runId: early, triggerKind: 'cron', error: auth, failedAt: new Date('2026-01-08T10:03:00Z') });
    assert.equal(await store.getOpen(wf.id), null, 'a failure before the resolving run started would not have kept it open');

    await store.recordFailure({
      workflowId: wf.id, runId: parallel, triggerKind: 'cron',
      error: runError('action_unreachable', 'late'), failedAt: new Date('2026-01-08T10:20:00Z'),
    });
    const reopened = await store.getOpen(wf.id);
    assert.equal(reopened?.lastRunId, parallel, 'a failure after the resolving run started reopens');
    assert.equal(reopened?.failureCount, 1);
    assert.equal(reopened?.error.code, 'action_unreachable');
  });

  it('lists open incidents of library workflows only', async () => {
    const live = await newWorkflow();
    const removed = await newWorkflow();
    for (const wf of [live, removed]) {
      await store.recordFailure({ workflowId: wf.id, runId: randomUUID(), triggerKind: 'cron', error: auth, failedAt: new Date() });
    }
    await workflowStore.removeLogical(removed.id);
    const ids = (await store.listOpen()).map((i) => i.workflowId);
    assert.ok(ids.includes(live.id));
    assert.ok(!ids.includes(removed.id));
    assert.equal(await store.acknowledge(randomUUID(), null), null);
  });

  it('finds the step a run failed at, ignoring human recoveries for a completed run', async () => {
    const wf = await newWorkflow();
    const claimedBy = randomUUID();
    const run = await runStore.create({ workflowVersionId: wf.versionId, entryStepId: 's1', context: {}, triggerKind: 'cron', claimedBy, discretionLabels: { labels: [] } });
    const base = { runId: run.id, actor: null, transitionTaken: null, context: {}, claimedBy } as const;
    await runStore.recordStepAndAdvance({
      ...base, seq: 0, stepId: 'approve', postconditionOutcome: 'unmet', nextStepId: 's1', status: 'running',
      error: runError('await_timed_out', 'nobody answered'),
    });
    assert.equal(await store.latestStepFailure(run.id, { recoveredOnly: true }), null);
    assert.equal((await store.latestStepFailure(run.id, { recoveredOnly: false }))?.stepId, 'approve');
    assert.equal((await store.latestStepFailure(run.id, { recoveredOnly: false }))?.actionId, null);
    const mcp = 'mcp:2f1c7a10-0000-4000-8000-000000000001:pleo_search_company_expenses';
    await runStore.recordStepAndAdvance({
      ...base, seq: 1, stepId: 's1', postconditionOutcome: 'unmet', nextStepId: 'alert', status: 'running',
      error: runError('action_auth_required', 'pleo: sign in again', { stepKind: 'action', ref: mcp }),
    });
    await runStore.recordStepAndAdvance({
      ...base, seq: 2, stepId: 'alert', postconditionOutcome: 'n/a', nextStepId: null, status: 'completed',
    });
    const failure = await store.latestStepFailure(run.id, { recoveredOnly: true });
    assert.deepEqual(failure, {
      stepId: 's1', actionId: mcp, error: { code: 'action_auth_required', message: 'pleo: sign in again' },
    });

    await store.recordFailure({ workflowId: wf.id, runId: run.id, triggerKind: 'cron', stepId: 's1', actionId: mcp, error: auth, failedAt: new Date() });
    const open = await store.getOpen(wf.id);
    assert.equal(open?.stepId, 's1');
    assert.equal(open?.actionId, mcp);
    assert.equal(open?.mcpServerId, '2f1c7a10-0000-4000-8000-000000000001');
  });

  it('deletes resolved incidents past the retention, never open ones', async () => {
    const wf = await newWorkflow();
    await store.recordFailure({ workflowId: wf.id, runId: randomUUID(), triggerKind: 'cron', error: auth, failedAt: new Date('2025-01-01T00:00:00Z') });
    await store.resolve(wf.id, randomUUID(), new Date('2025-01-02T00:00:00Z'));
    await pool.query(`UPDATE conductor_workflow_incidents SET resolved_at = now() - interval '91 days' WHERE workflow_id = $1`, [wf.id]);
    const open = await newWorkflow();
    await store.recordFailure({ workflowId: open.id, runId: randomUUID(), triggerKind: 'cron', error: auth, failedAt: new Date('2025-01-01T00:00:00Z') });
    assert.ok((await store.deleteResolvedOlderThan(90)) >= 1);
    const left = await pool.query(`SELECT count(*)::int AS n FROM conductor_workflow_incidents WHERE workflow_id = ANY($1::uuid[])`, [[wf.id, open.id]]);
    assert.equal(left.rows[0]?.n, 1, 'the old open incident stays');
  });

  it('removes incidents with a physically deleted workflow', async () => {
    const wf = await newWorkflow();
    await store.recordFailure({ workflowId: wf.id, runId: null, triggerKind: 'cron', error: auth, failedAt: new Date() });
    await pool.query(`DELETE FROM conductor_workflows WHERE id = $1`, [wf.id]);
    const rows = await pool.query(`SELECT count(*)::int AS n FROM conductor_workflow_incidents WHERE workflow_id = $1`, [wf.id]);
    assert.equal(rows.rows[0]?.n, 0);
  });
});
