/**
 * #2574 (ADR 0425, D3) — delete what an uninstalled plugin left behind.
 *
 * Before the transaction: the known ids must be complete (S9,
 * `plugin_data.known_ids_incomplete`), and the
 * memory trees are read (S16). Then ONE transaction for every SQL part,
 * under the plugin's namespace lock (`PLUGIN_NAMESPACE_LOCK_NS`, which the
 * migration runner and the archetype setup take too) and its ledger lock,
 * with the migration runner's lock and statement budgets:
 *
 *   1. locks; "not installed" and "no SQL grant" checked again;
 *   2. the inventory read again (rule b from the ledger as it is now),
 *      the selection checked, the digest compared with the preview;
 *   3. no object outside the archetype schema may depend on it (S10);
 *   4. the `plugin.data_purge` audit row — inside the transaction, so a
 *      purge that cannot be recorded deletes nothing;
 *   5. object keys collected, then DROP / TRUNCATE / archetype drops, then
 *      the plugin's rows of `plugin_person_data_declarations` (ADR 0426 D2:
 *      the declaration outlives the uninstall and goes only with the data)
 *      and its rows of `plugin_kept_object_key_prefixes` (ADR 0446: the
 *      prefixes recorded at uninstall, read for step 5's object keys);
 *   6. COMMIT. A COMMIT that fails is `outcome_unknown`, never "nothing
 *      deleted" (S11).
 *
 * After the commit, best effort and reported: memory trees, object files,
 * and a second `plugin.data_purge` row with that outcome (the keys left in
 * place are named there, the admin-only trail, never in a log).
 */

import type { MemoryStore } from '@idaria/plugin-api';
import type { Pool, PoolClient } from 'pg';

import { auditInsertStatement, type AuditActor } from '../auth/adminAuditLog.js';
import { checkIncludes } from './pluginDataAttribution.js';
import { foreignDependentsOfSchema, ownedOutsideSchema } from './pluginDataCatalogReads.js';
import { messageOf, sqlstateOf } from './pluginDataErrors.js';
import {
  DECLARATION_TABLE,
  dropsArchetype,
  includableOf,
  inventoryDigest,
  readPluginDataInventory,
  readPluginMemory,
  type InventoryContext,
  type MemoryReading,
  type PluginDataInventory,
} from './pluginDataInventory.js';
import { deleteKeptObjectKeyPrefixes, readKeptObjectKeyPrefixes } from './keptObjectKeyPrefixes.js';
import { deletePluginMemoryTrees, type MemoryDeleteOutcome } from './pluginDataMemory.js';
import {
  collectObjectKeys,
  deleteObjects,
  type ObjectDeleteOutcome,
  type ObjectDeleter,
  type ObjectKeyPlan,
} from './pluginDataObjects.js';
import { archetypeDropStatements, dropStatements, purgeTargets, truncateStatement } from './pluginDataStatements.js';
import {
  PLUGIN_MIGRATION_LOCK_NS,
  PLUGIN_MIGRATION_LOCK_WAIT_MS,
  PLUGIN_MIGRATION_STATEMENT_TIMEOUT_MS,
  PLUGIN_NAMESPACE_LOCK_NS,
  pluginNamespaceLockKey,
} from './pluginMigrations.js';

export type { ObjectDeleter, ObjectDeleteOutcome } from './pluginDataObjects.js';

export type PurgeErrorCode =
  | 'plugin_data.installed'
  | 'plugin_data.sql_granted'
  | 'plugin_data.inventory_changed'
  | 'plugin_data.include_invalid'
  | 'plugin_data.other_plugin_installed'
  | 'plugin_data.busy'
  | 'plugin_data.timeout'
  | 'plugin_data.database_rights_missing'
  | 'plugin_data.dependent_objects'
  | 'plugin_data.audit_failed'
  | 'plugin_data.known_ids_incomplete'
  | 'plugin_data.declarations_pending'
  | 'plugin_data.outcome_unknown'
  | 'plugin_data.purge_failed';

const STATUS_OF: Readonly<Record<PurgeErrorCode, number>> = {
  'plugin_data.installed': 409,
  'plugin_data.sql_granted': 409,
  'plugin_data.inventory_changed': 409,
  'plugin_data.include_invalid': 409,
  'plugin_data.other_plugin_installed': 409,
  'plugin_data.busy': 409,
  'plugin_data.timeout': 503,
  'plugin_data.database_rights_missing': 503,
  'plugin_data.dependent_objects': 409,
  'plugin_data.audit_failed': 500,
  'plugin_data.known_ids_incomplete': 503,
  'plugin_data.declarations_pending': 409,
  'plugin_data.outcome_unknown': 500,
  'plugin_data.purge_failed': 500,
};

const CODE_OF_SQLSTATE: Readonly<Record<string, PurgeErrorCode>> = {
  '55P03': 'plugin_data.busy',
  '57014': 'plugin_data.timeout',
  '42501': 'plugin_data.database_rights_missing',
  '2BP01': 'plugin_data.dependent_objects',
  '23503': 'plugin_data.dependent_objects',
};
/** TRUNCATE of a table another table still references (no CASCADE). */
const TRUNCATE_REFERENCED_SQLSTATE = '0A000';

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

export interface PurgeResult {
  readonly plugin_id: string;
  readonly dropped: readonly string[];
  readonly emptied_kernel_tables: readonly string[];
  readonly archetype_dropped: boolean;
  readonly memory: MemoryDeleteOutcome;
  /** The memory store could not be read or reached: no tree was deleted. */
  readonly memory_unavailable?: true;
  readonly objects: ObjectDeleteOutcome;
  /** Rows of `plugin_person_data_declarations` deleted with the data (ADR 0426 D2). */
  readonly person_data_declarations_deleted: number;
  /** The second audit row (memory and object outcome) could not be written. */
  readonly followup_audit_failed?: true;
}

export interface PurgeDeps {
  readonly pool: Pool;
  readonly context: () => Promise<InventoryContext>;
  readonly isInstalled: (id: string) => boolean;
  readonly memoryStore: () => MemoryStore | undefined;
  /** The attachment object store (ADR-0115); `delete` is optional on it. */
  readonly objectStore: () => ObjectDeleter | undefined;
  /** The current attachment prefix (`TEAMS_ATTACHMENT_KEY_PREFIX` once the
   *  plugin is gone); with the prefixes recorded at its uninstall (ADR 0446),
   *  only keys under one of them are deleted. */
  readonly objectKeyPrefix: string;
  readonly log: (msg: string) => void;
}

export interface PurgeRequest {
  readonly pluginId: string;
  readonly include: readonly string[];
  /** Digest the preview token carries. */
  readonly digest: string;
  readonly actor: AuditActor;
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

async function checkSelection(
  client: PoolClient,
  deps: PurgeDeps,
  req: PurgeRequest,
  inv: PluginDataInventory,
): Promise<void> {
  const refusal = checkIncludes(inv.include, includableOf(inv), deps.isInstalled);
  if (refusal) {
    throw new PluginDataPurgeError(
      refusal.code === 'other_plugin_installed' ? 'plugin_data.other_plugin_installed' : 'plugin_data.include_invalid',
    );
  }
  if (inventoryDigest(inv) !== req.digest) throw new PluginDataPurgeError('plugin_data.inventory_changed');
  if (dropsArchetype(inv) && inv.archetype.schema_exists) {
    const dependents = await foreignDependentsOfSchema(client, inv.archetype.schema);
    if (dependents.length > 0) {
      deps.log(`[plugin-data] ${req.pluginId}: ${String(dependents.length)} object(s) outside ${inv.archetype.schema} depend on it: ${dependents.join('; ')}`);
      throw new PluginDataPurgeError('plugin_data.dependent_objects');
    }
  }
  if (dropsArchetype(inv)) {
    const owned = await ownedOutsideSchema(client, inv.archetype.roles, inv.archetype.schema);
    if (owned.length > 0) {
      deps.log(`[plugin-data] ${req.pluginId}: the archetype roles own ${String(owned.length)} object(s) outside ${inv.archetype.schema}: ${owned.join('; ')}`);
      throw new PluginDataPurgeError('plugin_data.dependent_objects');
    }
  }
}

async function writeAuditRow(client: PoolClient, deps: PurgeDeps, req: PurgeRequest, inv: PluginDataInventory): Promise<void> {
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
}

/** ADR 0426 D2 — the plugin's stored person-data declarations go with its
 *  data, in the same transaction, by the predicate the inventory counted. */
async function deleteDeclarations(client: PoolClient, pluginId: string): Promise<number> {
  const present = await client.query<{ ok: boolean }>(
    `SELECT to_regclass('${DECLARATION_TABLE}') IS NOT NULL AS ok`,
  );
  if (present.rows[0]?.ok !== true) return 0;
  const res = await client.query(`DELETE FROM ${DECLARATION_TABLE} WHERE plugin_id = $1`, [pluginId]);
  return res.rowCount ?? 0;
}

/** The destructive statements; returns how many declaration rows went. */
async function runDeletes(client: PoolClient, inv: PluginDataInventory): Promise<number> {
  for (const statement of dropStatements(purgeTargets(inv))) await client.query(statement);
  const truncate = truncateStatement(inv);
  if (truncate) {
    try {
      await client.query(truncate);
    } catch (err) {
      if (sqlstateOf(err) === TRUNCATE_REFERENCED_SQLSTATE) throw new PluginDataPurgeError('plugin_data.dependent_objects');
      throw err;
    }
  }
  for (const statement of archetypeDropStatements(inv)) await client.query(statement);
  const declarations = await deleteDeclarations(client, inv.plugin_id);
  await deleteKeptObjectKeyPrefixes(client, inv.plugin_id);
  return declarations;
}

/** What the SQL part did, for the after-commit part and the result. */
interface SqlPart {
  readonly inv: PluginDataInventory;
  readonly objects: ObjectKeyPlan;
  /** Rows of `plugin_person_data_declarations` deleted. */
  readonly declarations: number;
}

/** Steps 1–5 on one client. Returns what the after-commit part needs. */
async function runSqlPart(
  client: PoolClient,
  deps: PurgeDeps,
  req: PurgeRequest,
  ctx: InventoryContext,
  memory: MemoryReading,
): Promise<SqlPart> {
  await takeLocks(client, req.pluginId, ctx);
  if (deps.isInstalled(req.pluginId)) throw new PluginDataPurgeError('plugin_data.installed');
  if (await hasSqlGrantRow(client, req.pluginId)) throw new PluginDataPurgeError('plugin_data.sql_granted');
  const inv = await readPluginDataInventory(
    client,
    req.pluginId,
    req.include,
    { ...ctx, statementTimeoutMs: PLUGIN_MIGRATION_STATEMENT_TIMEOUT_MS, exactCounts: true },
    memory,
  );
  await checkSelection(client, deps, req, inv);
  await writeAuditRow(client, deps, req, inv);
  // ADR 0446 — the current prefix and those recorded at the plugin's uninstall.
  const prefixes = [deps.objectKeyPrefix, ...(await readKeptObjectKeyPrefixes(client, req.pluginId))];
  const objects = await collectObjectKeys(client, inv, prefixes);
  // The registry is not transactional and not every install path takes the
  // lock: ask again right before anything is dropped (rolls back the audit row).
  if (deps.isInstalled(req.pluginId)) throw new PluginDataPurgeError('plugin_data.installed');
  const declarations = await runDeletes(client, inv);
  return { inv, objects, declarations };
}

function asPurgeError(err: unknown, pluginId: string, log: (msg: string) => void): PluginDataPurgeError {
  if (err instanceof PluginDataPurgeError) return err;
  const sqlstate = sqlstateOf(err);
  const code = sqlstate ? CODE_OF_SQLSTATE[sqlstate] : undefined;
  log(`[plugin-data] purge of ${pluginId} rolled back (${sqlstate ?? 'no sqlstate'}): ${messageOf(err)}`);
  return new PluginDataPurgeError(code ?? 'plugin_data.purge_failed');
}

/** The SQL part in its transaction. A client whose ROLLBACK or COMMIT failed
 *  is destroyed, not returned to the pool. */
async function runTransaction(
  deps: PurgeDeps,
  req: PurgeRequest,
  ctx: InventoryContext,
  memory: MemoryReading,
): Promise<SqlPart> {
  const client = await deps.pool.connect();
  let broken: Error | undefined;
  try {
    await client.query('BEGIN');
    let part: SqlPart;
    try {
      part = await runSqlPart(client, deps, req, ctx, memory);
    } catch (err) {
      await client.query('ROLLBACK').catch((rollbackErr: unknown) => {
        broken = rollbackErr instanceof Error ? rollbackErr : new Error(messageOf(rollbackErr));
      });
      throw asPurgeError(err, req.pluginId, deps.log);
    }
    try {
      await client.query('COMMIT');
    } catch (err) {
      broken = err instanceof Error ? err : new Error(messageOf(err));
      deps.log(`[plugin-data] COMMIT of the purge of ${req.pluginId} failed, outcome unknown: ${messageOf(err)}`);
      throw new PluginDataPurgeError('plugin_data.outcome_unknown');
    }
    return part;
  } finally {
    client.release(broken);
  }
}

async function deleteMemory(
  deps: PurgeDeps,
  inv: PluginDataInventory,
): Promise<{ memory: MemoryDeleteOutcome; unavailable: boolean }> {
  if (inv.memory_unavailable) return { memory: { deleted: [], failed: [] }, unavailable: true };
  if (inv.memory.length === 0) return { memory: { deleted: [], failed: [] }, unavailable: false };
  // After the commit no lock is held: a plugin installed meanwhile keeps its trees.
  if (deps.isInstalled(inv.plugin_id)) {
    deps.log(`[plugin-data] ${inv.plugin_id} was installed during the purge: ${String(inv.memory.length)} memory tree(s) kept`);
    return { memory: { deleted: [], failed: inv.memory.map((t) => t.path) }, unavailable: false };
  }
  const store = deps.memoryStore();
  if (!store) {
    deps.log(`[plugin-data] the memory store went away: ${String(inv.memory.length)} tree(s) of ${inv.plugin_id} not deleted`);
    return { memory: { deleted: [], failed: inv.memory.map((t) => t.path) }, unavailable: true };
  }
  return { memory: await deletePluginMemoryTrees(store, inv.memory, deps.log), unavailable: false };
}

/** Run a purge. Throws {@link PluginDataPurgeError} on refusal or failure. */
export async function purgePluginData(deps: PurgeDeps, req: PurgeRequest): Promise<PurgeResult> {
  // Read the packages' migration files and the memory trees before the
  // transaction: no file or memory I/O while the locks are held.
  const ctx = await deps.context();
  if (!ctx.knownIdsComplete) {
    deps.log(`[plugin-data] purge of ${req.pluginId} refused: a known-id source could not be read`);
    throw new PluginDataPurgeError('plugin_data.known_ids_incomplete');
  }
  // ADR 0426 D2 — the lazy store still keeps this plugin's newest declaration
  // unwritten. Deleting the rows now would let that write recreate them after
  // the purge. Refused, not discarded: `list()` retries the write on every
  // read, so this clears on its own unless the table cannot be written, and
  // then the purge's own DELETE would fail as well.
  if (ctx.declarationsPending?.includes(req.pluginId)) {
    deps.log(`[plugin-data] purge of ${req.pluginId} refused: its person-data declaration is not stored yet`);
    throw new PluginDataPurgeError('plugin_data.declarations_pending');
  }
  const memoryReading = await readPluginMemory(deps.memoryStore(), req.pluginId, deps.log);
  const { inv, objects: plan, declarations } = await runTransaction(deps, req, ctx, memoryReading);

  const { memory, unavailable } = await deleteMemory(deps, inv);
  const { outcome: objects, keysLeft } = await deleteObjects(deps.objectStore(), plan, deps.log);
  const result: PurgeResult = {
    plugin_id: req.pluginId,
    dropped: purgeTargets(inv).map((r) => r.name).sort(),
    emptied_kernel_tables: inv.kernel_tables.map((t) => t.name),
    archetype_dropped: dropsArchetype(inv),
    memory,
    ...(unavailable ? { memory_unavailable: true as const } : {}),
    objects,
    person_data_declarations_deleted: declarations,
  };
  const followup = auditInsertStatement({
    actor: req.actor,
    action: 'plugin.data_purge',
    target: `plugin:${req.pluginId}`,
    after: {
      phase: 'after_commit',
      memory,
      memory_unavailable: unavailable,
      objects: { ...objects, keys_left: keysLeft },
      person_data_declarations_deleted: declarations,
    },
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
      `${String(declarations)} person-data declaration row(s), ` +
      `memory ${String(memory.deleted.length)} deleted / ${String(memory.failed.length)} failed${unavailable ? ' (store unavailable)' : ''}, ` +
      `objects ${String(objects.deleted)} deleted / ${String(objects.failed)} failed / ${String(objects.not_deleted)} kept / ${String(objects.skipped)} skipped`,
  );
  return result;
}
