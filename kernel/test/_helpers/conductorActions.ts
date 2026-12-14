// #2663 — the Conductor action scope opens only through the handle taken once
// per process. Tests that run in the kernel's module instance share this one.

import { installConductorActionScope, installWorkflowStepTurns } from '../../src/conductor/actionScope.js';

export const conductorActions = installConductorActionScope();
// ADR 0442 — the workflow-step turn scope's one handle, likewise.
export const workflowStepTurns = installWorkflowStepTurns();
