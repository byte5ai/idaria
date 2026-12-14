import { strict as assert } from 'node:assert';
import { dirname, resolve } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Pool } from 'pg';

import { applyCoreMigrations } from '../../packages/harness-agent-runtime/src/registry/migrator.js';
import { createPublicMcpKeyBindingAdminStore } from '../../src/mcp/publicMcpKeyBindingsAdmin.js';
import { withTransaction } from '../../src/platform/transaction.js';
import { probePgTest } from '../_helpers/pgTestDb.js';

/**
 * ADR 0481 — the binding writer inside a real step: a rolled-back step
 * leaves no row, and the per-key lock makes a second save of the same key
 * wait for the first one's commit, so its "already bound?" check sees it.
 */

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'publicMcpKeyBindingsAdmin',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'migrations');
const SCHEMA = `public_mcp_bindings_tx_${String(process.pid)}`;

const INPUT = {
  keyId: 'key-1',
  agentId: 'sales',
  readTools: ['query_crm'],
  writeTools: [],
  writeRateLimitPerMinute: 5,
};

describe('public MCP key binding writer in a step (pg)', { skip: !pgAvailable }, () => {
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

  beforeEach(async () => {
    await pool.query('DELETE FROM public_mcp_key_bindings');
  });

  it('an upsert and a revoke in a failed step roll back', async () => {
    const store = createPublicMcpKeyBindingAdminStore(pool);
    await assert.rejects(
      withTransaction(pool, async (tx) => {
        await store.lock!('key-1', tx);
        assert.equal(await store.get!('key-1', tx), undefined);
        assert.equal((await store.upsert(INPUT, tx)).created, true);
        throw new Error('audit down');
      }),
      /audit down/,
    );
    assert.equal(await store.get!('key-1'), undefined);

    await store.upsert(INPUT);
    await assert.rejects(
      withTransaction(pool, async (tx) => {
        assert.equal((await store.setEnabled('key-1', false, tx))?.enabled, false);
        throw new Error('audit down');
      }),
      /audit down/,
    );
    assert.equal((await store.get!('key-1'))?.enabled, true);
  });

  it('a second save of the same key waits for the first and then sees its row', async () => {
    const store = createPublicMcpKeyBindingAdminStore(pool);
    let releaseFirst: () => void = () => undefined;
    const firstMayCommit = new Promise<void>((r) => {
      releaseFirst = r;
    });
    let firstLocked: () => void = () => undefined;
    const firstHasLock = new Promise<void>((r) => {
      firstLocked = r;
    });

    const first = withTransaction(pool, async (tx) => {
      await store.lock!('key-1', tx);
      firstLocked();
      const existing = await store.get!('key-1', tx);
      assert.equal(existing, undefined);
      await store.upsert(INPUT, tx);
      await firstMayCommit;
    });
    await firstHasLock;
    let secondSaw: unknown = 'not yet';
    const second = withTransaction(pool, async (tx) => {
      await store.lock!('key-1', tx);
      secondSaw = await store.get!('key-1', tx);
    });
    // The second step is parked on the lock while the first is open.
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(secondSaw, 'not yet');
    releaseFirst();
    await first;
    await second;
    assert.equal((secondSaw as { agentId?: string } | undefined)?.agentId, 'sales');
  });
});
