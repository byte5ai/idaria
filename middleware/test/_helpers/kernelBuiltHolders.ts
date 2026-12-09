/**
 * ADR 0447 rule 4 — tests mark the holders they build, as the kernel's wiring
 * does: the holder classes here are the package's classes, marked when they
 * are constructed, and the builders hand the marker on. Taken from the
 * built (`dist`) instance of `@idaria/orchestrator`; a test uses the helper of the
 * instance its modules come from (each instance has its own mark).
 */

import { Orchestrator as KernelOrchestrator } from '@idaria/orchestrator/dist/orchestrator.js';
import { CliChatAgent as KernelCliChatAgent } from '@idaria/orchestrator/dist/cliChatAgent.js';
import { ToolDispatchService as KernelToolDispatchService } from '@idaria/orchestrator/dist/toolDispatchService.js';
import { VerifierService as KernelVerifierService } from '@idaria/orchestrator/dist/verifierService.js';
import { McpManager as KernelMcpManager } from '@idaria/orchestrator/dist/mcp/mcpClient.js';
import { ChannelResolver as KernelChannelResolver, type ChannelResolverOptions } from '@idaria/orchestrator/dist/routing/channelResolver.js';
import { buildOrchestratorForAgent as kernelBuildOrchestratorForAgent } from '@idaria/orchestrator/dist/buildOrchestrator.js';
import { createCliSubAgent as kernelCreateCliSubAgent } from '@idaria/orchestrator/dist/cliSubAgent.js';
import { wrapChatAgentWithFastPath as kernelWrapChatAgentWithFastPath } from '@idaria/orchestrator/dist/fastPathAgent.js';
import { withIdentityGuard as kernelWithIdentityGuard } from '@idaria/orchestrator/dist/identityGuard/guardedChatAgent.js';
import { managementChatAgent as kernelManagementChatAgent } from '@idaria/orchestrator/dist/management/managementChatAgent.js';
import { wrapChatAgentWithUploadIngest as kernelWrapChatAgentWithUploadIngest } from '@idaria/orchestrator/dist/uploadIngest.js';
import { markKernelBuilt } from './kernelBootHandles.js';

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
