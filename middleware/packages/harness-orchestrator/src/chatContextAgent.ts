import type {
  ChatAgent,
  ChatStreamEvent,
  ChatStreamObserver,
  ChatTurnInput,
  SemanticAnswer,
} from '@idaria/channel-sdk';

/**
 * #2316 (ADR-0279) — the chat's data block for a session scope (today:
 * the recent routine deliveries into a channel chat), or undefined.
 */
export type ChatContextLookup = (sessionScope: string, agentSlug: string) => Promise<string | undefined>;

/**
 * Fills `ChatTurnInput.chatContextHint` from the kernel's lookup when
 * the caller set none — so a Teams, Telegram, Slack, Discord or WhatsApp turn
 * sees what routines delivered into that chat, like the web chat (ADR 0244),
 * without any channel plugin passing it. Sits outside the fast path: the field
 * is no pass-through reason there (ADR-0278), and a turn it hands on keeps it.
 * A lookup that fails costs the block, never the turn.
 */
export function wrapChatAgentWithChatContext(
  inner: ChatAgent,
  agentSlug: string,
  lookup: ChatContextLookup,
  log: (message: string) => void = (m) => console.warn(m),
): ChatAgent & { readonly inner: ChatAgent } {
  const enrich = async (input: ChatTurnInput): Promise<ChatTurnInput> => {
    const scope = input.sessionScope;
    if (input.chatContextHint !== undefined || scope === undefined || scope.trim() === '') return input;
    try {
      const hint = await lookup(scope, agentSlug);
      return hint ? { ...input, chatContextHint: hint } : input;
    } catch (err) {
      log(`[chat-context] lookup failed, turn runs without it: ${err instanceof Error ? err.message : String(err)}`);
      return input;
    }
  };
  return {
    // Kept reachable for introspection, like the fast-path wrapper's.
    inner,
    async chat(input: ChatTurnInput): Promise<SemanticAnswer> {
      return inner.chat(await enrich(input));
    },
    async *chatStream(input: ChatTurnInput, observer?: ChatStreamObserver): AsyncGenerator<ChatStreamEvent> {
      yield* inner.chatStream(await enrich(input), observer);
    },
    ...(inner.holdsContentUntilVerdict !== undefined
      ? { holdsContentUntilVerdict: inner.holdsContentUntilVerdict }
      : {}),
    ...(inner.offeredToolNames ? { offeredToolNames: () => inner.offeredToolNames!() } : {}),
    ...(inner.offeredToolDefinitions ? { offeredToolDefinitions: () => inner.offeredToolDefinitions!() } : {}),
  };
}
