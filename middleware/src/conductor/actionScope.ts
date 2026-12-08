// ADR-0420 / ADR-0423 — which Conductor run, step and action a deterministic
// action runs for, as the kernel knows it. The store lives in
// `@idaria/orchestrator` (`conductorActionScope.ts`) because the turn entries
// there clear it; this module is the kernel's import point.
//
// Set by the run executor around `invokeAction` only; nothing a plugin can
// reach writes it. The scope ends when the step settles.

export {
  currentConductorAction,
  openConductorAction,
  outsideConductorAction,
  runInConductorAction,
  type ConductorAction,
  type ConductorActionScope,
} from '@idaria/orchestrator';
