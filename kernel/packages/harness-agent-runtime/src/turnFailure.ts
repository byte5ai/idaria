/**
 * ADR-0404 — where a failed turn stopped, derived from the PLACE and the
 * CLASS of the failure, never from its message text.
 *
 *  - `model`: the turn's own model call failed. The call sites
 *    (`completeWithFallback`, `streamMessageEvents`) mark what they throw
 *    with {@link markModelCallFailure}.
 *  - `limit`: the turn hit one of its bounds (ADR-0079): the tool-iteration
 *    cap ({@link TurnLimitError}) or its caller's deadline/cancellation
 *    (`throwIfTurnAborted` marks the signal's reason).
 *  - `internal`: anything else.
 *
 * The marks live in a WeakMap, so no foreign error object is mutated and a
 * mark never outlives the error it describes.
 */
import {
  ChatTurnError,
  isChatTurnError,
  type ChatTurnErrorStage,
} from '@idaria/channel-sdk';

const stageMarks = new WeakMap<object, ChatTurnErrorStage>();

function mark(err: unknown, stage: ChatTurnErrorStage): void {
  if (typeof err !== 'object' || err === null) return;
  // The first mark wins: a model failure re-thrown through a limit check
  // keeps the place it happened at.
  if (!stageMarks.has(err)) stageMarks.set(err, stage);
}

/** Marks a failure of the turn's own model call. Returns nothing; re-throw. */
export function markModelCallFailure(err: unknown): void {
  mark(err, 'model');
}

/** Marks a failure that ended the turn at one of its bounds. */
export function markTurnLimitFailure(err: unknown): void {
  mark(err, 'limit');
}

/** The turn ran out of tool iterations (ADR-0079) without a final answer. */
export class TurnLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TurnLimitError';
    markTurnLimitFailure(this);
  }
}

/** The stage of a failure that left the turn; `internal` when unmarked. */
export function turnErrorStage(err: unknown): ChatTurnErrorStage {
  if (isChatTurnError(err)) return err.stage;
  if (typeof err === 'object' && err !== null) {
    const marked = stageMarks.get(err);
    if (marked !== undefined) return marked;
  }
  return 'internal';
}

/**
 * The kernel's one wrap of a failed turn (ADR-0404 1A). An error that is
 * already branded passes through unchanged (a nested turn's failure keeps its
 * own reference); everything else becomes a {@link ChatTurnError} whose
 * message holds nothing of the original — the original rides `cause`.
 */
export function toChatTurnError(err: unknown, correlationId: string | undefined): Error {
  if (isChatTurnError(err)) return err;
  return new ChatTurnError({
    ...(correlationId ? { correlationId } : {}),
    stage: turnErrorStage(err),
    cause: err,
  });
}

/**
 * The detail of a failed turn for ADMINISTRATOR records and server logs (a failed
 * workflow step, a failed firing): the original failure's message when the
 * error is a wrapped turn failure, else the error's own message. Never for a
 * person in a chat — that is what the fixed `message` and the reference are.
 */
export function turnFailureDetail(err: unknown): string {
  const original = isChatTurnError(err) ? ((err as { cause?: unknown }).cause ?? err) : err;
  if (original instanceof Error) return original.message;
  return String(original);
}

/**
 * #1094 — the neutral, language-free stand-in for a degraded turn's answer.
 *
 * The agent runtime's degraded branch used to compose an English sentence ("The requested action
 * (…) completed successfully, but …"). That was wrong twice over: it is prose
 * hardcoded in the agent runtime, so a German UI showed English while every
 * other user-facing text is localized; and it reads as a success, so it was
 * persisted as the turn's assistant answer and the NEXT turn's model consumed
 * "completed successfully" as context for a turn that threw.
 *
 * A marker instead of a sentence, following the `<mcp-auth-required …>`
 * convention already in use for machine blocks that ride the answer text:
 * language-free and parseable. It is what the session log persists, for the
 * in-process and the CLI path alike; what a channel receives is the notice
 * `composeTurnIncompleteText` builds from the fields at the delivery boundary. `web-ui/app/_lib/turnIncomplete.ts`
 * parses this exact shape as a fallback for text that is still the marker.
 *
 * Tool names are emitted verbatim minus anything that could break the
 * attribute quoting — defensive only: native tool names are `[a-z_]`.
 */
export function turnIncompleteMarker(
  committedTools: readonly string[],
  correlationId: string | undefined,
): string {
  const safe = (value: string): string => value.replace(/[^A-Za-z0-9_.:-]/g, '');
  const tools = committedTools.map(safe).filter((t) => t.length > 0).join(',');
  const ref = correlationId === undefined ? '' : safe(correlationId);
  return `<turn-incomplete tools="${tools}"${ref ? ` ref="${ref}"` : ''}></turn-incomplete>`;
}

const FAILED_TEXT = {
  de: {
    lead: 'Deine Anfrage ist fehlgeschlagen. Es wurde keine Aktion abgeschlossen.',
    stage: {
      model: 'Der Aufruf beim KI-Anbieter ist fehlgeschlagen (nicht erreichbar, überlastet, ausgebremst oder abgelehnt).',
      limit: 'Die Anfrage hat eine Verarbeitungsgrenze erreicht.',
      internal: 'Es ist ein interner Fehler aufgetreten.',
    },
    reference: 'Referenz',
  },
  en: {
    lead: 'Your request failed. No action was completed.',
    stage: {
      model: 'The call to the AI provider failed (unreachable, overloaded, throttled or refused).',
      limit: 'The request reached a processing limit.',
      internal: 'An internal error occurred.',
    },
    reference: 'Reference',
  },
} as const;

/**
 * ADR-0404 — the public text of a failed turn (nothing committed) on the
 * stream's `error` event, in DE or EN like the turn-incomplete notice. Built
 * from the stage and the reference only: nothing of the original failure
 * (provider text, stack, host, URL) can reach a person through it. The same
 * locale rule as the AI-Act marking: `en…` is English, everything else German.
 */
export function composeTurnFailedText(
  locale: string | undefined,
  stage: ChatTurnErrorStage,
  correlationId: string | undefined,
): string {
  const text = locale !== undefined && /^en\b/i.test(locale) ? FAILED_TEXT.en : FAILED_TEXT.de;
  const stageText = text.stage[stage] ?? text.stage.internal;
  const ref = correlationId?.trim();
  return [text.lead, stageText, ...(ref ? [`${text.reference}: ${ref}`] : [])].join(' ');
}

/**
 * The original failure behind a stream `error` event or a degraded `done`,
 * for SERVER-side readers only (the administrator status card, logs). Keyed by a
 * symbol: `JSON.stringify` skips it, so it never reaches the wire, while an
 * object spread (`{ ...event, speaker }`) keeps it on its way through the
 * wrappers to the route. A registered symbol (`Symbol.for`), so it holds
 * across module copies (the source and the built package), like the brand of
 * a `ChatTurnError`.
 */
const TURN_FAILURE_CAUSE: unique symbol = Symbol.for('idaria.turnFailureCause');

/** `event` with its original failure attached ({@link turnFailureCauseOf}). */
export function withTurnFailureCause<T extends object>(event: T, cause: unknown): T {
  return { ...event, [TURN_FAILURE_CAUSE]: cause };
}

/** The original failure {@link withTurnFailureCause} attached, if any. */
export function turnFailureCauseOf(event: unknown): unknown {
  if (typeof event !== 'object' || event === null) return undefined;
  return (event as { [TURN_FAILURE_CAUSE]?: unknown })[TURN_FAILURE_CAUSE];
}

/**
 * Passes a model stream through and marks what it throws as a failure of the
 * turn's own model call (stage `model`). An error the CONSUMER's loop body
 * throws is not routed through here.
 */
export async function* markingModelFailures<T>(source: AsyncIterable<T>): AsyncGenerator<T> {
  try {
    yield* source;
  } catch (err) {
    markModelCallFailure(err);
    throw err;
  }
}
