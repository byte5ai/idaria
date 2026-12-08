/**
 * ADR-0415 — the facts of a turn that answers a person in a channel, for the
 * kernel's record of the turn (`AgentTurnIdentity.uploadTurn`).
 *
 * `turnUploads@1` hands a plugin the bytes of a file only inside such a turn,
 * and only a file the same person sent into the same conversation. The kernel
 * therefore takes, where it opens the turn, the conversation, the sender and
 * the message from values it established itself, and the binding of each
 * stated upload records them.
 *
 * No facts — and so no upload readable through the service — for:
 *  - an unattended entry point (routine, trigger, Conductor agent step, job);
 *  - a consultation (ADR-0018: the consulted agent answers an agent);
 *  - an engine turn (a facilitator speaking in a session);
 *  - a turn without a channel identity: that is the one the dispatcher mints
 *    from the adapter's authenticated user (`orchestratorDispatcher.ts`); a
 *    web-chat or HTTP turn has none;
 *  - a turn whose conversation is not addressable (ADR-0178);
 *  - a turn the kernel did not attest for this room and channel user: a
 *    plugin that is not the turn's channel states turns with the
 *    attestation cleared (`attestedChannelTurn.ts`).
 */

import { randomUUID } from 'node:crypto';

import type { ChatTurnInput } from '@idaria/channel-sdk';

import { matchesAttestedChannelTurn } from './attestedChannelTurn.js';
import { bindingForRawScope } from './attachmentBinding.js';
import { currentConsultation } from './consultation/consultationScope.js';
import { conversationPrincipal } from './conversationPrincipal.js';
import { currentEngineTurn } from './facilitatorAgent.js';
import type { UploadTurnFacts } from './turnContext.js';

const nonEmpty = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value : undefined;

/**
 * The upload facts of a turn, or `undefined` when the turn does not answer a
 * person in a channel. `unattended` is what the kernel already decided for
 * the turn (`input.unattended`, or an unattended parent scope).
 */
export function uploadTurnFactsOf(
  input: Pick<ChatTurnInput, 'unattended' | 'channelIdentity' | 'origin' | 'sessionScope'>,
  unattended: boolean,
): UploadTurnFacts | undefined {
  if (unattended || input.unattended === true) return undefined;
  if (currentConsultation() !== undefined || currentEngineTurn() !== undefined) return undefined;
  if (input.origin === undefined) return undefined;
  // Only a turn the kernel attested for this room and channel user: the
  // dispatcher's, or a channel plugin's own channel (`attestedChannelTurn.ts`).
  if (!matchesAttestedChannelTurn(input)) return undefined;
  const senderPrincipal = conversationPrincipal(nonEmpty(input.channelIdentity?.channelUserId));
  if (senderPrincipal === undefined) return undefined;
  const sessionScope = nonEmpty(input.sessionScope);
  if (sessionScope === undefined || bindingForRawScope(sessionScope) === undefined) return undefined;
  const messageId = nonEmpty(input.origin.messageId);
  const replyToMessageId = nonEmpty(input.origin.replyToMessageId);
  const channelConversationId = nonEmpty(input.origin.channelConversationId);
  return {
    sessionScope,
    senderPrincipal,
    turnKey: randomUUID(),
    ...(messageId !== undefined ? { messageId } : {}),
    ...(replyToMessageId !== undefined ? { replyToMessageId } : {}),
    ...(channelConversationId !== undefined ? { channelConversationId } : {}),
  };
}

/** `{ uploadTurn }` for an `AgentTurnIdentity` literal, or nothing. */
export function uploadTurnFieldOf(
  input: Pick<ChatTurnInput, 'unattended' | 'channelIdentity' | 'origin' | 'sessionScope'>,
  unattended: boolean,
): { uploadTurn?: UploadTurnFacts } {
  const uploadTurn = uploadTurnFactsOf(input, unattended);
  return uploadTurn !== undefined ? { uploadTurn } : {};
}
