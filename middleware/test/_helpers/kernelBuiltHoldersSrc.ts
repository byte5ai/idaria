/**
 * ADR 0447 rule 4 — tests mark the holders they build, as the kernel's wiring
 * does: the holder classes here are the package's classes, marked when they
 * are constructed, and the builders hand the marker on. Taken from the
 * source (`src`) instance of `@idaria/orchestrator`; a test uses the helper of the
 * instance its modules come from (each instance has its own mark).
 */

import { Orchestrator as KernelOrchestrator } from '../../packages/harness-orchestrator/src/orchestrator.js';
import { CliChatAgent as KernelCliChatAgent } from '../../packages/harness-orchestrator/src/cliChatAgent.js';
import { ToolDispatchService as KernelToolDispatchService } from '../../packages/harness-orchestrator/src/toolDispatchService.js';
import { VerifierService as KernelVerifierService } from '../../packages/harness-orchestrator/src/verifierService.js';
import { McpManager as KernelMcpManager } from '../../packages/harness-orchestrator/src/mcp/mcpClient.js';
import { ChannelResolver as KernelChannelResolver, type ChannelResolverOptions } from '../../packages/harness-orchestrator/src/routing/channelResolver.js';
import { buildOrchestratorForAgent as kernelBuildOrchestratorForAgent } from '../../packages/harness-orchestrator/src/buildOrchestrator.js';
import { createCliSubAgent as kernelCreateCliSubAgent } from '../../packages/harness-orchestrator/src/cliSubAgent.js';
import { wrapChatAgentWithFastPath as kernelWrapChatAgentWithFastPath } from '../../packages/harness-orchestrator/src/fastPathAgent.js';
import { withIdentityGuard as kernelWithIdentityGuard } from '../../packages/harness-orchestrator/src/identityGuard/guardedChatAgent.js';
import { managementChatAgent as kernelManagementChatAgent } from '../../packages/harness-orchestrator/src/management/managementChatAgent.js';
import { wrapChatAgentWithUploadIngest as kernelWrapChatAgentWithUploadIngest } from '../../packages/harness-orchestrator/src/uploadIngest.js';
import { markKernelBuilt } from './kernelBootHandlesSrc.js';

export { markKernelBuilt };

export class Orchestrator extends KernelOrchestrator {
  constructor(...args: ConstructorParameters<typeof KernelOrchestrator>) {
    super(...args);
    markKernelBuilt(this);
  }
}

export class CliChatAgent extends KernelCliChatAgent {
  constructor(...args: ConstructorParameters<typeof KernelCliChatAgent>) {
    super(...args);
    markKernelBuilt(this);
  }
}

export class ToolDispatchService extends KernelToolDispatchService {
  constructor(...args: ConstructorParameters<typeof KernelToolDispatchService>) {
    super(...args);
    markKernelBuilt(this);
  }
}

export class VerifierService extends KernelVerifierService {
  constructor(...args: ConstructorParameters<typeof KernelVerifierService>) {
    super(...args);
    markKernelBuilt(this);
  }
}

export class McpManager extends KernelMcpManager {
  constructor(...args: ConstructorParameters<typeof KernelMcpManager>) {
    super(...args);
    markKernelBuilt(this);
  }
}

export class ChannelResolver extends KernelChannelResolver {
  constructor(options: ChannelResolverOptions) {
    super({ markKernelBuilt, ...options });
  }
}

export const buildOrchestratorForAgent: typeof kernelBuildOrchestratorForAgent = (config, deps) =>
  kernelBuildOrchestratorForAgent(config, { markKernelBuilt, ...deps });

export const createCliSubAgent: typeof kernelCreateCliSubAgent = (options) =>
  kernelCreateCliSubAgent({ markKernelBuilt, ...options });

export const wrapChatAgentWithFastPath: typeof kernelWrapChatAgentWithFastPath = (inner, deps) =>
  kernelWrapChatAgentWithFastPath(inner, { markKernelBuilt, ...deps });

export const withIdentityGuard: typeof kernelWithIdentityGuard = (inner, emitter, mark = markKernelBuilt) =>
  kernelWithIdentityGuard(inner, emitter, mark);

export const managementChatAgent: typeof kernelManagementChatAgent = (inner, context, refusal, mark = markKernelBuilt) =>
  kernelManagementChatAgent(inner, context, refusal, mark);

export const wrapChatAgentWithUploadIngest: typeof kernelWrapChatAgentWithUploadIngest = (
  inner,
  decide,
  mark = markKernelBuilt,
) => kernelWrapChatAgentWithUploadIngest(inner, decide, mark);
