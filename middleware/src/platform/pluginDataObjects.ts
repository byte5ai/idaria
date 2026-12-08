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
 */

import type { PoolClient } from 'pg';

import { OBJECT_KEY_COLUMNS, type PluginDataInventory } from './pluginDataInventory.js';
import { SHARED_SCHEMA } from './pluginDataMigrationScan.js';
import { quoteIdentifier as q } from './pluginMigrations.js';

/** Kernel rows that keep an object alive: deleting the file would break them. */
export const OBJECT_KEY_REFERENCES: readonly { readonly table: string; readonly column: string }[] = Object.freeze([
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

async function referencedKeys(client: PoolClient, keys: readonly string[]): Promise<Set<string>> {
  const referenced = new Set<string>();
  if (keys.length === 0) return referenced;
  for (const ref of OBJECT_KEY_REFERENCES) {
    const present = await client.query<{ ok: boolean }>('SELECT to_regclass($1) IS NOT NULL AS ok', [
      `${SHARED_SCHEMA}.${ref.table}`,
    ]);
    if (present.rows[0]?.ok !== true) continue;
    const res = await client.query<{ k: string }>(
      `SELECT DISTINCT ${q(ref.column)} AS k FROM ${q(SHARED_SCHEMA)}.${q(ref.table)} WHERE ${q(ref.column)} = ANY($1::text[])`,
      [[...keys]],
    );
    for (const row of res.rows) referenced.add(row.k);
  }
  return referenced;
}

/** The keys of the plugin's kernel rows, split into deletable and kept. */
export async function collectObjectKeys(
  client: PoolClient,
  inv: PluginDataInventory,
  keyPrefix: string,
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
  const prefix = `${keyPrefix.replace(/\/+$/, '')}/`;
  const underPrefix = keys.filter((k) => k.startsWith(prefix) && !k.split('/').includes('..'));
  const referenced = await referencedKeys(client, underPrefix);
  const toDelete = underPrefix.filter((k) => !referenced.has(k));
  const keep = new Set(toDelete);
  return { toDelete, skipped: keys.filter((k) => !keep.has(k)) };
}

/** Delete the files after the commit. Never throws; returns counts and the
 *  keys that stay (for the audit row only). */
export async function deleteObjects(
  store: ObjectDeleter | undefined,
  plan: ObjectKeyPlan,
  log: (msg: string) => void,
): Promise<{ outcome: ObjectDeleteOutcome; keysLeft: string[] }> {
  const keysLeft = [...plan.skipped];
  if (!store?.delete) {
    if (plan.toDelete.length > 0) {
      log(`[plugin-data] ${String(plan.toDelete.length)} object file(s) left in place: no attachment store that deletes`);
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
  if (failed > 0) log(`[plugin-data] ${String(failed)} object file(s) could not be deleted (last error: ${lastErrorName})`);
  return { outcome: { deleted, failed, not_deleted: 0, skipped: plan.skipped.length }, keysLeft };
}
