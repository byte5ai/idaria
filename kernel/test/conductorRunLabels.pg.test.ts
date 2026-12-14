import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import { Pool } from 'pg';
import { readersOf, type LabelSet } from '@idaria/orchestrator';

import { probePgTest } from './_helpers/pgTestDb.js';

import { runConductorMigrations } from '../src/conductor/migrator.js';
import { ConductorRunStore } from '../src/conductor/runStore.js';
import { ConductorWorkflowStore } from '../src/conductor/workflowStore.js';
import { holdsUnreadable } from '../src/conductor/runDiscretion.js';

// ADR 0438 — the run's label set and each step's addition, as conductor migration
// 0021 stores them: written with the run and with every step row, kept when a step
// writes none, NULL for a run from before the migration, and reached by the user
// purge. Fictional ids only.

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'conductorRunLabels',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const MARK = 'runlabels-pg-test';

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

describe('ConductorRunStore — discretion labels (pg, ADR 0438)', { skip: !pgAvailable }, () => {
  let pool: Pool;
  let runStore: ConductorRunStore;
  let workflowStore: ConductorWorkflowStore;
  // Fresh per file run, so counts are not disturbed by other rows.
  const ANNA = randomUUID();
  const room = (...ids: string[]): LabelSet => ({ labels: [{ kind: 'context', key: 'teams:conv-1', readers: readersOf(ids) }] });
  const SOURCE_ODOO: LabelSet = { labels: [{ kind: 'source', system: 'odoo', restricted: false }] };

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

  async function newRun(labels: LabelSet): Promise<{ runId: string; claimedBy: string }> {
    const slug = `${MARK}-${randomUUID().slice(0, 8)}`;
    const graph = { entryStepId: 's1', steps: [{ id: 's1', kind: 'action', actionId: 'noop' }], transitions: [] };
    const { version } = await workflowStore.createOrPublish({ slug, name: slug, graph: graph as never, enable: true });
    const claimedBy = randomUUID();
    const run = await runStore.create({
      discretionLabels: labels,
      workflowVersionId: version.id,
      entryStepId: 's1',
      context: {},
      triggerKind: 'manual',
      claimedBy,
    });
    return { runId: run.id, claimedBy };
  }

  async function step(runId: string, claimedBy: string, seq: number, extra: { runLabels?: LabelSet; stepLabels?: LabelSet } = {}) {
    await runStore.recordStepAndAdvance({
      runId, seq, stepId: `s${seq}`, actor: { kind: 'action', ref: 'noop' },
      postconditionOutcome: 'n/a', transitionTaken: null, nextStepId: 's1', context: {}, status: 'running', claimedBy,
      ...extra,
    });
  }

  async function stepLabels(runId: string): Promise<unknown[]> {
    const r = await pool.query<{ discretion_labels: unknown }>(
      'SELECT discretion_labels FROM conductor_run_steps WHERE run_id = $1 ORDER BY seq', [runId],
    );
    return r.rows.map((row) => row.discretion_labels);
  }

  it('stores the start set; an empty set is not NULL', async () => {
    const empty = await newRun({ labels: [] });
    assert.deepEqual((await runStore.get(empty.runId))?.discretionLabels, { labels: [] });
    const r = await pool.query('SELECT discretion_labels FROM conductor_runs WHERE id = $1', [empty.runId]);
    assert.deepEqual(r.rows[0].discretion_labels, []);
    const labelled = await newRun(room(ANNA));
    assert.deepEqual((await runStore.get(labelled.runId))?.discretionLabels, room(ANNA));
  });

  it('writes the run set and the step addition with the step row; a step without labels keeps both', async () => {
    const { runId, claimedBy } = await newRun({ labels: [] });
    await step(runId, claimedBy, 1, { runLabels: SOURCE_ODOO, stepLabels: SOURCE_ODOO });
    assert.deepEqual((await runStore.get(runId))?.discretionLabels, SOURCE_ODOO);
    // COALESCE: no runLabels on this write leaves the column as it is.
    await step(runId, claimedBy, 2);
    assert.deepEqual((await runStore.get(runId))?.discretionLabels, SOURCE_ODOO);
    // An empty step addition is stored as NULL.
    await step(runId, claimedBy, 3, { runLabels: SOURCE_ODOO, stepLabels: { labels: [] } });
    assert.deepEqual(await stepLabels(runId), [[{ kind: 'source', system: 'odoo', restricted: false }], null, null]);
  });

  it('keeps a legacy run (NULL) NULL when its steps write no labels', async () => {
    const { runId, claimedBy } = await newRun({ labels: [] });
    await pool.query('UPDATE conductor_runs SET discretion_labels = NULL WHERE id = $1', [runId]);
    assert.equal((await runStore.get(runId))?.discretionLabels, null);
    await step(runId, claimedBy, 1);
    assert.equal((await runStore.get(runId))?.discretionLabels, null);
    assert.deepEqual(await stepLabels(runId), [null]);
  });

  it('reads a damaged stored set as unreadable (fail closed)', async () => {
    const { runId } = await newRun({ labels: [] });
    await pool.query(`UPDATE conductor_runs SET discretion_labels = '{"oops":1}'::jsonb WHERE id = $1`, [runId]);
    const read = (await runStore.get(runId))?.discretionLabels;
    assert.ok(read && holdsUnreadable(read));
  });

  it('a completed step with a recorded cause leaves no run-level error', async () => {
    const { runId, claimedBy } = await newRun({ labels: [] });
    await runStore.recordStepAndAdvance({
      runId, seq: 1, stepId: 'say', actor: { kind: 'agent', ref: 'belegbert' },
      postconditionOutcome: 'n/a', transitionTaken: null, nextStepId: null, context: {}, status: 'completed', claimedBy,
      error: { code: 'discretion_refused', message: 'withheld', detail: { egress: 'people' } },
    });
    const run = await runStore.get(runId);
    assert.equal(run?.status, 'completed');
    assert.equal(run?.errorCode, null);
    const s = await pool.query('SELECT error_code FROM conductor_run_steps WHERE run_id = $1', [runId]);
    assert.equal(s.rows[0].error_code, 'discretion_refused');
  });

  it('counts and removes a reader from run and step label sets, keeping the others', async () => {
    // Own readers: rows of the other tests must not count here.
    const ANNA = randomUUID();
    const BEN = randomUUID();
    const both = room(ANNA, BEN);
    const { runId, claimedBy } = await newRun(both);
    const grown = { labels: [...both.labels, ...SOURCE_ODOO.labels] };
    await step(runId, claimedBy, 1, { runLabels: grown, stepLabels: grown });
    const other = await newRun(room(BEN));

    assert.equal(await runStore.countLabelReaderRows(ANNA), 2, 'the run row and its step row');
    assert.equal(await runStore.countLabelReaderRows(BEN), 3);

    assert.equal(await runStore.removeLabelReader(ANNA), 2);
    assert.equal(await runStore.countLabelReaderRows(ANNA), 0);
    assert.equal(await runStore.countLabelReaderRows(BEN), 3, 'other readers stay');

    const run = await runStore.get(runId);
    assert.deepEqual(run?.discretionLabels, { labels: [...room(BEN).labels, ...SOURCE_ODOO.labels] });
    const [stored] = await stepLabels(runId);
    assert.deepEqual(stored, [
      { kind: 'context', key: 'teams:conv-1', readers: { kind: 'set', ids: [BEN] } },
      { kind: 'source', system: 'odoo', restricted: false },
    ]);
    assert.deepEqual((await runStore.get(other.runId))?.discretionLabels, room(BEN), 'untouched');

    // The last reader removed: an empty list means nobody may read it.
    assert.equal(await runStore.removeLabelReader(BEN), 3);
    assert.deepEqual((await runStore.get(other.runId))?.discretionLabels, room());
    assert.equal(await runStore.removeLabelReader(BEN), 0, 'idempotent');
  });

  it('leaves NULL and non-array sets alone in the purge', async () => {
    const ANNA = randomUUID();
    const { runId } = await newRun(room(ANNA));
    await pool.query(`UPDATE conductor_runs SET discretion_labels = NULL WHERE id = $1`, [runId]);
    const damaged = await newRun({ labels: [] });
    await pool.query(`UPDATE conductor_runs SET discretion_labels = '{"x":1}'::jsonb WHERE id = $1`, [damaged.runId]);
    assert.equal(await runStore.countLabelReaderRows(ANNA), 0);
    assert.equal(await runStore.removeLabelReader(ANNA), 0);
    assert.equal((await runStore.get(runId))?.discretionLabels, null);
  });
  it('a step joins the STORED set: a purge while the step ran is not overwritten (FOR UPDATE)', async () => {
    const ANNA = randomUUID();
    const BEN = randomUUID();
    const { runId, claimedBy } = await newRun(room(ANNA, BEN));
    // The drive still holds Anna and Ben in memory; the purge removes Anna meanwhile.
    const driveCopy = { labels: [...room(ANNA, BEN).labels, ...SOURCE_ODOO.labels] };
    assert.equal(await runStore.removeLabelReader(ANNA), 1);
    await step(runId, claimedBy, 1, { runLabels: driveCopy, stepLabels: SOURCE_ODOO });
    assert.deepEqual((await runStore.get(runId))?.discretionLabels, { labels: [...room(BEN).labels, ...SOURCE_ODOO.labels] });
    assert.equal(await runStore.countLabelReaderRows(ANNA), 0, 'Anna does not come back');
    // A write with runLabels but no step addition keeps the stored set as it is.
    await step(runId, claimedBy, 2, { runLabels: driveCopy });
    assert.deepEqual((await runStore.get(runId))?.discretionLabels, { labels: [...room(BEN).labels, ...SOURCE_ODOO.labels] });
  });

  it('a step that read a person before their purge does not write them back (purge marker)', async () => {
    const ANNA = randomUUID();
    const BEN = randomUUID();
    const { runId, claimedBy } = await newRun(room(BEN));
    assert.equal(await runStore.removeLabelReader(ANNA), 0);
    // The marker keeps only the hash of the id.
    const marker = await pool.query('SELECT user_hash FROM conductor_label_reader_purges');
    assert.ok(!JSON.stringify(marker.rows).includes(ANNA));
    // The step read Anna's room and Anna's own context before the purge.
    const stale: LabelSet = {
      labels: [
        { kind: 'context', key: 'teams:conv-2', readers: readersOf([ANNA, BEN]) },
        { kind: 'context', key: `owner:${ANNA}`, readers: readersOf([ANNA]) },
      ],
    };
    await step(runId, claimedBy, 1, { runLabels: { labels: [...room(BEN).labels, ...stale.labels] }, stepLabels: stale });
    const runRow = await pool.query('SELECT discretion_labels FROM conductor_runs WHERE id = $1', [runId]);
    const stepRow = await pool.query('SELECT discretion_labels FROM conductor_run_steps WHERE run_id = $1', [runId]);
    assert.ok(!JSON.stringify(runRow.rows[0].discretion_labels).includes(ANNA), 'not in the run set');
    assert.ok(!JSON.stringify(stepRow.rows[0].discretion_labels).includes(ANNA), 'not in the step addition');
    const read = await runStore.get(runId);
    assert.ok(read?.discretionLabels && holdsUnreadable(read.discretionLabels), 'the own context reads as unreadable');
  });

  it("the person's own context (owner:<id>) becomes unreadable and the refusal detail names owner:removed", async () => {
    const PIA = randomUUID();
    const OTHER = randomUUID();
    const own: LabelSet = { labels: [{ kind: 'context', key: `owner:${PIA}`, readers: readersOf([PIA]) }] };
    const otherOwn: LabelSet = { labels: [{ kind: 'context', key: `owner:${OTHER}`, readers: readersOf([OTHER]) }] };
    const { runId, claimedBy } = await newRun({ labels: [...own.labels, ...SOURCE_ODOO.labels] });
    const untouched = await newRun(otherOwn);
    await runStore.recordStepAndAdvance({
      runId, seq: 1, stepId: 'say', actor: { kind: 'agent', ref: 'belegbert' },
      postconditionOutcome: 'n/a', transitionTaken: null, nextStepId: 's1', context: {}, status: 'running', claimedBy,
      error: { code: 'discretion_refused', message: 'withheld', detail: { egress: 'people', violations: [`context:owner:${PIA}:readers_not_covered`] } },
    });
    // The run row (owner label + reader), the step's error detail.
    assert.equal(await runStore.countLabelReaderRows(PIA), 2);

    assert.equal(await runStore.removeLabelReader(PIA), 2);
    const read = (await runStore.get(runId))?.discretionLabels;
    assert.ok(read && holdsUnreadable(read), 'the own context label is now nobody-may-read');
    const raw = await pool.query('SELECT discretion_labels FROM conductor_runs WHERE id = $1', [runId]);
    assert.ok(!JSON.stringify(raw.rows[0].discretion_labels).includes(PIA), 'the id is gone from the stored set');
    const detail = await pool.query('SELECT error_detail FROM conductor_run_steps WHERE run_id = $1', [runId]);
    assert.deepEqual(detail.rows[0].error_detail.violations, ['context:owner:removed:readers_not_covered']);
    assert.equal(await runStore.countLabelReaderRows(PIA), 0);
    assert.deepEqual((await runStore.get(untouched.runId))?.discretionLabels, otherOwn);
  });

  it('a completed final write clears a run-level cause an earlier write left', async () => {
    const { runId, claimedBy } = await newRun({ labels: [] });
    await pool.query(`UPDATE conductor_runs SET error_code = 'effect_threw', error_message = 'old' WHERE id = $1`, [runId]);
    await runStore.recordStepAndAdvance({
      runId, seq: 1, stepId: 's1', actor: { kind: 'action', ref: 'noop' },
      postconditionOutcome: 'n/a', transitionTaken: null, nextStepId: null, context: {}, status: 'completed', claimedBy,
    });
    const run = await runStore.get(runId);
    assert.equal(run?.errorCode, null);
    assert.equal(run?.errorMessage, null);
  });
  it('a purge committing while the step write waits on the row lock is kept (concurrent)', async () => {
    const ANNA = randomUUID();
    const BEN = randomUUID();
    const { runId, claimedBy } = await newRun(room(ANNA, BEN));
    const purger = await pool.connect();
    try {
      await purger.query('BEGIN');
      await purger.query('SELECT 1 FROM conductor_runs WHERE id = $1 FOR UPDATE', [runId]);
      // The step write starts while the purge holds the row; it must wait for it.
      const write = step(runId, claimedBy, 1, { runLabels: room(ANNA, BEN), stepLabels: SOURCE_ODOO });
      await new Promise((r) => setTimeout(r, 150));
      await purger.query(
        `UPDATE conductor_runs SET discretion_labels = $2::jsonb WHERE id = $1`,
        [runId, JSON.stringify([{ kind: 'context', key: 'teams:conv-1', readers: { kind: 'set', ids: [BEN] } }])],
      );
      await purger.query('COMMIT');
      await write;
    } finally {
      purger.release();
    }
    assert.deepEqual((await runStore.get(runId))?.discretionLabels, { labels: [...room(BEN).labels, ...SOURCE_ODOO.labels] });
  });
});
