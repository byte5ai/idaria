import { randomUUID } from 'node:crypto';

/**
 * ADR-0397 (#2461) — the installation's own id.
 *
 * The web UI keys its browser chat cache by this id, and the chat routes refuse
 * a write a browser meant for another installation. The id is created once in
 * the database (migration 0139, `instance_identity`), never derived from ENV or
 * the hostname: a restored backup keeps it, a fresh database gets a new one.
 *
 * Without a database (in-memory backend) the id lives as long as the process:
 * the chats do too.
 */
export interface InstanceIdentity {
  /** The installation id. Rejects when the database cannot be read (fail closed). */
  get(): Promise<string>;
}

/** The slice of `pg.Pool` this module needs. */
export interface InstanceIdentityPool {
  query(sql: string): Promise<{ rows: ReadonlyArray<Record<string, unknown>> }>;
}

const SELECT_SQL = 'SELECT instance_id::text AS instance_id FROM instance_identity WHERE id';
// The migration seeds the row; this only repairs a deleted one, and the
// conflict clause keeps two replicas from minting two ids.
const ENSURE_SQL = 'INSERT INTO instance_identity (id) VALUES (true) ON CONFLICT (id) DO NOTHING';

function readId(rows: ReadonlyArray<Record<string, unknown>>): string | undefined {
  const value = rows[0]?.['instance_id'];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * Reads the id from `pool` once and keeps it for the life of the process. A
 * failed read is not cached, so the next call tries again.
 */
export function createInstanceIdentity(pool: InstanceIdentityPool | undefined): InstanceIdentity {
  if (!pool) {
    const processId = randomUUID();
    return { get: () => Promise.resolve(processId) };
  }
  let pending: Promise<string> | undefined;
  const load = async (): Promise<string> => {
    const found = readId((await pool.query(SELECT_SQL)).rows);
    if (found) return found;
    await pool.query(ENSURE_SQL);
    const ensured = readId((await pool.query(SELECT_SQL)).rows);
    if (!ensured) throw new Error('instance_identity holds no row');
    return ensured;
  };
  return {
    get: () => {
      pending ??= load().catch((err: unknown) => {
        pending = undefined;
        throw err;
      });
      return pending;
    },
  };
}
