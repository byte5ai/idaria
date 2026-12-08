// ADR-0420 / ADR-0423 — which Conductor run, step and action a deterministic
// action runs for, as the kernel knows it. The store lives in
// `@idaria/orchestrator` (`conductorActionScope.ts`) because the turn entries
// there clear it; this module is the kernel's import point.
//
// Set by the run executor around `invokeAction` only; nothing a plugin can
// reach writes it. The scope ends when the step settles.

export { currentConductorAction, outsideConductorAction } from '@idaria/orchestrator';
// Not in the package index (ADR-0423 security review): imported from the
// module of the same package instance the orchestrator's turn entries clear.
export {
  openConductorAction,
  runInConductorAction,
  type ConductorAction,
  type ConductorActionScope,
} from '@idaria/orchestrator/dist/conductorActionScope.js';
