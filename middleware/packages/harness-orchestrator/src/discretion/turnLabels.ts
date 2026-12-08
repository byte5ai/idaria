/**
 * The turn label set (spec 2042 §5.11): the union of the labels of everything
 * read in a turn. Held in a mutable box on the turn context, copied by
 * reference into every nested dispatch scope (same reason as
 * `TurnContextValue.memoryFileRead`), so a label added inside a tool dispatch
 * is visible to the egress checks of the whole turn.
 */

import { turnContext } from '../turnContext.js';
import { checkFlow, type FlowDecision } from './flowRule.js';
import {
  EMPTY_LABEL_SET,
  UNKNOWN_READERS,
  unionLabels,
  type DiscretionLabel,
  type LabelSet,
  type Readers,
} from './labels.js';
import { NO_FIELD_CLASS, type FieldClassAllowance } from './fieldRights.js';
import { scopeEgressFor } from '../toolAccessScope.js';

export interface DiscretionTurnState {
  /** Grows during the turn; never shrinks. */
  labels: LabelSet;
  /** The turn's own conversation context key, if the turn has one. */
  readonly contextKey?: string;
  /**
   * Who reads this turn's answer; `unknown` when the room is not known.
   * Resolved lazily (roster and identity lookups) and at most once.
   */
  readonly resolveReaders: () => Promise<Readers>;
  /**
   * The classifications every reader of this turn's answer may know (field
   * rights, criterion 18). Re-evaluated per call; absent from the options =
   * none (fail closed).
   */
  readonly resolveFieldClasses: () => Promise<FieldClassAllowance>;
  /**
   * ADR-0387 item 9 — the systems this turn's agent reaches now: its own and
   * those of the direct members of its team. Asked only when a label read
   * through a team is in play. Absent from the options = none (fail closed).
   */
  readonly resolveReachableSystems: () => Promise<ReadonlySet<string>>;
  /** Set when reuse left something out because its team basis is gone. */
  teamKnowledgeLeftOut?: boolean;
  /**
   * ADR-0431 — labels the turn's egress checks do not see but everything the
   * turn stores keeps (a writing team member's run: the context labels of
   * other conversations its lead had recalled). Never shrinks the stored set.
   */
  readonly keptLabels?: LabelSet;
}

export function createDiscretionTurnState(opts: {
  readonly contextKey?: string;
  readonly resolveReaders?: () => Promise<Readers>;
  readonly resolveFieldClasses?: () => Promise<FieldClassAllowance>;
  readonly resolveReachableSystems?: () => Promise<ReadonlySet<string>>;
  readonly initial?: LabelSet;
  /** ADR-0431 — see {@link DiscretionTurnState.keptLabels}. */
  readonly kept?: LabelSet;
}): DiscretionTurnState {
  return {
    labels: opts.initial ?? EMPTY_LABEL_SET,
    ...(opts.kept !== undefined && opts.kept.labels.length > 0 ? { keptLabels: opts.kept } : {}),
    ...(opts.contextKey !== undefined ? { contextKey: opts.contextKey } : {}),
    resolveReaders: opts.resolveReaders ?? (() => Promise.resolve(UNKNOWN_READERS)),
    resolveFieldClasses: opts.resolveFieldClasses ?? (() => Promise.resolve(NO_FIELD_CLASS)),
    resolveReachableSystems: opts.resolveReachableSystems ?? (() => Promise.resolve(new Set<string>())),
  };
}

/** Add labels to the active turn's set. No-op outside a labelled turn. */
export function addTurnLabels(labels: LabelSet | readonly DiscretionLabel[]): void {
  const state = turnContext.current()?.discretion;
  if (!state) return;
  state.labels = unionLabels(state.labels, labels);
}

/** The active turn's discretion state, or undefined outside a labelled turn. */
export function currentDiscretion(): DiscretionTurnState | undefined {
  return turnContext.current()?.discretion;
}

/** The active turn's label set (empty outside a labelled turn). */
export function currentTurnLabels(): LabelSet {
  return turnContext.current()?.discretion?.labels ?? EMPTY_LABEL_SET;
}

/**
 * The full label set of a turn: everything it read plus its own conversation
 * label with the room's readers (a person's message carries "the conversation
 * context and its members"). Resolved lazily because the room needs lookups.
 */
export async function resolvedTurnLabels(state: DiscretionTurnState | undefined): Promise<LabelSet> {
  if (!state) return EMPTY_LABEL_SET;
  if (state.contextKey === undefined) return state.labels;
  const readers = await state.resolveReaders();
  return unionLabels(state.labels, [{ kind: 'context', key: state.contextKey, readers }]);
}

/**
 * What a subject the turn stores keeps (a turn record, a memorable, a process,
 * a note, a trigger's seed): the full label set plus the labels the turn's
 * egress checks were spared (ADR-0431), so what a stored subject keeps is
 * never narrower than what the turn was handed.
 */
export async function labelsToKeep(state: DiscretionTurnState | undefined): Promise<LabelSet> {
  const labels = await resolvedTurnLabels(state);
  return state?.keptLabels ? unionLabels(labels, state.keptLabels) : labels;
}

/**
 * The people-egress verdict for a turn's answer: may every reader of the
 * turn's conversation know everything the turn read? Undefined when there is
 * nothing to decide (no labelled turn, nothing read). The turn's own
 * conversation label always passes back to it, so it is not added here.
 */
export async function peopleEgressDecision(
  state: DiscretionTurnState | undefined,
): Promise<FlowDecision | undefined> {
  if (!state || state.labels.labels.length === 0) return undefined;
  const readers = await state.resolveReaders();
  // The team is looked up only when the turn holds something read through it.
  const viaTeam = state.labels.labels.some((label) => label.kind === 'source' && label.viaTeam === true);
  const reachableSystems = viaTeam
    ? await state.resolveReachableSystems().catch((): ReadonlySet<string> => new Set<string>())
    : undefined;
  return checkFlow(state.labels, {
    kind: 'people',
    ...(state.contextKey !== undefined ? { contextKey: state.contextKey } : {}),
    readers,
    fieldClasses: await state.resolveFieldClasses(),
    ...(reachableSystems !== undefined ? { reachableSystems } : {}),
    // ADR 0424 §10 — a scope label reaches the people only when they hold it.
    ...(await scopeEgressFor(state.labels)),
  });
}
