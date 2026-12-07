/**
 * ADR-0398 (#2464) — the operator capability summary: each flag follows the
 * check of the feature's own route, and an instance without any Microsoft
 * plugin answers all-false instead of failing.
 */

import { strict as assert } from 'node:assert';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { describe, it } from 'node:test';

import express from 'express';

import {
  computeOperatorCapabilities,
  createOperatorCapabilitiesRouter,
  operatorCapabilityProbes,
  type OperatorCapabilitiesDeps,
  type OperatorCapabilitySources,
} from '../src/routes/operatorCapabilities.js';

const DELEGATED = {
  uploadToCatalogDelegated: async () => undefined,
  startDelegatedSignIn: async () => undefined,
  pollDelegatedSignIn: async () => undefined,
  getDelegatedSignInStatus: async () => undefined,
  refreshDelegatedToken: async () => undefined,
  revokeDelegatedSignIn: async () => undefined,
} as unknown as ReturnType<OperatorCapabilitySources['teamsProvisioner']>;

function sources(overrides: Partial<Omit<OperatorCapabilitySources, 'services'>> & { services?: readonly string[] } = {}): OperatorCapabilitySources {
  const names = new Set(overrides.services ?? []);
  const { services: _ignored, ...rest } = overrides;
  return {
    channelTypes: () => new Set(['web']),
    teamsProvisioner: () => undefined,
    directory: { registeredSourceCount: () => 0, storedSyncStateCount: async () => 0 },
    authProviders: () => undefined,
    ...rest,
    services: { has: (name: string) => names.has(name) },
  };
}

const KERNEL_TEAMS = ['agentTeamsIdentityStore', 'teamsProvisioningJobRunner', 'teamsDelegatedSignInService'];

function deps(overrides: Partial<OperatorCapabilitiesDeps> = {}): OperatorCapabilitiesDeps {
  return {
    channelTypes: () => new Set(['web', '@idaria/channel-api']),
    hasTeamsProvisioner: () => false,
    supportsTeamsSignIn: () => false,
    hasDirectory: async () => false,
    isEntraSignInActive: () => false,
    ...overrides,
  };
}

async function getJson(d: OperatorCapabilitiesDeps): Promise<{ status: number; body: unknown; cache: string | null }> {
  const app = express();
  app.use('/api/v1/operator/capabilities', createOperatorCapabilitiesRouter(d));
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/operator/capabilities`);
    return { status: res.status, body: await res.json(), cache: res.headers.get('cache-control') };
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('operator capabilities (ADR-0398)', () => {
  it('reports nothing Microsoft on an instance without Microsoft plugins', async () => {
    assert.deepEqual(await computeOperatorCapabilities(deps()), {
      teamsChannel: false,
      teamsProvisioner: false,
      teamsSignIn: false,
      entraDirectory: false,
      entraSignIn: false,
    });
  });

  it('reports every feature when Teams, the M365 connector, a directory and Entra are there', async () => {
    const all = await computeOperatorCapabilities(
      deps({
        channelTypes: () => new Set(['web', 'teams']),
        hasTeamsProvisioner: () => true,
        supportsTeamsSignIn: () => true,
        hasDirectory: async () => true,
        isEntraSignInActive: () => true,
      }),
    );
    assert.deepEqual(all, {
      teamsChannel: true,
      teamsProvisioner: true,
      teamsSignIn: true,
      entraDirectory: true,
      entraSignIn: true,
    });
  });

  it('never reports the tenant sign-in without a provisioner', async () => {
    const caps = await computeOperatorCapabilities(deps({ supportsTeamsSignIn: () => true }));
    assert.equal(caps.teamsSignIn, false);
  });

  it('reports the provisioner without the sign-in for a connector that lacks the delegated flow', async () => {
    const caps = await computeOperatorCapabilities(deps({ hasTeamsProvisioner: () => true }));
    assert.equal(caps.teamsProvisioner, true);
    assert.equal(caps.teamsSignIn, false);
  });

  it('treats an unwired channel list as no Teams channel', async () => {
    const caps = await computeOperatorCapabilities(deps({ channelTypes: () => undefined }));
    assert.equal(caps.teamsChannel, false);
  });

  it('answers the summary uncached over HTTP', async () => {
    const res = await getJson(deps({ channelTypes: () => new Set(['teams']) }));
    assert.equal(res.status, 200);
    assert.equal(res.cache, 'no-store');
    assert.deepEqual(res.body, {
      capabilities: {
        teamsChannel: true,
        teamsProvisioner: false,
        teamsSignIn: false,
        entraDirectory: false,
        entraSignIn: false,
      },
    });
  });

  it('probes: the connector alone is not enough without the kernel identity store (no Postgres)', async () => {
    const caps = await computeOperatorCapabilities(
      operatorCapabilityProbes(sources({ services: ['teamsProvisioner'], teamsProvisioner: () => DELEGATED })),
    );
    assert.equal(caps.teamsProvisioner, false);
    assert.equal(caps.teamsSignIn, false);
  });

  it('probes: connector plus kernel wiring reports identity and sign-in', async () => {
    const caps = await computeOperatorCapabilities(
      operatorCapabilityProbes(
        sources({ services: ['teamsProvisioner', ...KERNEL_TEAMS], teamsProvisioner: () => DELEGATED }),
      ),
    );
    assert.equal(caps.teamsProvisioner, true);
    assert.equal(caps.teamsSignIn, true);
  });

  it('probes: an old connector without the delegated flow reports no sign-in', async () => {
    const caps = await computeOperatorCapabilities(
      operatorCapabilityProbes(sources({ services: ['teamsProvisioner', ...KERNEL_TEAMS], teamsProvisioner: () => ({}) })),
    );
    assert.equal(caps.teamsProvisioner, true);
    assert.equal(caps.teamsSignIn, false);
  });

  it('probes: a stored sync state alone keeps the directory visible', async () => {
    const caps = await computeOperatorCapabilities(
      operatorCapabilityProbes(
        sources({ directory: { registeredSourceCount: () => 0, storedSyncStateCount: async () => 1 } }),
      ),
    );
    assert.equal(caps.entraDirectory, true);
  });

  it('probes: no directory route (no Postgres) means no directory', async () => {
    const caps = await computeOperatorCapabilities(operatorCapabilityProbes(sources({ directory: undefined })));
    assert.equal(caps.entraDirectory, false);
  });

  it('probes: Entra sign-in follows the active provider registry, false before it exists', async () => {
    assert.equal((await computeOperatorCapabilities(operatorCapabilityProbes(sources()))).entraSignIn, false);
    const active = await computeOperatorCapabilities(
      operatorCapabilityProbes(sources({ authProviders: () => ({ has: (id: string) => id === 'entra' }) })),
    );
    assert.equal(active.entraSignIn, true);
  });

  it('answers 500 with a code when a probe fails, so the UI keeps its fallback', async () => {
    const original = console.error;
    console.error = () => {};
    try {
      const res = await getJson(
        deps({
          hasDirectory: async () => {
            throw new Error('db down');
          },
        }),
      );
      assert.equal(res.status, 500);
      assert.deepEqual(res.body, { code: 'capabilities.unavailable' });
    } finally {
      console.error = original;
    }
  });
});
