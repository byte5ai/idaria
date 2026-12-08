/**
 * ADR-0420 / ADR-0423 — which Conductor run, step and action a deterministic
 * action runs for, as the kernel knows it. Only the run executor opens one
 * (`openConductorAction`); nothing a plugin can reach writes it.
 *
 * - Kernel services an action calls (the operator direct send) read run and
 *   step from here instead of trusting what the plugin states.
 * - The handler gate of a `conductor_only` tool runs the plugin's handler only
 *   inside the scope of the step whose action is that tool, of the plugin
 *   that declared it (ADR-0423).
 *
 * The scope is for one handler call. It ends when the step settles (returns,
 * throws, or runs into its timeout): work the handler left running after that
 * reads no scope. Every turn entry clears it (`outsideConductorAction`), so a
 * turn started from inside an action runs without it.
 *
 * Lives in this package because the orchestrator's turn entries clear it.
 * The store is module-private; see the note at `store` for what that does
 * and does not protect.
 */

import { AsyncLocalStorage } from 'node:async_hooks';

export interface ConductorActionScope {
  readonly runId: string;
  readonly stepId: string;
  /** ADR-0423 — the action id of the step (the tool it dispatches). */
  readonly actionId?: string;
  /** ADR-0423 — the plugin whose manifest declared that action. */
  readonly declaringPluginId?: string;
}

interface ActionState {
  readonly scope: ConductorActionScope;
  active: boolean;
}

// Module-private on purpose (security review of #2658): a store under a
// global key (`Symbol.for`) could be entered by any code in the process.
// This is not a hard boundary: an uploaded plugin resolves `@idaria/orchestrator`
// to the kernel's own module instance (symlinked), so it can import this
// module and open a scope. ADR-0423 still holds (the registry hands no
// dispatcher a `conductor_only` handler), but `runId`/`stepId` read by
// ADR-0420 services can be forged by such code, as before. Opening is kept
// out of the package index; a boot-time handle is the follow-up issue.
const store = new AsyncLocalStorage<ActionState | null>();

/** One action step the run executor opened. */
export interface ConductorAction {
  run<T>(fn: () => T): T;
  /** Ends the scope: whatever the handler left running is nobody's. */
  end(): void;
}

/** Opens the scope of one action step. Kernel code only (the run executor). */
export function openConductorAction(scope: ConductorActionScope): ConductorAction {
  const state: ActionState = { scope: Object.freeze({ ...scope }), active: true };
  return {
    run: (fn) => store.run(state, fn),
    end: () => {
      state.active = false;
    },
  };
}

/** {@link openConductorAction} around one call, ended when it settles. */
export function runInConductorAction<T>(scope: ConductorActionScope, fn: () => T): T {
  const action = openConductorAction(scope);
  let result: T;
  try {
    result = action.run(fn);
  } catch (err) {
    action.end();
    throw err;
  }
  if (result instanceof Promise) return result.finally(() => action.end()) as T;
  action.end();
  return result;
}

/** The action step the current call runs for, `undefined` outside one or after it settled. */
export function currentConductorAction(): ConductorActionScope | undefined {
  const state = store.getStore();
  return state?.active === true ? state.scope : undefined;
}

/** Runs `fn` outside every action step (a turn entry, ADR-0423). */
export function outsideConductorAction<T>(fn: () => T): T {
  return store.run(null, fn);
}

/**
 * {@link outsideConductorAction} for a stream: `make` is called NOW (a turn
 * entry captures its context at the call, not at the first advance) and
 * every `next`, `return` and `throw` runs outside every action step too,
 * passed through to the inner generator unchanged.
 */
export function outsideConductorActionGenerator<T, R>(make: () => AsyncGenerator<T, R>): AsyncGenerator<T, R> {
  const inner = store.run(null, make);
  const outer: AsyncGenerator<T, R> = {
    next: (...args: [] | [unknown]) => store.run(null, () => inner.next(...args)),
    return: (value: R | PromiseLike<R>) => store.run(null, () => inner.return(value)),
    throw: (err: unknown) => store.run(null, () => inner.throw(err)),
    [Symbol.asyncIterator]: () => outer,
    [Symbol.asyncDispose]: async () => {
      await store.run(null, () => inner.return(undefined as never));
    },
  };
  return outer;
}
