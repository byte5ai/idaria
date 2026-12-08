/**
 * ADR 0426 — the user purge reaches plugin data through declared person
 * tables.
 *
 * A plugin lists every table it owns under `permissions.sql.tables` and says,
 * per table, which columns hold a person key and what happens to a matching
 * row when one person is erased. Per-person files in its own memory trees go
 * under `permissions.memory.person_paths`. The kernel stores the declaration
 * when the plugin activates and executes it itself, also after the plugin was
 * uninstalled: no plugin code runs during a purge.
 *
 * ```yaml
 * permissions:
 *   sql:
 *     ledger: plg_acme_tool_migrations
 *     tables:
 *       - name: plg_acme_tool_contributions
 *         person:
 *           keys: [{ column: participant_principal, form: principal }]
 *           action: delete
 *       - name: plg_acme_tool_participants
 *         person:
 *           keys:
 *             - { column: principal_id, form: principal }
 *             - { column: email, form: email }
 *           action: anonymize
 *           set: { principal_id: pseudonym, display_name: { value: "removed" }, email: null }
 *           free_text: [note]
 *       - name: acme_meeting_states
 *         person:
 *           keys: [{ column: state, json_path: [organizer, aadObjectId], form: aad_object_id }]
 *           action: delete
 *       - name: notion_pages
 *         person: none
 *   memory:
 *     trees: [pairings]
 *     person_paths: ["pairings/dm/{channel_user_id}.json"]
 * ```
 *
 * {@link parseSqlTablesDeclaration} and {@link parsePersonPathsDeclaration}
 * are the one reader of the shape, for the kernel and for a plugin's own
 * contract test. A problem is never repaired: the kernel refuses to activate
 * a plugin whose declaration has one. Which names a plugin may declare (its
 * own prefix, never a kernel table) and which memory trees are its own is
 * decided by the kernel, which knows the other plugins.
 */

/** The identity forms a person key can hold (ADR 0426 D3). The kernel builds
 *  one value set per form from the purge's plan and matches by equality. */
export const PERSON_IDENTITY_FORMS = [
  /** The idaria user id (the person's `User` cluster). */
  'idaria_user_id',
  /** `users.id` of the person's web accounts. */
  'account_id',
  /** `<kind>:<id>` of every linked channel identity. */
  'channel_identity',
  /** The raw channel user id of every identity; `channel` narrows it. */
  'channel_user_id',
  /** The AAD object ids of the person's Teams identities. */
  'aad_object_id',
  /** `user:<channel-user-id>` (ADR 0032), per identity. */
  'principal',
  /** The routing form of spec 2042 §5.3 (`user:<kind>-user:<id>`, `user:<e-mail>`). */
  'routing_principal',
  /** The person's e-mail addresses, compared without case. */
  'email',
] as const;

export type PersonIdentityForm = (typeof PERSON_IDENTITY_FORMS)[number];

/** A table or column name a declaration may use. Lower case, unquoted, within
 *  Postgres' 63-byte identifier limit. */
export const PERSON_DATA_IDENTIFIER_PATTERN = /^[a-z_][a-z0-9_]{0,62}$/;

/** A channel kind that narrows a `channel_user_id` key (`teams`, `telegram`, …). */
export const PERSON_DATA_CHANNEL_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;

/** Most tables one manifest declares. */
export const PERSON_DATA_MAX_TABLES = 128;

/** Most keys one table declares. */
export const PERSON_DATA_MAX_KEYS = 16;

/** Most segments of one `json_path`. */
export const PERSON_DATA_MAX_JSON_PATH = 8;

/** Longest segment of a `json_path`. */
export const PERSON_DATA_JSON_SEGMENT_MAX_LENGTH = 128;

/** The `json_path` segment that steps into every element of an array. At most
 *  one per path. */
export const PERSON_DATA_JSON_ARRAY_STEP = '*';

/** Longest replacement text of a `set: { column: { value } }` entry. */
export const PERSON_DATA_SET_VALUE_MAX_LENGTH = 200;

/** Most entries of `permissions.memory.person_paths`. */
export const PERSON_PATHS_MAX = 32;

/** Longest path template. */
export const PERSON_PATH_MAX_LENGTH = 256;

/** One person key of a table: a column, optionally a path into its jsonb, and
 *  the identity form the value has. A row matches when any key matches. */
export interface PersonKeyDeclaration {
  readonly column: string;
  /** Object keys into a json/jsonb column; at most one
   *  {@link PERSON_DATA_JSON_ARRAY_STEP} for an array level. */
  readonly json_path?: readonly string[];
  readonly form: PersonIdentityForm;
  /** Only with `form: channel_user_id`: the channel kind the ids belong to. */
  readonly channel?: string;
}

/** What `anonymize` writes into a column: SQL `NULL`, a fixed text (bound as a
 *  parameter), or the purge run's pseudonym (`purged:<random>`, the same in
 *  every table of one run, stored nowhere else). */
export type PersonColumnReplacement = null | { readonly value: string } | 'pseudonym';

/** How a table holds person data. */
export interface PersonRowDeclaration {
  readonly keys: readonly PersonKeyDeclaration[];
  /** `delete` removes a matching row; `anonymize` keeps it and applies `set`. */
  readonly action: 'delete' | 'anonymize';
  /** Under `anonymize`: the replacement per column. Every key column needs an
   *  entry; a key with a `json_path` is replaced as a whole column, by `null`
   *  or a value only. Not allowed with `delete`. */
  readonly set?: Readonly<Record<string, PersonColumnReplacement>>;
  /** Columns that hold prose. Never searched; named in the purge preview. */
  readonly free_text?: readonly string[];
}

/** One entry of `permissions.sql.tables`. */
export interface SqlTableDeclaration {
  /** Unqualified table name. For a plugin that owns its database (ADR 0166)
   *  a table of its schema, otherwise of the shared schema. */
  readonly name: string;
  /** `none` for a table without person data. */
  readonly person: PersonRowDeclaration | 'none';
}

/**
 * The shape of `permissions.memory` in a plugin manifest. `reads`, `writes`
 * and `trees` predate this type; `person_paths` is ADR 0426.
 */
export interface MemoryPermission {
  readonly reads?: readonly string[];
  readonly writes?: readonly string[];
  /** ADR 0256 — the top-level `/memories` trees the plugin owns. */
  readonly trees?: readonly string[];
  /**
   * ADR 0426 — path templates of per-person files or folders, relative to
   * `/memories`, inside one of the plugin's own trees, with one placeholder
   * naming an identity form: `pairings/dm/{channel_user_id}.json`. A user
   * purge deletes every match. A file that holds several people is not
   * reachable this way.
   */
  readonly person_paths?: readonly string[];
}

/** Why a declaration was refused. */
export type PersonDataDeclarationProblem =
  /** `tables` or `person_paths` is not a list. */
  | 'not_a_list'
  /** More entries than the limit. */
  | 'too_many'
  /** A table entry is not a mapping. */
  | 'not_an_entry'
  /** `name` is missing or not of {@link PERSON_DATA_IDENTIFIER_PATTERN}. */
  | 'invalid_name'
  /** An earlier entry names the same table. */
  | 'duplicate_name'
  /** `person` is neither `none` nor a mapping. */
  | 'invalid_person'
  /** `keys` is missing, empty, too long or not a list. */
  | 'invalid_keys'
  /** A column name is not of {@link PERSON_DATA_IDENTIFIER_PATTERN}. */
  | 'invalid_column'
  /** `json_path` is empty, too long, has an invalid segment or more than one array step. */
  | 'invalid_json_path'
  /** `form` is not one of {@link PERSON_IDENTITY_FORMS}. */
  | 'invalid_form'
  /** `channel` is malformed, or set with a form other than `channel_user_id`. */
  | 'invalid_channel'
  /** `action` is not `delete` or `anonymize`. */
  | 'invalid_action'
  /** `set` is not a mapping of column to `null`, `{ value }` or `pseudonym`. */
  | 'invalid_set'
  /** `set` given with `delete`. */
  | 'set_with_delete'
  /** Under `anonymize` a key column has no `set` entry. */
  | 'key_column_not_set'
  /** A key with a `json_path` is set to `pseudonym`: the kernel does not
   *  rewrite inside jsonb, it replaces the whole column. */
  | 'json_key_pseudonym'
  /** `free_text` is not a list of column names. */
  | 'invalid_free_text'
  /** A memory path template is malformed. */
  | 'invalid_person_path';

export interface PersonDataDeclarationIssue {
  /** Where in the block, e.g. `tables[2].person.keys[0].form`. */
  readonly at: string;
  readonly problem: PersonDataDeclarationProblem;
}

export interface ParsedSqlTables {
  readonly tables: readonly SqlTableDeclaration[];
  readonly issues: readonly PersonDataDeclarationIssue[];
}

export interface ParsedPersonPaths {
  readonly paths: readonly string[];
  readonly issues: readonly PersonDataDeclarationIssue[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && PERSON_DATA_IDENTIFIER_PATTERN.test(value);
}

/** Whether `value` names an identity form. */
export function isPersonIdentityForm(value: unknown): value is PersonIdentityForm {
  return typeof value === 'string' && (PERSON_IDENTITY_FORMS as readonly string[]).includes(value);
}

// Control and format characters cannot be part of a json_path segment.
// eslint-disable-next-line no-control-regex
const UNPRINTABLE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\ufeff]/;

function readJsonPath(raw: unknown): readonly string[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > PERSON_DATA_MAX_JSON_PATH) return undefined;
  let arraySteps = 0;
  for (const segment of raw) {
    if (typeof segment !== 'string' || segment.length === 0) return undefined;
    if (segment.length > PERSON_DATA_JSON_SEGMENT_MAX_LENGTH || UNPRINTABLE.test(segment)) return undefined;
    if (segment === PERSON_DATA_JSON_ARRAY_STEP) arraySteps += 1;
  }
  return arraySteps <= 1 ? (raw as string[]) : undefined;
}

function readKey(raw: unknown, at: string, issues: PersonDataDeclarationIssue[]): PersonKeyDeclaration | undefined {
  if (!isRecord(raw)) {
    issues.push({ at, problem: 'invalid_keys' });
    return undefined;
  }
  if (!isIdentifier(raw['column'])) {
    issues.push({ at: `${at}.column`, problem: 'invalid_column' });
    return undefined;
  }
  if (!isPersonIdentityForm(raw['form'])) {
    issues.push({ at: `${at}.form`, problem: 'invalid_form' });
    return undefined;
  }
  const form = raw['form'];
  let jsonPath: readonly string[] | undefined;
  if (raw['json_path'] !== undefined) {
    jsonPath = readJsonPath(raw['json_path']);
    if (!jsonPath) {
      issues.push({ at: `${at}.json_path`, problem: 'invalid_json_path' });
      return undefined;
    }
  }
  const channel = raw['channel'];
  if (
    channel !== undefined &&
    (form !== 'channel_user_id' || typeof channel !== 'string' || !PERSON_DATA_CHANNEL_PATTERN.test(channel))
  ) {
    issues.push({ at: `${at}.channel`, problem: 'invalid_channel' });
    return undefined;
  }
  return {
    column: raw['column'],
    form,
    ...(jsonPath ? { json_path: [...jsonPath] } : {}),
    ...(typeof channel === 'string' ? { channel } : {}),
  };
}

function readReplacement(raw: unknown): PersonColumnReplacement | undefined {
  if (raw === null) return null;
  if (raw === 'pseudonym') return 'pseudonym';
  if (isRecord(raw) && Object.keys(raw).length === 1) {
    const value = raw['value'];
    if (typeof value === 'string' && value.length <= PERSON_DATA_SET_VALUE_MAX_LENGTH && !UNPRINTABLE.test(value)) {
      return { value };
    }
  }
  return undefined;
}

function readSet(
  raw: unknown,
  at: string,
  issues: PersonDataDeclarationIssue[],
): Record<string, PersonColumnReplacement> | undefined {
  if (!isRecord(raw) || Object.keys(raw).length === 0) {
    issues.push({ at, problem: 'invalid_set' });
    return undefined;
  }
  const set: Record<string, PersonColumnReplacement> = {};
  for (const [column, value] of Object.entries(raw)) {
    const replacement = readReplacement(value);
    if (!PERSON_DATA_IDENTIFIER_PATTERN.test(column) || replacement === undefined) {
      issues.push({ at: `${at}.${column}`, problem: 'invalid_set' });
      return undefined;
    }
    set[column] = replacement;
  }
  return set;
}

function readFreeText(raw: unknown, at: string, issues: PersonDataDeclarationIssue[]): string[] | undefined {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || !raw.every(isIdentifier)) {
    issues.push({ at, problem: 'invalid_free_text' });
    return undefined;
  }
  return [...new Set(raw)];
}

/** The anonymize rules that tie `set` to the keys. */
function checkAnonymize(
  keys: readonly PersonKeyDeclaration[],
  set: Readonly<Record<string, PersonColumnReplacement>>,
  at: string,
  issues: PersonDataDeclarationIssue[],
): boolean {
  for (const key of keys) {
    if (!(key.column in set)) {
      issues.push({ at: `${at}.set.${key.column}`, problem: 'key_column_not_set' });
      return false;
    }
    if (key.json_path && set[key.column] === 'pseudonym') {
      issues.push({ at: `${at}.set.${key.column}`, problem: 'json_key_pseudonym' });
      return false;
    }
  }
  return true;
}

function readPerson(raw: unknown, at: string, issues: PersonDataDeclarationIssue[]): SqlTableDeclaration['person'] | undefined {
  if (raw === 'none') return 'none';
  if (!isRecord(raw)) {
    issues.push({ at, problem: 'invalid_person' });
    return undefined;
  }
  const rawKeys = raw['keys'];
  if (!Array.isArray(rawKeys) || rawKeys.length === 0 || rawKeys.length > PERSON_DATA_MAX_KEYS) {
    issues.push({ at: `${at}.keys`, problem: 'invalid_keys' });
    return undefined;
  }
  const keys: PersonKeyDeclaration[] = [];
  for (const [index, rawKey] of rawKeys.entries()) {
    const key = readKey(rawKey, `${at}.keys[${String(index)}]`, issues);
    if (!key) return undefined;
    keys.push(key);
  }
  const action = raw['action'];
  if (action !== 'delete' && action !== 'anonymize') {
    issues.push({ at: `${at}.action`, problem: 'invalid_action' });
    return undefined;
  }
  const freeText = readFreeText(raw['free_text'], `${at}.free_text`, issues);
  if (!freeText) return undefined;
  const base: PersonRowDeclaration = { keys, action, ...(freeText.length > 0 ? { free_text: freeText } : {}) };
  if (action === 'delete') {
    if (raw['set'] !== undefined) {
      issues.push({ at: `${at}.set`, problem: 'set_with_delete' });
      return undefined;
    }
    return base;
  }
  const set = readSet(raw['set'], `${at}.set`, issues);
  if (!set || !checkAnonymize(keys, set, at, issues)) return undefined;
  return { ...base, set };
}

/**
 * Read `permissions.sql.tables`. Absent = no declaration (`tables` empty, no
 * issues). Every refused entry is reported; the kernel fails the activation
 * when `issues` is not empty.
 */
export function parseSqlTablesDeclaration(raw: unknown): ParsedSqlTables {
  if (raw === undefined || raw === null) return { tables: [], issues: [] };
  if (!Array.isArray(raw)) return { tables: [], issues: [{ at: 'tables', problem: 'not_a_list' }] };
  if (raw.length > PERSON_DATA_MAX_TABLES) return { tables: [], issues: [{ at: 'tables', problem: 'too_many' }] };
  const tables: SqlTableDeclaration[] = [];
  const issues: PersonDataDeclarationIssue[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of raw.entries()) {
    const at = `tables[${String(index)}]`;
    if (!isRecord(entry)) {
      issues.push({ at, problem: 'not_an_entry' });
      continue;
    }
    const name = entry['name'];
    if (!isIdentifier(name)) {
      issues.push({ at: `${at}.name`, problem: 'invalid_name' });
      continue;
    }
    if (seen.has(name)) {
      issues.push({ at: `${at}.name`, problem: 'duplicate_name' });
      continue;
    }
    seen.add(name);
    const person = readPerson(entry['person'], `${at}.person`, issues);
    if (person !== undefined) tables.push({ name, person });
  }
  return { tables, issues };
}

/** `{form}` inside a path template. */
export const PERSON_PATH_PLACEHOLDER_PATTERN = /\{([a-z_]+)\}/g;

const PERSON_PATH_SEGMENT_PATTERN = /^[A-Za-z0-9._{}-]+$/;

/** The identity form a valid path template names, or `undefined` when the
 *  template is not valid: relative, no `..`, no empty segment, exactly one
 *  placeholder, not in the first segment (the tree). */
export function personPathForm(template: string): PersonIdentityForm | undefined {
  if (template.length === 0 || template.length > PERSON_PATH_MAX_LENGTH) return undefined;
  const segments = template.split('/');
  if (segments.length < 2) return undefined;
  if (segments.some((s) => s.length === 0 || s === '.' || s === '..' || !PERSON_PATH_SEGMENT_PATTERN.test(s))) {
    return undefined;
  }
  const matches = [...template.matchAll(PERSON_PATH_PLACEHOLDER_PATTERN)];
  if (matches.length !== 1) return undefined;
  if ((template.match(/[{}]/g) ?? []).length !== 2) return undefined;
  if ((segments[0] ?? '').includes('{')) return undefined;
  const form = matches[0]?.[1];
  return isPersonIdentityForm(form) ? form : undefined;
}

/** Read `permissions.memory.person_paths`. Absent = none. */
export function parsePersonPathsDeclaration(raw: unknown): ParsedPersonPaths {
  if (raw === undefined || raw === null) return { paths: [], issues: [] };
  if (!Array.isArray(raw)) return { paths: [], issues: [{ at: 'person_paths', problem: 'not_a_list' }] };
  if (raw.length > PERSON_PATHS_MAX) return { paths: [], issues: [{ at: 'person_paths', problem: 'too_many' }] };
  const paths: string[] = [];
  const issues: PersonDataDeclarationIssue[] = [];
  for (const [index, entry] of raw.entries()) {
    if (typeof entry !== 'string' || personPathForm(entry) === undefined) {
      issues.push({ at: `person_paths[${String(index)}]`, problem: 'invalid_person_path' });
      continue;
    }
    if (!paths.includes(entry)) paths.push(entry);
  }
  return { paths, issues };
}
