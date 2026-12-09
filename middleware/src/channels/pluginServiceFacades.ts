// ADR-0408 — a kernel service a plugin resolves is a facade with exactly the
// members of its SDK contract, never a pass-through of the kernel object.
//
// `chatAgent@1` and `channelResolver@1` used to reach plugins as a `Proxy`
// over the kernel's own objects: every property the contract does not name
// was reachable too. These builders return new, frozen objects instead. Data
// in an answer is copied; a function is a closure over the kernel object, so
// the object itself never crosses the boundary.

import type {
  ChannelBindingResolver,
  ChannelResolveResult,
  ChannelRouteContext,
  ChatAgent,
  ChatAgentToolDefinition,
  ChatTurnInput,
} from '@idaria/channel-sdk';

type TurnInputGuard = (input: ChatTurnInput) => ChatTurnInput;

/**
 * Where the kernel call of a facade runs (#2525): `call` around `chat`,
 * `callStream` around every advance of `chatStream`. Without one, in the caller's
 * own async context.
 */
export interface TurnCallScope {
  /** `input` is the checked turn the call runs (ADR-0415 attests from it). */
  call<T>(fn: () => T, input: ChatTurnInput): T;
  callStream<T>(make: () => AsyncGenerator<T>, input: ChatTurnInput): AsyncGenerator<T>;
}

/** A JSON-shaped value, copied so the receiver shares nothing with the kernel. */
function copyData<T>(value: T): T {
  return structuredClone(value);
}

/**
 * A turn input read once into plain data before any check sees it: the own
 * fields copied, the identity fields (`origin`, `channelIdentity`) cloned. A
 * check and the kernel then read the same values (no getter can answer the
 * check one way and the kernel another).
 */
export function snapshotTurnInput<T>(input: T): T {
  if (input === null || typeof input !== 'object') return input;
  const copy: Record<string, unknown> = { ...(input as Record<string, unknown>) };
  for (const field of ['origin', 'channelIdentity']) {
    if (copy[field] !== undefined) copy[field] = copyData(copy[field]);
  }
  return copy as T;
}

function toolDefinitionFacade(def: ChatAgentToolDefinition): ChatAgentToolDefinition {
  const invoke = def.invoke;
  return Object.freeze({
    name: String(def.name),
    description: String(def.description),
    input_schema: copyData(def.input_schema),
    ...(def.readOnly === true ? { readOnly: true } : {}),
    ...(typeof def.via === 'string' ? { via: def.via } : {}),
    ...(typeof def.agentId === 'string' ? { agentId: def.agentId } : {}),
    ...(typeof invoke === 'function' ? { invoke: (input: unknown) => invoke(input) } : {}),
  });
}

/**
 * The `ChatAgent` a plugin gets: `chat`, `chatStream`,
 * `holdsContentUntilVerdict`, `offeredToolNames`, `offeredToolDefinitions` —
 * the SDK interface and nothing else. Every turn input passes `guard` first.
 * The optional members exist exactly when the kernel agent has them.
 */
export function chatAgentFacade(agent: ChatAgent, guard: TurnInputGuard, scope?: TurnCallScope): ChatAgent {
  // closures, not `bind`: nothing a plugin can patch runs with the kernel object
  const offeredToolNames =
    typeof agent.offeredToolNames === 'function' ? () => agent.offeredToolNames!() : undefined;
  const offeredToolDefinitions =
    typeof agent.offeredToolDefinitions === 'function' ? () => agent.offeredToolDefinitions!() : undefined;
  const facade: ChatAgent = {
    chat: (input) => {
      const checked = guard(snapshotTurnInput(input));
      return scope ? scope.call(() => agent.chat(checked), checked) : agent.chat(checked);
    },
    chatStream: (input, observer) => {
      // checked here, like the kernel call it stands for; the plugin iterates
      // a generator of its own, not the kernel's
      const checked = guard(snapshotTurnInput(input));
      // #2550 — the kernel call starts at the first advance, in the scope
      // current then, as an in-process agent's generator body does. A caller
      // that fills its scope right after the call (the canvas helper sets
      // `canvasSentinelSink` once `chatStream` returned) reaches the turn.
      return (async function* () {
        const inner = scope
          ? scope.callStream(() => agent.chatStream(checked, observer), checked)
          : agent.chatStream(checked, observer);
        return yield* inner;
      })();
    },
    get holdsContentUntilVerdict() {
      return agent.holdsContentUntilVerdict === true ? true : undefined;
    },
    ...(offeredToolNames
      ? { offeredToolNames: (): ReadonlySet<string> => new Set([...offeredToolNames()].map(String)) }
      : {}),
    ...(offeredToolDefinitions
      ? {
          offeredToolDefinitions: (): ReadonlyArray<ChatAgentToolDefinition> =>
            Object.freeze(offeredToolDefinitions().map(toolDefinitionFacade)),
        }
      : {}),
  };
  return Object.freeze(facade);
}

const DECISIONS: ReadonlySet<string> = new Set(['bound', 'reject']);
const MATCHES: ReadonlySet<string> = new Set(['identity', 'explicit', 'selection', 'binding', 'default']);
const CONTEXT_FIELDS = ['principal', 'explicitSlug', 'locale', 'conversationId', 'scopeId'] as const;

/** The route context as the kernel reads it: the SDK's string fields, read once. */
function copyRouteContext(context: unknown): ChannelRouteContext | undefined {
  if (context === undefined || context === null || typeof context !== 'object') return undefined;
  const source = context as Record<string, unknown>;
  const copy: Record<string, string> = {};
  for (const field of CONTEXT_FIELDS) {
    const value = source[field];
    if (typeof value === 'string') copy[field] = value;
  }
  return copy as ChannelRouteContext;
}

/** One kernel routing answer, reduced to the fields of `ChannelResolveResult`. */
function resolveResultFacade(
  result: unknown,
  wrapAgent: (agent: ChatAgent) => ChatAgent,
): ChannelResolveResult | undefined {
  if (result === undefined || result === null || typeof result !== 'object') return undefined;
  const r = result as Record<string, unknown>;
  const decision = typeof r.decision === 'string' && DECISIONS.has(r.decision) ? r.decision : 'reject';
  const chatAgent = r.chatAgent as ChatAgent | undefined;
  return Object.freeze({
    decision: decision as ChannelResolveResult['decision'],
    ...(chatAgent ? { chatAgent: wrapAgent(chatAgent) } : {}),
    ...(typeof r.exclusive === 'boolean' ? { exclusive: r.exclusive } : {}),
    ...(r.notice !== undefined ? { notice: copyData(r.notice as NonNullable<ChannelResolveResult['notice']>) } : {}),
    ...(r.speaker !== undefined ? { speaker: copyData(r.speaker as NonNullable<ChannelResolveResult['speaker']>) } : {}),
    ...(typeof r.match === 'string' && MATCHES.has(r.match)
      ? { match: r.match as NonNullable<ChannelResolveResult['match']> }
      : {}),
    ...(typeof r.uploadIngest === 'function'
      ? { uploadIngest: uploadIngestFacade(r.uploadIngest as () => Promise<unknown>) }
      : {}),
  });
}

/**
 * ADR-0433 — the routed agent's `upload_ingest` for a channel plugin: only
 * `on` or `off`, and `off` when the kernel's read fails or answers anything
 * else (a channel then derives nothing from a file).
 */
function uploadIngestFacade(read: () => Promise<unknown>): () => Promise<'on' | 'off'> {
  return async () => {
    try {
      return (await read()) === 'on' ? 'on' : 'off';
    } catch {
      return 'off';
    }
  };
}

/** The kernel resolver, structurally: the two SDK methods, any answer shape. */
export interface KernelChannelResolver {
  resolve(channelType: string, channelKey: string, context?: ChannelRouteContext): unknown;
  resolveAgent?(
    agentId: string,
    target: { readonly channelType: string; readonly channelKey: string },
    context?: ChannelRouteContext,
  ): unknown;
}

/**
 * The `ChannelBindingResolver` a plugin gets: `resolve` and, when the kernel
 * has it, `resolveAgent`. Arguments are read once into plain values; an answer
 * carries only the SDK's fields, its `chatAgent` through `wrapAgent`.
 */
export function channelResolverFacade(
  resolver: KernelChannelResolver,
  wrapAgent: (agent: ChatAgent) => ChatAgent,
): ChannelBindingResolver {
  const answer = (result: unknown) => resolveResultFacade(result, wrapAgent) as ChannelResolveResult;
  const resolveAgent =
    typeof resolver.resolveAgent === 'function'
      ? (...args: Parameters<NonNullable<KernelChannelResolver['resolveAgent']>>) => resolver.resolveAgent!(...args)
      : undefined;
  const facade: ChannelBindingResolver = {
    resolve: (channelType, channelKey, context) =>
      answer(resolver.resolve(String(channelType), String(channelKey), copyRouteContext(context))),
    ...(resolveAgent
      ? {
          resolveAgent: (agentId, target, context) =>
            answer(
              resolveAgent(
                String(agentId),
                { channelType: String(target?.channelType), channelKey: String(target?.channelKey) },
                copyRouteContext(context),
              ),
            ),
        }
      : {}),
  };
  return Object.freeze(facade);
}
