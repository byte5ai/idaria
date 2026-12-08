import type { RoutineTurnInput, RoutinesIntegration, ServiceCaller } from '@idaria/plugin-api';

import { PUBLIC_API_CHANNEL_ID } from '../../channels/turnOriginGuard.js';
import { WEB_ROUTINE_CHANNEL } from './webChatProactiveSender.js';

/**
 * #2552 / ADR-0409 rule 4 — `routinesIntegration@1` per calling plugin.
 *
 * The service files and scopes routines by the principal a plugin states
 * (`userId`, `canTargetOthers` of a routine turn), delivers through the sender
 * a plugin registers for a channel, and lets a plugin move a routine's
 * delivery ref or press its card buttons. A plugin names the people of a
 * channel only when it holds that channel, as for `chatAgent@1` (ADR-0302,
 * ADR-0409): every member that takes a channel, or acts on a routine of one,
 * is refused to a plugin that is not a channel plugin holding it. Holding is
 * the channel-type claim of ADR-0302 (first claim wins, the act claims a free
 * type, as registering a provider does). The channels the kernel delivers to
 * itself (`web`, the browser chat, and `http`) are nobody's. A channel plugin
 * that holds its channel still states `canTargetOthers` from its own
 * governance (the trust ADR-0302 places in it); no other plugin can. The
 * kernel's own reads keep the service itself (`index.ts`).
 */

/** What the kernel answers about the calling plugin and the routines. */
export interface RoutineChannelRules {
  /** Whether the plugin is a channel plugin (catalog kind `channel`). */
  readonly isChannelPlugin: (pluginId: string) => boolean;
  /** Whether the plugin holds `channelType`, claiming it when nobody does. */
  readonly holdsChannelType: (pluginId: string, channelType: string) => boolean;
  /** The channel a stored routine delivers to, or `undefined` when there is no such routine. */
  readonly routineChannelOf: (routineId: string) => Promise<string | undefined>;
}

/** Raised when a plugin uses the routines service for a channel it does not hold. */
export class RoutineChannelRefusedError extends Error {
  readonly code = 'routines.channel_not_held';
  constructor(
    readonly pluginId: string,
    readonly member: string,
  ) {
    super(
      `'routinesIntegration.${member}' is refused to plugin '${pluginId}': only a channel plugin that holds the channel may use it (ADR-0409)`,
    );
    this.name = 'RoutineChannelRefusedError';
  }
}

/** Channels only the kernel delivers to: the browser chat's routines and the web room. */
const KERNEL_CHANNELS: ReadonlySet<string> = new Set([WEB_ROUTINE_CHANNEL, 'http']);

type Log = (message: string) => void;

/** A routine turn read once into plain fields (no getter answers twice). */
function snapshotTurn(info: RoutineTurnInput): RoutineTurnInput {
  const source = (info ?? {}) as unknown as Record<string, unknown>;
  const copy: Record<string, unknown> = {};
  for (const key of ['tenant', 'userId', 'channel', 'conversationRef', 'conductorBinding', 'principalRef', 'canTargetOthers']) {
    const value = source[key];
    if (value !== undefined) copy[key] = value;
  }
  return copy as unknown as RoutineTurnInput;
}

/** A card action read once into plain fields (the check and the action see the same id). */
function snapshotAction(
  input: Parameters<RoutinesIntegration['handleRoutineAction']>[0],
): Parameters<RoutinesIntegration['handleRoutineAction']>[0] {
  const source = (input ?? {}) as unknown as Record<string, unknown>;
  const action = source['action'];
  const id = source['id'];
  const rawActor = source['actor'];
  // the two fields the card scope reads (`cardActorScope`), read once
  const actor =
    rawActor !== null && typeof rawActor === 'object'
      ? { tenant: (rawActor as Record<string, unknown>)['tenant'], userId: (rawActor as Record<string, unknown>)['userId'] }
      : rawActor;
  return { action, id, ...(actor !== undefined ? { actor } : {}) } as Parameters<
    RoutinesIntegration['handleRoutineAction']
  >[0];
}

/** The service a plugin (`caller`) gets; the kernel's own reads keep `integration`. */
export function routinesIntegrationFor(
  integration: RoutinesIntegration,
  caller: ServiceCaller,
  rules: RoutineChannelRules,
  log: Log,
): RoutinesIntegration {
  const pluginId = caller.agentId;

  const holds = (channel: unknown): boolean => {
    if (typeof channel !== 'string') return false;
    const type = channel.trim().toLowerCase();
    if (type === '' || KERNEL_CHANNELS.has(type)) return false;
    if (type === 'api' && pluginId !== PUBLIC_API_CHANNEL_ID) return false;
    return rules.isChannelPlugin(pluginId) && rules.holdsChannelType(pluginId, type);
  };
  const refuse = (member: string, channel: unknown): RoutineChannelRefusedError => {
    log(
      `[security-audit] routines: plugin ${pluginId} used ${member} for channel '${String(channel)}', which it does not hold — refused`,
    );
    return new RoutineChannelRefusedError(pluginId, member);
  };
  /** A routine of a channel the caller holds; a missing routine passes (nothing to reach). */
  const assertRoutineHeld = async (member: string, routineId: unknown): Promise<void> => {
    if (!rules.isChannelPlugin(pluginId)) throw refuse(member, undefined);
    const channel = typeof routineId === 'string' ? await rules.routineChannelOf(routineId) : undefined;
    if (channel !== undefined && !holds(channel)) throw refuse(member, channel);
  };

  return Object.freeze({
    captureRoutineTurn(info) {
      const turn = snapshotTurn(info);
      if (!holds(turn.channel)) throw refuse('captureRoutineTurn', turn.channel);
      integration.captureRoutineTurn(turn);
    },
    beginRoutineTurn(info) {
      const turn = snapshotTurn(info);
      if (!holds(turn.channel)) throw refuse('beginRoutineTurn', turn.channel);
      return integration.beginRoutineTurn(turn);
    },
    async updateRoutineConversationRef(routineId, conversationRef) {
      await assertRoutineHeld('updateRoutineConversationRef', routineId);
      await integration.updateRoutineConversationRef(routineId, conversationRef);
    },
    publishProactiveSend(channel, send) {
      if (!holds(channel)) throw refuse('publishProactiveSend', channel);
      return integration.publishProactiveSend(channel, send);
    },
    async handleRoutineAction(input) {
      const stated = snapshotAction(input);
      await assertRoutineHeld('handleRoutineAction', stated.id);
      return integration.handleRoutineAction(stated);
    },
    buildRoutineSmartCardAttachment: (input) => integration.buildRoutineSmartCardAttachment(input),
    buildRoutineListSmartCardAttachment: (input) => integration.buildRoutineListSmartCardAttachment(input),
  } satisfies RoutinesIntegration);
}
