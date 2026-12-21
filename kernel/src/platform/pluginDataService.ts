/**
 * #2574 (ADR 0425) — the plugin data surface the routes and the grant flow
 * use: known ids, read-only inventories, the leftover listing and the purge.
 *
 * Known ids (for prefix flags, contested names and the listing): the catalog,
 * the installed registry, `plugin_sql_grants`, the built-in opt-outs, the
 * keys of `PLUGIN_OWNED_KERNEL_RELATIONS` and — ADR 0426 D2 — the plugins
 * with a stored person-data declaration, whose tables are evidence (e).
 */

import type { MemoryStore } from '@idaria/plugin-api';
import type { Pool, PoolClient } from 'pg';

import type { BuiltInOptOutStore } from '../plugins/builtInOptOuts.js';
import type { InstalledRegistry } from '../plugins/installedRegistry.js';
import type { PluginCatalog } from '../plugins/manifestLoader.js';
import { blueprintDatabaseNames } from './blueprintDatabase.js';
import { PLUGIN_OWNED_KERNEL_RELATIONS } from './kernelSqlRelations.js';
import type { PersonDataDeclarationStore, StoredDeclarations } from './personDataDeclarationStore.js';
import { pluginTablePrefix, type DeclarationIndex } from './pluginDataAttribution.js';
import { messageOf } from './pluginDataErrors.js';
import {
  hasLeftoverData,
  readKernelTables,
  readPluginDataInventory,
  readPluginMemory,
  type InventoryContext,
  type MemoryReading,
  type PluginDataInventory,
} from './pluginDataInventory.js';
import { readPluginMemoryTrees } from './pluginDataMemory.js';
import { buildEvidenceIndex, namesOf } from './pluginDataMigrationScan.js';
import { countObjectFiles, type KeptDataSummary } from './pluginKeptData.js';
import { purgePluginData, type ObjectDeleter, type PurgeRequest, type PurgeResult } from './pluginDataPurge.js';
import { PLUGIN_MIGRATION_STATEMENT_TIMEOUT_MS } from './pluginMigrations.js';
import type { PluginSqlGrantStore } from './pluginSqlGrantStore.js';
import { currentKeyPrefix } from './teamsAttachmentKeyPrefix.js';

export interface PluginDataServiceDeps {
  readonly pool: () => Pool | undefined;
  readonly catalog: Pick<PluginCatalog, 'list' | 'get'>;
  readonly installedRegistry: Pick<InstalledRegistry, 'has' | 'list'>;
  readonly sqlGrantStore?: Pick<PluginSqlGrantStore, 'listAll'>;
  readonly builtInOptOuts?: Pick<BuiltInOptOutStore, 'list'>;
  /** ADR 0426 D2 — stored person-data declarations: evidence (e) and a
   *  known-id source. A read that fails marks the known ids incomplete. */
  readonly personDataDeclarations?: Pick<PersonDataDeclarationStore, 'list'>;
  readonly memoryStore: () => MemoryStore | undefined;
  readonly objectStore: () => ObjectDeleter | undefined;
  /** The Teams attachment prefix (ADR 0446: setup field, else `TEAMS_ATTACHMENT_KEY_PREFIX`); default `teams-attachments`. */
  readonly objectKeyPrefix?: string | (() => string);
  readonly log?: (msg: string) => void;
}

/** The default of `TEAMS_ATTACHMENT_KEY_PREFIX` (`config.ts`). */
const DEFAULT_OBJECT_KEY_PREFIX = 'teams-attachments';

/** One row of `GET /plugin-data`: counts only, from planner estimates (S16). */
export interface LeftoverPlugin {
  readonly plugin_id: string;
  readonly package_missing: boolean;
  /** The plugin's ledger table exists. */
  readonly ledger: boolean;
  /** Attributed relations (dropped by a purge). */
  readonly relations: number;
  /** Unattributed relations under the prefix (kept unless included). */
  readonly unattributed: number;
  /** Rows of the attributed, unattributed and blueprint-schema relations,
   *  from `reltuples`. */
  readonly estimated_rows: number;
  /** Always true: the listing never counts exactly. */
  readonly rows_estimated: true;
  /** A blueprint schema or role of the plugin exists. */
  readonly has_blueprint: boolean;
  readonly blueprint_schema: boolean;
  readonly blueprint_roles: number;
  /** Rows in the plugin-owned kernel tables (estimate). */
  readonly owned_rows: number;
  readonly kernel_tables_with_rows: number;
  readonly memory_trees: number;
  /** Rows of `plugin_person_data_declarations` (ADR 0426 D2). */
  readonly person_data_declarations: number;
}

export interface UnknownNamespace {
  readonly kind: 'relation' | 'schema' | 'role';
  readonly name: string;
}

export interface LeftoverListing {
  readonly plugins: readonly LeftoverPlugin[];
  /** `plg_` names no known id accounts for. Read-only here. */
  readonly unknown_namespaces: readonly UnknownNamespace[];
}

export interface PluginDataService {
  /** False without a database: nothing to read, nothing to audit. */
  available(): boolean;
  /** `sqlOnly` (#2574 review): row estimates instead of exact counts and no
   *  memory scan — for the install hint and the grant check, which only ask
   *  whether SQL data is left, inside the grant section. */
  inventory(pluginId: string, include: readonly string[], opts?: { sqlOnly?: boolean }): Promise<PluginDataInventory>;
  listLeftovers(): Promise<LeftoverListing>;
  purge(req: PurgeRequest): Promise<PurgeResult>;
  /**
   * #2650 (ADR 0441) — the memory trees, owned kernel rows and object files
   * an earlier installation left, for the install question. Memory by
   * existence only; rows and files counted exactly under a short timeout,
   * else estimated (rows) or unknown (files). Without a memory store there is
   * no memory, without a database no kernel rows. A failed read throws (the
   * caller fails closed).
   */
  keptData(pluginId: string): Promise<KeptDataSummary>;
}

/** Thrown by the read paths when no database is configured. */
export class PluginDataUnavailableError extends Error {
  constructor() {
    super('plugin data needs a database');
    this.name = 'PluginDataUnavailableError';
  }
}

async function withReadTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN READ ONLY');
    try {
      await client.query(`SET LOCAL statement_timeout = '${String(PLUGIN_MIGRATION_STATEMENT_TIMEOUT_MS)}ms'`);
      const value = await work(client);
      await client.query('COMMIT');
      return value;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    }
  } finally {
    client.release();
  }
}

const sumRows = (rows: readonly { rows: number | null }[]): number =>
  rows.reduce((total, r) => total + Math.max(0, r.rows ?? 0), 0);

export function summaryOf(inv: PluginDataInventory): LeftoverPlugin {
  return {
    plugin_id: inv.plugin_id,
    package_missing: inv.package_missing,
    ledger: inv.ledger_present,
    relations: inv.relations.length,
    unattributed: inv.unattributed.length,
    estimated_rows: sumRows([...inv.relations, ...inv.unattributed, ...inv.blueprint.relations]),
    rows_estimated: true,
    has_blueprint: inv.blueprint.schema_exists || inv.blueprint.roles.length > 0,
    blueprint_schema: inv.blueprint.schema_exists,
    blueprint_roles: inv.blueprint.roles.length,
    owned_rows: sumRows(inv.kernel_tables),
    kernel_tables_with_rows: inv.kernel_tables.filter((t) => t.rows === null || t.rows > 0).length,
    memory_trees: inv.memory.length,
    person_data_declarations: inv.person_data_declarations,
  };
}

const NAMESPACE_SQL = `
  SELECT 'relation' AS kind, c.relname AS name
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND left(c.relname, 4) = 'plg_'
     AND c.relkind IN ('r', 'p', 'v', 'm', 'S') AND NOT c.relispartition
  UNION ALL
  SELECT 'schema', nspname FROM pg_namespace WHERE left(nspname, 4) = 'plg_'
  UNION ALL
  SELECT 'role', rolname FROM pg_roles WHERE left(rolname, 11) = 'idaria_plg_'
  ORDER BY 1, 2`;

/** The `plg_` names no known id accounts for (by prefix, evidence, a
 *  declaration or blueprint names). */
export function unknownNamespaces(
  rows: readonly UnknownNamespace[],
  ctx: Pick<InventoryContext, 'knownIds' | 'evidence' | 'declarations'>,
): UnknownNamespace[] {
  const prefixes = ctx.knownIds.map(pluginTablePrefix);
  const named = new Set([
    ...[...ctx.evidence.values()].flatMap((ev) => [...namesOf(ev)]),
    ...[...(ctx.declarations?.values() ?? [])].flatMap((tables) => [...tables]),
  ]);
  const schemas = new Set<string>();
  const roles = new Set<string>();
  for (const id of ctx.knownIds) {
    const names = blueprintDatabaseNames(id);
    schemas.add(names.schema);
    roles.add(names.runtimeRole);
    roles.add(names.migrationRole);
  }
  return rows.filter((row) => {
    if (row.kind === 'schema') return !schemas.has(row.name);
    if (row.kind === 'role') return !roles.has(row.name);
    return !named.has(row.name) && !prefixes.some((p) => row.name.startsWith(p));
  });
}

/**
 * Evidence (e) from the stored declarations. Every stored table declaration
 * counts, `person: none` and withdrawn ones included: for ADR 0425 (a DROP)
 * any declaration claims its table, so failing closed is the safe side (ADR
 * 0426 D2). The row count is not taken from here: the inventory counts the
 * rows inside its transaction, with the purge's own predicate.
 *
 * `ownOnly`: only rows with a SQL ledger — a plugin's OWN evidence. A row
 * without one (a plugin without database access, `sql_not_declared` in ADR
 * 0426 D1) still claims its table against others but names nothing of its
 * own.
 */
export function declarationEvidence(
  stored: StoredDeclarations,
  opts: { readonly ownOnly?: boolean } = {},
): DeclarationIndex {
  const index = new Map<string, Set<string>>();
  for (const t of stored.tables) {
    // A table in the plugin's own schema (ADR 0166) goes with that schema.
    if (t.schemaName !== null) continue;
    if (opts.ownOnly && t.ledger === null) continue;
    index.set(t.pluginId, (index.get(t.pluginId) ?? new Set<string>()).add(t.table));
  }
  return index;
}

export function createPluginDataService(deps: PluginDataServiceDeps): PluginDataService {
  const log = deps.log ?? ((msg: string) => console.log(msg));
  const requirePool = (): Pool => {
    const pool = deps.pool();
    if (!pool) throw new PluginDataUnavailableError();
    return pool;
  };

  /** ADR 0426 D2 — the stored declarations; `null` when they could not be read. */
  const readDeclarations = async (): Promise<StoredDeclarations | null> => {
    if (!deps.personDataDeclarations) return { tables: [], paths: [] };
    try {
      return await deps.personDataDeclarations.list();
    } catch (err) {
      log(`[plugin-data] could not read the person-data declarations: ${messageOf(err)}`);
      return null;
    }
  };

  /** S9 — every known-id source, and whether all of them could be read. */
  const knownIds = async (stored: StoredDeclarations | null): Promise<{ ids: string[]; complete: boolean }> => {
    const ids = new Set<string>(Object.keys(PLUGIN_OWNED_KERNEL_RELATIONS));
    for (const row of [...(stored?.tables ?? []), ...(stored?.paths ?? [])]) ids.add(row.pluginId);
    // Unread declarations may hide a claim (evidence e): fail closed.
    let complete = stored !== null;
    const sources: Array<[string, () => Promise<readonly string[]> | readonly string[]]> = [
      ['catalog', () => deps.catalog.list().map((e) => e.plugin.id)],
      ['installed registry', () => deps.installedRegistry.list().map((e) => e.id)],
      ['built-in opt-outs', () => deps.builtInOptOuts?.list() ?? []],
      ['plugin_sql_grants', async () => ((await deps.sqlGrantStore?.listAll()) ?? []).map((row) => row.pluginId)],
    ];
    for (const [name, read] of sources) {
      try {
        for (const id of await read()) ids.add(id);
      } catch (err) {
        complete = false;
        log(`[plugin-data] could not read the known ids from ${name}: ${messageOf(err)}`);
      }
    }
    return { ids: [...ids].sort(), complete };
  };

  const context = async (exactCounts = true): Promise<InventoryContext> => {
    const stored = await readDeclarations();
    const known = await knownIds(stored);
    return {
      evidence: await buildEvidenceIndex(deps.catalog),
      declarations: declarationEvidence(stored ?? { tables: [], paths: [] }),
      ownDeclarations: declarationEvidence(stored ?? { tables: [], paths: [] }, { ownOnly: true }),
      declarationsPending: stored?.pending ?? [],
      knownIds: known.ids,
      knownIdsComplete: known.complete,
      isInstalled: (id) => deps.installedRegistry.has(id),
      catalogKind: (id) => deps.catalog.get(id)?.plugin.kind,
      statementTimeoutMs: PLUGIN_MIGRATION_STATEMENT_TIMEOUT_MS,
      exactCounts,
    };
  };

  return {
    available: () => deps.pool() !== undefined,

    async inventory(pluginId, include, opts) {
      const pool = requirePool();
      const sqlOnly = opts?.sqlOnly === true;
      const ctx = await context(!sqlOnly);
      const memory = sqlOnly
        ? { trees: [], invalid_claims: [], unavailable: false }
        : await readPluginMemory(deps.memoryStore(), pluginId, log);
      return withReadTransaction(pool, (client) => readPluginDataInventory(client, pluginId, include, ctx, memory));
    },

    async listLeftovers() {
      const pool = requirePool();
      // S16 — prefer estimates except for unestimated kernel tables: the listing reads every uninstalled known id.
      const ctx = await context(false);
      const ids = ctx.knownIds.filter((id) => !ctx.isInstalled(id));
      const memories = new Map<string, MemoryReading>();
      for (const id of ids) memories.set(id, await readPluginMemory(deps.memoryStore(), id, log));
      return withReadTransaction(pool, async (client) => {
        const plugins: LeftoverPlugin[] = [];
        for (const id of ids) {
          const memory = memories.get(id) ?? { trees: [], invalid_claims: [], unavailable: true };
          const inv = await readPluginDataInventory(client, id, [], ctx, memory);
          if (hasLeftoverData(inv)) plugins.push(summaryOf(inv));
        }
        const rows = await client.query<UnknownNamespace>(NAMESPACE_SQL);
        return { plugins, unknown_namespaces: unknownNamespaces(rows.rows, ctx) };
      });
    },

    async keptData(pluginId) {
      const store = deps.memoryStore();
      const memory = store ? (await readPluginMemoryTrees(store, pluginId)).trees : [];
      const pool = deps.pool();
      const sql = pool
        ? await withReadTransaction(pool, async (client) => {
            // Exact under the short count timeout, else the planner estimate:
            // a stale `reltuples` of 0 must not hide rows (ADR 0441 §3).
            const tables = await readKernelTables(client, pluginId, {
              exactCounts: true,
              statementTimeoutMs: PLUGIN_MIGRATION_STATEMENT_TIMEOUT_MS,
            });
            return { tables, files: await countObjectFiles(client, tables) };
          })
        : { tables: [], files: 0 };
      return {
        memory_trees: memory.map((t) => ({ path: t.path, kind: t.kind })),
        kernel_tables: sql.tables.map((t) => ({ name: t.name, rows: t.rows, estimated: t.estimated })),
        object_files: sql.files,
      };
    },

    async purge(req) {
      return purgePluginData(
        {
          pool: requirePool(),
          context,
          isInstalled: (id) => deps.installedRegistry.has(id),
          memoryStore: deps.memoryStore,
          objectStore: deps.objectStore,
          objectKeyPrefix: deps.objectKeyPrefix === undefined ? DEFAULT_OBJECT_KEY_PREFIX : currentKeyPrefix(deps.objectKeyPrefix),
          log,
        },
        req,
      );
    },
  };
}
