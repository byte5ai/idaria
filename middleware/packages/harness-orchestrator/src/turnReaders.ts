/**
 * ADR 0424 — a person present in a conversation, named the way agent
 * availability names them (spec 2042 §5.3, `channelUserPrincipal`): the form
 * access-scope bindings and Conductor group holders use.
 *
 * The audience floor resolves the same people to knowledge-graph cluster ids
 * (`knowledgeGraphPrincipalResolver`), which is the id space of its grants.
 * Group membership and scope bindings are keyed in the routing form instead,
 * so a person present is resolved to both: the cluster id for the floor's
 * grants, and this principal for "which groups does this person hold".
 *
 *  - The sender is the principal the management layer routed the turn by
 *    (`RoutedSender`, ADR-0379): exactly what availability matched.
 *  - Anyone else is `user:<e-mail>` where the channel vouches for the address
 *    in its roster, else `user:<channel user kind>:<id>`. Teams lists a member
 *    under the Bot Framework id with the Entra object id beside it, and a
 *    sender is keyed on the object id, so the object id is used.
 *  - A channel with no known user kind and no address gives no principal:
 *    the person holds nothing through a binding or a group.
 */

import { channelUserPrincipal } from '@idaria/channel-sdk';
import type { ChannelKind } from '@idaria/plugin-api';

import type { ChatParticipant } from './chatParticipants.js';

/** `ChannelUserRef.kind` of each channel kind a roster can come from. */
const CHANNEL_USER_KIND: Readonly<Partial<Record<ChannelKind, string>>> = {
  teams: 'teams-aad',
  slack: 'slack-user',
  telegram: 'telegram-chat',
  discord: 'discord-user',
  whatsapp: 'whatsapp-phone',
};

/** The sender of the turn, as routed. */
export interface RoutedTurnSender {
  /** The sender's channel-native id (`ChatTurnInput.userId` / `channelIdentity`). */
  readonly channelUserId?: string;
  /** The principal the turn was routed by. */
  readonly principal?: string;
}

/** The channel id a participant is keyed on for `kind`. */
function participantId(participant: ChatParticipant, channelKind: ChannelKind | undefined): string {
  return channelKind === 'teams' ? (participant.aadObjectId ?? participant.channelUserId) : participant.channelUserId;
}

function isSender(participant: ChatParticipant, sender: RoutedTurnSender | undefined): boolean {
  const id = sender?.channelUserId?.trim().toLowerCase();
  if (!id) return false;
  return (
    participant.channelUserId.trim().toLowerCase() === id ||
    participant.aadObjectId?.trim().toLowerCase() === id
  );
}

/** The routing principal of a person present, or `undefined` when the
 *  channel says too little to name them. */
export function participantRoutingPrincipal(
  participant: ChatParticipant,
  channelKind: ChannelKind | undefined,
  sender?: RoutedTurnSender,
): string | undefined {
  if (isSender(participant, sender) && sender?.principal) return sender.principal;
  const email = participant.email?.trim();
  if (email && email.includes('@')) return channelUserPrincipal({ kind: 'mail', id: '', email });
  const kind = channelKind !== undefined ? CHANNEL_USER_KIND[channelKind] : undefined;
  if (!kind) return undefined;
  const id = participantId(participant, channelKind).trim();
  return id ? channelUserPrincipal({ kind, id }) : undefined;
}
