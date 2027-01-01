/**
 * #2859 / ADR 0241 (PRV-21) — the routine-list smart card reads the RAW
 * `manage_routine` result. Under a privacy handle the model gets the
 * field-exempt copy without `_pendingRoutineList`; the card used to be parsed
 * from that copy, so with a shield installed `manage_routine list` yielded no
 * card. Pinned on both tool loops (non-streaming `runTurn`, streaming
 * `chatStream`), and the model copy still never carries the sidecar.
 */
import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import type { LlmProvider, LlmRequest, LlmResponse, LlmStreamEvent } from '@idaria/llm-provider';
import { NativeToolRegistry, type ChatStreamEvent } from '../../packages/harness-agent-runtime/src/index.js';
import type { PendingRoutineList } from '../../packages/harness-channel-sdk/src/chatAgent.js';
import { createPrivacyShieldService } from '../../packages/harness-plugin-privacy-shield/src/index.js';
import { AgentRuntime } from '../_helpers/kernelBuiltHoldersSrc.js';
import { runWithSeededDiscretion } from '../_helpers/kernelBootHandlesSrc.js';
import { readersOf, unionLabels } from '../../packages/harness-agent-runtime/src/discretion/labels.js';
import { kernelCapabilityGrantId } from '../../packages/harness-agent-runtime/src/kernelCapabilities.js';

const PROMPT = 'Schick Erika Mustermann jeden Morgen den Bericht';
const ROUTINE = {
  id: 'r1',
  name: 'Morgenbericht',
  cron: '0 7 * * *',
  prompt: PROMPT,
  status: 'active',
  lastRunAt: null,
  lastRunStatus: null,
};
const LIST_RESULT = JSON.stringify({
  action: 'list',
  count: 1,
  filter: 'all',
  totals: { all: 1, active: 1, paused: 0 },
  routines: [{ id: 'r1', name: 'Morgenbericht', cron: '0 7 * * *', status: 'active', prompt: PROMPT }],
  _pendingRoutineList: { filter: 'all', totals: { all: 1, active: 1, paused: 0 }, routines: [ROUTINE] },
});

const usage = { inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 } as const;

function toolCallResponse(): LlmResponse {
  return {
    content: [{ type: 'tool_call', id: 'use-1', name: 'manage_routine', input: { action: 'list' } }],
    finishReason: 'tool_calls',
    providerFinishReason: 'tool_use',
    model: 'test',
    usage,
  } as unknown as LlmResponse;
}

function textResponse(): LlmResponse {
  return {
    content: [{ type: 'text', text: 'Hier sind deine Routinen.' }],
    finishReason: 'stop',
    providerFinishReason: 'end_turn',
    model: 'test',
    usage,
  } as unknown as LlmResponse;
}

/**
 * Step 1 calls `manage_routine list`, step 2 answers; every request is kept.
 * `failAt` makes that step's model call throw (a degraded turn).
 */
function scriptedProvider(
  requests: string[],
  script?: { failAt?: number; steps?: Array<'tool' | 'text'>; onStep?: (step: number) => void },
): LlmProvider {
  let step = 0;
  const next = (req: LlmRequest): LlmResponse => {
    requests.push(JSON.stringify(req.messages));
    step += 1;
    script?.onStep?.(step);
    if (script?.failAt === step) throw new Error('model unreachable');
    const kind = script?.steps?.[step - 1] ?? (step === 1 ? 'tool' : 'text');
    return kind === 'tool' ? toolCallResponse() : textResponse();
  };
  return {
    id: 'anthropic',
    capabilities: {
      tools: true,
      vision: true,
      streaming: true,
      promptCaching: true,
      forcedToolChoice: true,
      parallelToolCalls: true,
    },
    complete: (req: LlmRequest) => Promise.resolve(next(req)),
    stream: (req: LlmRequest): AsyncIterable<LlmStreamEvent> => {
      const response = next(req);
      return {
        async *[Symbol.asyncIterator]() {
          yield { type: 'final', response } as LlmStreamEvent;
        },
      };
    },
    classifyError: () => ({ retryable: false, kind: 'other' as const }),
  } as unknown as LlmProvider;
}

function setup(
  withShield: boolean,
  script?: Parameters<typeof scriptedProvider>[1],
): { agentRuntime: AgentRuntime; requests: string[] } {
  const registry = new NativeToolRegistry();
  registry.register('manage_routine', {
    handler: () => Promise.resolve(LIST_RESULT),
    spec: {
      name: 'manage_routine',
      description: 'Manage routines',
      input_schema: { type: 'object' as const, properties: { action: { type: 'string' } }, required: [] },
    } as never,
  });
  const requests: string[] = [];
  const agentRuntime = new AgentRuntime({
    provider: scriptedProvider(requests, script),
    agentId: 'routines-2859',
    model: 'test',
    maxTokens: 1024,
    maxToolIterations: 3,
    domainTools: [],
    nativeToolRegistry: registry,
    // AGT-22 — a kernel capability is held only through its grant.
    grantedPluginIds: [kernelCapabilityGrantId('routines')],
    ...(withShield ? { privacyShield: () => createPrivacyShieldService({ readConfig: () => undefined }) } : {}),
  } as unknown as ConstructorParameters<typeof AgentRuntime>[0]);
  return { agentRuntime, requests };
}

function assertModelCopyWithoutSidecar(requests: readonly string[]): void {
  const afterTool = requests[1];
  assert.ok(afterTool, 'the model never saw the tool result');
  assert.ok(afterTool.includes('Morgenbericht'), 'the model copy lost the operational state');
  assert.ok(!afterTool.includes('_pendingRoutineList'), 'the sidecar reached the model');
  assert.ok(!afterTool.includes('Mustermann'), 'the routine prompt reached the model');
}

describe('#2859 — routine-list card under a privacy handle', () => {
  it('runTurn: the card comes from the raw result while the model gets the copy without it', async () => {
    const { agentRuntime, requests } = setup(true);

    const result = await agentRuntime.runTurn({ userMessage: 'Zeig meine Routinen', sessionScope: 's-2859-1' });

    assert.deepEqual(result.pendingRoutineList?.routines, [ROUTINE]);
    assertModelCopyWithoutSidecar(requests);
  });

  it('chatStream: the done block carries the card from the raw result', async () => {
    const { agentRuntime, requests } = setup(true);
    const events: ChatStreamEvent[] = [];

    for await (const event of agentRuntime.chatStream({ userMessage: 'Zeig meine Routinen', sessionScope: 's-2859-2' })) {
      events.push(event);
    }

    const done = events.find((e) => e.type === 'done') as Extract<ChatStreamEvent, { type: 'done' }> | undefined;
    assert.ok(done, 'no done event');
    // The streamed `done` carries the card at runtime (the agent runtime
    // spreads it in), but the event type does not declare the field.
    const card = (done as { pendingRoutineList?: PendingRoutineList }).pendingRoutineList;
    assert.deepEqual(card?.routines, [ROUTINE]);
    assertModelCopyWithoutSidecar(requests);
  });

  it('control — without a shield the card is still produced', async () => {
    const { agentRuntime } = setup(false);

    const result = await agentRuntime.runTurn({ userMessage: 'Zeig meine Routinen', sessionScope: 's-2859-3' });

    assert.deepEqual(result.pendingRoutineList?.routines, [ROUTINE]);
  });
});

describe('#3027 — the routine-list card stays in its own turn and its own room', () => {
  it('a turn that failed after listing routines leaves no card for the next turn', async () => {
    // Turn 1: list (step 1), then the model call fails (step 2). Turn 2: text (step 3).
    const { agentRuntime } = setup(true, { failAt: 2, steps: ['tool', 'text', 'text'] });

    await agentRuntime.runTurn({ userMessage: 'Zeig meine Routinen', sessionScope: 's-3027-1' }).catch(() => undefined);
    const next = await agentRuntime.runTurn({ userMessage: 'Danke', sessionScope: 's-3027-2' });

    assert.equal(next.pendingRoutineList, undefined, "another turn received the failed turn's routine card");
  });

  it('a room where someone may not know personal fields gets no card', async () => {
    const seed = (fieldClasses: string[]) => ({
      agentSlug: 'routines-2859',
      contextKey: 'web:room-3027',
      readers: readersOf(['a']),
      labels: unionLabels([]),
      fieldClasses,
    });

    const withheld = await runWithSeededDiscretion(seed([]), () =>
      setup(true).agentRuntime.runTurn({ userMessage: 'Zeig meine Routinen', sessionScope: 's-3027-3' }),
    );
    assert.equal(withheld.pendingRoutineList, undefined, 'the routine prompts reached a room without the right');

    const entitled = await runWithSeededDiscretion(seed(['personal']), () =>
      setup(true).agentRuntime.runTurn({ userMessage: 'Zeig meine Routinen', sessionScope: 's-3027-4' }),
    );
    assert.deepEqual(entitled.pendingRoutineList?.routines, [ROUTINE], 'control: an entitled room keeps the card');
  });

  it('a room that loses the personal right after the list was taken gets no card at release (#3027)', async () => {
    // The seed's class list is read on every check; emptying it before the
    // second model call is a reader without the right joining mid-turn.
    const fieldClasses = ['personal'];
    const { agentRuntime } = setup(true, {
      onStep: (step) => {
        if (step === 2) fieldClasses.length = 0;
      },
    });
    const seed = {
      agentSlug: 'routines-2859',
      contextKey: 'web:room-3027b',
      readers: readersOf(['a']),
      labels: unionLabels([]),
      fieldClasses,
    };

    const result = await runWithSeededDiscretion(seed, () =>
      agentRuntime.runTurn({ userMessage: 'Zeig meine Routinen', sessionScope: 's-3027-5' }),
    );

    assert.equal(result.pendingRoutineList, undefined, 'the card was released to a room that lost the right');
  });

  it('chatStream: a room that loses the personal right during the completion waits gets no card in done (#3027)', async () => {
    // Auto-promotion is the last wait before `done`; emptying the class list
    // there is a reader without the right joining after the answer was written.
    const run = async (revoke: boolean, scope: string) => {
      const fieldClasses = ['personal'];
      const { agentRuntime } = setup(true);
      (agentRuntime as unknown as { maybePromoteTurn: () => Promise<undefined> }).maybePromoteTurn = () => {
        if (revoke) fieldClasses.length = 0;
        return Promise.resolve(undefined);
      };
      const seed = {
        agentSlug: 'routines-2859',
        contextKey: `web:${scope}`,
        readers: readersOf(['a']),
        labels: unionLabels([]),
        fieldClasses,
      };
      const events: ChatStreamEvent[] = [];
      await runWithSeededDiscretion(seed, async () => {
        for await (const event of agentRuntime.chatStream({ userMessage: 'Zeig meine Routinen', sessionScope: scope })) {
          events.push(event);
        }
      });
      const done = events.find((e) => e.type === 'done');
      assert.ok(done, 'no done event');
      return (done as { pendingRoutineList?: PendingRoutineList }).pendingRoutineList;
    };

    assert.equal(await run(true, 's-3027-6'), undefined, 'the card was released after the right was lost');
    assert.deepEqual((await run(false, 's-3027-7'))?.routines, [ROUTINE], 'control: an unchanged room keeps the card');
  });
});
