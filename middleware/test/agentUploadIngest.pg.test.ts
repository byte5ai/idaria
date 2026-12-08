/**
 * ADR-0433 — `agents.upload_ingest` and `attachment_scope_bindings
 * .withheld_from_models` (migration 0143): on by default, off sticks, an
 * unrelated patch leaves it alone, the live read answers only for a live
 * agent, the CHECK refuses other values, and the binding mark only narrows.
 */

import { strict as assert } from 'node:assert';
import { dirname, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Pool } from 'pg';

import { probePgTest } from './_helpers/pgTestDb.js';

import { ConfigStore } from '../packages/harness-orchestrator/src/registry/configStore.js';
import { PostgresAttachmentBindingStore } from '../src/audience/postgresAttachmentBindingStore.js';
import { runMultiOrchestratorMigrations } from '../packages/harness-orchestrator/src/registry/migrator.js';

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'agentUploadIngest',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const SCHEMA = `agent_upload_ingest_${String(process.pid)}`;

describe('ADR-0433 agents.upload_ingest (pg)', { skip: !pgAvailable }, () => {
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

  it('defaults on, switches off, survives an unrelated patch, refuses other values', async () => {
    const store = new ConfigStore(pool);
    const agent = await store.createAgent({ slug: 'belegbert', name: 'Belegbert' });
    assert.equal(agent.uploadIngest, 'on');
    assert.equal(await store.readUploadIngest('belegbert'), 'on');
    await store.updateAgent(agent.id, { uploadIngest: 'off' });
    assert.equal((await store.getAgentBySlug('belegbert'))?.uploadIngest, 'off');
    await store.updateAgent(agent.id, { name: 'Beleg-Bert' });
    assert.equal(await store.readUploadIngest('belegbert'), 'off', 'COALESCE keeps it');
    await assert.rejects(pool.query(`UPDATE agents SET upload_ingest = 'maybe' WHERE id = $1`, [agent.id]));
  });

  it('the live read has no answer for an unknown or deleted agent', async () => {
    const store = new ConfigStore(pool);
    assert.equal(await store.readUploadIngest('nobody'), undefined);
    const agent = await store.createAgent({ slug: 'billing', name: 'Billing' });
    await store.deleteAgent(agent.id);
    assert.equal(await store.readUploadIngest('billing'), undefined, 'a tombstone is not a live agent');
  });

  it('a binding is marked withheld from models, and the mark is read back', async () => {
    const bindings = new PostgresAttachmentBindingStore(pool);
    const room = { scopeKind: 'conversation', scopeRef: 'teams-conv-1' };
    await bindings.bindIfAbsent('teams/k1', room);
    assert.deepEqual(await bindings.get('teams/k1'), room);
    await bindings.markWithheldFromModels('teams/k1');
    await bindings.markWithheldFromModels('teams/k1');
    assert.deepEqual(await bindings.get('teams/k1'), { ...room, withheldFromModels: true });
    // Bound on an off turn: the mark is written with the row (no window).
    await bindings.bindIfAbsent('teams/k2', { ...room, withheldFromModels: true });
    assert.deepEqual(await bindings.get('teams/k2'), { ...room, withheldFromModels: true });
  });
});
