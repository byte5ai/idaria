/**
 * ADR 0447 rule 2 — the kernel's own factories, called by a test as `src/index.ts`
 * calls them: with the kernel's marker, so the holders they build (channel dispatcher,
 * chat routes, trigger executors, plugin-stated turn scope, tool invoke gate) are
 * marked. A test that checks the refusal of an unmarked holder imports the factory
 * from its module instead.
 */

import { createOrchestratorDispatcher as kernelCreateOrchestratorDispatcher } from '../../src/channels/orchestratorDispatcher.js';
import {
  chatAgentBundleFor as kernelChatAgentBundleFor,
  channelResolverFor as kernelChannelResolverFor,
  guardChatAgent as kernelGuardChatAgent,
} from '../../src/channels/turnOriginGuard.js';
import { mountPublicMcp as kernelMountPublicMcp } from '../../src/mcp/wirePublicMcp.js';
import { createPluginContext as kernelCreatePluginContext } from '../../src/platform/pluginContext.js';
import { createChatRouter as kernelCreateChatRouter } from '../../src/routes/chat.js';
import { createKernelExecutors as kernelCreateKernelExecutors } from '../../src/triggers/kernelExecutors.js';
import { wireTriggers as kernelWireTriggers } from '../../src/triggers/wiring.js';
import { markKernelBuilt } from './kernelBootHandles.js';

export const createOrchestratorDispatcher: typeof kernelCreateOrchestratorDispatcher = (deps) =>
  kernelCreateOrchestratorDispatcher({ markKernelBuilt, ...deps });

export const createChatRouter: typeof kernelCreateChatRouter = (options) =>
  kernelCreateChatRouter({ markKernelBuilt, ...options });

export const createKernelExecutors: typeof kernelCreateKernelExecutors = (deps) =>
  kernelCreateKernelExecutors({ markKernelBuilt, ...deps });

export const wireTriggers: typeof kernelWireTriggers = (deps) => kernelWireTriggers({ markKernelBuilt, ...deps });

export const mountPublicMcp: typeof kernelMountPublicMcp = (app, requireAuth, deps) =>
  kernelMountPublicMcp(app, requireAuth, { markKernelBuilt, ...deps });

export const createPluginContext: typeof kernelCreatePluginContext = (opts) =>
  kernelCreatePluginContext({ markKernelBuilt, ...opts });

export const guardChatAgent: typeof kernelGuardChatAgent = (agent, pluginId, rules, log, mark = markKernelBuilt) =>
  kernelGuardChatAgent(agent, pluginId, rules, log, mark);

export const chatAgentBundleFor: typeof kernelChatAgentBundleFor = (bundle, caller, rules, log, mark = markKernelBuilt) =>
  kernelChatAgentBundleFor(bundle, caller, rules, log, mark);

export const channelResolverFor: typeof kernelChannelResolverFor = (resolver, caller, rules, log, mark = markKernelBuilt) =>
  kernelChannelResolverFor(resolver, caller, rules, log, mark);
