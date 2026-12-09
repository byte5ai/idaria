/**
 * ADR 0446 rule 4 — the `turnContext` service as a plugin that is no channel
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
import type { TurnContextService } from '@idaria/plugin-api';

type TurnScopeAccessor = typeof TurnContextModule;
type TurnValue = NonNullable<ReturnType<TurnScopeAccessor['current']>>;

/** The members of the kernel's turn scope accessor a plugin may still read
 *  (the bridge of ADR-0427, until its readers moved to the facade). */
type BridgeReaders = Pick<
  TurnScopeAccessor,
  | 'currentTurnId'
  | 'currentAgentSlug'
  | 'currentTurnDate'
  | 'currentTurnStartedAt'
  | 'currentTurnTimeZone'
  | 'currentDateHeader'
  | 'currentSubAgentMemoryHandler'
>;

/** What a non-channel plugin reads of the turn: the `turnContext@1` facade
 *  (ADR-0427) and the bridge's readers, never a way to run work. */
export type ReadOnlyTurnContext = Readonly<
  Partial<TurnContextService> &
    Partial<BridgeReaders> & { current(): Readonly<Omit<TurnValue, 'discretion'>> | undefined }
>;

/** The `turnContext@1` contract's members (`TurnContextService`), passed on. */
const CONTRACT_MEMBERS = ['turnId', 'isUnattended', 'toolCall'] as const;

/** The bridge's reading members, passed on. */
const BRIDGE_READERS = [
  'currentTurnId',
  'currentAgentSlug',
  'currentTurnDate',
  'currentTurnStartedAt',
  'currentTurnTimeZone',
  'currentDateHeader',
  'currentSubAgentMemoryHandler',
] as const;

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

/**
 * The read-only form of what the kernel publishes as `turnContext`: the
 * members named above where the service has them, called on the service; no
 * other member (no `run*`, no `enter`) is reachable through it.
 */
export function readOnlyTurnContext(service: object): ReadOnlyTurnContext {
  const source = service as Record<string, unknown>;
  const view: Record<string, unknown> = {};
  for (const name of [...CONTRACT_MEMBERS, ...BRIDGE_READERS]) {
    const member = source[name];
    if (typeof member === 'function') view[name] = (...args: unknown[]) => (member as (...a: unknown[]) => unknown).apply(service, args);
  }
  const current = source['current'];
  view['current'] = () =>
    typeof current === 'function' ? snapshotOf((current as () => TurnValue | undefined).call(service)) : undefined;
  return Object.freeze(view) as ReadOnlyTurnContext;
}

/** The service key the kernel publishes `turnContext` under. */
export const TURN_CONTEXT_SERVICE = 'turnContext';
