/**
 * ADR-0404 — a turn ends in exactly one of three ways, on BOTH paths:
 *
 * | Outcome                               | chatStream()                          | chat()                                   |
 * |---------------------------------------|---------------------------------------|------------------------------------------|
 * | answer                                | `done`                                | resolves with the answer                 |
 * | tool committed, a later step threw    | `done` + degraded/committedTools/ref  | resolves with the same fields + notice   |
 * | failed, nothing committed             | `error` + correlationId + stage       | rejects with `ChatTurnError`             |
 *
 * One table of scripted turns runs through both entry points and the results
 * are checked against each other. Imported from SOURCE (not the dist barrel)
 * so a change in `src/` is never tested against stale build output.
 */
import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import type { LlmProvider, LlmResponse, LlmStreamEvent } from '@idaria/llm-provider';
import type { ChatStreamEvent, ChatTurnInput, ChatTurnResult } from '../../packages/harness-channel-sdk/src/chatAgent.js';
import type { SemanticAnswer } from '../../packages/harness-channel-sdk/src/outgoing.js';
import {
  CHAT_TURN_ERROR_CODE,
  ChatTurnError,
  isChatTurnError,
} from '../../packages/harness-channel-sdk/src/chatTurnError.js';
import { NativeToolRegistry } from '../../packages/harness-agent-runtime/src/nativeToolRegistry.js';
import {
  PrimaryModelUnavailableError,
  PromptMaskBlockedError,
} from '../../packages/harness-agent-runtime/src/agentRuntime.js';
import { ToolReplayAbortError } from '../../packages/harness-agent-runtime/src/reentryAbandonment.js';
import { ToolReplayLedger } from '../../packages/harness-agent-runtime/src/toolReplayLedger.js';
import type { SessionLogEntry } from '../../packages/harness-agent-runtime/src/sessionLogger.js';
import { turnFailureCauseOf } from '../../packages/harness-agent-runtime/src/turnFailure.js';
import { AgentRuntime } from '../_helpers/kernelBuiltHoldersSrc.js';

type Step =
  | { readonly tools: readonly string[] }
  | { readonly text: string }
  | { readonly throws: Error };

const capabilities = {
  tools: true,
  vision: true,
  streaming: true,
  promptCaching: true,
  forcedToolChoice: true,
  parallelToolCalls: true,
} as const;

const usage = { inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 };

let callSeq = 0;

function responseOf(step: Exclude<Step, { throws: Error }>): LlmResponse {
  if ('text' in step) {
    return {
      content: [{ type: 'text', text: step.text }],
      finishReason: 'stop',
      providerFinishReason: 'end_turn',
      model: 'test',
      usage,
    } as unknown as LlmResponse;
  }
  return {
    content: step.tools.map((name) => ({ type: 'tool_call', id: `use-${String(++callSeq)}`, name, input: {} })),
    finishReason: 'tool_calls',
    providerFinishReason: 'tool_use',
    model: 'test',
    usage,
  } as unknown as LlmResponse;
}

/** One script, served by `complete()` (chat) and `stream()` (chatStream). */
function scriptedProvider(steps: readonly Step[]): LlmProvider {
  let idx = 0;
  const next = (): Step => {
    const step = steps[idx];
    idx += 1;
    if (!step) throw new Error(`no scripted step ${String(idx)}`);
    return step;
  };
  return {
    id: 'anthropic',
    capabilities,
    complete: async (): Promise<LlmResponse> => {
      const step = next();
      if ('throws' in step) throw step.throws;
      return responseOf(step);
    },
    stream: (): AsyncIterable<LlmStreamEvent> => {
      const step = next();
      return {
        async *[Symbol.asyncIterator]() {
          if ('throws' in step) throw step.throws;
          if ('text' in step) yield { type: 'text_delta', text: step.text } as LlmStreamEvent;
          yield { type: 'final', response: responseOf(step) } as LlmStreamEvent;
        },
      };
    },
    classifyError: () => ({ retryable: false, kind: 'other' as const }),
  } as unknown as LlmProvider;
}

function registry(): NativeToolRegistry {
  const r = new NativeToolRegistry();
  const spec = (name: string) =>
    ({ name, description: name, input_schema: { type: 'object', properties: {}, required: [] } }) as never;
  r.register('tool_a', { agentId: '@test/tools', handler: async () => 'a-done', spec: spec('tool_a') });
  r.register('tool_b', { agentId: '@test/tools', handler: async () => 'b-done', spec: spec('tool_b') });
  r.register('tool_bad', { agentId: '@test/tools', handler: async () => 'Error: refused', spec: spec('tool_bad') });
  return r;
}

function build(steps: readonly Step[], logged: SessionLogEntry[], maxToolIterations = 5): AgentRuntime {
  return new AgentRuntime({
    provider: scriptedProvider(steps),
    model: 'test',
    maxTokens: 1024,
    maxToolIterations,
    domainTools: [],
    nativeToolRegistry: registry(),
    sessionLogger: {
      log: async (entry: SessionLogEntry) => {
        logged.push(entry);
        return { turnExternalId: `turn:${entry.scope}:stub` };
      },
    } as never,
  });
}

async function captureErrors<T>(fn: () => Promise<T>): Promise<{ value: T; lines: string[] }> {
  const lines: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]): void => {
    lines.push(args.map((a) => (typeof a === 'string' ? a : String(a))).join(' '));
  };
  try {
    return { value: await fn(), lines };
  } finally {
    console.error = original;
  }
}

type ChatOutcome = { readonly answer: SemanticAnswer } | { readonly error: unknown };

async function viaChat(steps: readonly Step[], input: ChatTurnInput, max?: number) {
  const logged: SessionLogEntry[] = [];
  const orch = build(steps, logged, max);
  const { value, lines } = await captureErrors(async (): Promise<ChatOutcome> => {
    try {
      return { answer: await orch.chat(input) };
    } catch (error) {
      return { error };
    }
  });
  return { outcome: value, lines, logged };
}

async function viaStream(steps: readonly Step[], input: ChatTurnInput, max?: number) {
  const logged: SessionLogEntry[] = [];
  const orch = build(steps, logged, max);
  const { value } = await captureErrors(async () => {
    const events: ChatStreamEvent[] = [];
    for await (const ev of orch.chatStream(input)) events.push(ev);
    return events;
  });
  const terminal = value.filter((e) => e.type === 'done' || e.type === 'error');
  assert.equal(terminal.length, 1, 'the stream ends in exactly one done or error');
  return { terminal: terminal[0]!, logged };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DE = 'Bitte lege jetzt die beiden Widgets für das Team an';
const EN = 'Please create the two widgets for the team right now';

describe('ADR-0404 — chat() and chatStream() end a turn the same way', () => {
  it('answer: both deliver the answer', async () => {
    const steps: Step[] = [{ text: 'Erledigt.' }];
    const chat = await viaChat(steps, { userMessage: DE, sessionScope: 's-answer' });
    const stream = await viaStream(steps, { userMessage: DE, sessionScope: 's-answer' });
    assert.ok('answer' in chat.outcome);
    if ('answer' in chat.outcome) {
      assert.match(chat.outcome.answer.text, /^Erledigt\./);
      assert.equal(chat.outcome.answer.degraded, undefined);
    }
    assert.equal(stream.terminal.type, 'done');
  });

  for (const [lang, message, notice] of [
    ['de', DE, /^Dieser Turn wurde nicht abgeschlossen\./],
    ['en', EN, /^This turn did not finish\./],
  ] as const) {
    it(`degraded (${lang}): a committed tool, then a throw — same fields, localized notice, marker persisted`, async () => {
      const steps: Step[] = [
        { tools: ['tool_a', 'tool_b'] },
        { tools: ['tool_a', 'tool_bad'] },
        { throws: new Error('provider exploded') },
      ];
      const input = { userMessage: message, sessionScope: `s-degraded-${lang}` };
      const chat = await viaChat(steps, input);
      const stream = await viaStream(steps, input);

      assert.ok('answer' in chat.outcome, 'chat() must resolve, not reject, after a committed tool (#506)');
      if (!('answer' in chat.outcome)) return;
      const answer = chat.outcome.answer;
      assert.equal(answer.degraded, true);
      // Distinct, first-commit order; the failed `tool_bad` never counts.
      assert.deepEqual(answer.committedTools, ['tool_a', 'tool_b']);
      assert.match(answer.correlationId ?? '', UUID);
      assert.match(answer.text, notice);
      assert.ok(answer.text.includes('tool_a, tool_b'));
      assert.ok(answer.text.includes(answer.correlationId!), 'the notice carries the reference');
      assert.doesNotMatch(answer.text, /<turn-incomplete|provider exploded/);

      assert.equal(stream.terminal.type, 'done');
      if (stream.terminal.type !== 'done') return;
      assert.equal(stream.terminal.degraded, true);
      assert.deepEqual(stream.terminal.committedTools, answer.committedTools);
      // The event's run trace goes out without the failure text; the cause
      // rides the event for server-side readers only.
      assert.doesNotMatch(JSON.stringify(stream.terminal), /provider exploded/);
      assert.equal((turnFailureCauseOf(stream.terminal) as Error).message, 'provider exploded');
      assert.match(stream.terminal.correlationId ?? '', UUID);
      assert.match(stream.terminal.answer, notice);

      // Both paths persist the language-free marker, not the notice.
      for (const logged of [chat.logged, stream.logged]) {
        assert.equal(logged.length, 1);
        assert.match(logged[0]!.assistantAnswer, /^<turn-incomplete tools="tool_a,tool_b" ref="[0-9a-f-]+"><\/turn-incomplete>$/);
      }
    });
  }

  it('failed (model): chat() rejects with ChatTurnError, the stream yields error — same stage, reference logged', async () => {
    const original = new Error(
      'upstream 500: write to ops@example.com, see https://internal.example/trace?id=9 token sk-ant-SECRET123',
    );
    const steps: Step[] = [{ throws: original }];
    const input = { userMessage: DE, sessionScope: 's-fail-model' };
    const chat = await viaChat(steps, input);
    const stream = await viaStream(steps, input);

    assert.ok('error' in chat.outcome);
    if (!('error' in chat.outcome)) return;
    const err = chat.outcome.error;
    // Recognised by its brand: this test holds the SDK's source copy while
    // the kernel threw from its build copy, which is exactly why adapters
    // must never use `instanceof` (ADR-0404, Feature detection).
    assert.ok(isChatTurnError(err));
    assert.ok(err instanceof Error);
    assert.equal(err.code, CHAT_TURN_ERROR_CODE);
    assert.equal(err.stage, 'model');
    assert.match(err.correlationId ?? '', UUID);
    assert.equal((err as Error & { cause?: unknown }).cause, original, 'the original rides `cause`');
    for (const leaked of ['upstream', 'example', 'sk-ant', 'SECRET', 'ops@']) {
      assert.ok(!err.message.includes(leaked), `message leaks "${leaked}": ${err.message}`);
    }
    assert.ok(err.message.includes(err.correlationId!));
    assert.ok(
      chat.lines.some((l) => l.includes(`turn failed (correlationId=${err.correlationId})`) && l.includes('upstream 500')),
      'the server log keeps the original under the reference',
    );
    assert.equal(chat.logged.length, 0, 'a failed turn persists nothing');

    assert.equal(stream.terminal.type, 'error');
    if (stream.terminal.type !== 'error') return;
    assert.equal(stream.terminal.stage, 'model');
    assert.match(stream.terminal.correlationId ?? '', UUID);
    // The stream's `message` is the public sentence (stage + reference) in
    // the turn's language, never the thrown text — on the wire as well.
    assert.match(stream.terminal.message, /^Deine Anfrage ist fehlgeschlagen\. Es wurde keine Aktion abgeschlossen\. Der Aufruf beim KI-Anbieter/);
    assert.ok(stream.terminal.message.endsWith(`Referenz: ${stream.terminal.correlationId}`));
    const wire = JSON.stringify(stream.terminal);
    for (const leaked of ['upstream', 'example', 'sk-ant', 'SECRET', 'ops@']) {
      assert.ok(!wire.includes(leaked), `the event leaks "${leaked}": ${wire}`);
    }
    // Server-side readers (the status card) still reach the original.
    const cause = turnFailureCauseOf(stream.terminal);
    assert.ok(isChatTurnError(cause));
    assert.equal((cause as Error & { cause?: unknown }).cause, original);
  });

  it('failed, English turn: the stream message is the English sentence', async () => {
    const steps: Step[] = [{ throws: new Error('boom at https://internal.example') }];
    const stream = await viaStream(steps, { userMessage: EN, sessionScope: 's-fail-en' });
    assert.equal(stream.terminal.type, 'error');
    if (stream.terminal.type !== 'error') return;
    assert.match(stream.terminal.message, /^Your request failed\. No action was completed\. /);
    assert.ok(stream.terminal.message.endsWith(`Reference: ${stream.terminal.correlationId}`));
    assert.doesNotMatch(stream.terminal.message, /boom|example/);
  });

  it('failed (internal): a throw outside the model call is stage internal on both paths', async () => {
    // A tool-less turn whose model still sends a tool call (#2217).
    const steps: Step[] = [{ tools: ['tool_a'] }];
    const input = { userMessage: DE, sessionScope: 's-fail-internal', toolsOff: true };
    const chat = await viaChat(steps, input);
    const stream = await viaStream(steps, input);
    assert.ok('error' in chat.outcome && isChatTurnError(chat.outcome.error));
    if ('error' in chat.outcome && isChatTurnError(chat.outcome.error)) {
      assert.equal(chat.outcome.error.stage, 'internal');
    }
    assert.equal(stream.terminal.type, 'error');
    if (stream.terminal.type === 'error') assert.equal(stream.terminal.stage, 'internal');
  });

  it('failed (limit): the iteration cap with nothing committed is stage limit on both paths', async () => {
    const steps: Step[] = [{ tools: ['tool_bad'] }, { tools: ['tool_bad'] }];
    const input = { userMessage: DE, sessionScope: 's-fail-limit' };
    const chat = await viaChat(steps, input, 2);
    const stream = await viaStream(steps, input, 2);
    assert.ok('error' in chat.outcome && isChatTurnError(chat.outcome.error));
    if ('error' in chat.outcome && isChatTurnError(chat.outcome.error)) {
      assert.equal(chat.outcome.error.stage, 'limit');
    }
    assert.equal(stream.terminal.type, 'error');
    if (stream.terminal.type === 'error') assert.equal(stream.terminal.stage, 'limit');
  });

  it('limit after a committed tool is degraded on both paths', async () => {
    const steps: Step[] = [{ tools: ['tool_a'] }, { tools: ['tool_bad'] }];
    const input = { userMessage: DE, sessionScope: 's-limit-degraded' };
    const chat = await viaChat(steps, input, 2);
    const stream = await viaStream(steps, input, 2);
    assert.ok('answer' in chat.outcome);
    if ('answer' in chat.outcome) assert.deepEqual(chat.outcome.answer.committedTools, ['tool_a']);
    assert.equal(stream.terminal.type, 'done');
    if (stream.terminal.type === 'done') assert.deepEqual(stream.terminal.committedTools, ['tool_a']);
  });
});

describe('ADR-0404 — the wrap covers the whole turn', () => {
  it('a throw before the turn scope opens (inbound screening) rejects branded, without its text', async () => {
    const orch = build([{ text: 'unused' }], []);
    (orch as unknown as { screenInboundTurn: () => Promise<never> }).screenInboundTurn = () =>
      Promise.reject(new Error('detector 503 at https://pii.internal.example token sk-live-1'));
    const { value } = await captureErrors(async () => {
      try {
        await orch.chat({ userMessage: DE, sessionScope: 's-early' });
        return undefined;
      } catch (err) {
        return err;
      }
    });
    assert.ok(isChatTurnError(value));
    if (isChatTurnError(value)) {
      assert.equal(value.stage, 'internal');
      assert.match(value.correlationId ?? '', UUID);
      assert.doesNotMatch(value.message, /detector|internal\.example|sk-live/);
    }
  });
});

describe('ADR-0404 — a fact check re-entry keeps throwing', () => {
  it('a replayed tool followed by a throw rejects (the fact check falls back to the first answer)', async () => {
    const orch = build(
      [{ tools: ['tool_a'] }, { text: 'Erledigt.' }, { tools: ['tool_a'] }, { throws: new Error('provider exploded') }],
      [],
    );
    const input = { userMessage: DE, sessionScope: 's-replay' };
    const ledger = new ToolReplayLedger();
    orch.bindToolReplayLedger(input, ledger);
    const first = await captureErrors(() => orch.runTurn(input));
    assert.equal(first.value.degraded, undefined);
    ledger.beginReentry();
    const second = await captureErrors(async () => {
      try {
        return await orch.runTurn(input);
      } catch (err) {
        return err;
      }
    });
    assert.ok(isChatTurnError(second.value), 'a re-entry is never reported degraded: nothing committed anew');
  });
});

describe('ADR-0404 — what is not wrapped', () => {
  const orch = build([], []);
  const failedTurnError = (err: unknown): unknown =>
    (orch as unknown as { failedTurnError(e: unknown, id: string): unknown }).failedTurnError(err, 'turn-1');

  it('passes the errors the kernel steers by class through unchanged', () => {
    for (const err of [
      new ToolReplayAbortError('tool_a'),
      new PromptMaskBlockedError('test'),
      new PrimaryModelUnavailableError('agent', 'anthropic', 'auth' as never),
    ]) {
      assert.equal(failedTurnError(err), err);
    }
  });

  it('never wraps a branded failure twice (a nested turn keeps its reference)', () => {
    const inner = new ChatTurnError({ correlationId: 'inner-turn', stage: 'model' });
    assert.equal(failedTurnError(inner), inner);
  });
});

describe('ADR-0404 — expanding a degraded result', () => {
  const orch = build([], []);
  const degraded: ChatTurnResult = {
    answer: '<turn-incomplete tools="tool_a" ref="r-1"></turn-incomplete>',
    toolCalls: 1,
    iterations: 2,
    degraded: true,
    committedTools: ['tool_a'],
    correlationId: 'r-1',
  };

  it('composes the notice in the language of the message', () => {
    assert.match(orch.expandDegradedResult(degraded, { userMessage: DE }).answer, /^Dieser Turn/);
    assert.match(orch.expandDegradedResult(degraded, { userMessage: EN }).answer, /^This turn did not finish/);
  });

  it('keeps an answer Privacy Shield v4 already rendered', () => {
    const rendered = { ...degraded, answer: '| a | b |', answerSource: 'privacy-render' as const };
    assert.equal(orch.expandDegradedResult(rendered, { userMessage: DE }).answer, '| a | b |');
  });

  it('leaves a normal answer untouched', () => {
    const plain: ChatTurnResult = { answer: 'ok', toolCalls: 0, iterations: 1 };
    assert.equal(orch.expandDegradedResult(plain, { userMessage: DE }), plain);
  });
});

describe('ADR-0404 — AgentRuntime.recordCliDegradedTurn (CLI runtime)', () => {
  it('writes the marker row with the error trace, unprotected without a privacy handle', async () => {
    const logged: SessionLogEntry[] = [];
    const orch = build([], logged);
    const marker = '<turn-incomplete tools="create_routine" ref="r-1"></turn-incomplete>';
    const result = await orch.recordCliDegradedTurn(
      { userMessage: 'Lege die Routine an.', sessionScope: 's-cli-row' },
      {
        turnId: 'r-1',
        answer: marker,
        toolCalls: 1,
        iterations: 1,
        runTrace: {
          scope: 's-cli-row',
          startedAt: new Date(0).toISOString(),
          finishedAt: new Date(0).toISOString(),
          durationMs: 0,
          status: 'error',
          error: 'CLI exited with code 1',
          iterations: 1,
          agentToolCalls: [],
          agentInvocations: [],
          model: 'sonnet',
          provider: 'claude-cli',
        },
      },
    );
    assert.equal(result.turnId, 'turn:s-cli-row:stub');
    assert.equal(logged.length, 1);
    assert.equal(logged[0]!.assistantAnswer, marker);
    assert.equal(logged[0]!.runTrace?.status, 'error');
    assert.equal(logged[0]!.unprotected, true);
  });

  it('writes nothing without a session scope', async () => {
    const logged: SessionLogEntry[] = [];
    const orch = build([], logged);
    const result = await orch.recordCliDegradedTurn(
      { userMessage: 'x' },
      { turnId: 'r', answer: 'm', toolCalls: 0, iterations: 0, runTrace: {} as never },
    );
    assert.deepEqual(result, {});
    assert.equal(logged.length, 0);
  });
});
