/**
 * ADR 0446 — `plugin_kept_object_key_prefixes` (migration 0150): the object
 * key prefixes a plugin wrote under, recorded when one stops being current
 * (its uninstall, or a config change that replaces it).
 *
 * The effective prefix (the plugin's setup field, else the environment's)
 * can stop being current: the field leaves with the installed entry, and the
 * environment may name another prefix after a restart (#2727). The deletions of ADR 0425 (plugin data purge) and ADR 0426
 * (user purge) read the recorded prefixes next to the current one, so a file
 * the plugin wrote under its own prefix is deleted with its row. The rule of
 * `recordedKeySpace` applies to every prefix read here: one that overlaps a
 * root the kernel writes under names no key.
 */

import type { Pool, PoolClient } from 'pg';

import { SHARED_SCHEMA } from './pluginDataMigrationScan.js';
import { quoteIdentifier as q } from './pluginMigrations.js';
import { TEAMS_CHANNEL_PLUGIN_ID, configuredAttachmentKeyPrefix } from './teamsAttachmentKeyPrefix.js';
import { recordedKeySpace } from './tigrisStoreFacade.js';

const TABLE = 'plugin_kept_object_key_prefixes';

/** The longest prefix the table takes (its CHECK). An object key is at most
 *  1024 bytes, so no file lies under a longer prefix: nothing to record. */
const MAX_PREFIX_LENGTH = 1024;

/** The rule of the deletions and the facade: a prefix that names no key space
 *  held no file of the plugin, so there is nothing to record. */
function namesKeySpace(prefix: string): boolean {
  return recordedKeySpace(prefix) !== undefined;
}

type Queryable = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>;

/** The prefix as stored: trimmed; empty or over-long is no prefix. */
function storedForm(prefix: string): string | undefined {
  const trimmed = prefix.trim();
  return trimmed === '' || trimmed.length > MAX_PREFIX_LENGTH || !namesKeySpace(trimmed) ? undefined : trimmed;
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
export async function deleteKeptObjectKeyPrefixes(
  client: Queryable,
  pluginId: string,
  schema: string = SHARED_SCHEMA,
): Promise<number> {
  const present = await client.query<{ ok: boolean }>('SELECT to_regclass($1) IS NOT NULL AS ok', [
    `${q(schema)}.${q(TABLE)}`,
  ]);
  if (present.rows[0]?.ok !== true) return 0;
  const res = await client.query(`DELETE FROM ${q(schema)}.${q(TABLE)} WHERE plugin_id = $1`, [pluginId]);
  return res.rowCount ?? 0;
}

export interface TeamsKeptPrefixRecorderDeps {
  /** The kernel database, resolved per call (published late). */
  readonly pool: () => Queryable | undefined;
  /** A database is configured: without the pool yet, a record fails closed. */
  readonly databaseConfigured: boolean;
  /** `TEAMS_ATTACHMENT_KEY_PREFIX`: the prefix while the setup field is unset. */
  readonly envPrefix: string;
}

/**
 * The moments the Teams attachment prefix can stop being the current one:
 * the uninstall (the field leaves with the entry) and a config change that
 * replaces or clears it record the prefix that was current, the environment's
 * included when the field was unset (#2727); a throw refuses the uninstall or
 * the change. The boot records the current one (`onBoot`, best effort), so a
 * prefix the environment names is kept when a later restart names another.
 * Other plugins record nothing.
 */
export function teamsKeptPrefixRecorder(deps: TeamsKeptPrefixRecorderDeps): {
  onUninstall(pluginId: string, config: Readonly<Record<string, unknown>>): Promise<void>;
  onBoot(pluginId: string, config: Readonly<Record<string, unknown>>): Promise<void>;
  onConfigChange(
    pluginId: string,
    before: Readonly<Record<string, unknown>>,
    after: Readonly<Record<string, unknown>>,
  ): Promise<void>;
} {
  const record = async (pluginId: string, prefix: string): Promise<void> => {
    const pool = deps.pool();
    if (!pool) {
      if (deps.databaseConfigured) {
        throw new Error('the database is not available; the attachment prefix could not be recorded');
      }
      return;
    }
    await recordKeptObjectKeyPrefix(pool, pluginId, prefix);
  };
  const effective = (config: Readonly<Record<string, unknown>>): string =>
    configuredAttachmentKeyPrefix(config) ?? deps.envPrefix;
  return {
    async onUninstall(pluginId, config) {
      if (pluginId !== TEAMS_CHANNEL_PLUGIN_ID) return;
      await record(pluginId, effective(config));
    },
    async onBoot(pluginId, config) {
      if (pluginId !== TEAMS_CHANNEL_PLUGIN_ID) return;
      await record(pluginId, effective(config));
    },
    async onConfigChange(pluginId, before, after) {
      if (pluginId !== TEAMS_CHANNEL_PLUGIN_ID) return;
      const previous = effective(before);
      if (previous !== effective(after)) await record(pluginId, previous);
    },
  };
}
