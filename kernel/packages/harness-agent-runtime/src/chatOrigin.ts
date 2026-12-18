/**
 * The chat part of a turn origin: channel type, scope, container, chat type
 * and the channel's chat id. What a routine keeps of the turn that created
 * it (`turnChatOrigin.ts`), so its runs are in the same room.
 *
 * The message ids, the speaker and the Entra tenant belong to the one
 * activity a turn answered and are not part of it. An origin whose channel
 * type names no channel kind (the web chat's account origin among them), or
 * whose scope names no person and no chat (`system`, `unscoped`), has none.
 */

import type { ScopeId, TurnOrigin } from '@idaria/channel-sdk';

import { CHANNEL_KIND_BY_ORIGIN } from './resolveTurnOwnerIdentity.js';

const MAX_ID_LENGTH = 512;

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' && value.length <= MAX_ID_LENGTH ? value : undefined;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function chatScopeOf(raw: unknown): ScopeId | undefined {
  if (!isRecord(raw)) return undefined;
  switch (raw['kind']) {
    case 'personal': {
      const userId = text(raw['userId']);
      return userId !== undefined ? { kind: 'personal', userId } : undefined;
    }
    case 'chat': {
      const chatId = text(raw['chatId']);
      if (chatId === undefined) return undefined;
      const channelId = text(raw['channelId']);
      return { kind: 'chat', chatId, ...(channelId !== undefined ? { channelId } : {}) };
    }
    case 'group': {
      const groupRef = text(raw['groupRef']);
      return groupRef !== undefined ? { kind: 'group', groupRef } : undefined;
    }
    case 'org': {
      const orgId = text(raw['orgId']);
      return orgId !== undefined ? { kind: 'org', orgId } : undefined;
    }
    default:
      return undefined;
  }
}

function containerOf(raw: unknown): TurnOrigin['container'] | undefined {
  if (!isRecord(raw)) return undefined;
  const kind = raw['kind'];
  const id = text(raw['id']);
  if ((kind !== 'team' && kind !== 'tenant') || id === undefined) return undefined;
  return { kind, id };
}

/**
 * The chat part of an origin, rebuilt field by field and frozen, or
 * `undefined` when `raw` names no chat of a channel. Used for the origin of a
 * live turn and for the one a routine stored (JSON), so both pass one check.
 */
export function chatOriginOf(raw: unknown): TurnOrigin | undefined {
  if (!isRecord(raw)) return undefined;
  const channelType = text(raw['channelType']);
  if (channelType === undefined || !Object.hasOwn(CHANNEL_KIND_BY_ORIGIN, channelType)) return undefined;
  const scope = chatScopeOf(raw['scope']);
  if (scope === undefined) return undefined;
  const container = containerOf(raw['container']);
  const chatType = raw['chatType'] === 'direct' || raw['chatType'] === 'group' ? raw['chatType'] : undefined;
  const channelChatId = text(raw['channelChatId']);
  return Object.freeze({
    channelType,
    scope: Object.freeze(scope),
    ...(container !== undefined ? { container: Object.freeze(container) } : {}),
    ...(chatType !== undefined ? { chatType } : {}),
    ...(channelChatId !== undefined ? { channelChatId } : {}),
  });
}

/**
 * Whether a chat origin names a chat exactly one person reads: a personal
 * scope in a chat the channel does not call a group. Every reader of a turn
 * agrees on such a chat without a roster (the tool floor, member-scoped
 * memory, the answer's readers). A `chat`, `group` or `org` scope needs the
 * roster a live turn's channel installs.
 */
export function isOneReaderChat(origin: Pick<TurnOrigin, 'scope' | 'chatType'>): boolean {
  return origin.scope.kind === 'personal' && origin.chatType !== 'group';
}
