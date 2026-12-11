/**
 * The public API-key stream forwards whatever the chat agent yields. With the
 * fact check in `enforce` mode, an answer the fact check withheld must not
 * reach the wire at all — not as `text_delta` chunks before the verdict, not
 * in `done` — and the withheld turn must still read as a complete stream: one
 * notice delta, a `done` marked `answerSource: "fact-check-blocked"`, then the
 * `fact-check` event.
 *
 * Drives the REAL `createApiChatRouter` over a REAL `FactCheckService`; only
 * the agent runtime (a scripted stream) and the pipeline are stubbed.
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
import { AMOUNT_TEXT, approved, blocked } from '../_helpers/factCheckVerdictFixtures.js';
import { createFakeSecrets } from './testSecrets.js';
import { FactCheckService } from '../_helpers/kernelBuiltHoldersSrc.js';

const ANSWER = `Der Umsatz beträgt ${AMOUNT_TEXT}.`;

async function enforcedWire(verdict: FactCheckVerdict): Promise<Record<string, unknown>[]> {
  const secrets = createFakeSecrets();
  const apiKeys = createApiKeyStore(secrets);
  const agentRuntime = {
    agentId: 'default',
    // A contradiction buys one correction retry over the first run's results;
    // the scripted turn runs no tools and answers the same again.
    markScreeningReentry: (): void => undefined,
    bindToolReplayLedger: () => () => undefined,
    async *chatStream(): AsyncGenerator<ChatStreamEvent> {
      await Promise.resolve();
      yield { type: 'iteration_start', iteration: 1 };
      yield { type: 'text_delta', text: 'Der Umsatz beträgt ' };
      yield { type: 'text_delta', text: `${AMOUNT_TEXT}.` };
      yield { type: 'done', answer: ANSWER, toolCalls: 0, iterations: 1 };
    },
  } as unknown as AgentRuntime;
  const service = new FactCheckService({
    agentRuntime,
    pipeline: { verify: () => Promise.resolve(verdict) } as unknown as FactCheckPipeline,
    enabled: true,
    mode: 'enforce',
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
  const created = await apiKeys.create({ label: 'fact-check-enforce' });
  const res = await client.fetch('/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${created.token}` },
    body: JSON.stringify({ message: 'Wie hoch war der Umsatz?', conversationId: 'conv-enforce' }),
  });
  assert.equal(res.status, 200);
  const body = await res.text();
  return body
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe('channelApi/chatRouter — enforce-mode fact check on the public stream', () => {
  it('a withheld answer never reaches the wire; the notice does', async () => {
    const events = await enforcedWire(blocked());
    assert.equal(JSON.stringify(events).includes(AMOUNT_TEXT), false, 'the figure leaked');
    const deltas = events.filter((e) => e['type'] === 'text_delta');
    assert.equal(deltas.length, 1);
    const done = events.find((e) => e['type'] === 'done');
    assert.ok(done);
    assert.equal(done['answer'], deltas[0]?.['text']);
    assert.equal(done['answerSource'], 'fact-check-blocked');
    assert.equal(done['answerIsError'], true);
    assert.deepEqual(done['provenance'], { aiGenerated: true }, 'the route still stamps provenance');
    // The contradiction bought one correction retry (contradicted again);
    // only its liveness event reaches the wire.
    assert.deepEqual(
      events.map((e) => e['type']),
      ['iteration_start', 'iteration_start', 'text_delta', 'done', 'fact-check'],
    );
  });

  it('a confirmed answer reaches the wire as one delta, with its verdict on done', async () => {
    const events = await enforcedWire(approved());
    const done = events.find((e) => e['type'] === 'done');
    assert.equal(done?.['answer'], ANSWER);
    assert.equal(done?.['answerSource'], undefined);
    assert.equal((done?.['factCheck'] as Record<string, unknown> | undefined)?.['badge'], 'verified');
    // The delta carries the answer the verdict is about, not the raw chunks.
    const deltas = events.filter((e) => e['type'] === 'text_delta');
    assert.deepEqual(deltas.map((e) => e['text']), [ANSWER]);
    assert.deepEqual(
      events.map((e) => e['type']),
      ['iteration_start', 'text_delta', 'done', 'fact-check'],
    );
  });
});
