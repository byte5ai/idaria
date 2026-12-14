/**
 * Conductor human-await approval contract — the shared, channel-agnostic
 * surface a channel plugin needs to render a rich approval notification and
 * resolve the await it represents.
 *
 * The Conductor core enriches a reminder with a structured {@link ApprovalReminder}
 * (WHAT is being approved + the workflow's current step/progress); it does NOT
 * build any channel-specific card JSON. A channel that can render rich UI
 * (Teams Adaptive Card) consumes the payload and resolves the click in-process
 * via {@link ConductorAwaitResolver} — no HTTP round-trip. Channels without card
 * support ignore the payload and fall back to the reminder's plain text.
 *
 * Defined here (in the plugin-api contract, the single shared layer) so both the
 * Conductor core and the channel plugins import the same type.
 */

/** Structured approval context attached to a Conductor reminder. Best-effort —
 *  the index fields are omitted when the engine can't derive a stable position. */
export interface ApprovalReminder {
  /** the pending await this reminder is for — round-tripped on the resolve click. */
  awaitId: string;
  /** the run the await belongs to (audit / correlation). */
  runId: string;
  /** the human step message — WHAT is being approved. */
  question: string;
  /** human-readable workflow name (falls back to the slug upstream). */
  workflowName: string;
  /** current step id / label. */
  stepLabel: string;
  /** 1-based position of the step among the graph's steps (best-effort). */
  stepIndex?: number;
  /** total step count (best-effort). */
  totalSteps?: number;
  /** 'any' resumes on the first response; 'all' requires every holder. */
  quorum: 'any' | 'all';
}

/**
 * Kernel-published service a channel plugin late-resolves to resolve a Conductor
 * human await when a user clicks an approve/reject button. In-process — the
 * kernel wires it straight to the run executor's `resolveAwait`. `approved`
 * maps to the engine's fail-open response shape (`{ approved }`).
 *
 * @deprecated ADR 0446 — the first major is retired: a kernel from 1.139.0 on
 * no longer publishes it and a read answers `undefined` ("no Conductor"). Use
 * {@link CONDUCTOR_AWAIT_RESOLVER_V2_SERVICE_NAME}.
 */
export const CONDUCTOR_AWAIT_RESOLVER_SERVICE_NAME = 'conductorAwaitResolver';

/**
 * ADR 0446 — the second major: `ctx.services.get('conductorAwaitResolver@2')`,
 * declared as `conductorAwaitResolver@^2` under `optional_requires`. Channel
 * plugins only.
 */
export const CONDUCTOR_AWAIT_RESOLVER_V2_SERVICE_NAME = 'conductorAwaitResolver@2';

/**
 * Outcome of an approve/reject click, so the channel can word an honest ack:
 * - `resumed`          the response completed the await and the run advanced.
 * - `recorded`         the vote was recorded but the await still waits on other holders (quorum 'all').
 * - `already_resolved` the await was no longer pending (stale card / double-click / a peer beat you).
 * - `not_a_holder`     the responder is not a current holder of this await — nothing recorded.
 */
export type ConductorAwaitOutcome = 'resumed' | 'recorded' | 'already_resolved' | 'not_a_holder';

/** @deprecated ADR 0446 — retired with kernel 1.139.0; use {@link ConductorAwaitResolverV2}. */
export interface ConductorAwaitResolver {
  /** Resolve `awaitId` on behalf of `responderId` (the administrator-addressable id —
   *  the user's email — matching the await holder / group key). Never throws for the
   *  expected not-pending / not-a-holder cases; returns the outcome instead. */
  resolve(awaitId: string, responderId: string, approved: boolean): Promise<ConductorAwaitOutcome>;
}

/**
 * ADR 0446 — who answered, as the channel user of the calling channel plugin's
 * own channel: the shape of `ChannelUserRef` (`@idaria/channel-sdk`), of which
 * the kernel reads `kind` and `id` only. A `kind` that names a channel type
 * (`teams-aad` names `teams`) must name the await's.
 */
export interface ConductorAwaitResponderRef {
  readonly kind: string;
  readonly id: string;
}

/**
 * ADR 0446 — `conductorAwaitResolver@2`. A channel plugin reports a person's
 * answer to a pending human step. The kernel answers only for an await whose
 * channel type the plugin holds (any other await reads as `already_resolved`)
 * and resolves the responder itself: the directory person or the linked
 * account of `responder`. A channel user the kernel cannot resolve is
 * `not_a_holder`. Never throws for these expected outcomes.
 */
export interface ConductorAwaitResolverV2 {
  resolve(awaitId: string, responder: ConductorAwaitResponderRef, approved: boolean): Promise<ConductorAwaitOutcome>;
}
