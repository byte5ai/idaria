/**
 * Wave R3 — applied migrations in pg tests, after the rename.
 *
 * Core 0161 (and 0043, 0024, 0015 in the subsystem series) rename the objects
 * that were named after conversations. Applied migration files are never
 * edited, so an earlier file still spells the old names. A pg test that builds
 * a partial schema from named files therefore
 *
 *  - applies the rename file of the series after its own list
 *    ({@link CHAT_RENAME_MIGRATIONS}), so the stores under test find today's
 *    names, and
 *  - where it runs an EARLIER migration a second time on that renamed schema
 *    (to test that file's own logic), reads its SQL with today's names
 *    ({@link withChatNames}); on an instance that file ran before the rename.
 */

import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MIDDLEWARE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The rename file of each series, by the directory it lives in. */
export const CHAT_RENAME_MIGRATIONS = {
  core: '0161_conversation_to_chat.sql',
  graph: '0044_conversation_to_chat.sql',
  conductor: '0024_conversation_to_chat.sql',
  routines: '0015_conversation_to_chat.sql',
} as const;

/** The SQL of an earlier migration, spelled with the names the rename left. */
export function withChatNames(sql: string): string {
  return sql.replaceAll('conversation', 'chat');
}

const SERIES_DIRECTORIES = {
  core: 'migrations',
  graph: 'packages/harness-knowledge-graph-neon/src/migrations',
  conductor: 'src/conductor/migrations',
  routines: 'src/plugins/routines/migrations',
} as const;

/** Apply the rename file of a series, twice like the schema CI job. */
export async function applyChatRename(
  pool: { query(sql: string): Promise<unknown> },
  series: keyof typeof CHAT_RENAME_MIGRATIONS = 'core',
): Promise<void> {
  const sql = await readFile(resolve(MIDDLEWARE_ROOT, SERIES_DIRECTORIES[series], CHAT_RENAME_MIGRATIONS[series]), 'utf8');
  await pool.query(sql);
  await pool.query(sql);
}
