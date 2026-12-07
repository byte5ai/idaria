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
  type OperatorCapabilitiesDeps,
} from '../src/routes/operatorCapabilities.js';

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
