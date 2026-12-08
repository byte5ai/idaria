/**
 * #2574 (ADR 0425, D3) — delete what an uninstalled plugin left behind.
 *
 * ONE transaction for every SQL part, under the plugin's namespace lock
 * (`PLUGIN_NAMESPACE_LOCK_NS`, which the migration runner takes too) and its
 * ledger lock, with the migration runner's lock and statement budgets:
 *
 *   1. locks; "not installed" and "no SQL grant" checked again;
 *   2. the inventory read again, compared with the previewed digest;
 *   3. the `plugin.data_purge` audit row — inside the transaction, so a purge
 *      that cannot be recorded deletes nothing;
 *   4. the object keys of owned kernel rows collected, then DROP / DELETE;
 *   5. COMMIT.
 *
 * After the commit, best effort and reported: the memory trees, the object
 * files, and a second `plugin.data_purge` row with that outcome.
 *
 * Errors roll back and map to a stable code. Database text never reaches the
 * caller; it is logged.
 */

import type { MemoryStore } from '@idaria/plugin-api';
import type { Pool, PoolClient } from 'pg';

import { auditInsertStatement, type AuditActor } from '../auth/adminAuditLog.js';
import { checkIncludes, type CountedRelation } from './pluginDataAttribution.js';
import {
  dropsArchetype,
  inventoryDigest,
  OBJECT_KEY_COLUMNS,
  readPluginDataInventory,
  type InventoryContext,
  type PluginDataInventory,
} from './pluginDataInventory.js';
import { deletePluginMemoryTrees, type MemoryDeleteOutcome } from './pluginDataMemory.js';
import { SHARED_SCHEMA } from './pluginDataMigrationScan.js';
import {
  PLUGIN_MIGRATION_LOCK_NS,
  PLUGIN_MIGRATION_LOCK_WAIT_MS,
  PLUGIN_MIGRATION_STATEMENT_TIMEOUT_MS,
  PLUGIN_NAMESPACE_LOCK_NS,
  pluginNamespaceLockKey,
  quoteIdentifier as q,
} from './pluginMigrations.js';
import { archetypeDatabaseNames } from './archetypeDatabase.js';

export type PurgeErrorCode =
  | 'plugin_data.installed'
  | 'plugin_data.sql_granted'
  | 'plugin_data.inventory_changed'
  | 'plugin_data.include_invalid'
  | 'plugin_data.busy'
  | 'plugin_data.timeout'
  | 'plugin_data.database_rights_missing'
  | 'plugin_data.dependent_objects'
  | 'plugin_data.audit_failed'
  | 'plugin_data.purge_failed';

const STATUS_OF: Readonly<Record<PurgeErrorCode, number>> = {
  'plugin_data.installed': 409,
  'plugin_data.sql_granted': 409,
  'plugin_data.inventory_changed': 409,
  'plugin_data.include_invalid': 409,
  'plugin_data.busy': 409,
  'plugin_data.timeout': 503,
  'plugin_data.database_rights_missing': 503,
  'plugin_data.dependent_objects': 409,
  'plugin_data.audit_failed': 500,
  'plugin_data.purge_failed': 500,
};

const CODE_OF_SQLSTATE: Readonly<Record<string, PurgeErrorCode>> = {
  '55P03': 'plugin_data.busy',
  '57014': 'plugin_data.timeout',
  '42501': 'plugin_data.database_rights_missing',
  '2BP01': 'plugin_data.dependent_objects',
};

/** A refusal or failure the route answers with `{ code }`. */
export class PluginDataPurgeError extends Error {
  readonly code: PurgeErrorCode;
  readonly status: number;
  constructor(code: PurgeErrorCode) {
    super(code);
    this.name = 'PluginDataPurgeError';
    this.code = code;
    this.status = STATUS_OF[code];
  }
}

export interface ObjectDeleteOutcome {
  readonly deleted: number;
  readonly failed: number;
  /** Keys left in place because the kernel has no object store that deletes. */
  readonly not_deleted: number;
}

export interface PurgeResult {
  readonly plugin_id: string;
  readonly dropped: readonly string[];
  readonly emptied_kernel_tables: readonly string[];
  readonly archetype_dropped: boolean;
  readonly memory: MemoryDeleteOutcome;
  readonly objects: ObjectDeleteOutcome;
  /** The second audit row (memory and object outcome) could not be written. */
  readonly followup_audit_failed?: true;
}

export interface ObjectDeleter {
  delete?(key: string): Promise<void>;
}

export interface PurgeDeps {
  readonly pool: Pool;
  readonly context: () => Promise<InventoryContext>;
  readonly isInstalled: (id: string) => boolean;
  readonly memoryStore: () => MemoryStore | undefined;
  /** The attachment object store (ADR-0115); `delete` is optional on it. */
  readonly objectStore: () => ObjectDeleter | undefined;
  readonly log: (msg: string) => void;
}

export interface PurgeRequest {
  readonly pluginId: string;
  readonly include: readonly string[];
  /** Digest the preview token carries. */
  readonly digest: string;
  readonly actor: AuditActor;
}

const DROP_KEYWORD: Readonly<Record<CountedRelation['kind'], string>> = {
  view: 'VIEW',
  materialized_view: 'MATERIALIZED VIEW',
  table: 'TABLE',
  partitioned_table: 'TABLE',
  sequence: 'SEQUENCE',
};
/** Views before the tables they read, sequences last. */
const DROP_ORDER = ['VIEW', 'MATERIALIZED VIEW', 'TABLE', 'SEQUENCE'] as const;

/** The DROP statements for the shared-schema relations a purge removes. */
export function dropStatements(targets: readonly CountedRelation[]): string[] {
  const statements: string[] = [];
  for (const keyword of DROP_ORDER) {
    const names = targets.filter((t) => DROP_KEYWORD[t.kind] === keyword).map((t) => t.name).sort();
    if (names.length === 0) continue;
    statements.push(`DROP ${keyword} ${names.map((n) => `${q(SHARED_SCHEMA)}.${q(n)}`).join(', ')}`);
  }
  return statements;
}

/** Relations of the inventory the purge drops: attributed plus included. */
export function purgeTargets(inv: PluginDataInventory): CountedRelation[] {
  const included = new Set(inv.include);
  return [...inv.relations, ...inv.unattributed.filter((r) => included.has(r.name))];
}

/**
 * The archetype schema and roles. The schema belongs to the migration role,
 * whose membership the kernel holds without INHERIT (`archetypeDatabase.ts`),
 * so it acts as that role to drop it; each role is dropped after its grants
 * (`DROP OWNED BY`, run as the role itself). Without the rights for any of
 * it, Postgres raises 42501 and the whole transaction is rolled back.
 */
export function archetypeDropStatements(inv: PluginDataInventory): string[] {
  if (!dropsArchetype(inv)) return [];
  const { migrationRole } = archetypeDatabaseNames(inv.plugin_id);
  const actAs = (role: string): string => `GRANT ${q(role)} TO CURRENT_USER WITH SET TRUE, INHERIT FALSE`;
  const statements: string[] = [];
  const roles = inv.archetype.roles;
  if (inv.archetype.schema_exists) {
    if (roles.includes(migrationRole)) {
      statements.push(actAs(migrationRole), `SET LOCAL ROLE ${q(migrationRole)}`);
      statements.push(`DROP SCHEMA ${q(inv.archetype.schema)} CASCADE`, 'RESET ROLE');
    } else {
      statements.push(`DROP SCHEMA ${q(inv.archetype.schema)} CASCADE`);
    }
  }
  for (const role of roles) {
    statements.push(actAs(role), `SET LOCAL ROLE ${q(role)}`, `DROP OWNED BY ${q(role)}`, 'RESET ROLE');
    statements.push(`DROP ROLE ${q(role)}`);
  }
  return statements;
}

async function hasSqlGrantRow(client: PoolClient, pluginId: string): Promise<boolean> {
  const table = await client.query<{ present: boolean }>(
    "SELECT to_regclass('public.plugin_sql_grants') IS NOT NULL AS present",
  );
  if (table.rows[0]?.present !== true) return false;
  const row = await client.query('SELECT 1 FROM public.plugin_sql_grants WHERE plugin_id = $1', [pluginId]);
  return (row.rowCount ?? 0) > 0;
}

async function takeLocks(client: PoolClient, pluginId: string, ctx: InventoryContext): Promise<void> {
  await client.query(`SET LOCAL lock_timeout = '${String(PLUGIN_MIGRATION_LOCK_WAIT_MS)}ms'`);
  await client.query(`SET LOCAL statement_timeout = '${String(PLUGIN_MIGRATION_STATEMENT_TIMEOUT_MS)}ms'`);
  await client.query('SELECT pg_advisory_xact_lock($1::int, hashtext($2)::int)', [
    PLUGIN_NAMESPACE_LOCK_NS,
    pluginNamespaceLockKey(pluginId),
  ]);
  // A replica that predates the namespace lock serialises on the ledger only.
  const ledger = ctx.evidence.get(pluginId)?.ledger;
  if (ledger) {
    await client.query('SELECT pg_advisory_xact_lock($1::int, hashtext($2)::int)', [PLUGIN_MIGRATION_LOCK_NS, ledger]);
  }
}

async function collectObjectKeys(client: PoolClient, inv: PluginDataInventory): Promise<string[]> {
  const keys: string[] = [];
  for (const table of inv.kernel_tables) {
    const column = OBJECT_KEY_COLUMNS[table.name];
    if (!column) continue;
    const res = await client.query<{ k: string }>(
      `SELECT ${q(column)} AS k FROM ${q(SHARED_SCHEMA)}.${q(table.name)} WHERE ${q(column)} IS NOT NULL`,
    );
    keys.push(...res.rows.map((r) => r.k));
  }
  return keys;
}

/** Steps 1–5 on one client. Returns what the after-commit part needs. */
async function runSqlPart(
  client: PoolClient,
  deps: PurgeDeps,
  req: PurgeRequest,
  ctx: InventoryContext,
): Promise<{ inv: PluginDataInventory; objectKeys: string[] }> {
  await takeLocks(client, req.pluginId, ctx);
  if (deps.isInstalled(req.pluginId)) throw new PluginDataPurgeError('plugin_data.installed');
  if (await hasSqlGrantRow(client, req.pluginId)) throw new PluginDataPurgeError('plugin_data.sql_granted');
  const inv = await readPluginDataInventory(client, req.pluginId, req.include, {
    ...ctx,
    statementTimeoutMs: PLUGIN_MIGRATION_STATEMENT_TIMEOUT_MS,
  });
  if (checkIncludes(inv.include, inv.unattributed, deps.isInstalled)) {
    throw new PluginDataPurgeError('plugin_data.include_invalid');
  }
  if (inventoryDigest(inv) !== req.digest) throw new PluginDataPurgeError('plugin_data.inventory_changed');

  const audit = auditInsertStatement({
    actor: req.actor,
    action: 'plugin.data_purge',
    target: `plugin:${req.pluginId}`,
    before: inv,
    after: { phase: 'sql', include: inv.include },
  });
  try {
    await client.query(audit.text, audit.values);
  } catch (err) {
    deps.log(`[plugin-data] audit row for ${req.pluginId} failed, nothing deleted: ${messageOf(err)}`);
    throw new PluginDataPurgeError('plugin_data.audit_failed');
  }

  const objectKeys = await collectObjectKeys(client, inv);
  for (const statement of dropStatements(purgeTargets(inv))) await client.query(statement);
  for (const table of inv.kernel_tables) {
    await client.query(`DELETE FROM ${q(SHARED_SCHEMA)}.${q(table.name)}`);
  }
  for (const statement of archetypeDropStatements(inv)) await client.query(statement);
  return { inv, objectKeys };
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function asPurgeError(err: unknown, pluginId: string, log: (msg: string) => void): PluginDataPurgeError {
  if (err instanceof PluginDataPurgeError) return err;
  const sqlstate = (err as { code?: unknown } | null)?.code;
  const code = typeof sqlstate === 'string' ? CODE_OF_SQLSTATE[sqlstate] : undefined;
  log(`[plugin-data] purge of ${pluginId} rolled back (${String(sqlstate ?? 'no sqlstate')}): ${messageOf(err)}`);
  return new PluginDataPurgeError(code ?? 'plugin_data.purge_failed');
}

async function deleteObjects(deps: PurgeDeps, keys: readonly string[]): Promise<ObjectDeleteOutcome> {
  if (keys.length === 0) return { deleted: 0, failed: 0, not_deleted: 0 };
  const store = deps.objectStore();
  if (!store?.delete) {
    deps.log(`[plugin-data] ${String(keys.length)} object file(s) left in place: no attachment store that deletes`);
    return { deleted: 0, failed: 0, not_deleted: keys.length };
  }
  let deleted = 0;
  let failed = 0;
  for (const key of keys) {
    try {
      await store.delete(key);
      deleted += 1;
    } catch (err) {
      failed += 1;
      deps.log(`[plugin-data] could not delete object ${key}: ${messageOf(err)}`);
    }
  }
  return { deleted, failed, not_deleted: 0 };
}

async function deleteMemory(deps: PurgeDeps, inv: PluginDataInventory): Promise<MemoryDeleteOutcome> {
  if (inv.memory.length === 0) return { deleted: [], failed: [] };
  const store = deps.memoryStore();
  if (!store) return { deleted: [], failed: inv.memory.map((t) => t.path) };
  return deletePluginMemoryTrees(store, inv.memory, deps.log);
}

/** Run a purge. Throws {@link PluginDataPurgeError} on refusal or failure. */
export async function purgePluginData(deps: PurgeDeps, req: PurgeRequest): Promise<PurgeResult> {
  // Read the packages' migration files before the transaction: no file I/O
  // while the locks are held.
  const ctx = await deps.context();
  const client = await deps.pool.connect();
  let sqlPart: { inv: PluginDataInventory; objectKeys: string[] };
  try {
    await client.query('BEGIN');
    try {
      sqlPart = await runSqlPart(client, deps, req, ctx);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw asPurgeError(err, req.pluginId, deps.log);
    }
  } finally {
    client.release();
  }

  const { inv, objectKeys } = sqlPart;
  const memory = await deleteMemory(deps, inv);
  const objects = await deleteObjects(deps, objectKeys);
  const result: PurgeResult = {
    plugin_id: req.pluginId,
    dropped: purgeTargets(inv).map((r) => r.name).sort(),
    emptied_kernel_tables: inv.kernel_tables.map((t) => t.name),
    archetype_dropped: dropsArchetype(inv),
    memory,
    objects,
  };
  const followup = auditInsertStatement({
    actor: req.actor,
    action: 'plugin.data_purge',
    target: `plugin:${req.pluginId}`,
    after: { phase: 'after_commit', memory, objects },
  });
  try {
    await deps.pool.query(followup.text, followup.values);
  } catch (err) {
    deps.log(`[plugin-data] follow-up audit row for ${req.pluginId} failed: ${messageOf(err)}`);
    return { ...result, followup_audit_failed: true };
  }
  deps.log(
    `[plugin-data] purged ${req.pluginId}: ${String(result.dropped.length)} relation(s), ` +
      `${String(result.emptied_kernel_tables.length)} kernel table(s) emptied, archetype ${result.archetype_dropped ? 'dropped' : 'none'}, ` +
      `memory ${String(memory.deleted.length)} deleted / ${String(memory.failed.length)} failed, ` +
      `objects ${String(objects.deleted)} deleted / ${String(objects.failed)} failed / ${String(objects.not_deleted)} kept`,
  );
  return result;
}
