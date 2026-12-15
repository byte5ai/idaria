import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import { Pool } from 'pg';

import { probePgTest } from './_helpers/pgTestDb.js';

import { runConductorMigrations } from '../src/conductor/migrator.js';
import { ConductorGroupStore } from '../src/conductor/groupStore.js';
import { ConductorRunStore } from '../src/conductor/runStore.js';
import { ConductorAwaitStore } from '../src/conductor/awaitStore.js';
import { ConductorWorkflowStore } from '../src/conductor/workflowStore.js';
import { AwaitNotPendingError, AwaitRunNotParkedError, ConductorRunExecutor } from '../src/conductor/runExecutor.js';
import { ConductorWebhookEndpointStore } from '../src/conductor/webhookEndpointStore.js';
import { ConductorWebhookSubscriptionStore } from '../src/conductor/webhookSubscriptionStore.js';
import { InMemorySecretVault } from '../src/secrets/vault.js';
import { transactionRunner, withTransaction } from '../src/platform/transaction.js';

// ADR 0482 — the Conductor's admin steps against a real Postgres: a store that
// opens its own transaction joins the step's when handed one, a rolled-back step
// leaves no row and fires no listener, and the vault is ordered so a failed step
// leaves no secret nobody was shown.

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'conductorAdminTransaction',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const MARK = 'admintx-pg-test';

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

const boom = (): never => {
  throw new Error('audit write failed');
};

describe('Conductor admin steps commit together (pg, ADR 0482)', { skip: !pgAvailable }, () => {
  let pool: Pool;
  let vault: InMemorySecretVault;

  before(async () => {
    pool = new Pool({ connectionString: PG_URL });
    await migrateWithRetry(pool);
    vault = new InMemorySecretVault();
  });

  after(async () => {
    await pool.query(`DELETE FROM conductor_groups WHERE key LIKE $1`, [`${MARK}%`]);
    await pool.query(`DELETE FROM conductor_webhook_endpoints WHERE created_by = $1`, [MARK]);
    await pool.query(`DELETE FROM conductor_webhook_subscriptions WHERE created_by = $1`, [MARK]);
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

  it('a group member change joins the step: rolled back with it, listeners only after the commit', async () => {
    const groups = new ConductorGroupStore(pool);
    let changes = 0;
    groups.onChange(() => {
      changes += 1;
    });
    const key = `${MARK}-${randomUUID().slice(0, 8)}`;
    await groups.createGroup({ key, label: 'G' });
    changes = 0;

    await assert.rejects(
      withTransaction(pool, async (tx) => {
        await groups.addMember(key, 'alice', tx);
        assert.deepEqual(await groups.resolve(key, tx), ['alice'], 'visible inside the step');
        boom();
      }),
      /audit write failed/,
    );
    assert.deepEqual(await groups.resolve(key), []);
    assert.equal(changes, 0, 'a rolled-back step fires no listener');

    await withTransaction(pool, async (tx) => {
      await groups.addMember(key, 'alice', tx);
      assert.equal(changes, 0, 'not before the commit');
    });
    assert.deepEqual(await groups.resolve(key), ['alice']);
    assert.equal(changes, 1);

    await assert.rejects(
      withTransaction(pool, async (tx) => {
        await groups.removeMember(key, 'alice', tx);
        boom();
      }),
    );
    assert.deepEqual(await groups.resolve(key), ['alice']);
  });

  it('a step that waited for the group lock judges membership by the time after the lock', async () => {
    const groups = new ConductorGroupStore(pool);
    const key = `${MARK}-${randomUUID().slice(0, 8)}`;
    await groups.createGroup({ key, label: 'G' });
    await groups.addMember(key, 'alice');
    await groups.addMember(key, 'bob');

    // The step starts first; a later request removes alice and commits before the
    // step reaches the group. Her assignment ends after the step's transaction began.
    await withTransaction(pool, async (tx) => {
      await tx.db.query('SELECT now()');
      await groups.removeMember(key, 'alice');
      await groups.removeMember(key, 'bob', tx);
      assert.deepEqual(await groups.resolve(key, tx), [], 'alice is gone for the step too');
    });
    assert.deepEqual(await groups.resolve(key), []);

    // The same order with a re-add: the closed assignment is not taken for an open one.
    await groups.addMember(key, 'carol');
    await withTransaction(pool, async (tx) => {
      await tx.db.query('SELECT now()');
      await groups.removeMember(key, 'carol');
      await groups.addMember(key, 'carol', tx);
      assert.deepEqual(await groups.resolve(key, tx), ['carol']);
    });
    assert.deepEqual(await groups.resolve(key), ['carol']);
    const { rows } = await pool.query<{ ordered: boolean }>(
      `SELECT bool_and(valid_to IS NULL OR valid_from <= valid_to) AS ordered
         FROM conductor_group_members WHERE group_key = $1`,
      [key],
    );
    assert.equal(rows[0]?.ordered, true);
    const reopened = await pool.query<{ later: boolean }>(
      `SELECT (SELECT valid_from FROM conductor_group_members WHERE group_key = $1 AND member_id = 'carol' AND valid_to IS NULL)
              >= (SELECT max(valid_to) FROM conductor_group_members WHERE group_key = $1 AND member_id = 'carol') AS later`,
      [key],
    );
    assert.equal(reopened.rows[0]?.later, true, 'the new assignment starts after the closed one ended');
  });

  it('an endpoint create whose step fails leaves neither a row nor a secret', async () => {
    const store = new ConductorWebhookEndpointStore(pool, vault);
    let minted: string | undefined;
    await assert.rejects(
      store.create({ eventId: 'orders.created', createdBy: MARK }, (insertRow) =>
        withTransaction(pool, async (tx) => {
          const endpoint = await insertRow(tx);
          minted = endpoint.endpointId;
          return boom();
        }),
      ),
      /audit write failed/,
    );
    assert.ok(minted);
    assert.equal(await store.get(minted), null);
    assert.equal(await store.getSecret(minted), undefined);
  });

  it('a subscription create whose step fails leaves neither a row nor a secret', async () => {
    const store = new ConductorWebhookSubscriptionStore(pool, vault);
    let minted: string | undefined;
    await assert.rejects(
      store.create({ url: 'https://example.com/hook', event: 'run.completed', createdBy: MARK }, (insertRow) =>
        withTransaction(pool, async (tx) => {
          minted = (await insertRow(tx)).id;
          return boom();
        }),
      ),
    );
    assert.ok(minted);
    assert.equal(await store.get(minted), null);
    assert.equal(await store.getSecret(minted), undefined);
  });

  it('a rotation whose audit write fails keeps the current secret and the deadline', async () => {
    const store = new ConductorWebhookEndpointStore(pool, vault);
    const { endpoint, secret } = await store.create({ eventId: 'orders.created', createdBy: MARK });
    for (const graceMs of [3_600_000, 0]) {
      await assert.rejects(store.rotateSecret(endpoint.endpointId, graceMs, async () => boom()));
      assert.equal(await store.getSecret(endpoint.endpointId), secret);
      assert.equal((await store.get(endpoint.endpointId))?.secretPreviousUntil, null);
      assert.deepEqual(await store.getVerificationSecrets(endpoint.endpointId), { current: secret });
    }
    // The audit hook sees the deadline it records, inside the lock.
    let seen: Date | null | undefined;
    const rotated = await store.rotateSecret(endpoint.endpointId, 3_600_000, async (tx, until) => {
      seen = until;
      const r = await tx.db.query<{ n: number }>('SELECT 1 AS n');
      assert.equal(r.rows[0]?.n, 1);
    });
    assert.ok(seen instanceof Date);
    assert.deepEqual(await store.getVerificationSecrets(endpoint.endpointId), { current: rotated, previous: secret });
  });

  it('a rotation whose COMMIT is lost is settled by what the transaction did', async () => {
    /** `pool` whose next COMMIT loses its answer, after the transaction ended as `ending`. */
    function losingCommit(ending: 'COMMIT' | 'ROLLBACK'): Pool {
      let armed = true;
      return {
        query: pool.query.bind(pool),
        connect: async () => {
          const client = await pool.connect();
          return {
            query: async (...args: unknown[]) => {
              if (armed && args[0] === 'COMMIT') {
                armed = false;
                await client.query(ending);
                throw new Error('connection terminated unexpectedly');
              }
              return (client.query as (...a: unknown[]) => Promise<unknown>)(...args);
            },
            release: () => client.release(),
          };
        },
      } as unknown as Pool;
    }
    const plain = new ConductorWebhookEndpointStore(pool, vault);
    const { endpoint, secret } = await plain.create({ eventId: 'orders.created', createdBy: MARK });

    // Rolled back: the sender's secret keeps verifying, with and without a grace.
    for (const graceMs of [3_600_000, 0]) {
      const store = new ConductorWebhookEndpointStore(losingCommit('ROLLBACK'), vault);
      await assert.rejects(store.rotateSecret(endpoint.endpointId, graceMs), /connection terminated/);
      assert.deepEqual(await plain.getVerificationSecrets(endpoint.endpointId), { current: secret });
      assert.equal((await plain.get(endpoint.endpointId))?.secretPreviousUntil, null);
    }

    // Committed: the administrator gets the secret the vault now holds.
    const store = new ConductorWebhookEndpointStore(losingCommit('COMMIT'), vault);
    const rotated = await store.rotateSecret(endpoint.endpointId, 3_600_000);
    assert.deepEqual(await plain.getVerificationSecrets(endpoint.endpointId), { current: rotated, previous: secret });
    assert.ok((await plain.get(endpoint.endpointId))?.secretPreviousUntil instanceof Date);
  });

  it('a delete in a rolled-back step keeps the row; the secrets go only when the caller removes them', async () => {
    const store = new ConductorWebhookEndpointStore(pool, vault);
    const { endpoint, secret } = await store.create({ eventId: 'orders.created', createdBy: MARK });
    await assert.rejects(
      withTransaction(pool, async (tx) => {
        assert.ok(await store.get(endpoint.endpointId, tx));
        await store.delete(endpoint.endpointId, tx);
        boom();
      }),
    );
    assert.ok(await store.get(endpoint.endpointId));
    assert.equal(await store.getSecret(endpoint.endpointId), secret);

    await withTransaction(pool, (tx) => store.delete(endpoint.endpointId, tx));
    assert.equal(await store.get(endpoint.endpointId), null);
    assert.equal(await store.getSecret(endpoint.endpointId), secret, 'the vault is no part of the step');
    await store.deleteSecrets(endpoint.endpointId);
    assert.equal(await store.getSecret(endpoint.endpointId), undefined);
  });

  describe('cancel of a waiting run', () => {
    async function waitingRun(): Promise<{ runId: string; workflowStore: ConductorWorkflowStore }> {
      const workflowStore = new ConductorWorkflowStore(pool);
      const runStore = new ConductorRunStore(pool);
      const slug = `${MARK}-${randomUUID().slice(0, 8)}`;
      const graph = { entryStepId: 's1', steps: [{ id: 's1', kind: 'action', actionId: 'noop' }], transitions: [] };
      const { version } = await workflowStore.createOrPublish({ slug, name: slug, graph: graph as never, enable: true });
      const claimedBy = randomUUID();
      const run = await runStore.create({
        discretionLabels: { labels: [] },
        workflowVersionId: version.id,
        entryStepId: 's1',
        context: {},
        triggerKind: 'manual',
        claimedBy,
      });
      await runStore.park(run.id, 's1', {}, claimedBy);
      return { runId: run.id, workflowStore };
    }

    function executor(runStore: ConductorRunStore, workflowStore: ConductorWorkflowStore, ended: string[]): ConductorRunExecutor {
      return new ConductorRunExecutor({
        transaction: transactionRunner(pool),
        workflowStore,
        runStore,
        awaitStore: new ConductorAwaitStore(pool),
        effects: {} as never,
        resolveGroupMembers: async () => ({ members: [], partial: false, bySource: [] }),
        notifyRunEnded: (run) => ended.push(run.status),
      });
    }

    it('a failing step record rolls back the flag and fires no run-ended', async () => {
      const { runId, workflowStore } = await waitingRun();
      class FailingRunStore extends ConductorRunStore {
        override async recordStepAndAdvance(...args: Parameters<ConductorRunStore['recordStepAndAdvance']>): Promise<void> {
          await super.recordStepAndAdvance(...args);
          boom();
        }
      }
      const ended: string[] = [];
      await assert.rejects(executor(new FailingRunStore(pool), workflowStore, ended).cancelRun(runId, 'op-1'), /audit write failed/);
      const run = await new ConductorRunStore(pool).get(runId);
      assert.equal(run?.status, 'waiting');
      assert.equal(run?.cancelRequestedBy ?? null, null);
      assert.deepEqual(await new ConductorRunStore(pool).stepsForRun(runId), []);
      assert.deepEqual(ended, []);
    });

    /** A gate a store method waits at, so a test can hold one step open inside its transaction. */
    function gate(): { reached: Promise<void>; arrive: () => void; open: () => void; opened: Promise<void> } {
      let arrive!: () => void;
      let open!: () => void;
      const reached = new Promise<void>((r) => { arrive = r; });
      const opened = new Promise<void>((r) => { open = r; });
      return { reached, arrive, open, opened };
    }

    /** An open await whose deadline lies ahead, so no await worker on the same database expires it. */
    async function openAwait(runId: string): Promise<string> {
      const aw = await new ConductorAwaitStore(pool).create({
        runId, stepId: 's1', principalKind: 'user', principalRef: 'alice', channelType: 'teams', message: 'm',
        quorum: 'any', reminderIntervalMs: null, deadlineAt: new Date(Date.now() + 3_600_000),
        fallbackTransitionId: null, notifyOnOpen: false,
      });
      return aw.id;
    }

    const awaitStatus = async (awaitId: string): Promise<string | undefined> =>
      (await pool.query<{ status: string }>('SELECT status FROM conductor_awaits WHERE id = $1', [awaitId])).rows[0]?.status;

    const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

    it('a cancel that holds the run wins over an expiry: the expiry writes nothing', async () => {
      const { runId, workflowStore } = await waitingRun();
      const awaitId = await openAwait(runId);
      const held = gate();
      // The cancel stops inside its step, after it flagged (and so locked) the run.
      class HeldCancelStore extends ConductorRunStore {
        override async acquireLease(...args: Parameters<ConductorRunStore['acquireLease']>): Promise<void> {
          held.arrive();
          await held.opened;
          await super.acquireLease(...args);
        }
      }
      const ended: string[] = [];
      const cancel = executor(new HeldCancelStore(pool), workflowStore, ended).cancelRun(runId, 'op-1');
      // A cancel that fails before the gate surfaces its error here instead of hanging the test.
      await Promise.race([held.reached, cancel]);
      const expiry = executor(new ConductorRunStore(pool), workflowStore, ended).expireAwait(awaitId);
      // No query of the test itself while the cancel is held: it could queue behind
      // another session's table lock that in turn waits for the held transaction.
      await pause(200);
      held.open();
      assert.equal((await cancel).status, 'cancelled');
      await expiry;

      const store = new ConductorRunStore(pool);
      assert.equal((await store.get(runId))?.status, 'cancelled');
      assert.equal(await awaitStatus(awaitId), 'cancelled');
      const steps = await store.stepsForRun(runId);
      assert.deepEqual(steps.map((s) => (s.actor as { kind?: string } | null)?.kind), ['admin_cancel']);
      assert.deepEqual(ended, ['cancelled']);
    });

    it('an expiry that holds the run wins over a cancel: the cancel finds the run ended', async () => {
      const { runId, workflowStore } = await waitingRun();
      const awaitId = await openAwait(runId);
      const held = gate();
      // The expiry stops inside its step, right before its step row.
      class HeldExpiryStore extends ConductorRunStore {
        override async recordStepAndAdvance(...args: Parameters<ConductorRunStore['recordStepAndAdvance']>): Promise<void> {
          held.arrive();
          await held.opened;
          await super.recordStepAndAdvance(...args);
        }
      }
      const ended: string[] = [];
      const expiry = executor(new HeldExpiryStore(pool), workflowStore, ended).expireAwait(awaitId);
      await Promise.race([held.reached, expiry]);
      const cancel = executor(new ConductorRunStore(pool), workflowStore, ended).cancelRun(runId, 'op-1');
      const cancelled = assert.rejects(cancel, /already failed/);
      await pause(200);
      held.open();
      await expiry;
      await cancelled;

      const store = new ConductorRunStore(pool);
      const run = await store.get(runId);
      assert.equal(run?.status, 'failed');
      assert.equal(run?.cancelRequestedBy ?? null, null);
      assert.equal(await awaitStatus(awaitId), 'timed_out');
      assert.equal((await store.stepsForRun(runId)).length, 1);
      assert.deepEqual(ended, ['failed']);
    });

    it('an expiry whose step record fails leaves the await open for the next tick', async () => {
      const { runId, workflowStore } = await waitingRun();
      const awaitId = await openAwait(runId);
      class FailingRunStore extends ConductorRunStore {
        override async recordStepAndAdvance(...args: Parameters<ConductorRunStore['recordStepAndAdvance']>): Promise<void> {
          await super.recordStepAndAdvance(...args);
          boom();
        }
      }
      const ended: string[] = [];
      await assert.rejects(executor(new FailingRunStore(pool), workflowStore, ended).expireAwait(awaitId), /audit write failed/);
      assert.equal(await awaitStatus(awaitId), 'waiting');
      assert.equal((await new ConductorRunStore(pool).get(runId))?.status, 'waiting');
      assert.deepEqual(ended, []);

      await executor(new ConductorRunStore(pool), workflowStore, ended).expireAwait(awaitId);
      assert.equal(await awaitStatus(awaitId), 'timed_out');
      assert.deepEqual(ended, ['failed']);
    });

    it('a cancel that lands while the driver parks is one step: a failed step record keeps the await open', async () => {
      const workflowStore = new ConductorWorkflowStore(pool);
      const slug = `${MARK}-${randomUUID().slice(0, 8)}`;
      const graph = {
        entryStepId: 't1',
        steps: [
          { id: 't1', kind: 'timer', timer: { duration: 'PT1H' }, fallbackTransitionId: 'tr1' },
          { id: 's2', kind: 'action', actionId: 'noop' },
        ],
        transitions: [{ id: 'tr1', source: 't1', target: 's2' }],
      };
      await workflowStore.createOrPublish({ slug, name: slug, graph: graph as never, enable: true });

      // The cancel arrives after the driver's last flag check and before its park returns.
      class CancelAtParkStore extends ConductorRunStore {
        failCancelStep = true;
        override async park(...args: Parameters<ConductorRunStore['park']>): Promise<void> {
          await super.park(...args);
          await pool.query(
            `UPDATE conductor_runs SET cancel_requested_by = 'op-1', cancel_requested_at = now() WHERE id = $1`,
            [args[0]],
          );
        }
        override async recordStepAndAdvance(...args: Parameters<ConductorRunStore['recordStepAndAdvance']>): Promise<void> {
          await super.recordStepAndAdvance(...args);
          if (this.failCancelStep && args[0].status === 'cancelled') boom();
        }
      }
      const runStore = new CancelAtParkStore(pool);
      const ended: string[] = [];
      const exec = executor(runStore, workflowStore, ended);
      await assert.rejects(exec.startRun({ slug, payload: {}, awaitCompletion: true }), /audit write failed/);
      const { rows } = await pool.query<{ id: string; status: string; await_status: string }>(
        `SELECT r.id, r.status, a.status AS await_status
           FROM conductor_runs r
           JOIN conductor_workflow_versions v ON v.id = r.workflow_version_id
           JOIN conductor_workflows w ON w.id = v.workflow_id
           JOIN conductor_awaits a ON a.run_id = r.id
          WHERE w.slug = $1`,
        [slug],
      );
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.status, 'waiting');
      assert.equal(rows[0]?.await_status, 'waiting', 'the await closes only with the step record');
      assert.deepEqual(ended, []);

      // The acknowledged cancel is completed by the recovery, in one piece and once.
      await exec.recoverPendingCancels();
      assert.equal((await runStore.get(rows[0]!.id))?.status, 'waiting', 'a failed recovery changes nothing');
      runStore.failCancelStep = false;
      await exec.recoverPendingCancels();
      await exec.recoverPendingCancels();
      assert.equal((await runStore.get(rows[0]!.id))?.status, 'cancelled');
      assert.equal(await awaitStatus((await pool.query<{ id: string }>('SELECT id FROM conductor_awaits WHERE run_id = $1', [rows[0]!.id])).rows[0]!.id), 'cancelled');
      const steps = await runStore.stepsForRun(rows[0]!.id);
      assert.deepEqual(steps.map((s) => (s.actor as { kind?: string; requestedBy?: string } | null)?.requestedBy), ['op-1']);
      assert.deepEqual(ended, ['cancelled']);
    });

    it('an expiry that reaches the run before the driver parked it waits, then checkpoints the parked context', async () => {
      const workflowStore = new ConductorWorkflowStore(pool);
      const slug = `${MARK}-${randomUUID().slice(0, 8)}`;
      const graph = { entryStepId: 's1', steps: [{ id: 's1', kind: 'action', actionId: 'noop' }], transitions: [] };
      const { version } = await workflowStore.createOrPublish({ slug, name: slug, graph: graph as never, enable: true });
      const claimedBy = randomUUID();
      const plain = new ConductorRunStore(pool);
      const run = await plain.create({
        discretionLabels: { labels: [] }, workflowVersionId: version.id, entryStepId: 's1', context: {},
        triggerKind: 'manual', claimedBy,
      });
      const awaitId = await openAwait(run.id);
      const ended: string[] = [];

      // The await is open, the run not parked yet.
      await executor(plain, workflowStore, ended).expireAwait(awaitId);
      assert.equal(await awaitStatus(awaitId), 'waiting');
      assert.deepEqual(await plain.stepsForRun(run.id), []);

      // The driver parks after the expiry started and before it holds the run lock.
      const parked = { stepAttempts: { s1: 1 } };
      class ParkedBeforeLockStore extends ConductorRunStore {
        override async lockForStep(...args: Parameters<ConductorRunStore['lockForStep']>): Promise<void> {
          await super.park(run.id, 's1', parked, claimedBy);
          await super.lockForStep(...args);
        }
      }
      await executor(new ParkedBeforeLockStore(pool), workflowStore, ended).expireAwait(awaitId);
      assert.equal(await awaitStatus(awaitId), 'timed_out');
      const after = await plain.get(run.id);
      assert.equal(after?.status, 'failed');
      assert.deepEqual(after?.context, parked);
      assert.deepEqual(ended, ['failed']);
    });

    const flag = (runId: string): Promise<unknown> =>
      pool.query(`UPDATE conductor_runs SET cancel_requested_by = 'op-1', cancel_requested_at = now() WHERE id = $1`, [runId]);
    const actorKinds = async (runId: string): Promise<Array<string | undefined>> =>
      (await new ConductorRunStore(pool).stepsForRun(runId)).map((s) => (s.actor as { kind?: string } | null)?.kind);

    it('the recovery passes over a flagged run whose row another step holds and completes it on a later pass', async () => {
      const { runId, workflowStore } = await waitingRun();
      const awaitId = await openAwait(runId);
      await flag(runId);
      const ended: string[] = [];
      const exec = executor(new ConductorRunStore(pool), workflowStore, ended);
      const holder = await pool.connect();
      try {
        await holder.query('BEGIN');
        await holder.query('SELECT 1 FROM conductor_runs WHERE id = $1 FOR UPDATE', [runId]);
        const outcome = await Promise.race([exec.recoverPendingCancels().then(() => 'returned'), pause(3_000).then(() => 'waited')]);
        assert.equal(outcome, 'returned', 'the recovery does not wait for the run row');
      } finally {
        await holder.query('ROLLBACK');
        holder.release();
      }
      assert.equal((await new ConductorRunStore(pool).get(runId))?.status, 'waiting');
      assert.equal(await awaitStatus(awaitId), 'waiting');
      await exec.recoverPendingCancels();
      assert.equal((await new ConductorRunStore(pool).get(runId))?.status, 'cancelled');
      assert.ok(ended.includes('cancelled'));
    });

    it('a deadline on a flagged parked run closes the await as cancelled, not as timed out', async () => {
      const { runId, workflowStore } = await waitingRun();
      const awaitId = await openAwait(runId);
      await flag(runId);
      const ended: string[] = [];
      await executor(new ConductorRunStore(pool), workflowStore, ended).expireAwait(awaitId);
      assert.equal((await new ConductorRunStore(pool).get(runId))?.status, 'cancelled');
      assert.equal(await awaitStatus(awaitId), 'cancelled');
      assert.deepEqual(await actorKinds(runId), ['admin_cancel']);
      assert.deepEqual(ended, ['cancelled']);
    });

    it('an answer to a flagged parked run ends the run as cancelled and records no response', async () => {
      const { runId, workflowStore } = await waitingRun();
      const awaitId = await openAwait(runId);
      await flag(runId);
      const ended: string[] = [];
      await assert.rejects(
        executor(new ConductorRunStore(pool), workflowStore, ended).resolveAwait(awaitId, 'alice', { approved: true }),
        AwaitNotPendingError,
      );
      assert.equal((await new ConductorRunStore(pool).get(runId))?.status, 'cancelled');
      assert.equal(await awaitStatus(awaitId), 'cancelled');
      assert.deepEqual(await new ConductorAwaitStore(pool).listResponses(awaitId), []);
      assert.deepEqual(await actorKinds(runId), ['admin_cancel']);
      assert.deepEqual(ended, ['cancelled']);
    });

    it('an answer that reaches the run before the driver parked it is refused, then checkpoints the parked context', async () => {
      const workflowStore = new ConductorWorkflowStore(pool);
      const slug = `${MARK}-${randomUUID().slice(0, 8)}`;
      const graph = { entryStepId: 's1', steps: [{ id: 's1', kind: 'action', actionId: 'noop' }], transitions: [] };
      const { version } = await workflowStore.createOrPublish({ slug, name: slug, graph: graph as never, enable: true });
      const claimedBy = randomUUID();
      const plain = new ConductorRunStore(pool);
      const run = await plain.create({
        discretionLabels: { labels: [] }, workflowVersionId: version.id, entryStepId: 's1', context: {},
        triggerKind: 'manual', claimedBy,
      });
      const awaitId = await openAwait(run.id);
      const ended: string[] = [];
      const exec = executor(plain, workflowStore, ended);

      await assert.rejects(exec.resolveAwait(awaitId, 'alice', { approved: true }), AwaitRunNotParkedError);
      assert.equal(await awaitStatus(awaitId), 'waiting');
      assert.deepEqual(await new ConductorAwaitStore(pool).listResponses(awaitId), []);
      // The driver's lease is untouched, so its park is not refused.
      await plain.park(run.id, 's1', { stepAttempts: { s1: 1 } }, claimedBy);

      const answered = await exec.resolveAwait(awaitId, 'alice', { approved: true });
      assert.equal(answered.status, 'completed');
      assert.deepEqual(answered.context, { stepAttempts: { s1: 1 }, steps: { s1: { approved: true } } });
      assert.deepEqual(ended, ['completed']);
    });

    it('a committed cancel records the step and fires run-ended once', async () => {
      const { runId, workflowStore } = await waitingRun();
      const ended: string[] = [];
      const run = await executor(new ConductorRunStore(pool), workflowStore, ended).cancelRun(runId, 'op-1');
      assert.equal(run.status, 'cancelled');
      assert.equal((await new ConductorRunStore(pool).stepsForRun(runId)).length, 1);
      assert.deepEqual(ended, ['cancelled']);
    });
  });
});
