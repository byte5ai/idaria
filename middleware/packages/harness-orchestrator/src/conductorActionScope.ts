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
 * Lives in this package, in a process-wide store, because the orchestrator's
 * turn entries clear it and this package can be loaded twice.
 */

import { processWideStore } from './facilitatorAgent.js';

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

const store = processWideStore<ActionState | null>('idaria.conductorAction');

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
 * every advance runs outside every action step too.
 */
export function outsideConductorActionGenerator<T, R>(make: () => AsyncGenerator<T, R>): AsyncGenerator<T, R> {
  return advanceOutsideConductorAction(store.run(null, make));
}

async function* advanceOutsideConductorAction<T, R>(inner: AsyncGenerator<T, R>): AsyncGenerator<T, R> {
  let done = false;
  try {
    for (;;) {
      const step = await store.run(null, () => inner.next());
      if (step.done) {
        done = true;
        return step.value;
      }
      yield step.value;
    }
  } finally {
    if (!done) await store.run(null, () => inner.return(undefined as never));
  }
}
