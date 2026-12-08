/**
 * #2582 / ADR-0428 — the per-agent automatic memory switch
 * (`agents.auto_memory`, migration 0145): on by default, off sticks, an
 * unrelated patch leaves it alone, and the live read the kernel gate uses
 * answers only for a live agent.
 */

import { strict as assert } from 'node:assert';
import { dirname, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Pool } from 'pg';

import { probePgTest } from './_helpers/pgTestDb.js';

import { ConfigStore } from '../packages/harness-orchestrator/src/registry/configStore.js';
import { runMultiOrchestratorMigrations } from '../packages/harness-orchestrator/src/registry/migrator.js';

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'agentAutoMemory',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const SCHEMA = `agent_auto_memory_${String(process.pid)}`;

describe('#2582 agents.auto_memory (pg)', { skip: !pgAvailable }, () => {
  let pool: Pool;

  before(async () => {
    const bootstrap = new Pool({ connectionString: PG_URL, max: 1 });
    await bootstrap.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await bootstrap.query(`CREATE SCHEMA ${SCHEMA}`);
    await bootstrap.end();
    pool = new Pool({ connectionString: PG_URL, max: 2, options: `-c search_path=${SCHEMA},public` });
    await runMultiOrchestratorMigrations(pool, () => undefined, MIGRATIONS_DIR);
  });

  after(async () => {
    await pool?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`).catch(() => undefined);
    await pool?.end();
  });

  it('defaults on, switches off, and survives an unrelated patch', async () => {
    const store = new ConfigStore(pool);
    const agent = await store.createAgent({ slug: 'support', name: 'Support' });
    assert.equal(agent.autoMemory, true);
    assert.equal(await store.readAutoMemory('support'), true);
    await store.updateAgent(agent.id, { autoMemory: false });
    assert.equal((await store.getAgentBySlug('support'))?.autoMemory, false);
    assert.equal(await store.readAutoMemory('support'), false);
    await store.updateAgent(agent.id, { name: 'Support Desk' });
    assert.equal(await store.readAutoMemory('support'), false, 'COALESCE keeps it');
    await store.updateAgent(agent.id, { autoMemory: true });
    assert.equal(await store.readAutoMemory('support'), true);
  });

  it('the live read has no answer for an unknown or deleted agent', async () => {
    const store = new ConfigStore(pool);
    assert.equal(await store.readAutoMemory('nobody'), undefined);
    const agent = await store.createAgent({ slug: 'billing', name: 'Billing' });
    assert.equal(await store.readAutoMemory('billing'), true);
    await store.deleteAgent(agent.id);
    assert.equal(await store.readAutoMemory('billing'), undefined, 'a tombstone is not a live agent');
  });
});
