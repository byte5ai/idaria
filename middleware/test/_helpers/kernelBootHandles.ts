// ADR 0442 (#2696, #2697) — the boot handles the kernel takes in
// `src/index.ts`, taken once per test process from the same package instance
// (`dist`) the kernel modules under test read. A test that needs one imports it
// from here; installing a handle a second time in the same process throws.

import { installArchetypeRegistry } from '@idaria/orchestrator/dist/registry/archetype.js';
import { installConsultationRuns } from '@idaria/orchestrator/dist/consultation/consultationScope.js';
import { installEngineTurns } from '@idaria/orchestrator/dist/facilitatorAgent.js';
import { installActingAgent } from '@idaria/orchestrator/dist/actingAgent.js';
import { installChannelAttestation } from '@idaria/orchestrator/dist/attestedChannelTurn.js';
import { installSeededDiscretion } from '@idaria/orchestrator/dist/discretion/seededTurn.js';
import { installAnswerRecordGates } from '@idaria/orchestrator/dist/identityGuard/answerRecordGate.js';
import { installMcpAuthPromptRecorder } from '@idaria/orchestrator/dist/mcp/mcpAuthPromptMint.js';
import { installPendingMcpInputStore, installSharedMcpInputReplayer } from '@idaria/orchestrator/dist/mcp/pendingMcpInput.js';
import { installKernelBuiltMark } from '@idaria/orchestrator/dist/kernelBuilt.js';
import { installMcpKgIngestServers } from '@idaria/orchestrator/dist/mcpKgIngest.js';
import { installMcpPrivacyBypassServers } from '@idaria/orchestrator/dist/mcpPrivacyBypass.js';
import { installRoutedSenders } from '@idaria/orchestrator/dist/routing/routedSender.js';
import { installCallAudiences, installToolAccessAuthority, installWebSessionAccounts } from '@idaria/orchestrator/dist/toolAccessScope.js';
import { installDispatchCaller } from '@idaria/orchestrator/dist/toolCallerContext.js';
import { installPluginSandbox } from '@idaria/orchestrator/dist/tools/pluginSandboxScope.js';
import { installAgentTurns } from '@idaria/orchestrator/dist/turnContext.js';
import { installUploadIngest } from '@idaria/orchestrator/dist/uploadIngest.js';
import { installDatasetVaultKeyFallback } from '@idaria/orchestrator/dist/datasetLinkKey.js';

export const registerArchetype = installArchetypeRegistry();

/** #2697 — opens engine turns, as the kernel's `agentTurn` service does. */
export const runAsEngineTurn = installEngineTurns();
/** #2697 — opens consultation runs, as the kernel's consultation broker does. */
export const runAsConsultation = installConsultationRuns();

// #2716 / ADR 0442 rule 14 — the `kernel` slot of every writer whose kernel
// holders take their own slots when their modules load (the kernel closes it
// at boot, `closeKernelSlots`), and the single setters `src/index.ts` takes.
// Exported under the names the writers had as package exports.
const agentTurns = installAgentTurns('kernel');
export const openAgentTurn = agentTurns.open;
export const publishAgentTurnAccess = agentTurns.publishAccess;
export const publishAgentTurnGraphRead = agentTurns.publishGraphRead;
export const actingAgent = installActingAgent('kernel');
const attester = installChannelAttestation('kernel');
export const runWithChannelAttestation = attester.run;
export const runGeneratorWithChannelAttestation = attester.runGenerator;
export const runWithCallAudience = installCallAudiences('kernel');
const webSessionAccounts = installWebSessionAccounts('kernel');
export const runAsWebSessionAccount = webSessionAccounts.run;
export const runGeneratorAsWebSessionAccount = webSessionAccounts.runGenerator;
export const runWithDispatchCaller = installDispatchCaller('kernel');
export const runWithSeededDiscretion = installSeededDiscretion('kernel');
const recordGates = installAnswerRecordGates('kernel');
export const runWithAnswerRecordGate = recordGates.run;
export const runGeneratorWithAnswerRecordGate = recordGates.runGenerator;
export const recordMcpAuthPrompt = installMcpAuthPromptRecorder('kernel');
const routedSenders = installRoutedSenders('kernel');
export const runAsRoutedSender = routedSenders.run;
export const runGeneratorAsRoutedSender = routedSenders.runGenerator;
export const setMcpPrivacyBypassServers = installMcpPrivacyBypassServers('kernel');
export const setMcpKgIngestServers = installMcpKgIngestServers('kernel');
export const runInPluginSandbox = installPluginSandbox('kernel');
const uploadIngest = installUploadIngest('kernel');
export const runWithUploadIngest = uploadIngest.run;
export const runTurnWithUploadIngest = uploadIngest.runTurn;
export const runCallWithUploadIngest = uploadIngest.runCall;
export const setToolAccessAuthority = installToolAccessAuthority();
export const setSharedMcpInputReplayer = installSharedMcpInputReplayer('kernel');
export const setDatasetVaultKeyFallback = installDatasetVaultKeyFallback();

// ADR 0447 rule 4 — the kernel's marker on the holders a test builds
// (`kernelBuiltHolders.ts` uses it), and rule 8 — the `kernel` slot of the
// pending MCP input store: its accessor and the store's drop.
export const markKernelBuilt = installKernelBuiltMark();
const pendingMcpInput = installPendingMcpInputStore('kernel');
export const pendingMcpInputStore = pendingMcpInput.store;
export const dropPendingMcpInputStore = pendingMcpInput.dropStore;
