/**
 * ADR 0424 §4/§8/§9/§10 — whom a turn's tool calls are for, the kernel's
 * answers about them, the scope label at an egress, and `ctx.accessScopes`.
 */

import { strict as assert } from 'node:assert';
import { afterEach, describe, it } from 'node:test';

import type { ChatTurnInput } from '@idaria/channel-sdk';
import { callAudienceForTurn } from '../../packages/harness-agent-runtime/src/turnCallAudience.js';
import {
  scopeEgressFor,
} from '../../packages/harness-agent-runtime/src/toolAccessScope.js';
import { unionLabels } from '../../packages/harness-agent-runtime/src/discretion/labels.js';
import type { ChatParticipant, ChatParticipantsProvider } from '../../packages/harness-agent-runtime/src/chatParticipants.js';
import { createToolAccessAuthority, type AccountRecord } from '../../src/accessScopes/toolAuthority.js';
import { createAccessScopeResolver } from '../../src/accessScopes/accessScopeResolver.js';
import { InMemoryAccessScopeGrantStore } from '../../src/accessScopes/accessScopeGrantStore.js';
import { accessScopesFacadeFor } from '../../src/accessScopes/facade.js';
import type { AuditEntryInput } from '../../src/auth/adminAuditLog.js';
import { setToolAccessAuthority as setPackageAuthority } from '../_helpers/kernelBootHandles.js';
import { runWithCallAudience, setToolAccessAuthority } from '../_helpers/kernelBootHandlesSrc.js';
import { setAccessScopeAnswers } from '../_helpers/kernelModuleHandles.js';

const PLUGIN = '@acme/hr';
const ACCOUNT = '5e4d3c2b-1a09-48f7-a6e5-d4c3b2a19087';
const TENANT = '7a1b2c3d-0000-4000-8000-000000000001';
const catalog = {
  get: (id: string) =>
    id === PLUGIN
      ? { plugin: { permissions_summary: { access_scopes: [{ id: 'hr.absences', label: { en: 'A' }, reason: { en: 'r' } }] } } }
      : undefined,
};

function roster(list: Partial<ChatParticipant>[], complete = true): ChatParticipantsProvider {
  const provider = (async () =>
    list.map((p) => ({ channelUserId: 'x', aadObjectId: null, displayName: 'x', email: null, userPrincipalName: null, ...p }))) as ChatParticipantsProvider;
  return Object.assign(provider, complete ? { completeRoster: true } : {});
}

void describe('ADR 0424 — whom a turn’s tool calls are for', () => {
  const teamsGroup = {
    userMessage: 'q',
    userId: '1F0E2D3C-4B5A-4968-8776-A5B4C3D2E1F0',
    origin: { channelType: 'teams', scope: { kind: 'channel', channelId: 'c' }, chatType: 'group', entraTenantId: TENANT },
  } as unknown as ChatTurnInput;

  void it('reads a complete roster at every call, with the activity tenant for Teams participants', async () => {
    const audience = callAudienceForTurn({
      input: teamsGroup,
      routedPrincipal: 'user:erika.musterfrau@example.com',
      participants: roster([{ channelUserId: '29:a', aadObjectId: '1F0E2D3C-4B5A-4968-8776-A5B4C3D2E1F0' }, { channelUserId: '29:b', aadObjectId: '2a1b0c9d-8e7f-4a6b-9c5d-4e3f2a1b0c9d', email: 'max@example.com' }, { channelUserId: '29:c', aadObjectId: 'not-a-guid', email: 'eva@example.com' }, { kind: 'agent' }]),
    });
    assert.equal(audience.kind, 'readers');
    if (audience.kind !== 'readers') return;
    assert.deepEqual(await audience.readers(), [
      { principal: 'user:erika.musterfrau@example.com', entraObjectId: '1f0e2d3c-4b5a-4968-8776-a5b4c3d2e1f0', entraTenantId: TENANT },
      { principal: 'user:max@example.com', entraObjectId: '2a1b0c9d-8e7f-4a6b-9c5d-4e3f2a1b0c9d', entraTenantId: TENANT },
      // An object id that is no GUID is no Entra identity: the person stays
      // a reader by principal only.
      { principal: 'user:eva@example.com' },
    ]);
  });

  void it('never treats a group chat as one reader, whatever scope it is filed under', async () => {
    const filedPersonal = {
      userMessage: 'q',
      userId: '1f0e2d3c-4b5a-4968-8776-a5b4c3d2e1f0',
      origin: { channelType: 'teams', scope: { kind: 'personal', userId: '1f0e2d3c-4b5a-4968-8776-a5b4c3d2e1f0' }, chatType: 'group', entraTenantId: TENANT },
    } as unknown as ChatTurnInput;
    const withoutRoster = callAudienceForTurn({ input: filedPersonal, routedPrincipal: 'user:erika.musterfrau@example.com' });
    assert.equal(withoutRoster.kind === 'readers' ? await withoutRoster.readers() : 'x', undefined);
    const direct = callAudienceForTurn({
      input: { ...filedPersonal, origin: { ...filedPersonal.origin!, chatType: 'direct' } } as ChatTurnInput,
      routedPrincipal: 'user:erika.musterfrau@example.com',
    });
    assert.deepEqual(direct.kind === 'readers' ? await direct.readers() : undefined, [
      { principal: 'user:erika.musterfrau@example.com', entraObjectId: '1f0e2d3c-4b5a-4968-8776-a5b4c3d2e1f0', entraTenantId: TENANT },
    ]);
  });

  void it('takes a Teams tenant only in its GUID form', async () => {
    const loose = callAudienceForTurn({
      input: {
        userMessage: 'q',
        userId: '1f0e2d3c-4b5a-4968-8776-a5b4c3d2e1f0',
        origin: { channelType: 'teams', scope: { kind: 'personal', userId: '1f0e2d3c-4b5a-4968-8776-a5b4c3d2e1f0' }, chatType: 'direct', entraTenantId: '------------------------------------' },
      } as unknown as ChatTurnInput,
    });
    assert.deepEqual(loose.kind === 'readers' ? await loose.readers() : undefined, [{ entraObjectId: '1f0e2d3c-4b5a-4968-8776-a5b4c3d2e1f0' }]);
  });

  void it('has no readers for a roster that does not promise to be complete', async () => {
    const audience = callAudienceForTurn({ input: teamsGroup, participants: roster([{ channelUserId: '29:a' }], false) });
    assert.equal(audience.kind === 'readers' ? await audience.readers() : 'x', undefined);
  });

  void it('names the web account, the 1:1 sender and an API key run', async () => {
    // The turn's user id is the session's User-Cluster id; the account is the
    // `users.id` the chat route stated (`sessionAccountId`).
    const web = callAudienceForTurn({
      input: { userMessage: 'q', userId: 'kg-1', origin: { channelType: 'http', scope: { kind: 'personal', userId: 'kg-1' } } } as unknown as ChatTurnInput,
      accountUserId: 'kg-1',
      sessionAccount: { accountId: ACCOUNT, clusterId: 'kg-1' },
      routedPrincipal: 'user:a@example.com',
    });
    assert.deepEqual(web.kind === 'readers' ? await web.readers() : undefined, [{ accountUserId: ACCOUNT, principal: 'user:a@example.com' }]);
    const api = callAudienceForTurn({
      input: { userMessage: 'q', userId: 'key:k1', origin: { channelType: 'api', scope: { kind: 'personal', userId: 'key:k1' } } } as unknown as ChatTurnInput,
    });
    assert.deepEqual(api, { kind: 'unattended', run: 'api_key', ref: 'k1', originator: { apiKeyId: 'k1' } });
    const stated = { kind: 'unattended' as const, run: 'schedule' as const, ref: 'r' };
    assert.equal(callAudienceForTurn({ input: teamsGroup, stated }), stated);
  });

  void it('ignores a tenant stated on a non-Teams origin', async () => {
    const slack = callAudienceForTurn({
      input: { userMessage: 'q', userId: 'U1', origin: { channelType: 'slack', scope: { kind: 'personal', userId: 'U1' }, entraTenantId: TENANT } } as unknown as ChatTurnInput,
      routedPrincipal: 'user:u@example.com',
    });
    assert.deepEqual(slack.kind === 'readers' ? await slack.readers() : undefined, [{ principal: 'user:u@example.com' }]);
  });
});

function kernel(opts: { accounts?: Record<string, AccountRecord>; owners?: Record<string, { userId?: string; email: string }>; rows?: AuditEntryInput[]; noAudit?: boolean; allow?: string[]; directory?: Record<string, string>; directoryFails?: boolean; accountsFail?: boolean } = {}) {
  const store = new InMemoryAccessScopeGrantStore();
  const resolver = createAccessScopeResolver({ catalog: () => catalog, store, log: () => undefined });
  const authority = createToolAccessAuthority({
    resolver,
    identity: {
      entraSignInTenant: () => TENANT,
      findEntraAccount: async (oid) => (oid === 'aad-admin' ? { id: ACCOUNT, email: 'admin@example.com', status: 'active' } : null),
      isAllowListed: (email) => (opts.allow ?? ['admin@example.com']).includes(email),
      ...(opts.directory
        ? {
            directoryHasSource: (tenant: string) => tenant === TENANT,
            findDirectoryPerson: async (_tenant: string, oid: string) => {
              if (opts.directoryFails) throw new Error('directory down');
              return opts.directory?.[oid] ? { mail: `${oid}@example.com`, upn: null, status: opts.directory[oid] } : null;
            },
          }
        : {}),
      log: () => undefined,
    },
    findAccount: async (id) => {
      if (opts.accountsFail) throw new Error('users down');
      return opts.accounts?.[id] ?? null;
    },
    apiKeyOwner: async (keyId) => opts.owners?.[keyId],
    audit: () => (opts.noAudit ? undefined : { record: async (r: AuditEntryInput) => void opts.rows?.push(r) }),
    log: () => undefined,
  });
  return { store, resolver, authority };
}

void describe('ADR 0424 — the kernel’s answers', () => {
  const admin: AccountRecord = { id: ACCOUNT, email: 'admin@example.com', provider: 'entra', status: 'active' };

  void it('holds for a bound reader and an administrator account, not for others', async () => {
    const { store, authority } = kernel({ accounts: { [ACCOUNT]: admin } });
    await store.bind(PLUGIN, 'hr.absences', 'user:erika.musterfrau@example.com', 'op');
    assert.equal((await authority.forReaders(PLUGIN, 'hr.absences', [{ principal: 'user:erika.musterfrau@example.com' }, { accountUserId: ACCOUNT }])).outcome, 'held');
    assert.equal((await authority.forReaders(PLUGIN, 'hr.absences', [{ principal: 'user:max@example.com' }])).outcome, 'refused');
  });

  void it('makes a Teams participant an administrator only with the verified activity tenant', async () => {
    const { authority } = kernel();
    assert.equal((await authority.forReaders(PLUGIN, 'hr.absences', [{ entraObjectId: 'aad-admin', entraTenantId: TENANT }])).outcome, 'held');
    assert.equal((await authority.forReaders(PLUGIN, 'hr.absences', [{ entraObjectId: 'aad-admin' }])).outcome, 'refused');
  });

  void it('names an API key’s owner by the account id the key records, never by address', async () => {
    const { authority } = kernel({
      accounts: { [ACCOUNT]: admin },
      owners: { k1: { userId: ACCOUNT, email: 'admin@example.com' }, k2: { email: 'admin@example.com' } },
    });
    assert.equal((await authority.forOriginator(PLUGIN, 'hr.absences', { apiKeyId: 'k1' })).outcome, 'held');
    assert.deepEqual(await authority.forOriginator(PLUGIN, 'hr.absences', { apiKeyId: 'k2' }), { outcome: 'refused', reason: 'no_originator' });
  });

  void it('does not carry a run for an originator whose account is disabled or off the allow-list', async () => {
    const off = kernel({ accounts: { [ACCOUNT]: { ...admin, status: 'disabled' } } });
    assert.equal((await off.authority.forOriginator(PLUGIN, 'hr.absences', { accountUserId: ACCOUNT })).outcome, 'refused');
    const unlisted = kernel({ accounts: { [ACCOUNT]: admin }, allow: [] });
    assert.equal((await unlisted.authority.forOriginator(PLUGIN, 'hr.absences', { accountUserId: ACCOUNT })).outcome, 'refused');
  });

  void it('applies the allow-list to an account of any provider but local (#2653)', async () => {
    const other = kernel({ accounts: { [ACCOUNT]: { ...admin, provider: 'oidc' } }, allow: [] });
    assert.equal((await other.authority.forOriginator(PLUGIN, 'hr.absences', { accountUserId: ACCOUNT })).outcome, 'refused');
    const listed = kernel({ accounts: { [ACCOUNT]: { ...admin, provider: 'oidc' } } });
    assert.equal((await listed.authority.forOriginator(PLUGIN, 'hr.absences', { accountUserId: ACCOUNT })).outcome, 'held');
    const local = kernel({ accounts: { [ACCOUNT]: { ...admin, provider: 'local' } }, allow: [] });
    assert.equal((await local.authority.forOriginator(PLUGIN, 'hr.absences', { accountUserId: ACCOUNT })).outcome, 'held');
  });

  void it('makes a local account an administrator for work it set up, not for its API key (#2852)', async () => {
    const local: AccountRecord = { ...admin, provider: 'local' };
    const { store, authority } = kernel({ accounts: { [ACCOUNT]: local }, owners: { k1: { userId: ACCOUNT, email: local.email } }, allow: [] });
    assert.deepEqual(await authority.forOriginator(PLUGIN, 'hr.absences', { accountUserId: ACCOUNT }), { outcome: 'held', via: 'administrator' });
    assert.equal((await authority.forOriginator(PLUGIN, 'hr.absences', { apiKeyId: 'k1' })).outcome, 'refused');
    // A binding of the key's owner still carries the key's run.
    await store.bind(PLUGIN, 'hr.absences', 'user:admin@example.com', 'op');
    assert.deepEqual(await authority.forOriginator(PLUGIN, 'hr.absences', { apiKeyId: 'k1' }), { outcome: 'held', via: 'binding' });
    // An Entra account's key keeps the administrator standing.
    const entra = kernel({ accounts: { [ACCOUNT]: admin }, owners: { k1: { userId: ACCOUNT, email: admin.email } } });
    assert.deepEqual(await entra.authority.forOriginator(PLUGIN, 'hr.absences', { apiKeyId: 'k1' }), { outcome: 'held', via: 'administrator' });
  });

  void it('lets no binding carry a run for an originator who no longer stands (§9)', async () => {
    const bound = 'user:erika.musterfrau@example.com';
    const erika: AccountRecord = { id: ACCOUNT, email: 'erika.musterfrau@example.com', provider: 'local', status: 'active' };
    const active = kernel({ accounts: { [ACCOUNT]: erika }, owners: { k1: { userId: ACCOUNT, email: erika.email } } });
    await active.store.bind(PLUGIN, 'hr.absences', bound, 'op');
    assert.equal((await active.authority.forOriginator(PLUGIN, 'hr.absences', { accountUserId: ACCOUNT, principal: bound })).outcome, 'held');
    assert.equal((await active.authority.forOriginator(PLUGIN, 'hr.absences', { apiKeyId: 'k1' })).outcome, 'held');

    const standings: Record<string, AccountRecord>[] = [{ [ACCOUNT]: { ...erika, status: 'disabled' } }, {}];
    for (const accounts of standings) {
      const gone = kernel({ accounts, owners: { k1: { userId: ACCOUNT, email: erika.email } } });
      await gone.store.bind(PLUGIN, 'hr.absences', bound, 'op');
      assert.deepEqual(await gone.authority.forOriginator(PLUGIN, 'hr.absences', { accountUserId: ACCOUNT, principal: bound }), {
        outcome: 'refused',
        reason: 'no_originator',
      });
      assert.deepEqual(await gone.authority.forOriginator(PLUGIN, 'hr.absences', { apiKeyId: 'k1' }), { outcome: 'refused', reason: 'no_originator' });
      assert.equal(await gone.authority.labelReachesOriginator(PLUGIN, 'hr.absences', { accountUserId: ACCOUNT, principal: bound }), false);
    }
  });

  void it('asks the directory again for a Teams originator, where the tenant has a source', async () => {
    const oid = '1f0e2d3c-4b5a-4968-8776-a5b4c3d2e1f0';
    const teamsOriginator = { principal: 'user:erika.musterfrau@example.com', entraObjectId: oid, entraTenantId: TENANT };
    for (const [status, outcome] of [['active', 'held'], ['deprovisioned', 'refused']] as const) {
      const k = kernel({ directory: { [oid]: status } });
      await k.store.bind(PLUGIN, 'hr.absences', teamsOriginator.principal, 'op');
      assert.equal((await k.authority.forOriginator(PLUGIN, 'hr.absences', teamsOriginator)).outcome, outcome, status);
    }
    const unlisted = kernel({ directory: {} });
    await unlisted.store.bind(PLUGIN, 'hr.absences', teamsOriginator.principal, 'op');
    assert.equal((await unlisted.authority.forOriginator(PLUGIN, 'hr.absences', teamsOriginator)).outcome, 'refused', 'gone from the directory');

    // Without the tenant the channel verified (today's Teams channel), the
    // instance's sign-in tenant is asked: an object id is unique across Entra.
    const { entraTenantId: _verified, ...withoutTenant } = teamsOriginator;
    for (const [status, outcome] of [['active', 'held'], ['deprovisioned', 'refused']] as const) {
      const k = kernel({ directory: { [oid]: status } });
      await k.store.bind(PLUGIN, 'hr.absences', teamsOriginator.principal, 'op');
      assert.equal((await k.authority.forOriginator(PLUGIN, 'hr.absences', withoutTenant)).outcome, outcome, `${status}, no tenant`);
      assert.equal(await k.authority.labelReachesOriginator(PLUGIN, 'hr.absences', withoutTenant), outcome === 'held');
    }
  });

  void it('names no originator when the directory or the account store cannot be asked', async () => {
    const oid = '1f0e2d3c-4b5a-4968-8776-a5b4c3d2e1f0';
    const down = kernel({ directory: { [oid]: 'active' }, directoryFails: true });
    await down.store.bind(PLUGIN, 'hr.absences', 'user:erika.musterfrau@example.com', 'op');
    assert.deepEqual(
      await down.authority.forOriginator(PLUGIN, 'hr.absences', { principal: 'user:erika.musterfrau@example.com', entraObjectId: oid }),
      { outcome: 'refused', reason: 'no_originator' },
    );
    const usersDown = kernel({ accountsFail: true, owners: { k1: { userId: ACCOUNT, email: 'erika.musterfrau@example.com' } } });
    await usersDown.store.bind(PLUGIN, 'hr.absences', 'user:erika.musterfrau@example.com', 'op');
    for (const originator of [{ accountUserId: ACCOUNT, principal: 'user:erika.musterfrau@example.com' }, { apiKeyId: 'k1' }]) {
      assert.deepEqual(await usersDown.authority.forOriginator(PLUGIN, 'hr.absences', originator), { outcome: 'refused', reason: 'no_originator' });
      assert.equal(await usersDown.authority.labelReachesOriginator(PLUGIN, 'hr.absences', originator), false);
    }
  });

  void it('writes unattended_use as the kernel, and throws without an audit store', async () => {
    const rows: AuditEntryInput[] = [];
    const use = { pluginId: PLUGIN, scopeId: 'hr.absences', run: 'schedule' as const, ref: 'r-1', originator: { accountUserId: ACCOUNT }, via: 'administrator' as const };
    await kernel({ rows }).authority.recordUnattendedUse(use);
    assert.deepEqual([rows[0]?.action, rows[0]?.actor.email], ['access_scope.unattended_use', 'system:access-scope']);
    await assert.rejects(kernel({ noAudit: true }).authority.recordUnattendedUse(use));
  });

  void it('lets an orphaned label reach administrators only', async () => {
    const { authority } = kernel({ accounts: { [ACCOUNT]: admin } });
    assert.equal(await authority.labelReachesReaders(PLUGIN, 'hr.removed', [{ accountUserId: ACCOUNT }]), true);
    assert.equal(await authority.labelReachesReaders(PLUGIN, 'hr.removed', [{ principal: 'user:erika.musterfrau@example.com' }]), false);
  });
});

afterEach(() => {
  setToolAccessAuthority(undefined);
  setAccessScopeAnswers(undefined);
});

void describe('ADR 0424 — the scope label at an egress, and ctx.accessScopes', () => {
  const labels = unionLabels([{ kind: 'access_scope', plugin: PLUGIN, scope: 'hr.absences' }]);

  void it('names the scopes the readers hold, passes an unattended run’s own destination, and holds nothing without a record', async () => {
    const { store, authority } = kernel();
    await store.bind(PLUGIN, 'hr.absences', 'group:none', 'op');
    setToolAccessAuthority(authority);
    assert.deepEqual(await scopeEgressFor(labels), { accessScopes: { held: new Set() } });
    await store.bind(PLUGIN, 'hr.absences', 'user:erika.musterfrau@example.com', 'op');
    const held = await runWithCallAudience({ kind: 'readers', readers: async () => [{ principal: 'user:erika.musterfrau@example.com' }] }, () =>
      scopeEgressFor(labels),
    );
    assert.deepEqual(held, { accessScopes: { held: new Set(['scope:@acme/hr:hr.absences']) } });
    const unattended = await runWithCallAudience({ kind: 'unattended', run: 'schedule', ref: 'r' }, () => scopeEgressFor(labels));
    assert.deepEqual(unattended, { accessScopes: { held: new Set() } }, 'no originator: the fixed destination gets nothing');
    assert.deepEqual(await scopeEgressFor(unionLabels([])), {});
  });

  void it('publishes exactly two members, and answers by the kernel’s records', async () => {
    const { resolver, authority } = kernel();
    assert.equal(accessScopesFacadeFor(PLUGIN), undefined);
    setAccessScopeAnswers(resolver);
    // The facade is kernel code and reaches the package build of the check:
    // the authority is that module's own, so it is installed there.
    setPackageAuthority(authority);
    const facade = accessScopesFacadeFor(PLUGIN);
    assert.ok(facade);
    assert.deepEqual(Object.keys(facade).sort(), ['routeCallerHolds', 'turnAudienceHolds']);
    assert.ok(Object.isFrozen(facade));
    assert.equal(accessScopesFacadeFor('@acme/undeclared'), undefined);
    assert.deepEqual(await facade.routeCallerHolds({ idariaCaller: { kind: 'session', administrator: true, scopes: [] } }, 'hr.absences'), {
      outcome: 'refused',
      reason: 'no_caller',
    });
    assert.deepEqual(await facade.turnAudienceHolds('hr.absences'), { outcome: 'refused', reason: 'unattributed' });
    assert.deepEqual(await facade.turnAudienceHolds('hr.other'), { outcome: 'refused', reason: 'unknown_scope' });
    setPackageAuthority(undefined);
  });
});
