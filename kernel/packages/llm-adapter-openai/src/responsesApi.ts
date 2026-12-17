/**
 * The OpenAI Responses API (`client.responses.create`) behind the neutral
 * `LlmProvider` contract. Native OpenAI speaks it because Chat Completions
 * refuses some reasoning models' default effort together with function tools
 * (a 400 on every agent turn); the Responses API takes both.
 *
 * Neutral ↔ Responses mapping notes:
 *  - `system` → `instructions`; messages → `input` items. Text and images of a
 *    user message form one message item (`input_text` / `input_image`), an
 *    assistant's text one assistant message, each `tool_call` a top-level
 *    `function_call` item and each `ToolResultPart` a `function_call_output`
 *    item. Tool results come first, as on Chat Completions: they answer the
 *    calls of the preceding assistant message.
 *  - Function tools are flat (`{ type, name, description, parameters, strict }`);
 *    `strict` is always sent because the Responses API defaults it to true.
 *  - `maxTokens` → `max_output_tokens` (at least 16, the API minimum); `effort` → `reasoning.effort` on
 *    reasoning models only; `store: false` always, so OpenAI keeps no copy of
 *    the conversation (Chat Completions stores nothing by default either).
 *  - Output: `output_text` parts become text, a refusal becomes text when there
 *    is no other text, `function_call` items become tool calls, reasoning items
 *    are not part of the neutral contract and are dropped.
 *  - `finishReason`: any tool call → `tool_calls`; `incomplete` because of
 *    `max_output_tokens` → `max_tokens`; everything else → `stop`.
 *  - A streamed `response.failed` is thrown with the vendor's error code so
 *    `classifyOpenAiError` routes it (rate limit, server error).
 */
import { isOpenAiReasoningModel } from '@idaria/llm-provider-api';

import type {
  ChatMessage,
  ContentPart,
  FinishReason,
  ImagePart,
  LlmRequest,
  LlmResponse,
  LlmStreamEvent,
  TextPart,
  ToolChoice,
  ToolSpec,
} from '@idaria/llm-provider-api';

import {
  EMPTY_TOOL_PARAMETERS,
  imageUrl,
  keepsTemperature,
  parseToolArgs,
  systemText,
  toolResultText,
  withoutFields,
} from './shared.js';

type Item = Record<string, unknown>;

export interface ResponsesParamsOptions {
  readonly strictTools: boolean;
  readonly dropToolChoice?: boolean;
  readonly extraBody?: Record<string, unknown>;
}

/** Fields a descriptor's `extraBody` may not set on the Responses API: the
 *  caller's admission (model, input, instructions, output cap), the stream
 *  switch and `store`, which stays off. */
const RESPONSES_BLOCKED_FIELDS: ReadonlySet<string> = new Set([
  'model',
  'input',
  'instructions',
  'max_output_tokens',
  'stream',
  'store',
]);

function userContent(parts: ReadonlyArray<TextPart | ImagePart>): Item[] {
  return parts.map((p) =>
    p.type === 'text'
      ? { type: 'input_text', text: p.text }
      : { type: 'input_image', image_url: imageUrl(p), detail: 'auto' },
  );
}

function toInputItems(messages: ReadonlyArray<ChatMessage>): Item[] {
  const out: Item[] = [];
  for (const m of messages) {
    for (const part of m.content) {
      if (part.type === 'tool_result') {
        out.push({
          type: 'function_call_output',
          call_id: part.toolCallId,
          output: toolResultText(part),
        });
      }
    }
    if (m.role === 'assistant') {
      const text = m.content
        .filter((p): p is TextPart => p.type === 'text')
        .map((p) => p.text)
        .join('');
      if (text.length > 0) out.push({ role: 'assistant', content: text });
      for (const part of m.content) {
        if (part.type !== 'tool_call') continue;
        out.push({
          type: 'function_call',
          call_id: part.id,
          name: part.name,
          arguments: JSON.stringify(part.input ?? {}),
        });
      }
    } else {
      const visible = m.content.filter(
        (p): p is TextPart | ImagePart => p.type === 'text' || p.type === 'image',
      );
      if (visible.length > 0) {
        out.push({ role: 'user', content: userContent(visible) });
      }
    }
  }
  return out;
}

function toTools(tools: ReadonlyArray<ToolSpec>, strict: boolean): Item[] {
  return tools
    // Provider-native server tools have no OpenAI function equivalent.
    .filter((t) => t.serverType === undefined)
    .map((t) => ({
      type: 'function',
      name: t.name,
      description: t.description,
      parameters: t.inputSchema ?? EMPTY_TOOL_PARAMETERS,
      strict,
    }));
}

function toToolChoice(choice: ToolChoice): unknown {
  switch (choice.type) {
    case 'auto':
      return 'auto';
    case 'none':
      return 'none';
    case 'required':
      return 'required';
    case 'tool':
      return { type: 'function', name: choice.name };
  }
}

/** The Responses API rejects a `max_output_tokens` below this with a 400; small
 *  budgets (a one-word classifier answer) are raised to it. */
export const RESPONSES_MIN_OUTPUT_TOKENS = 16;

export function buildResponsesParams(
  req: LlmRequest,
  opts: ResponsesParamsOptions,
): Record<string, unknown> {
  const tools = req.tools !== undefined ? toTools(req.tools, opts.strictTools) : [];
  const hasTools = tools.length > 0;
  const dropToolChoice = opts.dropToolChoice === true;
  const reasoningModel = isOpenAiReasoningModel(req.model);
  const instructions = req.system !== undefined ? systemText(req.system) : '';
  return {
    model: req.model,
    ...(instructions.length > 0 ? { instructions } : {}),
    input: toInputItems(req.messages),
    max_output_tokens: Math.max(req.maxTokens, RESPONSES_MIN_OUTPUT_TOKENS),
    ...(keepsTemperature(req, reasoningModel) ? { temperature: req.temperature } : {}),
    ...(hasTools ? { tools } : {}),
    // A tool choice without tools is dropped, as on Chat Completions.
    ...(!dropToolChoice && hasTools && req.toolChoice !== undefined
      ? { tool_choice: toToolChoice(req.toolChoice) }
      : {}),
    ...(!dropToolChoice &&
    hasTools &&
    req.toolChoice !== undefined &&
    req.toolChoice.type !== 'none' &&
    req.toolChoice.disableParallel === true
      ? { parallel_tool_calls: false }
      : {}),
    ...(req.effort !== undefined && reasoningModel
      ? { reasoning: { effort: req.effort } }
      : {}),
    ...withoutFields(opts.extraBody, RESPONSES_BLOCKED_FIELDS),
    store: false,
  };
}

// ---------------------------------------------------------------------------
// Response mapping (Responses → neutral)
// ---------------------------------------------------------------------------

function asRecord(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : {};
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function mapUsage(usage: unknown): LlmResponse['usage'] {
  const u = asRecord(usage);
  const cached = num(asRecord(u['input_tokens_details'])['cached_tokens']);
  return {
    inputTokens: num(u['input_tokens']) ?? 0,
    outputTokens: num(u['output_tokens']) ?? 0,
    // OpenAI has no cache-write concept (caching is automatic); only reads.
    ...(cached !== undefined ? { cacheReadTokens: cached } : {}),
  };
}

/** A failed response, carrying the vendor's error code (and an HTTP-like
 *  status for a server error) so `classifyOpenAiError` can route it. */
export class OpenAiResponseFailedError extends Error {
  readonly code?: string;
  readonly status?: number;
  constructor(error: unknown) {
    const e = asRecord(error);
    const code = str(e['code']);
    super(`OpenAI response failed${code !== undefined ? ` (${code})` : ''}: ${str(e['message']) ?? 'no message'}`);
    this.name = 'OpenAiResponseFailedError';
    if (code !== undefined) this.code = code;
    if (code === 'server_error') this.status = 500;
  }
}

/** Map a Responses `Response` object onto the neutral response. */
export function mapResponsesResponse(raw: unknown, fallbackModel: string): LlmResponse {
  const response = asRecord(raw);
  const status = str(response['status']);
  if (status === 'failed') throw new OpenAiResponseFailedError(response['error']);
  const output = Array.isArray(response['output']) ? response['output'] : [];
  let text = '';
  let refusal = '';
  const calls: ContentPart[] = [];
  for (const rawItem of output) {
    const item = asRecord(rawItem);
    const type = str(item['type']);
    if (type === 'message') {
      const parts = Array.isArray(item['content']) ? item['content'] : [];
      for (const rawPart of parts) {
        const part = asRecord(rawPart);
        if (part['type'] === 'output_text') text += str(part['text']) ?? '';
        else if (part['type'] === 'refusal') refusal += str(part['refusal']) ?? '';
      }
    } else if (type === 'function_call') {
      calls.push({
        type: 'tool_call',
        id: str(item['call_id']) ?? str(item['id']) ?? `call_${String(calls.length)}`,
        name: str(item['name']) ?? '',
        input: parseToolArgs(str(item['arguments'])),
      });
    }
  }
  const content: ContentPart[] = [];
  if (text.length > 0) content.push({ type: 'text', text });
  else if (refusal.length > 0) content.push({ type: 'text', text: refusal });
  content.push(...calls);

  const incompleteReason = str(asRecord(response['incomplete_details'])['reason']);
  const finishReason: FinishReason =
    calls.length > 0
      ? 'tool_calls'
      : incompleteReason === 'max_output_tokens'
        ? 'max_tokens'
        : 'stop';
  const providerFinishReason = incompleteReason ?? status;
  return {
    content,
    finishReason,
    ...(providerFinishReason !== undefined ? { providerFinishReason } : {}),
    model: str(response['model']) ?? fallbackModel,
    usage: mapUsage(response['usage']),
  };
}

/** Turn the SDK's Responses event stream into neutral stream events. The final
 *  response is mapped from the terminal event's `response` object, the same
 *  mapping `complete()` uses. */
export async function* mapResponsesStream(
  events: AsyncIterable<unknown>,
  fallbackModel: string,
): AsyncGenerator<LlmStreamEvent> {
  for await (const raw of events) {
    const evt = asRecord(raw);
    switch (evt['type']) {
      case 'response.output_text.delta': {
        const delta = str(evt['delta']);
        if (delta !== undefined && delta.length > 0) yield { type: 'text_delta', text: delta };
        break;
      }
      case 'response.output_item.added':
        if (asRecord(evt['item'])['type'] === 'function_call') {
          yield { type: 'tool_use_start' };
        }
        break;
      case 'response.function_call_arguments.delta': {
        const delta = str(evt['delta']);
        if (delta !== undefined && delta.length > 0) yield { type: 'tool_input_delta', text: delta };
        break;
      }
      case 'response.completed':
      case 'response.incomplete':
        yield { type: 'final', response: mapResponsesResponse(evt['response'], fallbackModel) };
        return;
      case 'response.failed':
        throw new OpenAiResponseFailedError(asRecord(evt['response'])['error']);
      case 'error':
        throw new OpenAiResponseFailedError(evt);
      default:
        break;
    }
  }
  throw new Error('OpenAI response stream ended without a completed response');
}
