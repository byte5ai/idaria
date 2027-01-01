import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';

import express from 'express';

import { AdminAuditLog, type AuditEntry } from '../../src/auth/adminAuditLog.js';
import { commonPasswordsOf } from '../../src/auth/commonPasswords.js';
import { LOCAL_PROVIDER_ID } from '../../src/auth/providers/LocalPasswordProvider.js';
import { hashPassword, verifyPassword } from '../../src/auth/passwordHasher.js';
import { createPasswordPolicy, relaxedPasswordPolicy } from '../../src/auth/passwordPolicy.js';
import type { RevokedPrincipal } from '../../src/auth/sessionRevocation.js';
import type {
  CreateUserInput,
  UpdateUserInput,
  UserRecord,
  UserStore,
} from '../../src/auth/userStore.js';
import { GITHUB_CONNECT_AGENT_ID } from '../../src/issues/adminGithubStore.js';
import { createAdminUsersRouter } from '../../src/routes/adminUsers.js';
import { InMemorySecretVault } from '../../src/secrets/vault.js';
import { inMemoryTransaction } from '../_helpers/inMemoryTransaction.js';
import { listenLoopback } from '../_helpers/listenLoopback.js';
import { signIn } from '../_helpers/requestIdentity.js';

/**
 * Postgres-free integration test for the admin-users router. Stubs out
 * UserStore + AdminAuditLog with in-memory equivalents that mirror the
 * real shapes the router relies on, then drives the router via real
 * Express + fetch — same pattern as profilesRouter.test.ts.
 *
 * Session injection: the router reads `sessionOf(req)` from the upstream
 * `requireAuth` gate; here we forge a session via a per-request middleware
 * the test toggles before each call. Self-lock-out then becomes "the
 * forged session matches the target row".
 */

class InMemoryUserStore {
  rows: UserRecord[] = [];
  /** Every `update` call, verbatim — the revocation must ride in the SAME call. */
  patches: Array<{ id: string; patch: UpdateUserInput }> = [];

  async count(): Promise<number> {
    return this.rows.length;
  }
  async findById(id: string): Promise<UserRecord | null> {
    // Postgres rejects a non-UUID against the uuid column with 22P02 (#1318).
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      throw new Error(`invalid input syntax for type uuid: "${id}"`);
    }
    return this.rows.find((r) => r.id === id) ?? null;
  }
  /** Runs once before the next `lockById`: a change another request committed after this one's first read. */
  beforeNextLock: (() => void) | null = null;
  async lockById(id: string): Promise<UserRecord | null> {
    const interleaved = this.beforeNextLock;
    this.beforeNextLock = null;
    interleaved?.();
    return this.rows.find((r) => r.id === id) ?? null;
  }
  async findByEmail(provider: string, email: string): Promise<UserRecord | null> {
    return (
      this.rows.find(
        (r) => r.provider === provider && r.email.toLowerCase() === email.toLowerCase(),
      ) ?? null
    );
  }
  async findByProviderUserId(
    provider: string,
    providerUserId: string,
  ): Promise<UserRecord | null> {
    return (
      this.rows.find(
        (r) => r.provider === provider && r.providerUserId === providerUserId,
      ) ?? null
    );
  }
  async list(opts: { limit?: number; offset?: number } = {}): Promise<UserRecord[]> {
    const limit = opts.limit ?? 100;
    const offset = opts.offset ?? 0;
    return this.rows.slice(offset, offset + limit);
  }
  async create(input: CreateUserInput): Promise<UserRecord> {
    const now = new Date();
    const row: UserRecord = {
      id: randomUUID(),
      email: input.email,
      provider: input.provider,
      providerUserId: input.providerUserId,
      displayName: input.displayName ?? '',
      role: input.role ?? 'admin',
      status: 'active',
      createdAt: now,
      updatedAt: now,
      lastLoginAt: null,
      sessionVersion: 0,
    };
    if (input.passwordHash !== undefined) {
      (row as UserRecord & { passwordHash?: string }).passwordHash = input.passwordHash;
    }
    this.rows.push(row);
    return row;
  }
  async update(id: string, patch: UpdateUserInput): Promise<UserRecord | null> {
    this.patches.push({ id, patch });
    const idx = this.rows.findIndex((r) => r.id === id);
    if (idx === -1) return null;
    const cur = this.rows[idx]!;
    const next: UserRecord = {
      ...cur,
      displayName: patch.displayName ?? cur.displayName,
      role: patch.role ?? cur.role,
      status: patch.status ?? cur.status,
      updatedAt: new Date(),
      sessionVersion: cur.sessionVersion + (patch.revokeSessions ? 1 : 0),
    };
    this.rows[idx] = next;
    return next;
  }
  async deleteById(id: string): Promise<boolean> {
    const idx = this.rows.findIndex((r) => r.id === id);
    if (idx === -1) return false;
    this.rows.splice(idx, 1);
    return true;
  }
}

class InMemoryAuditLog {
  entries: AuditEntry[] = [];
  /** ADR 0482 — make the next write fail, as a failed INSERT would. */
  failNext = false;
  async record(input: {
    actor: { id?: string; email?: string };
    action: string;
    target: string;
    before?: unknown;
    after?: unknown;
  }): Promise<void> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('admin_audit insert blocked');
    }
    this.entries.push({
      id: `audit-${this.entries.length + 1}`,
      actorId: input.actor.id ?? null,
      actorEmail: input.actor.email ?? null,
      action: input.action,
      target: input.target,
      before: input.before ?? null,
      after: input.after ?? null,
      createdAt: new Date(),
    });
  }
}

interface ForgedSession {
  sub: string;
  email: string;
  display_name: string;
  role: 'admin';
  provider: string;
  /** users.id the session was minted for — the audit actor id (#1315). */
  uid?: string;
}

describe('/api/v1/admin/users router', () => {
  let server: import('node:http').Server;
  let baseUrl: string;
  let store: InMemoryUserStore;
  let audit: InMemoryAuditLog;
  let session: ForgedSession | null;
  /** Whose sessions the router announced as ended. */
  let announced: RevokedPrincipal[];
  /** Account keys the router asked the sign-in limiter to forget (§10m unlock). */
  let clearedAccounts: string[];
  /** Account keys whose device-cookie epoch the router asked to re-read (§10m revocation). */
  let forgottenAccounts: string[];
  /** #1765 — routines owned per user id; deleted with the account. */
  const routinesByUser = new Map<string, number>();
  const routinesFailFor = new Set<string>();
  /** #3358 — where the issue reporter keeps each account's GitHub connection. */
  const vault = new InMemorySecretVault();

  before(async () => {
    store = new InMemoryUserStore();
    audit = new InMemoryAuditLog();
    session = null;
    announced = [];
    clearedAccounts = [];
    forgottenAccounts = [];
    // Rolls the user rows and the audit rows back when a step throws (ADR 0482).
    const transaction = inMemoryTransaction(() => {
      const rows = [...store.rows];
      const entries = audit.entries.length;
      return () => {
        store.rows = rows;
        audit.entries.length = entries;
      };
    });

    // Pre-seed an existing local admin so list/edit/delete tests have a
    // target without exercising create-side every time.
    const seedHash = await hashPassword('seed-pass-1');
    await store.create({
      email: 'admin@example.com',
      provider: LOCAL_PROVIDER_ID,
      providerUserId: 'admin@example.com',
      passwordHash: seedHash,
      displayName: 'Admin One',
      role: 'admin',
    });

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      if (session) signIn(req, session);
      next();
    });
    // ADR 0396 — the same store behind the strict policy, for the cases that
    // are about it. Every other case runs relaxed: they are about the routes.
    app.use(
      '/strict/api/v1/admin/users',
      createAdminUsersRouter({
        userStore: store as unknown as UserStore,
        audit: audit as unknown as AdminAuditLog,
        transaction,
        passwordPolicy: createPasswordPolicy({
          mode: 'strict',
          commonPasswords: commonPasswordsOf(['correcthorsebatterystaple']),
        }),
      }),
    );
    app.use(
      '/api/v1/admin/users',
      createAdminUsersRouter({
        userStore: store as unknown as UserStore,
        audit: audit as unknown as AdminAuditLog,
        transaction,
        passwordPolicy: relaxedPasswordPolicy(),
        vault,
        sessions: {
          announce: (who) => {
            announced.push(who);
          },
        },
        loginLimiter: {
          clearAccount: (accountKey: string) => {
            clearedAccounts.push(accountKey);
          },
        },
        loginDevices: {
          forget: (accountKey: string) => {
            forgottenAccounts.push(accountKey);
          },
        },
        routines: () => ({
          countForUser: (id) =>
            routinesFailFor.has(id) ? Promise.reject(new Error('graph down')) : Promise.resolve(routinesByUser.get(id) ?? 0),
          deleteForUser: (id) => {
            if (routinesFailFor.has(id)) return Promise.reject(new Error('graph down'));
            const n = routinesByUser.get(id) ?? 0;
            routinesByUser.delete(id);
            return Promise.resolve(n);
          },
        }),
      }),
    );
    server = await listenLoopback(app);
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${String(addr.port)}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  function setSession(s: ForgedSession | null): void {
    session = s;
  }

  function adminSession(provider = LOCAL_PROVIDER_ID, sub = 'admin@example.com'): ForgedSession {
    return {
      sub,
      email: 'admin@example.com',
      display_name: 'Admin One',
      role: 'admin',
      provider,
    };
  }

  it('GET / lists users', async () => {
    setSession(adminSession());
    const res = await fetch(`${baseUrl}/api/v1/admin/users`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      users: Array<{ id: string; email: string }>;
    };
    assert.equal(body.users.length >= 1, true);
    assert.equal(body.users[0]?.email, 'admin@example.com');
  });

  it('POST / creates a local user, hashes the password, audits', async () => {
    setSession(adminSession());
    const before = audit.entries.length;
    const forgottenBefore = forgottenAccounts.length;
    const res = await fetch(`${baseUrl}/api/v1/admin/users`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: 'new@example.com',
        password: 'pw-newuser-1',
        display_name: 'New User',
      }),
    });
    assert.equal(res.status, 201);
    const body = (await res.json()) as { user: { id: string; email: string } };
    assert.equal(body.user.email, 'new@example.com');
    assert.equal(audit.entries.length, before + 1);
    assert.equal(audit.entries.at(-1)?.action, 'user.create');
    assert.deepEqual(
      forgottenAccounts.slice(forgottenBefore),
      ['local:new@example.com'],
      'no cached "no such account" outlives the create',
    );
  });

  it('POST / rejects duplicate email with 409', async () => {
    setSession(adminSession());
    const res = await fetch(`${baseUrl}/api/v1/admin/users`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: 'admin@example.com',
        password: 'pw-newuser-1',
      }),
    });
    assert.equal(res.status, 409);
  });

  for (const constraint of ['users_provider_user_unique', 'users_provider_email_unique']) {
    it(`POST / answers 409 email_in_use when the insert loses a race on ${constraint}`, async () => {
      setSession(adminSession());
      const auditBefore = audit.entries.length;
      const rowsBefore = store.rows.length;
      const realCreate = store.create;
      store.create = async () => {
        throw Object.assign(
          new Error(`duplicate key value violates unique constraint "${constraint}"`),
          { code: '23505', constraint },
        );
      };
      try {
        const res = await fetch(`${baseUrl}/api/v1/admin/users`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email: 'race@example.com', password: 'pw-newuser-1' }),
        });
        assert.equal(res.status, 409);
        assert.deepEqual(await res.json(), { code: 'admin_users.email_in_use' });
      } finally {
        store.create = realCreate;
      }
      assert.equal(store.rows.length, rowsBefore);
      assert.equal(audit.entries.length, auditBefore, 'no audit row for a create that did not happen');
    });
  }

  it('POST / does not turn another unique violation into 409 email_in_use', async () => {
    setSession(adminSession());
    const realCreate = store.create;
    store.create = async () => {
      throw Object.assign(new Error('duplicate key value violates unique constraint "other_idx"'), {
        code: '23505',
        constraint: 'other_idx',
      });
    };
    try {
      const res = await fetch(`${baseUrl}/api/v1/admin/users`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'race-other@example.com', password: 'pw-newuser-1' }),
      });
      assert.equal(res.status, 500);
    } finally {
      store.create = realCreate;
    }
  });

  it('POST / rejects short password with 400', async () => {
    setSession(adminSession());
    const res = await fetch(`${baseUrl}/api/v1/admin/users`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'tiny@example.com', password: 'short' }),
    });
    assert.equal(res.status, 400);
  });

  it('POST / refuses fields it does not support with 400 and creates nothing (#2996)', async () => {
    setSession(adminSession());
    const auditBefore = audit.entries.length;
    const rowsBefore = store.rows.length;
    const res = await fetch(`${baseUrl}/api/v1/admin/users`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: 'extra-fields@example.com',
        password: 'pw-newuser-1',
        provider: 'entra',
        role: 'viewer',
        status: 'disabled',
      }),
    });
    assert.equal(res.status, 400);
    const body = (await res.json()) as { code: string; message: string };
    assert.equal(body.code, 'admin_users.unknown_field');
    assert.match(body.message, /provider, role, status/);
    assert.equal(store.rows.length, rowsBefore, 'no account was created');
    assert.equal(audit.entries.length, auditBefore, 'a refused create is not audited as one');
  });

  it('PATCH /:id updates display_name + audits', async () => {
    setSession(adminSession());
    const forgottenBefore = forgottenAccounts.length;
    const target = store.rows.find((r) => r.email === 'new@example.com')!;
    const res = await fetch(`${baseUrl}/api/v1/admin/users/${target.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ display_name: 'Renamed' }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { user: { display_name: string } };
    assert.equal(body.user.display_name, 'Renamed');
    assert.equal(audit.entries.at(-1)?.action, 'user.update');
    // An unrelated profile edit leaves the user's sessions alone.
    assert.equal(store.patches.at(-1)?.patch.revokeSessions, undefined);
    assert.equal(store.rows.find((r) => r.id === target.id)?.sessionVersion, 0);
    assert.deepEqual(announced, []);
    assert.deepEqual(clearedAccounts, [], 'a rename does not touch the sign-in limiter');
    assert.equal(forgottenAccounts.length, forgottenBefore, 'nor the device cookies');
  });

  it('PATCH /:id refuses to disable yourself with 409 self_lockout', async () => {
    setSession(adminSession());
    const forgottenBefore = forgottenAccounts.length;
    const self = store.rows.find((r) => r.email === 'admin@example.com')!;
    const res = await fetch(`${baseUrl}/api/v1/admin/users/${self.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'disabled' }),
    });
    assert.equal(res.status, 409);
    const body = (await res.json()) as { code: string };
    assert.equal(body.code, 'admin_users.self_lockout');
    assert.equal(forgottenAccounts.length, forgottenBefore, 'a refused change revokes nothing');
  });

  it('PATCH /:id allows disabling someone else — and ends their sessions', async () => {
    setSession(adminSession());
    const forgottenBefore = forgottenAccounts.length;
    const other = store.rows.find((r) => r.email === 'new@example.com')!;
    const res = await fetch(`${baseUrl}/api/v1/admin/users/${other.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'disabled' }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { user: { status: string } };
    assert.equal(body.user.status, 'disabled');
    assert.deepEqual(store.patches.at(-1)?.patch, { status: 'disabled', revokeSessions: true });
    assert.equal(store.rows.find((r) => r.id === other.id)?.sessionVersion, 1);
    assert.deepEqual(announced, [{ provider: LOCAL_PROVIDER_ID, sub: 'new@example.com' }]);
    assert.deepEqual(clearedAccounts, [], 'disabling is not an unlock');
    assert.deepEqual(
      forgottenAccounts.slice(forgottenBefore),
      ['local:new@example.com'],
      'but its device cookies stop counting at once',
    );
  });

  it('PATCH /:id re-enabling does not revoke (and cannot revive old cookies) but clears the sign-in backoff', async () => {
    setSession(adminSession());
    const other = store.rows.find((r) => r.email === 'new@example.com')!;
    const res = await fetch(`${baseUrl}/api/v1/admin/users/${other.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'active' }),
    });
    assert.equal(res.status, 200);
    assert.deepEqual(store.patches.at(-1)?.patch, { status: 'active' });
    // Still at the version the disable moved it to: cookies from before the
    // disable stay dead after the re-enable.
    assert.equal(store.rows.find((r) => r.id === other.id)?.sessionVersion, 1);
    assert.equal(announced.length, 1);
    // The re-enable is also the administrator unlock of the account's sign-in
    // backoff, and makes this process re-read its device-cookie epoch.
    assert.deepEqual(clearedAccounts, ['local:new@example.com']);
    assert.equal(forgottenAccounts.at(-1), 'local:new@example.com');
  });

  it('POST /:id/reset-password updates the hash + audits without leaking material', async () => {
    setSession(adminSession());
    const before = audit.entries.length;
    const patchesBefore = store.patches.length;
    const forgottenBefore = forgottenAccounts.length;
    const target = store.rows.find((r) => r.email === 'new@example.com')!;
    const res = await fetch(
      `${baseUrl}/api/v1/admin/users/${target.id}/reset-password`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password: 'pw-resetted-1' }),
      },
    );
    assert.equal(res.status, 200);
    assert.equal(audit.entries.length, before + 1);
    const last = audit.entries.at(-1)!;
    assert.equal(last.action, 'user.reset_password');
    assert.equal(last.before, null);
    assert.equal(last.after, null);

    // The new hash and the end of every session issued under the old one go
    // out in ONE update call — they can never land apart.
    const calls = store.patches.slice(patchesBefore);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.id, target.id);
    assert.equal(calls[0]?.patch.revokeSessions, true);
    assert.match(calls[0]?.patch.passwordHash ?? '', /^\$argon2id\$/);
    assert.equal(store.rows.find((r) => r.id === target.id)?.sessionVersion, 2);
    assert.deepEqual(announced.at(-1), { provider: LOCAL_PROVIDER_ID, sub: 'new@example.com' });
    assert.equal(clearedAccounts.at(-1), 'local:new@example.com');
    assert.deepEqual(
      forgottenAccounts.slice(forgottenBefore),
      ['local:new@example.com'],
      'the new hash revokes the account’s device cookies',
    );
  });

  it('POST /:id/reset-password clears the backoff under the folded (lower-cased) account key', async () => {
    setSession(adminSession());
    const mixed = await store.create({
      email: 'Mixed.Case@Example.com',
      provider: LOCAL_PROVIDER_ID,
      providerUserId: 'mixed.case@example.com',
      passwordHash: await hashPassword('seed-pass-2'),
      displayName: 'Mixed',
      role: 'admin',
    });
    const res = await fetch(`${baseUrl}/api/v1/admin/users/${mixed.id}/reset-password`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'pw-resetted-2' }),
    });
    assert.equal(res.status, 200);
    assert.equal(clearedAccounts.at(-1), 'local:mixed.case@example.com');
  });

  it('POST /:id/reset-password unlocks every spelling but revokes only this account’s cookies', async () => {
    setSession(adminSession());
    const accented = await store.create({
      email: '\u00c9lise.Dupont@Example.com',
      provider: LOCAL_PROVIDER_ID,
      providerUserId: '\u00e9lise.dupont@example.com',
      passwordHash: await hashPassword('seed-pass-3'),
      displayName: '\u00c9lise',
      role: 'admin',
    });
    const res = await fetch(`${baseUrl}/api/v1/admin/users/${accented.id}/reset-password`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'pw-resetted-3' }),
    });
    assert.equal(res.status, 200);
    // Two identities (§10m): the limiter's bucket folds the address, the
    // device cookies are bound to the address as stored, ASCII case aside.
    assert.equal(clearedAccounts.at(-1), 'local:elise.dupont@example.com');
    assert.equal(forgottenAccounts.at(-1), 'local:\u00c9lise.dupont@example.com');
  });

  it('POST /:id/reset-password with a too-short password does not unlock', async () => {
    setSession(adminSession());
    const cleared = clearedAccounts.length;
    const forgotten = forgottenAccounts.length;
    const target = store.rows.find((r) => r.email === 'new@example.com')!;
    const res = await fetch(`${baseUrl}/api/v1/admin/users/${target.id}/reset-password`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'short' }),
    });
    assert.equal(res.status, 400);
    assert.equal(clearedAccounts.length, cleared);
    assert.equal(forgottenAccounts.length, forgotten, 'nor revokes anything');
  });

  it('POST / accepts a password of exactly 1024 code units', async () => {
    setSession(adminSession());
    const password = 'q'.repeat(1022) + '\u{1F511}';
    assert.equal(password.length, 1024);
    const res = await fetch(`${baseUrl}/api/v1/admin/users`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'longest@example.com', password }),
    });
    assert.equal(res.status, 201);
    const row = store.rows.find((r) => r.email === 'longest@example.com') as
      | (UserRecord & { passwordHash?: string })
      | undefined;
    assert.ok(row?.passwordHash);
    assert.equal(await verifyPassword(row.passwordHash, password), true);
  });

  it('POST / refuses 1025 code units with 400 password_too_long and creates nothing', async () => {
    setSession(adminSession());
    const rowsBefore = store.rows.length;
    const entriesBefore = audit.entries.length;
    const res = await fetch(`${baseUrl}/api/v1/admin/users`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'too-long@example.com', password: 'q'.repeat(1025) }),
    });
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { code?: string }).code, 'admin_users.password_too_long');
    assert.equal(store.rows.length, rowsBefore);
    assert.equal(audit.entries.length, entriesBefore);
  });

  it('POST /:id/reset-password accepts a password of exactly 1024 code units', async () => {
    setSession(adminSession());
    const target = store.rows.find((r) => r.email === 'new@example.com')!;
    const patchesBefore = store.patches.length;
    const res = await fetch(`${baseUrl}/api/v1/admin/users/${target.id}/reset-password`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'r'.repeat(1024) }),
    });
    assert.equal(res.status, 200);
    const calls = store.patches.slice(patchesBefore);
    assert.equal(calls.length, 1);
    assert.equal(
      await verifyPassword(calls[0]?.patch.passwordHash ?? '', 'r'.repeat(1024)),
      true,
    );
  });

  it('POST /:id/reset-password refuses 1025 code units before any write', async () => {
    setSession(adminSession());
    const target = store.rows.find((r) => r.email === 'new@example.com')!;
    const versionBefore = target.sessionVersion;
    const patchesBefore = store.patches.length;
    const announcedBefore = announced.length;
    const cleared = clearedAccounts.length;
    const forgotten = forgottenAccounts.length;
    const res = await fetch(`${baseUrl}/api/v1/admin/users/${target.id}/reset-password`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'r'.repeat(1025) }),
    });
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { code?: string }).code, 'admin_users.password_too_long');
    assert.equal(store.patches.length, patchesBefore, 'neither hash nor session version written');
    assert.equal(store.rows.find((r) => r.id === target.id)?.sessionVersion, versionBefore);
    assert.equal(announced.length, announcedBefore);
    assert.equal(clearedAccounts.length, cleared);
    assert.equal(forgottenAccounts.length, forgotten);
  });

  it('DELETE /:id refuses self-delete with 409', async () => {
    setSession(adminSession());
    const self = store.rows.find((r) => r.email === 'admin@example.com')!;
    const res = await fetch(`${baseUrl}/api/v1/admin/users/${self.id}`, {
      method: 'DELETE',
    });
    assert.equal(res.status, 409);
  });

  it('DELETE /:id removes another user + audits', async () => {
    setSession(adminSession());
    const other = store.rows.find((r) => r.email === 'new@example.com')!;
    // #1765 — the delete confirmation names the routines that go with the account.
    routinesByUser.set(other.id, 2);
    const preview = (await (await fetch(`${baseUrl}/api/v1/admin/users/${other.id}`)).json()) as { routine_count: number };
    assert.equal(preview.routine_count, 2);
    const announcedBefore = announced.length;
    const res = await fetch(`${baseUrl}/api/v1/admin/users/${other.id}`, {
      method: 'DELETE',
    });
    assert.equal(res.status, 204);
    assert.equal(store.rows.find((r) => r.id === other.id), undefined);
    assert.equal(audit.entries.at(-1)?.action, 'user.delete');
    assert.deepEqual(audit.entries.at(-1)?.after, { routines_owned: 2 }, '#1765 — the row names the routines that go with it');
    assert.equal(routinesByUser.has(other.id), false);
    // No bump possible (the row is gone) — its absence revokes; still announced.
    assert.deepEqual(announced.slice(announcedBefore), [
      { provider: LOCAL_PROVIDER_ID, sub: 'new@example.com' },
    ]);
    assert.equal(forgottenAccounts.at(-1), 'local:new@example.com', 'its device cookies with it');
  });
  it('DELETE /:id removes the account\'s GitHub connection, also one stored under its sub, and no other (#3358)', async () => {
    setSession(adminSession());
    const doomed = await store.create({
      email: 'github@example.com',
      provider: LOCAL_PROVIDER_ID,
      providerUserId: 'github@example.com',
      passwordHash: await hashPassword('seed-pass-5'),
      displayName: 'GitHub user',
      role: 'admin',
    });
    const self = store.rows.find((r) => r.email === 'admin@example.com')!;
    for (const owner of [`uid:${doomed.id}`, 'github@example.com', `uid:${self.id}`]) {
      for (const field of ['access_token', 'login', 'scope']) {
        await vault.set(GITHUB_CONNECT_AGENT_ID, `${owner}/${field}`, 'x');
      }
    }
    const res = await fetch(`${baseUrl}/api/v1/admin/users/${doomed.id}`, { method: 'DELETE' });
    assert.equal(res.status, 204);
    assert.deepEqual((await vault.listKeys(GITHUB_CONNECT_AGENT_ID)).sort(), [
      `uid:${self.id}/access_token`,
      `uid:${self.id}/login`,
      `uid:${self.id}/scope`,
    ]);
  });
  it('DELETE /:id records an unknown routine count as unknown, not zero (#1765)', async () => {
    setSession(adminSession());
    const doomed = await store.create({
      email: 'doomed@example.com',
      provider: LOCAL_PROVIDER_ID,
      providerUserId: 'doomed@example.com',
      passwordHash: await hashPassword('seed-pass-4'),
      displayName: 'Doomed',
      role: 'admin',
    });
    routinesFailFor.add(doomed.id);
    const preview = (await (await fetch(`${baseUrl}/api/v1/admin/users/${doomed.id}`)).json()) as {
      routine_count: number | null;
    };
    assert.equal(preview.routine_count, null, 'an unknown count is not reported as zero');
    const res = await fetch(`${baseUrl}/api/v1/admin/users/${doomed.id}`, { method: 'DELETE' });
    assert.equal(res.status, 204);
    assert.equal(store.rows.some((r) => r.id === doomed.id), false, 'the account is gone regardless');
    assert.deepEqual(audit.entries.at(-1)?.after, { routines_owned: null });
    routinesFailFor.delete(doomed.id);
  });

  // ── ADR 0482 / #2998 — a change and its audit row, together or not at all ──
  describe('when the audit row cannot be written', () => {
    function counters(): { announced: number; cleared: number; forgotten: number; rows: number } {
      return {
        announced: announced.length,
        cleared: clearedAccounts.length,
        forgotten: forgottenAccounts.length,
        rows: audit.entries.length,
      };
    }
    function assertNoFollowUps(before: ReturnType<typeof counters>): void {
      const now = counters();
      assert.equal(now.rows, before.rows, 'no audit row');
      assert.equal(now.announced, before.announced, 'no session announced as ended');
      assert.equal(now.cleared, before.cleared, 'no sign-in backoff cleared');
      assert.equal(now.forgotten, before.forgotten, 'no device cookies forgotten');
    }
    async function seed(email: string): Promise<UserRecord> {
      return store.create({
        email,
        provider: LOCAL_PROVIDER_ID,
        providerUserId: email,
        passwordHash: await hashPassword('seed-pass-9'),
        displayName: email,
        role: 'admin',
      });
    }

    it('POST / answers 500, creates no account, and the retry succeeds', async () => {
      setSession(adminSession());
      const before = counters();
      audit.failNext = true;
      const body = JSON.stringify({ email: 'audit-fail@example.com', password: 'a-long-enough-pass-1' });
      const res = await fetch(`${baseUrl}/api/v1/admin/users`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });
      assert.equal(res.status, 500);
      assert.equal(store.rows.some((r) => r.email === 'audit-fail@example.com'), false, 'the account rolled back');
      assertNoFollowUps(before);
      const retry = await fetch(`${baseUrl}/api/v1/admin/users`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });
      assert.equal(retry.status, 201, 'the retry is not refused as email_in_use');
      assert.equal(audit.entries.at(-1)?.action, 'user.create');
    });

    it('PATCH /:id answers 500 and leaves the account as it was', async () => {
      setSession(adminSession());
      const target = await seed('audit-patch@example.com');
      const before = counters();
      audit.failNext = true;
      const res = await fetch(`${baseUrl}/api/v1/admin/users/${target.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'disabled', display_name: 'Renamed' }),
      });
      assert.equal(res.status, 500);
      const row = store.rows.find((r) => r.id === target.id)!;
      assert.equal(row.status, 'active');
      assert.equal(row.displayName, 'audit-patch@example.com');
      assert.equal(row.sessionVersion, target.sessionVersion, 'its sessions were not ended');
      assertNoFollowUps(before);
    });

    it('POST /:id/reset-password answers 500 and keeps the old password and sessions', async () => {
      setSession(adminSession());
      const target = await seed('audit-reset@example.com');
      const before = counters();
      audit.failNext = true;
      const res = await fetch(`${baseUrl}/api/v1/admin/users/${target.id}/reset-password`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password: 'another-long-pass-2' }),
      });
      assert.equal(res.status, 500);
      const row = store.rows.find((r) => r.id === target.id)!;
      assert.equal(row.sessionVersion, target.sessionVersion, 'its sessions were not ended');
      assert.equal(row, target, 'the stored row is the one before the reset');
      assertNoFollowUps(before);
    });

    it('DELETE /:id answers 500, keeps the account and its routines, and the retry succeeds', async () => {
      setSession(adminSession());
      const target = await seed('audit-delete@example.com');
      routinesByUser.set(target.id, 1);
      const before = counters();
      audit.failNext = true;
      const res = await fetch(`${baseUrl}/api/v1/admin/users/${target.id}`, { method: 'DELETE' });
      assert.equal(res.status, 500);
      assert.equal(store.rows.some((r) => r.id === target.id), true, 'the account rolled back');
      assert.equal(routinesByUser.get(target.id), 1, 'its routines were not touched');
      assertNoFollowUps(before);
      const retry = await fetch(`${baseUrl}/api/v1/admin/users/${target.id}`, { method: 'DELETE' });
      assert.equal(retry.status, 204, 'the retry is not answered 404');
      assert.equal(routinesByUser.has(target.id), false);
    });
  });

  // ── #1314 — PATCH refuses what it cannot apply ────────────────────────────
  it('PATCH /:id refuses an unsupported role with 400 and leaves the user unchanged (#1314)', async () => {
    setSession(adminSession());
    const target = store.rows.find((r) => r.email === 'admin@example.com')!;
    const auditBefore = audit.entries.length;
    const patchesBefore = store.patches.length;
    const res = await fetch(`${baseUrl}/api/v1/admin/users/${target.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ role: 'viewer' }),
    });
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { code: string }).code, 'admin_users.invalid_role');
    assert.equal(store.rows.find((r) => r.id === target.id)?.role, 'admin');
    assert.equal(store.patches.length, patchesBefore, 'nothing was written');
    assert.equal(audit.entries.length, auditBefore, 'a refused change is not audited as one');
  });

  it('PATCH /:id refuses an unknown status, a non-string name and unknown fields (#1314)', async () => {
    setSession(adminSession());
    const target = store.rows.find((r) => r.email === 'admin@example.com')!;
    const cases: Array<[unknown, string]> = [
      [{ status: 'suspended' }, 'admin_users.invalid_status'],
      [{ display_name: 42 }, 'admin_users.invalid_display_name'],
      [{ email: 'other@example.com' }, 'admin_users.unknown_field'],
      [['status', 'active'], 'admin_users.invalid_body'],
    ];
    for (const [body, code] of cases) {
      const res = await fetch(`${baseUrl}/api/v1/admin/users/${target.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(((await res.json()) as { code: string }).code, code);
    }
  });

  it('PATCH /:id still accepts role "admin" and a valid status', async () => {
    setSession(adminSession());
    const target = store.rows.find((r) => r.email === 'admin@example.com')!;
    const res = await fetch(`${baseUrl}/api/v1/admin/users/${target.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ role: 'admin', display_name: 'Admin One' }),
    });
    assert.equal(res.status, 200);
  });

  // ── a save that changes nothing is not an update ─────────────────────────
  describe('PATCH /:id and values the account already has (#3004)', () => {
    let target: UserRecord;
    function counters() {
      return {
        rows: audit.entries.length,
        writes: store.patches.length,
        announced: announced.length,
        cleared: clearedAccounts.length,
        forgotten: forgottenAccounts.length,
        sessionVersion: store.rows.find((r) => r.id === target.id)!.sessionVersion,
      };
    }
    async function patchTarget(body: Record<string, unknown>): Promise<{ status: string; display_name: string }> {
      const res = await fetch(`${baseUrl}/api/v1/admin/users/${target.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 200, JSON.stringify(body));
      const { user } = (await res.json()) as { user: { id: string; status: string; display_name: string } };
      assert.equal(user.id, target.id);
      return user;
    }
    let serial = 0;
    beforeEach(async () => {
      setSession(adminSession());
      serial += 1;
      const email = `unchanged-${serial}@example.com`;
      target = await store.create({
        email,
        provider: LOCAL_PROVIDER_ID,
        providerUserId: email,
        displayName: 'Unchanged',
        role: 'admin',
      });
    });

    it('an unchanged save of an active account writes nothing, audits nothing and unlocks nothing', async () => {
      // `{}`, the admin UI's Save (always both fields), and the status alone.
      for (const body of [{}, { display_name: 'Unchanged', status: 'active' }, { status: 'active' }, { role: 'admin' }]) {
        const start = counters();
        const user = await patchTarget(body);
        assert.equal(user.display_name, 'Unchanged');
        assert.equal(user.status, 'active');
        assert.deepEqual(counters(), start, JSON.stringify(body));
      }
    });

    it('a rename next to an unchanged status is one row and no status follow-up', async () => {
      const start = counters();
      const user = await patchTarget({ display_name: 'Unchanged II', status: 'active' });
      assert.equal(user.display_name, 'Unchanged II');
      assert.deepEqual(counters(), { ...start, rows: start.rows + 1, writes: start.writes + 1 });
      assert.deepEqual(store.patches.at(-1)?.patch, { displayName: 'Unchanged II' });
      assert.equal(audit.entries.at(-1)?.action, 'user.update');
      assert.equal(audit.entries.at(-1)?.target, `user:${target.id}`);
    });

    it('a real disable is one row, ends the sessions and forgets the devices', async () => {
      const start = counters();
      const user = await patchTarget({ display_name: 'Unchanged', status: 'disabled' });
      assert.equal(user.status, 'disabled');
      assert.deepEqual(counters(), {
        ...start,
        rows: start.rows + 1,
        writes: start.writes + 1,
        announced: start.announced + 1,
        forgotten: start.forgotten + 1,
        sessionVersion: start.sessionVersion + 1,
      });
      assert.equal(audit.entries.at(-1)?.action, 'user.update');
    });

    it('an unchanged save of a disabled account moves no session version and audits nothing', async () => {
      await patchTarget({ status: 'disabled' });
      for (const body of [{ status: 'disabled' }, { display_name: 'Unchanged', status: 'disabled' }]) {
        const start = counters();
        const user = await patchTarget(body);
        assert.equal(user.status, 'disabled');
        assert.deepEqual(counters(), start, JSON.stringify(body));
      }
    });

    it('a real re-enable is one row, clears the sign-in backoff and forgets the devices', async () => {
      await patchTarget({ status: 'disabled' });
      const start = counters();
      const user = await patchTarget({ status: 'active' });
      assert.equal(user.status, 'active');
      assert.deepEqual(counters(), {
        ...start,
        rows: start.rows + 1,
        writes: start.writes + 1,
        cleared: start.cleared + 1,
        forgotten: start.forgotten + 1,
      });
      assert.equal(clearedAccounts.at(-1), `local:${target.email}`);
      assert.equal(audit.entries.at(-1)?.action, 'user.update');
    });

    // What a second administrator committed between this request's first
    // read and its row lock.
    function interleave(change: Partial<UserRecord>): void {
      store.beforeNextLock = () => {
        store.rows = store.rows.map((r) => (r.id === target.id ? { ...r, ...change } : r));
      };
    }

    it('records the state it replaced, not the one it read before a concurrent rename', async () => {
      interleave({ displayName: 'Renamed by B' });
      const user = await patchTarget({ display_name: 'Renamed by A' });
      assert.equal(user.display_name, 'Renamed by A');
      const row = audit.entries.at(-1)!;
      assert.equal((row.before as { display_name: string }).display_name, 'Renamed by B');
      assert.equal((row.after as { display_name: string }).display_name, 'Renamed by A');
    });

    it('a save that repeats a value a concurrent request replaced is a change and gets its row', async () => {
      interleave({ displayName: 'Renamed by B' });
      const start = counters();
      const user = await patchTarget({ display_name: 'Unchanged' });
      assert.equal(user.display_name, 'Unchanged');
      assert.deepEqual(counters(), { ...start, rows: start.rows + 1, writes: start.writes + 1 });
      assert.equal((audit.entries.at(-1)!.before as { display_name: string }).display_name, 'Renamed by B');
    });

    it('a disable that a concurrent request already made ends no session twice and writes no row', async () => {
      interleave({ status: 'disabled' });
      const start = counters();
      const user = await patchTarget({ status: 'disabled' });
      assert.equal(user.status, 'disabled');
      assert.deepEqual(counters(), start);
    });

    it('answers 404 without a row when the account was deleted before the lock', async () => {
      store.beforeNextLock = () => {
        store.rows = store.rows.filter((r) => r.id !== target.id);
      };
      const rows = audit.entries.length;
      const res = await fetch(`${baseUrl}/api/v1/admin/users/${target.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ display_name: 'Too late' }),
      });
      assert.equal(res.status, 404);
      assert.equal(audit.entries.length, rows);
    });

    it('DELETE records the account as deleted, a concurrent rename included', async () => {
      interleave({ displayName: 'Renamed by B' });
      const res = await fetch(`${baseUrl}/api/v1/admin/users/${target.id}`, { method: 'DELETE' });
      assert.equal(res.status, 204);
      const row = audit.entries.at(-1)!;
      assert.equal(row.action, 'user.delete');
      assert.equal((row.before as { display_name: string }).display_name, 'Renamed by B');
    });
  });

  // ── #1321 — one server-side email rule ───────────────────────────────────
  it('POST / refuses addresses with an empty local part or domain (#1321)', async () => {
    setSession(adminSession());
    for (const email of ['a@', '@b', 'a@@b', 'a b@c.de', '@']) {
      const res = await fetch(`${baseUrl}/api/v1/admin/users`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password: 'pw-invalid-mail-1' }),
      });
      assert.equal(res.status, 400, email);
      assert.equal(((await res.json()) as { code: string }).code, 'admin_users.invalid_email');
    }
    assert.equal(store.rows.some((r) => r.email === 'a@' || r.email === '@b'), false);
  });

  it('POST / refuses an address without a valid domain with 400 admin_users.invalid_email', async () => {
    setSession(adminSession());
    const refused = ['user@intranet', 'admin@localhost', 'a@b.', 'a@10.0.0.1'];
    for (const email of refused) {
      const res = await fetch(`${baseUrl}/api/v1/admin/users`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password: 'pw-invalid-mail-1' }),
      });
      assert.equal(res.status, 400, email);
      assert.equal(((await res.json()) as { code: string }).code, 'admin_users.invalid_email');
    }
    assert.equal(store.rows.some((r) => refused.includes(r.email)), false);
  });

  // ── #1315 — every user.* row carries the actor's users.id ────────────────
  it('audits user changes with actor id (users.id from the session) and email (#1315)', async () => {
    const actorUid = '0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0';
    setSession({ ...adminSession(), uid: actorUid });
    const auditStart = audit.entries.length;
    const created = await fetch(`${baseUrl}/api/v1/admin/users`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'actor-check@example.com', password: 'pw-actor-check-1' }),
    });
    assert.equal(created.status, 201);
    const { user } = (await created.json()) as { user: { id: string } };
    await fetch(`${baseUrl}/api/v1/admin/users/${user.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ display_name: 'Renamed' }),
    });
    await fetch(`${baseUrl}/api/v1/admin/users/${user.id}/reset-password`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'pw-actor-check-2' }),
    });
    await fetch(`${baseUrl}/api/v1/admin/users/${user.id}`, { method: 'DELETE' });
    const rows = audit.entries.slice(auditStart).filter((e) => e.target === `user:${user.id}`);
    assert.deepEqual(
      rows.map((e) => [e.action, e.actorId, e.actorEmail]),
      [
        ['user.create', actorUid, 'admin@example.com'],
        ['user.update', actorUid, 'admin@example.com'],
        ['user.reset_password', actorUid, 'admin@example.com'],
        ['user.delete', actorUid, 'admin@example.com'],
      ],
    );
  });


  // ── ADR 0396: the strict policy on create and reset ──────────────────────
  const strictUrl = (): string => `${baseUrl}/strict/api/v1/admin/users`;
  const postJson = (url: string, body: unknown): Promise<Response> =>
    fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  it('strict: create refuses each reason with its own code and creates nothing', async () => {
    setSession(adminSession());
    const rowsBefore = store.rows.length;
    const cases: Array<[password: string, code: string]> = [
      ['only-14-chars!', 'admin_users.password_too_short'],
      ['CorrectHorseBatteryStaple', 'admin_users.password_common'],
      ['abcabcabcabcabcabc', 'admin_users.password_common'],
      ['grace.hopper-idaria-1', 'admin_users.password_contains_identifier'],
      ['q'.repeat(1025), 'admin_users.password_too_long'],
    ];
    for (const [password, code] of cases) {
      const res = await postJson(strictUrl(), {
        email: 'grace.hopper@example.org',
        display_name: 'Grace Hopper',
        password,
      });
      assert.equal(res.status, 400, code);
      const body = (await res.json()) as Record<string, unknown>;
      assert.equal(body['code'], code);
      assert.equal(body['min_length'], 15, code);
      assert.equal(body['max_length'], 1024, code);
      assert.ok(!String(body['message']).includes(password), `${code}: no echo of the password`);
    }
    assert.equal(store.rows.length, rowsBefore);
  });

  it('strict: the display name sent with a create counts as a context word', async () => {
    setSession(adminSession());
    const body = { email: 'gh@example.org', display_name: 'Grace Hopper', password: 'hopper-hopper-2026' };
    const refused = await postJson(strictUrl(), body);
    assert.equal(refused.status, 400);
    assert.equal(
      ((await refused.json()) as { code?: string }).code,
      'admin_users.password_contains_identifier',
    );
    // The same password for an account it says nothing about is fine.
    const accepted = await postJson(strictUrl(), {
      email: 'someone.else@example.org',
      password: 'hopper-hopper-2026',
    });
    assert.equal(accepted.status, 201);
  });

  it('strict: reset judges by the account being reset and writes nothing when it refuses', async () => {
    setSession(adminSession());
    const target = await store.create({
      email: 'alan.turing@example.org',
      provider: LOCAL_PROVIDER_ID,
      providerUserId: 'alan.turing@example.org',
      passwordHash: await hashPassword('seed-pass-turing'),
      displayName: 'Alan Turing',
      role: 'admin',
    });
    const updatesBefore = store.patches.length;
    const auditBefore = audit.entries.length;
    for (const [password, code] of [
      ['only-14-chars!', 'admin_users.password_too_short'],
      ['CorrectHorseBatteryStaple', 'admin_users.password_common'],
      ['alan.turing@example.org!', 'admin_users.password_contains_identifier'],
      ['turing-turing-turing', 'admin_users.password_contains_identifier'],
    ] as const) {
      const res = await postJson(`${strictUrl()}/${target.id}/reset-password`, { password });
      assert.equal(res.status, 400, code);
      assert.equal(((await res.json()) as { code?: string }).code, code);
    }
    assert.equal(store.patches.length, updatesBefore,'a refused reset changes neither hash nor sessions');
    assert.equal(audit.entries.length, auditBefore);

    const ok = await postJson(`${strictUrl()}/${target.id}/reset-password`, {
      password: 'vexing-quartz-lumber',
    });
    assert.equal(ok.status, 200);
  });

  it('users carry the below-policy mark as a time, or null', async () => {
    setSession(adminSession());
    const marked = await store.create({
      email: 'marked@example.org',
      provider: LOCAL_PROVIDER_ID,
      providerUserId: 'marked@example.org',
      passwordHash: await hashPassword('seed-pass-marked'),
      displayName: 'Marked',
      role: 'admin',
    });
    const since = new Date('2026-12-01T08:00:00.000Z');
    (marked as UserRecord).passwordBelowPolicyAt = since;

    const res = await fetch(`${baseUrl}/api/v1/admin/users`);
    const body = (await res.json()) as {
      users: Array<{ email: string; password_below_policy_since: string | null }>;
    };
    const byEmail = new Map(body.users.map((u) => [u.email, u.password_below_policy_since]));
    assert.equal(byEmail.get('marked@example.org'), since.toISOString());
    assert.equal(byEmail.get('admin@example.com'), null);

    const detail = await fetch(`${baseUrl}/api/v1/admin/users/${marked.id}`);
    const one = (await detail.json()) as { user: { password_below_policy_since: string | null } };
    assert.equal(one.user.password_below_policy_since, since.toISOString());
  });

  // #1318 — a non-UUID id is an unknown user (404), not a Postgres 22P02 (500).
  for (const [method, suffix, body] of [
    ['GET', '', undefined],
    ['PATCH', '', { display_name: 'x' }],
    ['POST', '/reset-password', { password: 'another-pass-1' }],
    ['DELETE', '', undefined],
  ] as const) {
    it(`${method} /:id${suffix} answers 404 admin_users.not_found for a non-UUID id`, async () => {
      setSession(adminSession());
      const res = await fetch(`${baseUrl}/api/v1/admin/users/not-a-uuid${suffix}`, {
        method,
        ...(body
          ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
          : {}),
      });
      assert.equal(res.status, 404);
      assert.match(res.headers.get('content-type') ?? '', /application\/json/);
      assert.equal(((await res.json()) as { code?: string }).code, 'admin_users.not_found');
    });
  }
});
