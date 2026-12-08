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

import { quoteIdentifier as q } from '../platform/pluginMigrations.js';
import { CASE_INSENSITIVE_FORMS, valuesForKey, type PersonValueSets } from './personIdentityValues.js';

/** One column as the catalog reports it. */
export interface ColumnInfo {
  /** `pg_type.typname` / `udt_name`: `text`, `varchar`, `jsonb`, `uuid`, … */
  readonly type: string;
  readonly nullable: boolean;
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
  | 'set_not_nullable';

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

/** The first problem a declaration has against the live columns, if any. */
export function columnMismatch(person: PersonRowDeclaration, columns: ReadonlyMap<string, ColumnInfo>): ColumnMismatch | undefined {
  for (const key of person.keys) {
    const column = columns.get(key.column);
    if (!column) return 'column_missing';
    if (key.json_path && !JSON_TYPES.has(column.type)) return 'json_path_not_json';
  }
  for (const [name, replacement] of Object.entries(person.set ?? {})) {
    const column = columns.get(name);
    if (!column) return 'column_missing';
    if (replacement === null) {
      if (!column.nullable) return 'set_not_nullable';
    } else if (!TEXT_TYPES.has(column.type) && !JSON_TYPES.has(column.type)) {
      return 'set_type_mismatch';
    }
  }
  return undefined;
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

function replacementExpr(type: string, replacement: Exclude<PersonRowDeclaration['set'], undefined>[string], pseudonym: string, params: Params): string {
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
