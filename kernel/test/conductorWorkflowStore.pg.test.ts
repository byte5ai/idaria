import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import type { WorkflowGraph } from '@idaria/conductor-core';
import { Pool } from 'pg';

import { probePgTest } from './_helpers/pgTestDb.js';

import { runConductorMigrations } from '../src/conductor/migrator.js';
import { ConductorWorkflowStore } from '../src/conductor/workflowStore.js';
import { ConductorGroupExistsError, ConductorGroupInUseError, ConductorGroupNotFoundError, ConductorGroupStore } from '../src/conductor/groupStore.js';
import { lockPublishedGroups, PublishGroupUnavailableError } from '../src/conductor/publishValidation.js';
import { ConductorScheduleStore } from '../src/conductor/scheduleStore.js';

// `activeVersionNumber` is a correlated subselect shared by every read and by the
// publish's RETURNING. A scripted pool cannot prove either: this runs the real SQL,
// in particular that RETURNING sees the version inserted earlier in its transaction.

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'conductorWorkflowStore',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const GRAPH: WorkflowGraph = {
  entryStepId: 's',
  steps: [{ id: 's', kind: 'agent', agentId: 'a', prompt: 'p' }],
  transitions: [],
};

/** Same retry as conductorWebhookEndpointStore.pg.test.ts: two test files can race
 *  the migrator on a fresh database, and the loser rolls back with a 23505. */
async function migrateWithRetry(pool: Pool): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await runConductorMigrations(pool);
      return;
    } catch (err) {
      if ((err as { code?: string } | undefined)?.code !== '23505' || attempt >= 5) throw err;
    }
  }
}

describe('ConductorWorkflowStore.activeVersionNumber (real Postgres)', { skip: !pgAvailable }, () => {
  let pool: Pool;
  let store: ConductorWorkflowStore;
  const slug = `version-number-${randomUUID()}`;

  before(async () => {
    pool = new Pool({ connectionString: PG_URL, max: 2 });
    await migrateWithRetry(pool);
    store = new ConductorWorkflowStore(pool);
  });

  after(async () => {
    await pool.query('DELETE FROM conductor_workflows WHERE slug = $1', [slug]);
    await pool.end();
  });

  it('follows every publish on the publish result, list() and getBySlug()', async () => {
    const first = await store.createOrPublish({ slug, name: 'Numbered', graph: GRAPH });
    assert.equal(first.workflow.activeVersionNumber, 1);

    const second = await store.createOrPublish({ slug, name: 'Numbered', graph: GRAPH });
    assert.equal(second.version.version, 2);
    assert.equal(second.workflow.activeVersionNumber, 2);

    assert.equal((await store.getBySlug(slug))?.activeVersionNumber, 2);
    const listed = (await store.list()).find((wf) => wf.slug === slug);
    assert.equal(listed?.activeVersionNumber, 2);
  });

  it('serializes group deletion against member changes and workflow publication', async () => {
    const groups = new ConductorGroupStore(pool);
    const key = `approval-${randomUUID()}`;
    await groups.createGroup({ key, label: 'Approver' });
    await assert.rejects(groups.createGroup({ key, label: 'Duplicate' }), ConductorGroupExistsError);
    const renamed = await groups.updateLabel(key, 'Reviewer');
    assert.equal(renamed.before.label, 'Approver');
    assert.equal(renamed.after.label, 'Reviewer');
    await groups.addMember(key, 'reviewer@example.test');
    await assert.rejects(groups.deleteGroup(key), ConductorGroupInUseError);
    await groups.removeMember(key, 'reviewer@example.test');

    const graph: WorkflowGraph = {
      entryStepId: 'review',
      steps: [{ id: 'review', kind: 'human', human: { principal: { kind: 'group', ref: key }, channel: 'teams', message: 'Review' } }],
      transitions: [],
    };
    const publish = () => store.createOrPublish({ slug, name: 'Check groups', graph, onPublished: (client) => lockPublishedGroups(client, graph) });
    await publish();
    await assert.rejects(groups.deleteGroup(key), ConductorGroupInUseError);
    await store.createOrPublish({ slug, name: 'Release group', graph: GRAPH });
    await groups.deleteGroup(key);
    await assert.rejects(groups.addMember(key, 'reviewer@example.test'), ConductorGroupNotFoundError);
    await assert.rejects(publish(), PublishGroupUnavailableError);
  });

  it('keeps the zone and uses one database claim per schedule minute', async () => {
    const schedules = new ConductorScheduleStore(pool);
    const cron = '*/2 * * * *';
    const graph: WorkflowGraph = { ...GRAPH, triggers: [{ id: 'poll', kind: 'cron', cron }] };
    const publish = () => store.createOrPublish({
      slug, name: 'Scheduled', graph,
      onPublished: (client, workflowId) => schedules.reconcileOnClient(client, workflowId, graph),
    });
    const { workflow } = await publish();
    await pool.query("UPDATE conductor_schedules SET timezone = 'Europe/Berlin' WHERE workflow_id = $1", [workflow.id]);
    await publish();
    assert.deepEqual(await schedules.listForWorkflow(workflow.id), [{ cron, timezone: 'Europe/Berlin' }]);
    const snapshot = (await schedules.listForPoll()).find((schedule) => schedule.workflowId === workflow.id);
    assert.ok(snapshot);
    const winners = await Promise.all([
      schedules.claimPoll(snapshot, randomUUID(), true),
      schedules.claimPoll(snapshot, randomUUID(), true),
    ]);
    assert.equal(winners.filter(Boolean).length, 1);
    await store.removeLogical(workflow.id);
    assert.deepEqual(await schedules.listForWorkflow(workflow.id), []);
  });

  it('stores the zone a cron trigger names and changes it only when named again', async () => {
    const schedules = new ConductorScheduleStore(pool);
    const zonedSlug = `zoned-${randomUUID()}`;
    const cron = '30 9 * * 1-5';
    const publish = (timezone?: string) => {
      const graph: WorkflowGraph = {
        ...GRAPH,
        triggers: [{ id: 'poll', kind: 'cron', cron, ...(timezone ? { timezone } : {}) }],
      };
      return store.createOrPublish({
        slug: zonedSlug, name: 'Zoned', graph,
        onPublished: (client, workflowId) => schedules.reconcileOnClient(client, workflowId, graph),
      });
    };
    const { workflow } = await publish('Europe/Berlin');
    const stored = () => schedules.listForWorkflow(workflow.id);
    try {
      assert.deepEqual(await stored(), [{ cron, timezone: 'Europe/Berlin' }]);
      await publish();
      assert.deepEqual(await stored(), [{ cron, timezone: 'Europe/Berlin' }]);
      await publish('America/New_York');
      assert.deepEqual(await stored(), [{ cron, timezone: 'America/New_York' }]);
    } finally {
      await pool.query('DELETE FROM conductor_workflows WHERE id = $1', [workflow.id]);
    }
  });

  it('keeps the named zone when the same cron appears with and without one', async () => {
    const schedules = new ConductorScheduleStore(pool);
    const cron = '30 9 * * 1-5';
    const zoned = { id: 'zoned', kind: 'cron' as const, cron, timezone: 'europe/berlin' };
    const bare = { id: 'bare', kind: 'cron' as const, cron };
    for (const triggers of [[zoned, bare], [bare, zoned]]) {
      const graph: WorkflowGraph = { ...GRAPH, triggers };
      const { workflow } = await store.createOrPublish({
        slug: `mixed-${randomUUID()}`, name: 'Mixed', graph,
        onPublished: (client, workflowId) => schedules.reconcileOnClient(client, workflowId, graph),
      });
      try {
        assert.deepEqual(await schedules.listForWorkflow(workflow.id), [{ cron, timezone: 'Europe/Berlin' }]);
      } finally {
        await pool.query('DELETE FROM conductor_workflows WHERE id = $1', [workflow.id]);
      }
    }
  });
});
