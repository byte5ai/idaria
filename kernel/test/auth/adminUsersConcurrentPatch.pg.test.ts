/**
 * AUT-33 — parallel changes to one account against a real Postgres.
 *
 * Two administrators rename the same account at the same moment, through the
 * real router, `UserStore`, `AdminAuditLog` and `withTransaction`. The row
 * lock makes the two steps run one after the other, so the `user.update`
 * rows of the account form a chain: each `before` is the previous `after`,
 * in the order the trail lists them, and the last `after` is the account.
 *
 * Schema from every auth migration, in a private `search_path`-pinned schema.
 */

import { strict as assert } from 'node:assert';
import { readdir, readFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import express from 'express';
import { Pool } from 'pg';

import { AdminAuditLog } from '../../src/auth/adminAuditLog.js';
import { relaxedPasswordPolicy } from '../../src/auth/passwordPolicy.js';
import { UserStore } from '../../src/auth/userStore.js';
import { withTransaction } from '../../src/platform/transaction.js';
import { createAdminUsersRouter } from '../../src/routes/adminUsers.js';
import { listenLoopback } from '../_helpers/listenLoopback.js';
import { probePgTest } from '../_helpers/pgTestDb.js';
import { signIn } from '../_helpers/requestIdentity.js';

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'adminUsersConcurrentPatch',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const AUTH_MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'auth', 'migrations');
const SCHEMA = `admin_users_concurrent_${String(process.pid)}`;
const ROUNDS = 8;

interface PublicView {
  display_name: string;
  status: string;
}

describe('parallel changes to one account against a real Postgres', { skip: !pgAvailable }, () => {
  let pool: Pool;
  let users: UserStore;
  let server: Server;
  let baseUrl: string;

  before(async () => {
    const bootstrap = new Pool({ connectionString: PG_URL, max: 1 });
    await bootstrap.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await bootstrap.query(`CREATE SCHEMA ${SCHEMA}`);
    await bootstrap.end();
    pool = new Pool({ connectionString: PG_URL, max: 6, options: `-c search_path=${SCHEMA},public` });
    for (const file of (await readdir(AUTH_MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort()) {
      await pool.query(await readFile(resolve(AUTH_MIGRATIONS_DIR, file), 'utf8'));
    }
    users = new UserStore(pool);

    const app = express();
    app.use(express.json());
    // The administrator is named by the request, so two can act at once.
    app.use((req, _res, next) => {
      const email = req.header('x-test-admin') ?? 'admin-a@example.com';
      signIn(req, { sub: email, email, display_name: email, role: 'admin', provider: 'local' });
      next();
    });
    app.use(
      '/api/v1/admin/users',
      createAdminUsersRouter({
        userStore: users,
        audit: new AdminAuditLog(pool),
        transaction: (work) => withTransaction(pool, work),
        passwordPolicy: relaxedPasswordPolicy(),
      }),
    );
    server = await listenLoopback(app);
    baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  });

  after(async () => {
    await new Promise<void>((done) => server.close(() => done()));
    await pool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await pool.end();
  });

  async function account(email: string): Promise<string> {
    const user = await users.create({
      email,
      provider: 'local',
      providerUserId: email,
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$synthetic$hash',
      displayName: 'Start',
    });
    return user.id;
  }

  async function patch(id: string, admin: string, body: Record<string, unknown>): Promise<number> {
    const res = await fetch(`${baseUrl}/api/v1/admin/users/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', 'x-test-admin': admin },
      body: JSON.stringify(body),
    });
    await res.arrayBuffer();
    return res.status;
  }

  /** The account's `user.update` rows, oldest first, in the order the trail lists them. */
  async function trail(id: string): Promise<Array<{ before: PublicView; after: PublicView }>> {
    const res = await pool.query<{ before: PublicView; after: PublicView }>(
      `SELECT before, after FROM admin_audit WHERE action = 'user.update' AND target = $1
       ORDER BY created_at ASC, id ASC`,
      [`user:${id}`],
    );
    return res.rows;
  }

  it('two parallel renames leave rows in which each before is the previous after', async () => {
    const id = await account('renamed@example.com');
    for (let round = 1; round <= ROUNDS; round += 1) {
      const statuses = await Promise.all([
        patch(id, 'admin-a@example.com', { display_name: `Round ${String(round)} by A` }),
        patch(id, 'admin-b@example.com', { display_name: `Round ${String(round)} by B` }),
      ]);
      assert.deepEqual(statuses, [200, 200]);
    }
    const rows = await trail(id);
    assert.equal(rows.length, ROUNDS * 2);
    let previous = 'Start';
    for (const [index, row] of rows.entries()) {
      assert.equal(row.before.display_name, previous, `row ${String(index + 1)}`);
      assert.notEqual(row.after.display_name, previous, `row ${String(index + 1)}`);
      previous = row.after.display_name;
    }
    assert.equal((await users.findById(id))?.displayName, previous);
  });

  it('two parallel disables are one change: one row, one session version', async () => {
    const id = await account('disabled@example.com');
    const statuses = await Promise.all([
      patch(id, 'admin-a@example.com', { status: 'disabled' }),
      patch(id, 'admin-b@example.com', { status: 'disabled' }),
    ]);
    assert.deepEqual(statuses, [200, 200]);
    const rows = await trail(id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.before.status, 'active');
    assert.equal(rows[0]?.after.status, 'disabled');
    assert.equal((await users.findById(id))?.sessionVersion, 1);
  });
});
