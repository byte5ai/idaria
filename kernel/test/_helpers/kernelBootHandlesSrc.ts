// #2716 / ADR 0442 rule 14 — the kernel-slot writers of `kernelBootHandles.ts`,
// taken from the package's `src` instance for tests that combine `src`
// modules. A test uses the helper of the instance its modules come from: each
// instance has its own stores and its own slots.

import { installActingAgent } from '../../packages/harness-agent-runtime/src/actingAgent.js';
import { installChannelAttestation } from '../../packages/harness-agent-runtime/src/attestedChannelTurn.js';
import { installSeededDiscretion } from '../../packages/harness-agent-runtime/src/discretion/seededTurn.js';
import { installAnswerRecordGates } from '../../packages/harness-agent-runtime/src/identityGuard/answerRecordGate.js';
import { installMcpAuthPromptRecorder } from '../../packages/harness-agent-runtime/src/mcp/mcpAuthPromptMint.js';
import { installPendingMcpInputStore, installSharedMcpInputReplayer } from '../../packages/harness-agent-runtime/src/mcp/pendingMcpInput.js';
import { installKernelBuiltMark } from '../../packages/harness-agent-runtime/src/kernelBuilt.js';
import { installMcpKgIngestServers } from '../../packages/harness-agent-runtime/src/mcpKgIngest.js';
import { installMcpPrivacyBypassServers } from '../../packages/harness-agent-runtime/src/mcpPrivacyBypass.js';
import { installRoutedSenders } from '../../packages/harness-agent-runtime/src/routing/routedSender.js';
import { installCallAudiences, installToolAccessAuthority, installWebSessionAccounts } from '../../packages/harness-agent-runtime/src/toolAccessScope.js';
import { installDispatchCaller } from '../../packages/harness-agent-runtime/src/toolCallerContext.js';
import { installPluginSandbox } from '../../packages/harness-agent-runtime/src/tools/pluginSandboxScope.js';
import { installAgentTurns } from '../../packages/harness-agent-runtime/src/turnContext.js';
import { installUploadIngest } from '../../packages/harness-agent-runtime/src/uploadIngest.js';
import { installDatasetVaultKeyFallback } from '../../packages/harness-agent-runtime/src/datasetLinkKey.js';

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
