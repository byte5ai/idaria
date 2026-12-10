/**
 * ADR-0403: the delegated sign-out forgets local tokens and says so, and
 * `recoverableByRefresh` alone decides a silent refresh.
 *
 * The contract is mirrored, not imported, so every connector generation is a
 * runtime shape this kernel has to meet. The matrix below is the ADR's
 * compatibility table as tests:
 *
 *   | connector                | sign-out method the kernel calls      |
 *   |--------------------------|---------------------------------------|
 *   | 0.6.0 to 0.14.x          | `revokeDelegatedSignIn` (fallback)    |
 *   | 0.15.0 or later          | `forgetLocalDelegatedTokens`          |
 *   | a future one, new only   | `forgetLocalDelegatedTokens`          |
 *   | none / older than 0.6.0  | no provider call                      |
 *
 * In every row the kernel's own store ends up empty.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';

import express from 'express';

import {
  delegatedSignOutOf,
  isRecoverableByRefresh,
  supportsDelegatedCatalogUpload,
  type DelegatedForgetResult,
  type DelegatedTokenExpiredLike,
  type DelegatedTokenSet,
  type TeamsDelegatedProvisionerMethods,
} from '../src/platform/teamsDelegatedSignIn.js';
import { ServiceRegistry } from '../src/platform/serviceRegistry.js';
import {
  getTeamsProvisioner,
  TEAMS_PROVISIONER_SERVICE_NAME,
} from '../src/platform/teamsProvisionerService.js';
import { TeamsDelegatedTokenStore } from '../src/platform/teamsDelegatedTokenStore.js';
import {
  TeamsDelegatedSignInService,
  type DelegatedProvisionerPort,
} from '../src/services/teamsDelegatedSignInService.js';
import { createOperatorTeamsSignInRouter } from '../src/routes/operatorTeamsSignIn.js';
import { createStubTeamsProvisioner } from './_helpers/stubTeamsProvisioner.js';
import { listenLoopback } from './_helpers/listenLoopback.js';

const ACCESS_TOKEN = 'SIGNOUT-SENTINEL-ACCESS-91c2';
const REFRESH_TOKEN = 'SIGNOUT-SENTINEL-REFRESH-4e7f';
const CONSENT_URL = 'https://login.microsoftonline.com/tenant-1/adminconsent';

function tokenSet(): DelegatedTokenSet {
  return {
    accessToken: ACCESS_TOKEN,
    refreshToken: REFRESH_TOKEN,
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    scopes: ['AppCatalog.Submit'],
    clientId: 'client-1',
    tenantId: 'tenant-1',
  };
}

class FakeVault {
  public readonly entries = new Map<string, string>();

  get(ns: string, key: string): Promise<string | undefined> {
    return Promise.resolve(this.entries.get(`${ns}::${key}`));
  }

  set(ns: string, key: string, value: string): Promise<void> {
    this.entries.set(`${ns}::${key}`, value);
    return Promise.resolve();
  }

  deleteKey(ns: string, key: string): Promise<void> {
    this.entries.delete(`${ns}::${key}`);
    return Promise.resolve();
  }
}

/** The five methods that make up the feature, all inert. */
function workMethods(): Omit<
  TeamsDelegatedProvisionerMethods,
  'revokeDelegatedSignIn' | 'forgetLocalDelegatedTokens'
> {
  return {
    uploadToCatalogDelegated: () => Promise.reject(new Error('not used here')),
    startDelegatedSignIn: () => Promise.reject(new Error('not used here')),
    pollDelegatedSignIn: () => Promise.reject(new Error('not used here')),
    getDelegatedSignInStatus: () => ({ signedIn: false }),
    refreshDelegatedToken: () => Promise.reject(new Error('not used here')),
  };
}

function answer(note: string, adminConsentUrl: string = CONSENT_URL): DelegatedForgetResult {
  return { outcome: 'discard-stored-tokens', adminConsentUrl, note };
}

type Generation = 'old-only' | 'old-and-new' | 'new-only' | 'none';

/** A connector of the given generation plus a journal of sign-out calls. */
function connector(generation: Generation): {
  readonly provisioner: DelegatedProvisionerPort;
  readonly calls: string[];
} {
  const calls: string[] = [];
  const revoke = {
    revokeDelegatedSignIn: () => {
      calls.push('revokeDelegatedSignIn');
      return answer('from revoke');
    },
  };
  const forget = {
    forgetLocalDelegatedTokens: () => {
      calls.push('forgetLocalDelegatedTokens');
      return answer('from forget');
    },
  };
  const provisioner: DelegatedProvisionerPort =
    generation === 'old-only'
      ? { ...workMethods(), ...revoke }
      : generation === 'old-and-new'
        ? { ...workMethods(), ...revoke, ...forget }
        : generation === 'new-only'
          ? { ...workMethods(), ...forget }
          : {};
  return { provisioner, calls };
}

async function signedInService(
  provisioner: DelegatedProvisionerPort | undefined,
  logs: string[] = [],
): Promise<{ service: TeamsDelegatedSignInService; store: TeamsDelegatedTokenStore }> {
  const store = new TeamsDelegatedTokenStore(new FakeVault());
  await store.write(tokenSet());
  const service = new TeamsDelegatedSignInService({
    tokens: store,
    getProvisioner: () => provisioner,
    log: (m) => logs.push(m),
  });
  return { service, store };
}

// ---------------------------------------------------------------------------
// Feature detection
// ---------------------------------------------------------------------------

describe('ADR-0403 supportsDelegatedCatalogUpload', () => {
  it('needs the five working methods and no sign-out method', () => {
    assert.equal(supportsDelegatedCatalogUpload(workMethods()), true);
  });

  it('is true for every connector generation that has the five', () => {
    for (const generation of ['old-only', 'old-and-new', 'new-only'] as const) {
      assert.equal(
        supportsDelegatedCatalogUpload(connector(generation).provisioner),
        true,
        generation,
      );
    }
  });

  it('is false when one of the five is missing, or no connector is installed', () => {
    const { refreshDelegatedToken: _dropped, ...four } = workMethods();
    assert.equal(supportsDelegatedCatalogUpload(four), false);
    assert.equal(supportsDelegatedCatalogUpload(undefined), false);
  });
});

describe('ADR-0403 delegatedSignOutOf', () => {
  it('prefers forgetLocalDelegatedTokens, falls back to revokeDelegatedSignIn, else none', () => {
    assert.equal(delegatedSignOutOf(connector('old-and-new').provisioner)?.({})?.note, 'from forget');
    assert.equal(delegatedSignOutOf(connector('new-only').provisioner)?.({})?.note, 'from forget');
    assert.equal(delegatedSignOutOf(connector('old-only').provisioner)?.({})?.note, 'from revoke');
    assert.equal(delegatedSignOutOf(connector('none').provisioner), undefined);
    assert.equal(delegatedSignOutOf(undefined), undefined);
  });

  it('returns the method bound to its provider', () => {
    const provider = {
      marker: 'bound',
      forgetLocalDelegatedTokens(this: { marker: string }): DelegatedForgetResult {
        return answer(this.marker);
      },
    };
    const call = delegatedSignOutOf(provider as unknown as DelegatedProvisionerPort);
    assert.equal(call?.({})?.note, 'bound');
  });
});

// ---------------------------------------------------------------------------
// The guarded accessor must forward the new method — or the kernel never sees it
// ---------------------------------------------------------------------------

describe('ADR-0403 guarded accessor forwards forgetLocalDelegatedTokens', () => {
  function resolved(extra: object): ReturnType<typeof getTeamsProvisioner> {
    // The stub copies only the methods it knows, so the delegated half is laid
    // over its accessor here — the shape a real connector registers.
    const raw = { ...createStubTeamsProvisioner().accessor, ...extra };
    const registry = new ServiceRegistry();
    registry.provide(TEAMS_PROVISIONER_SERVICE_NAME, raw, '@idaria/integration-microsoft365');
    return getTeamsProvisioner(registry);
  }

  it('is present on the wrapper when the connector has it, and answers', () => {
    const provisioner = resolved(connector('old-and-new').provisioner);
    assert.equal(typeof provisioner?.forgetLocalDelegatedTokens, 'function');
    assert.equal(delegatedSignOutOf(provisioner)?.({})?.note, 'from forget');
  });

  it('is absent on the wrapper for a 0.6.0 to 0.14.x connector', () => {
    const provisioner = resolved(connector('old-only').provisioner);
    assert.equal(provisioner !== undefined && 'forgetLocalDelegatedTokens' in provisioner, false);
    assert.equal(delegatedSignOutOf(provisioner)?.({})?.note, 'from revoke');
  });
});

// ---------------------------------------------------------------------------
// The service: the store is empty afterwards, whatever the connector does
// ---------------------------------------------------------------------------

describe('ADR-0403 TeamsDelegatedSignInService.signOut', () => {
  const expected: Record<Generation, readonly string[]> = {
    'old-only': ['revokeDelegatedSignIn'],
    'old-and-new': ['forgetLocalDelegatedTokens'],
    'new-only': ['forgetLocalDelegatedTokens'],
    none: [],
  };

  for (const generation of ['old-only', 'old-and-new', 'new-only', 'none'] as const) {
    it(`connector ${generation}: calls ${expected[generation].join(', ') || 'nothing'} and clears the store`, async () => {
      const { provisioner, calls } = connector(generation);
      const { service, store } = await signedInService(provisioner);

      const result = await service.signOut();

      assert.deepEqual(calls, expected[generation]);
      assert.equal(await store.read(), undefined);
      assert.equal(result.cleared, true);
      assert.equal(result.tenantGrant, 'unchanged');
      if (generation === 'none') {
        assert.equal(result.remote, null);
        assert.equal('adminConsentUrl' in result, false);
      } else {
        assert.equal(result.remote?.outcome, 'discard-stored-tokens');
        assert.equal(result.adminConsentUrl, CONSENT_URL);
      }
    });
  }

  it('clears the store when no connector is installed at all', async () => {
    const { service, store } = await signedInService(undefined);
    const result = await service.signOut();
    assert.equal(await store.read(), undefined);
    assert.equal(result.remote, null);
  });

  it('clears the store when the connector call throws, and logs without secrets', async () => {
    const logs: string[] = [];
    const { service, store } = await signedInService(
      {
        ...workMethods(),
        forgetLocalDelegatedTokens: () => {
          throw new Error(`boom ${ACCESS_TOKEN}`);
        },
      },
      logs,
    );

    const result = await service.signOut();

    assert.equal(await store.read(), undefined);
    assert.equal(result.remote, null);
    assert.equal(result.tenantGrant, 'unchanged');
    assert.equal(logs.length, 1);
    assert.match(logs[0] ?? '', /clearing locally anyway/);
  });

  it('does not ask the connector when nobody is signed in', async () => {
    const { provisioner, calls } = connector('old-and-new');
    const { service, store } = await signedInService(provisioner);
    await store.clear();

    const result = await service.signOut();

    assert.deepEqual(calls, []);
    assert.equal(result.remote, null);
  });

  it('drops a consent URL that is not absolute https', async () => {
    for (const bad of ['javascript:alert(1)', 'http://login.microsoftonline.com/x', '/relative']) {
      const { service } = await signedInService({
        ...workMethods(),
        forgetLocalDelegatedTokens: () => answer('n', bad),
      });
      const result = await service.signOut();
      assert.equal('adminConsentUrl' in result, false, bad);
      assert.equal(result.remote !== null && 'adminConsentUrl' in result.remote, false, bad);
    }
  });

  it('rebuilds the connector answer from the named fields only', async () => {
    const { service } = await signedInService({
      ...workMethods(),
      forgetLocalDelegatedTokens: (input) =>
        ({ ...answer('n'), ...input.tokens, extra: 'x' }) as DelegatedForgetResult,
    });
    const result = await service.signOut();
    assert.deepEqual(Object.keys(result.remote ?? {}).sort(), ['adminConsentUrl', 'note', 'outcome']);
    assert.equal(JSON.stringify(result).includes(ACCESS_TOKEN), false);
    assert.equal(JSON.stringify(result).includes(REFRESH_TOKEN), false);
  });

  it('drops a note that quotes a token, and cuts an overlong one', async () => {
    const quoting = await signedInService({
      ...workMethods(),
      forgetLocalDelegatedTokens: (input) => answer(`discard ${input.tokens?.refreshToken ?? ''}`),
    });
    const dropped = await quoting.service.signOut();
    assert.equal(dropped.remote?.note, '');
    assert.equal(JSON.stringify(dropped).includes(REFRESH_TOKEN), false);

    const long = await signedInService({
      ...workMethods(),
      forgetLocalDelegatedTokens: () => answer('x'.repeat(5000)),
    });
    assert.equal((await long.service.signOut()).remote?.note.length, 1000);
  });

  it('keeps a consent URL only with discard-stored-tokens', async () => {
    const { service } = await signedInService({
      ...workMethods(),
      forgetLocalDelegatedTokens: () => ({
        outcome: 'not-signed-in',
        adminConsentUrl: CONSENT_URL,
        note: 'n',
      }),
    });
    const result = await service.signOut();
    assert.equal(result.remote?.outcome, 'not-signed-in');
    assert.equal('adminConsentUrl' in result, false);
    assert.equal(result.remote !== null && 'adminConsentUrl' in result.remote, false);
  });

  it('reports an unknown outcome as no answer instead of passing it on', async () => {
    const { service, store } = await signedInService({
      ...workMethods(),
      forgetLocalDelegatedTokens: () =>
        ({ outcome: 'revoked', note: 'n' }) as unknown as DelegatedForgetResult,
    });
    const result = await service.signOut();
    assert.equal(result.remote, null);
    assert.equal(await store.read(), undefined);
  });
});

// ---------------------------------------------------------------------------
// The route
// ---------------------------------------------------------------------------

describe('ADR-0403 DELETE /api/v1/operator/teams/sign-in', () => {
  it('answers cleared, tenantGrant unchanged, the consent URL and remote; no tokens', async () => {
    const { provisioner } = connector('old-and-new');
    const { service, store } = await signedInService(provisioner);
    const app = express();
    app.use(express.json());
    app.use('/api/v1/operator/teams', createOperatorTeamsSignInRouter({ getSignIn: () => service }));
    const server = await listenLoopback(app);
    try {
      const { port } = server.address() as AddressInfo;
      const res = await fetch(`http://127.0.0.1:${String(port)}/api/v1/operator/teams/sign-in`, {
        method: 'DELETE',
      });
      assert.equal(res.status, 200);
      const text = await res.text();
      assert.equal(text.includes(ACCESS_TOKEN), false);
      assert.equal(text.includes(REFRESH_TOKEN), false);
      const body = JSON.parse(text) as Record<string, unknown>;
      assert.equal(body['ok'], true);
      assert.equal(body['cleared'], true);
      assert.equal(body['tenantGrant'], 'unchanged');
      assert.equal(body['adminConsentUrl'], CONSENT_URL);
      assert.equal((body['remote'] as { outcome?: string } | null)?.outcome, 'discard-stored-tokens');
      assert.notEqual(body['signIn'], undefined);
      assert.equal(await store.read(), undefined);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

// ---------------------------------------------------------------------------
// recoverableByRefresh decides alone
// ---------------------------------------------------------------------------

describe('ADR-0403 isRecoverableByRefresh', () => {
  function expired(fields: Record<string, unknown>): DelegatedTokenExpiredLike {
    return Object.assign(new Error('expired'), {
      name: 'DelegatedTokenExpiredError',
      ...fields,
    }) as unknown as DelegatedTokenExpiredLike;
  }

  it('is true only for a literal true', () => {
    assert.equal(isRecoverableByRefresh(expired({ recoverableByRefresh: true })), true);
    assert.equal(
      isRecoverableByRefresh(expired({ recoverableByRefresh: true, reason: 'refresh-token-invalid' })),
      true,
    );
  });

  it('ignores reason: false, missing or a non-boolean true means a human signs in', () => {
    for (const fields of [
      { recoverableByRefresh: false, reason: 'access-token-expired' },
      { reason: 'access-token-expired' },
      { recoverableByRefresh: 'true', reason: 'access-token-expired' },
      { recoverableByRefresh: 1, reason: 'access-token-expired' },
    ]) {
      assert.equal(isRecoverableByRefresh(expired(fields)), false, JSON.stringify(fields));
    }
  });
});
