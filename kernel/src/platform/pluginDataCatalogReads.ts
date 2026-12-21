/**
 * #2574 (ADR 0425) — the catalog reads behind a plugin data inventory, on a
 * client inside a transaction the caller holds. Every name that later
 * reaches SQL comes from these queries (`pg_class`, `pg_namespace`,
 * `pg_roles`), never from a request, and is quoted with `quoteIdentifier`.
 */

import type { PoolClient } from 'pg';

import { relationKindOf, type CountedRelation } from './pluginDataAttribution.js';
import { sqlstateOf } from './pluginDataErrors.js';
import { SHARED_SCHEMA } from './pluginDataMigrationScan.js';
import { quoteIdentifier } from './pluginMigrations.js';

/** Budget of one exact row count; past it the planner's estimate is used. */
export const PLUGIN_DATA_COUNT_TIMEOUT_MS = 2_000;
const QUERY_CANCELED = '57014';
const INSUFFICIENT_PRIVILEGE = '42501';
/** A materialized view created `WITH NO DATA` cannot be scanned until refreshed. */
const OBJECT_NOT_IN_PREREQUISITE_STATE = '55000';
const COUNTABLE: ReadonlySet<string> = new Set(['table', 'partitioned_table', 'materialized_view']);

export interface CountOptions {
  /** False: prefer the planner's estimate (the leftover listing, S16). */
  readonly exact: boolean;
  /** Only owned kernel tables need a count to distinguish an empty table from leftovers. */
  readonly countIfUnknown?: boolean;
  /** `statement_timeout` the surrounding transaction runs with. */
  readonly statementTimeoutMs: number;
}

export interface PgRelationRow {
  readonly name: string;
  readonly relkind: string;
  readonly reltuples: number;
}

/** Run `work` in a savepoint; on an error in `fallbackCodes` roll back to it
 *  and return `fallback()`, otherwise rethrow. */
async function inSavepoint<T>(
  client: PoolClient,
  work: () => Promise<T>,
  fallbackCodes: readonly string[],
  fallback: () => T,
): Promise<T> {
  await client.query('SAVEPOINT plugin_data_read');
  try {
    const value = await work();
    await client.query('RELEASE SAVEPOINT plugin_data_read');
    return value;
  } catch (err) {
    // Undoes a SET LOCAL made inside the savepoint too.
    await client.query('ROLLBACK TO SAVEPOINT plugin_data_read');
    await client.query('RELEASE SAVEPOINT plugin_data_read');
    if (!fallbackCodes.includes(sqlstateOf(err) ?? '')) throw err;
    return fallback();
  }
}

/** Exact count under a short timeout, else `reltuples` (also when the kernel
 *  may not read the table: a blueprint schema's tables are its migration role's). */
async function countRows(
  client: PoolClient,
  schema: string,
  row: PgRelationRow,
  opts: CountOptions,
): Promise<{ rows: number | null; estimated: boolean }> {
  const estimate = (): { rows: number | null; estimated: boolean } => ({
    rows: row.reltuples >= 0 ? Math.round(row.reltuples) : null,
    estimated: true,
  });
  if (!opts.exact && (!opts.countIfUnknown || row.reltuples >= 0)) return estimate();
  return inSavepoint(
    client,
    async () => {
      await client.query(`SET LOCAL statement_timeout = '${String(PLUGIN_DATA_COUNT_TIMEOUT_MS)}ms'`);
      const res = await client.query<{ n: string }>(
        `SELECT count(*)::bigint AS n FROM ${quoteIdentifier(schema)}.${quoteIdentifier(row.name)}`,
      );
      await client.query(`SET LOCAL statement_timeout = '${String(opts.statementTimeoutMs)}ms'`);
      return { rows: Number(res.rows[0]?.n ?? 0), estimated: false };
    },
    [QUERY_CANCELED, INSUFFICIENT_PRIVILEGE, OBJECT_NOT_IN_PREREQUISITE_STATE],
    estimate,
  );
}

export async function counted(
  client: PoolClient,
  schema: string,
  rows: readonly PgRelationRow[],
  opts: CountOptions,
): Promise<CountedRelation[]> {
  const out: CountedRelation[] = [];
  for (const row of rows) {
    const kind = relationKindOf(row.relkind);
    if (!kind) continue;
    const count = COUNTABLE.has(kind) ? await countRows(client, schema, row, opts) : { rows: null, estimated: false };
    out.push({ name: row.name, kind, ...count });
  }
  return out;
}

/** Relations of `schema` (sequences owned by a column go with their table;
 *  extension members are not the plugin's). */
const RELATIONS_SQL = `
  SELECT c.relname AS name, c.relkind::text AS relkind, c.reltuples::float8 AS reltuples
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'v', 'm', 'S') AND NOT c.relispartition
     AND ($2::boolean OR c.relname = ANY($3::text[]) OR ($4 <> '' AND left(c.relname, length($4)) = $4))
     AND NOT EXISTS (SELECT 1 FROM pg_depend d
                      WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid
                        AND (d.deptype = 'e' OR (c.relkind = 'S' AND d.deptype IN ('a', 'i'))))
   ORDER BY c.relname`;

export async function relationsOf(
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

export interface LedgerReading {
  /** The schema the ledger table is in, or null when there is none. */
  readonly schema: string | null;
  /** Files the ledger records as applied; empty when there is no ledger or
   *  the kernel may not read it. */
  readonly applied: ReadonlySet<string>;
  readonly unreadable: boolean;
}

/**
 * S1 — the plugin's own ledger, read inside the transaction: only the
 * migration files it records as applied count as evidence (rule b).
 */
export async function readLedger(
  client: PoolClient,
  ledger: string | null,
  blueprintSchema: string,
  /** Tests of the user purge run in a schema of their own. */
  sharedSchema: string = SHARED_SCHEMA,
): Promise<LedgerReading> {
  const none: LedgerReading = { schema: null, applied: new Set(), unreadable: false };
  if (!ledger) return none;
  const where = await client.query<{ nspname: string }>(
    `SELECT n.nspname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relname = $1 AND c.relkind IN ('r', 'p') AND n.nspname = ANY($2::text[])
      ORDER BY n.nspname = $3 DESC`,
    [ledger, [sharedSchema, blueprintSchema], sharedSchema],
  );
  const schema = where.rows[0]?.nspname;
  if (!schema) return none;
  return inSavepoint<LedgerReading>(
    client,
    async () => {
      const res = await client.query<{ filename: string }>(
        `SELECT filename FROM ${quoteIdentifier(schema)}.${quoteIdentifier(ledger)}`,
      );
      return { schema, applied: new Set(res.rows.map((r) => r.filename)), unreadable: false };
    },
    // Not readable by the kernel (a blueprint ledger), or not the shape of
    // a ledger: no rule-(b) evidence.
    [INSUFFICIENT_PRIVILEGE, '42703'],
    () => ({ schema, applied: new Set<string>(), unreadable: true }),
  );
}

export interface BlueprintObjects {
  readonly schemaExists: boolean;
  readonly roles: readonly string[];
}

export async function readBlueprintObjects(
  client: PoolClient,
  schema: string,
  roles: readonly string[],
): Promise<BlueprintObjects> {
  const ns = await client.query('SELECT 1 FROM pg_namespace WHERE nspname = $1', [schema]);
  const existing = await client.query<{ rolname: string }>(
    'SELECT rolname FROM pg_roles WHERE rolname = ANY($1::text[]) ORDER BY rolname',
    [[...roles]],
  );
  return { schemaExists: (ns.rowCount ?? 0) > 0, roles: existing.rows.map((r) => r.rolname) };
}

/**
 * S10 — objects OUTSIDE the blueprint schema that depend on something in it
 * (a view in `public` over one of its tables, a foreign key, a column
 * default). `DROP SCHEMA … CASCADE` would drop them too, so the purge
 * refuses instead. Returns their descriptions.
 */
/**
 * #2574 review — objects the blueprint roles own OUTSIDE their schema. The
 * purge drops the roles with `DROP OWNED BY`, which takes everything a role
 * owns in this database; setup never lets them create elsewhere, but a later
 * grant could. Anything found makes the purge refuse instead of dropping
 * objects the preview never showed.
 *
 * PostgreSQL keeps the TOAST table and TOAST index of a table in `pg_toast`
 * under the table's owner. Those of the schema's own tables are part of
 * their table and go with `DROP SCHEMA … CASCADE`, so they are not outside.
 */
export async function ownedOutsideSchema(
  client: PoolClient,
  roles: readonly string[],
  schema: string,
): Promise<string[]> {
  if (roles.length === 0) return [];
  const res = await client.query<{ what: string }>(
    `WITH r AS (SELECT oid FROM pg_roles WHERE rolname = ANY($1::text[])),
          ns AS (SELECT oid FROM pg_namespace WHERE nspname = $2),
          toasted AS (
            SELECT t.reltoastrelid AS oid FROM pg_class t
             WHERE t.relnamespace IN (SELECT oid FROM ns) AND t.reltoastrelid <> 0
          ),
          own_toast AS (
            SELECT oid FROM toasted
            UNION ALL
            SELECT i.indexrelid FROM pg_index i WHERE i.indrelid IN (SELECT oid FROM toasted)
          )
     SELECT 'relation ' || n.nspname || '.' || c.relname AS what
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relowner IN (SELECT oid FROM r) AND c.relnamespace NOT IN (SELECT oid FROM ns)
        AND c.oid NOT IN (SELECT oid FROM own_toast)
     UNION ALL
     SELECT 'function ' || n.nspname || '.' || p.proname
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE p.proowner IN (SELECT oid FROM r) AND p.pronamespace NOT IN (SELECT oid FROM ns)
     UNION ALL
     SELECT 'type ' || n.nspname || '.' || t.typname
       FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
      WHERE t.typowner IN (SELECT oid FROM r) AND t.typnamespace NOT IN (SELECT oid FROM ns)
        AND t.typrelid NOT IN (SELECT oid FROM own_toast)
     UNION ALL
     SELECT 'schema ' || n.nspname
       FROM pg_namespace n
      WHERE n.nspowner IN (SELECT oid FROM r) AND n.oid NOT IN (SELECT oid FROM ns)
     ORDER BY 1 LIMIT 20`,
    [roles, schema],
  );
  return res.rows.map((row) => row.what);
}

export async function foreignDependentsOfSchema(client: PoolClient, schema: string): Promise<string[]> {
  // pg_identify_object has no schema for rules, defaults and triggers, so the
  // namespace of a dependent is read from its own catalog row (its table's
  // namespace for those three). A dependent whose namespace cannot be told
  // counts as outside: the purge then refuses rather than cascades.
  const res = await client.query<{ what: string }>(
    `WITH ns AS (SELECT oid FROM pg_namespace WHERE nspname = $1),
     inside AS (
       SELECT 'pg_class'::regclass AS classid, c.oid AS objid FROM pg_class c, ns WHERE c.relnamespace = ns.oid
       UNION ALL SELECT 'pg_type'::regclass, t.oid FROM pg_type t, ns WHERE t.typnamespace = ns.oid
       UNION ALL SELECT 'pg_proc'::regclass, p.oid FROM pg_proc p, ns WHERE p.pronamespace = ns.oid
     ),
     dependents AS (
       SELECT d.classid, d.objid, d.objsubid,
              CASE d.classid
                WHEN 'pg_class'::regclass THEN (SELECT relnamespace FROM pg_class WHERE oid = d.objid)
                WHEN 'pg_type'::regclass THEN (SELECT typnamespace FROM pg_type WHERE oid = d.objid)
                WHEN 'pg_proc'::regclass THEN (SELECT pronamespace FROM pg_proc WHERE oid = d.objid)
                WHEN 'pg_constraint'::regclass THEN (SELECT connamespace FROM pg_constraint WHERE oid = d.objid)
                WHEN 'pg_rewrite'::regclass THEN (SELECT c.relnamespace FROM pg_rewrite r JOIN pg_class c ON c.oid = r.ev_class WHERE r.oid = d.objid)
                WHEN 'pg_attrdef'::regclass THEN (SELECT c.relnamespace FROM pg_attrdef a JOIN pg_class c ON c.oid = a.adrelid WHERE a.oid = d.objid)
                WHEN 'pg_trigger'::regclass THEN (SELECT c.relnamespace FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE t.oid = d.objid)
                WHEN 'pg_policy'::regclass THEN (SELECT c.relnamespace FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid WHERE p.oid = d.objid)
              END AS dep_ns
         FROM pg_depend d
         JOIN inside i ON d.refclassid = i.classid AND d.refobjid = i.objid
        WHERE d.deptype IN ('n', 'a') AND d.classid <> 'pg_default_acl'::regclass
     )
     SELECT DISTINCT o.type || ' ' || o.identity AS what
       FROM dependents x
       CROSS JOIN LATERAL pg_identify_object(x.classid, x.objid, x.objsubid) o
      WHERE COALESCE(x.dep_ns, (SELECT n.oid FROM pg_namespace n WHERE n.nspname = o.schema))
            IS DISTINCT FROM (SELECT oid FROM ns)
      ORDER BY 1 LIMIT 20`,
    [schema],
  );
  return res.rows.map((r) => r.what);
}
