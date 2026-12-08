/**
 * ADR 0426 D1/D4/D6 — what the plugin layer of a user purge can reach, read
 * from the declarations and the live catalog: the tables it executes, the
 * ones it cannot (contested, a column missing, …) and the plugins whose
 * tables nobody declared.
 *
 * Table existence and columns are checked here, at plan time, and not at
 * activation: a table a plugin creates at runtime does not exist before its
 * first run. A missing table is skipped without a note (nothing to erase).
 */

import type { PoolClient } from 'pg';
import {
  parseSqlTablesDeclaration,
  type PersonRowDeclaration,
} from '@idaria/plugin-api';

import { archetypeDatabaseNames } from '../platform/archetypeDatabase.js';
import { KERNEL_PERSON_DATA_DECLARATIONS, type KernelTableDeclaration } from '../platform/kernelPersonData.js';
import { KERNEL_SQL_RELATIONS } from '../platform/kernelSqlRelations.js';
import type { StoredDeclarations } from '../platform/personDataDeclarationStore.js';
import { PLUGIN_LEDGER_NAMESPACE, sanitizedPluginPrefix } from '../platform/pluginSqlGrants.js';
import { columnMismatch, type ColumnInfo, type ColumnMismatch } from './pluginPersonDataSql.js';

/** Where unqualified names of a plugin on the shared pool live. */
export const SHARED_SCHEMA = 'public';

export type UnreachableReason =
  | ColumnMismatch
  /** More than one plugin claims the table; no purge touches it. */
  | 'contested'
  /** The stored declaration no longer passes the shape reader. */
  | 'invalid_declaration'
  /** A stored plugin declaration names a kernel table. */
  | 'kernel_relation';

/** One table the plugin layer executes. */
export interface PluginTableTarget {
  readonly pluginId: string;
  readonly schema: string;
  readonly table: string;
  readonly person: PersonRowDeclaration;
  readonly columns: ReadonlyMap<string, ColumnInfo>;
  readonly objectKeyColumn?: string;
  readonly ledger: string | null;
  /** The plugin's current version no longer declares it (ADR 0426 D2). */
  readonly withdrawn: boolean;
  readonly declaredBy: 'kernel' | 'plugin';
}

export interface UnreachableTable {
  readonly pluginId: string;
  readonly table: string;
  readonly reason: UnreachableReason;
}

export interface UndeclaredPlugin {
  readonly pluginId: string;
  /** Tables that are the plugin's (its prefix or schema) and not declared. */
  readonly tables: number;
}

export interface FreeTextNote {
  readonly pluginId: string;
  readonly table: string;
  readonly columns: readonly string[];
}

export interface PluginDataReach {
  readonly targets: readonly PluginTableTarget[];
  readonly unreachable: readonly UnreachableTable[];
  readonly undeclared: readonly UndeclaredPlugin[];
  readonly freeText: readonly FreeTextNote[];
}

/** A plugin the kernel knows holds or held a database (catalog, grant). */
export interface KnownSqlPlugin {
  readonly id: string;
  readonly ledger?: string;
}

interface Entry {
  readonly pluginId: string;
  readonly schema: string;
  readonly table: string;
  readonly person: KernelTableDeclaration['person'];
  readonly objectKeyColumn?: string;
  readonly ledger: string | null;
  readonly withdrawn: boolean;
  readonly declaredBy: 'kernel' | 'plugin';
}

const relKey = (schema: string, table: string): string => `${schema}.${table}`;

function kernelEntries(kernel: Readonly<Record<string, readonly KernelTableDeclaration[]>>, shared: string): Entry[] {
  return Object.entries(kernel).flatMap(([pluginId, tables]) =>
    tables.map((t) => ({
      pluginId,
      schema: shared,
      table: t.name,
      person: t.person,
      ...(t.objectKeyColumn ? { objectKeyColumn: t.objectKeyColumn } : {}),
      ledger: null,
      withdrawn: false,
      declaredBy: 'kernel' as const,
    })),
  );
}

/** Stored plugin rows, re-read through the shape reader (the row is data,
 *  not code). A row that fails it, or names a kernel table, is unreachable. */
function pluginEntries(stored: StoredDeclarations, shared: string, unreachable: UnreachableTable[]): Entry[] {
  const entries: Entry[] = [];
  for (const row of stored.tables) {
    const reread = parseSqlTablesDeclaration([{ name: row.table, person: row.person }]);
    const person = reread.tables[0]?.person;
    if (reread.issues.length > 0 || person === undefined) {
      unreachable.push({ pluginId: row.pluginId, table: row.table, reason: 'invalid_declaration' });
      continue;
    }
    if (row.schemaName === null && KERNEL_SQL_RELATIONS.has(row.table)) {
      unreachable.push({ pluginId: row.pluginId, table: row.table, reason: 'kernel_relation' });
      continue;
    }
    entries.push({
      pluginId: row.pluginId,
      schema: row.schemaName ?? shared,
      table: row.table,
      person,
      ledger: row.ledger,
      withdrawn: row.withdrawn,
      declaredBy: 'plugin',
    });
  }
  return entries;
}

/** Every base table outside the system schemas. */
async function liveTables(client: PoolClient): Promise<Set<string>> {
  const res = await client.query<{ schema: string; name: string }>(
    `SELECT n.nspname AS schema, c.relname AS name
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'p')
        AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND n.nspname NOT LIKE 'pg\\_%'`,
  );
  return new Set(res.rows.map((r) => relKey(r.schema, r.name)));
}

async function liveColumns(client: PoolClient, entries: readonly Entry[]): Promise<Map<string, Map<string, ColumnInfo>>> {
  const columns = new Map<string, Map<string, ColumnInfo>>();
  if (entries.length === 0) return columns;
  const res = await client.query<{ schema: string; tbl: string; col: string; type: string; nullable: boolean }>(
    `SELECT n.nspname AS schema, c.relname AS tbl, a.attname AS col, ty.typname AS type, NOT a.attnotnull AS nullable
       FROM pg_attribute a
       JOIN pg_class c ON c.oid = a.attrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_type ty ON ty.oid = a.atttypid
      WHERE a.attnum > 0 AND NOT a.attisdropped
        AND (n.nspname, c.relname) IN (SELECT * FROM unnest($1::text[], $2::text[]))`,
    [entries.map((e) => e.schema), entries.map((e) => e.table)],
  );
  for (const row of res.rows) {
    const key = relKey(row.schema, row.tbl);
    const map = columns.get(key) ?? new Map<string, ColumnInfo>();
    map.set(row.col, { type: row.type, nullable: row.nullable });
    columns.set(key, map);
  }
  return columns;
}

async function grantedPlugins(client: PoolClient): Promise<KnownSqlPlugin[]> {
  // Unqualified: the grant table lives where the kernel's search path puts it.
  const present = await client.query<{ ok: boolean }>("SELECT to_regclass('plugin_sql_grants') IS NOT NULL AS ok");
  if (present.rows[0]?.ok !== true) return [];
  const res = await client.query<{ plugin_id: string; ledger: string }>('SELECT plugin_id, ledger FROM plugin_sql_grants');
  return res.rows.map((r) => ({ id: r.plugin_id, ledger: r.ledger }));
}

/** Plugins with tables (prefix or own schema) that are not declared. */
function undeclaredPlugins(
  tables: ReadonlySet<string>,
  candidates: ReadonlyMap<string, string | null>,
  declared: ReadonlySet<string>,
  shared: string,
): UndeclaredPlugin[] {
  const owners = [...candidates.keys()].map((id) => ({
    id,
    prefix: `${PLUGIN_LEDGER_NAMESPACE}${sanitizedPluginPrefix(id)}_`,
    schema: archetypeDatabaseNames(id).schema,
    ledger: candidates.get(id) ?? null,
  }));
  const counts = new Map<string, number>();
  for (const key of tables) {
    const dot = key.indexOf('.');
    const schema = key.slice(0, dot);
    const name = key.slice(dot + 1);
    const owner =
      owners.find((o) => o.schema === schema) ??
      (schema === shared
        ? owners.filter((o) => name.startsWith(o.prefix)).sort((a, b) => b.prefix.length - a.prefix.length)[0]
        : undefined);
    if (!owner || name === owner.ledger || declared.has(`${owner.id}|${key}`)) continue;
    counts.set(owner.id, (counts.get(owner.id) ?? 0) + 1);
  }
  return [...counts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([pluginId, n]) => ({ pluginId, tables: n }));
}

export interface ReachInput {
  readonly stored: StoredDeclarations;
  readonly kernel?: Readonly<Record<string, readonly KernelTableDeclaration[]>>;
  readonly knownPlugins?: readonly KnownSqlPlugin[];
  /** Defaults to {@link SHARED_SCHEMA}; tests run in a schema of their own. */
  readonly sharedSchema?: string;
}

/** Resolve the declarations against the live database. Read-only. */
export async function resolvePluginDataReach(client: PoolClient, input: ReachInput): Promise<PluginDataReach> {
  const unreachable: UnreachableTable[] = [];
  const shared = input.sharedSchema ?? SHARED_SCHEMA;
  const entries = [
    ...kernelEntries(input.kernel ?? KERNEL_PERSON_DATA_DECLARATIONS, shared),
    ...pluginEntries(input.stored, shared, unreachable),
  ];
  // Stable: kernel declarations before the plugin's own, manifest order within.
  entries.sort((a, b) => a.pluginId.localeCompare(b.pluginId));
  const claims = new Map<string, Set<string>>();
  for (const e of entries) {
    const key = relKey(e.schema, e.table);
    claims.set(key, (claims.get(key) ?? new Set()).add(e.pluginId));
  }
  const tables = await liveTables(client);
  const active = entries.filter((e) => e.person !== 'none' && tables.has(relKey(e.schema, e.table)));
  const columns = await liveColumns(client, active);
  const targets: PluginTableTarget[] = [];
  const freeText: FreeTextNote[] = [];
  for (const e of active) {
    if (e.person === 'none') continue;
    const key = relKey(e.schema, e.table);
    if ((claims.get(key)?.size ?? 0) > 1) {
      unreachable.push({ pluginId: e.pluginId, table: e.table, reason: 'contested' });
      continue;
    }
    const cols = columns.get(key) ?? new Map<string, ColumnInfo>();
    const mismatch = columnMismatch(e.person, cols);
    if (mismatch) {
      unreachable.push({ pluginId: e.pluginId, table: e.table, reason: mismatch });
      continue;
    }
    targets.push({ ...e, person: e.person, columns: cols });
    if (e.person.free_text && e.person.free_text.length > 0) {
      freeText.push({ pluginId: e.pluginId, table: e.table, columns: e.person.free_text });
    }
  }
  const candidates = new Map<string, string | null>();
  for (const p of [...(input.knownPlugins ?? []), ...(await grantedPlugins(client))]) {
    if (!candidates.get(p.id)) candidates.set(p.id, p.ledger ?? null);
  }
  for (const row of input.stored.tables) if (!candidates.has(row.pluginId)) candidates.set(row.pluginId, row.ledger);
  const declared = new Set(entries.map((e) => `${e.pluginId}|${relKey(e.schema, e.table)}`));
  return { targets, unreachable, undeclared: undeclaredPlugins(tables, candidates, declared, shared), freeText };
}
