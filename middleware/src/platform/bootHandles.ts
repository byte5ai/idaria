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

// #2716 / ADR 0442 rule 14 — the setters only this module's importer
// (`src/index.ts`) calls: one handle each.
export { installToolAccessAuthority } from '@idaria/orchestrator/dist/toolAccessScope.js';
export { installSharedMcpInputReplayer } from '@idaria/orchestrator/dist/mcp/pendingMcpInput.js';
// ADR 0447 rule 8 — the MCP manager's slot of the pending MCP input store.
export { installPendingMcpInputStore } from '@idaria/orchestrator/dist/mcp/pendingMcpInput.js';
export { installDatasetVaultKeyFallback } from '@idaria/orchestrator/dist/datasetLinkKey.js';

// ADR 0447 rule 1 — the kernel's marker on the holders it built: taken once,
// when `src/index.ts` loads, and passed only through the kernel's wiring.
export { installKernelBuiltMark } from '@idaria/orchestrator/dist/kernelBuilt.js';

// ADR 0450 — the model gateway: the claim of the gate slot (rule 5) and the one
// setter of the mode (rule 3), both used when `src/index.ts` loads.
export { claimModelCallGate, installModelGatewayMode } from '@idaria/usage-telemetry/dist/modelCallMeter.js';

import { installActingAgent } from '@idaria/orchestrator/dist/actingAgent.js';
import { installChannelAttestation } from '@idaria/orchestrator/dist/attestedChannelTurn.js';
import { installSeededDiscretion } from '@idaria/orchestrator/dist/discretion/seededTurn.js';
import { installAnswerRecordGates } from '@idaria/orchestrator/dist/identityGuard/answerRecordGate.js';
import { installMcpAuthPromptRecorder } from '@idaria/orchestrator/dist/mcp/mcpAuthPromptMint.js';
import { installMcpKgIngestServers } from '@idaria/orchestrator/dist/mcpKgIngest.js';
import { installMcpPrivacyBypassServers } from '@idaria/orchestrator/dist/mcpPrivacyBypass.js';
import { installRoutedSenders } from '@idaria/orchestrator/dist/routing/routedSender.js';
import { installCallAudiences, installWebSessionAccounts } from '@idaria/orchestrator/dist/toolAccessScope.js';
import { installDispatchCaller } from '@idaria/orchestrator/dist/toolCallerContext.js';
import { installPluginSandbox } from '@idaria/orchestrator/dist/tools/pluginSandboxScope.js';
import { installAgentTurns } from '@idaria/orchestrator/dist/turnContext.js';
import { installUploadIngest } from '@idaria/orchestrator/dist/uploadIngest.js';
import { installModelGatewayReset } from '@idaria/usage-telemetry/dist/modelCallMeter.js';
import { installPendingMcpInputStore as takePendingMcpInputStore } from '@idaria/orchestrator/dist/mcp/pendingMcpInput.js';

/**
 * #2716 / ADR 0442 rule 14 — takes and drops the `kernel` slot of every writer
 * whose holders take their own slots when their modules load. The kernel's
 * modules need no extra writer; the slot exists for tests, which take it
 * instead (`test/_helpers/kernelBootHandles.ts`). `src/index.ts` calls this
 * when it loads, before any uploaded plugin is loaded, so a later take of the
 * slot throws.
 */
export function closeKernelSlots(): void {
  installActingAgent('kernel');
  installAgentTurns('kernel');
  installAnswerRecordGates('kernel');
  installCallAudiences('kernel');
  installChannelAttestation('kernel');
  installDispatchCaller('kernel');
  installMcpAuthPromptRecorder('kernel');
  installMcpKgIngestServers('kernel');
  installMcpPrivacyBypassServers('kernel');
  installPluginSandbox('kernel');
  installRoutedSenders('kernel');
  installSeededDiscretion('kernel');
  installUploadIngest('kernel');
  installWebSessionAccounts('kernel');
  takePendingMcpInputStore('kernel');
  // ADR 0447 rule 7 — the gateway's reset is for tests only; the kernel takes
  // and drops it so no later caller can.
  installModelGatewayReset();
}
