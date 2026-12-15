/**
 * ADR 0482, AUT-114, #2998 — a change and its audit row commit together, against
 * a real Postgres.
 *
 * The failure from the issue is reproduced the way the issue does it: a
 * trigger that refuses every insert into `admin_audit`. With the change and
 * the row in one `withTransaction`, the account, the password and the stored
 * provider set stay as they were; without the trigger both rows land. The
 * change listeners hear of a change only after its commit.
 *
 * Schema from every auth migration, in a private `search_path`-pinned schema.
 */

import { strict as assert } from 'node:assert';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Client, Pool, type PoolClient } from 'pg';

import { AdminAuditLog } from '../../src/auth/adminAuditLog.js';
import { PlatformSettingsStore, SETTING_AUTH_ACTIVE_PROVIDERS } from '../../src/auth/platformSettings.js';
import { UserStore } from '../../src/auth/userStore.js';
import { TransactionAbortedError, withTransaction, type TransactionPool } from '../../src/platform/transaction.js';
import { probePgTest } from '../_helpers/pgTestDb.js';

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'adminAuditTransaction',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const AUTH_MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'auth', 'migrations');
const SCHEMA = `admin_audit_tx_${String(process.pid)}`;
const ACTOR = { email: 'admin@example.com' };
const OLD_HASH = '$argon2id$v=19$m=19456,t=2,p=1$synthetic$old';

describe('a change and its audit row against a real Postgres', { skip: !pgAvailable }, () => {
  let pool: Pool;
  let users: UserStore;
  let audit: AdminAuditLog;
  let settings: PlatformSettingsStore;
  let changes: number;

  before(async () => {
    const bootstrap = new Pool({ connectionString: PG_URL, max: 1 });
    await bootstrap.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await bootstrap.query(`CREATE SCHEMA ${SCHEMA}`);
    await bootstrap.end();
    pool = new Pool({ connectionString: PG_URL, max: 4, options: `-c search_path=${SCHEMA},public` });
    // Without the append-only trigger: each test starts from an empty
    // `admin_audit` and counts its rows, and the trigger refuses the TRUNCATE.
    const migrations = (await readdir(AUTH_MIGRATIONS_DIR))
      .filter((f) => f.endsWith('.sql') && f !== '0005_admin_audit_append_only.sql')
      .sort();
    for (const file of migrations) {
      await pool.query(await readFile(resolve(AUTH_MIGRATIONS_DIR, file), 'utf8'));
    }
    await pool.query(`CREATE FUNCTION block_audit() RETURNS trigger LANGUAGE plpgsql AS
      $$BEGIN RAISE EXCEPTION 'admin_audit insert blocked'; END$$`);
    users = new UserStore(pool);
    users.onChange(() => { changes += 1; });
    audit = new AdminAuditLog(pool);
    settings = new PlatformSettingsStore(pool);
  });

  beforeEach(async () => {
    await pool.query('DROP TRIGGER IF EXISTS block_audit ON admin_audit');
    await pool.query('TRUNCATE users, admin_audit, platform_settings');
    changes = 0;
  });

  after(async () => {
    await pool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await pool.end();
  });

  async function count(table: 'users' | 'admin_audit'): Promise<number> {
    const res = await pool.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`);
    return Number(res.rows[0]?.n ?? '0');
  }

  async function blockAudit(): Promise<void> {
    await pool.query(
      'CREATE TRIGGER block_audit BEFORE INSERT ON admin_audit FOR EACH ROW EXECUTE FUNCTION block_audit()',
    );
  }

  function createWithAudit(email: string): Promise<string> {
    return withTransaction(pool, async (tx) => {
      const user = await users.create(
        { email, provider: 'local', providerUserId: email, passwordHash: OLD_HASH, displayName: email },
        tx,
      );
      assert.equal(changes, 0, 'the listeners wait for the commit');
      await audit.record({ actor: ACTOR, action: 'user.create', target: `user:${user.id}` }, tx);
      return user.id;
    });
  }

  it('commits the account and its row together, then tells the listeners', async () => {
    await createWithAudit('ok@example.com');
    assert.equal(await count('users'), 1);
    assert.equal(await count('admin_audit'), 1);
    assert.equal(changes, 1);
  });

  it('a blocked audit insert leaves no account and tells no listener', async () => {
    await blockAudit();
    await assert.rejects(createWithAudit('audit-fail@example.com'), /admin_audit insert blocked/);
    assert.equal(await count('users'), 0);
    assert.equal(await count('admin_audit'), 0);
    assert.equal(changes, 0);
  });

  it('a blocked audit insert leaves the password and the session version unchanged', async () => {
    const id = await createWithAudit('reset@example.com');
    const before = await pool.query<{ session_version: number }>('SELECT session_version FROM users WHERE id = $1', [id]);
    await blockAudit();
    await assert.rejects(
      withTransaction(pool, async (tx) => {
        await users.update(id, { passwordHash: 'new-hash', revokeSessions: true }, tx);
        await audit.record({ actor: ACTOR, action: 'user.reset_password', target: `user:${id}` }, tx);
      }),
      /admin_audit insert blocked/,
    );
    const after = await pool.query<{ session_version: number; password_hash: string | null }>(
      'SELECT session_version, password_hash FROM users WHERE id = $1',
      [id],
    );
    assert.equal(after.rows[0]?.session_version, before.rows[0]?.session_version);
    assert.equal(after.rows[0]?.password_hash, OLD_HASH);
  });

  it('a blocked audit insert leaves the account undeleted', async () => {
    const id = await createWithAudit('delete@example.com');
    await blockAudit();
    await assert.rejects(
      withTransaction(pool, async (tx) => {
        assert.equal(await users.deleteById(id, tx), true);
        await audit.record({ actor: ACTOR, action: 'user.delete', target: `user:${id}` }, tx);
      }),
      /admin_audit insert blocked/,
    );
    assert.equal(await count('users'), 1);
  });

  it('a failed statement caught inside the step does not pass as a commit', async () => {
    await assert.rejects(
      withTransaction(pool, async (tx) => {
        await users.create(
          { email: 'swallowed@example.com', provider: 'local', providerUserId: 'swallowed@example.com', passwordHash: OLD_HASH },
          tx,
        );
        await tx.db.query('SELECT * FROM no_such_table').catch(() => undefined);
      }),
      TransactionAbortedError,
    );
    assert.equal(await count('users'), 0);
    assert.equal(changes, 0);
  });

  it('a lost answer to COMMIT is settled in a pool of one client', async () => {
    const single = new Pool({ connectionString: PG_URL, max: 1, options: `-c search_path=${SCHEMA},public` });
    let lose = true;
    const losing: TransactionPool = {
      connect: async () => {
        const client = await single.connect();
        if (!lose) return client;
        lose = false;
        return {
          query: async (...args: unknown[]) => {
            const answer: unknown = await (client.query as (...a: unknown[]) => Promise<unknown>).apply(client, args);
            if (args[0] === 'COMMIT') throw new Error('connection lost');
            return answer;
          },
          release: () => client.release(true),
        } as unknown as PoolClient;
      },
    } as TransactionPool;
    try {
      let told = false;
      await withTransaction(losing, async (tx) => {
        await settings.set(SETTING_AUTH_ACTIVE_PROVIDERS, ['local'], tx);
        tx.afterCommit(() => { told = true; });
      });
      assert.equal(told, true);
      assert.deepEqual(await settings.get(SETTING_AUTH_ACTIVE_PROVIDERS), ['local']);
    } finally {
      await single.end();
    }
  });

  it('a transaction left open by its lost connection is ended, and reported as rolled back', async () => {
    const abandoned = new Client({ connectionString: PG_URL, options: `-c search_path=${SCHEMA},public` });
    abandoned.on('error', () => undefined);
    await abandoned.connect();
    let first = true;
    const losing: TransactionPool = {
      connect: async () => {
        if (!first) return pool.connect();
        first = false;
        return {
          // The COMMIT never arrives; the server still holds the transaction open.
          query: (...args: unknown[]) =>
            args[0] === 'COMMIT' || args[0] === 'ROLLBACK'
              ? Promise.reject(new Error('connection lost'))
              : (abandoned.query as (...a: unknown[]) => Promise<unknown>).apply(abandoned, args),
          release: () => undefined,
        } as unknown as PoolClient;
      },
    } as TransactionPool;
    try {
      await assert.rejects(
        withTransaction(losing, (tx) => settings.set(SETTING_AUTH_ACTIVE_PROVIDERS, ['local'], tx)),
        /^Error: connection lost$/,
      );
      // No row lock is left behind, and nothing can commit late.
      await settings.set(SETTING_AUTH_ACTIVE_PROVIDERS, ['entra']);
      assert.deepEqual(await settings.get(SETTING_AUTH_ACTIVE_PROVIDERS), ['entra']);
    } finally {
      await abandoned.end().catch(() => undefined);
    }
  });

  it('a blocked audit insert leaves the stored provider set as it was', async () => {
    await settings.set(SETTING_AUTH_ACTIVE_PROVIDERS, ['local', 'entra']);
    await blockAudit();
    await assert.rejects(
      withTransaction(pool, async (tx) => {
        await settings.set(SETTING_AUTH_ACTIVE_PROVIDERS, ['local'], tx);
        await audit.record({ actor: ACTOR, action: 'auth.provider_disable', target: 'provider:entra' }, tx);
      }),
      /admin_audit insert blocked/,
    );
    assert.deepEqual(await settings.get(SETTING_AUTH_ACTIVE_PROVIDERS), ['local', 'entra']);
  });
});
