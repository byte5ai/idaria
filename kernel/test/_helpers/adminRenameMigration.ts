import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Pool } from 'pg';

/**
 * Core migration 0160 (the administrator is `admin` in code), for a suite that
 * applies a hand-picked list of migration files into a schema of its own.
 *
 * The files such a suite lists create the tables under their former names and
 * with their former CHECK values; the stores under test speak the new ones.
 * Applied with the suite's schema alone on the search path, so the rename does
 * not see the same table of another suite in `public` and take its own for
 * done. Twice, as the schema CI applies every file.
 */
const FILE = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'migrations', '0160_admin_names.sql');

export async function applyAdminRenameMigration(pool: Pool, schema: string): Promise<void> {
  if (!/^[a-z_][a-z0-9_]*$/.test(schema)) throw new Error(`not a plain schema name: ${schema}`);
  const sql = await readFile(FILE, 'utf8');
  const client = await pool.connect();
  try {
    for (let pass = 0; pass < 2; pass += 1) {
      await client.query('BEGIN');
      await client.query(`SET LOCAL search_path TO ${schema}`);
      await client.query(sql);
      await client.query('COMMIT');
    }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
