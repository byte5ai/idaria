/**
 * ADR 0426 — the SQL of the plugin layer of a user purge. Pure functions.
 *
 * No plugin string reaches SQL as code:
 *
 *  - identifiers (schema, table, columns) come from the live catalog and a
 *    declaration whose names passed `PERSON_DATA_IDENTIFIER_PATTERN`; they
 *    are re-checked here and quoted (`quoteIdentifier`);
 *  - jsonb paths are bound as `text[]` parameters (`#>>`, `#>`), never
 *    spliced in;
 *  - person values, replacement texts and the pseudonym are parameters.
 *
 * A key compares the column's text (`::text`) with the form's value set
 * (`= ANY($n::text[])`); case-insensitive forms lower the column side.
 */

import {
  PERSON_DATA_IDENTIFIER_PATTERN,
  PERSON_DATA_JSON_ARRAY_STEP,
  type PersonKeyDeclaration,
  type PersonRowDeclaration,
} from '@idaria/plugin-api';

import { randomBytes } from 'node:crypto';

import { quoteIdentifier as q } from '../platform/pluginMigrations.js';
import { CASE_INSENSITIVE_FORMS, valuesForKey, type PersonValueSets } from './personIdentityValues.js';

/** One column as the catalog reports it. */
export interface ColumnInfo {
  /** `pg_type.typname` / `udt_name`: `text`, `varchar`, `jsonb`, `uuid`, … */
  readonly type: string;
  readonly nullable: boolean;
  /** `varchar(n)` / `char(n)`: the `n`; absent when the type has no limit. */
  readonly maxLength?: number;
  /** An array type (`text[]`, `uuid[]`, …): its text never equals one value. */
  readonly isArray?: boolean;
}

/** One unique index (or primary key / unique constraint) of a table. */
export interface UniqueIndexInfo {
  readonly name: string;
  /** Key columns in index order; INCLUDE columns are not part of uniqueness. */
  readonly columns: readonly string[];
  /** The index has expression parts (not checked, see {@link uniqueIndexRisk}). */
  readonly hasExpression: boolean;
  /** `NULLS NOT DISTINCT` (Postgres 15+): a `null` written by `set` collides too. */
  readonly nullsNotDistinct: boolean;
}

/** Length of the run's pseudonym: `purged:` + 16 random bytes in base64url. */
export const PSEUDONYM_LENGTH = 'purged:'.length + 22;

/** The pseudonym of one purge run (ADR 0426 D1). Written nowhere but the rows. */
export function newPseudonym(): string {
  return `purged:${randomBytes(16).toString('base64url')}`;
}

export interface ResolvedTable {
  readonly schema: string;
  readonly table: string;
  readonly columns: ReadonlyMap<string, ColumnInfo>;
}

export interface Statement {
  readonly text: string;
  readonly values: unknown[];
}

/** Why a declaration cannot be executed against the live table. */
export type ColumnMismatch =
  /** A key or `set` column does not exist. */
  | 'column_missing'
  /** A key with a `json_path` is on a column that is not json/jsonb. */
  | 'json_path_not_json'
  /** `set` writes a text into a column that holds neither text nor json. */
  | 'set_type_mismatch'
  /** `set` writes `null` into a `NOT NULL` column. */
  | 'set_not_nullable'
  /** `set` writes the pseudonym or a `{ value }` longer than a `varchar(n)` / `char(n)`. */
  | 'set_too_long'
  /** `set` writes the same text into every matched row, and a unique index
   *  over the written columns lets two such rows collide (23505). */
  | 'set_unique_conflict'
  /** A key without `json_path` on a json/jsonb column: the column's text is
   *  JSON (`"x"`), it never equals a plain value. */
  | 'json_column_without_path'
  /** A key on an array column: its text (`{a,b}`) never equals one value. */
  | 'array_column';

const TEXT_TYPES: ReadonlySet<string> = new Set(['text', 'varchar', 'bpchar', 'citext', 'name']);
const JSON_TYPES: ReadonlySet<string> = new Set(['json', 'jsonb']);

function ident(name: string): string {
  if (!PERSON_DATA_IDENTIFIER_PATTERN.test(name)) {
    throw new Error(`refusing identifier '${name}' in a purge statement`);
  }
  return q(name);
}

/** Schema names come from the catalog or `archetypeDatabaseNames`; same charset. */
function relation(table: ResolvedTable): string {
  return `${ident(table.schema)}.${ident(table.table)} AS t`;
}

type Replacement = Exclude<PersonRowDeclaration['set'], undefined>[string];

function replacementLength(replacement: Exclude<Replacement, null>): number {
  return replacement === 'pseudonym' ? PSEUDONYM_LENGTH : replacement.value.length;
}

function keyMismatch(key: PersonKeyDeclaration, column: ColumnInfo | undefined): ColumnMismatch | undefined {
  if (!column) return 'column_missing';
  if (column.isArray === true) return 'array_column';
  if (key.json_path) return JSON_TYPES.has(column.type) ? undefined : 'json_path_not_json';
  return JSON_TYPES.has(column.type) ? 'json_column_without_path' : undefined;
}

function setMismatch(replacement: Replacement, column: ColumnInfo | undefined): ColumnMismatch | undefined {
  if (!column) return 'column_missing';
  if (replacement === null) return column.nullable ? undefined : 'set_not_nullable';
  if (!TEXT_TYPES.has(column.type) && !JSON_TYPES.has(column.type)) return 'set_type_mismatch';
  if (column.maxLength !== undefined && replacementLength(replacement) > column.maxLength) return 'set_too_long';
  return undefined;
}

/** The first problem a declaration has against the live columns, if any. */
export function columnMismatch(person: PersonRowDeclaration, columns: ReadonlyMap<string, ColumnInfo>): ColumnMismatch | undefined {
  for (const key of person.keys) {
    const mismatch = keyMismatch(key, columns.get(key.column));
    if (mismatch) return mismatch;
  }
  for (const [name, replacement] of Object.entries(person.set ?? {})) {
    const mismatch = setMismatch(replacement, columns.get(name));
    if (mismatch) return mismatch;
  }
  return undefined;
}

/**
 * Whether `anonymize` can break a unique index (ADR 0426 D1, `pseudonym` is one
 * value per run). Per index over a column `set` writes a constant into:
 *
 *  - `conflict`: the index holds a fixed `{ value }` (or a `null` under `NULLS
 *    NOT DISTINCT`) and no pseudonym column. The second person anonymised into
 *    the same group collides, whatever this run's rows hold — a static fault
 *    of the declaration.
 *  - `{ groupBy }`: the index holds a pseudonym column. The pseudonym is new
 *    per run, so only two rows of THIS run can collide: two matched rows that
 *    agree on the index's other columns. The plan checks that on the data.
 *
 * An index that holds a column `set` to `null` (nulls distinct) never
 * collides. Expression parts of an index are not evaluated: their columns
 * count as unwritten.
 */
export type UniqueRisk = 'conflict' | { readonly index: string; readonly groupBy: readonly string[]; readonly nullsNotDistinct: boolean };

export function uniqueIndexRisks(person: PersonRowDeclaration, uniques: readonly UniqueIndexInfo[]): UniqueRisk[] {
  const set = person.set ?? {};
  const risks: UniqueRisk[] = [];
  for (const index of uniques) {
    const written = index.columns.filter((c) => Object.hasOwn(set, c));
    if (written.length === 0) continue;
    if (written.some((c) => set[c] === null) && !index.nullsNotDistinct) continue;
    if (!written.some((c) => set[c] === 'pseudonym')) {
      risks.push('conflict');
      continue;
    }
    risks.push({
      index: index.name,
      groupBy: index.columns.filter((c) => !written.includes(c)),
      nullsNotDistinct: index.nullsNotDistinct,
    });
  }
  return risks;
}

class Params {
  readonly values: unknown[] = [];
  add(value: unknown): string {
    this.values.push(value);
    return `$${String(this.values.length)}`;
  }
}

function keyPredicate(key: PersonKeyDeclaration, values: readonly string[], params: Params): string {
  const lower = CASE_INSENSITIVE_FORMS.has(key.form);
  const set = `${params.add([...values])}::text[]`;
  const compare = (expr: string): string => `${lower ? `lower(${expr})` : expr} = ANY(${set})`;
  const column = `t.${ident(key.column)}`;
  if (!key.json_path) return compare(`${column}::text`);
  const step = key.json_path.indexOf(PERSON_DATA_JSON_ARRAY_STEP);
  if (step < 0) return compare(`(${column}::jsonb #>> ${params.add([...key.json_path])}::text[])`);
  const outer = `(${column}::jsonb #> ${params.add(key.json_path.slice(0, step))}::text[])`;
  const inner = params.add(key.json_path.slice(step + 1));
  // A value that is no array has no elements; never an error that would roll
  // back the whole purge.
  return (
    `EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(${outer}) = 'array' ` +
    `THEN ${outer} ELSE '[]'::jsonb END) AS e(v) WHERE ${compare(`(e.v #>> ${inner}::text[])`)})`
  );
}

/** `WHERE` of the matching rows, or `undefined` when no key has a value. */
function matchClause(person: PersonRowDeclaration, sets: PersonValueSets, params: Params): string | undefined {
  const predicates: string[] = [];
  for (const key of person.keys) {
    const values = valuesForKey(sets, key);
    if (values.length > 0) predicates.push(keyPredicate(key, values, params));
  }
  return predicates.length > 0 ? predicates.map((p) => `(${p})`).join(' OR ') : undefined;
}

export function countStatement(table: ResolvedTable, person: PersonRowDeclaration, sets: PersonValueSets): Statement | undefined {
  const params = new Params();
  const where = matchClause(person, sets, params);
  if (!where) return undefined;
  return { text: `SELECT count(*)::int AS n FROM ${relation(table)} WHERE ${where}`, values: params.values };
}

/** `DELETE` of the matching rows; `RETURNING` the object keys when asked. */
export function deleteStatement(
  table: ResolvedTable,
  person: PersonRowDeclaration,
  sets: PersonValueSets,
  objectKeyColumn?: string,
): Statement | undefined {
  const params = new Params();
  const where = matchClause(person, sets, params);
  if (!where) return undefined;
  const returning = objectKeyColumn ? ` RETURNING t.${ident(objectKeyColumn)}::text AS object_key` : '';
  return { text: `DELETE FROM ${relation(table)} WHERE ${where}${returning}`, values: params.values };
}

/**
 * Whether two matched rows agree on `groupBy` (the unwritten columns of a
 * unique index that holds a pseudonym column): after the `UPDATE` they would
 * collide. `GROUP BY ()` when the index holds written columns only.
 */
export function uniqueConflictStatement(
  table: ResolvedTable,
  person: PersonRowDeclaration,
  sets: PersonValueSets,
  risk: Exclude<UniqueRisk, 'conflict'>,
): Statement | undefined {
  const params = new Params();
  const where = matchClause(person, sets, params);
  if (!where) return undefined;
  const columns = risk.groupBy.map((c) => `t.${ident(c)}`);
  // Nulls are distinct by default: a row with a null there collides with nothing.
  const notNull = risk.nullsNotDistinct ? '' : columns.map((c) => ` AND ${c} IS NOT NULL`).join('');
  return {
    text:
      `SELECT EXISTS (SELECT 1 FROM ${relation(table)} WHERE (${where})${notNull} ` +
      `GROUP BY ${columns.length > 0 ? columns.join(', ') : '()'} HAVING count(*) > 1) AS conflict`,
    values: params.values,
  };
}

function replacementExpr(type: string, replacement: Replacement, pseudonym: string, params: Params): string {
  if (replacement === null) return 'NULL';
  const text = replacement === 'pseudonym' ? pseudonym : replacement.value;
  const param = params.add(text);
  if (type === 'jsonb') return `to_jsonb(${param}::text)`;
  if (type === 'json') return `to_json(${param}::text)`;
  return param;
}

/** `UPDATE … SET` of the declared replacements on the matching rows. */
export function anonymizeStatement(
  table: ResolvedTable,
  person: PersonRowDeclaration,
  sets: PersonValueSets,
  pseudonym: string,
): Statement | undefined {
  const params = new Params();
  const assignments = Object.entries(person.set ?? {}).map(([column, replacement]) => {
    const type = table.columns.get(column)?.type ?? 'text';
    return `${ident(column)} = ${replacementExpr(type, replacement, pseudonym, params)}`;
  });
  if (assignments.length === 0) return undefined;
  const where = matchClause(person, sets, params);
  if (!where) return undefined;
  return { text: `UPDATE ${relation(table)} SET ${assignments.join(', ')} WHERE ${where}`, values: params.values };
}
