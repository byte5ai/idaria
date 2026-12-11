/**
 * The public API-key stream forwards the fact check's trailing `fact-check` event
 * verbatim, so what that event says is what third-party clients read. A
 * fact check that could not run must say `unavailable` on the wire — not
 * `approved` / `verified` — and must not put its error text there.
 *
 * Drives the REAL `createApiChatRouter` over a REAL `FactCheckService`; only the
 * agent runtime (one scripted `done`) and the pipeline (the verdict source) are
 * stubbed.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import express from 'express';
import type { IncomingTurn } from '@idaria/channel-sdk';
import type { FactCheckPipeline, FactCheckVerdict } from '@idaria/fact-check';

import { createApiKeyStore } from '../../packages/harness-api-key-auth/src/apiKeyStore.js';
import { createAuditLog } from '../../packages/harness-api-key-auth/src/auditLog.js';
import { createRateLimiter } from '../../packages/harness-api-key-auth/src/rateLimiter.js';
import type { ChatStreamEvent } from '../../packages/harness-channel-sdk/src/chatAgent.js';
import { createApiChatRouter } from '../../packages/harness-channel-api/src/chatRouter.js';
import type { AgentRuntime } from '../../packages/harness-agent-runtime/src/agentRuntime.js';
import { createInProcessClient } from '../support/inProcessHttp.js';
import { createFakeSecrets } from './testSecrets.js';
import { FactCheckService } from '../_helpers/kernelBuiltHoldersSrc.js';

async function factCheckEventOnTheWire(
  verify: () => Promise<FactCheckVerdict>,
): Promise<{ factCheck: Record<string, unknown> | undefined; body: string }> {
  const secrets = createFakeSecrets();
  const apiKeys = createApiKeyStore(secrets);
  const agentRuntime = {
    agentId: 'default',
    async *chatStream(): AsyncGenerator<ChatStreamEvent> {
      await Promise.resolve();
      yield { type: 'done', answer: 'Die Rechnung beträgt 1.234,56 €.', toolCalls: 1, iterations: 1 };
    },
  } as unknown as AgentRuntime;
  const service = new FactCheckService({
    agentRuntime,
    pipeline: { verify } as unknown as FactCheckPipeline,
    enabled: true,
    mode: 'shadow',
    log: () => undefined,
  });

  const app = express();
  app.use(express.json());
  app.use(
    createApiChatRouter({
      channelId: '@idaria/channel-api',
      apiKeys,
      auditLog: createAuditLog(secrets),
      rateLimiter: createRateLimiter(),
      core: {
        handleTurnStream(turn: IncomingTurn) {
          return service.chatStream({ userMessage: turn.text, sessionScope: turn.conversationId });
        },
      },
    }),
  );
  const client = createInProcessClient(app);
  const created = await apiKeys.create({ label: 'fact-check-states' });
  const res = await client.fetch('/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${created.token}` },
    body: JSON.stringify({ message: 'Wie hoch ist die Rechnung?', conversationId: 'conv-states' }),
  });
  assert.equal(res.status, 200);
  const body = await res.text();
  const events = body
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const factCheck = events.find((e) => e['type'] === 'fact-check');
  return {
    factCheck: factCheck?.['summary'] as Record<string, unknown> | undefined,
    body,
  };
}

describe('channelApi/chatRouter — fact check states on the public stream', () => {
  it('a pipeline failure reaches API clients as unavailable, with no error text', async () => {
    const { factCheck, body } = await factCheckEventOnTheWire(() =>
      Promise.reject(new Error('upstream refused: token-abc123 at llm.example.invalid')),
    );
    assert.ok(factCheck, 'the stream carries a fact check event');
    assert.equal(factCheck['status'], 'unavailable');
    assert.equal(factCheck['badge'], 'unavailable');
    assert.equal(factCheck['claimCount'], 0);
    assert.equal(factCheck['reason'], 'pipeline_error');
    assert.doesNotMatch(body, /token-abc123|llm\.example\.invalid|upstream refused/);
  });

  it('a turn with nothing checkable reaches API clients as skipped / unverified', async () => {
    const { factCheck } = await factCheckEventOnTheWire(() =>
      Promise.resolve({ status: 'skipped', reason: 'no_trigger', claims: [], latencyMs: 1 }),
    );
    assert.ok(factCheck);
    assert.equal(factCheck['status'], 'skipped');
    assert.equal(factCheck['badge'], 'unverified');
    assert.equal(factCheck['reason'], 'no_trigger');
  });
});
