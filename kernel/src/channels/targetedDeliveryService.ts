// Principal-addressed targeted delivery (#330 B3). THE place principal
// resolution happens for DMs: 'user:<id>' resolves to one target, 'group:<key>'
// fans out to ALL current members at send time (late-bound; notification
// semantics — one delivery per member, no quorum). Group→member resolution is
// a kernel invariant (the member-source union decides who may approve — see
// groupMemberSource.ts); a channel plugin only ever receives one resolved user
// per delivery. Never a silent drop and never a throw for emptiness or
// unreachability: every non-delivery lands in the report's diagnostics.

import type {
  AggregateMemberLookup,
  TargetedDeliveryOutcome,
  TargetedMessage,
  TargetedSendDiagnostic,
  TargetedSendReport,
} from '@idaria/channel-sdk';
import { parsePrincipal } from '@idaria/channel-sdk';
import { SYSTEM_SPEAKER } from '@idaria/plugin-api';

import { boundUnreachableOutcome, thrownChannelErrorText } from './channelErrorText.js';
import { sendDirectAsOwnBot } from './ownBotDirectSend.js';
import type { OwnBotDeps } from './ownBotSend.js';
import type { TargetedSendRegistry } from './targetedSendRegistry.js';

export interface TargetedDeliveryService {
  /** `principal` is the wire form: 'user:<id>' | 'group:<key>'. */
  sendToPrincipal(
    input: {
      channelType: string;
      principal: string;
      message: TargetedMessage;
      /** #2043 — send as this agent's OWN bot (`ownBotDirectSend.ts`). */
      asAgentSlug?: string;
      userRef?: { kind: string; id: string };
    },
    /** Set by the per-plugin facade; absent = the kernel. */
    callerPluginId?: string,
  ): Promise<TargetedSendReport>;
}

export function createTargetedDeliveryService(deps: {
  providers: TargetedSendRegistry;
  /** Group→members resolver (the Conductor member registry). Absent on the
   *  no-Postgres path — group sends then report 'group_resolution_unavailable'
   *  while user sends keep working. */
  resolveGroupMembers?: (groupKey: string) => Promise<AggregateMemberLookup>;
  /** Cached per-user chat references for a channel type (the
   *  conductor channel-binding store). Absent = providers materialize 1:1
   *  chats themselves (Teams proactive messaging can). */
  lookupChatRefs?: (principalIds: string[], channelType: string) => Promise<Map<string, unknown>>;
  /** #2043 — own-bot sends. Absent → `asAgentSlug` answers `no_identity`. */
  ownBot?: OwnBotDeps;
  log?: (msg: string) => void;
}): TargetedDeliveryService {
  const log = deps.log ?? (() => undefined);

  async function deliverAll(
    channelType: string,
    principalIds: readonly string[],
    message: TargetedMessage,
  ): Promise<{
    deliveries: { principalId: string; outcome: TargetedDeliveryOutcome }[];
    diagnostics: TargetedSendDiagnostic[];
  }> {
    const provider = deps.providers.get(channelType);
    if (!provider) {
      return {
        deliveries: [],
        diagnostics: [
          {
            code: 'no_targeted_send_provider',
            message: `no targeted-send provider registered for channel type '${channelType}'`,
          },
        ],
      };
    }

    // Skip the lookup entirely for an empty fan-out (group_has_no_members path).
    const refs =
      deps.lookupChatRefs && principalIds.length > 0
        ? await deps.lookupChatRefs([...principalIds], channelType).catch((err: unknown) => {
            // Degraded, not silent: downstream this surfaces as per-member
            // 'no_binding' outcomes, so name the real cause once here.
            log(
              `[channels] targeted send: chat-ref lookup for ${channelType} failed (falling back to provider-side resolution): ${err instanceof Error ? err.message : String(err)}`,
            );
            return new Map<string, unknown>();
          })
        : new Map<string, unknown>();

    // A question card (#2089) is a chat send. A direct message carries no
    // card: one slipped in by an untyped caller is dropped here, as on the
    // own-bot path, never handed to the channel unvalidated.
    const { card: _card, ...withoutCard } = message;
    const deliveries: { principalId: string; outcome: TargetedDeliveryOutcome }[] = [];
    const diagnostics: TargetedSendDiagnostic[] = [];
    for (const principalId of principalIds) {
      const chatRef = refs.get(principalId);
      let outcome: TargetedDeliveryOutcome;
      try {
        // Spec 2042 INV-4: the channel's shared bot is no agent; what it
        // posts for a plugin is from `system`.
        outcome = boundUnreachableOutcome(
          await provider.sendToUser(
            { principalId, ...(chatRef !== undefined ? { chatRef } : {}) },
            { ...withoutCard, speaker: SYSTEM_SPEAKER },
          ),
          { channelType, operation: 'targeted send' },
          log,
        );
      } catch (err) {
        // Providers should RETURN unreachability; a throw is still confined to
        // this member so the remaining fan-out continues. ADR-0406: never quoted.
        outcome = {
          outcome: 'unreachable',
          code: 'channel_error',
          message: thrownChannelErrorText(err, { channelType, operation: `targeted send to '${principalId}'` }, log),
        };
      }
      deliveries.push({ principalId, outcome });
      if (outcome.outcome === 'unreachable') {
        diagnostics.push({
          code: 'holder_unreachable',
          message: `delivery to '${principalId}' failed: ${outcome.code} — ${outcome.message}`,
          principalId,
        });
        log(`[channels] targeted send to '${principalId}' (${channelType}) unreachable: ${outcome.code}`);
      }
    }
    return { deliveries, diagnostics };
  }

  return {
    async sendToPrincipal(input, callerPluginId) {
      // #2043 — a different scope and a different sender; nothing below runs.
      if (typeof input.asAgentSlug === 'string' && input.asAgentSlug.trim().length > 0) {
        return sendDirectAsOwnBot(
          {
            providers: deps.providers,
            ...(deps.ownBot ? { ownBot: deps.ownBot } : {}),
            ...(deps.lookupChatRefs ? { lookupChatRefs: deps.lookupChatRefs } : {}),
            log,
          },
          {
            channelType: input.channelType,
            principal: input.principal,
            message: input.message,
            asAgentSlug: input.asAgentSlug.trim(),
            ...(input.userRef ? { userRef: input.userRef } : {}),
          },
          callerPluginId,
        );
      }
      const principal = parsePrincipal(input.principal);
      if (!principal) {
        // No fabricated empty principal — its absence plus the diagnostic IS
        // the answer.
        return {
          resolution: { kind: 'single-user' },
          deliveries: [],
          diagnostics: [
            {
              code: 'invalid_principal',
              message: `'${input.principal}' is not a valid principal ('user:<id>' | 'group:<key>')`,
            },
          ],
        };
      }

      if (principal.kind === 'user') {
        const { deliveries, diagnostics } = await deliverAll(input.channelType, [principal.userId], input.message);
        return { principal, resolution: { kind: 'single-user' }, deliveries, diagnostics };
      }

      // group: late-bound fan-out to all current members — broadcast, no quorum.
      if (!deps.resolveGroupMembers) {
        return {
          principal,
          resolution: { kind: 'group', members: [], partial: true },
          deliveries: [],
          diagnostics: [
            {
              code: 'group_resolution_unavailable',
              message: `group '${principal.groupKey}' cannot be resolved: no group-member resolver wired (no graph database?)`,
            },
          ],
        };
      }

      let lookup: AggregateMemberLookup;
      try {
        lookup = await deps.resolveGroupMembers(principal.groupKey);
      } catch (err) {
        // ADR-0406 — a group source is a plugin; its error goes to the log only.
        log(`[channels] group '${principal.groupKey}' resolution failed: ${err instanceof Error ? err.message : String(err)}`);
        return {
          principal,
          resolution: { kind: 'group', members: [], partial: true },
          deliveries: [],
          diagnostics: [
            {
              code: 'group_resolution_unavailable',
              message: `group '${principal.groupKey}' resolution failed; the server log has the details`,
            },
          ],
        };
      }

      const diagnostics: TargetedSendDiagnostic[] = [];
      if (lookup.partial) {
        // Lower-bound semantics surfaced, never hidden: deliveries to the known
        // members still go out, but the report says the list may be incomplete.
        diagnostics.push({
          code: 'group_resolution_partial',
          message: `group '${principal.groupKey}' member list is partial — delivered to the known members only`,
        });
      }
      if (lookup.members.length === 0 && !lookup.partial) {
        // An empty group is a delivery diagnostic / escalation, not a silent drop.
        diagnostics.push({
          code: 'group_has_no_members',
          message: `group '${principal.groupKey}' has no current member — nothing was delivered`,
        });
      }

      const { deliveries, diagnostics: deliveryDiagnostics } = await deliverAll(
        input.channelType,
        lookup.members,
        input.message,
      );
      return {
        principal,
        resolution: { kind: 'group', members: lookup.members, partial: lookup.partial },
        deliveries,
        diagnostics: [...diagnostics, ...deliveryDiagnostics],
      };
    },
  };
}
