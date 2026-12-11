/**
 * ADR-0379 — who a turn was routed for: the sender in the one form
 * availability is keyed by (spec 2042 §5.3). `TurnOrigin.principal` is not it
 * (Teams states the Entra object id there and routes by e-mail), so the
 * management layer keeps what it routed by for the turn it hands on.
 */

import { AsyncLocalStorage } from 'node:async_hooks';

import { runGeneratorInStore } from '../generatorInStore.js';
import { consumerHandles } from '../bootHandles.js';

export interface RoutedSender {
  readonly channelType: string;
  /** Absent: the channel named nobody. */
  readonly principal?: string;
  /**
   * ADR-0389 — the room the turn was routed in, as the router read it
   * (`routeRoomOf`). Room access counts only here. Absent = no room known:
   * nobody has room access in this turn.
   */
  readonly room?: { readonly conversationId?: string; readonly scopeId?: string };
}

/** #2662 — module-private: only the management layer's routing sets it. */
const routedSenders = new AsyncLocalStorage<RoutedSender>();

/** The sender of the routed turn running here; undefined outside one (API, trigger). */
export function currentRoutedSender(): RoutedSender | undefined {
  return routedSenders.getStore();
}

/** Runs work as the turn routed for `sender`. */
export interface RoutedSenderRunners {
  run<T>(sender: RoutedSender, fn: () => T): T;
  runGenerator<T>(sender: RoutedSender, make: () => AsyncIterable<T>): AsyncGenerator<T>;
}

/**
 * #2716 / ADR 0442 — the opener of a routed sender. Slots: the management
 * layer (`management`) and the kernel's channel dispatcher (`dispatcher`, its
 * hand-on) take theirs when their modules load; `kernel` is the kernel's boot
 * slot. Not in the package index.
 */
export const installRoutedSenders = consumerHandles<'dispatcher' | 'kernel' | 'management', RoutedSenderRunners, 'dispatcher' | 'management'>(
  'routed sender',
  ['dispatcher', 'kernel', 'management'],
  {
    run: (sender, fn) => routedSenders.run(sender, fn),
    runGenerator: <T>(sender: RoutedSender, make: () => AsyncIterable<T>) =>
      runGeneratorInStore(routedSenders, sender, make),
  },
  { dispatcher: 'channel dispatcher', management: 'management agent' },
);
