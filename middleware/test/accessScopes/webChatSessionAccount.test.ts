/**
 * ADR 0424 §4/§5 — a web chat turn's reader is its account: the `users.id`
 * the session was minted for (claim `uid`), never the User-Cluster id
 * (`idaria_user_id`) the turn carries as its user id. An administrator account
 * holds every scope in its own web chat; without a stated account the reader
 * is no administrator.
 */

import { strict as assert } from 'node:assert';
import { after, before, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

import express from 'express';
import type { ChatTurnInput } from '@idaria/channel-sdk';
import { currentWebSessionAccount } from '@idaria/orchestrator';
import type { ChatAgent, ChatStreamEvent, ChatTurnResult } from '@idaria/orchestrator';

import { callAudienceForTurn } from '../../packages/harness-agent-runtime/src/turnCallAudience.js';
import { createAccessScopeResolver } from '../../src/accessScopes/accessScopeResolver.js';
import { InMemoryAccessScopeGrantStore } from '../../src/accessScopes/accessScopeGrantStore.js';
import { createToolAccessAuthority, type AccountRecord } from '../../src/accessScopes/toolAuthority.js';
import { listenLoopback } from '../_helpers/listenLoopback.js';
import { routeTurnFrom } from '../_helpers/webRouteTurn.js';
import { runAsWebSessionAccount, runGeneratorAsWebSessionAccount } from '../_helpers/kernelBootHandles.js';
import { createChatRouter } from '../_helpers/kernelBuiltFactories.js';
import { signIn } from '../_helpers/requestIdentity.js';

const PLUGIN = '@acme/hr';
/** `users.id` of the signed-in account. */
const ACCOUNT = '5e4d3c2b-1a09-48f7-a6e5-d4c3b2a19087';
/** The session's User-Cluster id: a uuid too, of another namespace. */
const CLUSTER = '9f8e7d6c-5b4a-4321-8fed-cba987654321';
const catalog = {
  get: (id: string) =>
    id === PLUGIN
      ? { plugin: { permissions_summary: { access_scopes: [{ id: 'hr.absences', label: { en: 'A' }, reason: { en: 'r' } }] } } }
      : undefined,
};
const SESSION = { accountId: ACCOUNT, clusterId: CLUSTER };
const webInput = {
  userMessage: 'q',
  userId: CLUSTER,
  origin: { channelType: 'http', scope: { kind: 'personal', userId: CLUSTER }, conversationType: 'direct' },
} as unknown as ChatTurnInput;

function authority(accounts: Record<string, AccountRecord>) {
  const store = new InMemoryAccessScopeGrantStore();
  const resolver = createAccessScopeResolver({ catalog: () => catalog, store, log: () => undefined });
  return createToolAccessAuthority({
    resolver,
    identity: {
      entraSignInTenant: () => undefined,
      findEntraAccount: async () => null,
      isAllowListed: () => true,
      log: () => undefined,
    },
    // Keyed by `users.id`, as the kernel's user store is.
    findAccount: async (id) => accounts[id] ?? null,
    audit: () => undefined,
    log: () => undefined,
  });
}

async function readersOf(audience: ReturnType<typeof callAudienceForTurn>) {
  assert.equal(audience.kind, 'readers');
  return audience.kind === 'readers' ? ((await audience.readers()) ?? []) : [];
}

void describe('ADR 0424 §4 — the web chat reader is the session account', () => {
  const admin: AccountRecord = { id: ACCOUNT, email: 'admin@example.com', provider: 'local', status: 'active' };

  void it('an administrator account holds an unbound scope in its own web chat, though the cluster id differs', async () => {
    const audience = callAudienceForTurn({
      input: webInput,
      accountUserId: CLUSTER,
      sessionAccount: SESSION,
      routedPrincipal: 'user:admin@example.com',
    });
    const readers = await readersOf(audience);
    assert.deepEqual(readers, [{ accountUserId: ACCOUNT, principal: 'user:admin@example.com' }]);
    const answer = await authority({ [ACCOUNT]: admin }).forReaders(PLUGIN, 'hr.absences', readers);
    assert.equal(answer.outcome, 'held');
  });

  void it('takes the account only for the turn of the same cluster id', async () => {
    const other = { accountId: ACCOUNT, clusterId: '0f0e0d0c-0b0a-4908-8706-050403020100' };
    const readers = await readersOf(
      callAudienceForTurn({ input: webInput, accountUserId: CLUSTER, sessionAccount: other, routedPrincipal: 'user:x@example.com' }),
    );
    assert.deepEqual(readers, [{ principal: 'user:x@example.com' }]);
  });

  void it('without a stated session account the reader is no administrator (fail closed)', async () => {
    const audience = callAudienceForTurn({ input: webInput, accountUserId: CLUSTER, routedPrincipal: 'user:admin@example.com' });
    const readers = await readersOf(audience);
    assert.deepEqual(readers, [{ principal: 'user:admin@example.com' }]);
    // Even an account row under the cluster id would not be asked for.
    const answer = await authority({ [ACCOUNT]: admin, [CLUSTER]: { ...admin, id: CLUSTER } }).forReaders(PLUGIN, 'hr.absences', readers);
    assert.equal(answer.outcome, 'refused');
  });

  void it('a disabled session account holds nothing', async () => {
    const readers = await readersOf(callAudienceForTurn({ input: webInput, accountUserId: CLUSTER, sessionAccount: SESSION }));
    const answer = await authority({ [ACCOUNT]: { ...admin, status: 'disabled' } }).forReaders(PLUGIN, 'hr.absences', readers);
    assert.equal(answer.outcome, 'refused');
  });

  void it('the stated account does not leak into a nested scope that states none', () => {
    runAsWebSessionAccount(SESSION, () => {
      assert.deepEqual(currentWebSessionAccount(), SESSION);
      runAsWebSessionAccount(undefined, () => assert.equal(currentWebSessionAccount(), undefined));
    });
    assert.equal(currentWebSessionAccount(), undefined);
  });

  void it('a stream keeps the account on every step', async () => {
    const seen: unknown[] = [];
    async function* steps() {
      seen.push(currentWebSessionAccount());
      await new Promise((resolve) => setTimeout(resolve, 0));
      yield 1;
      seen.push(currentWebSessionAccount());
      yield 2;
    }
    for await (const _ of runGeneratorAsWebSessionAccount(SESSION, steps)) void _;
    assert.deepEqual(seen, [SESSION, SESSION]);
  });
});

void describe('ADR 0424 §4 — the chat routes state the session account', () => {
  let server: Server;
  let base: string;
  let session: Record<string, unknown> | undefined;
  const seen: unknown[] = [];
  const agent = {
    chat: async (_input: ChatTurnInput): Promise<ChatTurnResult> => {
      seen.push(currentWebSessionAccount());
      return { kind: 'message', text: 'ok' } as unknown as ChatTurnResult;
    },
    chatStream: async function* (): AsyncGenerator<ChatStreamEvent> {
      seen.push(currentWebSessionAccount());
      yield { type: 'text_delta', text: 'ok' } as unknown as ChatStreamEvent;
    },
  } as unknown as ChatAgent;

  before(async () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      signIn(req, session);
      next();
    });
    app.use('/api', createChatRouter({ routeTurn: routeTurnFrom(() => agent, () => 'general') }));
    server = await listenLoopback(app);
    base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/api`;
  });

  after(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  const post = async (route: string) => {
    const res = await fetch(`${base}${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'hi' }),
    });
    await res.text();
    return res.status;
  };

  for (const route of ['/chat', '/chat/stream'] as const) {
    void it(`${route}: the turn runs for the session's users.id, not its cluster id`, async () => {
      seen.length = 0;
      session = { sub: 'admin@example.com', uid: ACCOUNT, idaria_user_id: CLUSTER };
      assert.equal(await post(route), 200);
      assert.deepEqual(seen, [SESSION]);
    });

    void it(`${route}: a session without a uid states no account`, async () => {
      seen.length = 0;
      session = { sub: 'admin@example.com', idaria_user_id: CLUSTER };
      assert.equal(await post(route), 200);
      assert.deepEqual(seen, [undefined]);
    });

    void it(`${route}: a session without a cluster id states no account`, async () => {
      seen.length = 0;
      session = { sub: 'admin@example.com', uid: ACCOUNT };
      assert.equal(await post(route), 200);
      assert.deepEqual(seen, [undefined]);
    });

    void it(`${route}: a uid that is no uuid states no account`, async () => {
      seen.length = 0;
      session = { sub: 'admin@example.com', uid: 'admin@example.com', idaria_user_id: CLUSTER };
      assert.equal(await post(route), 200);
      assert.deepEqual(seen, [undefined]);
    });
  }
});
