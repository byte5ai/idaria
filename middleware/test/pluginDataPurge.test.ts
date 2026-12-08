import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { MemoryEntry, MemoryStore } from '@idaria/plugin-api';
import type { Pool, PoolClient } from 'pg';

import {
  inventoryDigest,
  readPluginDataInventory,
  readPluginMemory,
  type InventoryContext,
} from '../src/platform/pluginDataInventory.js';
import type { EvidenceIndex } from '../src/platform/pluginDataMigrationScan.js';
import { PluginDataPurgeError, purgePluginData, type PurgeDeps } from '../src/platform/pluginDataPurge.js';
import { PLUGIN_NAMESPACE_LOCK_NS } from '../src/platform/pluginMigrations.js';

/**
 * #2574 (ADR 0425, D3) — the purge procedure against a scripted database.
 * What is asserted is the ORDER of statements on the one client: the audit
 * row inside the transaction before anything is deleted, a rollback with
 * nothing deleted when the audit insert fails, memory and object files only
 * after COMMIT, and the transaction edges (S11). The pg suites prove the
 * same against a real server.
 */

interface FakeDb {
  /** Runs when the purge takes an advisory lock (to change state "under the lock"). */
  onLock?: () => void;
  /** Runs on the audit insert inside the transaction, and on COMMIT. */
  onAudit?: () => void;
  onCommit?: () => void;
  /** Public relations: name → [relkind, rows]. */
  relations: Map<string, [string, number]>;
  ledgerFiles: string[];
  grantRow: boolean;
  failAudit: boolean;
  failFollowupAudit: boolean;
  failCommit: boolean;
  failRollback: boolean;
  storageKeys: string[];
  /** Keys a kernel row (generated_objects) still references. */
  referenced: string[];
  /** ADR 0426 D2 — rows of `plugin_person_data_declarations` (absent: no table). */
  declarationRows?: number;
  log: string[];
  released: unknown[];
}

const result = (rows: unknown[] = [], rowCount = rows.length): { rows: unknown[]; rowCount: number } => ({ rows, rowCount });
const sqlError = (code: string): Error => Object.assign(new Error(`database said ${code}`), { code });

function respond(db: FakeDb, sql: string, values: unknown[] = []): { rows: unknown[]; rowCount: number } {
  if (sql.startsWith('SELECT pg_advisory_xact_lock')) db.onLock?.();
  if (sql.startsWith('INSERT INTO admin_audit')) db.onAudit?.();
  if (sql === 'COMMIT') db.onCommit?.();
  if (sql.includes('FROM pg_class c JOIN pg_namespace n') && sql.includes('$4')) {
    const [schema, , names, prefix] = values as [string, boolean, string[], string];
    if (schema !== 'public') return result();
    return result(
      [...db.relations]
        .filter(([name]) => names.includes(name) || (prefix !== '' && name.startsWith(prefix)))
        .map(([name, [relkind, n]]) => ({ name, relkind, reltuples: n })),
    );
  }
  if (sql.startsWith('SELECT n.nspname FROM pg_class c')) {
    return db.relations.has(String(values[0])) ? result([{ nspname: 'public' }]) : result();
  }
  if (/^SELECT filename FROM "public"\./.test(sql)) return result(db.ledgerFiles.map((filename) => ({ filename })));
  const count = /^SELECT count\(\*\)::bigint AS n FROM "public"\."(.+)"$/.exec(sql);
  if (count?.[1]) return result([{ n: String(db.relations.get(count[1])?.[1] ?? 0) }]);
  if (sql.includes("to_regclass('public.plugin_sql_grants')")) return result([{ present: true }]);
  if (sql.startsWith('SELECT 1 FROM public.plugin_sql_grants')) return db.grantRow ? result([{}]) : result();
  if (sql.startsWith('SELECT to_regclass($1)')) return result([{ ok: values[0] === '"public"."generated_objects"' }]);
  if (sql.startsWith('SELECT DISTINCT "storage_key"::text AS k FROM "public"."generated_objects"')) {
    return result(db.referenced.map((k) => ({ k })));
  }
  if (sql.startsWith('SELECT "storage_key" AS k')) return result(db.storageKeys.map((k) => ({ k })));
  if (sql.includes("to_regclass('public.plugin_person_data_declarations')")) {
    return result([{ ok: db.declarationRows !== undefined }]);
  }
  if (sql.startsWith('SELECT count(*)::bigint AS n FROM public.plugin_person_data_declarations WHERE plugin_id = $1')) {
    return result([{ n: String(db.declarationRows ?? 0) }]);
  }
  if (sql.startsWith('DELETE FROM public.plugin_person_data_declarations')) return result([], db.declarationRows ?? 0);
  if (sql.startsWith('INSERT INTO admin_audit') && db.failAudit) throw sqlError('XX000');
  if (sql === 'COMMIT' && db.failCommit) throw sqlError('08006');
  if (sql === 'ROLLBACK' && db.failRollback) throw sqlError('08006');
  return result();
}

const flat = (text: string): string => text.replace(/\s+/g, ' ').trim();

function fakePool(db: FakeDb): Pool {
  const client = {
    query: (text: string, values?: unknown[]) => {
      db.log.push(flat(text));
      try {
        return Promise.resolve(respond(db, flat(text), values));
      } catch (err) {
        return Promise.reject(err);
      }
    },
    release: (err?: unknown) => void db.released.push(err),
  };
  return {
    connect: () => Promise.resolve(client as unknown as PoolClient),
    query: (text: string, values?: unknown[]) => {
      db.log.push(`pool: ${flat(text)}`);
      if (db.failFollowupAudit) return Promise.reject(sqlError('XX000'));
      return Promise.resolve(respond(db, flat(text), values));
    },
  } as unknown as Pool;
}

interface MemoryFake {
  store: MemoryStore;
  deleted: string[];
  failOn?: string;
}

function memoryFake(dirs: string[], log: string[]): MemoryFake {
  const fake: MemoryFake = { deleted: [], store: undefined as unknown as MemoryStore };
  fake.store = {
    directoryExists: (p: string) => Promise.resolve(dirs.includes(p) && !fake.deleted.includes(p)),
    fileExists: () => Promise.resolve(false),
    list: (): Promise<MemoryEntry[]> => Promise.resolve([]),
    delete: (p: string) => {
      if (p === fake.failOn) return Promise.reject(new Error('store down'));
      fake.deleted.push(p);
      log.push(`memory delete ${p}`);
      return Promise.resolve();
    },
  } as unknown as MemoryStore;
  return fake;
}

function setup(opts: { pluginId?: string; knownIdsComplete?: boolean; declarationsPending?: string[] } = {}) {
  const pluginId = opts.pluginId ?? 'x';
  const db: FakeDb = {
    relations: new Map([
      ['plg_x_migrations', ['r', 2]],
      ['plg_x_items', ['r', 7]],
      ['plg_x_stray', ['r', 1]],
      ['teams_attachments', ['r', 3]],
      ['agents', ['r', 4]],
    ]),
    ledgerFiles: ['0001.sql'],
    grantRow: false,
    failAudit: false,
    failFollowupAudit: false,
    failCommit: false,
    failRollback: false,
    storageKeys: ['teams-attachments/t/c/1.png', 'teams-attachments/t/c/2.pdf', 'elsewhere/3.bin'],
    referenced: [],
    log: [],
    released: [],
  };
  const memory = memoryFake(['/memories/agents/x', '/memories/agents/@idaria/channel-teams'], db.log);
  const evidence: EvidenceIndex = new Map([
    [
      'x',
      {
        ledger: 'plg_x_migrations',
        files: new Map([['0001.sql', { unqualified: new Set(['plg_x_items', 'agents']), publicQualified: new Set<string>() }]]),
        ownsDatabase: false,
        warnings: [],
      },
    ],
  ]);
  const ctx: InventoryContext = {
    evidence,
    knownIds: ['x', '@idaria/channel-teams'],
    knownIdsComplete: opts.knownIdsComplete ?? true,
    ...(opts.declarationsPending ? { declarationsPending: opts.declarationsPending } : {}),
    isInstalled: () => false,
    catalogKind: (id) => (id === 'x' ? 'tool' : undefined),
    statementTimeoutMs: 30_000,
    exactCounts: true,
  };
  let installed = false;
  const deletedObjects: string[] = [];
  let failObject: string | undefined;
  const deps: PurgeDeps = {
    pool: fakePool(db),
    context: () => Promise.resolve(ctx),
    isInstalled: () => installed,
    memoryStore: () => memory.store,
    objectStore: () => ({
      delete: (key: string) => {
        if (key === failObject) return Promise.reject(new Error(`could not delete ${key}`));
        deletedObjects.push(key);
        db.log.push(`object delete ${key}`);
        return Promise.resolve();
      },
    }),
    objectKeyPrefix: 'teams-attachments',
    log: (msg) => void db.log.push(`log: ${msg}`),
  };
  const digest = async (include: string[] = []): Promise<string> => {
    const reading = await readPluginMemory(memory.store, pluginId, () => undefined);
    const inv = await readPluginDataInventory(await deps.pool.connect(), pluginId, include, ctx, reading);
    db.log.length = 0;
    db.released.length = 0;
    return inventoryDigest(inv);
  };
  return {
    db,
    deps,
    memory,
    digest,
    deletedObjects,
    setInstalled: (value: boolean) => {
      installed = value;
    },
    failObjectDelete: (key: string) => {
      failObject = key;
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

const isDestructive = (s: string): boolean => /^(DROP|DELETE|TRUNCATE)\b/.test(s);
const at = (log: readonly string[], pred: (s: string) => boolean): number => log.findIndex(pred);

describe('#2574 plugin data purge procedure', () => {
  it('locks, writes the audit row, then drops, all before COMMIT; memory after it', async () => {
    const t = setup();
    const digest = await t.digest(['plg_x_stray']);
    const result = await purgePluginData(t.deps, { pluginId: 'x', include: ['plg_x_stray'], digest, actor: ACTOR });

    const log = t.db.log;
    assert.equal(log[0], 'BEGIN');
    const nsLock = at(log, (s) => s.startsWith('SELECT pg_advisory_xact_lock'));
    const audit = at(log, (s) => s.startsWith('INSERT INTO admin_audit'));
    const firstDrop = at(log, isDestructive);
    const commit = at(log, (s) => s === 'COMMIT');
    assert.ok(nsLock > 0 && nsLock < audit && audit < firstDrop && firstDrop < commit, log.join('\n'));
    assert.equal(log[firstDrop], 'DROP TABLE "public"."plg_x_items", "public"."plg_x_migrations", "public"."plg_x_stray"');
    assert.ok(!log.some((s) => s.includes('"agents"') && isDestructive(s)), 'a kernel relation named in a migration is never dropped');
    assert.ok(at(log, (s) => s === 'memory delete /memories/agents/x') > commit, 'memory goes after the commit');
    assert.ok(at(log, (s) => s.startsWith('pool: INSERT INTO admin_audit')) > commit, 'second audit row after the commit');
    assert.deepEqual(result.dropped, ['plg_x_items', 'plg_x_migrations', 'plg_x_stray']);
    assert.deepEqual(result.memory, { deleted: ['/memories/agents/x'], failed: [] });
    assert.deepEqual(t.db.released, [undefined], 'a healthy client goes back to the pool');
  });

  it('S1: without ledger rows, migration names are no evidence; only the ledger is', async () => {
    const t = setup();
    t.db.ledgerFiles = [];
    const digest = await t.digest();
    const result = await purgePluginData(t.deps, { pluginId: 'x', include: [], digest, actor: ACTOR });
    assert.deepEqual(result.dropped, ['plg_x_migrations']);
  });

  it('takes the namespace lock (keyed like the archetype setup), then the ledger lock', async () => {
    const t = setup();
    const digest = await t.digest();
    await purgePluginData(t.deps, { pluginId: 'x', include: [], digest, actor: ACTOR });
    const locks = t.db.log.filter((s) => s.startsWith('SELECT pg_advisory_xact_lock'));
    assert.equal(locks.length, 2);
    assert.equal(PLUGIN_NAMESPACE_LOCK_NS, 4_421);
  });

  it('deletes nothing — tables, memory, files — when the audit insert fails', async () => {
    const t = setup();
    const digest = await t.digest();
    t.db.failAudit = true;
    assert.equal(await codeOf(purgePluginData(t.deps, { pluginId: 'x', include: [], digest, actor: ACTOR })), 'plugin_data.audit_failed');
    assert.equal(t.db.log.filter(isDestructive).length, 0, t.db.log.join('\n'));
    assert.ok(t.db.log.includes('ROLLBACK'));
    assert.ok(!t.db.log.includes('COMMIT'));
    assert.deepEqual(t.memory.deleted, []);
    assert.deepEqual(t.deletedObjects, []);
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
  });

  it('refuses a kernel relation or a name that is not includable, before any audit', async () => {
    for (const name of ['agents', 'plg_someone_t']) {
      const t = setup();
      const digest = await t.digest();
      assert.equal(
        await codeOf(purgePluginData(t.deps, { pluginId: 'x', include: [name], digest, actor: ACTOR })),
        'plugin_data.include_invalid',
      );
      assert.ok(!t.db.log.some((s) => s.startsWith('INSERT INTO admin_audit') || isDestructive(s)));
    }
  });

  it('rechecks "not installed" and "no SQL grant" under the lock', async () => {
    const installed = setup();
    const d1 = await installed.digest();
    // Installed only once the purge holds the lock: a check before the lock
    // would miss it, the recheck under the lock must refuse.
    installed.db.onLock = () => installed.setInstalled(true);
    assert.equal(await codeOf(purgePluginData(installed.deps, { pluginId: 'x', include: [], digest: d1, actor: ACTOR })), 'plugin_data.installed');
    const granted = setup();
    const d2 = await granted.digest();
    granted.db.onLock = () => {
      granted.db.grantRow = true;
    };
    assert.equal(await codeOf(purgePluginData(granted.deps, { pluginId: 'x', include: [], digest: d2, actor: ACTOR })), 'plugin_data.sql_granted');
    for (const t of [installed, granted]) assert.equal(t.db.log.filter(isDestructive).length, 0);
  });

  it('S9: refuses with plugin_data.known_ids_incomplete when a known-id source could not be read', async () => {
    const t = setup({ knownIdsComplete: false });
    assert.equal(
      await codeOf(purgePluginData(t.deps, { pluginId: 'x', include: [], digest: 'x'.repeat(43), actor: ACTOR })),
      'plugin_data.known_ids_incomplete',
    );
    assert.ok(!t.db.log.includes('BEGIN'));
  });

  it('maps a database error to a stable code, without database text', async () => {
    for (const [sqlstate, code] of [
      ['2BP01', 'plugin_data.dependent_objects'],
      ['23503', 'plugin_data.dependent_objects'],
      ['42501', 'plugin_data.database_rights_missing'],
      ['55P03', 'plugin_data.busy'],
    ] as const) {
      const t = setup();
      const digest = await t.digest();
      const pool = t.deps.pool;
      const connect = pool.connect.bind(pool);
      Object.assign(pool, {
        connect: async () => {
          const client = (await connect()) as unknown as { query: (t: string, v?: unknown[]) => Promise<unknown>; release: () => void };
          return {
            ...client,
            query: (text: string, values?: unknown[]) =>
              text.startsWith('DROP TABLE') ? Promise.reject(sqlError(sqlstate)) : client.query(text, values),
          };
        },
      });
      const err = await purgePluginData(t.deps, { pluginId: 'x', include: [], digest, actor: ACTOR }).catch((e: unknown) => e);
      assert.ok(err instanceof PluginDataPurgeError);
      assert.equal(err.code, code);
      assert.equal(err.message, code, 'no database text in the error');
      assert.deepEqual(t.memory.deleted, []);
    }
  });

  it('S11: a failed ROLLBACK destroys the client', async () => {
    const t = setup();
    const digest = await t.digest();
    t.db.failAudit = true;
    t.db.failRollback = true;
    assert.equal(await codeOf(purgePluginData(t.deps, { pluginId: 'x', include: [], digest, actor: ACTOR })), 'plugin_data.audit_failed');
    assert.equal(t.db.released.length, 1);
    assert.ok(t.db.released[0] instanceof Error, 'release(err) so the pool drops the connection');
  });

  it('an install that lands after the audit row but before the drops refuses and rolls back', async () => {
    const t = setup();
    const digest = await t.digest();
    t.db.onAudit = () => t.setInstalled(true);
    assert.equal(await codeOf(purgePluginData(t.deps, { pluginId: 'x', include: [], digest, actor: ACTOR })), 'plugin_data.installed');
    assert.equal(t.db.log.filter(isDestructive).length, 0);
    assert.ok(t.db.log.includes('ROLLBACK'));
  });

  it('an install that lands after the commit keeps the memory trees', async () => {
    const t = setup();
    const digest = await t.digest();
    t.db.onCommit = () => t.setInstalled(true);
    const result = await purgePluginData(t.deps, { pluginId: 'x', include: [], digest, actor: ACTOR });
    assert.deepEqual(result.memory, { deleted: [], failed: ['/memories/agents/x'] });
    assert.ok(!t.db.log.includes('memory delete /memories/agents/x'));
  });

  it('S11: a failed COMMIT is outcome_unknown, destroys the client and deletes no memory', async () => {
    const t = setup();
    const digest = await t.digest();
    t.db.failCommit = true;
    assert.equal(await codeOf(purgePluginData(t.deps, { pluginId: 'x', include: [], digest, actor: ACTOR })), 'plugin_data.outcome_unknown');
    assert.ok(t.db.released[0] instanceof Error);
    assert.deepEqual(t.memory.deleted, []);
  });

  it('ADR 0426 D2: deletes the plugin\'s person-data declarations after the audit row, before COMMIT, and reports them', async () => {
    const t = setup();
    t.db.declarationRows = 3;
    const digest = await t.digest();
    const result = await purgePluginData(t.deps, { pluginId: 'x', include: [], digest, actor: ACTOR });
    const log = t.db.log;
    const audit = at(log, (s) => s.startsWith('INSERT INTO admin_audit'));
    const remove = at(log, (s) => s.startsWith('DELETE FROM public.plugin_person_data_declarations'));
    const commit = log.indexOf('COMMIT');
    assert.ok(audit > 0 && audit < remove && remove < commit, log.join('\n'));
    assert.equal(result.person_data_declarations_deleted, 3);
    const followup = log.find((s) => s.startsWith('pool: INSERT INTO admin_audit'));
    assert.ok(followup, 'the follow-up audit row is written');
  });

  it('ADR 0426 D2: the declaration count is read in the transaction, by the DELETE\'s predicate, and bound by the digest', async () => {
    const t = setup();
    t.db.declarationRows = 2;
    const digest = await t.digest();
    // A row appears between preview and delete: the count in the transaction sees it.
    t.db.declarationRows = 3;
    assert.equal(await codeOf(purgePluginData(t.deps, { pluginId: 'x', include: [], digest, actor: ACTOR })), 'plugin_data.inventory_changed');
    const count = at(t.db.log, (s) => s.startsWith('SELECT count(*)::bigint AS n FROM public.plugin_person_data_declarations'));
    const lock = at(t.db.log, (s) => s.startsWith('SELECT pg_advisory_xact_lock'));
    assert.ok(lock >= 0 && lock < count, t.db.log.join('\n'));
    assert.ok(!t.db.log.some(isDestructive));
  });

  it('ADR 0426 D2: a plugin whose declaration the store still keeps unwritten is refused (409), nothing runs', async () => {
    const t = setup({ declarationsPending: ['x'] });
    t.db.declarationRows = 1;
    const noMemory = { trees: [], invalid_claims: [], unavailable: false };
    const inv = await readPluginDataInventory(await t.deps.pool.connect(), 'x', [], await t.deps.context(), noMemory);
    assert.ok(inv.warnings.some((w) => w.code === 'declarations_pending'), 'the preview says so');
    const digest = await t.digest();
    const refusal = purgePluginData(t.deps, { pluginId: 'x', include: [], digest, actor: ACTOR });
    assert.equal(await codeOf(refusal), 'plugin_data.declarations_pending');
    assert.equal(new PluginDataPurgeError('plugin_data.declarations_pending').status, 409);
    assert.ok(!t.db.log.includes('BEGIN'), 'refused before the transaction');
    // Another plugin's pending write does not hold this purge.
    const other = setup({ declarationsPending: ['@acme/elsewhere'] });
    const otherDigest = await other.digest();
    await purgePluginData(other.deps, { pluginId: 'x', include: [], digest: otherDigest, actor: ACTOR });
  });

  it('ADR 0426 D2: without the declaration table nothing is deleted there and the count is 0', async () => {
    const t = setup();
    const digest = await t.digest();
    const result = await purgePluginData(t.deps, { pluginId: 'x', include: [], digest, actor: ACTOR });
    assert.ok(!t.db.log.some((s) => s.startsWith('DELETE FROM public.plugin_person_data_declarations')));
    assert.equal(result.person_data_declarations_deleted, 0);
  });

  it('teams_attachments: TRUNCATE in the transaction; only prefixed, unreferenced files after the commit', async () => {
    const t = setup({ pluginId: '@idaria/channel-teams' });
    t.db.referenced = ['teams-attachments/t/c/2.pdf'];
    const digest = await t.digest();
    const result = await purgePluginData(t.deps, { pluginId: '@idaria/channel-teams', include: [], digest, actor: ACTOR });
    const log = t.db.log;
    const keys = at(log, (s) => s.startsWith('SELECT "storage_key" AS k'));
    const truncate = log.indexOf('TRUNCATE "public"."teams_attachments"');
    const commit = log.indexOf('COMMIT');
    assert.ok(keys > 0 && keys < truncate && truncate < commit, log.join('\n'));
    assert.ok(!log.some((s) => s.startsWith('DROP TABLE')), 'a kernel table is never dropped');
    assert.deepEqual(t.deletedObjects, ['teams-attachments/t/c/1.png']);
    assert.deepEqual(result.objects, { deleted: 1, failed: 0, not_deleted: 0, skipped: 2 });
    const followup = log.find((s) => s.startsWith('pool: INSERT INTO admin_audit'));
    assert.ok(followup);
    assert.ok(!log.some((s) => s.startsWith('log:') && s.includes('teams-attachments/')), 'no key in a log line');
  });

  it('S6/S17: object and memory deletes that throw are reported; keys left go to the audit row only', async () => {
    const t = setup({ pluginId: '@idaria/channel-teams' });
    t.memory.failOn = '/memories/agents/@idaria/channel-teams';
    t.failObjectDelete('teams-attachments/t/c/1.png');
    const auditValues: unknown[][] = [];
    const pool = t.deps.pool;
    const query = pool.query.bind(pool) as (text: string, values?: unknown[]) => Promise<unknown>;
    Object.assign(pool, {
      query: (text: string, values?: unknown[]) => {
        auditValues.push(values ?? []);
        return query(text, values);
      },
    });
    const digest = await t.digest();
    const result = await purgePluginData(t.deps, { pluginId: '@idaria/channel-teams', include: [], digest, actor: ACTOR });
    assert.deepEqual(result.memory, { deleted: [], failed: ['/memories/agents/@idaria/channel-teams'] });
    assert.equal(result.objects.failed, 1);
    const after = JSON.parse(String(auditValues.at(-1)?.[5])) as { objects: { keys_left: string[] } };
    assert.deepEqual(after.objects.keys_left.sort(), ['elsewhere/3.bin', 'teams-attachments/t/c/1.png']);
    assert.ok(!t.db.log.some((s) => s.startsWith('log:') && s.includes('teams-attachments/t/c/1.png')));
  });

  it('S17: a failed follow-up audit row is reported as followup_audit_failed', async () => {
    const t = setup();
    const digest = await t.digest();
    t.db.failFollowupAudit = true;
    const result = await purgePluginData(t.deps, { pluginId: 'x', include: [], digest, actor: ACTOR });
    assert.equal(result.followup_audit_failed, true);
  });

  it('S13: an unreadable memory store is carried into the result and deletes nothing', async () => {
    const t = setup();
    const digest = await (async () => {
      const inv = await readPluginDataInventory(
        await t.deps.pool.connect(),
        'x',
        [],
        await t.deps.context(),
        { trees: [], invalid_claims: [], unavailable: true },
      );
      t.db.log.length = 0;
      return inventoryDigest(inv);
    })();
    const result = await purgePluginData(
      { ...t.deps, memoryStore: () => undefined },
      { pluginId: 'x', include: [], digest, actor: ACTOR },
    );
    assert.equal(result.memory_unavailable, true);
    assert.deepEqual(t.memory.deleted, []);
    assert.ok(t.db.log.some((s) => s.startsWith('log: [plugin-data] no memory store')), 'the cause is logged');
  });
});
