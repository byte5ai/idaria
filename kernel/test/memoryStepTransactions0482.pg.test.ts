/**
 * ADR 0482 — the knowledge graph, the Postgres memory store and the field
 * classification store keep one business step in one transaction on real
 * Postgres. A failure is injected with a trigger on the LAST write of the
 * step; every earlier write of the step must roll back with it.
 *
 *  - resolving a duplicate pair (`keep_a`): the loser's deletion, its ACL
 *    audit row and the pair's terminal status commit together; a second
 *    resolution of the same pair answers `already_resolved`;
 *  - importing a dataset: `datasets`, `dataset_rows`, the Dataset node and
 *    the link between them;
 *  - `PostgresMemoryStore.writeFileAndDropFile` (a chat document and its
 *    dropped delivery journal);
 *  - `PgFieldClassificationStore` joins a step (`tx`): a batch and its undone
 *    mark roll back with it.
 */

import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Pool } from 'pg';

import { NeonKnowledgeGraph } from '@idaria/knowledge-graph-neon/dist/neonKnowledgeGraph.js';
import { runGraphMigrations } from '@idaria/knowledge-graph-neon/dist/migrator.js';
import { ChatSessionStore } from '@idaria/orchestrator';

import { runMemoryMigrations } from '../packages/harness-memory-postgres/src/migrator.js';
import { PostgresMemoryStore } from '../packages/harness-memory-postgres/src/postgresMemoryStore.js';
import { withTransaction } from '../src/platform/transaction.js';
import { PgFieldClassificationStore } from '../src/privacy/fieldClassification/store.js';
import { applyAdminRenameMigration } from './_helpers/adminRenameMigration.js';
import { probePgTest } from './_helpers/pgTestDb.js';

const TENANT = 'step-transactions-0482';
const OWNER = '44444444-4444-4444-8444-444444444444';

const { url: PG_URL, reachable: pgUp } = await probePgTest({
  label: 'memoryStepTransactions0482',
  vars: ['GRAPH_PG_TEST_URL', 'KG_PG_TEST_URL', 'MEMORY_PG_TEST_URL'],
  requireVector: true,
});
// A private schema: the graph tables must not land in `public`, where other
// suites (the agent-runtime backfill) expect them to be absent.
const GRAPH_SCHEMA = `step0482_graph_${String(process.pid)}`;
const pool = pgUp
  ? new Pool({ connectionString: PG_URL, options: `-c search_path=${GRAPH_SCHEMA},public` })
  : undefined;

async function clean(p: Pool): Promise<void> {
  await p.query('DELETE FROM graph_edges WHERE tenant_id = $1', [TENANT]);
  await p.query('DELETE FROM graph_nodes WHERE tenant_id = $1', [TENANT]);
  await p.query('DELETE FROM memory_acl_audit WHERE tenant_id = $1', [TENANT]);
  await p.query('DELETE FROM datasets WHERE tenant_id = $1', [TENANT]);
}

/** Make the next matching write of the step fail, then take the trigger away. */
async function failing<T>(
  p: Pool,
  table: string,
  when: string,
  run: () => Promise<T>,
): Promise<unknown> {
  // A WHEN on OLD is a DELETE trigger here, on NEW an UPDATE trigger.
  const event = when.includes('OLD.') ? 'DELETE' : 'UPDATE';
  await p.query(`
    CREATE OR REPLACE FUNCTION step0482_fail() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'injected step failure'; END $$`);
  await p.query(`DROP TRIGGER IF EXISTS step0482_fail ON ${table}`);
  await p.query(
    `CREATE TRIGGER step0482_fail BEFORE ${event} ON ${table}
       FOR EACH ROW WHEN (${when}) EXECUTE FUNCTION step0482_fail()`,
  );
  try {
    await run();
    return undefined;
  } catch (err) {
    return err;
  } finally {
    await p.query(`DROP TRIGGER IF EXISTS step0482_fail ON ${table}`);
  }
}

describe('ADR 0482 — memory and graph steps on real Postgres', { skip: !pool }, () => {
  const ready = (async () => {
    if (!pool) return undefined;
    const bootstrap = new Pool({ connectionString: PG_URL, max: 1 });
    await bootstrap.query(`DROP SCHEMA IF EXISTS ${GRAPH_SCHEMA} CASCADE`);
    // The extension stays in `public`; a fresh database would otherwise put it
    // in the private schema and drop it with the schema.
    await bootstrap.query('CREATE EXTENSION IF NOT EXISTS vector SCHEMA public');
    await bootstrap.query(`CREATE SCHEMA ${GRAPH_SCHEMA}`);
    await bootstrap.end();
    await runGraphMigrations(pool);
    await runMemoryMigrations(pool);
    await clean(pool);
    return new NeonKnowledgeGraph({ pool, tenantId: TENANT });
  })();

  after(async () => {
    if (pool) {
      await pool.query(`DROP SCHEMA IF EXISTS ${GRAPH_SCHEMA} CASCADE`).catch(() => undefined);
      await pool.end();
    }
  });

  it('a duplicate resolution commits the loser deletion with the pair, or neither', async () => {
    const kg = await ready;
    assert.ok(kg && pool);
    const mk = async (summary: string): Promise<string> =>
      (
        await kg.createMemorableKnowledge({
          kind: 'reference',
          summary,
          createdBy: `web:${OWNER}`,
          involvedIdariaUserIds: [OWNER],
          aclOwners: [OWNER],
        })
      ).memorableKnowledgeNodeId;
    const a = await mk('Server Ibis has 64 GB of RAM.');
    const b = await mk('Server Ibis has 64 GB RAM.');
    const dup = await kg.createMergeCandidate({ mkAExternalId: a, mkBExternalId: b, cosineSim: 0.97 });
    assert.ok(dup);
    const loser = dup.duplicateOf[1];

    const err = await failing(
      pool,
      'graph_nodes',
      `NEW.tenant_id = '${TENANT}' AND NEW.type = 'MergeCandidate' AND NEW.properties->>'status' = 'resolved'`,
      () => kg.resolveMergeCandidate(dup.id, 'keep_a', { actorIdariaUserId: OWNER }),
    );
    assert.match(String((err as Error | undefined)?.message), /injected step failure/);
    assert.ok(await kg.getMemorableKnowledge(loser), 'the loser survives the rolled-back step');
    assert.equal((await kg.getMergeCandidate(dup.id, OWNER))?.props.status, 'open');
    assert.equal((await kg.listMemoryAclAudit(loser)).some((r) => r.action === 'delete'), false);

    const resolved = await kg.resolveMergeCandidate(dup.id, 'keep_a', { actorIdariaUserId: OWNER });
    assert.equal(resolved.props.status, 'resolved');
    assert.equal(await kg.getMemorableKnowledge(loser), null);
    await assert.rejects(
      kg.resolveMergeCandidate(dup.id, 'keep_a', { actorIdariaUserId: OWNER }),
      (e: unknown) => (e as { code?: string }).code === 'already_resolved',
    );
  });

  it('a resolution waits for the loser entry before it locks the pair', async () => {
    const kg = await ready;
    assert.ok(kg && pool);
    const mk = async (summary: string): Promise<string> =>
      (
        await kg.createMemorableKnowledge({
          kind: 'reference',
          summary,
          createdBy: `web:${OWNER}`,
          involvedIdariaUserIds: [OWNER],
          aclOwners: [OWNER],
        })
      ).memorableKnowledgeNodeId;
    const a = await mk('Server Heron runs in rack 4.');
    const b = await mk('Server Heron is in rack 4.');
    const dup = await kg.createMergeCandidate({ mkAExternalId: a, mkBExternalId: b, cosineSim: 0.97 });
    assert.ok(dup);
    const loser = dup.duplicateOf[1];

    // A direct deletion holds its entry first; stand in for it with the entry's row lock.
    const deleting = await pool.connect();
    const probe = await pool.connect();
    try {
      await deleting.query('BEGIN');
      await deleting.query(
        `SELECT id FROM graph_nodes WHERE tenant_id = $1 AND external_id = $2 AND type = 'MemorableKnowledge' FOR UPDATE`,
        [TENANT, loser],
      );
      const resolving = kg.resolveMergeCandidate(dup.id, 'keep_a', { actorIdariaUserId: OWNER });
      await new Promise((resolve) => setTimeout(resolve, 300));
      // The pair is still free: the deletion can close it without a cycle.
      await probe.query('BEGIN');
      await probe.query(
        `SELECT id FROM graph_nodes WHERE tenant_id = $1 AND external_id = $2 AND type = 'MergeCandidate' FOR UPDATE NOWAIT`,
        [TENANT, dup.id],
      );
      await probe.query('ROLLBACK');
      await deleting.query('ROLLBACK');
      assert.equal((await resolving).props.status, 'resolved');
    } finally {
      await deleting.query('ROLLBACK').catch(() => undefined);
      await probe.query('ROLLBACK').catch(() => undefined);
      deleting.release();
      probe.release();
    }
    assert.equal(await kg.getMemorableKnowledge(loser), null);
  });

  it('a dataset import commits its rows, its node and their link together', async () => {
    const kg = await ready;
    assert.ok(kg && pool);
    const input = {
      ownerIdariaUserId: OWNER,
      name: 'orders',
      sourceFileName: 'orders.csv',
      columns: [{ name: 'key', type: 'string' as const }],
      rows: [{ key: 'a' }, { key: 'b' }],
    };
    const err = await failing(pool, 'datasets', `NEW.tenant_id = '${TENANT}'`, () => kg.ingestDataset(input));
    assert.match(String((err as Error | undefined)?.message), /injected step failure/);
    const datasets = await pool.query('SELECT 1 FROM datasets WHERE tenant_id = $1', [TENANT]);
    assert.equal(datasets.rowCount, 0);
    const nodes = await pool.query(
      `SELECT 1 FROM graph_nodes WHERE tenant_id = $1 AND properties->>'system' = 'dataset'`,
      [TENANT],
    );
    assert.equal(nodes.rowCount, 0);

    const ok = await kg.ingestDataset(input);
    const linked = await pool.query<{ graph_node_external_id: string }>(
      'SELECT graph_node_external_id FROM datasets WHERE tenant_id = $1 AND id = $2',
      [TENANT, ok.datasetId],
    );
    assert.equal(linked.rows[0]?.graph_node_external_id, ok.graphNodeId);
  });

  it('a chat save writes the document and drops its journal in one transaction', async () => {
    assert.ok(pool);
    await ready;
    const store = new PostgresMemoryStore(pool);
    const id = 'step0482-chat';
    const doc = `/memories/chat-sessions/${id}.json`;
    const journalPath = `/memories/chat-sessions/${id}.deliveries.jsonl`;
    await pool.query(`DELETE FROM memory_files WHERE virtual_path IN ($1, $2)`, [doc, journalPath]);
    await store.writeFile(doc, JSON.stringify({ id, title: 'x', createdAt: 1, updatedAt: 1, messages: [] }));
    const chats = new ChatSessionStore(store);
    assert.equal(await chats.appendProactiveMessage(id, { content: 'delivered', deliveredAt: 2 }), 'appended');
    assert.equal(await store.fileExists(journalPath), true);
    const session = await chats.get(id);
    assert.equal(session?.messages.length, 1);
    assert.ok(session);
    // The drop of the journal fails: the document write rolls back with it.
    const failed = await failing(
      pool,
      'memory_files',
      `OLD.virtual_path = '${journalPath}'`,
      () => chats.save({ ...session, title: 'renamed' }),
    );
    assert.match(String((failed as Error | undefined)?.message), /injected step failure/);
    assert.equal(JSON.parse(await store.readFile(doc)).title, 'x');
    assert.equal(await store.fileExists(journalPath), true);
    await chats.save({ ...session, title: 'renamed' });
    assert.equal(await store.fileExists(journalPath), false);
    const saved = await chats.get(id);
    assert.equal(saved?.title, 'renamed');
    assert.equal(saved?.messages.length, 1, 'the journaled delivery is in the document');
    await store.delete(doc);

    // The primitive itself, on plain files.
    await store.writeFile('/memories/step0482-a.md', 'a');
    await store.writeFile('/memories/step0482-b.md', 'b');
    const err = await failing(
      pool,
      'memory_files',
      `OLD.virtual_path = '/memories/step0482-b.md'`,
      () => store.writeFileAndDropFile('/memories/step0482-a.md', 'A2', '/memories/step0482-b.md'),
    );
    assert.match(String((err as Error | undefined)?.message), /injected step failure/);
    assert.equal(await store.readFile('/memories/step0482-a.md'), 'a');
    assert.equal(await store.fileExists('/memories/step0482-b.md'), true);
    assert.equal(await store.writeFileAndDropFile('/memories/step0482-a.md', 'A2', '/memories/step0482-b.md'), true);
    assert.equal(await store.readFile('/memories/step0482-a.md'), 'A2');
    assert.equal(await store.fileExists('/memories/step0482-b.md'), false);
    assert.equal(await store.writeFileAndDropFile('/memories/step0482-a.md', 'A3', '/memories/step0482-b.md'), false);
    await store.delete('/memories/step0482-a.md');
  });
});

const MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const SCHEMA = `step0482_fields_${String(process.pid)}`;

describe('ADR 0482 — field classification store joins a step', { skip: !pool }, () => {
  it('rolls a batch and its undone mark back with their step', async () => {
    assert.ok(PG_URL);
    const bootstrap = new Pool({ connectionString: PG_URL, max: 1 });
    await bootstrap.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await bootstrap.query(`CREATE SCHEMA ${SCHEMA}`);
    await bootstrap.end();
    const p = new Pool({ connectionString: PG_URL, max: 2, options: `-c search_path=${SCHEMA},public` });
    try {
      for (const file of [
        '0065_privacy_field_classification.sql',
        '0066_privacy_field_auto_approve.sql',
        '0146_privacy_field_decision_basis.sql',
      ]) {
        await p.query(await readFile(resolve(MIGRATIONS_DIR, file), 'utf8'));
      }
      await applyAdminRenameMigration(p, SCHEMA);
      const store = new PgFieldClassificationStore(p);
      const batch = { actorId: null, actorEmail: 'admin@example.com', entries: [] };

      await assert.rejects(
        withTransaction(p, async (tx) => {
          await store.createBulkBatch(batch, tx);
          throw new Error('audit down');
        }),
        /audit down/,
      );
      assert.equal(await store.latestOpenBulkBatch(), undefined);

      const id = await withTransaction(p, (tx) => store.createBulkBatch(batch, tx));
      const at = new Date('2026-12-14T10:00:00.123Z');
      // An undo whose step fails leaves the batch open.
      await assert.rejects(
        withTransaction(p, async (tx) => {
          assert.equal(await store.markBulkBatchUndone(id, 'admin@example.com', at, tx), true);
          throw new Error('audit down');
        }),
        /audit down/,
      );
      assert.equal((await store.getBulkBatch(id))?.undoneAt, null);
      assert.equal((await store.latestOpenBulkBatch())?.id, id);
      assert.equal(await withTransaction(p, (tx) => store.markBulkBatchUndone(id, 'admin@example.com', at, tx)), true);
      assert.equal(await store.markBulkBatchUndone(id, 'other@example.com', new Date()), false);
      assert.equal(await store.latestOpenBulkBatch(), undefined);
    } finally {
      await p.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
      await p.end();
    }
  });
});
