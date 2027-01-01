/**
 * AUT-43 — a deleted account's web chats stay on disk but are hidden from
 * everyone, also from a new local account with the deleted one's address
 * (same `sub`, new `users.id`) and from an identity-provider account
 * re-created for a deleted account's subject. Drives the real admin-users,
 * auth and chat-session routers over one in-memory chat store.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { after, before, beforeEach, describe, it } from 'node:test';

import cookieParser from 'cookie-parser';
import express from 'express';
import { InMemoryMemoryStore } from '@idaria/memory';
import { ChatSessionStore, chatSessionOwnedBy, type ChatSession } from '@idaria/orchestrator';

import { accountChatsPort, type UserChatsPort } from '../src/auth/accountChats.js';
import type { AdminAuditLog } from '../src/auth/adminAuditLog.js';
import { runAuthBootstrap } from '../src/auth/bootstrap.js';
import type { AuthResult, OidcProvider } from '../src/auth/providers/AuthProvider.js';
import { ProviderRegistry } from '../src/auth/providerRegistry.js';
import { SESSION_COOKIE } from '../src/auth/requireAuth.js';
import { EmailWhitelist } from '../src/auth/whitelist.js';
import { LOCAL_PROVIDER_ID } from '../src/auth/providers/LocalPasswordProvider.js';
import { relaxedPasswordPolicy } from '../src/auth/passwordPolicy.js';
import type {
  CreateFirstAdminInput,
  CreateUserInput,
  FirstAdminResult,
  UserRecord,
  UserStore,
} from '../src/auth/userStore.js';
import { createAdminUsersRouter } from '../src/routes/adminUsers.js';
import { createAuthRouter } from '../src/routes/auth.js';
import { createSetupHandler } from '../src/routes/authSetup.js';
import { createChatSessionsRouter } from '../src/routes/chatSessions.js';
import { inMemoryTransaction } from './_helpers/inMemoryTransaction.js';
import { listenLoopback } from './_helpers/listenLoopback.js';
import { signIn } from './_helpers/requestIdentity.js';

const ADMIN = 'admin@example.com';
const REUSED = 'support@example.com';
const T0 = 1_700_000_000_000;

function chat(id: string, extra: Partial<ChatSession> = {}): ChatSession {
  return {
    id,
    title: `Chat ${id}`,
    createdAt: T0,
    updatedAt: T0,
    messages: [{ id: 'u1', role: 'user', content: `secret of ${id}`, startedAt: T0 }],
    ...extra,
  };
}

class Users {
  rows: UserRecord[] = [];
  findById(id: string): Promise<UserRecord | null> {
    return Promise.resolve(this.rows.find((r) => r.id === id) ?? null);
  }
  lockById(id: string): Promise<UserRecord | null> {
    return this.findById(id);
  }
  findByEmail(provider: string, email: string): Promise<UserRecord | null> {
    const found = this.rows.find((r) => r.provider === provider && r.email.toLowerCase() === email.toLowerCase());
    return Promise.resolve(found ?? null);
  }
  findByProviderUserId(provider: string, sub: string): Promise<UserRecord | null> {
    return Promise.resolve(this.rows.find((r) => r.provider === provider && r.providerUserId === sub) ?? null);
  }
  create(input: CreateUserInput): Promise<UserRecord> {
    const row: UserRecord = {
      id: randomUUID(),
      email: input.email,
      provider: input.provider,
      providerUserId: input.providerUserId,
      displayName: input.displayName ?? '',
      role: 'admin',
      status: 'active',
      createdAt: new Date(T0),
      updatedAt: new Date(T0),
      lastLoginAt: null,
      sessionVersion: 0,
    };
    this.rows.push(row);
    return Promise.resolve(row);
  }
  deleteById(id: string): Promise<boolean> {
    const before = this.rows.length;
    this.rows = this.rows.filter((r) => r.id !== id);
    return Promise.resolve(this.rows.length < before);
  }
  count(): Promise<number> {
    return Promise.resolve(this.rows.length);
  }
  async createFirstAdmin(input: CreateFirstAdminInput): Promise<FirstAdminResult> {
    if (this.rows.length > 0) return { outcome: 'not_empty', totalUsers: this.rows.length };
    return { outcome: 'created', user: await this.create(input) };
  }
  markLoginNow(): Promise<void> {
    return Promise.resolve();
  }
}

describe('AUT-43 — a deleted account’s chats stay hidden', () => {
  let server: Server;
  let base: string;
  const users = new Users();
  let store: ChatSessionStore;
  let chatsUnavailable: boolean;
  let hideFails: boolean;

  before(async () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const sub = req.header('x-test-sub');
      signIn(req, sub ? { sub, provider: LOCAL_PROVIDER_ID, email: sub } : undefined);
      next();
    });
    app.use(
      '/api/v1/admin/users',
      createAdminUsersRouter({
        userStore: users as unknown as UserStore,
        audit: { record: () => Promise.resolve() } as unknown as AdminAuditLog,
        transaction: inMemoryTransaction(),
        passwordPolicy: relaxedPasswordPolicy(),
        chats: () =>
          chatsUnavailable
            ? undefined
            : {
                retireChatsOf: async (sub) => {
                  if (hideFails) throw new Error('storage down');
                  return (await store.retireOwner(sub)).length;
                },
              },
      }),
    );
    app.use('/api/chat', createChatSessionsRouter({ getStore: () => store }));
    server = await listenLoopback(app);
    base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  });

  after(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  beforeEach(async () => {
    users.rows = [];
    store = new ChatSessionStore(new InMemoryMemoryStore());
    chatsUnavailable = false;
    hideFails = false;
    await users.create({ email: ADMIN, provider: LOCAL_PROVIDER_ID, providerUserId: ADMIN, displayName: 'Admin' });
  });

  const call = (sub: string, method: string, path: string, body?: unknown) =>
    fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-test-sub': sub },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

  const createAccount = async (email: string): Promise<Response> =>
    call(ADMIN, 'POST', '/api/v1/admin/users', { email, password: 'pw-reused-1' });

  const accountId = async (res: Response): Promise<string> => ((await res.json()) as { user: { id: string } }).user.id;

  const listIds = async (sub: string): Promise<string[]> => {
    const res = await call(sub, 'GET', '/api/chat/sessions');
    return ((await res.json()) as { sessions: { id: string }[] }).sessions.map((s) => s.id).sort();
  };

  it('a new account with a deleted account’s address starts without its chats, and they stay on disk', async () => {
    const old = await accountId(await createAccount(REUSED));
    assert.equal((await call(REUSED, 'PUT', '/api/chat/sessions/tab-a', chat('tab-a'))).status, 200);
    assert.equal((await call(REUSED, 'PUT', '/api/chat/sessions/tab-b', chat('tab-b'))).status, 200);
    assert.deepEqual(await listIds(REUSED), ['tab-a', 'tab-b']);

    assert.equal((await call(ADMIN, 'DELETE', `/api/v1/admin/users/${old}`)).status, 204);
    const res = await createAccount(REUSED);
    assert.equal(res.status, 201);
    assert.notEqual(await accountId(res), old);

    assert.deepEqual(await listIds(REUSED), []);
    for (const [method, path, body] of [
      ['GET', '/api/chat/sessions/tab-a', undefined],
      ['PUT', '/api/chat/sessions/tab-a', chat('tab-a', { title: 'renamed' })],
      ['POST', '/api/chat/sessions/tab-a/reset', undefined],
      ['DELETE', '/api/chat/sessions/tab-a', undefined],
    ] as const) {
      assert.equal((await call(REUSED, method, path, body)).status, 404, `${method} ${path}`);
    }
    const kept = await store.get('tab-a');
    assert.equal(kept?.title, 'Chat tab-a', 'the chat is on disk, unchanged');
    assert.equal(kept?.messages.length, 1);
    assert.equal((await store.list()).length, 2);
  });

  it('hides chats left from a deletion that could not hide them when the address is used again', async () => {
    await store.save(chat('left-over', { ownerUserId: REUSED }));
    await store.save(chat('other', { ownerUserId: 'someone@example.com' }));
    assert.equal((await createAccount(REUSED)).status, 201);
    assert.deepEqual(await listIds(REUSED), []);
    assert.deepEqual(await listIds('someone@example.com'), ['other'], 'another owner’s chat is untouched');
  });

  it('creates no account when the chats could not be hidden, and the retry succeeds', async () => {
    await store.save(chat('left-over', { ownerUserId: REUSED }));
    hideFails = true;
    const refused = await createAccount(REUSED);
    assert.equal(refused.status, 500);
    assert.equal(((await refused.json()) as { code: string }).code, 'admin_users.chats_not_hidden');
    assert.equal(await users.findByEmail(LOCAL_PROVIDER_ID, REUSED), null);
    hideFails = false;
    assert.equal((await createAccount(REUSED)).status, 201);
    assert.deepEqual(await listIds(REUSED), []);
  });

  it('keeps an account deleted when hiding its chats fails', async () => {
    const old = await accountId(await createAccount(REUSED));
    hideFails = true;
    assert.equal((await call(ADMIN, 'DELETE', `/api/v1/admin/users/${old}`)).status, 204);
    assert.equal(await users.findById(old), null);
  });

  it('creates the account without a running chat store', async () => {
    chatsUnavailable = true;
    assert.equal((await createAccount(REUSED)).status, 201);
  });

  it('a hidden chat belongs to nobody, and hiding again keeps the first stamp', async () => {
    await store.save(chat('tab-a', { ownerUserId: REUSED }));
    assert.deepEqual(await store.retireOwner(REUSED, T0 + 1), ['tab-a']);
    assert.deepEqual(await store.retireOwner(REUSED, T0 + 2), []);
    const hidden = await store.get('tab-a');
    assert.equal(hidden?.ownerDeletedAt, T0 + 1);
    assert.equal(chatSessionOwnedBy(hidden ?? {}, REUSED, REUSED), false, 'not even the legacy owner');
    assert.deepEqual((await store.assignOrphans(ADMIN, { dryRun: false })).assigned, [], 'not an orphan either');
  });
});

describe('AUT-43 — every way to a local account hides the address’s chats first', () => {
  let memory: InMemoryMemoryStore;
  let store: ChatSessionStore;
  let users: Users;

  beforeEach(async () => {
    memory = new InMemoryMemoryStore();
    store = new ChatSessionStore(memory);
    users = new Users();
    await store.save(chat('left-over', { ownerUserId: REUSED }));
    await store.save(chat('other', { ownerUserId: ADMIN }));
  });

  const hiddenIds = async (): Promise<string[]> => {
    const ids: string[] = [];
    for (const id of ['left-over', 'other', 'later']) {
      if ((await store.get(id))?.ownerDeletedAt !== undefined) ids.push(id);
    }
    return ids;
  };

  const failing: UserChatsPort = { retireChatsOf: () => Promise.reject(new Error('storage down')) };

  it('hides through the kernel’s memory store while no agent runtime is up', async () => {
    let running: ChatSessionStore | undefined;
    const port = accountChatsPort(() => running, memory);
    assert.equal(await port.retireChatsOf(REUSED), 1);
    assert.deepEqual(await hiddenIds(), ['left-over'], 'the runtime’s store, once up, sees the chat hidden');
    running = store;
    await store.save(chat('later', { ownerUserId: REUSED }));
    assert.equal(await port.retireChatsOf(REUSED), 1, 'the running store is used once it is up');
    assert.equal(chatSessionOwnedBy((await store.get('other')) ?? {}, ADMIN, undefined), true);
  });

  it('the env seed hides the chats before the first admin exists, and seeds nothing when that fails', async () => {
    const seed = (chats: UserChatsPort) =>
      runAuthBootstrap({
        userStore: users as unknown as UserStore,
        bootstrapEmail: REUSED,
        bootstrapPassword: 'pw-reused-1',
        bootstrapDisplayName: undefined,
        passwordPolicy: relaxedPasswordPolicy(),
        chats,
        log: () => undefined,
      });
    const refused = await seed(failing);
    assert.deepEqual(refused, { seeded: false, setupRequired: true, totalUsers: 0 });
    assert.equal(users.rows.length, 0);

    assert.equal((await seed(accountChatsPort(() => undefined, memory))).seeded, true);
    assert.deepEqual(await hiddenIds(), ['left-over']);
  });

  it('the setup wizard hides the chats before the first admin exists, and creates nothing when that fails', async () => {
    const current = { chats: failing };
    const app = express();
    app.use(express.json());
    app.post(
      '/setup',
      createSetupHandler({
        setupAllowed: true,
        registry: { get: () => ({}) } as never,
        userStore: users as unknown as UserStore,
        passwordPolicy: relaxedPasswordPolicy(),
        loginCapacity: { acquireSlot: () => () => undefined },
        clientAddress: { kind: 'socket' },
        signIn: () => Promise.resolve(),
        chats: { retireChatsOf: (sub) => current.chats.retireChatsOf(sub) },
        log: () => undefined,
      }),
    );
    const server = await listenLoopback(app);
    try {
      const post = () =>
        fetch(`http://127.0.0.1:${String((server.address() as AddressInfo).port)}/setup`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email: REUSED, password: 'pw-reused-1' }),
        });
      const refused = await post();
      assert.equal(refused.status, 500);
      assert.equal(((await refused.json()) as { code: string }).code, 'auth.setup_chats_not_hidden');
      assert.equal(users.rows.length, 0);

      current.chats = accountChatsPort(() => undefined, memory);
      assert.equal((await post()).status, 200);
      assert.deepEqual(await hiddenIds(), ['left-over']);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

describe('AUT-43 — an identity-provider sign-in that creates the account hides the subject’s chats first', () => {
  const KEY = new TextEncoder().encode('a'.repeat(64));
  const SUB = 'idp-subject-1';
  const IDP_EMAIL = 'returning@example.com';
  let memory: InMemoryMemoryStore;
  let store: ChatSessionStore;
  let users: Users;
  let server: Server;
  let base: string;
  const current: { chats: UserChatsPort } = { chats: { retireChatsOf: () => Promise.resolve(0) } };

  const success: AuthResult = { outcome: 'success', providerUserId: SUB, email: IDP_EMAIL, displayName: 'R' };
  const oidc: OidcProvider = {
    id: 'oidc',
    displayName: 'OIDC',
    kind: 'oidc',
    beginLogin: () => Promise.resolve({ redirectUrl: 'http://idp.invalid', pendingState: '{}' }),
    handleCallback: () => Promise.resolve(success),
    revalidateSession: () => Promise.resolve({ outcome: 'ok' }),
    logoutUrl: () => null,
  };

  before(async () => {
    const registry = new ProviderRegistry();
    registry.replaceActive([oidc]);
    const userStore = {
      findByProviderUserId: (provider: string, sub: string) => users.findByProviderUserId(provider, sub),
      upsertOidcIdentity: async (input: { provider: string; providerUserId: string; email: string }) =>
        (await users.findByProviderUserId(input.provider, input.providerUserId)) ??
        users.create({ email: input.email, provider: input.provider, providerUserId: input.providerUserId }),
      markLoginNow: () => Promise.resolve(),
    } as unknown as UserStore;
    const app = express();
    app.use(cookieParser());
    app.use(
      '/api/v1/auth',
      createAuthRouter({
        registry,
        userStore,
        signingKey: KEY,
        whitelist: new EmailWhitelist(IDP_EMAIL),
        publicBaseUrl: 'http://localhost',
        defaultReturnPath: '/',
        setupAllowed: false,
        chats: { retireChatsOf: (sub) => current.chats.retireChatsOf(sub) },
      }),
    );
    server = await listenLoopback(app);
    base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  });

  after(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  beforeEach(async () => {
    memory = new InMemoryMemoryStore();
    store = new ChatSessionStore(memory);
    users = new Users();
    current.chats = accountChatsPort(() => store, memory);
    await store.save(chat('left-over', { ownerUserId: SUB }));
    await store.save(chat('other', { ownerUserId: ADMIN }));
  });

  const signInViaIdp = () =>
    fetch(`${base}/api/v1/auth/login/oidc/cb?code=c&state=s`, {
      headers: { cookie: `harness_auth_pkce_oidc=${Buffer.from('{}').toString('base64url')}` },
      redirect: 'manual',
    });

  it('hides the chats before the account exists, and leaves another owner’s chats alone', async () => {
    const res = await signInViaIdp();
    assert.equal(res.status, 302);
    assert.equal(users.rows.length, 1);
    assert.notEqual((await store.get('left-over'))?.ownerDeletedAt, undefined);
    assert.equal((await store.get('other'))?.ownerDeletedAt, undefined);
  });

  it('hides nothing when the account already exists', async () => {
    await users.create({ email: IDP_EMAIL, provider: 'oidc', providerUserId: SUB });
    let calls = 0;
    current.chats = {
      retireChatsOf: () => {
        calls += 1;
        return Promise.resolve(0);
      },
    };
    assert.equal((await signInViaIdp()).status, 302);
    assert.equal(calls, 0);
    assert.equal((await store.get('left-over'))?.ownerDeletedAt, undefined, 'the existing account keeps its chats');
  });

  it('creates no account and mints no session when the hide fails, and the retry succeeds', async () => {
    current.chats = { retireChatsOf: () => Promise.reject(new Error('storage down')) };
    const refused = await signInViaIdp();
    assert.equal(refused.status, 500);
    assert.equal(await refused.text(), 'auth.sign_in_chats_not_hidden');
    assert.ok(!(refused.headers.get('set-cookie') ?? '').includes(`${SESSION_COOKIE}=`));
    assert.equal(users.rows.length, 0);

    current.chats = accountChatsPort(() => store, memory);
    assert.equal((await signInViaIdp()).status, 302);
    assert.notEqual((await store.get('left-over'))?.ownerDeletedAt, undefined);
  });
});
