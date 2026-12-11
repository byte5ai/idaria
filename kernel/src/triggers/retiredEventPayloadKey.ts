/**
 * The key an event payload named its chat by before the rename to `chatId`
 * (hard cut, `docs/upgrading.md`).
 *
 * The kernel reads `chatId` only. This module does not read the former key as
 * the chat; it only lets the trigger service notice an event that still
 * carries it. A hook bound to one chat hears "only that chat" when the event
 * names a chat, and every event when it names none (an event without a chat
 * is not about a chat). A plugin that still emits the former key would
 * therefore reach every chat-bound hook of that event id: version skew would
 * widen the hook. Such an event is treated as bound to a chat the kernel
 * cannot read, and no chat-bound hook hears it.
 *
 * This is the single place the trigger code spells the former key.
 */
export const RETIRED_EVENT_CHAT_KEY = 'conversationId';
export const EVENT_CHAT_KEY = 'chatId';

/** The event names its chat by the former key and not by the current one. */
export function namesChatByRetiredKey(payload: Readonly<Record<string, unknown>>): boolean {
  return typeof payload[RETIRED_EVENT_CHAT_KEY] === 'string' && typeof payload[EVENT_CHAT_KEY] !== 'string';
}

export function retiredEventChatKeyMessage(eventId: string): string {
  return (
    `event '${eventId}' names its chat by the payload key '${RETIRED_EVENT_CHAT_KEY}', which was renamed to ` +
    `'${EVENT_CHAT_KEY}'; hooks bound to a chat or meeting do not hear it until the plugin that emits it is updated`
  );
}
