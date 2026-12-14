/**
 * #2735 — the counterpart of `routeNeutralFailures.test.ts`: what the administrator
 * can act on is still answered, next to a neutral text for everything else.
 */

import { strict as assert } from 'node:assert';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';

import express, { type Router } from 'express';

import { createAgentBuilderRouter } from '../src/routes/agentBuilder.js';
import { createBuilderRouter } from '../src/routes/builder.js';
import { CHANGE_FAILED_TEXT } from '../src/routes/internalErrorAnswer.js';
import { inMemoryTransaction } from './_helpers/inMemoryTransaction.js';
import { createSkillPromotionRouter } from '../src/routes/skillPromotion.js';
import { McpAuthDiscoveryError } from '../src/services/mcpAuthDiscovery.js';
import { McpOAuthClient, McpOAuthError } from '../src/services/mcpOAuthClient.js';
import { SkillManifestError } from '../src/services/skillLifecycle.js';
import { signIn } from './_helpers/requestIdentity.js';

const ID = '7f1b8a52-0000-4000-8000-00000000a11c';

async function request(router: Router, target: string, body?: unknown): Promise<{ status: number; text: string }> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    signIn(req, { sub: ID, email: 'robin@example.test', idaria_user_id: ID, role: 'admin', provider: 'local' });
    next();
  });
  app.use(router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const [method, path] = target.split(' ') as [string, string];
    const res = await fetch(`http://127.0.0.1:${String((server.address() as AddressInfo).port)}${path}`, {
      method,
      ...(body !== undefined ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, text: await res.text() };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

void describe('manifest preview of a draft', () => {
  void it('lists what the spec is missing', async () => {
    const store = { load: () => Promise.resolve({ id: ID, spec: { id: 'x' }, slots: {} }) };
    const { status, text } = await request(createBuilderRouter({ store, quota: {} } as never), `POST /drafts/${ID}/manifest-preview`);
    const body = JSON.parse(text) as { code: string; message: string };
    assert.deepEqual([status, body.code], [422, 'builder.manifest_preview_failed']);
    assert.match(body.message, /description/);
  });
});

void describe('skill promotion', () => {
  const promote = (error: Error) =>
    request(
      createSkillPromotionRouter({ store: { promoteSkillOwnerScope: () => Promise.reject(error) }, signingKey: 'k', transaction: inMemoryTransaction() } as never),
      'POST /s1/promote',
      { targetScope: { kind: 'org', orgId: 'sample' } },
    );

  void it('names the malformed frontmatter field', async () => {
    const { status, text } = await promote(new SkillManifestError('frontmatter.requiredCapabilities must be an array'));
    assert.deepEqual([status, JSON.parse(text)], [409, { code: 'skill_promotion.not_eligible', message: 'frontmatter.requiredCapabilities must be an array' }]);
  });

  void it('does not take an internal error for a refusal by its words', async () => {
    const { status, text } = await promote(new Error('cause-marker not found'));
    assert.deepEqual([status, JSON.parse(text)], [500, { code: 'skill_promotion.failed', message: CHANGE_FAILED_TEXT }]);
  });
});

void describe('MCP OAuth', () => {
  const server = { id: ID, name: 'sample', transport: 'http', endpoint: 'https://mcp.example.test', authMode: 'service' };
  const router = (error: Error): Router => {
    const fails = () => Promise.reject(error);
    return createAgentBuilderRouter({
      getConfigStore: () => ({}),
      getRegistry: () => ({}),
      getGraphStore: () => ({ listMcpServers: () => Promise.resolve([server]) }),
      mcpOAuth: { redirectUri: 'https://idaria.example.test/cb', beginAuthorization: fails, completeAuthorization: fails },
    } as never);
  };
  const authorize = (error: Error) => request(router(error), `POST /mcp-servers/${ID}/authorize`);
  const callback = (error: Error) => request(router(error), 'GET /mcp-oauth/callback?code=c&state=s');

  void it('says that the server offers no OAuth', async () => {
    const { status, text } = await authorize(new McpAuthDiscoveryError('no_oauth_metadata', 'server does not advertise OAuth'));
    assert.deepEqual([status, JSON.parse(text)], [422, { error: 'mcp_oauth_discovery_failed', code: 'no_oauth_metadata', message: 'server does not advertise OAuth' }]);
  });

  void it('names a registration endpoint that cannot be reached', async () => {
    const client = new McpOAuthClient({ fetchImpl: () => Promise.reject(new TypeError('fetch failed')) } as never);
    const metadata = { registrationEndpoint: 'https://8.8.8.8/register', grantTypes: [], scopesSupported: [], codeChallengeMethods: [] };
    const error = await client.registerClient(metadata as never, 'https://idaria.example.test/cb', 'idaria').then(
      () => assert.fail('must reject'),
      (err: unknown) => err as Error,
    );
    const { status, text } = await authorize(error);
    const code = 'mcp_oauth_registration_failed';
    assert.deepEqual([status, JSON.parse(text)], [502, { code, error: code, message: '8.8.8.8 could not be reached' }]);
  });

  void it("shows the provider's answer on the callback page", async () => {
    const { status, text } = await callback(new McpOAuthError('no_access_token', 'token endpoint returned no access_token'));
    assert.equal(status, 400);
    assert.match(text, /returned no access_token/);
  });

  void it('keeps a store failure off the callback page', async () => {
    const { status, text } = await callback(new Error('cause-marker'));
    assert.equal(status, 400);
    assert.doesNotMatch(text, /cause-marker/);
  });
});
