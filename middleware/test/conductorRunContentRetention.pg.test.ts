import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import { Pool } from 'pg';

import { probePgTest } from './_helpers/pgTestDb.js';

import { runConductorMigrations } from '../src/conductor/migrator.js';
import { ConductorRunContentRetention, sweepRunContent } from '../src/conductor/runContentRetention.js';
import { ConductorRunStore } from '../src/conductor/runStore.js';
import { ConductorWorkflowStore } from '../src/conductor/workflowStore.js';

// ADR 0443 (#2641) — an ended run's content leaves at `ended_at +
// graph.retention.personalDataDays` of its version (default 90); status, times,
// step list, error codes and trigger ids stay. Running/waiting runs, runs not yet
// due and runs whose follow-ups are still owed are left alone.

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'conductorRunContentRetention',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const MARK = 'run-content-retention-pg-test';
const LABELS = JSON.stringify([{ key: 'context:c1', readers: { kind: 'set', ids: ['u-reader'] } }]);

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

describe('ConductorRunContentRetention (pg)', { skip: !pgAvailable }, () => {
  let pool: Pool;
  let retention: ConductorRunContentRetention;
  let workflowStore: ConductorWorkflowStore;
  let runStore: ConductorRunStore;

  before(async () => {
    pool = new Pool({ connectionString: PG_URL });
    await migrateWithRetry(pool);
    retention = new ConductorRunContentRetention(pool);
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

  async function newVersion(retentionDays?: unknown): Promise<string> {
    const slug = `${MARK}-${randomUUID().slice(0, 8)}`;
    const graph = {
      entryStepId: 's1',
      steps: [{ id: 's1', kind: 'action', actionId: 'noop' }],
      transitions: [],
    };
    const { version } = await workflowStore.createOrPublish({ slug, name: slug, graph: graph as never, enable: true });
    if (retentionDays !== undefined) {
      // Set on the stored graph directly: an invalid value must fall back to 90 even
      // if it slipped past the schema (a row written by another build, a hand edit).
      await pool.query(
        `UPDATE conductor_workflow_versions SET graph = jsonb_set(graph, '{retention}', $2::jsonb) WHERE id = $1`,
        [version.id, JSON.stringify({ personalDataDays: retentionDays })],
      );
    }
    return version.id;
  }

  /** A run with content everywhere ADR 0443 names, ended `endedDaysAgo` days ago. */
  async function seedRun(
    versionId: string,
    opts: { endedDaysAgo: number | null; status: string; followUpsEvaluated?: boolean },
  ): Promise<{ runId: string; awaitId: string }> {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO conductor_runs
         (workflow_version_id, status, trigger_kind, trigger_source, context, error_code, error_message,
          discretion_labels, started_at, ended_at, follow_ups_evaluated_at)
       VALUES ($1, $2, 'cron', '{"scheduleId":"sch-1"}'::jsonb, '{"input":{"note":"Mira Okafor"}}'::jsonb,
               'action_unreachable', 'pleo did not answer for Mira', $3::jsonb,
               now() - make_interval(days => COALESCE($4::int, 0) + 1),
               CASE WHEN $4::int IS NULL THEN NULL ELSE now() - make_interval(days => $4::int) END,
               CASE WHEN $5 THEN now() ELSE NULL END)
       RETURNING id`,
      [versionId, opts.status, LABELS, opts.endedDaysAgo, opts.followUpsEvaluated ?? true],
    );
    const runId = rows[0]!.id;
    await pool.query(
      `INSERT INTO conductor_run_steps
         (run_id, step_id, seq, actor, postcondition_outcome, transition_taken, ended_at,
          error_code, error_message, error_detail, result, discretion_labels)
       VALUES ($1, 's1', 1, '{"kind":"system"}'::jsonb, 'met', 't1', now(),
               'action_unreachable', 'timeout for Mira', '{"stepKind":"action","ref":"noop"}'::jsonb,
               '{"kind":"workflow-action-result","data":{"summary":[],"items":[]}}'::jsonb, $2::jsonb)`,
      [runId, LABELS],
    );
    const a = await pool.query<{ id: string }>(
      `INSERT INTO conductor_awaits (run_id, step_id, principal_kind, principal_ref, channel_type, message, status)
       VALUES ($1, 'h1', 'user', 'u-1', 'teams', 'Please approve the trip of Mira', 'resolved') RETURNING id`,
      [runId],
    );
    await pool.query(
      `INSERT INTO conductor_await_responses (await_id, responder_id, response) VALUES ($1, 'u-1', '{"comment":"ok, Mira"}'::jsonb)`,
      [a.rows[0]!.id],
    );
    return { runId, awaitId: a.rows[0]!.id };
  }

  async function sweepAll(): Promise<void> {
    // Other test files may leave due runs behind; sweeping them is harmless.
    await sweepRunContent(retention);
  }

  it('blanks a due run and keeps its skeleton', async () => {
    const v = await newVersion();
    const { runId, awaitId } = await seedRun(v, { endedDaysAgo: 91, status: 'failed' });
    await sweepAll();

    const run = await runStore.get(runId);
    assert.deepEqual(run?.context, {});
    assert.equal(run?.errorMessage, null);
    assert.equal(run?.discretionLabels, null);
    assert.ok(run?.contentRemovedAt instanceof Date);
    assert.equal(run?.status, 'failed');
    assert.equal(run?.errorCode, 'action_unreachable');
    assert.deepEqual(run?.triggerSource, { scheduleId: 'sch-1' });
    assert.ok(run?.endedAt instanceof Date);

    const step = (
      await pool.query(
        `SELECT step_id, seq, actor, transition_taken, error_code, error_message, error_detail, result, discretion_labels
           FROM conductor_run_steps WHERE run_id = $1`,
        [runId],
      )
    ).rows[0];
    assert.deepEqual(
      { ...step },
      {
        step_id: 's1', seq: 1, actor: { kind: 'system' }, transition_taken: 't1', error_code: 'action_unreachable',
        error_message: null, error_detail: null, result: null, discretion_labels: null,
      },
    );
    const aw = (await pool.query(`SELECT message, status, principal_ref FROM conductor_awaits WHERE id = $1`, [awaitId])).rows[0];
    assert.deepEqual({ ...aw }, { message: '', status: 'resolved', principal_ref: 'u-1' });
    const resp = (await pool.query(`SELECT responder_id, response FROM conductor_await_responses WHERE await_id = $1`, [awaitId])).rows[0];
    assert.deepEqual({ ...resp }, { responder_id: 'u-1', response: null });

    // Idempotent: a stamped run is not selected again.
    const stamp = run?.contentRemovedAt?.getTime();
    await sweepAll();
    assert.equal((await runStore.get(runId))?.contentRemovedAt?.getTime(), stamp);
  });

  it('keeps a run that is not due, running or waiting, or still owes follow-ups', async () => {
    const v = await newVersion();
    const notDue = await seedRun(v, { endedDaysAgo: 89, status: 'completed' });
    const running = await seedRun(v, { endedDaysAgo: null, status: 'running' });
    const waiting = await seedRun(v, { endedDaysAgo: null, status: 'waiting' });
    // Not evaluated yet, but past the hold: due. Not evaluated and recent: kept.
    const owedShortRetention = await newVersion(1);
    const owedRecent = await seedRun(owedShortRetention, { endedDaysAgo: 1, status: 'completed', followUpsEvaluated: false });
    const owedOld = await seedRun(owedShortRetention, { endedDaysAgo: 3, status: 'completed', followUpsEvaluated: false });
    await sweepAll();

    for (const kept of [notDue, running, waiting, owedRecent]) {
      const run = await runStore.get(kept.runId);
      assert.equal(run?.contentRemovedAt, null);
      assert.deepEqual(run?.context, { input: { note: 'Mira Okafor' } });
    }
    assert.ok((await runStore.get(owedOld.runId))?.contentRemovedAt instanceof Date);
  });

  it("uses the version's personalDataDays and falls back to 90 for an invalid value", async () => {
    const short = await newVersion(7);
    const long = await newVersion(365);
    const invalid = await newVersion(0);
    // A hand-edited `7.0` (jsonb keeps the scale) and a string must not break the sweep.
    const scaled = await newVersion(7);
    await pool.query(`UPDATE conductor_workflow_versions SET graph = jsonb_set(graph, '{retention,personalDataDays}', '7.0'::jsonb) WHERE id = $1`, [scaled]);
    const text = await newVersion('7');
    const scaledDue = await seedRun(scaled, { endedDaysAgo: 8, status: 'completed' });
    const textKept = await seedRun(text, { endedDaysAgo: 8, status: 'completed' });
    const shortDue = await seedRun(short, { endedDaysAgo: 8, status: 'completed' });
    const shortKept = await seedRun(short, { endedDaysAgo: 6, status: 'completed' });
    const longKept = await seedRun(long, { endedDaysAgo: 200, status: 'cancelled', followUpsEvaluated: false });
    const invalidDue = await seedRun(invalid, { endedDaysAgo: 91, status: 'completed' });
    const invalidKept = await seedRun(invalid, { endedDaysAgo: 30, status: 'completed' });
    await sweepAll();

    assert.ok((await runStore.get(shortDue.runId))?.contentRemovedAt instanceof Date);
    assert.equal((await runStore.get(shortKept.runId))?.contentRemovedAt, null);
    assert.equal((await runStore.get(longKept.runId))?.contentRemovedAt, null);
    assert.ok((await runStore.get(invalidDue.runId))?.contentRemovedAt instanceof Date);
    assert.equal((await runStore.get(invalidKept.runId))?.contentRemovedAt, null);
    assert.ok((await runStore.get(scaledDue.runId))?.contentRemovedAt instanceof Date);
    assert.equal((await runStore.get(textKept.runId))?.contentRemovedAt, null, 'a string falls back to 90 days');
  });

  it('an ADR 0417 sweep that read the row before cannot refill a blanked result', async () => {
    const v = await newVersion();
    const { runId } = await seedRun(v, { endedDaysAgo: 91, status: 'completed' });
    await pool.query(`UPDATE conductor_run_steps SET personal_data_until = now() - interval '1 day' WHERE run_id = $1`, [runId]);
    const due = (await runStore.personalDataDue(1000)).filter((row) => row.result !== null);
    const stepId = (await pool.query<{ id: string }>(`SELECT id FROM conductor_run_steps WHERE run_id = $1`, [runId])).rows[0]!.id;
    const read = due.find((row) => row.id === stepId);
    assert.ok(read, 'the 0417 sweep saw the row');
    await sweepAll();
    assert.equal(await runStore.storePersonalDataRemoved(stepId, read.result), false);
    const after = (await pool.query(`SELECT result, personal_data_removed_at FROM conductor_run_steps WHERE id = $1`, [stepId])).rows[0];
    assert.equal(after?.result, null);
    assert.ok(after?.personal_data_removed_at instanceof Date);
  });

  it('drops a batch whose step rows another transaction holds, and takes it later', async () => {
    const v = await newVersion();
    const { runId } = await seedRun(v, { endedDaysAgo: 91, status: 'completed' });
    const holder = await pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(`SELECT 1 FROM conductor_run_steps WHERE run_id = $1 FOR UPDATE`, [runId]);
      const held = await sweepRunContent(retention);
      assert.ok(held.deferred > 0, 'the held batch is reported as deferred');
      assert.equal((await runStore.get(runId))?.contentRemovedAt, null, 'a held run is not waited for');
      await holder.query('ROLLBACK');
    } finally {
      holder.release();
    }
    await sweepAll();
    assert.ok((await runStore.get(runId))?.contentRemovedAt instanceof Date);
  });
});
