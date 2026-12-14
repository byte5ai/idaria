/**
 * #2217 / ADR 0043 — `ChatTurnInput.toolsOff`: a turn the model answers
 * without any tool. Both tool loops send no tool definitions and say so in the
 * per-turn hint; a tool call the model emits anyway is never dispatched.
 */
import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import { isChatTurnError } from '../../packages/harness-channel-sdk/src/chatTurnError.js';
import { turnFailureCauseOf } from '../../packages/harness-agent-runtime/src/turnFailure.js';
import { causeOf } from '../_helpers/turnFailureCause.js';

import type {
  LlmProvider,
  LlmRequest,
  LlmResponse,
  LlmStreamEvent,
} from '@idaria/llm-provider';
import {
  ClarifyingQuestionTool,
  NativeToolRegistry,
  type TurnAnnotation,
  type TurnHookPoint,
  type TurnHookRunner,
} from '../../packages/harness-agent-runtime/src/index.js';
import {
  TOOLS_OFF_DIRECTIVE,
  ToolsOffViolationError,
  assertNoToolUseInToolsOffTurn,
} from '../../packages/harness-agent-runtime/src/toolsOffTurn.js';
import { withCorrectionHint } from '../../packages/harness-agent-runtime/src/factCheckEnforceStream.js';
import { AgentRuntime } from '../_helpers/kernelBuiltHoldersSrc.js';

const usage = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };

const textResponse: LlmResponse = {
  content: [{ type: 'text', text: 'done' }],
  finishReason: 'stop',
  providerFinishReason: 'end_turn',
  model: 'test',
  usage,
} as unknown as LlmResponse;

const toolUseResponse: LlmResponse = {
  content: [{ type: 'tool_call', id: 'tu_1', name: 'ask_user_choice', input: {} }],
  finishReason: 'tool_use',
  providerFinishReason: 'tool_use',
  model: 'test',
  usage,
} as unknown as LlmResponse;

function recordingProvider(seen: LlmRequest[], response: LlmResponse = textResponse): LlmProvider {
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
    complete: async (req: LlmRequest): Promise<LlmResponse> => {
      seen.push(req);
      return response;
    },
    stream: (req: LlmRequest): AsyncIterable<LlmStreamEvent> => {
      seen.push(req);
      return {
        async *[Symbol.asyncIterator]() {
          yield { type: 'final', response } as LlmStreamEvent;
        },
      };
    },
    classifyError: () => ({ retryable: false, kind: 'other' as const }),
  } as unknown as LlmProvider;
}

function agentRuntimeWith(
  seen: LlmRequest[],
  response?: LlmResponse,
  turnHookRegistry?: TurnHookRunner,
): AgentRuntime {
  return new AgentRuntime({
    ...(turnHookRegistry ? { turnHookRegistry } : {}),
    provider: recordingProvider(seen, response),
    model: 'test',
    maxTokens: 1024,
    maxToolIterations: 5,
    domainTools: [],
    nativeToolRegistry: new NativeToolRegistry(),
    clarifyingQuestionTool: new ClarifyingQuestionTool(),
  });
}

const systemText = (request: LlmRequest): string => JSON.stringify(request.system ?? '');

describe('toolsOff turns (#2217)', () => {
  it('a normal turn offers tools — the baseline the flag removes', async () => {
    const seen: LlmRequest[] = [];
    await agentRuntimeWith(seen).chat({ userMessage: 'go' });
    assert.ok((seen[0]?.tools ?? []).length > 0, 'baseline turn offered no tools');
    assert.equal(systemText(seen[0]!).includes('TURN OHNE WERKZEUGE'), false);
  });

  it('buffered loop: no tool definitions, and the turn is told so', async () => {
    const seen: LlmRequest[] = [];
    const answer = await agentRuntimeWith(seen).chat({ userMessage: 'go', toolsOff: true });
    assert.equal(answer.text.includes('done'), true);
    assert.ok(seen.length > 0);
    for (const request of seen) {
      assert.deepEqual(request.tools ?? [], []);
      assert.equal(request.toolChoice, undefined);
    }
    assert.ok(systemText(seen[0]!).includes('TURN OHNE WERKZEUGE'));
  });

  it('streaming loop: no tool definitions, and the turn is told so', async () => {
    const seen: LlmRequest[] = [];
    for await (const _ev of agentRuntimeWith(seen).chatStream({ userMessage: 'go', toolsOff: true })) {
      // drain
    }
    assert.ok(seen.length > 0);
    for (const request of seen) assert.deepEqual(request.tools ?? [], []);
    assert.ok(systemText(seen[0]!).includes('TURN OHNE WERKZEUGE'));
  });

  it('a tool call the model sends anyway is refused, never dispatched', async () => {
    const seen: LlmRequest[] = [];
    await assert.rejects(
      agentRuntimeWith(seen, toolUseResponse).chat({ userMessage: 'go', toolsOff: true }),
      // ADR-0404 — `chat()` rejects with a ChatTurnError; the class is its cause.
      (err: unknown) => {
        const cause = (err as { cause?: unknown }).cause;
        return isChatTurnError(err) && (cause instanceof ToolsOffViolationError || /without tools/.test(String(cause)));
      },
    );
    assert.equal(seen.length, 1, 'no second request: nothing was dispatched to answer');
  });

  it('streaming: a tool call the model sends anyway is refused, never dispatched', async () => {
    const seen: LlmRequest[] = [];
    let refused = false;
    try {
      for await (const ev of agentRuntimeWith(seen, toolUseResponse).chatStream({ userMessage: 'go', toolsOff: true })) {
        // ADR-0404 — the refusal is the event's server-side cause.
        if (ev.type === 'error' && /without tools/.test(String(causeOf(turnFailureCauseOf(ev))))) refused = true;
      }
    } catch (err) {
      refused = err instanceof ToolsOffViolationError || /without tools/.test(String(err));
    }
    assert.ok(refused, 'the tool call was not refused');
    assert.equal(seen.length, 1, 'no second request: nothing was dispatched to answer');
  });

  it('fires no onBeforeTurn hook: the plan-runner writes no Plan for it', async () => {
    const points: TurnHookPoint[] = [];
    const runner: TurnHookRunner = {
      async run(point): Promise<TurnAnnotation[]> {
        points.push(point);
        return [];
      },
    };
    await agentRuntimeWith([], undefined, runner).chat({ userMessage: 'go', toolsOff: true });
    for await (const _ev of agentRuntimeWith([], undefined, runner).chatStream({ userMessage: 'go', toolsOff: true })) {
      // drain
    }
    assert.equal(points.includes('onBeforeTurn'), false, points.join(', '));
    // The baseline does fire it, so the assertion above means something.
    await agentRuntimeWith([], undefined, runner).chat({ userMessage: 'go' });
    assert.ok(points.includes('onBeforeTurn'));
  });
});

describe('toolsOffTurn helpers', () => {
  it('the guard only bites in a tool-less turn with a tool call', () => {
    assert.doesNotThrow(() => assertNoToolUseInToolsOffTurn({ toolsOff: true }, []));
    assert.doesNotThrow(() => assertNoToolUseInToolsOffTurn({}, [{ name: 'x' }]));
    assert.throws(() => assertNoToolUseInToolsOffTurn({ toolsOff: true }, [{ name: 'x' }]), ToolsOffViolationError);
  });

  it('the fact check retry keeps the turn tool-less', () => {
    const retry = withCorrectionHint({ userMessage: 'x', toolsOff: true }, 'Korrektur');
    assert.equal(retry.toolsOff, true);
  });

  it('the directive is static prose', () => {
    assert.ok(TOOLS_OFF_DIRECTIVE.startsWith('# TURN OHNE WERKZEUGE'));
  });
});
