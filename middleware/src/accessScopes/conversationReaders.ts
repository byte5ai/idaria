/**
 * ADR 0424 §8 — the people of a channel conversation as an access-scope
 * check names them, read again at every call: the reference a channel-
 * triggered run carries is resolved here, never a list frozen at its start.
 *
 * Only a roster the channel reports as complete counts: a member left off a
 * partial list would read what was never theirs. Bots are not readers. A
 * person is named exactly as in a turn of that conversation
 * (`participantRoutingPrincipal`), so one binding answers both.
 */

import { rosterStatusOf, type ConversationRoster } from '@idaria/channel-sdk';
import { CHANNEL_KIND_BY_ORIGIN, participantRoutingPrincipal, type ReaderIdentity } from '@idaria/orchestrator';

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
      const channelKind = CHANNEL_KIND_BY_ORIGIN[channelType];
      return humans.map((participant): ReaderIdentity => {
        const objectId = channelKind === 'teams' ? participant.externalId?.toLowerCase() : undefined;
        const principal = participantRoutingPrincipal(
          {
            channelUserId: participant.userRef.id,
            aadObjectId: participant.externalId ?? null,
            displayName: participant.userRef.displayName ?? '',
            email: participant.userRef.email ?? null,
            userPrincipalName: participant.userPrincipalName ?? null,
          },
          channelKind,
        );
        return {
          ...(principal ? { principal } : {}),
          ...(objectId ? { entraObjectId: objectId } : {}),
        };
      });
    } catch (err) {
      deps.log?.(`[access-scopes] readers of a ${channelType} conversation unknown: ${err instanceof Error ? err.message : String(err)}`);
      return undefined;
    }
  };
}
