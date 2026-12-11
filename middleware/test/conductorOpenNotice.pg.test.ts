import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';

import { Pool } from 'pg';

import { probePgTest } from './_helpers/pgTestDb.js';

import { runConductorMigrations } from '../src/conductor/migrator.js';
import { ConductorAwaitStore } from '../src/conductor/awaitStore.js';
import { ConductorRunStore } from '../src/conductor/runStore.js';
import { ConductorWorkflowStore } from '../src/conductor/workflowStore.js';

// #2569 (ADR 0422) — the SQL behind the open notice: which rows owe it, the
// claim that lets exactly one caller send it, and migration 0019, whose backfill
// must only ever run together with the column it fills.

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'conductorOpenNotice',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const MARK = 'open-notice-pg-test';
const MIGRATION_0019 = join(
  dirname(fileURLToPath(import.meta.url)),
  '../src/conductor/migrations/0019_await_open_notice.sql',
);

/** See conductorWebhookSubscriptionStore.pg.test.ts — the first concurrent apply
 *  against a fresh database can lose a 23505 race on the migration ledger. */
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

describe('ConductorAwaitStore — open notice (pg, #2569)', { skip: !pgAvailable }, () => {
  let pool: Pool;
  let awaitStore: ConductorAwaitStore;
  let runStore: ConductorRunStore;
  let workflowStore: ConductorWorkflowStore;

  before(async () => {
    pool = new Pool({ connectionString: PG_URL });
    await migrateWithRetry(pool);
    awaitStore = new ConductorAwaitStore(pool);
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

  async function newRun(): Promise<string> {
    const slug = `${MARK}-${randomUUID().slice(0, 8)}`;
    const graph = { entryStepId: 's1', steps: [{ id: 's1', kind: 'action', actionId: 'noop' }], transitions: [] };
    const { version } = await workflowStore.createOrPublish({ slug, name: slug, graph: graph as never, enable: true });
    const run = await runStore.create({
      discretionLabels: { labels: [] },
      workflowVersionId: version.id,
      entryStepId: 's1',
      context: {},
      triggerKind: 'manual',
      claimedBy: randomUUID(),
    });
    return run.id;
  }

  async function openAwait(
    runId: string,
    opts: { notifyOnOpen: boolean; principalKind?: 'group' | 'timer'; deadlineAt?: Date | null; reminderIntervalMs?: number },
  ) {
    return awaitStore.create({
      runId,
      stepId: `s-${randomUUID().slice(0, 6)}`,
      principalKind: opts.principalKind ?? 'group',
      principalRef: opts.principalKind === 'timer' ? 'timer' : 'group-approvers',
      channelType: opts.principalKind === 'timer' ? 'timer' : 'teams',
      message: 'approve?',
      quorum: 'any',
      reminderIntervalMs: opts.reminderIntervalMs ?? null,
      deadlineAt: opts.deadlineAt ?? null,
      fallbackTransitionId: null,
      notifyOnOpen: opts.notifyOnOpen,
    });
  }

  const dueIds = async (): Promise<string[]> =>
    (await awaitStore.listOpenNoticesDue(new Date())).map((a) => a.id);

  it('lists an await that owes the notice, and only one claim wins', async () => {
    const aw = await openAwait(await newRun(), { notifyOnOpen: true });
    assert.equal(aw.notifiedAt, null);
    assert.ok((await dueIds()).includes(aw.id));

    const now = new Date();
    assert.equal(await awaitStore.claimOpenNotice(aw.id, now), true);
    assert.equal(await awaitStore.claimOpenNotice(aw.id, now), false);
    assert.ok(!(await dueIds()).includes(aw.id));
    assert.ok((await awaitStore.get(aw.id))?.notifiedAt instanceof Date);
  });

  it('never lists an opted-out step or a timer', async () => {
    const runId = await newRun();
    const quiet = await openAwait(runId, { notifyOnOpen: false });
    const timer = await openAwait(runId, { notifyOnOpen: false, principalKind: 'timer', deadlineAt: new Date(Date.now() + 60_000) });
    assert.ok(quiet.notifiedAt instanceof Date);
    const due = await dueIds();
    assert.ok(!due.includes(quiet.id));
    assert.ok(!due.includes(timer.id));
  });

  it('leaves an await whose deadline has passed to the deadline path', async () => {
    const aw = await openAwait(await newRun(), { notifyOnOpen: true, deadlineAt: new Date(Date.now() - 1_000) });
    assert.ok(!(await dueIds()).includes(aw.id));
  });

  it('a closed await cannot be claimed', async () => {
    const aw = await openAwait(await newRun(), { notifyOnOpen: true });
    await pool.query(`UPDATE conductor_awaits SET status = 'resolved', resolved_at = now() WHERE id = $1`, [aw.id]);
    assert.equal(await awaitStore.claimOpenNotice(aw.id, new Date()), false);
  });

  it('the first reminder counts from the open notice, never in the same tick', async () => {
    // A worker that was down longer than the interval: the await opened 5 minutes ago with a
    // 1-minute interval. The notice goes out now; the reminder must wait one interval after it.
    const aw = await openAwait(await newRun(), { notifyOnOpen: true, reminderIntervalMs: 60_000 });
    await pool.query(`UPDATE conductor_awaits SET created_at = now() - interval '5 minutes' WHERE id = $1`, [aw.id]);
    const now = new Date();
    assert.equal(await awaitStore.claimOpenNotice(aw.id, now), true);

    assert.ok(!(await awaitStore.listRemindersDue(now)).some((a) => a.id === aw.id));
    assert.equal(await awaitStore.claimReminderDue(aw.id, now), false);
    const later = new Date(now.getTime() + 61_000);
    assert.ok((await awaitStore.listRemindersDue(later)).some((a) => a.id === aw.id));
    assert.equal(await awaitStore.claimReminderDue(aw.id, later), true);
  });

  it('an await that was already reminded gets no late open notice', async () => {
    // Written by an older image (rollback after 0019): notified_at NULL, but a reminder went out.
    const aw = await openAwait(await newRun(), { notifyOnOpen: true, reminderIntervalMs: 60_000 });
    await pool.query(`UPDATE conductor_awaits SET last_reminder_at = now() WHERE id = $1`, [aw.id]);
    assert.ok(!(await dueIds()).includes(aw.id));
    assert.equal(await awaitStore.claimOpenNotice(aw.id, new Date()), false);
  });

  it('migration 0019 marks the awaits that were already open as notified (no wave on deploy)', async () => {
    const aw = await openAwait(await newRun(), { notifyOnOpen: true });
    // Replay the migration against the pre-0019 shape inside a transaction that is rolled
    // back: DDL is transactional in Postgres, so the shared test schema is left untouched.
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('ALTER TABLE conductor_awaits DROP COLUMN notified_at');
      await client.query(readFileSync(MIGRATION_0019, 'utf8'));
      const r = await client.query<{ notified_at: Date | null; created_at: Date }>(
        'SELECT notified_at, created_at FROM conductor_awaits WHERE id = $1',
        [aw.id],
      );
      assert.deepEqual(r.rows[0]?.notified_at, r.rows[0]?.created_at);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    assert.equal((await awaitStore.get(aw.id))?.notifiedAt, null);
  });

  it('migration 0019 run again does not mark a pending await as notified', async () => {
    const aw = await openAwait(await newRun(), { notifyOnOpen: true });
    await pool.query(readFileSync(MIGRATION_0019, 'utf8'));
    assert.equal((await awaitStore.get(aw.id))?.notifiedAt, null);
  });
});
