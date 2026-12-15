/**
 * ADR-0389 item 12 — binding a chat to an agent gives the people of
 * that chat the agent there, given by the signed-in administrator. The
 * routes that write `channel_bindings` hold this seam; the kernel wires it to
 * the room access. The binding is written whatever it answers.
 */

import type { Request } from 'express';

import { auditActorFromRequest, type AuditActor } from '../auth/adminAuditLog.js';
import type { Transaction } from '../platform/transaction.js';
import { requestPrincipal } from './managementLayer.js';

/** What a binding came to, as the route answers it (`roomAccess`). */
export interface BindingRoomAccessResult {
  readonly status: 'granted' | 'inviter_unknown' | 'inviter_not_available' | 'roster_unavailable';
  readonly covered: number;
  readonly notCovered: number;
  readonly detail?: string;
}

export interface BindingRoomAccess {
  onBound(
    place: { readonly channelType: string; readonly chatId: string },
    agent: { readonly id: string; readonly slug: string },
    admin: string | undefined,
    actor: AuditActor,
  ): Promise<BindingRoomAccessResult>;
  /**
   * `tx` = the step of the binding change (ADR 0482). With it, the answer may
   * be the index reload that starts at that step's commit; the caller awaits
   * it before it answers.
   */
  onUnbound(
    channelType: string,
    chatId: string,
    agentId: string,
    actor: AuditActor,
    tx?: Transaction,
  ): Promise<(() => Promise<void>) | undefined | void>;
}

/**
 * The binding of (channelType, channelKey) now names `agent`: give its people
 * the agent. A failure is logged and answered as `roster_unavailable`; it
 * never undoes the binding.
 */
export async function giveBoundRoom(
  access: BindingRoomAccess | undefined,
  req: Request,
  channelType: string,
  channelKey: string,
  agent: { readonly id: string; readonly slug: string },
): Promise<BindingRoomAccessResult | undefined> {
  if (!access) return undefined;
  try {
    return await access.onBound({ channelType, chatId: channelKey }, agent, requestPrincipal(req), auditActorFromRequest(req));
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    console.error('[room-access] a binding could not give its room the agent:', detail);
    return { status: 'roster_unavailable', covered: 0, notCovered: 0, detail: 'the room access could not be written' };
  }
}

/**
 * The binding of (channelType, channelKey) no longer names `agentId`. Logged
 * on failure. ADR 0482 — with `tx` it is part of the binding change's step:
 * a failure fails the step (a swallowed error would leave the step aborted),
 * and the answer is the room-access index reload the caller awaits after the
 * commit and before it answers.
 */
export async function endBoundRoom(
  access: BindingRoomAccess | undefined,
  req: Request,
  channelType: string,
  channelKey: string,
  agentId: string,
  tx?: Transaction,
): Promise<(() => Promise<void>) | undefined> {
  if (!access) return undefined;
  if (tx) {
    return (await access.onUnbound(channelType, channelKey, agentId, auditActorFromRequest(req), tx)) ?? undefined;
  }
  try {
    await access.onUnbound(channelType, channelKey, agentId, auditActorFromRequest(req));
  } catch (err) {
    // The router also checks the binding on every turn, so nothing stays open.
    console.error('[room-access] could not end the access of a binding:', err instanceof Error ? err.message : err);
  }
  return undefined;
}

/** The route's additive answer field. */
export function roomAccessView(result: BindingRoomAccessResult | undefined): { roomAccess?: BindingRoomAccessResult } {
  return result ? { roomAccess: result } : {};
}
