// ADR-0420 / ADR-0423 — which Conductor run, step and action a deterministic
// action runs for, as the kernel knows it. The store lives in
// `@idaria/orchestrator` (`conductorActionScope.ts`) because the turn entries
// there clear it; this module is the kernel's import point.
//
// #2663 — a scope opens only through the handle the kernel takes once at boot
// (`installConductorActionScope`, src/index.ts) and hands to the run executor
// (`RealStepEffectsDeps.conductorActions`). The scope ends when the step settles.

export { currentConductorAction, outsideConductorAction } from '@idaria/orchestrator';
// Not in the package index: imported from the module of the same package
// instance the agent runtime's turn entries clear.
export {
  installConductorActionScope,
  type ConductorAction,
  type ConductorActionOpener,
  type ConductorActionScope,
} from '@idaria/orchestrator/dist/conductorActionScope.js';
// ADR 0438 / ADR 0442 — the workflow-step turn scope opens the same way: one
// handle at boot, passed to the run executor (`RealStepEffectsDeps.workflowStepTurns`).
export {
  installWorkflowStepTurns,
  type WorkflowStepTurnOpener,
} from '@idaria/orchestrator/dist/discretion/workflowStepTurn.js';
