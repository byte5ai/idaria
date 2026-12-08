/**
 * #2574 (ADR 0425, D1 + R1) — what a plugin id left in the database and in
 * memory: the inventory a data purge previews and deletes.
 *
 *   relations      shared-schema relations attributed by evidence (dropped)
 *   unattributed   `plg_<folded>_*` without evidence (kept unless included)
 *   contested      named by this and another catalog plugin (kept)
 *   archetype      schema `plg_<folded>` and roles `…_rt` / `…_mig` (dropped)
 *   kernel_tables  `PLUGIN_OWNED_KERNEL_RELATIONS[id]` (rows deleted, tables stay)
 *   memory         the plugin's memory trees (deleted after the commit)
 *
 * Every name that reaches SQL comes from the catalog query (`pg_class`,
 * `pg_namespace`, `pg_roles`), never from a request, and is quoted with
 * `quoteIdentifier`. The reads run inside a transaction the caller holds, so
 * the purge reads exactly what it then deletes.
 */

import { createHash } from 'node:crypto';

import type { MemoryStore } from '@idaria/plugin-api';
import type { PoolClient } from 'pg';

import { archetypeDatabaseNames } from './archetypeDatabase.js';
import { PLUGIN_OWNED_KERNEL_RELATIONS } from './kernelSqlRelations.js';
import {
  attributeRelations,
  idsSharingArchetypeNames,
  pluginTablePrefix,
  relationKindOf,
  type AttributedRelation,
  type AttributionWarning,
  type ContestedRelation,
  type CountedRelation,
  type UnattributedRelation,
} from './pluginDataAttribution.js';
import { readPluginMemoryTrees, type PluginMemoryTree } from './pluginDataMemory.js';
import { namesOf, SHARED_SCHEMA, type EvidenceIndex, type MigrationScanWarning } from './pluginDataMigrationScan.js';
import { quoteIdentifier } from './pluginMigrations.js';

/** Budget of one exact row count; past it the planner's estimate is used. */
export const PLUGIN_DATA_COUNT_TIMEOUT_MS = 2_000;
const QUERY_CANCELED = '57014';
const INSUFFICIENT_PRIVILEGE = '42501';
const COUNTABLE: ReadonlySet<string> = new Set(['table', 'partitioned_table', 'materialized_view']);

/**
 * Plugin-owned kernel tables whose rows point at a file in the attachment
 * object store (ADR-0115). The files go after the commit with the rows.
 */
export const OBJECT_KEY_COLUMNS: Readonly<Record<string, string>> = Object.freeze({
  teams_attachments: 'storage_key',
});

export interface KernelTableInventory {
  readonly name: string;
  readonly rows: number | null;
  readonly estimated: boolean;
  /** Its rows name files in the attachment object store. */
  readonly holds_object_files?: true;
}

export interface ArchetypeInventory {
  readonly schema: string;
  readonly schema_exists: boolean;
  readonly relations: readonly CountedRelation[];
  /** The plugin's two roles that exist. */
  readonly roles: readonly string[];
  /** Other known ids that fold to the same names: schema and roles are then
   *  not dropped. */
  readonly shared_with: readonly string[];
  /** R5 — the plugin delivered an archetype: agents of it stay disabled,
   *  and their process data goes with the schema. */
  readonly agents_stay_disabled: boolean;
}

export type InventoryWarning =
  | MigrationScanWarning
  | AttributionWarning
  | { readonly code: 'memory_unavailable' };

export interface PluginDataInventory {
  readonly plugin_id: string;
  readonly table_prefix: string;
  readonly installed: boolean;
  /** The catalog has no package for this id: nothing can be attributed by
   *  evidence, every `plg_<folded>_` relation is unattributed. */
  readonly package_missing: boolean;
  readonly relations: readonly AttributedRelation[];
  readonly unattributed: readonly UnattributedRelation[];
  readonly contested: readonly ContestedRelation[];
  readonly archetype: ArchetypeInventory;
  readonly kernel_tables: readonly KernelTableInventory[];
  readonly memory: readonly PluginMemoryTree[];
  /** Unattributed relations the operator selected for deletion. */
  readonly include: readonly string[];
  readonly warnings: readonly InventoryWarning[];
}

export interface InventoryContext {
  readonly evidence: EvidenceIndex;
  readonly knownIds: readonly string[];
  readonly isInstalled: (id: string) => boolean;
  readonly catalogKind: (id: string) => string | undefined;
  readonly memoryStore: MemoryStore | undefined;
  /** `statement_timeout` the surrounding transaction runs with. */
  readonly statementTimeoutMs: number;
}

interface PgRelationRow {
  name: string;
  relkind: string;
  reltuples: number;
}

/** Errors a count falls back to the estimate for: slow, or not readable by
 *  the kernel (an archetype schema's tables belong to its migration role). */
function isCountFallback(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === QUERY_CANCELED || code === INSUFFICIENT_PRIVILEGE;
}

/** Exact count under a short timeout inside a savepoint, else `reltuples`. */
async function countRows(
  client: PoolClient,
  schema: string,
  row: PgRelationRow,
  statementTimeoutMs: number,
): Promise<{ rows: number | null; estimated: boolean }> {
  const estimate = { rows: row.reltuples >= 0 ? Math.round(row.reltuples) : null, estimated: true };
  await client.query('SAVEPOINT plugin_data_count');
  try {
    await client.query(`SET LOCAL statement_timeout = '${String(PLUGIN_DATA_COUNT_TIMEOUT_MS)}ms'`);
    const res = await client.query<{ n: string }>(
      `SELECT count(*)::bigint AS n FROM ${quoteIdentifier(schema)}.${quoteIdentifier(row.name)}`,
    );
    await client.query('RELEASE SAVEPOINT plugin_data_count');
    await client.query(`SET LOCAL statement_timeout = '${String(statementTimeoutMs)}ms'`);
    return { rows: Number(res.rows[0]?.n ?? 0), estimated: false };
  } catch (err) {
    // Undoes the short timeout too: SET LOCAL inside a savepoint is rolled back with it.
    await client.query('ROLLBACK TO SAVEPOINT plugin_data_count');
    await client.query('RELEASE SAVEPOINT plugin_data_count');
    if (!isCountFallback(err)) throw err;
    return estimate;
  }
}

async function counted(
  client: PoolClient,
  schema: string,
  rows: readonly PgRelationRow[],
  statementTimeoutMs: number,
): Promise<CountedRelation[]> {
  const out: CountedRelation[] = [];
  for (const row of rows) {
    const kind = relationKindOf(row.relkind);
    if (!kind) continue;
    const count = COUNTABLE.has(kind)
      ? await countRows(client, schema, row, statementTimeoutMs)
      : { rows: null, estimated: false };
    out.push({ name: row.name, kind, ...count });
  }
  return out;
}

/** Relations of `schema` (sequences owned by a column go with their table). */
const RELATIONS_SQL = `
  SELECT c.relname AS name, c.relkind::text AS relkind, c.reltuples::float8 AS reltuples
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'v', 'm', 'S') AND NOT c.relispartition
     AND ($2::boolean OR c.relname = ANY($3::text[]) OR ($4 <> '' AND left(c.relname, length($4)) = $4))
     AND NOT EXISTS (SELECT 1 FROM pg_depend d
                      WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid
                        AND (d.deptype = 'e' OR (c.relkind = 'S' AND d.deptype IN ('a', 'i'))))
   ORDER BY c.relname`;

async function relationsOf(
  client: PoolClient,
  schema: string,
  filter: { all: true } | { names: readonly string[]; prefix: string },
): Promise<PgRelationRow[]> {
  const all = 'all' in filter;
  const res = await client.query<PgRelationRow>(RELATIONS_SQL, [
    schema,
    all,
    all ? [] : [...filter.names],
    all ? '' : filter.prefix,
  ]);
  return res.rows;
}

async function readArchetype(
  client: PoolClient,
  pluginId: string,
  ctx: InventoryContext,
): Promise<ArchetypeInventory> {
  const names = archetypeDatabaseNames(pluginId);
  const schema = await client.query('SELECT 1 FROM pg_namespace WHERE nspname = $1', [names.schema]);
  const schemaExists = (schema.rowCount ?? 0) > 0;
  const roles = await client.query<{ rolname: string }>(
    'SELECT rolname FROM pg_roles WHERE rolname = ANY($1::text[]) ORDER BY rolname',
    [[names.migrationRole, names.runtimeRole]],
  );
  const relations = schemaExists
    ? await counted(client, names.schema, await relationsOf(client, names.schema, { all: true }), ctx.statementTimeoutMs)
    : [];
  const existingRoles = roles.rows.map((r) => r.rolname);
  return {
    schema: names.schema,
    schema_exists: schemaExists,
    relations,
    roles: existingRoles,
    shared_with: idsSharingArchetypeNames(pluginId, ctx.knownIds),
    agents_stay_disabled: ctx.catalogKind(pluginId) === 'archetype' || schemaExists || existingRoles.length > 0,
  };
}

async function readKernelTables(
  client: PoolClient,
  pluginId: string,
  ctx: InventoryContext,
): Promise<KernelTableInventory[]> {
  const owned = [...(PLUGIN_OWNED_KERNEL_RELATIONS[pluginId] ?? [])].sort();
  if (owned.length === 0) return [];
  const rows = (await relationsOf(client, SHARED_SCHEMA, { names: owned, prefix: '' })).filter(
    (r) => r.relkind === 'r' || r.relkind === 'p',
  );
  const tables = await counted(client, SHARED_SCHEMA, rows, ctx.statementTimeoutMs);
  return tables.map((t) => ({
    name: t.name,
    rows: t.rows,
    estimated: t.estimated,
    ...(OBJECT_KEY_COLUMNS[t.name] ? { holds_object_files: true as const } : {}),
  }));
}

async function readMemory(
  pluginId: string,
  store: MemoryStore | undefined,
): Promise<{ trees: PluginMemoryTree[]; unavailable: boolean }> {
  if (!store) return { trees: [], unavailable: true };
  try {
    return { trees: await readPluginMemoryTrees(store, pluginId), unavailable: false };
  } catch {
    return { trees: [], unavailable: true };
  }
}

/** Read the inventory of `pluginId` on a client inside an open transaction. */
export async function readPluginDataInventory(
  client: PoolClient,
  pluginId: string,
  include: readonly string[],
  ctx: InventoryContext,
): Promise<PluginDataInventory> {
  const prefix = pluginTablePrefix(pluginId);
  const evidence = ctx.evidence.get(pluginId);
  const publicRows = await relationsOf(client, SHARED_SCHEMA, { names: [...namesOf(evidence)], prefix });
  const attribution = attributeRelations({
    pluginId,
    evidence: ctx.evidence,
    knownIds: ctx.knownIds,
    relations: await counted(client, SHARED_SCHEMA, publicRows, ctx.statementTimeoutMs),
  });
  const archetype = await readArchetype(client, pluginId, ctx);
  const kernelTables = await readKernelTables(client, pluginId, ctx);
  const memory = await readMemory(pluginId, ctx.memoryStore);
  return {
    plugin_id: pluginId,
    table_prefix: prefix,
    installed: ctx.isInstalled(pluginId),
    package_missing: ctx.catalogKind(pluginId) === undefined,
    relations: attribution.relations,
    unattributed: attribution.unattributed,
    contested: attribution.contested,
    archetype,
    kernel_tables: kernelTables,
    memory: memory.trees,
    include: [...new Set(include)].sort(),
    warnings: [
      ...(evidence?.warnings ?? []),
      ...attribution.warnings,
      ...(memory.unavailable ? [{ code: 'memory_unavailable' as const }] : []),
    ],
  };
}

/** Whether the archetype schema and roles are this plugin's to drop. */
export function dropsArchetype(inv: PluginDataInventory): boolean {
  return inv.archetype.shared_with.length === 0 && (inv.archetype.schema_exists || inv.archetype.roles.length > 0);
}

/** D4 — the SQL part: anything a new SQL grant would attach to. */
export function hasSqlData(inv: PluginDataInventory): boolean {
  return (
    inv.relations.length > 0 ||
    inv.unattributed.length > 0 ||
    inv.archetype.schema_exists ||
    inv.archetype.roles.length > 0 ||
    inv.kernel_tables.some((t) => t.rows === null || t.rows > 0)
  );
}

/** Anything a purge could remove (the listing of `GET /plugin-data`). */
export function hasLeftoverData(inv: PluginDataInventory): boolean {
  return hasSqlData(inv) || inv.memory.length > 0;
}

/** The SQL part without row data: counts and names (409 `runtime.sql_existing_data`). */
export function sqlDataSummary(inv: PluginDataInventory): Record<string, unknown> {
  return {
    relations: inv.relations.map((r) => ({ name: r.name, kind: r.kind, rows: r.rows, estimated: r.estimated })),
    unattributed: inv.unattributed.map((r) => ({ name: r.name, kind: r.kind, rows: r.rows, estimated: r.estimated })),
    archetype_schema: inv.archetype.schema_exists ? inv.archetype.schema : null,
    archetype_relations: inv.archetype.relations.length,
    archetype_roles: [...inv.archetype.roles],
    kernel_tables: inv.kernel_tables.map((t) => ({ name: t.name, rows: t.rows, estimated: t.estimated })),
  };
}

const rowsKey = (r: { rows: number | null; estimated: boolean }): number | string | null =>
  r.estimated ? '~' : r.rows;

/**
 * The canonical form a preview token binds. Names, kinds, exact row counts,
 * roles, trees and the selection; an estimated count binds only as "≈",
 * because the planner's estimate moves on its own.
 */
export function canonicalInventory(inv: PluginDataInventory): string {
  return JSON.stringify({
    v: 1,
    id: inv.plugin_id,
    include: inv.include,
    relations: inv.relations.map((r) => [r.name, r.kind, rowsKey(r)]),
    unattributed: inv.unattributed.map((r) => [r.name, r.kind, rowsKey(r), r.also_prefix_of]),
    contested: inv.contested.map((r) => [r.name, r.claimed_by]),
    archetype: [
      inv.archetype.schema_exists,
      inv.archetype.roles,
      inv.archetype.shared_with,
      inv.archetype.relations.map((r) => [r.name, r.kind, rowsKey(r)]),
    ],
    kernel_tables: inv.kernel_tables.map((t) => [t.name, rowsKey(t)]),
    memory: inv.memory.map((m) => [m.path, m.claim_record ?? null]),
  });
}

export function inventoryDigest(inv: PluginDataInventory): string {
  return createHash('sha256').update(canonicalInventory(inv), 'utf8').digest('base64url');
}
