/**
 * #2383 / ADR-0394 — a `personal` credential is used through the broker under
 * the grant its owner approved for one person through one agent.
 *
 * End to end against the in-memory stores: `credential_ask` → the owner's
 * approval → `credential_request` reaches the declared service. Then every
 * way it must stay refused: no approval, a denial, a revoked or expired
 * grant, another agent, another person, a credential without its owner's
 * declaration, a grant its owner did not give.
 */
import { strict as assert } from 'node:assert';
import { beforeEach, describe, it } from 'node:test';

import {
  InMemoryCredentialStore,
  makePrincipal,
  type CredentialGrant,
  type CredentialStore,
  type EncryptedSecretMaterial,
  type NewCredentialInput,
  type Principal,
} from '@idaria/channel-sdk';
import { turnContext, type TurnContextValue } from '@idaria/orchestrator';

import { inKernelAgentTurn } from './_helpers/kernelAgentTurn.js';

import { InMemoryCredentialAskStore } from '../src/credentials/asks.js';
import {
  AgentCredentialGrantSnapshot,
  InMemoryAgentCredentialGrantStore,
  InMemoryCredentialAskDeliveryStore,
} from '../src/credentials/agentCredentialGrants.js';
import { BrokerDenialError, CredentialBroker, type BrokerAuditEvent, type BrokerFetch } from '../src/credentials/broker.js';
import { egressIneligibility, isGrantedByOwner } from '../src/credentials/brokerEligibility.js';
import type { BrokerDenialReason } from '../src/credentials/brokerMetrics.js';
import {
  createCredentialAskHandler,
  createCredentialRequestHandler,
  type CredentialBrokerToolDeps,
} from '../src/credentials/credentialBrokerTools.js';

const seal = (plaintext: string): EncryptedSecretMaterial => ({
  iv: 'iv',
  tag: 'tag',
  ciphertext: Buffer.from(plaintext, 'utf8').toString('base64'),
});
const unseal = (m: EncryptedSecretMaterial): string => Buffer.from(m.ciphertext, 'base64').toString('utf8');

const OTTO_ID = 'acct-otto';
const ANNA_ID = 'acct-anna';
const BEA_ID = 'acct-bea';
const OTTO = makePrincipal('user', OTTO_ID) as Principal;
const ANNA = makePrincipal('user', ANNA_ID) as Principal;
const CLARA = { id: '00000000-0000-4000-8000-0000000000a1', slug: 'clara', name: 'Clara' };
const BEN = { id: '00000000-0000-4000-8000-0000000000b2', slug: 'ben', name: 'Ben' };
const AGENTS = [CLARA, BEN];
const SECRET = 'otto-personal-token-123';
const DECLARATION = { host: 'api.example.com', injectionScheme: 'bearer' as const, allowedMethods: ['GET'], pathPrefixes: ['/v1'] };
const T0 = new Date('2026-12-07T10:00:00Z');

interface FetchCall {
  readonly url: string;
  readonly authorization: string | undefined;
}

interface Harness {
  readonly deps: CredentialBrokerToolDeps;
  readonly credentials: InMemoryCredentialStore;
  readonly asks: InMemoryCredentialAskStore;
  readonly agentGrants: InMemoryAgentCredentialGrantStore;
  readonly broker: CredentialBroker;
  readonly notified: string[];
  readonly calls: FetchCall[];
  readonly audit: BrokerAuditEvent[];
  /** The one clock of the tools and the broker. */
  now: Date;
}

function harness(): Harness {
  const credentials = new InMemoryCredentialStore(seal, unseal);
  const asks = new InMemoryCredentialAskStore(credentials);
  const agentGrants = new InMemoryAgentCredentialGrantStore();
  const notified: string[] = [];
  const calls: FetchCall[] = [];
  const fetchImpl: BrokerFetch = async (url, init) => {
    calls.push({ url, authorization: init.headers['authorization'] ?? init.headers['Authorization'] });
    return { status: 200, headers: [['content-type', 'application/json']], text: async () => `{"ok":true,"echo":"${SECRET}"}` };
  };
  const audit: BrokerAuditEvent[] = [];
  const h = { credentials, asks, agentGrants, notified, calls, audit, now: T0 } as Harness;
  const broker = new CredentialBroker({ store: credentials, unseal, fetchImpl, now: () => h.now, onAudit: (e) => audit.push(e) });
  const deps: CredentialBrokerToolDeps = {
    broker,
    credentials,
    grants: agentGrants,
    snapshot: new AgentCredentialGrantSnapshot(agentGrants),
    asks,
    deliveries: new InMemoryCredentialAskDeliveryStore(),
    notices: {
      notifyOwner: async (ask) => {
        notified.push(ask.id);
        return true;
      },
    },
    agentBySlug: (slug) => AGENTS.find((a) => a.slug === slug),
    currentConversation: () => ({ channel: 'telegram', conversationRef: { chatId: '42' } }),
    now: () => h.now,
  };
  return Object.assign(h, { deps, broker });
}

/** Otto's token, stored by Otto with the service it is for, attached to both agents by an administrator. */
async function ottosToken(h: Harness, overrides: Partial<NewCredentialInput> = {}): Promise<string> {
  const cred = await h.credentials.createCredential({
    name: 'otto-token',
    kind: 'personal',
    owner: OTTO,
    secret: SECRET,
    createdBy: OTTO_ID,
    broker: DECLARATION,
    ...overrides,
  });
  for (const agent of AGENTS) await h.agentGrants.put(agent.id, cred.id, 'op');
  return cred.id;
}

interface Turn {
  readonly agent?: { readonly slug: string };
  readonly account?: string;
}

function inTurn<T>(fn: () => Promise<T>, turn: Turn = {}): Promise<T> {
  return inKernelAgentTurn(
    {
      turnId: 't1',
      turnDate: '2026-12-07',
      agentSlug: (turn.agent ?? CLARA).slug,
      accountUserId: turn.account ?? ANNA_ID,
    } as TurnContextValue,
    fn,
  );
}

const REQUEST = { credential: 'otto-token', host: 'api.example.com', method: 'GET', path: '/v1/calendar' };

const request = (h: Harness, turn?: Turn, input: Record<string, unknown> = REQUEST): Promise<string> =>
  inTurn(() => createCredentialRequestHandler(h.deps)(input), turn);

async function ask(h: Harness, turn?: Turn, input: Record<string, unknown> = {}): Promise<string> {
  const out = await inTurn(
    () => createCredentialAskHandler(h.deps)({ credential: 'otto-token', purpose: 'read the calendar', ...input }),
    turn,
  );
  const parsed = JSON.parse(out) as { status: string; askId: string };
  assert.equal(parsed.status, 'pending');
  return parsed.askId;
}

function assertDenied(out: string, reason: BrokerDenialReason): void {
  assert.equal(out.startsWith(`Error: (denied:${reason})`), true, out);
}

describe('#2383 · ask → approval → credential_request', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  it('delivers once the owner approved, with the secret stamped by the kernel and scrubbed from the answer', async () => {
    await ottosToken(h);
    assertDenied(await request(h), 'no-active-grant');
    assert.equal(h.calls.length, 0, 'nothing is sent before the owner decided');

    const askId = await ask(h);
    assert.deepEqual(h.notified, [askId]);
    assertDenied(await request(h), 'no-active-grant');

    const approved = await h.asks.approve(askId, OTTO_ID, h.now);
    assert.equal(approved?.agentId, CLARA.id);

    const out = JSON.parse(await request(h)) as Record<string, unknown>;
    assert.equal(out['status'], 200);
    assert.deepEqual(h.calls, [{ url: 'https://api.example.com/v1/calendar', authorization: `Bearer ${SECRET}` }]);
    assert.equal(String(out['body']).includes(SECRET), false, 'the secret never reaches the model');

    // The audit ties the use to the approval: the agent the binding was
    // compared with and the grant that permitted it.
    const allowed = h.audit.filter((e) => e.kind === 'allow');
    assert.equal(allowed.length, 1);
    assert.equal(allowed[0]?.agentId, CLARA.id);
    assert.equal(allowed[0]?.grantId, approved?.grantId);

    // The default ask is for one use.
    assertDenied(await request(h), 'no-active-grant');
    assert.equal(h.calls.length, 1);
  });

  it('a new approval replaces the earlier one: revoking the grant leaves none behind', async () => {
    const credentialId = await ottosToken(h);
    const first = await h.asks.approve(await ask(h, undefined, { mode: 'standing' }), OTTO_ID, h.now);
    const second = await h.asks.approve(await ask(h, undefined, { mode: 'standing' }), OTTO_ID, h.now);
    assert.notEqual(second?.grantId, first?.grantId);
    const active = (await h.credentials.listGrantsForCredential(credentialId)).filter((g) => !g.revokedAt);
    assert.deepEqual(active.map((g) => g.id), [second!.grantId]);
    assert.equal((JSON.parse(await request(h)) as { status: number }).status, 200);

    await h.credentials.revokeGrant(second!.grantId!, OTTO_ID);
    assertDenied(await request(h), 'no-active-grant');
    assert.equal(h.calls.length, 1);
  });

  it('an approval for one agent leaves the grant of another agent alone', async () => {
    await ottosToken(h);
    await h.asks.approve(await ask(h, { agent: CLARA }, { mode: 'standing' }), OTTO_ID, h.now);
    await h.asks.approve(await ask(h, { agent: BEN }, { mode: 'standing' }), OTTO_ID, h.now);
    assert.equal((JSON.parse(await request(h, { agent: CLARA })) as { status: number }).status, 200);
    assert.equal((JSON.parse(await request(h, { agent: BEN })) as { status: number }).status, 200);
  });

  it('a one-time grant revoked after it was read is not used: the consume is the last gate', async () => {
    const credentialId = await ottosToken(h);
    const approved = await h.asks.approve(await ask(h), OTTO_ID, h.now);
    // The owner's revocation lands between the broker's grant read and its consume.
    const racing: CredentialStore = Object.create(h.credentials, {
      activeGrant: {
        value: async (...args: Parameters<CredentialStore['activeGrant']>): Promise<CredentialGrant | undefined> => {
          const grant = await h.credentials.activeGrant(...args);
          await h.credentials.revokeGrant(approved!.grantId!, OTTO_ID);
          return grant;
        },
      },
    }) as CredentialStore;
    const broker = new CredentialBroker({ store: racing, unseal, fetchImpl: async () => assert.fail('must not be sent'), now: () => h.now });
    await assert.rejects(
      () => broker.request(credentialId, ANNA, { host: 'api.example.com', method: 'GET', path: '/v1/x' }, { agentId: CLARA.id }),
      (err: unknown) => err instanceof BrokerDenialError && err.reason === 'grant-consumed-concurrently',
    );
  });

  it('a standing approval serves repeated requests until it is revoked', async () => {
    const credentialId = await ottosToken(h);
    const askId = await ask(h, undefined, { mode: 'standing' });
    const approved = await h.asks.approve(askId, OTTO_ID, h.now);
    assert.equal((JSON.parse(await request(h)) as { status: number }).status, 200);
    assert.equal((JSON.parse(await request(h)) as { status: number }).status, 200);

    assert.equal(await h.credentials.revokeGrant(approved!.grantId!, OTTO_ID), true);
    assertDenied(await request(h), 'no-active-grant');
    assert.equal(h.calls.length, 2);
    assert.equal((await h.credentials.listGrantsForCredential(credentialId)).length, 1);
  });

  it('stays refused after a denial', async () => {
    await ottosToken(h);
    const askId = await ask(h);
    assert.equal((await h.asks.deny(askId, OTTO_ID, h.now))?.status, 'denied');
    assertDenied(await request(h), 'no-active-grant');
    assert.equal(h.calls.length, 0);
  });

  it('ends with the validity the owner approved', async () => {
    await ottosToken(h);
    const askId = await ask(h, undefined, { mode: 'standing', valid_minutes: 10 });
    await h.asks.approve(askId, OTTO_ID, h.now);
    h.now = new Date(T0.getTime() + 9 * 60_000);
    assert.equal((JSON.parse(await request(h)) as { status: number }).status, 200);
    h.now = new Date(T0.getTime() + 10 * 60_000);
    assertDenied(await request(h), 'no-active-grant');
    assert.equal(h.calls.length, 1);
  });

  it('stops when the credential is revoked or the administrator detaches it from the agent', async () => {
    const credentialId = await ottosToken(h);
    const askId = await ask(h, undefined, { mode: 'standing' });
    await h.asks.approve(askId, OTTO_ID, h.now);

    await h.agentGrants.remove(CLARA.id, credentialId);
    assert.match(await request(h), /^Error: \(not_granted\)/);
    await h.agentGrants.put(CLARA.id, credentialId, 'op');
    assert.equal((JSON.parse(await request(h)) as { status: number }).status, 200);

    await h.credentials.revokeCredential(credentialId, OTTO_ID);
    assert.match(await request(h), /^Error: \(not_granted\)/);
    await assert.rejects(
      () => h.broker.request(credentialId, ANNA, { host: 'api.example.com', method: 'GET', path: '/v1/x' }, { agentId: CLARA.id }),
      (err: unknown) => err instanceof BrokerDenialError && err.reason === 'credential-revoked',
    );
    assert.equal(h.calls.length, 1);
  });

  it('keeps host, method and path of the declaration, and a refused request does not use up the approval', async () => {
    await ottosToken(h);
    const askId = await ask(h);
    await h.asks.approve(askId, OTTO_ID, h.now);
    assertDenied(await request(h, undefined, { ...REQUEST, host: 'elsewhere.example.net' }), 'host-not-allowed');
    assertDenied(await request(h, undefined, { ...REQUEST, method: 'POST', body: '{}' }), 'method-not-allowed');
    assertDenied(await request(h, undefined, { ...REQUEST, path: '/v2/calendar' }), 'path-not-allowed');
    assert.equal(h.calls.length, 0);
    assert.equal((JSON.parse(await request(h)) as { status: number }).status, 200);
  });
});

describe('ADR-0394 · the approval holds for one person through one agent', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  it('another agent the administrator attached the credential to cannot use it', async () => {
    await ottosToken(h);
    const askId = await ask(h, { agent: CLARA }, { mode: 'standing' });
    await h.asks.approve(askId, OTTO_ID, h.now);

    assertDenied(await request(h, { agent: BEN }), 'no-active-grant');
    assert.equal(h.calls.length, 0);
    assert.equal((JSON.parse(await request(h, { agent: CLARA })) as { status: number }).status, 200);
  });

  it('an ask through another agent is its own question to the owner', async () => {
    await ottosToken(h);
    const viaClara = await ask(h, { agent: CLARA });
    assert.equal(await ask(h, { agent: CLARA }), viaClara, 'one open ask per person, credential and agent');
    const viaBen = await ask(h, { agent: BEN });
    assert.notEqual(viaBen, viaClara);
    assert.deepEqual(h.notified, [viaClara, viaBen]);

    await h.asks.approve(viaBen, OTTO_ID, h.now);
    assertDenied(await request(h, { agent: CLARA }), 'no-active-grant');
    assert.equal((JSON.parse(await request(h, { agent: BEN })) as { status: number }).status, 200);
  });

  it('another person cannot use it through the same agent', async () => {
    await ottosToken(h);
    const askId = await ask(h, { account: ANNA_ID }, { mode: 'standing' });
    await h.asks.approve(askId, OTTO_ID, h.now);
    assertDenied(await request(h, { account: BEA_ID }), 'no-active-grant');
    assert.equal(h.calls.length, 0);
  });

  it('the agent comes from the turn: an input field cannot name another', async () => {
    await ottosToken(h);
    const askId = await ask(h, { agent: CLARA }, { mode: 'standing' });
    await h.asks.approve(askId, OTTO_ID, h.now);
    for (const field of ['agent', 'agentId', 'agent_id']) {
      const out = await request(h, { agent: BEN }, { ...REQUEST, [field]: CLARA.id });
      assert.match(out, /^Error: \(identity_from_turn\)/, field);
      const asked = await inTurn(
        () => createCredentialAskHandler(h.deps)({ credential: 'otto-token', purpose: 'x', [field]: CLARA.id }),
        { agent: BEN },
      );
      assert.match(asked, /^Error: \(identity_from_turn\)/, field);
    }
    assert.equal(h.calls.length, 0);
    assert.deepEqual(h.notified, [askId], 'no ask was filed in another agent\'s name');
  });

  it('a grant bound to no agent never serves a personal credential, and a call naming no agent gets none', async () => {
    const credentialId = await ottosToken(h);
    // What an approval recorded before the binding existed.
    await h.credentials.createGrant({ credentialId, principal: ANNA, mode: 'standing', purpose: 'p', grantedBy: OTTO_ID });
    assertDenied(await request(h), 'no-active-grant');
    for (const caller of [undefined, {}, { agentId: '' }, { agentId: '   ' }]) {
      await assert.rejects(
        () => h.broker.request(credentialId, ANNA, { host: 'api.example.com', method: 'GET', path: '/v1/x' }, caller),
        (err: unknown) => err instanceof BrokerDenialError && err.reason === 'no-active-grant',
      );
    }
    assert.equal(h.calls.length, 0);
  });

  it('the broker compares the binding itself: a store that ignores it cannot widen a grant', async () => {
    const credentialId = await ottosToken(h);
    const bound = await h.credentials.createGrant({
      credentialId,
      principal: ANNA,
      mode: 'standing',
      purpose: 'p',
      grantedBy: OTTO_ID,
      agentId: CLARA.id,
    });
    const careless: CredentialStore = Object.create(h.credentials, {
      activeGrant: { value: async (): Promise<CredentialGrant> => bound },
    }) as CredentialStore;
    const broker = new CredentialBroker({ store: careless, unseal, fetchImpl: async () => assert.fail('must not be sent'), now: () => h.now });
    const descriptor = { host: 'api.example.com', method: 'GET', path: '/v1/x' };
    await assert.rejects(
      () => broker.request(credentialId, ANNA, descriptor, { agentId: BEN.id }),
      (err: unknown) => err instanceof BrokerDenialError && err.reason === 'no-active-grant',
    );
  });

  it('a service credential is unchanged: its grant is bound to no agent, and a bound one is not taken for it', async () => {
    const service = await h.credentials.createCredential({ name: 'github', kind: 'service', secret: SECRET, createdBy: 'op', broker: DECLARATION });
    await h.agentGrants.put(CLARA.id, service.id, 'op');
    await h.credentials.createGrant({ credentialId: service.id, principal: ANNA, mode: 'standing', purpose: 'p', grantedBy: 'op', agentId: CLARA.id });
    assertDenied(await request(h, undefined, { ...REQUEST, credential: 'github' }), 'no-active-grant');
    await h.credentials.createGrant({ credentialId: service.id, principal: ANNA, mode: 'standing', purpose: 'p', grantedBy: 'op' });
    assert.equal((JSON.parse(await request(h, undefined, { ...REQUEST, credential: 'github' })) as { status: number }).status, 200);
  });
});

describe('ADR-0394 · the declaration and the grant are the owner\'s', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  it('without a declaration the owner is not asked and a request is refused with the reason', async () => {
    await ottosToken(h, { broker: undefined });
    const out = await inTurn(() => createCredentialAskHandler(h.deps)({ credential: 'otto-token', purpose: 'x' }));
    assert.match(out, /^Error: \(ask_rejected:no_egress_declaration\)/);
    assert.deepEqual(h.notified, []);
    assert.deepEqual(await h.asks.listForRequester(ANNA), []);
    assertDenied(await request(h), 'no-egress-declaration');
  });

  it('a declaration somebody else set is not used, even under a grant the owner gave', async () => {
    const credentialId = await ottosToken(h, { createdBy: 'op' });
    const out = await inTurn(() => createCredentialAskHandler(h.deps)({ credential: 'otto-token', purpose: 'x' }));
    assert.match(out, /^Error: \(ask_rejected:declaration_not_by_owner\)/);
    assert.deepEqual(h.notified, []);
    await h.credentials.createGrant({ credentialId, principal: ANNA, mode: 'standing', purpose: 'p', grantedBy: OTTO_ID, agentId: CLARA.id });
    assertDenied(await request(h), 'declaration-not-by-owner');
    assert.equal(h.calls.length, 0);
  });

  it('a grant the owner did not give is not honoured', async () => {
    const credentialId = await ottosToken(h);
    await h.credentials.createGrant({ credentialId, principal: ANNA, mode: 'standing', purpose: 'p', grantedBy: 'op', agentId: CLARA.id });
    assertDenied(await request(h), 'grant-not-by-owner');
    assert.equal(h.calls.length, 0);
  });

  it('an approval that came too late for the credential records no grant', async () => {
    const credentialId = await ottosToken(h);
    const askId = await ask(h);
    await h.credentials.revokeCredential(credentialId, OTTO_ID);
    assert.equal(await h.asks.approve(askId, OTTO_ID, h.now), undefined);
    assert.equal((await h.asks.getAsk(askId))?.status, 'expired');
    assert.deepEqual(await h.credentials.listGrantsForCredential(credentialId), []);
  });

  it('a kind the broker does not know is treated like a personal credential, never like a service one', async () => {
    const odd = await h.credentials.createCredential({
      name: 'odd',
      kind: 'Personal' as never,
      owner: OTTO,
      secret: SECRET,
      createdBy: OTTO_ID,
      broker: DECLARATION,
    });
    // What would serve a service credential: a grant bound to no agent, given by an administrator.
    await h.credentials.createGrant({ credentialId: odd.id, principal: ANNA, mode: 'standing', purpose: 'p', grantedBy: 'op' });
    await assert.rejects(
      () => h.broker.request(odd.id, ANNA, { host: 'api.example.com', method: 'GET', path: '/v1/x' }, { agentId: CLARA.id }),
      (err: unknown) => err instanceof BrokerDenialError && err.reason === 'no-active-grant',
    );
    assert.equal(h.calls.length, 0);
  });

  it('eligibility reads stored facts only', () => {
    const declared = { kind: 'personal' as const, owner: OTTO, createdBy: ` ${OTTO_ID.toUpperCase()} `, broker: { host: 'api.example.com' } };
    assert.equal(egressIneligibility(declared), undefined);
    assert.equal(egressIneligibility({ ...declared, broker: undefined }), 'no-egress-declaration');
    assert.equal(egressIneligibility({ ...declared, createdBy: 'op' }), 'declaration-not-by-owner');
    assert.equal(egressIneligibility({ ...declared, createdBy: '' }), 'declaration-not-by-owner');
    assert.equal(egressIneligibility({ ...declared, owner: undefined }), 'declaration-not-by-owner');
    assert.equal(
      egressIneligibility({ ...declared, owner: makePrincipal('group', OTTO_ID) as Principal }),
      'declaration-not-by-owner',
      'a group owns nothing a session could decide about',
    );
    assert.equal(egressIneligibility({ kind: 'service', createdBy: 'op', broker: { host: 'api.example.com' } }), undefined);
    // A kind this code does not know gets the owner rules, never the administrative ones.
    assert.equal(
      egressIneligibility({ kind: 'Personal' as never, owner: OTTO, createdBy: 'op', broker: { host: 'api.example.com' } }),
      'declaration-not-by-owner',
    );
    assert.equal(egressIneligibility({ kind: 'service', createdBy: 'op' }), 'no-egress-declaration');
    assert.equal(isGrantedByOwner({ owner: OTTO }, { grantedBy: 'Acct-Otto' }), true);
    assert.equal(isGrantedByOwner({ owner: OTTO }, { grantedBy: 'op' }), false);
    assert.equal(isGrantedByOwner({ owner: undefined }, { grantedBy: '' }), false);
  });
});
