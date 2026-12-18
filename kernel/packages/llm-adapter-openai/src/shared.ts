/**
 * Mapping helpers both OpenAI endpoints share: Chat Completions
 * (`openaiProvider.ts`) and the Responses API (`responsesApi.ts`).
 */
import type {
  ImagePart,
  LlmRequest,
  SystemBlock,
  ToolResultPart,
} from '@idaria/llm-provider-api';

export function systemText(system: string | ReadonlyArray<SystemBlock>): string {
  return typeof system === 'string'
    ? system
    : system.map((b) => b.text).join('\n\n');
}

export function imageUrl(part: ImagePart): string {
  return `data:${part.mediaType};base64,${part.data}`;
}

/** OpenAI tool results are text-only. Collect the text; reject images loudly
 *  rather than dropping them (contract doc-note on ToolResultPart). */
export function toolResultText(part: ToolResultPart): string {
  if (typeof part.content === 'string') return part.content;
  const hasImage = part.content.some((p) => p.type === 'image');
  if (hasImage) {
    throw new Error(
      `OpenAI tool results are text-only, but the result for tool_call ${part.toolCallId} contains an image part. The OpenAI API cannot attach images to a tool result.`,
    );
  }
  return part.content
    .map((p) => (p.type === 'text' ? p.text : ''))
    .join('');
}

/** OpenAI returns tool arguments as a JSON string. Parse it; on malformed JSON
 *  (a model/server error) keep the raw string so nothing is silently lost. */
export function parseToolArgs(args: string | undefined): unknown {
  if (args === undefined || args === '') return {};
  try {
    return JSON.parse(args);
  } catch {
    return args;
  }
}

/** Canonical empty parameters schema for a no-argument tool. OpenAI tolerates
 *  an omitted/undefined `parameters`, but stricter OpenAI-compatible servers
 *  (Mistral) reject a function with no valid `parameters` object with a bare
 *  422 — so always emit a valid JSON Schema object. A no-arg tool is identical
 *  to omitting `parameters` on native OpenAI, so this is behavior-preserving. */
export const EMPTY_TOOL_PARAMETERS = { type: 'object', properties: {} } as const;

/** A provider descriptor's `extraBody` without the fields the caller's
 *  admission decided (model, messages or input, output-token cap) and, on the
 *  Responses API, without `store`. */
export function withoutFields(
  extraBody: Record<string, unknown> | undefined,
  blocked: ReadonlySet<string>,
): Record<string, unknown> {
  if (extraBody === undefined) return {};
  return Object.fromEntries(Object.entries(extraBody).filter(([key]) => !blocked.has(key)));
}

/** Whether a caller's `temperature` reaches the model. OpenAI's reasoning
 *  models take only the default (1); any other value is a 400, so there it is
 *  dropped. */
export function keepsTemperature(req: LlmRequest, reasoningModel: boolean): boolean {
  return req.temperature !== undefined && !(reasoningModel && req.temperature !== 1);
}
