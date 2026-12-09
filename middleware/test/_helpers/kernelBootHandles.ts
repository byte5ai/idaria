// ADR 0442 (#2696, #2697) — the boot handles the kernel takes in
// `src/index.ts`, taken once per test process from the same package instance
// (`dist`) the kernel modules under test read. A test that needs one imports it
// from here; installing a handle a second time in the same process throws.

import { installArchetypeRegistry } from '@idaria/orchestrator/dist/registry/archetype.js';

export const registerArchetype = installArchetypeRegistry();

