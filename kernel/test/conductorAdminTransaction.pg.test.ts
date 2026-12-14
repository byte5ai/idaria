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
import { ConductorRunExecutor } from '../src/conductor/runExecutor.js';
import { ConductorWebhookEndpointStore } from '../src/conductor/webhookEndpointStore.js';
import { ConductorWebhookSubscriptionStore } from '../src/conductor/webhookSubscriptionStore.js';
import { InMemorySecretVault } from '../src/secrets/vault.js';
import { transactionRunner, withTransaction } from '../src/platform/transaction.js';

// ADR 0481 — the Conductor's admin steps against a real Postgres: a store that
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

describe('Conductor admin steps commit together (pg, ADR 0481)', { skip: !pgAvailable }, () => {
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
