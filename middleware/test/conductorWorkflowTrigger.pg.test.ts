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
import { PgWorkflowTriggerEvaluationMarks } from '../src/conductor/workflowTriggerMarks.js';
import { ConductorWorkflowStore } from '../src/conductor/workflowStore.js';

// ADR 0435 — one follow-up per (source run, target) and the rate bound, against a real
// Postgres: transaction-scoped advisory locks, the lookup of a follow-up by
// `trigger_source->>'sourceRunId'`, and the count of the pair's recent starts. #2669 —
// conductor migration 0020: the evaluation marks, the reconciliation pass, the unique
// key, the single target query, and the `is_dry_run` drop.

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
  async function setup(opts: { marks?: boolean } = {}) {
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
        listWorkflowTriggerTargets: async (slug: string) =>
          (await workflowStore.listWorkflowTriggerTargets(slug)).filter((t) => t.workflow.id === reminder.id),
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
      ...(opts.marks
        ? {
            marks: new PgWorkflowTriggerEvaluationMarks(pool),
            // Only this test's runs: the shared database may owe others.
            loadRun: async (id: string) => {
              const run = await runStore.get(id);
              return run?.workflowVersionId === intake.versionId ? run : null;
            },
            limits: { reconcileGraceMs: 0 },
          }
        : {}),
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

  /** An intake run whose terminal row is committed, as `notifyRunEnded` sees it. */
  async function committedEnd(intakeVersionId: string, endedAgo = '1 minute') {
    const run = await endedIntakeRun(intakeVersionId);
    await pool.query(
      `UPDATE conductor_runs SET status = 'completed', ended_at = now() - $2::interval WHERE id = $1`,
      [run.id, endedAgo],
    );
    return (await runStore.get(run.id))!;
  }

  async function marksOf(runId: string) {
    const { rows } = await pool.query<{ claimed: boolean; evaluated: boolean }>(
      `SELECT follow_ups_claimed_at IS NOT NULL AS claimed, follow_ups_evaluated_at IS NOT NULL AS evaluated
         FROM conductor_runs WHERE id = $1`,
      [runId],
    );
    return rows[0];
  }

  it('lists the targets of a source in one query, from active versions only', async () => {
    const { intake, reminder } = await setup();
    const targets = await workflowStore.listWorkflowTriggerTargets(intake.slug);
    assert.deepEqual(targets.map((t) => t.workflow.id), [reminder.id]);
    assert.equal(targets[0]!.graph.triggers?.[0]?.kind, 'workflow');
    // A new active version without the trigger is no target any more.
    await workflowStore.createOrPublish({
      slug: reminder.slug, name: reminder.slug, enable: true,
      graph: { entryStepId: 'notify', steps: [{ id: 'notify', kind: 'action', actionId: 'noop' }], transitions: [] },
    });
    assert.deepEqual(await workflowStore.listWorkflowTriggerTargets(intake.slug), []);
  });

  it('refuses a second follow-up of one source run on one target by the unique key', async () => {
    const { intake, reminder } = await setup();
    const source = { sourceRunId: randomUUID(), sourceWorkflowId: intake.id, targetWorkflowId: reminder.id };
    const insert = () => pool.query(
      `INSERT INTO conductor_runs (workflow_version_id, status, context, trigger_kind, trigger_source)
       VALUES ($1, 'running', '{}'::jsonb, 'workflow', $2::jsonb)`,
      [reminder.versionId, JSON.stringify(source)],
    );
    await insert();
    await assert.rejects(insert(), (err: { code?: string; constraint?: string }) =>
      err.code === '23505' && err.constraint === 'conductor_runs_workflow_follow_up_uniq');
  });

  it('claims an evaluation once, marks it done, and lets a stale claim be taken over', async () => {
    const { intake } = await setup();
    const marks = new PgWorkflowTriggerEvaluationMarks(pool);
    const run = await committedEnd(intake.versionId);
    assert.equal(await marks.claim(run.id, 60_000), true);
    assert.equal(await marks.claim(run.id, 60_000), false, 'a fresh claim holds');
    assert.equal(await marks.claim(run.id, 0), true, 'a stale claim is taken over');
    await marks.markEvaluated(run.id);
    assert.equal(await marks.claim(run.id, 0), false, 'a done evaluation is never claimed again');
    const owed = await marks.listOwed({ windowMs: 3_600_000, graceMs: 0, staleMs: 0, limit: 200 });
    assert.ok(!owed.includes(run.id));
  });

  it('owes no evaluation for a cancelled run, a run inside the grace or one past the window', async () => {
    const { intake } = await setup();
    const marks = new PgWorkflowTriggerEvaluationMarks(pool);
    const cancelled = await committedEnd(intake.versionId);
    await pool.query(`UPDATE conductor_runs SET status = 'cancelled' WHERE id = $1`, [cancelled.id]);
    const fresh = await committedEnd(intake.versionId, '1 second');
    const old = await committedEnd(intake.versionId, '25 hours');
    const owed = await marks.listOwed({ windowMs: 24 * 3_600_000, graceMs: 30_000, staleMs: 300_000, limit: 200 });
    for (const id of [cancelled.id, fresh.id, old.id]) assert.ok(!owed.includes(id), id);
  });

  it('marks the evaluation done in the hook and starts nothing twice from the pass', async () => {
    const { intake, reminder, router } = await setup({ marks: true });
    const run = await committedEnd(intake.versionId);
    const results = await Promise.all([router.onRunEnded(run), router.onRunEnded(run)]);
    assert.equal(results.reduce((n, r) => n + r.started.length, 0), 1);
    assert.deepEqual(await marksOf(run.id), { claimed: true, evaluated: true });
    await router.reconcile();
    assert.deepEqual(await followUpsOf(reminder.id), [{ source: run.id }]);
  });

  it('catches up an ending whose hook never ran (process kill)', async () => {
    const { intake, reminder, router } = await setup({ marks: true });
    const run = await committedEnd(intake.versionId);
    assert.ok((await router.reconcile()) >= 1);
    assert.deepEqual(await followUpsOf(reminder.id), [{ source: run.id }]);
    assert.deepEqual(await marksOf(run.id), { claimed: true, evaluated: true });
    // A late hook call after the pass starts nothing.
    const late = await router.onRunEnded(run);
    assert.equal(late.started.length + late.skipped.length, 0);
    assert.equal((await followUpsOf(reminder.id)).length, 1);
  });

  it('has no is_dry_run column and rebuilt the partial indexes without it (#2640)', async () => {
    const { rows: cols } = await pool.query(
      `SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'conductor_runs' AND column_name = 'is_dry_run'`,
    );
    assert.equal(cols.length, 0);
    const { rows } = await pool.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef FROM pg_indexes
        WHERE schemaname = current_schema() AND tablename = 'conductor_runs'`,
    );
    const names = rows.map((r) => r.indexname);
    for (const name of [
      'conductor_runs_running_idx', 'conductor_runs_terminal_ended_idx', 'conductor_runs_cancelled_ended_idx',
      'conductor_runs_follow_ups_owed_idx', 'conductor_runs_workflow_follow_up_uniq', 'conductor_runs_workflow_rate_idx',
    ]) {
      assert.ok(names.includes(name), name);
    }
    assert.ok(rows.every((r) => !r.indexdef.includes('is_dry_run')));
  });
});
