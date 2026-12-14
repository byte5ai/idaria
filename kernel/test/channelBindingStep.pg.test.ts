import { strict as assert } from 'node:assert';
import { dirname, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Pool } from 'pg';

import { ConfigStore } from '../packages/harness-agent-runtime/src/registry/configStore.js';
import { applyCoreMigrations } from '../packages/harness-agent-runtime/src/registry/migrator.js';
import { withTransaction } from '../src/platform/transaction.js';
import { probePgTest } from './_helpers/pgTestDb.js';

/**
 * ADR 0482 — a channel rebind is delete + insert + audit in one step. With a
 * real transaction a failure after the delete leaves the old binding, and
 * the canvas position writes join the step too.
 */

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'channelBindingStep',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const SCHEMA = `channel_binding_step_${String(process.pid)}`;

describe('ConfigStore channel bindings in a step (pg)', { skip: !pgAvailable }, () => {
  let pool: Pool;

  before(async () => {
    const bootstrap = new Pool({ connectionString: PG_URL, max: 1 });
    await bootstrap.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await bootstrap.query(`CREATE SCHEMA ${SCHEMA}`);
    await bootstrap.end();
    pool = new Pool({ connectionString: PG_URL, max: 4, options: `-c search_path=${SCHEMA},public` });
    await applyCoreMigrations(pool, () => undefined, MIGRATIONS_DIR);
  });

  after(async () => {
    await pool?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`).catch(() => undefined);
    await pool?.end();
  });

  it('a rebind whose step fails after the insert keeps the old agent', async () => {
    const store = new ConfigStore(pool);
    const mgmt = await store.createAgent({ slug: 'management', name: 'Management' });
    const hr = await store.createAgent({ slug: 'hr', name: 'HR' });
    await store.createChannelBinding(mgmt.id, { channelType: 'teams', channelKey: 'chat-1' });

    await assert.rejects(
      withTransaction(pool, async (tx) => {
        await store.removeChannelBinding('teams', 'chat-1', tx);
        await store.createChannelBinding(hr.id, { channelType: 'teams', channelKey: 'chat-1' }, tx);
        await store.setChannelBindingPosition('teams', 'chat-1', { x: 1, y: 2 }, tx);
        await store.setCanvasPosition(hr.id, { x: 3, y: 4 }, tx);
        throw new Error('audit down');
      }),
      /audit down/,
    );
    const bound = await store.resolveBinding('teams', 'chat-1');
    assert.equal(bound?.agentId, mgmt.id);
    const { rows } = await pool.query<{ canvas_position: unknown }>(
      `SELECT canvas_position FROM channel_bindings WHERE channel_type = 'teams' AND channel_key = 'chat-1'`,
    );
    assert.equal(rows[0]?.canvas_position ?? null, null);
    assert.equal((await store.getAgentBySlug('hr'))?.canvasPosition ?? null, null);
  });

  it('a taken key inside a step is the store\'s refusal and ends the step', async () => {
    const store = new ConfigStore(pool);
    const a = await store.createAgent({ slug: 'a-agent', name: 'A' });
    const b = await store.createAgent({ slug: 'b-agent', name: 'B' });
    await store.createChannelBinding(a.id, { channelType: 'teams', channelKey: 'chat-2' });
    await assert.rejects(
      withTransaction(pool, async (tx) => {
        await store.createChannelBinding(b.id, { channelType: 'teams', channelKey: 'chat-2' }, tx);
      }),
      /already bound to another agent/,
    );
    assert.equal((await store.resolveBinding('teams', 'chat-2'))?.agentId, a.id);
  });

  it('a removal answers the row it removed, and `ofAgent` leaves a key that names another agent', async () => {
    const store = new ConfigStore(pool);
    const a = await store.createAgent({ slug: 'c-agent', name: 'C' });
    const b = await store.createAgent({ slug: 'd-agent', name: 'D' });
    await store.createChannelBinding(b.id, { channelType: 'teams', channelKey: 'chat-3' });

    assert.equal(await store.removeChannelBinding('teams', 'chat-3', undefined, { ofAgent: a.id }), undefined);
    assert.equal((await store.resolveBinding('teams', 'chat-3'))?.agentId, b.id);
    assert.equal((await store.removeChannelBinding('teams', 'chat-3'))?.agentId, b.id);
    assert.equal(await store.removeChannelBinding('teams', 'chat-3'), undefined);
  });

  it('a second step on the same channel key waits for the first and removes the binding that one committed', async () => {
    const store = new ConfigStore(pool);
    const first = await store.createAgent({ slug: 'e-agent', name: 'E' });
    const second = await store.createAgent({ slug: 'f-agent', name: 'F' });
    await store.createChannelBinding(first.id, { channelType: 'teams', channelKey: 'chat-4' });

    let commit!: () => void;
    const mayCommit = new Promise<void>((done) => { commit = done; });
    let replaced!: () => void;
    const hasReplaced = new Promise<void>((done) => { replaced = done; });
    // The rebind has replaced the binding and is still writing its audit row.
    const rebind = withTransaction(pool, async (tx) => {
      await store.removeChannelBinding('teams', 'chat-4', tx);
      await store.createChannelBinding(second.id, { channelType: 'teams', channelKey: 'chat-4' }, tx);
      replaced();
      await mayCommit;
    });
    await hasReplaced;

    let cleared = false;
    const clear = withTransaction(pool, (tx) => store.removeChannelBinding('teams', 'chat-4', tx)).then((row) => {
      cleared = true;
      return row;
    });
    await new Promise((done) => setTimeout(done, 200));
    assert.equal(cleared, false, 'the clear waits for the step that holds the key');
    commit();
    await rebind;

    assert.equal((await clear)?.agentId, second.id);
    assert.equal(await store.resolveBinding('teams', 'chat-4'), undefined);
  });
});
