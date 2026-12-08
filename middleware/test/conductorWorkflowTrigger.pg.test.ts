import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import type { JsonObject, JsonValue, WorkflowGraph } from '@idaria/conductor-core';
import { Pool } from 'pg';

import { probePgTest } from './_helpers/pgTestDb.js';

import { runConductorMigrations } from '../src/conductor/migrator.js';
import type { ConductorRunError } from '../src/conductor/runError.js';
import { ConductorRunStore, type RunAdmission, type RunTriggerKind } from '../src/conductor/runStore.js';
import { ConductorWorkflowCompletionRouter } from '../src/conductor/workflowCompletionRouter.js';
import { pgWorkflowTriggerLedger } from '../src/conductor/workflowTriggerLedger.js';
import { ConductorWorkflowStore } from '../src/conductor/workflowStore.js';

// ADR 0435 — the at-most-once rule of version 1 and the rate bound, against a real
// Postgres: transaction-scoped advisory locks, the lookup of a follow-up by
// `trigger_source->>'sourceRunId'`, and the count of the pair's recent starts. No
// migration: everything reads the existing `conductor_runs` columns.

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'conductorWorkflowTrigger',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const MARK = 'wf-trigger-pg-test';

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

describe('workflow trigger (pg)', { skip: !pgAvailable }, () => {
  let pool: Pool;
  let workflowStore: ConductorWorkflowStore;
  let runStore: ConductorRunStore;

  before(async () => {
    pool = new Pool({ connectionString: PG_URL, max: 8 });
    await migrateWithRetry(pool);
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

  async function publish(graph: (slugOf: (name: string) => string) => WorkflowGraph, name: string, slugs: Map<string, string>) {
    const slug = `${MARK}-${name}-${randomUUID().slice(0, 8)}`;
    slugs.set(name, slug);
    const { workflow, version } = await workflowStore.createOrPublish({
      slug, name: slug, graph: graph((n) => slugs.get(n)!), enable: true,
    });
    return { id: workflow.id, slug, versionId: version.id };
  }

  /** An intake and a reminder that follows it, plus a router whose executor only
   *  writes the run (the drive is not under test here). */
  async function setup() {
    const slugs = new Map<string, string>();
    const intake = await publish(() => ({
      entryStepId: 'read', steps: [{ id: 'read', kind: 'action', actionId: 'noop' }], transitions: [],
    }), 'intake', slugs);
    const reminder = await publish((slugOf) => ({
      entryStepId: 'notify', steps: [{ id: 'notify', kind: 'action', actionId: 'noop' }], transitions: [],
      triggers: [{ id: 'after', kind: 'workflow', sourceWorkflows: [slugOf('intake')] }],
    }), 'reminder', slugs);
    const incidents: string[] = [];
    const router = new ConductorWorkflowCompletionRouter({
      workflowStore: {
        // Only this test's workflows: the shared database may hold others.
        list: async () => (await workflowStore.list()).filter((w) => w.id === reminder.id),
        getVersion: (id) => workflowStore.getVersion(id),
        getById: (id) => workflowStore.getById(id),
      },
      executor: {
        async startRun(input: { slug: string; payload: JsonObject; triggerKind?: RunTriggerKind; triggerSource?: JsonValue | null; admit?: RunAdmission }) {
          return runStore.create({
            workflowVersionId: reminder.versionId,
            entryStepId: 'notify',
            context: input.payload,
            triggerKind: input.triggerKind ?? 'manual',
            triggerSource: input.triggerSource ?? null,
            claimedBy: randomUUID(),
            ...(input.admit ? { admit: input.admit } : {}),
          });
        },
      } as never,
      ledger: pgWorkflowTriggerLedger,
      incidents: { async onStartWithoutRun(_wf: unknown, _kind: unknown, error: ConductorRunError) { incidents.push(error.code); } } as never,
    });
    return { intake, reminder, router, incidents };
  }

  async function endedIntakeRun(intakeVersionId: string) {
    const run = await runStore.create({
      workflowVersionId: intakeVersionId, entryStepId: 'read', context: {}, triggerKind: 'cron', claimedBy: randomUUID(),
    });
    return { ...run, status: 'completed' as const, endedAt: new Date() };
  }

  async function followUpsOf(reminderId: string): Promise<Array<{ source: string | null }>> {
    const { rows } = await pool.query<{ source: string | null }>(
      `SELECT r.trigger_source->>'sourceRunId' AS source FROM conductor_runs r
         JOIN conductor_workflow_versions v ON v.id = r.workflow_version_id
        WHERE v.workflow_id = $1 AND r.trigger_kind = 'workflow'`,
      [reminderId],
    );
    return rows;
  }

  it('starts one follow-up when the same ending is evaluated concurrently', async () => {
    const { intake, reminder, router } = await setup();
    const run = await endedIntakeRun(intake.versionId);
    const results = await Promise.all([router.onRunEnded(run), router.onRunEnded(run), router.onRunEnded(run)]);
    assert.equal(results.reduce((n, r) => n + r.started.length, 0), 1);
    assert.equal(results.reduce((n, r) => n + r.skipped.filter((s) => s.reason === 'already_started').length, 0), 2);
    assert.deepEqual(await followUpsOf(reminder.id), [{ source: run.id }]);
  });

  it('starts nothing for an ending that was never evaluated', async () => {
    const { intake, reminder } = await setup();
    await endedIntakeRun(intake.versionId);
    assert.deepEqual(await followUpsOf(reminder.id), []);
  });

  it('does not make the 61st start of a pair within 60 minutes and reports the bound', async () => {
    const { intake, reminder, router, incidents } = await setup();
    // 60 follow-ups this pair already started, from other runs of the intake.
    await pool.query(
      `INSERT INTO conductor_runs (workflow_version_id, status, current_step_id, context, trigger_kind, trigger_source)
       SELECT $1, 'completed', NULL, '{}'::jsonb, 'workflow',
              jsonb_build_object('sourceRunId', gen_random_uuid()::text, 'sourceWorkflowId', $2::text)
         FROM generate_series(1, 60)`,
      [reminder.versionId, intake.id],
    );
    const result = await router.onRunEnded(await endedIntakeRun(intake.versionId));
    assert.deepEqual(result.refused.map((r) => r.code), ['trigger_rate_limited']);
    assert.deepEqual(incidents, ['trigger_rate_limited']);
    assert.equal((await followUpsOf(reminder.id)).length, 60);

    // Starts older than the window do not count.
    await pool.query(
      `UPDATE conductor_runs SET started_at = now() - interval '61 minutes'
        WHERE workflow_version_id = $1 AND trigger_kind = 'workflow'`,
      [reminder.versionId],
    );
    const later = await router.onRunEnded(await endedIntakeRun(intake.versionId));
    assert.equal(later.started.length, 1);
  });
});
