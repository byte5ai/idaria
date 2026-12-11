/**
 * Spec 2042 §5.12, criterion 24 — who reads a chat NOW, for the
 * discretion check of a proactive message at send time.
 *
 * A trigger stores the readers its creating turn resolved; a message sent
 * days later must be checked against the people in the room when it goes out
 * (someone may have joined the HR chat since). This reads the channel's
 * roster fresh and maps every human member to a canonical idaria user id,
 * the same join the turn audience uses (`resolveTurnAudience`).
 *
 * Fails closed: no roster provider, a roster that is not complete, an empty
 * one, or a member that does not resolve → `unknown` readers, and the
 * discretion check refuses anything labelled.
 */

import { rosterStatusOf, type ChatRoster } from '@idaria/channel-sdk';
import { readersOf, UNKNOWN_READERS, type Readers } from '@idaria/orchestrator';
import type { ChannelKind, KnowledgeGraph } from '@idaria/plugin-api';

export type ChatReaders = (channel: string, chatId: string) => Promise<Readers>;

export interface ChatReadersDeps {
  readonly getRoster: (
    channel: string,
    chatId: string,
    opts: { readonly fresh: true },
  ) => Promise<ChatRoster | undefined>;
  readonly knowledgeGraph: () => KnowledgeGraph | undefined;
  /** The identity kind a channel's members resolve under; undefined = not resolvable. */
  readonly channelKindOf: (channel: string) => ChannelKind | undefined;
  readonly log?: (message: string) => void;
}

export function createChatReaders(deps: ChatReadersDeps): ChatReaders {
  return async (channel, chatId) => {
    const kg = deps.knowledgeGraph();
    const channelKind = deps.channelKindOf(channel);
    if (!kg || !channelKind) return UNKNOWN_READERS;
    try {
      const roster = await deps.getRoster(channel, chatId, { fresh: true });
      if (!roster || rosterStatusOf(roster) !== 'complete') return UNKNOWN_READERS;
      const humans = roster.participants.filter((p) => p.isBot !== true);
      if (humans.length === 0) return UNKNOWN_READERS;
      const ids = await Promise.all(
        humans.map(async (p) => {
          // Teams lists a member under its `29:` id with the AAD object id
          // beside it; a sender is keyed on the AAD id. Same merge as the turn.
          const aadObjectId = channelKind === 'teams' ? (p.externalId ?? undefined) : undefined;
          const { idariaUserId } = await kg.resolveOrCreateChannelIdentity({
            channelKind,
            channelUserId: aadObjectId ?? p.userRef.id,
            ...(aadObjectId ? { aadObjectId } : {}),
          });
          return idariaUserId || undefined;
        }),
      );
      if (ids.some((id) => id === undefined)) return UNKNOWN_READERS;
      return readersOf(ids as string[]);
    } catch (err) {
      deps.log?.(`[triggers] readers of ${channel}/${chatId} unknown: ${err instanceof Error ? err.message : String(err)}`);
      return UNKNOWN_READERS;
    }
  };
}
