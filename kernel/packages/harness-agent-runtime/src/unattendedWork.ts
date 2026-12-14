/**
 * #2603 / ADR-0206 / ADR-0427 — work nobody is there to answer, as the
 * kernel's entry points state it: a routine run, a trigger firing, a
 * Conductor step, an engine turn without an inbound event.
 *
 * The mark is the kernel's: a module-private store, entered only by
 * {@link runAsUnattendedWork}. The agent turn the kernel opens inside it
 * records the mark (`AgentTurnIdentity.mcpUnattended`), and
 * `turnContext@1.isUnattended()` answers from that record and this store,
 * never from the turn scope a plugin can run code under.
 *
 * The mark only restricts (ADR-0206): work started inside unattended work is
 * unattended too, and nothing lifts it. That is why entering it needs no
 * handle: code that marks its own work unattended only takes from itself.
 */

import { AsyncLocalStorage } from 'node:async_hooks';

import { runGeneratorInStore } from './generatorInStore.js';

const unattended = new AsyncLocalStorage<true>();

/** Runs `fn` as unattended work. Kernel entry points: routine, trigger, Conductor step, engine turn. */
export function runAsUnattendedWork<T>(fn: () => T): T {
  return unattended.run(true, fn);
}

/** {@link runAsUnattendedWork} for a stream: every advance runs as unattended work. */
export function runGeneratorAsUnattendedWork<T>(make: () => AsyncIterable<T>): AsyncGenerator<T> {
  return runGeneratorInStore(unattended, true, make);
}

/** True inside work a kernel entry point marked unattended. */
export function isUnattendedWork(): boolean {
  return unattended.getStore() === true;
}
