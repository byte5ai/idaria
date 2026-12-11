/**
 * ADR-0420 / ADR-0423 — which Conductor run, step and action a deterministic
 * action runs for, as the kernel knows it. Only the run executor opens one,
 * through the handle the kernel takes once at boot
 * ({@link installConductorActionScope}); nothing a plugin can reach writes it.
 *
 * - Kernel services an action calls (the administrator direct send) read run and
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
 * Lives in this package because the agent runtime's turn entries clear it.
 * The module exports readers and the clearing only; see the note at `store`.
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
// #2663 — and only a handle opens it: the kernel takes the one handle at boot
// (`installConductorActionScope`), before any plugin is loaded, and hands it to
// the run executor. Code that resolves this module instance (an uploaded
// plugin resolves `@idaria/orchestrator` to the kernel's own) finds no opener:
// a second `install` throws. A control under ADR-0411, not isolation: code in
// the kernel process can still patch the runtime it shares.
const store = new AsyncLocalStorage<ActionState | null>();

/** One action step the run executor opened. */
export interface ConductorAction {
  run<T>(fn: () => T): T;
  /** Ends the scope: whatever the handler left running is nobody's. */
  end(): void;
}

/** The kernel's handle on the action scope. Held by the Conductor's run executor. */
export interface ConductorActionOpener {
  /** Opens the scope of one action step. */
  open(scope: ConductorActionScope): ConductorAction;
  /** {@link ConductorActionOpener.open} around one call, ended when it settles. */
  run<T>(scope: ConductorActionScope, fn: () => T): T;
}

function openAction(scope: ConductorActionScope): ConductorAction {
  const state: ActionState = { scope: Object.freeze({ ...scope }), active: true };
  return {
    run: (fn) => store.run(state, fn),
    end: () => {
      state.active = false;
    },
  };
}

function runInAction<T>(scope: ConductorActionScope, fn: () => T): T {
  const action = openAction(scope);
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

let installed = false;

/**
 * #2663 — the one handle that opens action scopes. The kernel calls this once
 * at boot; every later call throws, so no other code gets an opener.
 */
export function installConductorActionScope(): ConductorActionOpener {
  if (installed) throw new Error('the Conductor action scope is already installed');
  installed = true;
  return Object.freeze({ open: openAction, run: runInAction });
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
