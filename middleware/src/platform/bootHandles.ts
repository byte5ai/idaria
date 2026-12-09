// ADR 0442 (#2696, #2697) — the one-time boot handles of kernel state that
// lives in `@idaria/orchestrator`. None of these installers is in the package
// index; they are imported from their modules, so the kernel takes them from
// the same package instance its readers use. `src/index.ts` takes each handle
// when the module loads, before any uploaded plugin is loaded, and passes it
// only to the kernel module that writes with it. A second install anywhere in
// the process throws, so an earlier one fails the boot.

export { installCliProfile, type CliProfileSetter } from '@idaria/orchestrator/dist/cliProfile.js';
export { installArchetypeRegistry } from '@idaria/orchestrator/dist/registry/archetype.js';
export { installRouterLookups } from '@idaria/orchestrator/dist/routing/managementRouter.js';
export { installEngineTurns } from '@idaria/orchestrator/dist/facilitatorAgent.js';
export { installConsultationRuns } from '@idaria/orchestrator/dist/consultation/consultationScope.js';
