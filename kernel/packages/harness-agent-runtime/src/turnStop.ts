/**
 * A person stopping a running turn (the web chat's "Stop", a chat reset).
 *
 * The caller aborts the turn's `turnContext.abortSignal` with a
 * {@link TurnStoppedError}. Both runtimes read that reason, not the bare
 * abort: a routine's timeout or cancellation aborts the same signal and keeps
 * ending the turn as a failure, while a stop ends it with the partial answer,
 * marked as stopped.
 */
import { turnContext } from './turnContext.js';

/** The abort reason of a turn the person stopped. */
export class TurnStoppedError extends Error {
  /**
   * False when the turn's text was held from the person until a verdict (a
   * fact check in `enforce`): the stopped turn then keeps no text, since
   * none of it was ever shown or checked.
   */
  readonly keepText: boolean;

  constructor(options: { readonly keepText?: boolean } = {}) {
    super('turn stopped by the person');
    this.name = 'TurnStoppedError';
    this.keepText = options.keepText !== false;
  }
}

export function isTurnStoppedError(value: unknown): value is TurnStoppedError {
  return value instanceof TurnStoppedError;
}

/** The stop of `signal`, when it was aborted by a stop. */
export function stopOf(signal: AbortSignal | undefined): TurnStoppedError | undefined {
  if (signal?.aborted !== true) return undefined;
  const reason: unknown = signal.reason;
  return isTurnStoppedError(reason) ? reason : undefined;
}

/** The stop of the current turn, when the person stopped it. */
export function currentTurnStop(): TurnStoppedError | undefined {
  return stopOf(turnContext.current()?.abortSignal);
}

/**
 * Calls `onStop` once when `signal` is aborted by a stop (at once when it
 * already is). Returns the function that removes the listener.
 */
export function onTurnStop(
  signal: AbortSignal | undefined,
  onStop: (stop: TurnStoppedError) => void,
): () => void {
  if (signal === undefined) return () => undefined;
  const already = stopOf(signal);
  if (already !== undefined) {
    onStop(already);
    return () => undefined;
  }
  const listener = (): void => {
    const stop = stopOf(signal);
    if (stop !== undefined) onStop(stop);
  };
  signal.addEventListener('abort', listener, { once: true });
  return () => signal.removeEventListener('abort', listener);
}

/**
 * A signal that aborts only when `signal` is aborted by a stop, for the
 * model request: a routine's timeout keeps letting a running model call
 * finish, as before.
 */
export function stopOnlySignal(signal: AbortSignal | undefined): AbortSignal | undefined {
  if (signal === undefined) return undefined;
  const controller = new AbortController();
  onTurnStop(signal, (stop) => controller.abort(stop));
  return controller.signal;
}

/** What the model gets for a tool call the stop kept from running. */
export const TOOL_NOT_RUN_AFTER_STOP =
  'Error: the person stopped this turn; this tool did not run.';

/** What the model gets for a tool call that was running when the turn was stopped. */
export const TOOL_RUNNING_AT_STOP =
  'Error: the person stopped this turn while this tool was running; its outcome is unknown.';

/**
 * The answer a stopped turn leaves in the agent's memory (transcript and
 * graph): the text shown until the stop, then a fixed marker in English, so a
 * later turn knows the answer is incomplete and which tools may have run.
 */
export function stoppedTurnMemoryText(shown: string, toolsRan: readonly string[]): string {
  const tools = toolsRan.length > 0 ? ` Tools that ran or may have run: ${toolsRan.join(', ')}.` : '';
  const marker = `[The person stopped this turn before the answer was finished.${tools}]`;
  const text = shown.trim();
  return text.length > 0 ? `${text}\n\n${marker}` : marker;
}
