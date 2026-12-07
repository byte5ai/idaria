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
 * The detail of a failed turn for OPERATOR records and server logs (a failed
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
