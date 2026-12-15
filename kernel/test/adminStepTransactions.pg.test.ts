/**
 * ADR 0482 — the stores the admin routes now hand a step's transaction to
 * really run on it: a step that throws after its writes and its audit row
 * leaves neither behind, a step that returns commits both, and the effects
 * registered with `afterCommit` run only after a commit.
 *
 * Covers the Postgres side of the route tests that use in-memory fakes:
 * public-path grants (PLG-42), the sandbox registry (BLD-4), live profile
 * storage and snapshots (MEM-17).
 */
import { strict as assert } from 'node:assert';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dirname, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Pool } from 'pg';

import { PostgresSandboxRegistry, resolveAgentComputerProfile } from '@idaria/sandbox';

import { AdminAuditLog } from '../src/auth/adminAuditLog.js';
import { runAuthMigrations } from '../src/auth/migrator.js';
import { PostgresPublicPathGrantStore } from '../src/platform/publicPathGrantStore.js';
import { transactionRunner } from '../src/platform/transaction.js';
import { UploadedPackageStore } from '../src/plugins/uploadedPackageStore.js';
import { runProfileSnapshotMigrations } from '../src/profileSnapshots/migrator.js';
import { SnapshotService } from '../src/profileSnapshots/snapshotService.js';
import { runProfileStorageMigrations } from '../src/profileStorage/migrator.js';
import { LiveProfileStorageService } from '../src/profileStorage/liveProfileStorageService.js';
import { endAndDisconnect, probePgTest } from './_helpers/pgTestDb.js';

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'adminStepTransactions',
  vars: ['GRAPH_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const MIGRATIONS = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const SCHEMA = `admin_steps_${String(process.pid)}`;
const ACTOR = { email: 'admin@example.com' };

describe('admin steps on Postgres (ADR 0482)', { skip: !pgAvailable }, () => {
  let pool: Pool;
  let audit: AdminAuditLog;
  let tmpRoot: string;

  async function auditCount(action: string): Promise<number> {
    const res = await pool.query<{ n: string }>(`SELECT count(*)::text AS n FROM admin_audit WHERE action = $1`, [
      action,
    ]);
    return Number(res.rows[0]!.n);
  }

  before(async () => {
    const admin = new Pool({ connectionString: PG_URL });
    await admin.query(`CREATE SCHEMA IF NOT EXISTS ${SCHEMA}`);
    await endAndDisconnect(admin);
    pool = new Pool({ connectionString: PG_URL, options: `-c search_path=${SCHEMA},public` });
    await runAuthMigrations(pool);
    await runProfileStorageMigrations(pool);
    await runProfileSnapshotMigrations(pool);
    for (const file of ['0044_sandbox_registry.sql', '0046_plugin_public_path_grants.sql']) {
      await pool.query(await fs.readFile(path.join(MIGRATIONS, file), 'utf8'));
    }
    audit = new AdminAuditLog(pool);
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'admin-steps-'));
  });

  after(async () => {
    if (!pool) return;
    await pool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await endAndDisconnect(pool);
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('a public-path grant and its audit row roll back together, and commit together', async () => {
    const store = new PostgresPublicPathGrantStore(pool);
    const step = transactionRunner(pool);
    const effects: string[] = [];
    await assert.rejects(
      step(async (tx) => {
        await store.grant('@t/a', '/hooks', 'admin@example.com', tx);
        await audit.record({ actor: ACTOR, action: 'plugin.grants_change', target: 'plugin:@t/a' }, tx);
        tx.afterCommit(() => effects.push('rolled-back step'));
        throw new Error('a later write failed');
      }),
    );
    assert.deepEqual([...(await store.listForPlugin('@t/a'))], []);
    assert.equal(await auditCount('plugin.grants_change'), 0);
    assert.equal(effects.length, 0, 'no effect after a rollback');

    await step(async (tx) => {
      await store.grant('@t/a', '/hooks', 'admin@example.com', tx);
      await audit.record({ actor: ACTOR, action: 'plugin.grants_change', target: 'plugin:@t/a' }, tx);
      tx.afterCommit(() => effects.push('committed step'));
    });
    assert.deepEqual([...(await store.listForPlugin('@t/a'))], ['/hooks']);
    assert.equal(await auditCount('plugin.grants_change'), 1);
    assert.deepEqual(effects, ['committed step']);
  });

  it('a sandbox registry delete rolls back with its audit row', async () => {
    const registry = new PostgresSandboxRegistry(pool);
    await registry.upsert({
      scopeKey: 'personal:x',
      backend: 'docker',
      sandboxRef: 'idaria-sbx-x',
      profile: resolveAgentComputerProfile(),
      now: new Date(),
    });
    await assert.rejects(
      transactionRunner(pool)(async (tx) => {
        await registry.delete('personal:x', tx);
        await audit.record({ actor: ACTOR, action: 'sandbox.teardown', target: 'sandbox:personal:x' }, tx);
        throw new Error('the audit row failed');
      }),
    );
    assert.ok(await registry.get('personal:x'), 'the row stays for the next sweep');
    assert.equal(await auditCount('sandbox.teardown'), 0);
  });

  it('a rollback step of live profile storage leaves agent.md and the knowledge files as they were', async () => {
    const storage = new LiveProfileStorageService({ pool });
    await storage.setAgentMd('demo-bot', Buffer.from('# before'), 'admin@example.com');
    await storage.setKnowledgeFile('demo-bot', 'stale.md', Buffer.from('old'), 'admin@example.com');
    await assert.rejects(
      transactionRunner(pool)(async (tx) => {
        await storage.setAgentMd('demo-bot', Buffer.from('# after'), 'admin@example.com', tx);
        await storage.setKnowledgeFile('demo-bot', 'style.md', Buffer.from('new'), 'admin@example.com', tx);
        await storage.removeKnowledgeFile('demo-bot', 'stale.md', tx);
        assert.deepEqual(
          (await storage.listKnowledge('demo-bot', tx)).map((f) => f.filename),
          ['style.md'],
          'the step sees its own writes',
        );
        throw new Error('the audit row failed');
      }),
    );
    assert.equal((await storage.getAgentMd('demo-bot'))!.content.toString(), '# before');
    assert.deepEqual(
      (await storage.listKnowledge('demo-bot')).map((f) => f.filename),
      ['stale.md'],
    );
  });

  it('a snapshot whose audit row fails is not stored; one whose row succeeds stores both', async () => {
    const store = new UploadedPackageStore(path.join(tmpRoot, 'idx.json'), path.join(tmpRoot, 'pkgs'));
    await store.load();
    const service = new SnapshotService({
      pool,
      zipperDeps: { store },
      profileLoader: async () => ({
        profileId: 'snap-bot',
        profileName: 'Snap Bot',
        profileVersion: '1.0.0',
        agentMd: Buffer.from('# snap'),
        pluginPins: [],
        knowledge: [],
      }),
    });
    await assert.rejects(
      service.createSnapshot({
        profileId: 'snap-bot',
        createdBy: 'admin@example.com',
        onCreated: async (created, tx) => {
          await audit.record(
            { actor: ACTOR, action: 'profile_snapshot.create', target: `snapshot:${created.snapshotId}` },
            tx,
          );
          throw new Error('admin_audit is unwritable');
        },
      }),
    );
    assert.deepEqual(await service.listSnapshots('snap-bot'), []);
    assert.equal(await auditCount('profile_snapshot.create'), 0);

    const created = await service.createSnapshot({
      profileId: 'snap-bot',
      createdBy: 'admin@example.com',
      onCreated: (c, tx) =>
        audit.record({ actor: ACTOR, action: 'profile_snapshot.create', target: `snapshot:${c.snapshotId}` }, tx),
    });
    assert.equal(created.wasExisting, false);
    assert.equal((await service.listSnapshots('snap-bot')).length, 1);
    assert.equal(await auditCount('profile_snapshot.create'), 1);

    const again = await service.createSnapshot({
      profileId: 'snap-bot',
      createdBy: 'admin@example.com',
      onCreated: () => Promise.reject(new Error('not called for an existing snapshot')),
    });
    assert.equal(again.wasExisting, true);
    assert.equal(again.snapshotId, created.snapshotId);
  });
});
