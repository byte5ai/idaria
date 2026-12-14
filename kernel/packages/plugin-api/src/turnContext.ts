/**
 * ADR 0427 — `turnContext@1`: three facts about the agent turn a plugin's code
 * runs in, as the kernel recorded them when it opened the turn.
 *
 * - the turn's id, to tell two turns apart (a draft is not confirmed in the
 *   turn that proposed it, ADR 0421);
 * - whether nobody is there to answer (a routine run, a trigger firing);
 * - where a tool call of the turn comes from.
 *
 * Read-only. The service opens no turn, changes none and answers only about
 * the turn the calling code runs in: there is no member that takes a turn id,
 * a chat or an agent. Outside an agent turn {@link TurnContextService.turnId}
 * and {@link TurnContextService.toolCall} answer `undefined`;
 * {@link TurnContextService.isUnattended} reads only the kernel's record and
 * can be `true` there too, when unattended work runs. Code that decides by a
 * turn therefore asks {@link TurnContextService.turnId} first and refuses
 * without one.
 *
 * The kernel publishes the service; no plugin provides or replaces it.
 * Declare it as `optional_requires: ["turnContext@1"]`.
 *
 * Kernels before plugin-api 1.128.0 publish an untyped object under the same
 * name (the turn scope itself, without these members). A plugin that also runs
 * on such a kernel checks `typeof service.turnId === 'function'` before it
 * calls a member, and treats a service without it as "no turn". Members that
 * object has beyond this interface are not part of the contract and go away.
 */

/** Service name of the turn facts (`turnContext@1`). */
export const TURN_CONTEXT_SERVICE_NAME = 'turnContext';

/**
 * Where a tool call of the current turn comes from. The same values as the
 * fields of the same names on `NativeToolCallContext`, the second argument of
 * a tool handler; this is the way to them for code of the same call that has
 * no such argument at hand (a helper, a service the handler calls).
 */
export interface TurnContextToolCall {
  /** Slug of the agent whose turn this is. */
  readonly agentSlug: string;
  /** Channel type of the turn (`teams`, `telegram`, …). Absent for a turn without a channel. */
  readonly channelType?: string;
  /** Channel-native chat the turn runs in. */
  readonly chatId?: string;
  /** Principal of the person the turn answers, in the chat form
   *  `user:<channel user id>` (`NativeToolCallContext.callerPrincipalId`). */
  readonly callerPrincipalId?: string;
}

/** The `turnContext@1` service. */
export interface TurnContextService {
  /**
   * The id of the agent turn the caller runs in. `undefined` outside an agent
   * turn, after the turn ended, and in a tool handler a plugin started
   * through `ctx.tools.invoke`: the turn's model did not dispatch that call.
   * Never the placeholder id of an entry point (the web chat's
   * `http-chat-<scope>`): where only a placeholder exists there is no id.
   *
   * Opaque: compare two ids for equality, read nothing out of one.
   */
  turnId(): string | undefined;
  /**
   * `true` when the kernel's record says nobody reads an answer or can confirm
   * anything: the turn's identity carries the unattended mark, or unattended
   * work (a routine run, a trigger firing, a workflow step) is running, so
   * also outside a turn. The answer comes only from the kernel's record; the
   * mark only restricts. `false` does not prove a person is there. Code that
   * decides by a turn asks {@link turnId} first and, for anything bound to a
   * person, pairs it with `toolCall().callerPrincipalId`.
   */
  isUnattended(): boolean;
  /**
   * Where a tool call of the current turn comes from; a new frozen object on
   * every call. `undefined` wherever {@link turnId} is.
   */
  toolCall(): TurnContextToolCall | undefined;
}
