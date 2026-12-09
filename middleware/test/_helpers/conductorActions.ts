// #2663 — the Conductor action scope opens only through the handle taken once
// per process. Tests that run in the kernel's module instance share this one.

import { installConductorActionScope } from '../../src/conductor/actionScope.js';

export const conductorActions = installConductorActionScope();
