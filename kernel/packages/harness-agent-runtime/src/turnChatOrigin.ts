/**
 * The chat a person's turn came from, for the kernel's record of the turn
 * (`AgentTurnIdentity.chatOrigin`).
 *
 * A routine created in a channel's one-to-one chat runs later, with nobody
 * present, and has to be the same person in the same room as the turn that
 * created it (a chat more than one person reads is not kept by the routine):
 * the channel names its sender only through `origin` + `userId`
 * (`resolveTurnOwnerIdentity`), and the room's readers follow from the
 * origin's scope (`resolveTurnAudience`). The kernel therefore keeps, where it
 * opens the turn, the part of the origin that names the chat, and the routine
 * stores it.
 *
 * No chat origin for:
 *  - an unattended entry point (routine, trigger, Conductor agent step, job);
 *  - a consultation (the consulted agent answers an agent) and an engine turn;
 *  - a turn without a sender, or whose origin names no chat of a channel
 *    (`chatOrigin.ts`; a web routine builds its account origin itself).
 */

import type { ChatTurnInput, TurnOrigin } from '@idaria/channel-sdk';

import { chatOriginOf } from './chatOrigin.js';
import { currentConsultation } from './consultation/consultationScope.js';
import { currentEngineTurn } from './moderatorAgent.js';

/**
 * The chat origin of a turn a person started in a channel, or `undefined`.
 * `unattended` is what the kernel already decided for the turn
 * (`input.unattended`, or an unattended parent scope).
 */
export function turnChatOriginOf(
  input: Pick<ChatTurnInput, 'unattended' | 'origin' | 'userId'>,
  unattended: boolean,
): TurnOrigin | undefined {
  if (unattended || input.unattended === true) return undefined;
  if (currentConsultation() !== undefined || currentEngineTurn() !== undefined) return undefined;
  if (input.origin === undefined || typeof input.userId !== 'string' || input.userId.trim() === '') return undefined;
  return chatOriginOf(input.origin);
}

/** `{ chatOrigin }` for an `AgentTurnIdentity` literal, or nothing. */
export function chatOriginFieldOf(
  input: Pick<ChatTurnInput, 'unattended' | 'origin' | 'userId'>,
  unattended: boolean,
): { chatOrigin?: TurnOrigin } {
  const chatOrigin = turnChatOriginOf(input, unattended);
  return chatOrigin !== undefined ? { chatOrigin } : {};
}
