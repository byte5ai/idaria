/**
 * The order of the model's tool calls, kept across a parallel round.
 *
 * The tool loop runs the calls of one round at the same time, so the order in
 * which their handlers finish says nothing about the order the model made
 * them in. A handler that collects outputs for the end of the turn (a diagram,
 * a generated file) needs that order: the answer text announces the outputs
 * in it. The loop therefore numbers each call when it submits it, in the
 * model's order, and the handler reads the number as
 * `NativeToolCallContext.callSequence`.
 *
 * One process-wide counter: the numbers only have to rise, and only two
 * numbers of the same turn are ever compared.
 */

import { AsyncLocalStorage } from 'node:async_hooks';

import type { NativeToolCallContext } from '@idaria/plugin-api';

const sequences = new AsyncLocalStorage<number>();

let lastSequence = 0;

function nextSequence(): number {
  lastSequence += 1;
  return lastSequence;
}

/**
 * Runs the dispatch of one tool call under the next number. Call it
 * synchronously, once per call and in the model's order, before the first
 * wait of the round: the number is taken on entry.
 */
export function runAsNextToolCall<T>(dispatch: () => T): T {
  return sequences.run(nextSequence(), dispatch);
}

/**
 * `context` with the number of the call this code runs in. A dispatch outside
 * a numbered one (the subscription-CLI bridge) gets the next number: such
 * calls are ordered by their start.
 *
 * Only the two dispatch paths that build a call context use this. A handler
 * started without a context (a helper agent's tool, `ctx.tools.invoke`, a
 * Conductor step) gets no number, and a per-turn buffer leaves its output at
 * the place it arrived.
 */
export function withCallSequence(context: NativeToolCallContext): NativeToolCallContext {
  return { ...context, callSequence: sequences.getStore() ?? nextSequence() };
}
