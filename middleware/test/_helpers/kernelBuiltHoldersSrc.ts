/**
 * ADR 0447 rule 4 — tests mark the holders they build, as the kernel's wiring
 * does: the holder classes here are the package's classes, marked when they
 * are constructed, and the builders hand the marker on. Taken from the
 * source (`src`) instance of `@idaria/orchestrator`; a test uses the helper of the
 * instance its modules come from (each instance has its own mark).
 */

import { AgentRuntime as KernelAgentRuntime } from '../../packages/harness-agent-runtime/src/agentRuntime.js';
import { CliChatAgent as KernelCliChatAgent } from '../../packages/harness-agent-runtime/src/cliChatAgent.js';
import { ToolDispatchService as KernelToolDispatchService } from '../../packages/harness-agent-runtime/src/toolDispatchService.js';
import { FactCheckService as KernelFactCheckService } from '../../packages/harness-agent-runtime/src/factCheckService.js';
import { McpManager as KernelMcpManager } from '../../packages/harness-agent-runtime/src/mcp/mcpClient.js';
import { ChannelResolver as KernelChannelResolver, type ChannelResolverOptions } from '../../packages/harness-agent-runtime/src/routing/channelResolver.js';
import { buildAgentRuntime as kernelBuildAgentRuntime } from '../../packages/harness-agent-runtime/src/buildAgentRuntime.js';
import { createCliHelper as kernelCreateCliHelper } from '../../packages/harness-agent-runtime/src/cliHelper.js';
import { wrapChatAgentWithFastLane as kernelWrapChatAgentWithFastLane } from '../../packages/harness-agent-runtime/src/fastLaneAgent.js';
import { withIdentityGuard as kernelWithIdentityGuard } from '../../packages/harness-agent-runtime/src/identityGuard/guardedChatAgent.js';
import { managementChatAgent as kernelManagementChatAgent } from '../../packages/harness-agent-runtime/src/management/managementChatAgent.js';
import { wrapChatAgentWithUploadIngest as kernelWrapChatAgentWithUploadIngest } from '../../packages/harness-agent-runtime/src/uploadIngest.js';
import { markKernelBuilt } from './kernelBootHandlesSrc.js';

export { markKernelBuilt };

export class AgentRuntime extends KernelAgentRuntime {
  constructor(...args: ConstructorParameters<typeof KernelAgentRuntime>) {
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

export class FactCheckService extends KernelFactCheckService {
  constructor(...args: ConstructorParameters<typeof KernelFactCheckService>) {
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

export const buildAgentRuntime: typeof kernelBuildAgentRuntime = (config, deps) =>
  kernelBuildAgentRuntime(config, { markKernelBuilt, ...deps });

export const createCliHelper: typeof kernelCreateCliHelper = (options) =>
  kernelCreateCliHelper({ markKernelBuilt, ...options });

export const wrapChatAgentWithFastLane: typeof kernelWrapChatAgentWithFastLane = (inner, deps) =>
  kernelWrapChatAgentWithFastLane(inner, { markKernelBuilt, ...deps });

export const withIdentityGuard: typeof kernelWithIdentityGuard = (inner, emitter, mark = markKernelBuilt) =>
  kernelWithIdentityGuard(inner, emitter, mark);

export const managementChatAgent: typeof kernelManagementChatAgent = (inner, context, refusal, mark = markKernelBuilt) =>
  kernelManagementChatAgent(inner, context, refusal, mark);

export const wrapChatAgentWithUploadIngest: typeof kernelWrapChatAgentWithUploadIngest = (
  inner,
  decide,
  mark = markKernelBuilt,
) => kernelWrapChatAgentWithUploadIngest(inner, decide, mark);
