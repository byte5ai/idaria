import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { MemoryEntry, MemoryStore } from '@idaria/plugin-api';
import type { Pool, PoolClient } from 'pg';

import {
  inventoryDigest,
  readPluginDataInventory,
  type InventoryContext,
} from '../src/platform/pluginDataInventory.js';
import type { EvidenceIndex } from '../src/platform/pluginDataMigrationScan.js';
import { PluginDataPurgeError, purgePluginData, type PurgeDeps } from '../src/platform/pluginDataPurge.js';
import { PLUGIN_NAMESPACE_LOCK_NS } from '../src/platform/pluginMigrations.js';

/**
 * #2574 (ADR 0425, D3) — the purge procedure against a scripted database.
 * What is asserted is the ORDER of statements on the one client: the audit
 * row inside the transaction before anything is dropped, a rollback with
 * nothing dropped when the audit insert fails, memory and object files only
 * after COMMIT. The pg suite (`pluginDataPurge.pg.test.ts`) proves the same
 * against a real server.
 */

interface FakeDb {
  /** Public relations: name → [relkind, rows]. */
  relations: Map<string, [string, number]>;
  grantRow: boolean;
  failAudit: boolean;
  storageKeys: string[];
  log: string[];
}

function result(rows: unknown[] = [], rowCount = rows.length): { rows: unknown[]; rowCount: number } {
  return { rows, rowCount };
}

function respond(db: FakeDb, text: string, values: unknown[] = []): { rows: unknown[]; rowCount: number } {
  const sql = text.replace(/\s+/g, ' ').trim();
  if (sql.includes('FROM pg_class c JOIN pg_namespace n') && sql.includes('$4')) {
    const [schema, , names, prefix] = values as [string, boolean, string[], string];
    if (schema !== 'public') return result();
    const rows = [...db.relations]
      .filter(([name]) => names.includes(name) || (prefix !== '' && name.startsWith(prefix)))
      .map(([name, [relkind, n]]) => ({ name, relkind, reltuples: n }));
    return result(rows);
  }
  const count = /^SELECT count\(\*\)::bigint AS n FROM "public"\."(.+)"$/.exec(sql);
  if (count?.[1]) return result([{ n: String(db.relations.get(count[1])?.[1] ?? 0) }]);
  if (sql.startsWith('SELECT 1 FROM pg_namespace')) return result();
  if (sql.startsWith('SELECT rolname FROM pg_roles')) return result();
  if (sql.includes("to_regclass('public.plugin_sql_grants')")) return result([{ present: true }]);
  if (sql.startsWith('SELECT 1 FROM public.plugin_sql_grants')) return db.grantRow ? result([{}]) : result();
  if (sql.startsWith('INSERT INTO admin_audit')) {
    if (db.failAudit) throw Object.assign(new Error('relation "admin_audit" is broken'), { code: 'XX000' });
    return result([], 1);
  }
  if (sql.startsWith('SELECT "storage_key" AS k')) return result(db.storageKeys.map((k) => ({ k })));
  return result();
}

function fakePool(db: FakeDb): Pool {
  const client = {
    query: (text: string, values?: unknown[]) => {
      db.log.push(text.replace(/\s+/g, ' ').trim());
      return Promise.resolve(respond(db, text, values));
    },
    release: () => undefined,
  };
  return {
    connect: () => Promise.resolve(client as unknown as PoolClient),
    query: (text: string, values?: unknown[]) => {
      db.log.push(`pool: ${text.replace(/\s+/g, ' ').trim()}`);
      return Promise.resolve(respond(db, text, values));
    },
  } as unknown as Pool;
}

function memoryStore(dirs: string[], deleted: string[], log: string[]): MemoryStore {
  return {
    directoryExists: (p: string) => Promise.resolve(dirs.includes(p) && !deleted.includes(p)),
    fileExists: () => Promise.resolve(false),
    list: (): Promise<MemoryEntry[]> => Promise.resolve([]),
    delete: (p: string) => {
      deleted.push(p);
      log.push(`memory delete ${p}`);
      return Promise.resolve();
    },
  } as unknown as MemoryStore;
}

function setup(opts: { pluginId?: string; installed?: boolean } = {}) {
  const pluginId = opts.pluginId ?? 'x';
  const db: FakeDb = {
    relations: new Map([
      ['plg_x_migrations', ['r', 2]],
      ['plg_x_items', ['r', 7]],
      ['plg_x_stray', ['r', 1]],
      ['teams_attachments', ['r', 2]],
    ]),
    grantRow: false,
    failAudit: false,
    storageKeys: ['teams-attachments/t/c/1.png', 'teams-attachments/t/c/2.pdf'],
    log: [],
  };
  const deletedMemory: string[] = [];
  const deletedObjects: string[] = [];
  const store = memoryStore(['/memories/agents/x', '/memories/agents/@idaria/channel-teams'], deletedMemory, db.log);
  const evidence: EvidenceIndex = new Map([
    ['x', { ledger: 'plg_x_migrations', created: new Set(['plg_x_items']), warnings: [] }],
  ]);
  const ctx: InventoryContext = {
    evidence,
    knownIds: ['x', '@idaria/channel-teams'],
    isInstalled: () => opts.installed ?? false,
    catalogKind: (id) => (id === 'x' ? 'tool' : undefined),
    memoryStore: store,
    statementTimeoutMs: 30_000,
  };
  let installed = opts.installed ?? false;
  const deps: PurgeDeps = {
    pool: fakePool(db),
    context: () => Promise.resolve(ctx),
    isInstalled: () => installed,
    memoryStore: () => store,
    objectStore: () => ({
      delete: (key: string) => {
        deletedObjects.push(key);
        db.log.push(`object delete ${key}`);
        return Promise.resolve();
      },
    }),
    log: () => undefined,
  };
  const digest = async (include: string[] = []): Promise<string> => {
    const inv = await readPluginDataInventory(await deps.pool.connect(), pluginId, include, ctx);
    db.log.length = 0;
    return inventoryDigest(inv);
  };
  return {
    db,
    deps,
    pluginId,
    digest,
    deletedMemory,
    deletedObjects,
    setInstalled: (value: boolean) => {
      installed = value;
    },
  };
}

const ACTOR = { id: '5e4d3c2b-1a09-48f7-a6e5-d4c3b2a19087', email: 'op@example.com' };

async function codeOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (err) {
    assert.ok(err instanceof PluginDataPurgeError, String(err));
    return err.code;
  }
  return 'no error';
}

const isDestructive = (s: string): boolean => /^(DROP|DELETE)\b/.test(s);

describe('#2574 plugin data purge procedure', () => {
  it('locks, writes the audit row, then drops, all before COMMIT; memory after it', async () => {
    const t = setup();
    const digest = await t.digest(['plg_x_stray']);
    const result = await purgePluginData(t.deps, { pluginId: 'x', include: ['plg_x_stray'], digest, actor: ACTOR });

    const log = t.db.log;
    const at = (pred: (s: string) => boolean): number => log.findIndex(pred);
    assert.equal(log[0], 'BEGIN');
    const nsLock = at((s) => s.startsWith('SELECT pg_advisory_xact_lock'));
    assert.ok(nsLock > 0);
    const audit = at((s) => s.startsWith('INSERT INTO admin_audit'));
    const firstDrop = at(isDestructive);
    const commit = at((s) => s === 'COMMIT');
    assert.ok(nsLock < audit && audit < firstDrop && firstDrop < commit, log.join('\n'));
    assert.equal(log[firstDrop], 'DROP TABLE "public"."plg_x_items", "public"."plg_x_migrations", "public"."plg_x_stray"');
    assert.ok(at((s) => s === 'memory delete /memories/agents/x') > commit, 'memory goes after the commit');
    assert.ok(at((s) => s.startsWith('pool: INSERT INTO admin_audit')) > commit, 'second audit row after the commit');
    assert.deepEqual(result.dropped, ['plg_x_items', 'plg_x_migrations', 'plg_x_stray']);
    assert.deepEqual(result.memory, { deleted: ['/memories/agents/x'], failed: [] });
  });

  it('takes the namespace lock the migration runner takes', async () => {
    const t = setup();
    const lockValues: unknown[][] = [];
    const pool = t.deps.pool;
    const connect = pool.connect.bind(pool);
    Object.assign(pool, {
      connect: async () => {
        const client = (await connect()) as unknown as { query: (t: string, v?: unknown[]) => Promise<unknown> };
        const query = client.query;
        return {
          ...client,
          query: (text: string, values?: unknown[]) => {
            if (text.startsWith('SELECT pg_advisory_xact_lock')) lockValues.push(values ?? []);
            return query(text, values);
          },
        };
      },
    });
    const digest = await t.digest();
    await purgePluginData(t.deps, { pluginId: 'x', include: [], digest, actor: ACTOR });
    assert.deepEqual(lockValues[0], [PLUGIN_NAMESPACE_LOCK_NS, 'plg_x']);
    assert.deepEqual(lockValues[1], [4_420, 'plg_x_migrations'], 'and the ledger lock after it');
  });

  it('deletes nothing — tables, memory, files — when the audit insert fails', async () => {
    const t = setup();
    const digest = await t.digest();
    t.db.failAudit = true;
    assert.equal(await codeOf(purgePluginData(t.deps, { pluginId: 'x', include: [], digest, actor: ACTOR })), 'plugin_data.audit_failed');
    assert.equal(t.db.log.filter(isDestructive).length, 0, t.db.log.join('\n'));
    assert.ok(t.db.log.includes('ROLLBACK'));
    assert.ok(!t.db.log.includes('COMMIT'));
    assert.deepEqual(t.deletedMemory, []);
  });

  it('refuses when the inventory changed since the preview, before any audit or drop', async () => {
    const t = setup();
    const digest = await t.digest();
    t.db.relations.set('plg_x_items', ['r', 8]);
    assert.equal(
      await codeOf(purgePluginData(t.deps, { pluginId: 'x', include: [], digest, actor: ACTOR })),
      'plugin_data.inventory_changed',
    );
    assert.ok(!t.db.log.some((s) => s.startsWith('INSERT INTO admin_audit') || isDestructive(s)));
    assert.ok(t.db.log.includes('ROLLBACK'));
  });

  it('rechecks "not installed" and "no SQL grant" under the lock', async () => {
    const installed = setup();
    const d1 = await installed.digest();
    installed.setInstalled(true);
    assert.equal(
      await codeOf(purgePluginData(installed.deps, { pluginId: 'x', include: [], digest: d1, actor: ACTOR })),
      'plugin_data.installed',
    );
    const granted = setup();
    const d2 = await granted.digest();
    granted.db.grantRow = true;
    assert.equal(
      await codeOf(purgePluginData(granted.deps, { pluginId: 'x', include: [], digest: d2, actor: ACTOR })),
      'plugin_data.sql_granted',
    );
    for (const t of [installed, granted]) assert.equal(t.db.log.filter(isDestructive).length, 0);
  });

  it('maps a database error to a stable code and rolls back', async () => {
    const t = setup();
    const digest = await t.digest();
    const pool = t.deps.pool;
    const connect = pool.connect.bind(pool);
    Object.assign(pool, {
      connect: async () => {
        const client = (await connect()) as unknown as { query: (t: string, v?: unknown[]) => Promise<unknown> };
        const query = client.query;
        return {
          ...client,
          query: (text: string, values?: unknown[]) =>
            text.startsWith('DROP TABLE')
              ? Promise.reject(Object.assign(new Error('cannot drop table because other objects depend on it'), { code: '2BP01' }))
              : query(text, values),
        };
      },
    });
    const err = await purgePluginData(t.deps, { pluginId: 'x', include: [], digest, actor: ACTOR }).catch((e: unknown) => e);
    assert.ok(err instanceof PluginDataPurgeError);
    assert.equal(err.code, 'plugin_data.dependent_objects');
    assert.equal(err.message, 'plugin_data.dependent_objects', 'no database text in the error');
    assert.ok(t.db.log.includes('ROLLBACK'));
    assert.deepEqual(t.deletedMemory, []);
  });

  it('teams_attachments: rows deleted in the transaction, their object files after the commit', async () => {
    const t = setup({ pluginId: '@idaria/channel-teams' });
    const digest = await t.digest();
    const result = await purgePluginData(t.deps, {
      pluginId: '@idaria/channel-teams',
      include: [],
      digest,
      actor: ACTOR,
    });
    const log = t.db.log;
    const keys = log.findIndex((s) => s.startsWith('SELECT "storage_key" AS k'));
    const del = log.indexOf('DELETE FROM "public"."teams_attachments"');
    const commit = log.indexOf('COMMIT');
    assert.ok(keys > 0 && keys < del && del < commit, log.join('\n'));
    assert.ok(!log.some((s) => s.startsWith('DROP TABLE')), 'a kernel table is never dropped');
    assert.ok(log.findIndex((s) => s.startsWith('object delete')) > commit);
    assert.deepEqual(t.deletedObjects, ['teams-attachments/t/c/1.png', 'teams-attachments/t/c/2.pdf']);
    assert.deepEqual(result.objects, { deleted: 2, failed: 0, not_deleted: 0 });
    assert.deepEqual(result.emptied_kernel_tables, ['teams_attachments']);
  });

  it('reports object files it could not delete when no store deletes', async () => {
    const t = setup({ pluginId: '@idaria/channel-teams' });
    const digest = await t.digest();
    const result = await purgePluginData(
      { ...t.deps, objectStore: () => ({}) },
      { pluginId: '@idaria/channel-teams', include: [], digest, actor: ACTOR },
    );
    assert.deepEqual(result.objects, { deleted: 0, failed: 0, not_deleted: 2 });
  });
});
