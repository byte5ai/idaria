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

import { randomBytes } from 'node:crypto';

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
import { anonymizeStatement, countStatement, deleteStatement, type Statement } from './pluginPersonDataSql.js';

/** Budget of one count in a preview; a slower table is reported as not counted. */
export const PLUGIN_PURGE_COUNT_TIMEOUT_MS = 5_000;

/** `code` of the error that stops a purge in its plugin layer. */
export const PLUGIN_DATA_PURGE_FAILED = 'plugin_data_purge_failed';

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

export interface PluginDataPlan {
  readonly targets: readonly PluginTableTarget[];
  readonly counts: readonly PluginTableCount[];
  readonly unreachable: readonly UnreachableTable[];
  readonly undeclared: readonly UndeclaredPlugin[];
  readonly freeText: readonly FreeTextNote[];
}

export interface PluginDataOutcome {
  readonly tables: readonly PluginTableCount[];
  readonly rowsDeleted: number;
  readonly rowsAnonymized: number;
  readonly filesDeleted: number;
  /** Object keys that stay (outside the prefix, still referenced, delete failed). */
  readonly filesLeft: readonly string[];
}

export class PluginDataPurgeError extends Error {
  public readonly code = PLUGIN_DATA_PURGE_FAILED;
  constructor(
    public readonly pluginId: string,
    public readonly table: string,
    public readonly sqlState: string,
  ) {
    super(`plugin data of '${pluginId}' could not be purged at table '${table}' (SQLSTATE ${sqlState}); nothing was deleted`);
    this.name = 'PluginDataPurgeError';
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

async function countTarget(client: PoolClient, statement: Statement): Promise<number | null> {
  await client.query('SAVEPOINT plugin_purge_count');
  try {
    const res = await client.query<{ n: number }>(statement.text, statement.values);
    await client.query('RELEASE SAVEPOINT plugin_purge_count');
    return res.rows[0]?.n ?? 0;
  } catch {
    await client.query('ROLLBACK TO SAVEPOINT plugin_purge_count');
    return null;
  }
}

/** Namespace lock, then ledger lock, per plugin in id order (ADR 0425 D3). */
async function takeLocks(client: PoolClient, targets: readonly PluginTableTarget[]): Promise<void> {
  const ledgers = new Map<string, string | null>();
  for (const t of targets) if (!ledgers.get(t.pluginId)) ledgers.set(t.pluginId, t.ledger);
  for (const pluginId of [...ledgers.keys()].sort()) {
    await client.query('SELECT pg_advisory_xact_lock($1::int, hashtext($2)::int)', [
      ARCHETYPE_DATABASE_LOCK_NS,
      archetypeDatabaseNames(pluginId).schema,
    ]);
    const ledger = ledgers.get(pluginId);
    if (ledger) await client.query('SELECT pg_advisory_xact_lock($1::int, hashtext($2)::int)', [PLUGIN_MIGRATION_LOCK_NS, ledger]);
  }
}

async function referencedKeys(client: PoolClient, keys: readonly string[], shared: string): Promise<Set<string>> {
  const referenced = new Set<string>();
  if (keys.length === 0) return referenced;
  for (const ref of OBJECT_KEY_REFERENCES) {
    const present = await client.query<{ ok: boolean }>('SELECT to_regclass($1) IS NOT NULL AS ok', [`${q(shared)}.${q(ref.table)}`]);
    if (present.rows[0]?.ok !== true) continue;
    const res = await client.query<{ k: string }>(
      `SELECT DISTINCT ${q(ref.column)}::text AS k FROM ${q(shared)}.${q(ref.table)} WHERE ${q(ref.column)}::text = ANY($1::text[])`,
      [[...keys]],
    );
    for (const row of res.rows) referenced.add(row.k);
  }
  return referenced;
}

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
        const reach = await resolvePluginDataReach(client, {
          stored: await deps.declarations.list(),
          ...(deps.kernelDeclarations ? { kernel: deps.kernelDeclarations } : {}),
          ...(deps.knownPlugins ? { knownPlugins: deps.knownPlugins() } : {}),
          ...(deps.sharedSchema ? { sharedSchema: deps.sharedSchema } : {}),
        });
        const counts: PluginTableCount[] = [];
        for (const target of reach.targets) {
          const statement = countStatement(target, target.person, sets);
          counts.push({
            pluginId: target.pluginId,
            table: target.table,
            action: target.person.action,
            rows: statement ? await countTarget(client, statement) : 0,
            ...(target.withdrawn ? { withdrawn: true } : {}),
          });
        }
        await client.query('COMMIT');
        return { ...reach, counts };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },

    async execute(plan, sets) {
      const pseudonym = `purged:${randomBytes(16).toString('base64url')}`;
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
        for (const target of plan.targets) {
          const action = target.person.action;
          const statement =
            action === 'delete'
              ? deleteStatement(target, target.person, sets, target.objectKeyColumn)
              : anonymizeStatement(target, target.person, sets, pseudonym);
          let rows = 0;
          if (statement) {
            try {
              const res = await client.query<{ object_key?: string | null }>(statement.text, statement.values);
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
        throw new PluginDataPurgeError('kernel', 'locks', sqlStateOf(err));
      } finally {
        client.release();
      }
      const objects = await deleteObjects(split.toDelete);
      return {
        tables,
        rowsDeleted,
        rowsAnonymized,
        filesDeleted: objects.deleted,
        filesLeft: [...split.kept, ...objects.left],
      };
    },
  };
}
