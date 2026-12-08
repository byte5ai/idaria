/**
 * ADR 0426 D1/D4/D6 — what the plugin layer of a user purge can reach, read
 * from the declarations and the live catalog: the tables it executes, the
 * ones it cannot (contested, a column missing, …) and the plugins whose
 * tables nobody declared.
 *
 * Table existence and columns are checked here, at plan time, and not at
 * activation: a table a plugin creates at runtime does not exist before its
 * first run. A missing table is skipped without a note (nothing to erase).
 *
 * D6 knows a plugin's tables by its `plg_` prefix or schema and — through
 * ADR 0425's evidence (b), the migration files its ledger records as applied
 * — by name outside every prefix (channel-teams' `teams_question_cards`).
 */

import type { PoolClient } from 'pg';
import {
  parseSqlTablesDeclaration,
  type PersonRowDeclaration,
} from '@idaria/plugin-api';

import { archetypeDatabaseNames } from '../platform/archetypeDatabase.js';
import { KERNEL_PERSON_DATA_DECLARATIONS, type KernelTableDeclaration } from '../platform/kernelPersonData.js';
import { KERNEL_SQL_RELATIONS } from '../platform/kernelSqlRelations.js';
import { sqlstateOf } from '../platform/pluginDataErrors.js';
import type { StoredDeclarations } from '../platform/personDataDeclarationStore.js';
import { pluginTablePrefix, prefixClaimantsOf } from '../platform/pluginDataAttribution.js';
import { readLedger, type LedgerReading } from '../platform/pluginDataCatalogReads.js';
import {
  SHARED_SCHEMA,
  createdBy,
  hasUnreadableMigrations,
  namesOf,
  type EvidenceIndex,
} from '../platform/pluginDataMigrationScan.js';
import {
  columnMismatch,
  uniqueIndexRisks,
  type ColumnInfo,
  type ColumnMismatch,
  type UniqueIndexInfo,
  type UniqueRisk,
} from './pluginPersonDataSql.js';

/** Where unqualified names of a plugin on the shared pool live (ADR 0425's constant). */
export { SHARED_SCHEMA };

export type UnreachableReason =
  | ColumnMismatch
  /** More than one plugin claims the table, another catalog package's
   *  migration files create it (or, outside the prefix, their evidence could
   *  not be read), or the name sits under a longer `plg_` prefix of another
   *  plugin; no purge touches it. */
  | 'contested'
  /** The stored declaration no longer passes the shape reader. */
  | 'invalid_declaration'
  /** A stored plugin declaration names a kernel table. */
  | 'kernel_relation'
  /** The declaring version had no database access (`permissions.sql`) and
   *  no database of its own: the kernel does not act on its tables. */
  | 'sql_not_declared'
  /** The plan's check whether two of this run's rows collide on a unique
   *  index failed (a timeout, a privilege): the table is not run, so a 23505
   *  cannot roll back the whole layer. */
  | 'unique_check_failed';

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
  /** ADR 0166: the table lives in the plugin's own schema and belongs to its
   *  migration role. The kernel's membership is without INHERIT, so count and
   *  DML run under `SET LOCAL ROLE <actAs>`. */
  readonly actAs?: string;
  /** Unique indexes `anonymize` must check on the data (a pseudonym column). */
  readonly uniqueChecks: readonly Exclude<UniqueRisk, 'conflict'>[];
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

/** A catalog plugin whose ledger the plan could not read (D6). */
export interface LedgerUnreadable {
  readonly pluginId: string;
  /** The SQLSTATE class (`55` lock, `57` timeout, `42` privilege or a
   *  dropped table, …); never a value. */
  readonly sqlStateClass: string;
}

export interface PluginDataReach {
  readonly targets: readonly PluginTableTarget[];
  readonly unreachable: readonly UnreachableTable[];
  readonly undeclared: readonly UndeclaredPlugin[];
  readonly freeText: readonly FreeTextNote[];
  /** Ledgers D6 could not read: those plugins' tables outside every prefix
   *  are missing from `undeclared` (`plugin_ledger_unreadable`). */
  readonly ledgerUnreadable: readonly LedgerUnreadable[];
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
  /** Kernel only: prose columns of a table without person keys (D3). */
  readonly proseColumns?: readonly string[];
  readonly ledger: string | null;
  readonly withdrawn: boolean;
  readonly declaredBy: 'kernel' | 'plugin';
  readonly actAs?: string;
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
      ...(t.proseColumns ? { proseColumns: t.proseColumns } : {}),
      ledger: null,
      withdrawn: false,
      declaredBy: 'kernel' as const,
    })),
  );
}

/** Why a stored row cannot be used at all, before the live catalog is read. */
function storedRowProblem(
  row: StoredDeclarations['tables'][number],
  person: PersonRowDeclaration | 'none' | undefined,
  issues: number,
  knownIds: ReadonlySet<string>,
): UnreachableReason | undefined {
  if (issues > 0 || person === undefined) return 'invalid_declaration';
  // A schema is only ever the plugin's own (ADR 0166); any other is not data
  // the kernel wrote.
  if (row.schemaName !== null) {
    return row.schemaName === archetypeDatabaseNames(row.pluginId).schema ? undefined : 'invalid_declaration';
  }
  // On the shared schema the ledger is stored only for a version that
  // declared `permissions.sql` (it is required there); without it the plugin
  // never had database access, and its declaration must not lend it any.
  if (row.ledger === null) return 'sql_not_declared';
  if (KERNEL_SQL_RELATIONS.has(row.table)) return 'kernel_relation';
  // ADR 0426 D1: the longest prefix owns a name. Another plugin's prefix
  // takes it when the name is outside the declaring plugin's own prefix, or
  // under it when the other prefix is at least as long — never a shorter one.
  return prefixClaimantsOf(row.table, row.pluginId, [...knownIds]).length > 0 ? 'contested' : undefined;
}

/** Stored plugin rows, re-read through the shape reader (the row is data,
 *  not code). A row that fails it, comes from a version without database
 *  access, names a kernel table, or sits under another plugin's prefix is
 *  unreachable. */
function pluginEntries(
  stored: StoredDeclarations,
  shared: string,
  knownIds: ReadonlySet<string>,
  unreachable: UnreachableTable[],
): Entry[] {
  const entries: Entry[] = [];
  for (const row of stored.tables) {
    const reread = parseSqlTablesDeclaration([{ name: row.table, person: row.person }]);
    const person = reread.tables[0]?.person;
    const problem = storedRowProblem(row, person, reread.issues.length, knownIds);
    if (problem || person === undefined) {
      if (problem) unreachable.push({ pluginId: row.pluginId, table: row.table, reason: problem });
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
      ...(row.schemaName !== null ? { actAs: archetypeDatabaseNames(row.pluginId).migrationRole } : {}),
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

/** `varchar(n)` / `char(n)` store `n + 4` in `atttypmod` (VARHDRSZ). */
const VARHDRSZ = 4;
const LENGTH_LIMITED_TYPES: ReadonlySet<string> = new Set(['varchar', 'bpchar']);

async function liveColumns(client: PoolClient, entries: readonly Entry[]): Promise<Map<string, Map<string, ColumnInfo>>> {
  const columns = new Map<string, Map<string, ColumnInfo>>();
  if (entries.length === 0) return columns;
  const res = await client.query<{
    schema: string;
    tbl: string;
    col: string;
    type: string;
    nullable: boolean;
    typmod: number;
    is_array: boolean;
  }>(
    `SELECT n.nspname AS schema, c.relname AS tbl, a.attname AS col, ty.typname AS type,
            NOT a.attnotnull AS nullable, a.atttypmod AS typmod, ty.typcategory = 'A' AS is_array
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
    const limited = LENGTH_LIMITED_TYPES.has(row.type) && row.typmod > VARHDRSZ;
    map.set(row.col, {
      type: row.type,
      nullable: row.nullable,
      ...(limited ? { maxLength: row.typmod - VARHDRSZ } : {}),
      ...(row.is_array ? { isArray: true } : {}),
    });
    columns.set(key, map);
  }
  return columns;
}

/** Unique indexes (primary keys and unique constraints included) per table.
 *  `indnullsnotdistinct` is read through `to_jsonb` so a server before 15,
 *  which has no such column, reads `false` instead of failing. */
async function liveUniqueIndexes(client: PoolClient, entries: readonly Entry[]): Promise<Map<string, UniqueIndexInfo[]>> {
  const uniques = new Map<string, UniqueIndexInfo[]>();
  if (entries.length === 0) return uniques;
  const res = await client.query<{ schema: string; tbl: string; name: string; cols: string[]; has_expr: boolean; nnd: boolean }>(
    `SELECT n.nspname AS schema, c.relname AS tbl, ic.relname AS name,
            ARRAY(SELECT a.attname::text FROM unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
                    JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
                   WHERE k.ord <= i.indnkeyatts ORDER BY k.ord) AS cols,
            EXISTS (SELECT 1 FROM unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
                     WHERE k.ord <= i.indnkeyatts AND k.attnum = 0) AS has_expr,
            COALESCE((to_jsonb(i) ->> 'indnullsnotdistinct')::boolean, false) AS nnd
       FROM pg_index i
       JOIN pg_class c ON c.oid = i.indrelid
       JOIN pg_class ic ON ic.oid = i.indexrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE i.indisunique
        AND (n.nspname, c.relname) IN (SELECT * FROM unnest($1::text[], $2::text[]))`,
    [entries.map((e) => e.schema), entries.map((e) => e.table)],
  );
  for (const row of res.rows) {
    const key = relKey(row.schema, row.tbl);
    const list = uniques.get(key) ?? [];
    list.push({ name: row.name, columns: row.cols, hasExpression: row.has_expr, nullsNotDistinct: row.nnd });
    uniques.set(key, list);
  }
  return uniques;
}

async function grantedPlugins(client: PoolClient): Promise<KnownSqlPlugin[]> {
  // Unqualified: the grant table lives where the kernel's search path puts it.
  const present = await client.query<{ ok: boolean }>("SELECT to_regclass('plugin_sql_grants') IS NOT NULL AS ok");
  if (present.rows[0]?.ok !== true) return [];
  const res = await client.query<{ plugin_id: string; ledger: string }>('SELECT plugin_id, ledger FROM plugin_sql_grants');
  return res.rows.map((r) => ({ id: r.plugin_id, ledger: r.ledger }));
}

/** `lock_timeout` of one ledger read of D6: a ledger another transaction
 *  holds locked is skipped quickly instead of holding up the erasure. */
export const LEDGER_READ_LOCK_TIMEOUT_MS = 500;

const sqlStateClassOf = (err: unknown): string => (sqlstateOf(err) ?? 'XX000').slice(0, 2);

/**
 * One plugin's ledger, read in a savepoint of its own under a short
 * `lock_timeout`. ANY failure (a lock held elsewhere, the plan's statement
 * timeout, a dropped or altered ledger, a privilege) skips this plugin and
 * returns its SQLSTATE class: D6 is a warning, and one broken ledger must not
 * fail the erasure (D4). The savepoint is rolled back on success too, which
 * also undoes the `SET LOCAL`.
 */
async function readLedgerGuarded(
  client: PoolClient,
  pluginId: string,
  ledger: string,
  shared: string,
): Promise<LedgerReading | { readonly sqlStateClass: string }> {
  await client.query('SAVEPOINT plugin_purge_ledger');
  let outcome: LedgerReading | { readonly sqlStateClass: string };
  try {
    await client.query(`SET LOCAL lock_timeout = '${String(LEDGER_READ_LOCK_TIMEOUT_MS)}ms'`);
    outcome = await readLedger(client, ledger, archetypeDatabaseNames(pluginId).schema, shared);
  } catch (err) {
    outcome = { sqlStateClass: sqlStateClassOf(err) };
  }
  await client.query('ROLLBACK TO SAVEPOINT plugin_purge_ledger');
  await client.query('RELEASE SAVEPOINT plugin_purge_ledger');
  return outcome;
}

/**
 * ADR 0425 evidence (b) for D6: per catalog plugin, the shared-schema names
 * the migration files its own ledger records as applied create. Kernel
 * relations are never a plugin's. Read-only; each ledger is read by
 * {@link readLedgerGuarded}. A ledger in the shared schema the kernel may not
 * read (42501) is reported as well; an archetype ledger it may not read is
 * not (the kernel holds its role without INHERIT; that plugin's tables are
 * its schema's).
 */
async function appliedMigrationNames(
  client: PoolClient,
  evidence: EvidenceIndex | undefined,
  shared: string,
): Promise<{ names: Map<string, Set<string>>; unreadable: LedgerUnreadable[] }> {
  const names = new Map<string, Set<string>>();
  const unreadable: LedgerUnreadable[] = [];
  for (const [id, ev] of [...(evidence ?? [])].sort(([a], [b]) => a.localeCompare(b))) {
    if (!ev.ledger || ev.files.size === 0) continue;
    const ledger = await readLedgerGuarded(client, id, ev.ledger, shared);
    if ('sqlStateClass' in ledger) {
      unreadable.push({ pluginId: id, sqlStateClass: ledger.sqlStateClass });
      continue;
    }
    if (ledger.unreadable && ledger.schema === shared) unreadable.push({ pluginId: id, sqlStateClass: '42' });
    const created = [...createdBy(ev, ledger.applied)].filter((n) => !KERNEL_SQL_RELATIONS.has(n));
    if (created.length > 0) names.set(id, new Set(created));
  }
  return { names, unreadable };
}

/**
 * ADR 0426 D1 — another plugin's migration evidence contests a plugin's
 * declared table, as in ADR 0425's attribution (`claimantsOf`): a name any
 * other catalog package's migration files create (applied or not — no ledger
 * read, so nothing here can fail open) is not the declaring plugin's to
 * erase from. Outside the declaring plugin's prefix, evidence nobody could
 * read is treated as a claim (fail closed): the catalog evidence could not be
 * built at all, or another package with database access has migration files
 * the scanner cannot read. The cost is a table named unreachable, never a
 * blocked erasure. Kernel declarations and own-schema tables are not
 * checked: the kernel knows its tables, and a schema is the plugin's alone.
 */
function contestedByEvidence(e: Entry, input: ReachInput, shared: string): boolean {
  if (e.declaredBy !== 'plugin' || e.schema !== shared || e.person === 'none') return false;
  const outsidePrefix = !e.table.startsWith(pluginTablePrefix(e.pluginId));
  if (input.evidenceUnavailable === true && outsidePrefix) return true;
  for (const [id, ev] of input.evidence ?? []) {
    if (id === e.pluginId) continue;
    if (namesOf(ev).has(e.table)) return true;
    if (outsidePrefix && ev.ledger && hasUnreadableMigrations(ev)) return true;
  }
  return false;
}

interface Owner {
  readonly id: string;
  readonly prefix: string;
  readonly schema: string;
  readonly ledger: string | null;
}

/**
 * Whose table a live relation is, for D6: the plugin whose own schema it is
 * in; in the shared schema the plugin with the LONGEST matching prefix; a name
 * outside every known prefix belongs to each plugin whose applied migrations
 * create it (evidence b).
 */
function ownersOf(
  schema: string,
  name: string,
  owners: readonly Owner[],
  migrationNames: ReadonlyMap<string, ReadonlySet<string>>,
  shared: string,
): string[] {
  const bySchema = owners.find((o) => o.schema === schema);
  if (bySchema) return [bySchema.id];
  if (schema !== shared) return [];
  const byPrefix = owners.filter((o) => name.startsWith(o.prefix)).sort((a, b) => b.prefix.length - a.prefix.length)[0];
  if (byPrefix) return [byPrefix.id];
  return [...migrationNames].filter(([, names]) => names.has(name)).map(([id]) => id);
}

/** Plugins with tables (prefix, own schema, or named by their applied
 *  migrations outside every prefix) that are not declared. */
function undeclaredPlugins(
  tables: ReadonlySet<string>,
  candidates: ReadonlyMap<string, string | null>,
  declared: ReadonlySet<string>,
  shared: string,
  migrationNames: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
): UndeclaredPlugin[] {
  const owners: Owner[] = [...candidates.keys()].map((id) => ({
    id,
    prefix: pluginTablePrefix(id),
    schema: archetypeDatabaseNames(id).schema,
    ledger: candidates.get(id) ?? null,
  }));
  const ledgers = new Map(owners.map((o) => [o.id, o.ledger]));
  const counts = new Map<string, number>();
  for (const key of tables) {
    const dot = key.indexOf('.');
    const schema = key.slice(0, dot);
    const name = key.slice(dot + 1);
    if (schema === shared && KERNEL_SQL_RELATIONS.has(name)) continue;
    for (const id of ownersOf(schema, name, owners, migrationNames, shared)) {
      if (name === ledgers.get(id) || declared.has(`${id}|${key}`)) continue;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  return [...counts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([pluginId, n]) => ({ pluginId, tables: n }));
}

export interface ReachInput {
  readonly stored: StoredDeclarations;
  readonly kernel?: Readonly<Record<string, readonly KernelTableDeclaration[]>>;
  readonly knownPlugins?: readonly KnownSqlPlugin[];
  /** ADR 0425's evidence of the catalog packages: D6 outside the prefix,
   *  and other packages' migration names contest a declared table (D1).
   *  Absent: no catalog is wired (no evidence to weigh). */
  readonly evidence?: EvidenceIndex;
  /** The catalog evidence could not be built: every plugin-declared table
   *  outside its plugin's prefix is `contested` (fail closed, D1). */
  readonly evidenceUnavailable?: boolean;
  /** Defaults to {@link SHARED_SCHEMA}; tests run in a schema of their own. */
  readonly sharedSchema?: string;
}

/** Every plugin the kernel knows to hold or have held tables: catalog
 *  plugins with `permissions.sql`, SQL grants, stored declarations and the
 *  plugins whose kernel tables the kernel declares. Id → ledger. */
async function candidatePlugins(
  client: PoolClient,
  input: ReachInput,
  kernel: Readonly<Record<string, readonly KernelTableDeclaration[]>>,
): Promise<Map<string, string | null>> {
  const candidates = new Map<string, string | null>();
  for (const p of [...(input.knownPlugins ?? []), ...(await grantedPlugins(client))]) {
    if (!candidates.get(p.id)) candidates.set(p.id, p.ledger ?? null);
  }
  for (const row of input.stored.tables) if (!candidates.has(row.pluginId)) candidates.set(row.pluginId, row.ledger);
  for (const id of Object.keys(kernel)) if (!candidates.has(id)) candidates.set(id, null);
  return candidates;
}

/** Free-text notes: declared `free_text` of a target, and the kernel's prose
 *  columns of tables without person keys (D3: named, never searched). */
function freeTextOf(e: Entry): FreeTextNote | undefined {
  const columns = e.person === 'none' ? (e.proseColumns ?? []) : (e.person.free_text ?? []);
  return columns.length > 0 ? { pluginId: e.pluginId, table: e.table, columns } : undefined;
}

/** Resolve the declarations against the live database. Read-only. */
export async function resolvePluginDataReach(client: PoolClient, input: ReachInput): Promise<PluginDataReach> {
  const unreachable: UnreachableTable[] = [];
  const shared = input.sharedSchema ?? SHARED_SCHEMA;
  const kernel = input.kernel ?? KERNEL_PERSON_DATA_DECLARATIONS;
  const candidates = await candidatePlugins(client, input, kernel);
  const entries = [
    ...kernelEntries(kernel, shared),
    ...pluginEntries(input.stored, shared, new Set(candidates.keys()), unreachable),
  ];
  // Stable: kernel declarations before the plugin's own, manifest order within.
  entries.sort((a, b) => a.pluginId.localeCompare(b.pluginId));
  // Only a declaration the purge acts on claims a table: `person: none`
  // says there is nothing to erase, so it never makes another plugin's keyed
  // declaration `contested` (it would block that plugin's purge for nothing).
  const claims = new Map<string, Set<string>>();
  for (const e of entries) {
    if (e.person === 'none') continue;
    const key = relKey(e.schema, e.table);
    claims.set(key, (claims.get(key) ?? new Set()).add(e.pluginId));
  }
  const byEvidence = new Set(entries.filter((e) => contestedByEvidence(e, input, shared)));
  const tables = await liveTables(client);
  const present = entries.filter((e) => tables.has(relKey(e.schema, e.table)));
  const active = present.filter((e) => e.person !== 'none');
  const columns = await liveColumns(client, active);
  const uniques = await liveUniqueIndexes(client, active.filter((e) => e.person !== 'none' && e.person.action === 'anonymize'));
  const targets: PluginTableTarget[] = [];
  const freeText: FreeTextNote[] = [];
  for (const e of present) {
    if (e.person === 'none') {
      const note = freeTextOf(e);
      if (note) freeText.push(note);
      continue;
    }
    const key = relKey(e.schema, e.table);
    if ((claims.get(key)?.size ?? 0) > 1 || byEvidence.has(e)) {
      unreachable.push({ pluginId: e.pluginId, table: e.table, reason: 'contested' });
      continue;
    }
    const cols = columns.get(key) ?? new Map<string, ColumnInfo>();
    const risks = e.person.action === 'anonymize' ? uniqueIndexRisks(e.person, uniques.get(key) ?? []) : [];
    const mismatch = columnMismatch(e.person, cols) ?? (risks.includes('conflict') ? 'set_unique_conflict' : undefined);
    if (mismatch) {
      unreachable.push({ pluginId: e.pluginId, table: e.table, reason: mismatch });
      continue;
    }
    const uniqueChecks = risks.filter((r): r is Exclude<UniqueRisk, 'conflict'> => r !== 'conflict');
    targets.push({ ...e, person: e.person, columns: cols, uniqueChecks });
    const note = freeTextOf(e);
    if (note) freeText.push(note);
  }
  const declared = new Set(entries.map((e) => `${e.pluginId}|${relKey(e.schema, e.table)}`));
  const migration = await appliedMigrationNames(client, input.evidence, shared);
  for (const id of migration.names.keys()) if (!candidates.has(id)) candidates.set(id, input.evidence?.get(id)?.ledger ?? null);
  return {
    targets,
    unreachable,
    undeclared: undeclaredPlugins(tables, candidates, declared, shared, migration.names),
    freeText,
    ledgerUnreadable: migration.unreadable,
  };
}
