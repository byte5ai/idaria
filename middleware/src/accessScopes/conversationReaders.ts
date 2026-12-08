/**
 * ADR 0424 §8 — the people of a channel conversation as an access-scope
 * check names them, read again at every call: the reference a channel-
 * triggered run carries is resolved here, never a list frozen at its start.
 *
 * Only a roster the channel reports as complete counts: a member left off a
 * partial list would read what was never theirs. Bots are not readers.
 */

import { channelUserPrincipal, rosterStatusOf, type ConversationRoster } from '@idaria/channel-sdk';
import type { ReaderIdentity } from '@idaria/orchestrator';

export type RosterReader = (
  channelType: string,
  conversationId: string,
  opts: { readonly fresh: boolean },
) => Promise<ConversationRoster | undefined>;

export function createScopeConversationReaders(deps: {
  readonly getRoster: RosterReader;
  readonly log?: (line: string) => void;
}): (channelType: string, conversationId: string) => Promise<readonly ReaderIdentity[] | undefined> {
  return async (channelType, conversationId) => {
    try {
      const roster = await deps.getRoster(channelType, conversationId, { fresh: true });
      if (!roster || rosterStatusOf(roster) !== 'complete') return undefined;
      const humans = roster.participants.filter((participant) => participant.isBot !== true);
      if (humans.length === 0) return undefined;
      return humans.map((participant): ReaderIdentity => {
        const objectId = channelType === 'teams' ? participant.externalId?.toLowerCase() : undefined;
        return {
          principal: channelUserPrincipal(participant.userRef),
          ...(objectId ? { entraObjectId: objectId } : {}),
        };
      });
    } catch (err) {
      deps.log?.(`[access-scopes] readers of a ${channelType} conversation unknown: ${err instanceof Error ? err.message : String(err)}`);
      return undefined;
    }
  };
}
