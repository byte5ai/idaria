// #2525 / ADR-0409 — the turn the kernel's dispatcher hands to an agent or to
// a channel's own service (the canvas presentation helper), with the sender
// the dispatcher accepted from the channel that holds it.
//
// A plugin that does not hold a turn's channel (the canvas helper is a system
// function, not a channel) may pass a turn on to `chatAgent@1`, but may not name
// its user. The `chatAgent@1` facade takes the user of such a turn from here:
// the kernel's own record of the turn it handed out, never from the input.
//
// Kernel code only: not a published service. The store is read inside the
// async context the dispatcher opened, so only code that runs as part of the
// handed turn sees it.

import { AsyncLocalStorage } from 'node:async_hooks';

import type { ChatTurnInput } from '@idaria/channel-sdk';
import { kernelTurnIdentity } from '@idaria/orchestrator';

/** The sender of a handed turn, as the dispatcher accepted it. */
export interface HandedTurn {
  readonly userId?: string;
  readonly channelIdentity?: ChatTurnInput['channelIdentity'];
}

interface HandedScope {
  readonly turn: HandedTurn;
  /** False once the handed turn's stream ended: work it left behind is nobody's. */
  active: boolean;
}

const storage = new AsyncLocalStorage<HandedScope>();

/** The turn the dispatcher handed out around the current call, while it runs. */
export function currentHandedTurn(): HandedTurn | undefined {
  const scope = storage.getStore();
  return scope?.active === true ? scope.turn : undefined;
}

/**
 * The sender the kernel established for the work in progress, for a plugin
 * that passes a turn on without holding its channel (#2525): inside an agent
 * turn its canonical user (never the raw channel id a turn without its
 * channel context would read as canonical); else the sender of the handed
 * turn, while it runs; else none.
 */
export function kernelTurnUser(): HandedTurn | undefined {
  const identity = kernelTurnIdentity();
  if (identity !== undefined) {
    return identity.resolvedIdariaUserId ? { userId: identity.resolvedIdariaUserId } : {};
  }
  return currentHandedTurn();
}

/** The sender fields of `input`, frozen: what the facade may restore. */
export function handedTurnOf(input: Pick<ChatTurnInput, 'userId' | 'channelIdentity'>): HandedTurn {
  return Object.freeze({
    ...(typeof input.userId === 'string' && input.userId !== '' ? { userId: input.userId } : {}),
    ...(input.channelIdentity ? { channelIdentity: Object.freeze({ ...input.channelIdentity }) } : {}),
  });
}

/**
 * Runs every advance of the generator `make` returns inside the handed turn;
 * the turn ends with the stream. A teardown failure is logged, never thrown
 * over the reason the stream ended (as `runGeneratorInContext` does).
 */
export async function* runGeneratorAsHandedTurn<T>(
  turn: HandedTurn,
  make: () => AsyncIterable<T>,
  log: (message: string) => void = (m) => console.warn(m),
): AsyncGenerator<T> {
  const scope: HandedScope = { turn, active: true };
  const inner = storage.run(scope, () => make()[Symbol.asyncIterator]());
  let done = false;
  try {
    for (;;) {
      const step = await storage.run(scope, () => inner.next());
      if (step.done) {
        done = true;
        return;
      }
      yield step.value;
    }
  } finally {
    try {
      if (!done && typeof inner.return === 'function') {
        await storage.run(scope, () => inner.return!(undefined));
      }
    } catch (err: unknown) {
      log(`[channels] handed turn teardown failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      scope.active = false;
    }
  }
}
