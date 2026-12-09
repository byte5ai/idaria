/**
 * ADR 0446 — `plugin_kept_object_key_prefixes` (migration 0150): the object
 * key prefixes a plugin wrote under, recorded at its uninstall.
 *
 * A prefix that comes from the plugin's own setup field leaves with the
 * installed entry. The deletions of ADR 0425 (plugin data purge) and ADR 0426
 * (user purge) read the recorded prefixes next to the current one, so a file
 * the plugin wrote under its own prefix is deleted with its row. The rule of
 * `recordedKeySpace` applies to every prefix read here: one that overlaps a
 * root the kernel writes under names no key.
 */

import type { Pool, PoolClient } from 'pg';

import { SHARED_SCHEMA } from './pluginDataMigrationScan.js';
import { quoteIdentifier as q } from './pluginMigrations.js';

const TABLE = 'plugin_kept_object_key_prefixes';

/** The longest prefix the table takes (its CHECK). */
const MAX_PREFIX_LENGTH = 512;

type Queryable = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>;

/** The prefix as stored: trimmed; empty or over-long is no prefix. */
function storedForm(prefix: string): string | undefined {
  const trimmed = prefix.trim();
  return trimmed === '' || trimmed.length > MAX_PREFIX_LENGTH ? undefined : trimmed;
}

/**
 * Record `prefix` for `pluginId`. Idempotent; a second uninstall with another
 * prefix adds a row. Throws when the write fails (the caller decides).
 */
export async function recordKeptObjectKeyPrefix(
  db: Queryable,
  pluginId: string,
  prefix: string,
  schema: string = SHARED_SCHEMA,
): Promise<void> {
  const value = storedForm(prefix);
  if (value === undefined) return;
  await db.query(
    `INSERT INTO ${q(schema)}.${q(TABLE)} (plugin_id, key_prefix) VALUES ($1, $2)
     ON CONFLICT (plugin_id, key_prefix) DO UPDATE SET recorded_at = now()`,
    [pluginId, value],
  );
}

/** The prefixes recorded for `pluginId`; none when the table does not exist. */
export async function readKeptObjectKeyPrefixes(
  client: Queryable,
  pluginId: string,
  schema: string = SHARED_SCHEMA,
): Promise<readonly string[]> {
  const present = await client.query<{ ok: boolean }>('SELECT to_regclass($1) IS NOT NULL AS ok', [
    `${q(schema)}.${q(TABLE)}`,
  ]);
  if (present.rows[0]?.ok !== true) return [];
  const res = await client.query<{ key_prefix: string }>(
    `SELECT key_prefix FROM ${q(schema)}.${q(TABLE)} WHERE plugin_id = $1 ORDER BY key_prefix`,
    [pluginId],
  );
  return res.rows.map((r) => r.key_prefix);
}

/** Delete the rows of `pluginId` (the plugin data purge, in its transaction). */
export async function deleteKeptObjectKeyPrefixes(client: Queryable, pluginId: string): Promise<number> {
  const present = await client.query<{ ok: boolean }>('SELECT to_regclass($1) IS NOT NULL AS ok', [
    `${q(SHARED_SCHEMA)}.${q(TABLE)}`,
  ]);
  if (present.rows[0]?.ok !== true) return 0;
  const res = await client.query(`DELETE FROM ${q(SHARED_SCHEMA)}.${q(TABLE)} WHERE plugin_id = $1`, [pluginId]);
  return res.rowCount ?? 0;
}
