/**
 * ADR 0424 §8/§10 — the `turnContext` service as a plugin that is no channel
 * gets it: it reads the running turn, it never opens or replaces one.
 *
 * A channel adapter opens the outer scope of its turns (the conversation's
 * roster, `runWithChatParticipants`) and keeps the full service. Every other
 * plugin only ever read the turn (its id, agent, caller, the tool call); with
 * the full service it could also run work in a turn scope of its own making,
 * with a roster or a label set the kernel never recorded. Whom a scoped call
 * is for and which labels a turn carries are the kernel's records, so the
 * view below has no `run*`/`enter` and hands out a frozen copy of the turn
 * without its label state.
 *
 * Bundled modules import `@idaria/orchestrator` directly and are not affected.
 *
 * A control against honest over-reach under ADR-0411, not a boundary: plugin
 * code runs in the kernel process and could reach the orchestrator module by
 * other means. The copy is frozen one level deep; objects the turn holds
 * (handles, providers) are the turn's own, as before.
 */

import type { turnContext as TurnContextModule } from '@idaria/orchestrator';

type TurnContextService = typeof TurnContextModule;
type TurnValue = NonNullable<ReturnType<TurnContextService['current']>>;

/** What a non-channel plugin reads of the turn. */
export type ReadOnlyTurnContext = Readonly<
  Pick<
    TurnContextService,
    | 'currentTurnId'
    | 'currentAgentSlug'
    | 'currentTurnDate'
    | 'currentTurnStartedAt'
    | 'currentTurnTimeZone'
    | 'currentDateHeader'
    | 'currentSubAgentMemoryHandler'
  > & { current(): Readonly<Omit<TurnValue, 'discretion'>> | undefined }
>;

/** The kernel's state of the turn a plugin may read but never hold. */
const KERNEL_HELD_FIELDS: ReadonlySet<string> = new Set(['discretion']);

function snapshotOf(value: TurnValue | undefined): Readonly<Omit<TurnValue, 'discretion'>> | undefined {
  if (value === undefined) return undefined;
  const copy: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value)) {
    if (!KERNEL_HELD_FIELDS.has(key)) copy[key] = field;
  }
  return Object.freeze(copy) as Readonly<Omit<TurnValue, 'discretion'>>;
}

/** The read-only form of the kernel's `turnContext` service. */
export function readOnlyTurnContext(service: TurnContextService): ReadOnlyTurnContext {
  return Object.freeze({
    current: () => snapshotOf(service.current()),
    currentTurnId: () => service.currentTurnId(),
    currentAgentSlug: () => service.currentAgentSlug(),
    currentTurnDate: () => service.currentTurnDate(),
    currentTurnStartedAt: () => service.currentTurnStartedAt(),
    currentTurnTimeZone: () => service.currentTurnTimeZone(),
    currentDateHeader: () => service.currentDateHeader(),
    currentSubAgentMemoryHandler: () => service.currentSubAgentMemoryHandler(),
  });
}

/** The service key the kernel publishes `turnContext` under. */
export const TURN_CONTEXT_SERVICE = 'turnContext';
