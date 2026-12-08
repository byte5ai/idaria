// ADR-0420 — which Conductor run and step a deterministic action runs for, as
// the kernel knows it. A kernel service a plugin action calls (the operator
// direct send) reads the correlation from here instead of trusting what the
// plugin states, so a plugin cannot attribute its send to another run.
//
// Set by the run executor around `invokeAction` only; nothing a plugin can
// reach writes it.

import { AsyncLocalStorage } from 'node:async_hooks';

export interface ConductorActionScope {
  readonly runId: string;
  readonly stepId: string;
}

const storage = new AsyncLocalStorage<ConductorActionScope>();

/** Run `fn` as the action step `scope`. Kernel code only. */
export function runInConductorAction<T>(scope: ConductorActionScope, fn: () => T): T {
  return storage.run(Object.freeze({ ...scope }), fn);
}

/** The action step the current call runs for, `undefined` outside one. */
export function currentConductorAction(): ConductorActionScope | undefined {
  return storage.getStore();
}
