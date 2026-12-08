/**
 * ADR 0426 D4/D5 — the plugin layer of a user purge.
 *
 * `plan` resolves the stored declarations (and the kernel's own, for the
 * plugin-owned kernel tables) against the live database and counts the
 * matching rows; the preview shows it, the delete resolves it again
 * (ADR 0120). `execute` runs it as the FIRST layer of the purge, in ONE
 * transaction over every plugin and table, under each plugin's namespace and
 * ledger locks and the migration runner's timeouts. A failing statement rolls
 * the whole layer back and throws {@link PluginDataPurgeError}; the route then
 * stops the purge before any other layer deleted anything (owner decision 4).
 *
 * The pseudonym of `anonymize` is one random value per run, the same in every
 * table, and is written nowhere else: not into the result, the audit row or a
 * log. Errors name the plugin, table and SQLSTATE only, never a value.
 *
 * Object-store files behind `teams_attachments.storage_key` (the kernel's
 * declaration, D5) are collected inside the transaction and deleted after the
 * commit with the rules of ADR 0425 D1: only keys under the Teams attachment
 * prefix, none a kernel row still references. Keys left in place are returned
 * for the audit row.
 */

import type { Pool, PoolClient } from 'pg';

import { ARCHETYPE_DATABASE_LOCK_NS, archetypeDatabaseNames } from '../platform/archetypeDatabase.js';
import type { KernelTableDeclaration } from '../platform/kernelPersonData.js';
import type { PersonDataDeclarationStore } from '../platform/personDataDeclarationStore.js';
import {
  PLUGIN_MIGRATION_LOCK_NS,
  PLUGIN_MIGRATION_LOCK_WAIT_MS,
  PLUGIN_MIGRATION_STATEMENT_TIMEOUT_MS,
  quoteIdentifier as q,
} from '../platform/pluginMigrations.js';
import type { PersonValueSets } from './personIdentityValues.js';
import {
  SHARED_SCHEMA,
  resolvePluginDataReach,
  type FreeTextNote,
  type KnownSqlPlugin,
  type PluginTableTarget,
  type UndeclaredPlugin,
  type UnreachableTable,
} from './pluginPersonDataCatalog.js';
import {
  anonymizeStatement,
  countStatement,
  deleteStatement,
  newPseudonym,
  uniqueConflictStatement,
  type Statement,
} from './pluginPersonDataSql.js';

/** Budget of one count in a preview; a slower table is reported as not counted. */
export const PLUGIN_PURGE_COUNT_TIMEOUT_MS = 5_000;

/** `code` of the error that stops a purge in its plugin layer. */
export const PLUGIN_DATA_PURGE_FAILED = 'plugin_data_purge_failed';

/** `code` when a lock the plugin layer needs is held elsewhere (a migration,
 *  a plugin data purge, a plugin's own transaction): HTTP 409, try again. */
export const PLUGIN_DATA_BUSY = 'plugin_data_busy';

/** SQLSTATE `lock_not_available`: `lock_timeout` ran out. */
const LOCK_NOT_AVAILABLE = '55P03';

/** Kernel rows that keep an object alive (ADR 0425 D1). */
export const OBJECT_KEY_REFERENCES: readonly { readonly table: string; readonly column: string }[] = Object.freeze([
  { table: 'datasets', column: 'source_storage_key' },
  { table: 'generated_objects', column: 'storage_key' },
  { table: 'attachment_scope_bindings', column: 'storage_key' },
  { table: 'teams_attachments', column: 'storage_key' },
]);

export interface PluginTableCount {
  readonly pluginId: string;
  readonly table: string;
  readonly action: 'delete' | 'anonymize';
  /** `null`: the count ran out of its budget (the delete still runs). */
  readonly rows: number | null;
  readonly withdrawn?: boolean;
}

/** A count of the plan that failed. */
export interface PluginCountFailure {
  readonly pluginId: string;
  readonly table: string;
  /** The SQLSTATE class (`57` cancel/timeout, `42` privilege, …); never a value. */
  readonly sqlStateClass: string;
}

export interface PluginDataPlan {
  readonly targets: readonly PluginTableTarget[];
  readonly counts: readonly PluginTableCount[];
  readonly unreachable: readonly UnreachableTable[];
  readonly undeclared: readonly UndeclaredPlugin[];
  readonly freeText: readonly FreeTextNote[];
  /** Counts that failed (`plugin_count_failed`); the delete still runs. */
  readonly countFailures: readonly PluginCountFailure[];
  /** Plugins whose current declaration is not stored yet (the write is kept
   *  or failed, `personDataDeclarationStore.ts`): the plan used what is
   *  stored for them, which may be older or missing
   *  (`plugin_data_declarations_pending`). */
  readonly pendingDeclarations: readonly string[];
}

export interface PluginDataOutcome {
  readonly tables: readonly PluginTableCount[];
  readonly rowsDeleted: number;
  readonly rowsAnonymized: number;
  readonly filesDeleted: number;
  /** How many object files stay (outside the prefix, still referenced, delete
   *  failed). A number: the keys carry conversation ids. */
  readonly filesLeft: number;
}

/** The step of the plugin layer that failed. */
export type PluginDataPurgeStep =
  /** Taking a plugin's namespace or ledger lock (`table` names the lock). */
  | 'lock'
  /** Acting as an own-database plugin's migration role (`table` names the role). */
  | 'role'
  /** The transaction itself (`BEGIN`, a `SET LOCAL`, `COMMIT`). */
  | 'transaction'
  /** A declared table's `DELETE` / `UPDATE`. */
  | 'table'
  /** Reading which kernel rows still reference an object key (`table` is that kernel table). */
  | 'object_references';

const PURGE_STEP_WORDING: Readonly<Record<PluginDataPurgeStep, (name: string) => string>> = {
  lock: (name) => `waiting for its ${name}`,
  role: (name) => `acting as its ${name}`,
  transaction: () => 'the transaction',
  table: (name) => `table '${name}'`,
  object_references: (name) => `reading object references in '${name}'`,
};

export class PluginDataPurgeError extends Error {
  public readonly code: typeof PLUGIN_DATA_PURGE_FAILED | typeof PLUGIN_DATA_BUSY;
  constructor(
    public readonly pluginId: string,
    public readonly table: string,
    public readonly sqlState: string,
    public readonly step: PluginDataPurgeStep = 'table',
  ) {
    const busy = sqlState === LOCK_NOT_AVAILABLE;
    const where = PURGE_STEP_WORDING[step](table);
    super(
      busy
        ? `plugin data of '${pluginId}' is busy (${where}, SQLSTATE ${sqlState}): another operation holds the lock; nothing was deleted, try again`
        : `plugin data of '${pluginId}' could not be purged at ${where} (SQLSTATE ${sqlState}); nothing was deleted`,
    );
    this.name = 'PluginDataPurgeError';
    this.code = busy ? PLUGIN_DATA_BUSY : PLUGIN_DATA_PURGE_FAILED;
  }
}

export interface ObjectDeleter {
  delete?(key: string): Promise<void>;
}

export interface PluginPersonDataDeps {
  readonly pool: Pool;
  readonly declarations: PersonDataDeclarationStore;
  /** Defaults to `KERNEL_PERSON_DATA_DECLARATIONS`. */
  readonly kernelDeclarations?: Readonly<Record<string, readonly KernelTableDeclaration[]>>;
  /** Plugins of the catalog that declare `permissions.sql`, for D6. */
  readonly knownPlugins?: () => readonly KnownSqlPlugin[];
  /** The attachment store (`tigrisStore`); resolved per run. */
  readonly objectStore?: () => ObjectDeleter | undefined;
  /** `TEAMS_ATTACHMENT_KEY_PREFIX`. */
  readonly objectKeyPrefix: string;
  readonly log?: (msg: string) => void;
  /** Defaults to `public`; tests run in a schema of their own. */
  readonly sharedSchema?: string;
}

export interface PluginPersonDataLayer {
  plan(sets: PersonValueSets): Promise<PluginDataPlan>;
  execute(plan: PluginDataPlan, sets: PersonValueSets): Promise<PluginDataOutcome>;
}

function sqlStateOf(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : 'XX000';
}

/**
 * Run one statement of a target, as the plugin's migration role when its
 * table lives in the plugin's own schema (ADR 0166: the role owns the tables;
 * the kernel's membership is `SET TRUE, INHERIT FALSE`, so without the role
 * switch every statement is refused with 42501). `RESET ROLE` afterwards, so
 * the next target and the kernel's own reads run as the kernel again.
 */
async function asTargetRole<T extends object>(client: PoolClient, target: PluginTableTarget, statement: Statement) {
  if (target.actAs) await client.query(`SET LOCAL ROLE ${q(target.actAs)}`);
  const res = await client.query<T>(statement.text, statement.values);
  if (target.actAs) await client.query('RESET ROLE');
  return res;
}

/** A read of the plan inside a savepoint: a failure (a timeout, a privilege)
 *  is reported, never fatal, and the role switch is undone with it. */
async function readInSavepoint<T extends object>(
  client: PoolClient,
  target: PluginTableTarget,
  statement: Statement,
): Promise<{ rows: T[] } | { sqlState: string }> {
  await client.query('SAVEPOINT plugin_purge_count');
  try {
    const res = await asTargetRole<T>(client, target, statement);
    await client.query('RELEASE SAVEPOINT plugin_purge_count');
    return { rows: res.rows };
  } catch (err) {
    await client.query('ROLLBACK TO SAVEPOINT plugin_purge_count');
    await client.query('RESET ROLE');
    return { sqlState: sqlStateOf(err) };
  }
}

/** The kernel holds the migration role of an own-database plugin without
 *  INHERIT (`archetypeDatabase.ts`); the grant is repeated as ADR 0425's purge
 *  does, so a membership revoked by hand fails here with 42501 and a name. */
async function grantTargetRoles(client: PoolClient, targets: readonly PluginTableTarget[]): Promise<void> {
  const roles = new Map<string, string>();
  for (const t of targets) if (t.actAs) roles.set(t.actAs, t.pluginId);
  for (const [role, pluginId] of [...roles.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    try {
      await client.query(`GRANT ${q(role)} TO CURRENT_USER WITH SET TRUE, INHERIT FALSE`);
    } catch (err) {
      throw new PluginDataPurgeError(pluginId, `migration role ${role}`, sqlStateOf(err), 'role');
    }
  }
}

/** Namespace lock, then ledger lock, per plugin in id order (ADR 0425 D3).
 *  Several plugins' locks in one transaction, always in id order: two purges
 *  wait for each other, they never deadlock. */
async function takeLocks(client: PoolClient, targets: readonly PluginTableTarget[]): Promise<void> {
  const ledgers = new Map<string, string | null>();
  for (const t of targets) if (!ledgers.get(t.pluginId)) ledgers.set(t.pluginId, t.ledger);
  for (const pluginId of [...ledgers.keys()].sort()) {
    try {
      await client.query('SELECT pg_advisory_xact_lock($1::int, hashtext($2)::int)', [
        ARCHETYPE_DATABASE_LOCK_NS,
        archetypeDatabaseNames(pluginId).schema,
      ]);
    } catch (err) {
      throw new PluginDataPurgeError(pluginId, 'namespace lock', sqlStateOf(err), 'lock');
    }
    const ledger = ledgers.get(pluginId);
    if (!ledger) continue;
    try {
      await client.query('SELECT pg_advisory_xact_lock($1::int, hashtext($2)::int)', [PLUGIN_MIGRATION_LOCK_NS, ledger]);
    } catch (err) {
      throw new PluginDataPurgeError(pluginId, 'ledger lock', sqlStateOf(err), 'lock');
    }
  }
}

async function referencedKeys(client: PoolClient, keys: readonly string[], shared: string): Promise<Set<string>> {
  const referenced = new Set<string>();
  if (keys.length === 0) return referenced;
  for (const ref of OBJECT_KEY_REFERENCES) {
    try {
      const present = await client.query<{ ok: boolean }>('SELECT to_regclass($1) IS NOT NULL AS ok', [`${q(shared)}.${q(ref.table)}`]);
      if (present.rows[0]?.ok !== true) continue;
      const res = await client.query<{ k: string }>(
        `SELECT DISTINCT ${q(ref.column)}::text AS k FROM ${q(shared)}.${q(ref.table)} WHERE ${q(ref.column)}::text = ANY($1::text[])`,
        [[...keys]],
      );
      for (const row of res.rows) referenced.add(row.k);
    } catch (err) {
      throw new PluginDataPurgeError('kernel', ref.table, sqlStateOf(err), 'object_references');
    }
  }
  return referenced;
}

const sqlStateClass = (sqlState: string): string => sqlState.slice(0, 2);

function splitKeys(keys: readonly string[], prefix: string, referenced: ReadonlySet<string>): { toDelete: string[]; kept: string[] } {
  const under = `${prefix.replace(/\/+$/, '')}/`;
  const toDelete: string[] = [];
  const kept: string[] = [];
  for (const key of keys) {
    const deletable = key.startsWith(under) && !key.split('/').includes('..') && !referenced.has(key);
    (deletable ? toDelete : kept).push(key);
  }
  return { toDelete, kept };
}

/** The matching rows of a target; `null` (and a failure) when the count failed. */
async function countRows(
  client: PoolClient,
  target: PluginTableTarget,
  sets: PersonValueSets,
  failure: (sqlState: string) => void,
): Promise<number | null> {
  const statement = countStatement(target, target.person, sets);
  if (!statement) return 0;
  const result = await readInSavepoint<{ n: number }>(client, target, statement);
  if ('sqlState' in result) {
    failure(result.sqlState);
    return null;
  }
  return result.rows[0]?.n ?? 0;
}

/** Whether two of this run's rows would collide on a unique index once they
 *  carry the same pseudonym (ADR 0426 D1). A check that fails (a timeout, a
 *  privilege) answers `failed`: the table is then not run, because a collision
 *  nobody ruled out would fail the statement with 23505 and roll back the
 *  whole plugin layer, every other plugin's table with it. */
async function uniqueConflict(
  client: PoolClient,
  target: PluginTableTarget,
  sets: PersonValueSets,
): Promise<'clear' | 'conflict' | 'failed'> {
  for (const risk of target.uniqueChecks) {
    const statement = uniqueConflictStatement(target, target.person, sets, risk);
    if (!statement) continue;
    const result = await readInSavepoint<{ conflict: boolean }>(client, target, statement);
    if ('sqlState' in result) return 'failed';
    if (result.rows[0]?.conflict === true) return 'conflict';
  }
  return 'clear';
}

const UNIQUE_CHECK_UNREACHABLE = {
  conflict: 'set_unique_conflict',
  failed: 'unique_check_failed',
} as const;

export function createPluginPersonDataLayer(deps: PluginPersonDataDeps): PluginPersonDataLayer {
  const log = deps.log ?? ((m: string) => console.log(m));

  async function deleteObjects(keys: readonly string[]): Promise<{ deleted: number; left: string[] }> {
    const store = deps.objectStore?.();
    if (keys.length === 0) return { deleted: 0, left: [] };
    if (!store?.delete) {
      log(`[memory-purge] ${String(keys.length)} attachment file(s) left in place: no attachment store that deletes`);
      return { deleted: 0, left: [...keys] };
    }
    let deleted = 0;
    const left: string[] = [];
    for (const key of keys) {
      try {
        await store.delete(key);
        deleted += 1;
      } catch (err) {
        left.push(key);
        // The error name only: an object-store message can carry the key.
        log(`[memory-purge] an attachment file could not be deleted (${err instanceof Error ? err.name : typeof err})`);
      }
    }
    return { deleted, left };
  }

  return {
    async plan(sets) {
      const client = await deps.pool.connect();
      try {
        await client.query('BEGIN READ ONLY');
        await client.query(`SET LOCAL statement_timeout = '${String(PLUGIN_PURGE_COUNT_TIMEOUT_MS)}ms'`);
        const stored = await deps.declarations.list();
        const reach = await resolvePluginDataReach(client, {
          stored,
          ...(deps.kernelDeclarations ? { kernel: deps.kernelDeclarations } : {}),
          ...(deps.knownPlugins ? { knownPlugins: deps.knownPlugins() } : {}),
          ...(deps.sharedSchema ? { sharedSchema: deps.sharedSchema } : {}),
        });
        const counts: PluginTableCount[] = [];
        const targets: PluginTableTarget[] = [];
        const unreachable: UnreachableTable[] = [...reach.unreachable];
        const countFailures: PluginCountFailure[] = [];
        for (const target of reach.targets) {
          const unique = await uniqueConflict(client, target, sets);
          if (unique !== 'clear') {
            unreachable.push({ pluginId: target.pluginId, table: target.table, reason: UNIQUE_CHECK_UNREACHABLE[unique] });
            continue;
          }
          const failure = (sqlState: string): void => {
            countFailures.push({ pluginId: target.pluginId, table: target.table, sqlStateClass: sqlStateClass(sqlState) });
          };
          targets.push(target);
          counts.push({
            pluginId: target.pluginId,
            table: target.table,
            action: target.person.action,
            rows: await countRows(client, target, sets, failure),
            ...(target.withdrawn ? { withdrawn: true } : {}),
          });
        }
        await client.query('COMMIT');
        return { ...reach, targets, unreachable, counts, countFailures, pendingDeclarations: stored.pending ?? [] };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },

    async execute(plan, sets) {
      const pseudonym = newPseudonym();
      const client = await deps.pool.connect();
      const tables: PluginTableCount[] = [];
      const objectKeys: string[] = [];
      let rowsDeleted = 0;
      let rowsAnonymized = 0;
      let split: { toDelete: string[]; kept: string[] };
      try {
        await client.query('BEGIN');
        await client.query(`SET LOCAL lock_timeout = '${String(PLUGIN_MIGRATION_LOCK_WAIT_MS)}ms'`);
        await client.query(`SET LOCAL statement_timeout = '${String(PLUGIN_MIGRATION_STATEMENT_TIMEOUT_MS)}ms'`);
        await takeLocks(client, plan.targets);
        await grantTargetRoles(client, plan.targets);
        for (const target of plan.targets) {
          const action = target.person.action;
          const statement =
            action === 'delete'
              ? deleteStatement(target, target.person, sets, target.objectKeyColumn)
              : anonymizeStatement(target, target.person, sets, pseudonym);
          let rows = 0;
          if (statement) {
            try {
              const res = await asTargetRole<{ object_key?: string | null }>(client, target, statement);
              rows = res.rowCount ?? 0;
              if (target.objectKeyColumn) {
                for (const row of res.rows) if (row.object_key) objectKeys.push(row.object_key);
              }
            } catch (err) {
              throw new PluginDataPurgeError(target.pluginId, target.table, sqlStateOf(err));
            }
          }
          if (action === 'delete') rowsDeleted += rows;
          else rowsAnonymized += rows;
          tables.push({ pluginId: target.pluginId, table: target.table, action, rows });
        }
        split = splitKeys(
          objectKeys,
          deps.objectKeyPrefix,
          await referencedKeys(client, objectKeys, deps.sharedSchema ?? SHARED_SCHEMA),
        );
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        if (err instanceof PluginDataPurgeError) throw err;
        // BEGIN, a SET LOCAL or COMMIT itself: name the layer, not a table.
        throw new PluginDataPurgeError('kernel', 'transaction', sqlStateOf(err), 'transaction');
      } finally {
        client.release();
      }
      const objects = await deleteObjects(split.toDelete);
      return {
        tables,
        rowsDeleted,
        rowsAnonymized,
        filesDeleted: objects.deleted,
        filesLeft: split.kept.length + objects.left.length,
      };
    },
  };
}
