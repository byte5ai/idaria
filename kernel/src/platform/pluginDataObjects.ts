/**
 * #2574 (ADR 0425, D1 + S6) — object-store files behind plugin-owned kernel
 * rows (`teams_attachments.storage_key`, ADR-0115).
 *
 * Keys are collected inside the purge's transaction, before the rows go.
 * Only keys under the Teams attachment prefix are deleted, and none that a
 * kernel row still points at (a dataset's source file, a generated-object
 * record, an attachment scope binding). The files are deleted after the
 * commit, best effort. Every key that stays is named in the second audit row
 * (admin-only); logs carry counts only.
 *
 * The user purge (ADR 0426 D5) deletes single `teams_attachments` rows and
 * uses the same rules through {@link referencedObjectKeys},
 * {@link splitObjectKeys} and {@link deleteObjects}; it adds the remaining
 * `teams_attachments` rows as a reference, because other people's rows stay.
 */

import type { PoolClient } from 'pg';

import { OBJECT_KEY_COLUMNS, type PluginDataInventory } from './pluginDataInventory.js';
import { SHARED_SCHEMA } from './pluginDataMigrationScan.js';
import { quoteIdentifier as q } from './pluginMigrations.js';
import { isPlainKeyRest, recordedKeySpace } from './tigrisStoreFacade.js';

/** A kernel column whose value keeps an object alive. */
export interface ObjectKeyReference {
  readonly table: string;
  readonly column: string;
}

/** Kernel rows that keep an object alive: deleting the file would break them. */
export const OBJECT_KEY_REFERENCES: readonly ObjectKeyReference[] = Object.freeze([
  { table: 'datasets', column: 'source_storage_key' },
  { table: 'generated_objects', column: 'storage_key' },
  { table: 'attachment_scope_bindings', column: 'storage_key' },
]);

export interface ObjectKeyPlan {
  readonly toDelete: readonly string[];
  /** Outside the attachment prefix, or still referenced by a kernel row. */
  readonly skipped: readonly string[];
}

export interface ObjectDeleter {
  delete?(key: string): Promise<void>;
}

export interface ObjectDeleteOutcome {
  readonly deleted: number;
  readonly failed: number;
  /** Left in place because the kernel has no object store that deletes. */
  readonly not_deleted: number;
  /** Outside the attachment prefix, or still referenced by a kernel row. */
  readonly skipped: number;
}

export interface ReferenceReadOptions {
  /** Schema of the kernel tables; tests run in a schema of their own. */
  readonly schema?: string;
  /** Read in addition to {@link OBJECT_KEY_REFERENCES}. */
  readonly extraReferences?: readonly ObjectKeyReference[];
  /** Turns a failed read of one reference table into the caller's error. */
  readonly wrapError?: (table: string, err: unknown) => Error;
}

/**
 * Whether a key lies under the attachment prefix and its rest names a plain
 * object (the facade's rule: no empty, `.` or `..` segment, no backslash or
 * control character).
 * ADR 0446 — the prefix is read as the Teams key space is: one that equals or
 * overlaps a root the kernel writes under names no key, so nothing is deleted.
 */
function isUnderPrefix(key: string, keyPrefix: string): boolean {
  const prefix = recordedKeySpace(keyPrefix);
  return prefix !== undefined && key.startsWith(prefix) && isPlainKeyRest(key.slice(prefix.length));
}

/**
 * One or several prefixes: the current one and those recorded at an uninstall
 * (`keptObjectKeyPrefixes.ts`). A key under any of them is under the prefix.
 */
export type ObjectKeyPrefixes = string | readonly string[];

function isUnderAnyPrefix(key: string, keyPrefixes: ObjectKeyPrefixes): boolean {
  const list = typeof keyPrefixes === 'string' ? [keyPrefixes] : keyPrefixes;
  return list.some((prefix) => isUnderPrefix(key, prefix));
}

/** The keys among `keys` that a kernel row still references. */
export async function referencedObjectKeys(
  client: PoolClient,
  keys: readonly string[],
  opts: ReferenceReadOptions = {},
): Promise<Set<string>> {
  const referenced = new Set<string>();
  if (keys.length === 0) return referenced;
  const schema = opts.schema ?? SHARED_SCHEMA;
  for (const ref of [...OBJECT_KEY_REFERENCES, ...(opts.extraReferences ?? [])]) {
    try {
      const present = await client.query<{ ok: boolean }>('SELECT to_regclass($1) IS NOT NULL AS ok', [
        `${q(schema)}.${q(ref.table)}`,
      ]);
      if (present.rows[0]?.ok !== true) continue;
      const res = await client.query<{ k: string }>(
        `SELECT DISTINCT ${q(ref.column)}::text AS k FROM ${q(schema)}.${q(ref.table)} WHERE ${q(ref.column)}::text = ANY($1::text[])`,
        [[...keys]],
      );
      for (const row of res.rows) referenced.add(row.k);
    } catch (err) {
      throw opts.wrapError ? opts.wrapError(ref.table, err) : err;
    }
  }
  return referenced;
}

/**
 * Split keys by the deletion rules: under the attachment prefix and not
 * referenced → deleted; everything else → skipped (kept, named in the audit).
 */
export function splitObjectKeys(
  keys: readonly string[],
  keyPrefix: ObjectKeyPrefixes,
  referenced: ReadonlySet<string>,
): ObjectKeyPlan {
  const toDelete: string[] = [];
  const skipped: string[] = [];
  for (const key of keys) (isUnderAnyPrefix(key, keyPrefix) && !referenced.has(key) ? toDelete : skipped).push(key);
  return { toDelete, skipped };
}

/** Apply the rules to collected keys: read the references of the keys under
 *  the prefix (only those can be deleted), then split. */
export async function planObjectKeys(
  client: PoolClient,
  keys: readonly string[],
  keyPrefix: ObjectKeyPrefixes,
  opts: ReferenceReadOptions = {},
): Promise<ObjectKeyPlan> {
  const underPrefix = keys.filter((k) => isUnderAnyPrefix(k, keyPrefix));
  return splitObjectKeys(keys, keyPrefix, await referencedObjectKeys(client, underPrefix, opts));
}

export interface PerPluginPlanOptions extends ReferenceReadOptions {
  /** The prefix a plugin writes under now; undefined when it has none. */
  readonly currentPrefix: (pluginId: string) => string | undefined;
  /** The prefixes recorded for one plugin (`keptObjectKeyPrefixes.ts`). */
  readonly keptPrefixes: (pluginId: string) => Promise<readonly string[]>;
}

/**
 * #2727 — keys collected from several plugins' rows, each judged against its
 * own plugin's current prefix and the prefixes recorded for that plugin only:
 * another plugin's prefix never makes a key deletable.
 */
export async function planObjectKeysPerPlugin(
  client: PoolClient,
  keysByPlugin: ReadonlyMap<string, readonly string[]>,
  opts: PerPluginPlanOptions,
): Promise<ObjectKeyPlan> {
  const toDelete: string[] = [];
  const skipped: string[] = [];
  for (const [pluginId, keys] of keysByPlugin) {
    if (keys.length === 0) continue;
    const current = opts.currentPrefix(pluginId);
    const prefixes = [...(current === undefined ? [] : [current]), ...(await opts.keptPrefixes(pluginId))];
    const plan = await planObjectKeys(client, keys, prefixes, opts);
    toDelete.push(...plan.toDelete);
    skipped.push(...plan.skipped);
  }
  return { toDelete, skipped };
}

/** The keys of the plugin's kernel rows, split into deletable and kept. */
export async function collectObjectKeys(
  client: PoolClient,
  inv: PluginDataInventory,
  keyPrefix: ObjectKeyPrefixes,
): Promise<ObjectKeyPlan> {
  const keys: string[] = [];
  for (const table of inv.kernel_tables) {
    const column = OBJECT_KEY_COLUMNS[table.name];
    if (!column) continue;
    const res = await client.query<{ k: string }>(
      `SELECT ${q(column)} AS k FROM ${q(SHARED_SCHEMA)}.${q(table.name)} WHERE ${q(column)} IS NOT NULL`,
    );
    keys.push(...res.rows.map((r) => r.k));
  }
  return planObjectKeys(client, keys, keyPrefix);
}

/** Delete the files after the commit. Never throws; returns counts and the
 *  keys that stay (for the audit row only). */
export async function deleteObjects(
  store: ObjectDeleter | undefined,
  plan: ObjectKeyPlan,
  log: (msg: string) => void,
  logTag = '[plugin-data]',
): Promise<{ outcome: ObjectDeleteOutcome; keysLeft: string[] }> {
  const keysLeft = [...plan.skipped];
  if (!store?.delete) {
    if (plan.toDelete.length > 0) {
      log(`${logTag} ${String(plan.toDelete.length)} object file(s) left in place: no attachment store that deletes`);
    }
    return {
      outcome: { deleted: 0, failed: 0, not_deleted: plan.toDelete.length, skipped: plan.skipped.length },
      keysLeft: [...keysLeft, ...plan.toDelete],
    };
  }
  let deleted = 0;
  let failed = 0;
  let lastErrorName = '';
  for (const key of plan.toDelete) {
    try {
      await store.delete(key);
      deleted += 1;
    } catch (err) {
      failed += 1;
      keysLeft.push(key);
      // The name only: an object-store message can carry the key.
      lastErrorName = err instanceof Error ? err.name : typeof err;
    }
  }
  if (failed > 0) log(`${logTag} ${String(failed)} object file(s) could not be deleted (last error: ${lastErrorName})`);
  return { outcome: { deleted, failed, not_deleted: 0, skipped: plan.skipped.length }, keysLeft };
}
