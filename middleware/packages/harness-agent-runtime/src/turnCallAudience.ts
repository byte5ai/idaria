/**
 * ADR 0424 §8 — whom the tool calls of a turn are for, decided once when the
 * kernel opens the agent turn and recorded with it (`openAgentTurn`).
 *
 *  1. A run a kernel entry point stated (routine, trigger, workflow step,
 *     channel-triggered run): its audience.
 *  2. A consulted agent: the audience of the turn that asked, stated by the
 *     consultation broker from the kernel's record of that turn.
 *  3. A call with an API key (the public API channel): an unattended run
 *     whose originator is the key's owner.
 *  4. A web chat turn: its account, the `users.id` the session was minted for
 *     (`sessionAccount`, bound to the turn's User-Cluster id), never the
 *     cluster id itself.
 *  5. A channel turn: the sender in a one-to-one chat, else everyone the
 *     conversation's roster lists, read again at every call.
 *  6. Anything else: readers that cannot be established, so nothing is held.
 */

import type { ChatTurnInput } from '@idaria/channel-sdk';

import type { CallAudience, ReaderIdentity } from './callAudience.js';
import type { WebSessionAccount } from './toolAccessScope.js';
import type { ChatParticipantsProvider } from './chatParticipants.js';
import { turnChannelKind } from './resolveTurnOwnerIdentity.js';
import { participantRoutingPrincipal } from './turnReaders.js';
import { isWebAccountTurn } from './webAccountOrigin.js';

export interface TurnCallAudienceInput {
  readonly input: ChatTurnInput;
  /** The account the turn speaks for (`turnAccountUserId`). On a web turn
   *  this is the session's User-Cluster id (`idaria_user_id`), which names
   *  no `users` row; only its presence counts here. */
  readonly accountUserId?: string;
  /** ADR 0424 §4 — the web session's account as the kernel's chat route
   *  stated it (`currentWebSessionAccount`). Used only when its cluster id is
   *  the turn's user id. Absent or another turn's: the web reader is named by
   *  their principal only and is no administrator. */
  readonly sessionAccount?: WebSessionAccount;
  /** The routing principal the management layer routed the turn by. */
  readonly routedPrincipal?: string;
  /** The conversation's roster, when the channel installed one. */
  readonly participants?: ChatParticipantsProvider;
  /** What a kernel entry point (or the consultation broker, for a consulted
   *  agent) stated around the turn. */
  readonly stated?: CallAudience;
}

/** `CHANNEL_KEY_PREFIX` of the public API channel (`key:<id>`), restated:
 *  this package does not depend on the channel. */
const API_KEY_SCOPE_PREFIX = 'key:';

/** An Entra id: a GUID in its 8-4-4-4-12 form, nothing else. */
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The Entra tenant the Teams channel verified for the activity (TurnOrigin). */
function activityTenantOf(input: ChatTurnInput): string | undefined {
  if (input.origin?.channelType.trim().toLowerCase() !== 'teams') return undefined;
  const tenant = input.origin.entraTenantId;
  return typeof tenant === 'string' && GUID.test(tenant) ? tenant.toLowerCase() : undefined;
}

/** A Teams user's object id when it is one, never a channel's other user ids. */
function entraObjectIdOf(id: string | null | undefined): string | undefined {
  return typeof id === 'string' && GUID.test(id) ? id.toLowerCase() : undefined;
}

/**
 * One reader: a direct chat, or a personal scope in a conversation the channel
 * does not call a group. A group conversation is never read by one person,
 * whatever scope the channel filed it under.
 */
function isOneReaderTurn(input: ChatTurnInput): boolean {
  const origin = input.origin;
  if (!origin) return false;
  if (origin.conversationType === 'group') return false;
  return origin.conversationType === 'direct' || origin.scope.kind === 'personal';
}

function senderOf(input: ChatTurnInput, routedPrincipal: string | undefined): ReaderIdentity {
  const teams = turnChannelKind(input) === 'teams';
  const objectId = teams ? entraObjectIdOf(input.channelIdentity?.channelUserId ?? input.userId) : undefined;
  const tenant = teams ? activityTenantOf(input) : undefined;
  return {
    ...(routedPrincipal ? { principal: routedPrincipal } : {}),
    ...(objectId ? { entraObjectId: objectId } : {}),
    ...(tenant ? { entraTenantId: tenant } : {}),
  };
}

const NOBODY: CallAudience = { kind: 'readers', readers: () => Promise.resolve(undefined) };

export function callAudienceForTurn(opts: TurnCallAudienceInput): CallAudience {
  const { input } = opts;
  if (opts.stated) return opts.stated;

  const origin = input.origin;
  if (origin?.channelType === 'api' || input.channelIdentity?.channelKind === 'api') {
    const scopeUser = origin?.scope.kind === 'personal' ? origin.scope.userId : undefined;
    const keyId = scopeUser?.startsWith(API_KEY_SCOPE_PREFIX) ? scopeUser.slice(API_KEY_SCOPE_PREFIX.length) : undefined;
    return {
      kind: 'unattended',
      run: 'api_key',
      ...(keyId ? { ref: keyId, originator: { apiKeyId: keyId } } : {}),
    };
  }

  if (isWebAccountTurn(input)) {
    if (!opts.accountUserId) return NOBODY;
    const account = opts.sessionAccount?.clusterId === input.userId ? opts.sessionAccount.accountId : undefined;
    const reader: ReaderIdentity = {
      ...(account ? { accountUserId: account } : {}),
      ...(opts.routedPrincipal ? { principal: opts.routedPrincipal } : {}),
    };
    return { kind: 'readers', readers: () => Promise.resolve([reader]), sender: reader };
  }

  const viaChannel = input.channelIdentity !== undefined || origin !== undefined;
  if (!viaChannel) return NOBODY;
  const sender = senderOf(input, opts.routedPrincipal);
  if (isOneReaderTurn(input)) return { kind: 'readers', readers: () => Promise.resolve([sender]), sender };

  // A roster that does not promise to list every member is no audience: a
  // silent member left off the list would read the answer (ADR 0424 §8).
  const participants = opts.participants;
  if (!participants || participants.completeRoster !== true) {
    return { kind: 'readers', readers: () => Promise.resolve(undefined), sender };
  }
  const channelKind = turnChannelKind(input);
  const tenant = channelKind === 'teams' ? activityTenantOf(input) : undefined;
  const routedSender = {
    ...((input.channelIdentity?.channelUserId ?? input.userId)
      ? { channelUserId: input.channelIdentity?.channelUserId ?? input.userId }
      : {}),
    ...(opts.routedPrincipal ? { principal: opts.routedPrincipal } : {}),
  };
  return {
    kind: 'readers',
    sender,
    readers: async () => {
      const roster = await participants();
      const humans = roster.filter((participant) => participant.kind !== 'agent');
      if (humans.length === 0) return undefined;
      return humans.map((participant): ReaderIdentity => {
        const principal = participantRoutingPrincipal(participant, channelKind, routedSender);
        const objectId = channelKind === 'teams' ? entraObjectIdOf(participant.aadObjectId) : undefined;
        return {
          ...(principal ? { principal } : {}),
          ...(objectId ? { entraObjectId: objectId } : {}),
          ...(tenant && objectId ? { entraTenantId: tenant } : {}),
        };
      });
    },
  };
}
