/**
 * A channel that keeps its own chat history replays the answer it delivered.
 * After a `v4_render_answer` turn that is the server-rendered table, with the
 * values the digest hid from the turn's model. The free-text mask of a
 * replayed answer keeps titles, excerpts, amounts and dates, so the next
 * turn's model would read them. The runtime replaces a replayed rendered
 * answer by its model view.
 *
 * REAL `AgentRuntime` and REAL privacy-shield service over a scripted model:
 * turn 1 fetches hits and renders them, turn 2 replays what turn 1 returned.
 * All values are synthetic.
 */

import { strict as assert } from 'node:assert';
import { beforeEach, describe, it } from 'node:test';

import type { LlmProvider, LlmResponse } from '@idaria/llm-provider';
import type { PrivacyShieldService } from '@idaria/plugin-api';
import { NativeToolRegistry, today, turnContext } from '@idaria/orchestrator';
import { renderedAnswerReplay } from '@idaria/orchestrator-extras';
import { createPrivacyShieldService } from '@idaria/plugin-privacy-shield/dist/index.js';
import { AgentRuntime } from '../_helpers/kernelBuiltHolders.js';

const HITS = [
  {
    title: 'Gasthof Zur Probe, Testdorf',
    content: 'Ab 66 $ pro Nacht, 72 $ gesamt. Am Mustergrund 8, Testdorf. Es gibt 803 Unterkünfte.',
  },
  {
    title: 'Pension Beispielblick',
    content: 'Zimmer vom 03.02.2027 bis 05.02.2027 für 2.873,19 € buchbar.',
  },
];
const SCOPE = 'telegram:chat-4711';

const usage = { inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 } as const;

function toolCall(id: string, name: string, input: unknown): LlmResponse {
  return {
    content: [{ type: 'tool_call', id, name, input }],
    finishReason: 'tool_calls',
    providerFinishReason: 'tool_use',
    model: 'test',
    usage,
  } as unknown as LlmResponse;
}

function text(t: string): LlmResponse {
  return {
    content: [{ type: 'text', text: t }],
    finishReason: 'stop',
    providerFinishReason: 'end_turn',
    model: 'test',
    usage,
  } as unknown as LlmResponse;
}

/** Turn 1: search → render the dataset as a table → stop. Turn 2: answer. */
function scriptedProvider(): { provider: LlmProvider; requests: unknown[] } {
  const requests: unknown[] = [];
  let step = 0;
  const next = (request: { messages?: unknown[] }): LlmResponse => {
    requests.push(request);
    step += 1;
    if (step === 1) return toolCall('use-1', 'find_hotels', {});
    if (step === 2) {
      const datasetId = /ds_[0-9a-f-]+/.exec(JSON.stringify(request.messages))?.[0];
      assert.ok(datasetId, 'the model was handed a datasetId');
      return toolCall('use-2', 'v4_render_answer', {
        datasetId,
        columns: ['title', 'content'],
        format: 'table',
        prose: 'Hier sind die Treffer.',
      });
    }
    if (step === 3) return text('Fertig.');
    return text('Das kann ich in den Treffern nicht sehen.');
  };
  const provider = {
    id: 'anthropic',
    capabilities: {
      tools: true,
      vision: true,
      streaming: true,
      promptCaching: true,
      forcedToolChoice: true,
      parallelToolCalls: true,
    },
    complete: (request: { messages?: unknown[] }) => Promise.resolve(next(request)),
    stream: (request: { messages?: unknown[] }) => {
      const response = next(request);
      return {
        async *[Symbol.asyncIterator]() {
          yield { type: 'final', response };
        },
      };
    },
    classifyError: () => ({ retryable: false, kind: 'other' as const }),
  };
  return { provider: provider as unknown as LlmProvider, requests };
}

function registry(): NativeToolRegistry {
  const r = new NativeToolRegistry();
  r.register('find_hotels', {
    agentId: '@test/tools',
    handler: () => Promise.resolve(JSON.stringify(HITS)),
    spec: {
      name: 'find_hotels',
      description: 'Hotel hits',
      input_schema: { type: 'object' as const, properties: {}, required: [] },
    } as never,
    domain: 'web.search',
  });
  return r;
}

function runtime(): { agentRuntime: AgentRuntime; requests: unknown[] } {
  const service: PrivacyShieldService = createPrivacyShieldService();
  const { provider, requests } = scriptedProvider();
  const agentRuntime = new AgentRuntime({
    provider,
    model: 'test',
    maxTokens: 1024,
    maxToolIterations: 4,
    domainTools: [],
    nativeToolRegistry: registry(),
    privacyShield: () => service,
  } as ConstructorParameters<typeof AgentRuntime>[0]);
  return { agentRuntime, requests };
}

function inTurn<T>(body: () => Promise<T>): Promise<T> {
  return turnContext.run({ turnId: '', turnDate: today() }, body);
}

interface Rendered {
  readonly answer: string;
  readonly hidden: readonly string[];
}

async function renderTurn(agentRuntime: AgentRuntime): Promise<Rendered> {
  const first = await inTurn(() =>
    agentRuntime.runTurn({ userMessage: 'Such Hotels in Testdorf.', sessionScope: SCOPE }),
  );
  assert.equal(first.answerSource, 'privacy-render');
  const hidden = first.maskedValues ?? [];
  assert.ok(hidden.length > 0, 'the render showed values the model never saw');
  for (const value of hidden) assert.ok(first.answer.includes(value), 'the person reads the real values');
  return { answer: first.answer, hidden };
}

function followUp(answer: string) {
  return {
    userMessage: 'Welchen Preis hat der Gasthof? Nur aus den Treffern oben.',
    sessionScope: SCOPE,
    // What a channel stores: the delivered text, with a note of its own.
    priorTurns: [
      {
        userMessage: 'Such Hotels in Testdorf.',
        assistantAnswer: `${answer}\n\nEine Datei konnte nicht zugestellt werden.`,
      },
    ],
  };
}

function assertHiddenStaysHidden(requests: readonly unknown[], hidden: readonly string[]): void {
  const wire = JSON.stringify(requests);
  for (const value of hidden) {
    assert.equal(wire.includes(JSON.stringify(value).slice(1, -1)), false, `"${value}" reached the model`);
  }
  for (const literal of ['66 $', '72 $', 'Mustergrund', '803', '03.02.2027', '2.873,19']) {
    assert.equal(wire.includes(literal), false, `"${literal}" reached the model`);
  }
}

describe('a replayed server-rendered answer reaches the model as its model view', () => {
  beforeEach(() => renderedAnswerReplay.clear());

  it('buffered: the follow-up turn carries no value the digest hid', async () => {
    const { agentRuntime, requests } = runtime();
    const { answer, hidden } = await renderTurn(agentRuntime);
    assertHiddenStaysHidden(requests, hidden);

    const before = requests.length;
    await inTurn(() => agentRuntime.runTurn(followUp(answer)));
    const second = requests.slice(before);
    assert.ok(second.length > 0, 'the follow-up turn asked the model');
    assertHiddenStaysHidden(second, hidden);
    const wire = JSON.stringify(second);
    assert.ok(wire.includes('Hier sind die Treffer.'), 'the prose the model wrote is replayed');
    assert.ok(wire.includes('[masked]'), 'the masked cells are replayed as placeholders');
    assert.ok(wire.includes('Eine Datei konnte nicht zugestellt werden.'), "the channel's own note stays");
    assert.ok(wire.includes('Kernel-Hinweis: frühere Antworten'), 'the model is told why cells are placeholders');
  });

  it('streaming: the same', async () => {
    const { agentRuntime, requests } = runtime();
    const { answer, hidden } = await renderTurn(agentRuntime);
    const before = requests.length;
    await inTurn(async () => {
      for await (const _event of agentRuntime.chatStream(followUp(answer))) {
        // drained
      }
    });
    const second = requests.slice(before);
    assert.ok(second.length > 0);
    assertHiddenStaysHidden(second, hidden);
    assert.ok(JSON.stringify(second).includes('[masked]'));
  });

  it('a streamed render is remembered like a buffered one', async () => {
    const { agentRuntime, requests } = runtime();
    let answer = '';
    await inTurn(async () => {
      for await (const event of agentRuntime.chatStream({ userMessage: 'Such Hotels in Testdorf.', sessionScope: SCOPE })) {
        if (event.type === 'done') answer = event.answer;
      }
    });
    assert.ok(answer.includes('Gasthof Zur Probe'), answer);
    const before = requests.length;
    await inTurn(() => agentRuntime.runTurn(followUp(answer)));
    assertHiddenStaysHidden(requests.slice(before), ['Gasthof Zur Probe, Testdorf']);
  });

  it('MUTATION CHECK: without the record the replayed table reaches the model', async () => {
    const { agentRuntime, requests } = runtime();
    const { answer } = await renderTurn(agentRuntime);
    renderedAnswerReplay.clear();
    const before = requests.length;
    await inTurn(() => agentRuntime.runTurn(followUp(answer)));
    assert.ok(JSON.stringify(requests.slice(before)).includes('66 $'), 'the free-text mask keeps amounts');
  });
});
