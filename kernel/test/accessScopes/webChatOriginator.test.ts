/**
 * ADR 0424 §4/§9 — a routine created in a web chat turn names the session's
 * account (`users.id`) as its originator, not the turn's User-Cluster id: a
 * real agent turn opened under `runAsWebSessionAccount`, the agent runtime's
 * call audience, `currentOriginatorCandidate()` and the record
 * `manage_routine create` hands to the routine store.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { ContentPart, LlmProvider, LlmResponse, LlmStreamEvent } from '@idaria/llm-provider';
import { kernelCapabilityGrantId, NativeToolRegistry, webAccountOrigin } from '@idaria/orchestrator';

import {
  MANAGE_ROUTINE_TOOL_NAME,
  ManageRoutineTool,
  manageRoutineToolSpec,
} from '../../src/plugins/routines/manageRoutineTool.js';
import type { RoutineRunner } from '../../src/plugins/routines/routineRunner.js';
import type { CreateRoutineInput, Routine } from '../../src/plugins/routines/routineStore.js';
import { runAsWebSessionAccount } from '../_helpers/kernelBootHandles.js';
import { AgentRuntime } from '../_helpers/kernelBuiltHolders.js';

const ACCOUNT = '5e4d3c2b-1a09-48f7-a6e5-d4c3b2a19087';
const CLUSTER = '9f8e7d6c-5b4a-4321-8fed-cba987654321';

function scriptedProvider(responses: LlmResponse[]): LlmProvider {
  let i = 0;
  return {
    id: 'anthropic',
    capabilities: { tools: true, vision: true, streaming: true, promptCaching: true, forcedToolChoice: true, parallelToolCalls: true },
    complete: async () => responses[Math.min(i++, responses.length - 1)]!,
    stream: (): AsyncIterable<LlmStreamEvent> => {
      throw new Error('stream() not scripted');
    },
    classifyError: () => ({ retryable: false, kind: 'other' as const }),
  } as unknown as LlmProvider;
}

const response = (content: ContentPart[], toolCall: boolean): LlmResponse => ({
  content,
  finishReason: toolCall ? 'tool_calls' : 'stop',
  providerFinishReason: toolCall ? 'tool_use' : 'end_turn',
  model: 'test',
  usage: { inputTokens: 10, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
});

function routineFrom(input: CreateRoutineInput): Routine {
  const now = new Date('2026-12-08T10:00:00Z');
  return {
    id: '11111111-2222-4333-8444-555555555555',
    tenant: input.tenant,
    userId: input.userId,
    name: input.name,
    cron: input.cron,
    prompt: input.prompt,
    channel: input.channel,
    chatRef: input.chatRef,
    status: 'active',
    timeoutMs: input.timeoutMs ?? 600_000,
    createdAt: now,
    updatedAt: now,
    lastRunAt: null,
    lastRunStatus: null,
    lastRunError: null,
  } as Routine;
}

/** One web chat turn in which the model creates a routine; returns what the
 *  store was asked to save. */
async function createRoutineInWebTurn(session: { accountId: string; clusterId: string } | undefined) {
  const created: CreateRoutineInput[] = [];
  const runner = {
    createRoutine: async (input: CreateRoutineInput) => {
      created.push(input);
      return routineFrom(input);
    },
  } as unknown as RoutineRunner;
  const tool = new ManageRoutineTool({
    runner,
    resolveContext: () => ({ tenant: 't', userId: CLUSTER, channel: 'web', chatRef: { sessionId: 's' } }),
  });
  const registry = new NativeToolRegistry();
  registry.register(MANAGE_ROUTINE_TOOL_NAME, {
    spec: manageRoutineToolSpec,
    handler: (input: unknown) => tool.handle(input),
  });
  const agentRuntime = new AgentRuntime({
    provider: scriptedProvider([
      response(
        [
          {
            type: 'tool_call',
            id: 'call-1',
            name: MANAGE_ROUTINE_TOOL_NAME,
            input: { action: 'create', name: 'weekly', cron: '0 9 * * 1', prompt: 'summary' },
          },
        ],
        true,
      ),
      response([{ type: 'text', text: 'Done.' }], false),
    ]),
    model: 'test',
    maxTokens: 1024,
    maxToolIterations: 3,
    domainTools: [],
    nativeToolRegistry: registry,
    // AGT-22 — a kernel capability is held only through its grant.
    grantedPluginIds: [kernelCapabilityGrantId('routines')],
  });
  await runAsWebSessionAccount(session, () =>
    agentRuntime.runTurn({ userMessage: 'make a weekly routine', userId: CLUSTER, origin: webAccountOrigin(CLUSTER), sessionScope: 's' }),
  );
  return created;
}

void describe('ADR 0424 §9 — the originator of a routine created in a web chat', () => {
  void it('is the session account, not the cluster id', async () => {
    const created = await createRoutineInWebTurn({ accountId: ACCOUNT, clusterId: CLUSTER });
    assert.equal(created.length, 1, 'the routine was created');
    const originator = created[0]!.originator as { accountUserId?: string } | null;
    assert.equal(originator?.accountUserId, ACCOUNT);
  });

  void it('carries no account when the session names another cluster', async () => {
    const created = await createRoutineInWebTurn({ accountId: ACCOUNT, clusterId: '0f0e0d0c-0b0a-4908-8706-050403020100' });
    assert.equal(created.length, 1);
    const originator = created[0]!.originator as { accountUserId?: string } | null;
    assert.equal(originator?.accountUserId, undefined);
  });
});
