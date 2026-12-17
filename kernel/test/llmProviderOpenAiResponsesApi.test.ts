/**
 * The OpenAI adapter on the Responses API (`api: 'responses'`), which native
 * OpenAI uses: request mapping (instructions, input items, flat function tools,
 * effort, `store: false`), response mapping (text, refusal, tool calls, usage,
 * finish reasons), streaming, failed responses and their classification, and
 * which endpoint the adapter picks per provider.
 */
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import type OpenAI from 'openai';

import {
  classifyOpenAiError,
  createOpenAiProvider,
  openAiAdapter,
  OpenAiResponseFailedError,
} from '@idaria/llm-adapter-openai';
import {
  collectText,
  toolCalls,
  type LlmRequest,
  type LlmStreamEvent,
} from '@idaria/llm-provider';

import { BUILTIN_LLM_PROVIDERS } from '../src/platform/builtinLlmProviders.js';

interface Captured {
  params?: Record<string, unknown>;
  options?: unknown;
  chatCalled?: boolean;
}

function response(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'resp_test',
    object: 'response',
    status: 'completed',
    model: 'gpt-6.1-sol',
    output: [
      { type: 'reasoning', id: 'rs_1', summary: [] },
      {
        type: 'message',
        id: 'msg_1',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text: 'OK', annotations: [] }],
      },
    ],
    usage: {
      input_tokens: 120,
      input_tokens_details: { cached_tokens: 40 },
      output_tokens: 30,
      output_tokens_details: { reasoning_tokens: 12 },
      total_tokens: 150,
    },
    ...overrides,
  };
}

/** A client whose `responses.create` answers with `reply`; Chat Completions
 *  must never be called on this path. */
function responsesClient(captured: Captured, reply: () => unknown): OpenAI {
  return {
    responses: {
      create: async (params: Record<string, unknown>, options?: unknown) => {
        captured.params = params;
        captured.options = options;
        return reply();
      },
    },
    chat: {
      completions: {
        create: async () => {
          captured.chatCalled = true;
          throw new Error('Chat Completions must not be called');
        },
      },
    },
  } as unknown as OpenAI;
}

function eventStream(events: ReadonlyArray<Record<string, unknown>>): () => unknown {
  return () => ({
    [Symbol.asyncIterator]: async function* () {
      for (const e of events) yield e;
    },
  });
}

const TOOL = {
  name: 'lookup',
  description: 'Look something up',
  inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
};

function agentRequest(overrides: Partial<LlmRequest> = {}): LlmRequest {
  return {
    model: 'gpt-6.1-sol',
    maxTokens: 4096,
    system: [{ text: 'You are an agent.' }, { text: 'Be brief.' }],
    tools: [TOOL],
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Say only: OK.' }] }],
    ...overrides,
  };
}

test('a budget below the Responses API minimum is raised to 16, a larger one passes unchanged', async () => {
  const captured: Captured = {};
  const provider = createOpenAiProvider({
    client: responsesClient(captured, () => response()),
    api: 'responses',
  });
  await provider.complete(agentRequest({ maxTokens: 8, tools: undefined }));
  assert.equal(captured.params?.['max_output_tokens'], 16);
  await provider.complete(agentRequest({ maxTokens: 17, tools: undefined }));
  assert.equal(captured.params?.['max_output_tokens'], 17);
});

test('an agent turn on gpt-6.1-sol with tools and no effort goes to the Responses API without an effort field', async () => {
  const captured: Captured = {};
  const provider = createOpenAiProvider({
    client: responsesClient(captured, () => response()),
    api: 'responses',
  });
  const res = await provider.complete(agentRequest());

  assert.equal(captured.chatCalled, undefined);
  const p = captured.params ?? {};
  assert.equal(p['model'], 'gpt-6.1-sol');
  assert.equal(p['instructions'], 'You are an agent.\n\nBe brief.');
  assert.equal(p['max_output_tokens'], 4096);
  assert.equal(p['store'], false);
  assert.equal('reasoning' in p, false, 'no effort asked → the model default, which the Responses API takes with tools');
  assert.equal('messages' in p, false);
  assert.equal('max_completion_tokens' in p, false);
  assert.deepEqual(p['tools'], [
    {
      type: 'function',
      name: 'lookup',
      description: 'Look something up',
      parameters: TOOL.inputSchema,
      strict: false,
    },
  ]);
  assert.deepEqual(p['input'], [
    { role: 'user', content: [{ type: 'input_text', text: 'Say only: OK.' }] },
  ]);

  assert.equal(collectText(res.content), 'OK');
  assert.equal(res.finishReason, 'stop');
  assert.equal(res.providerFinishReason, 'completed');
  assert.equal(res.model, 'gpt-6.1-sol');
  assert.deepEqual(res.usage, { inputTokens: 120, outputTokens: 30, cacheReadTokens: 40 });
});

test('effort maps to reasoning.effort on a reasoning model and drops a non-default temperature', async () => {
  for (const model of ['gpt-6.1-sol', 'gpt-5.4', 'o4-mini']) {
    const captured: Captured = {};
    const provider = createOpenAiProvider({
      client: responsesClient(captured, () => response()),
      api: 'responses',
    });
    await provider.complete(agentRequest({ model, effort: 'high', temperature: 0 }));
    assert.deepEqual(captured.params?.['reasoning'], { effort: 'high' }, model);
    assert.equal(captured.params?.['temperature'], undefined, model);
  }
});

test('a model without reasoning keeps its temperature and gets no effort, noted once', async () => {
  const logs: unknown[][] = [];
  const captured: Captured = {};
  const provider = createOpenAiProvider({
    client: responsesClient(captured, () => response()),
    api: 'responses',
    log: (...args: unknown[]) => logs.push(args),
  });
  const req = agentRequest({ model: 'gpt-4.1-responses-note', effort: 'low', temperature: 0 });
  await provider.complete(req);
  await provider.complete(req);
  assert.equal(captured.params?.['reasoning'], undefined);
  assert.equal(captured.params?.['temperature'], 0);
  assert.equal(logs.filter((l) => String(l[0]).includes('effort')).length, 1);
});

test('history maps to input items: tool calls, tool results, assistant text and images', async () => {
  const captured: Captured = {};
  const provider = createOpenAiProvider({
    client: responsesClient(captured, () => response()),
    api: 'responses',
  });
  await provider.complete(
    agentRequest({
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'What is on the picture?' },
            { type: 'image', mediaType: 'image/png', data: 'AAAA' },
          ],
        },
        {
          role: 'assistant',
          content: [
            { type: 'text', text: 'Let me look.' },
            { type: 'tool_call', id: 'call_1', name: 'lookup', input: { q: 'cat' } },
          ],
        },
        {
          role: 'user',
          content: [
            { type: 'tool_result', toolCallId: 'call_1', content: [{ type: 'text', text: 'a cat' }] },
            { type: 'text', text: 'Go on.' },
          ],
        },
      ],
    }),
  );
  assert.deepEqual(captured.params?.['input'], [
    {
      role: 'user',
      content: [
        { type: 'input_text', text: 'What is on the picture?' },
        { type: 'input_image', image_url: 'data:image/png;base64,AAAA', detail: 'auto' },
      ],
    },
    { role: 'assistant', content: 'Let me look.' },
    { type: 'function_call', call_id: 'call_1', name: 'lookup', arguments: '{"q":"cat"}' },
    { type: 'function_call_output', call_id: 'call_1', output: 'a cat' },
    { role: 'user', content: [{ type: 'input_text', text: 'Go on.' }] },
  ]);
});

test('an image in a tool result is refused, not dropped', async () => {
  const provider = createOpenAiProvider({
    client: responsesClient({}, () => response()),
    api: 'responses',
  });
  await assert.rejects(
    provider.complete(
      agentRequest({
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'tool_result',
                toolCallId: 'call_1',
                content: [{ type: 'image', mediaType: 'image/png', data: 'AAAA' }],
              },
            ],
          },
        ],
      }),
    ),
    /text-only/,
  );
});

test('tool choice: forced tool, disabled parallel calls, dropped without tools or under dropToolChoice', async () => {
  const captured: Captured = {};
  const provider = createOpenAiProvider({
    client: responsesClient(captured, () => response()),
    api: 'responses',
  });
  await provider.complete(
    agentRequest({ toolChoice: { type: 'tool', name: 'lookup', disableParallel: true } }),
  );
  assert.deepEqual(captured.params?.['tool_choice'], { type: 'function', name: 'lookup' });
  assert.equal(captured.params?.['parallel_tool_calls'], false);

  await provider.complete(agentRequest({ tools: [], toolChoice: { type: 'required' } }));
  assert.equal('tool_choice' in (captured.params ?? {}), false);
  assert.equal('tools' in (captured.params ?? {}), false);

  const dropped: Captured = {};
  const quirked = createOpenAiProvider({
    client: responsesClient(dropped, () => response()),
    api: 'responses',
    dropToolChoice: true,
  });
  await quirked.complete(agentRequest({ toolChoice: { type: 'required', disableParallel: true } }));
  assert.equal('tool_choice' in (dropped.params ?? {}), false);
  assert.equal('parallel_tool_calls' in (dropped.params ?? {}), false);
});

test('strictTools sends strict: true; a tool without a schema gets an empty object schema', async () => {
  const captured: Captured = {};
  const provider = createOpenAiProvider({
    client: responsesClient(captured, () => response()),
    api: 'responses',
    strictTools: true,
  });
  await provider.complete(
    agentRequest({
      tools: [
        {
          name: 'now',
          description: 'Time',
          inputSchema: undefined as unknown as Record<string, unknown>,
        },
      ],
    }),
  );
  assert.deepEqual(captured.params?.['tools'], [
    {
      type: 'function',
      name: 'now',
      description: 'Time',
      parameters: { type: 'object', properties: {} },
      strict: true,
    },
  ]);
});

test('extraBody cannot switch storage on or replace the admitted fields', async () => {
  const captured: Captured = {};
  const provider = createOpenAiProvider({
    client: responsesClient(captured, () => response()),
    api: 'responses',
    extraBody: { store: true, model: 'other', max_output_tokens: 1, service_tier: 'flex' },
  });
  await provider.complete(agentRequest());
  assert.equal(captured.params?.['store'], false);
  assert.equal(captured.params?.['model'], 'gpt-6.1-sol');
  assert.equal(captured.params?.['max_output_tokens'], 4096);
  assert.equal(captured.params?.['service_tier'], 'flex');
});

test('tool calls, refusals and the output cap map onto the neutral response', async () => {
  const calls = createOpenAiProvider({
    client: responsesClient({}, () =>
      response({
        output: [
          { type: 'reasoning', id: 'rs_1', summary: [] },
          { type: 'function_call', id: 'fc_1', call_id: 'call_9', name: 'lookup', arguments: '{"q":"x"}' },
          { type: 'function_call', id: 'fc_2', call_id: 'call_10', name: 'lookup', arguments: 'not json' },
        ],
      }),
    ),
    api: 'responses',
  });
  const withCalls = await calls.complete(agentRequest());
  assert.equal(withCalls.finishReason, 'tool_calls');
  assert.deepEqual(toolCalls(withCalls.content), [
    { type: 'tool_call', id: 'call_9', name: 'lookup', input: { q: 'x' } },
    { type: 'tool_call', id: 'call_10', name: 'lookup', input: 'not json' },
  ]);

  const refusal = createOpenAiProvider({
    client: responsesClient({}, () =>
      response({
        output: [
          { type: 'message', role: 'assistant', content: [{ type: 'refusal', refusal: 'I cannot help.' }] },
        ],
      }),
    ),
    api: 'responses',
  });
  assert.equal(collectText((await refusal.complete(agentRequest())).content), 'I cannot help.');

  const capped = createOpenAiProvider({
    client: responsesClient({}, () =>
      response({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }),
    ),
    api: 'responses',
  });
  const cut = await capped.complete(agentRequest());
  assert.equal(cut.finishReason, 'max_tokens');
  assert.equal(cut.providerFinishReason, 'max_output_tokens');
});

test('complete() hands the caller signal to the SDK', async () => {
  const captured: Captured = {};
  const provider = createOpenAiProvider({
    client: responsesClient(captured, () => response()),
    api: 'responses',
  });
  await provider.complete(agentRequest());
  assert.equal(captured.options, undefined);
  const signal = new AbortController().signal;
  await provider.complete(agentRequest({ signal }));
  assert.deepEqual(captured.options, { signal });
});

async function collect(stream: AsyncIterable<LlmStreamEvent>): Promise<LlmStreamEvent[]> {
  const out: LlmStreamEvent[] = [];
  for await (const e of stream) out.push(e);
  return out;
}

test('stream(): text and tool deltas, then the final response from response.completed', async () => {
  const captured: Captured = {};
  const final = response({
    output: [
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Looking.' }] },
      { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'lookup', arguments: '{"q":"cat"}' },
    ],
  });
  const provider = createOpenAiProvider({
    client: responsesClient(
      captured,
      eventStream([
        { type: 'response.created', response: { status: 'in_progress' } },
        { type: 'response.output_item.added', item: { type: 'reasoning' } },
        { type: 'response.output_text.delta', delta: 'Look' },
        { type: 'response.output_text.delta', delta: 'ing.' },
        { type: 'response.output_item.added', item: { type: 'function_call', name: 'lookup' } },
        { type: 'response.function_call_arguments.delta', delta: '{"q":' },
        { type: 'response.function_call_arguments.delta', delta: '"cat"}' },
        { type: 'response.completed', response: final },
      ]),
    ),
    api: 'responses',
  });
  const events = await collect(provider.stream(agentRequest()));
  assert.equal(captured.params?.['stream'], true);
  assert.equal(captured.params?.['store'], false);
  assert.deepEqual(events.slice(0, -1), [
    { type: 'text_delta', text: 'Look' },
    { type: 'text_delta', text: 'ing.' },
    { type: 'tool_use_start' },
    { type: 'tool_input_delta', text: '{"q":' },
    { type: 'tool_input_delta', text: '"cat"}' },
  ]);
  const last = events.at(-1);
  assert.equal(last?.type, 'final');
  if (last?.type !== 'final') return;
  assert.equal(last.response.finishReason, 'tool_calls');
  assert.equal(collectText(last.response.content), 'Looking.');
  assert.deepEqual(toolCalls(last.response.content), [
    { type: 'tool_call', id: 'call_1', name: 'lookup', input: { q: 'cat' } },
  ]);
  assert.deepEqual(last.response.usage, { inputTokens: 120, outputTokens: 30, cacheReadTokens: 40 });
});

test('stream(): an incomplete response ends the stream with max_tokens', async () => {
  const provider = createOpenAiProvider({
    client: responsesClient(
      {},
      eventStream([
        { type: 'response.output_text.delta', delta: 'partial' },
        {
          type: 'response.incomplete',
          response: response({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }),
        },
      ]),
    ),
    api: 'responses',
  });
  const events = await collect(provider.stream(agentRequest()));
  const last = events.at(-1);
  assert.equal(last?.type === 'final' ? last.response.finishReason : undefined, 'max_tokens');
});

test('stream(): a failed response throws with its code; server errors and rate limits are retryable', async () => {
  for (const [code, retryable, kind] of [
    ['server_error', true, 'other'],
    ['rate_limit_exceeded', true, 'rate_limit'],
    ['invalid_prompt', false, 'other'],
  ] as const) {
    const provider = createOpenAiProvider({
      client: responsesClient(
        {},
        eventStream([
          { type: 'response.failed', response: { status: 'failed', error: { code, message: 'boom' } } },
        ]),
      ),
      api: 'responses',
    });
    const err = await collect(provider.stream(agentRequest())).then(
      () => assert.fail('expected a throw'),
      (e: unknown) => e,
    );
    assert.ok(err instanceof OpenAiResponseFailedError, code);
    assert.match(String((err as Error).message), new RegExp(code));
    assert.deepEqual(provider.classifyError(err), { retryable, kind }, code);
    assert.deepEqual(classifyOpenAiError(err), { retryable, kind }, code);
  }
});

test('stream(): a stream that ends without a terminal event throws', async () => {
  const provider = createOpenAiProvider({
    client: responsesClient({}, eventStream([{ type: 'response.output_text.delta', delta: 'x' }])),
    api: 'responses',
  });
  await assert.rejects(collect(provider.stream(agentRequest())), /without a completed response/);
});

// ---------------------------------------------------------------------------
// Which endpoint the adapter picks
// ---------------------------------------------------------------------------

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Stub `fetch` (the SDK reads it when the client is built) and record the URL. */
function recordUrls(): string[] {
  const urls: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    urls.push(url);
    const body = url.endsWith('/responses')
      ? response()
      : {
          id: 'c',
          object: 'chat.completion',
          created: 0,
          model: 'm',
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'OK' } }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return urls;
}

test('the built-in OpenAI provider calls the Responses API and is stamped openai', async () => {
  const urls = recordUrls();
  const openai = BUILTIN_LLM_PROVIDERS.find((d) => d.id === 'openai');
  assert.equal(openai?.quirks?.api, 'responses');
  const provider = openAiAdapter.build({
    apiKey: 'sk-test',
    baseURL: openai?.baseURL ?? '',
    maxRetries: 0,
    ...(openai?.quirks !== undefined ? { quirks: openai.quirks } : {}),
  });
  assert.equal(provider.id, 'openai');
  await provider.complete(agentRequest());
  assert.deepEqual(urls, ['https://api.openai.com/v1/responses']);
});

test('the provider openai defaults to the Responses API when its descriptor names no api', async () => {
  const urls = recordUrls();
  const provider = openAiAdapter.build({ apiKey: 'sk-test', maxRetries: 0 });
  await provider.complete(agentRequest());
  assert.deepEqual(urls, ['https://api.openai.com/v1/responses']);
});

test('OpenAI-compatible providers stay on Chat Completions unless their quirks say otherwise', async () => {
  const urls = recordUrls();
  const mistral = openAiAdapter.build({
    apiKey: 'k',
    baseURL: 'https://api.mistral.ai/v1',
    id: 'mistral',
    maxRetries: 0,
  });
  assert.equal(mistral.id, 'mistral');
  await mistral.complete(agentRequest({ model: 'mistral-large' }));

  const pinnedChat = openAiAdapter.build({
    apiKey: 'sk-test',
    maxRetries: 0,
    quirks: { api: 'chat-completions' },
  });
  await pinnedChat.complete(agentRequest({ model: 'gpt-4.1' }));

  const optedIn = openAiAdapter.build({
    apiKey: 'k',
    baseURL: 'https://gateway.example/v1',
    id: 'gateway',
    maxRetries: 0,
    quirks: { api: 'responses' },
  });
  await optedIn.complete(agentRequest());

  assert.deepEqual(urls, [
    'https://api.mistral.ai/v1/chat/completions',
    'https://api.openai.com/v1/chat/completions',
    'https://gateway.example/v1/responses',
  ]);
});
