import { TurnStoppedError } from '@idaria/orchestrator';

/** How long `POST /api/chat/stop` waits for the stopped turn to end. */
export const CHAT_STOP_WAIT_MS = 5_000;

/** How long a chat reset waits for a stopped turn to end before it clears the chat. */
export const CHAT_RESET_STOP_WAIT_MS = 10_000;

interface RunningTurn {
  readonly controller: AbortController;
  keepText: boolean;
  readonly ended: Promise<void>;
  readonly end: () => void;
}

/** A running web chat turn, as its route holds it. */
export interface RunningChatTurn {
  /** Aborted by a stop with a `TurnStoppedError`; the turn context carries it. */
  readonly signal: AbortSignal;
  /** The turn ended (normally, stopped or failed). Call once, in `finally`. */
  readonly end: () => void;
  /**
   * The answering agent holds its text until a verdict
   * (`ChatAgent.holdsContentUntilVerdict`): a stop then keeps none of it.
   */
  readonly holdText: () => void;
}

/**
 * The web chat's running streamed turns, per session scope, in this process.
 * The stream route lists a turn for as long as it runs; `POST /api/chat/stop`
 * and the chat reset stop it through the turn's abort signal. Per process,
 * like the steering bus: a stop reaches a turn only on the instance it runs on.
 */
export class RunningChatTurns {
  readonly #turns = new Map<string, Set<RunningTurn>>();

  /**
   * Lists a turn of `scope`, as soon as the request arrives: a stop sent
   * right after the message, while the agent is still being resolved, is
   * not lost, and the turn starts already stopped.
   */
  begin(scope: string): RunningChatTurn {
    const controller = new AbortController();
    let resolveEnded: () => void = () => undefined;
    const ended = new Promise<void>((resolve) => {
      resolveEnded = resolve;
    });
    const turn: RunningTurn = {
      controller,
      keepText: true,
      ended,
      end: () => {
        const turns = this.#turns.get(scope);
        turns?.delete(turn);
        if (turns?.size === 0) this.#turns.delete(scope);
        resolveEnded();
      },
    };
    const turns = this.#turns.get(scope) ?? new Set<RunningTurn>();
    turns.add(turn);
    this.#turns.set(scope, turns);
    return {
      signal: controller.signal,
      end: turn.end,
      holdText: () => {
        turn.keepText = false;
      },
    };
  }

  /** Whether a turn of `scope` is running. */
  isRunning(scope: string): boolean {
    return (this.#turns.get(scope)?.size ?? 0) > 0;
  }

  /**
   * Stops every running turn of `scope` and waits up to `waitMs` for them to
   * end. `not_running` when none ran; `stopped` when all ended in time;
   * `stopping` when one still runs (it ends at its next step).
   */
  async stop(scope: string, waitMs: number): Promise<'not_running' | 'stopped' | 'stopping'> {
    const turns = [...(this.#turns.get(scope) ?? [])];
    if (turns.length === 0) return 'not_running';
    for (const turn of turns) {
      if (!turn.controller.signal.aborted) {
        turn.controller.abort(new TurnStoppedError({ keepText: turn.keepText }));
      }
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), waitMs);
      timer.unref?.();
    });
    try {
      const ended = await Promise.race([
        Promise.all(turns.map((turn) => turn.ended)).then(() => true as const),
        timeout,
      ]);
      return ended ? 'stopped' : 'stopping';
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}
