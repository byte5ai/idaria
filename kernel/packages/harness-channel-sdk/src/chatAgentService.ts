import type { PluginContext } from '@idaria/plugin-api';

import type { ChatAgent } from './chatAgent.js';

/**
 * Service-registry key under which the agent runtime plugin publishes its
 * ChatAgent. Stable contract — channels resolve the agent by this name.
 */
export const CHAT_AGENT_SERVICE = 'chatAgent';

/**
 * The bundle the agent runtime publishes under {@link CHAT_AGENT_SERVICE}. The
 * SDK only types `agent` (the part channels need to drive turns); the
 * agent runtime's concrete bundle additionally carries kernel-internal handles
 * (raw agent runtime, session logger, chat-session store) that channel plugins
 * should NOT depend on — resolve them yourself if you really need them.
 */
export interface ChatAgentBundle {
  readonly agent: ChatAgent;
}

/**
 * Resolve the agent runtime bundle from a PluginContext, or `undefined` when no
 * agent runtime is installed/active.
 */
export function getChatAgentBundle(ctx: PluginContext): ChatAgentBundle | undefined {
  return ctx.services.get<ChatAgentBundle>(CHAT_AGENT_SERVICE);
}

/**
 * Resolve the agent runtime's {@link ChatAgent} from a PluginContext.
 *
 * The blessed way for a channel to drive a turn when it wants a folded
 * {@link SemanticAnswer} (`agent.chat(input)`) or a live event stream
 * (`agent.chatStream(input)`) — i.e. richer control than the fire-and-forget
 * {@link CoreApi.handleTurnStream}. Returns `undefined` if the agent runtime
 * plugin is not active; callers SHOULD surface a clear
 * "agent runtime unavailable" message rather than silently dropping the turn.
 *
 * @example
 * const agent = getChatAgent(ctx);
 * if (!agent) throw new Error('agent runtime unavailable');
 * const answer = await agent.chat({ userMessage: turn.text, sessionScope, userId });
 */
export function getChatAgent(ctx: PluginContext): ChatAgent | undefined {
  return getChatAgentBundle(ctx)?.agent;
}
