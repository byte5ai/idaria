import type { ChatAgent, ChatStreamEvent, ChatStreamObserver, ChatTurnInput } from '@idaria/channel-sdk';
import type { SemanticAnswer } from '@idaria/channel-sdk';
import {
  runGeneratorInExecutionContext,
  runInExecutionContext,
  type ModelExecutionContext,
} from '@idaria/usage-telemetry';

import { degradedTurnStatus, recordTurnFailure, recordTurnSuccess } from './lastTurnOutcome.js';
import {
  currentLiveTurnId,
  liveTurnStartOf,
  trackLiveTurn,
  trackLiveTurnStream,
  type LiveTurnStart,
} from './liveTurns.js';
import { turnFailureCauseOf } from './turnFailure.js';

const INNER_AGENT = Symbol.for('idaria.agentTurnExecution.inner');

/** The chat agent a {@link withAgentTurnExecution} wrapper runs; any other
 *  agent is returned as it is. */
export function innerChatAgent(agent: ChatAgent): ChatAgent {
  return ((agent as unknown as Record<symbol, ChatAgent | undefined>)[INNER_AGENT]) ?? agent;
}

/**
 * Spec 2042 §5.10 — every turn of an agent is an execution context of the
 * model gateway: the agent turn, charged to and limited by the agent's
 * envelope.
 *
 * The agent runtime's own turn scope (`turnContext`) already marks most of
 * it (`currentAgentTurnExecutionContext`). This wrapper is the outermost
 * layer of an agent's chat agent, so what runs before and after that scope
 * is the agent's too: the fast lane's triage and planner before the loop,
 * the fact check's scorers after it, and the `claude-cli` runtime, which
 * opens no turn scope of its own.
 *
 * Being outermost, it is also where a turn is entered in the list of running
 * turns (`liveTurns`, ADR 0368): from the first step to the end of the call
 * or stream, whichever way it ends. A turn a person started in a channel
 * (the web chat, Telegram, Teams, any messenger) that no other listed turn
 * runs also writes the administrator's last-turn outcome (MOD-48). A
 * consultation, a helper or step inside a turn, and a turn a routine, a
 * trigger, a workflow, a discussion or the Conductor builder started do not.
 *
 * Every property other than `chat` and `chatStream` passes through, so the
 * capabilities a wrapper probes (`holdsContentUntilVerdict`,
 * `offeredToolNames`, …) are the inner agent's.
 */
export function withAgentTurnExecution(agent: ChatAgent, agentSlug: string): ChatAgent {
  const context: ModelExecutionContext = { kind: 'agent_turn', ownerId: agentSlug, agentSlug };
  return new Proxy(agent, {
    get(target, prop, receiver) {
      if (prop === INNER_AGENT) return target;
      if (prop === 'chat') {
        return (input: ChatTurnInput): Promise<SemanticAnswer> => {
          const start = liveTurnStartOf(agentSlug, input);
          const counts = countsAsLastTurn(start);
          const turn = trackLiveTurn(start, () => runInExecutionContext(context, () => target.chat(input)));
          return counts ? recordingAnswerOutcome(turn) : turn;
        };
      }
      if (prop === 'chatStream') {
        return (input: ChatTurnInput, observer?: ChatStreamObserver): AsyncGenerator<ChatStreamEvent> => {
          const start = liveTurnStartOf(agentSlug, input);
          const counts = countsAsLastTurn(start);
          const turn = trackLiveTurnStream(start, () =>
            runGeneratorInExecutionContext(context, () => target.chatStream(input, observer)),
          );
          return counts ? recordingStreamOutcome(turn) : turn;
        };
      }
      const value = Reflect.get(target, prop, receiver) as unknown;
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}

/**
 * MOD-48 — only a turn a person started in a channel counts: the web chat or
 * a messenger, run inside no other listed turn. A routine, a trigger, a
 * workflow step or a discussion states its own origin (ADR 0376); the
 * Conductor builder names no channel, so its turn has no origin at all.
 */
function countsAsLastTurn(start: LiveTurnStart): boolean {
  if (currentLiveTurnId() !== undefined) return false;
  const kind = start.origin?.kind;
  return kind === 'web' || kind === 'channel';
}

/**
 * MOD-48 — a call's answer is the last turn's outcome: a degraded answer
 * (ADR 0404) and a thrown failure are `failed`, anything else `ok`.
 */
async function recordingAnswerOutcome(turn: Promise<SemanticAnswer>): Promise<SemanticAnswer> {
  let answer: SemanticAnswer;
  try {
    answer = await turn;
  } catch (err) {
    recordTurnFailure(err);
    throw err;
  }
  if (answer.degraded === true) recordTurnFailure(new Error(degradedTurnStatus(answer)));
  else recordTurnSuccess();
  return answer;
}

/**
 * MOD-48 — a stream's outcome. Both runtimes report a failed turn by
 * yielding an `error` event and then completing, so a drained stream is no
 * proof of success; a degraded `done` (ADR 0404) is a failure too. A stream
 * its consumer closes before it ends records only what it already reported.
 */
async function* recordingStreamOutcome(
  turn: AsyncGenerator<ChatStreamEvent>,
): AsyncGenerator<ChatStreamEvent> {
  let failure: unknown;
  let finished = false;
  let done = false;
  try {
    for (;;) {
      const step = await turn.next();
      if (step.done) break;
      const event = step.value;
      if (event.type === 'error') {
        failure = turnFailureCauseOf(event) ?? new Error(event.message);
      } else if (event.type === 'done') {
        done = true;
        if (event.degraded === true) {
          failure = new Error(degradedTurnStatus(event, turnFailureCauseOf(event)));
        }
      }
      yield event;
    }
    finished = true;
  } catch (err) {
    failure = err;
    finished = true;
    throw err;
  } finally {
    try {
      await turn.return(undefined);
    } finally {
      if (failure !== undefined) recordTurnFailure(failure);
      else if (finished || done) recordTurnSuccess();
    }
  }
}
