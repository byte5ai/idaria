/**
 * #2507 / ADR-0409 — the identity of the work in progress as the KERNEL
 * established it, and turn scopes built from it.
 *
 * The turn scope (`TurnContextValue`, the published `turnContext` service) is
 * shared with plugins: a plugin can read it and run code under a scope of its
 * own making. Its identity fields (`agentSlug`, `userId`, `mcpUserKey`, …) are
 * therefore no authority for whose work this is. The agent turn the kernel
 * opened (`openAgentTurn`) and the agent kernel code acts for (`actingAgent`)
 * carry the identity the kernel took at their start; this module reads it.
 *
 * Kernel code only: nothing here is part of `@idaria/plugin-api` or a
 * published service.
 */

import { AsyncLocalStorage } from 'node:async_hooks';

import { currentActingAgent, currentActingIdentity } from './actingAgent.js';
import { isUnattendedWork } from './unattendedWork.js';
import {
  TURN_IDENTITY_FIELDS,
  agentTurnGraphRead,
  currentAgentTurn,
  currentAgentTurnKey,
  currentAgentTurnRecord,
  today,
  turnContext,
  type AgentTurnGraphRead,
  type AgentTurnIdentity,
  type AgentTurnRecord,
  type GraphReadScope,
  type TurnContextValue,
} from './turnContext.js';

/**
 * The identity of the agent the current call runs for, as the kernel
 * established it: the agent kernel code states it acts for (the fast lane),
 * else the agent whose running turn the call is in. `undefined` outside both,
 * or when the kernel stated the agent without an identity.
 *
 * Same precedence as the grant check of `ctx.tools.invoke` (ADR-0393): an
 * acting scope wins over the turn it was entered in.
 */
export function kernelTurnIdentity(): AgentTurnIdentity | undefined {
  if (currentActingAgent() !== undefined) return currentActingIdentity();
  return currentAgentTurn()?.identity;
}

/**
 * #2578 / ADR-0427 — the agent turn a handler was started in by a plugin
 * (`ctx.tools.invoke`), not by the turn's own tool loop. Kernel-private.
 */
const pluginInvokedIn = new AsyncLocalStorage<{ readonly turn: object | null | undefined }>();

/**
 * Runs `fn` as a tool handler a plugin started through `ctx.tools.invoke`.
 * Inside it {@link kernelTurnRecord} answers none for the turn the call was
 * made in: the turn's model did not dispatch this call, so the handler must
 * not read "this turn, this caller, this conversation" as a statement about
 * its own call. A turn that starts inside `fn` answers for itself.
 */
export function runAsPluginInvokedHandler<T>(fn: () => T): T {
  return pluginInvokedIn.run({ turn: currentAgentTurnKey() }, fn);
}

/**
 * #2578 / ADR-0427 — the id and tool call context of the agent turn the
 * current call runs in, from the kernel's record ({@link AgentTurnRecord}),
 * never from the turn scope. `undefined` outside every agent turn, once the
 * turn ended, on a plugin's own account (`runForNoAgent`), where kernel
 * code acts for another agent than the turn's (that agent has no turn here:
 * the fast lane of a consulted agent, `ctx.tools.invoke` for a named agent),
 * and in a handler a plugin started in the turn through `ctx.tools.invoke`
 * ({@link runAsPluginInvokedHandler}).
 */
export function kernelTurnRecord(): AgentTurnRecord | undefined {
  const turn = currentAgentTurnRecord();
  if (turn === undefined) return undefined;
  const acting = currentActingAgent();
  if (acting !== undefined && acting !== turn.grants) return undefined;
  const invoked = pluginInvokedIn.getStore();
  if (invoked !== undefined && invoked.turn === currentAgentTurnKey()) return undefined;
  return turn.record;
}

/**
 * ADR 0447 rule 9 — whether the kernel's record agrees with a tool call
 * context bound in the agent turn `boundIn` (`currentAgentTurnKey()` at the
 * binding; `undefined` or `null` when it was bound without one). It agrees
 * when the record names that same agent turn, or when there is no record and
 * the binding was made without a turn. Where the record names another turn,
 * or hides the bound one (a handler a plugin started through
 * `ctx.tools.invoke`, another agent's acting scope, a nested in-process
 * turn), it does not.
 */
export function kernelRecordAgreesWith(boundIn: object | null | undefined): boolean {
  const now = currentAgentTurnKey();
  if (boundIn === undefined || boundIn === null) {
    if (now !== undefined && now !== null) return false;
    if (currentActingAgent() !== undefined) return false;
    return pluginInvokedIn.getStore() === undefined;
  }
  return now === boundIn && kernelTurnRecord() !== undefined;
}

/**
 * #2578 / #2603 / ADR-0427 — nobody is there to answer in the work in
 * progress (ADR-0206). Answered from the kernel's record only: the identity
 * of the agent turn the kernel opened, and the unattended work a kernel entry
 * point (routine, trigger, Conductor step, engine turn without an inbound
 * event) is running. The turn scope is not read: a plugin can run code
 * under a scope of its own making.
 */
export function kernelTurnUnattended(): boolean {
  return kernelTurnIdentity()?.mcpUnattended === true || isUnattendedWork();
}

/** #2551 — what a graph read in the work in progress may see, as the kernel decided it. */
export interface KernelGraphReadView {
  /** The boundary the turn's memory binding computed (ADR-0044). */
  readonly boundary: GraphReadScope;
  /** The turn had a privacy handle when its memory was bound. */
  readonly shielded: boolean;
  /** The agent and person of the turn ({@link kernelTurnIdentity}'s record). */
  readonly identity: AgentTurnIdentity | undefined;
  /** The turn's id and own conversation, as the kernel bound them. */
  readonly turnId?: string;
  readonly sessionScope?: string;
  /** The turn's privacy handle, as the kernel recorded it. */
  readonly privacyHandle?: AgentTurnGraphRead['privacyHandle'];
}

/**
 * #2551 / ADR-0409 — the graph read boundary of the agent turn the current
 * call runs in, from the kernel's record, never from the turn scope (which a
 * plugin can run code under). `undefined` — no boundary, reads refused
 * (ADR-0044, fail closed) — outside every agent turn, before the turn's
 * memory is bound, on a plugin's own account (`runForNoAgent`), and where
 * kernel code acts for another agent than the turn's (that agent's boundary
 * is not this turn's).
 */
export function kernelGraphReadView(): KernelGraphReadView | undefined {
  const turn = agentTurnGraphRead();
  if (turn === undefined) return undefined;
  const acting = currentActingAgent();
  if (acting !== undefined && acting !== turn.grants) return undefined;
  const { boundary, shielded, turnId, sessionScope, privacyHandle } = turn.graphRead;
  return {
    boundary,
    shielded,
    identity: turn.identity,
    ...(turnId !== undefined ? { turnId } : {}),
    ...(sessionScope !== undefined ? { sessionScope } : {}),
    ...(privacyHandle !== undefined ? { privacyHandle } : {}),
  };
}

/**
 * The identity a turn scope carries, for kernel code that opens an agent turn
 * from the scope it was called in (the subscription-CLI backend, the fast
 * lane). Only correct where that scope is the kernel's: plugin-stated turns
 * reach the agent through the `chatAgent@1` facade and `CoreApi`, which drop
 * the identity of the plugin's scope first (#2525).
 */
export function turnIdentityOf(
  agentSlug: string,
  scope: TurnContextValue | undefined,
  userId: string | undefined,
): AgentTurnIdentity {
  return {
    agentSlug,
    ...(userId ? { userId } : {}),
    ...(scope?.resolvedIdariaUserId ? { resolvedIdariaUserId: scope.resolvedIdariaUserId } : {}),
    ...(scope?.accountUserId ? { accountUserId: scope.accountUserId } : {}),
    ...(scope?.mcpUserKey ? { mcpUserKey: scope.mcpUserKey } : {}),
    ...(scope?.mcpUnattended === true || isUnattendedWork() ? { mcpUnattended: true } : {}),
  };
}

/**
 * A copy of `base` whose identity fields are exactly those of `identity`:
 * every field {@link AgentTurnIdentity} answers is removed first, then the
 * identity's are set. Without a `base`, a turn-less placeholder scope.
 */
export function scopeWithIdentity(
  base: TurnContextValue | undefined,
  identity: AgentTurnIdentity | undefined,
): TurnContextValue {
  const copy: Record<string, unknown> = base ? { ...base } : { turnId: '', turnDate: today() };
  for (const field of TURN_IDENTITY_FIELDS) delete copy[field];
  // `mcpUnattended` restricts (ADR-0206): a scope may add it, nothing lifts it.
  const unattended = base?.mcpUnattended === true || identity?.mcpUnattended === true;
  // Only the scope's identity fields: the kernel record also holds what a
  // scope must not carry (ADR-0416 `directoryPersonKey`).
  const fields: Record<string, unknown> = {};
  for (const field of TURN_IDENTITY_FIELDS) {
    if (identity?.[field] !== undefined) fields[field] = identity[field];
  }
  return {
    ...(copy as unknown as TurnContextValue),
    ...(fields as Partial<TurnContextValue>),
    ...(unattended ? { mcpUnattended: true } : {}),
  };
}

/**
 * `base` without its identity fields, or `undefined` when there is no scope:
 * the scope a plugin-stated turn may inherit (#2525). The `mcpUnattended`
 * restriction of the scope or of the kernel's turn stays (ADR-0206): a turn a
 * plugin starts from an unattended run stays unattended.
 */
export function scopeWithoutIdentity(base: TurnContextValue | undefined): TurnContextValue | undefined {
  const unattended = kernelTurnUnattended();
  if (base === undefined) {
    return unattended ? { turnId: '', turnDate: today(), mcpUnattended: true } : undefined;
  }
  const stripped = scopeWithIdentity(base, undefined);
  return unattended ? { ...stripped, mcpUnattended: true } : stripped;
}

/**
 * Runs `fn` in the current turn scope with its identity fields replaced by
 * `identity` (none without one). For a handler the kernel runs on behalf of a
 * plugin (`ctx.tools.invoke`): what it reads about agent and person is what
 * the kernel established, never what the calling plugin's scope says.
 */
export function runWithKernelIdentity<T>(
  identity: AgentTurnIdentity | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  return turnContext.run(scopeWithIdentity(turnContext.current(), identity), fn);
}
