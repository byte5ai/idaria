/**
 * ADR-0393 — the gate one plugin's `ctx.tools.invoke` passes: it gathers the
 * facts of a call (who calls, for which agent) and asks the rule in
 * `toolInvokeGrant.ts`. Built once per plugin context.
 */

import {
  KERNEL_NATIVE_TOOL_NAMES,
  currentActingAgent,
  currentAgentTurn,
  kernelTurnIdentity,
  runAsPluginInvokedHandler,
  runForNoAgent,
  runWithKernelIdentity,
} from '@idaria/orchestrator';

import { effectiveKind, type PluginKind } from '../api/admin-v1.js';
import {
  decideToolInvoke,
  operatorGrantableCapabilityOf,
  runsOnOwnAccount,
  toolInvokeRefusalMessage,
  type ToolInvokeTarget,
  type AgentToolGrants,
  type ToolInvokeAgent,
} from './toolInvokeGrant.js';

import { installActingAgent } from '@idaria/orchestrator/dist/actingAgent.js';
import type { KernelBuiltMarker } from '@idaria/orchestrator/dist/kernelBuilt.js';

/** #2716 / ADR 0442 — the `ctx.tools.invoke` gate's slot of the acting-agent opener, taken when this module loads. */
/** ADR 0447 rule 3 — acts only for a gate the kernel built. */
const actingAgentFor = installActingAgent('toolInvoke');

/**
 * `ctx.tools.invoke` refused a call no grant covers (#909, ADR-0393).
 * Kernel-local on purpose: no plugin-api export, so the public surface is
 * unchanged; callers that need to tell it apart match on `name`.
 */
export class ToolInvokePermissionError extends Error {
  /** ADR-0423 — `conductor_only` when the tool runs only as a workflow action step. */
  readonly code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.name = 'ToolInvokePermissionError';
    if (code !== undefined) this.code = code;
  }
}

/** The slice of the orchestrator registry the gate reads. */
export interface AgentGrantsRegistry {
  getById(agentId: string): ServedAgent | undefined;
}

export interface ServedAgent {
  readonly agent: { readonly id: string; readonly status: string; readonly slug?: string };
  readonly built: { readonly orchestrator: AgentToolGrants };
}

export interface ToolInvokeGateDeps {
  /** ADR 0447 rule 2 — the kernel's marker; without it the gate acts for no agent and refuses such calls (rule 4). */
  readonly markKernelBuilt?: KernelBuiltMarker;
  readonly pluginId: string;
  /** The kind in the catalogue entry of the INSTALLED plugin; `undefined`
   *  when the catalogue does not know the plugin. Never taken from a call. */
  readonly installedKind: PluginKind | undefined;
  /** The plugin's `depends_on` chain, without the plugin itself. */
  readonly dependsOn: readonly string[];
  /** The registry of built agents, for an agent a system module names by id.
   *  Resolved per call: it is published after the first plugins activate. */
  readonly agentRegistry: () => AgentGrantsRegistry | undefined;
  readonly warn: (line: string) => void;
}

/** The registration facts of the tool a call names. */
export interface InvokedTool {
  readonly agentId?: string;
  readonly orchestratorScope?: string;
}

export interface ToolInvokeGate {
  /**
   * Throws when the plugin names an agent it may not name. Asked before any
   * tool is looked at, so the answer is the same for every tool name.
   */
  assertMayNameAgent(toolName: string, namedAgentId: unknown): void;
  /**
   * Throws unless a grant covers running `tool` (ADR-0393) and answers which
   * one did. `operatorKernelCapabilities` are the kernel capabilities the
   * operator granted this plugin (ADR-0407), read by the caller only when
   * {@link operatorGrantCandidate} names one.
   */
  assertCovered(
    toolName: string,
    tool: InvokedTool,
    namedAgentId: unknown,
    operatorKernelCapabilities?: ReadonlySet<string>,
  ): ToolInvokeVia;
  /**
   * ADR-0407 — the kernel capability an operator grant of this plugin could
   * cover for this call, or `undefined`. Lets the caller read the grant only
   * for a call that runs on the plugin's own account (no agent decides it,
   * #2523) and names a kernel tool of a capability, instead of on every call.
   */
  operatorGrantCandidate(toolName: string, tool: InvokedTool, namedAgentId: unknown): string | undefined;
  /**
   * #2507 / ADR-0409 — runs the handler of an allowed call for the agent the
   * decision ran it for, in the kernel's record (agent turn / acting agent,
   * read by `kernelTurnIdentity()` and by a nested grant check) and in the
   * turn scope alike: a named agent as an acting agent with its slug and no
   * person; a call on the plugin's own account (`declared_dependency`,
   * `operator_grant`) for no agent; otherwise the agent the kernel already
   * established. Never the calling plugin's turn scope.
   */
  runHandler<T>(namedAgentId: unknown, via: ToolInvokeVia, fn: () => Promise<T>): Promise<T>;
}

/** What covered an allowed call. */
export type ToolInvokeVia = Extract<ReturnType<typeof decideToolInvoke>, { allowed: true }>['via'];

/**
 * Kernel tools whose registry handler is late-bound to the instances of the
 * most recently built agent (`registerKernelNativeTools`). Run through the
 * registry, they would act on that agent's state, not on the agent the call
 * runs for, so `tools.invoke` never runs them. (`memory` is among them and is
 * routed to the caller's own scope before the gate is asked.)
 */
const AGENT_BOUND_KERNEL_TOOLS: ReadonlySet<string> = new Set(KERNEL_NATIVE_TOOL_NAMES);

function targetOf(toolName: string, tool: InvokedTool): ToolInvokeTarget {
  return {
    name: toolName,
    ownerPluginId: tool.agentId,
    orchestratorScope: tool.orchestratorScope,
    boundToAgentInstance: tool.agentId === undefined && AGENT_BOUND_KERNEL_TOOLS.has(toolName),
  };
}

export function createToolInvokeGate(deps: ToolInvokeGateDeps): ToolInvokeGate {
  const { pluginId } = deps;
  const callerIsSystemModule =
    deps.installedKind !== undefined && effectiveKind(deps.installedKind) === 'system-module';
  const callerDependsOn: ReadonlySet<string> = new Set(deps.dependsOn);

  // Same answer as `agentEnvelope@1`: an enabled agent the registry serves,
  // by its `agents.id`. Anything else names nobody.
  const servedAgent = (namedAgentId: unknown): ServedAgent | undefined => {
    const active =
      typeof namedAgentId === 'string' && namedAgentId.trim().length > 0
        ? deps.agentRegistry()?.getById(namedAgentId)
        : undefined;
    return active !== undefined && active.agent.id === namedAgentId && active.agent.status === 'enabled'
      ? active
      : undefined;
  };

  const agentOf = (namedAgentId: unknown): ToolInvokeAgent => {
    if (namedAgentId !== undefined) {
      return { kind: 'named', grants: servedAgent(namedAgentId)?.built.orchestrator };
    }
    // Only what the kernel itself established counts: the agent kernel code
    // acts for (its fast lane), else the agent whose turn the kernel opened.
    // The turn scope is no authority for either.
    const acting = currentActingAgent();
    if (acting !== undefined) return { kind: 'acting', grants: acting };
    const turn = currentAgentTurn();
    return turn !== undefined ? { kind: 'turn', grants: turn.grants } : { kind: 'none' };
  };

  // A system module built before plugin-api 1.118.0 runs tools for an agent
  // without naming it and is refused. Said once per activation, with
  // what to do, so the cause is in the log and not only in the plugin's own
  // handling of the rejection. Plugin and tool name only, never the input.
  let warnedAgentNotNamed = false;
  const warnAgentNotNamedOnce = (toolName: string): void => {
    if (warnedAgentNotNamed) return;
    warnedAgentNotNamed = true;
    deps.warn(
      `[plugins] system module '${pluginId}' ran '${toolName}' through ctx.tools.invoke without naming the agent it acts for; the call was refused (ADR-0393). Update the plugin to a version built for @idaria/plugin-api 1.118.0 or later. Further refusals of this plugin are not logged.`,
    );
  };

  const gate: ToolInvokeGate = {
    assertMayNameAgent(toolName, namedAgentId) {
      if (namedAgentId === undefined || callerIsSystemModule) return;
      throw new ToolInvokePermissionError(
        toolInvokeRefusalMessage(pluginId, toolName, 'naming_an_agent_not_allowed'),
      );
    },
    runHandler(namedAgentId, via, handler) {
      // #2578 / ADR-0427 — a plugin started this handler, not the turn's tool
      // loop: `turnContext@1` answers it no turn id and no tool call.
      const fn = () => runAsPluginInvokedHandler(handler);
      if (via === 'declared_dependency' || via === 'operator_grant') {
        return runForNoAgent(() => runWithKernelIdentity(undefined, fn));
      }
      if (namedAgentId === undefined) return runWithKernelIdentity(kernelTurnIdentity(), fn);
      const served = servedAgent(namedAgentId);
      const slug = served?.agent.slug;
      if (served === undefined || typeof slug !== 'string' || slug.length === 0) {
        // the call was allowed as the plugin's own tool; no agent to run it for
        return runForNoAgent(() => runWithKernelIdentity(undefined, fn));
      }
      const identity = { agentSlug: slug };
      return actingAgentFor(gate).run(served.built.orchestrator, () => runWithKernelIdentity(identity, fn), identity);
    },
    operatorGrantCandidate(toolName, tool, namedAgentId) {
      if (namedAgentId !== undefined) return undefined;
      const capability = operatorGrantableCapabilityOf(targetOf(toolName, tool));
      if (capability === undefined) return undefined;
      // #2523 — in the turn of an agent that holds this plugin (or for a
      // system module) the agent's grant decides; reading the operator grant
      // there would cost a database round trip for nothing.
      const onOwnAccount = runsOnOwnAccount({
        agent: agentOf(undefined),
        callerIsSystemModule,
        callerPluginId: pluginId,
      });
      return onOwnAccount ? capability : undefined;
    },
    assertCovered(toolName, tool, namedAgentId, operatorKernelCapabilities) {
      const decision = decideToolInvoke({
        callerPluginId: pluginId,
        callerIsSystemModule,
        callerDependsOn,
        tool: targetOf(toolName, tool),
        agent: agentOf(namedAgentId),
        ...(operatorKernelCapabilities !== undefined
          ? { callerOperatorKernelCapabilities: operatorKernelCapabilities }
          : {}),
      });
      if (decision.allowed) return decision.via;
      if (decision.reason === 'system_module_names_no_agent') warnAgentNotNamedOnce(toolName);
      throw new ToolInvokePermissionError(
        toolInvokeRefusalMessage(pluginId, toolName, decision.reason),
      );
    },
  };
  return deps.markKernelBuilt ? deps.markKernelBuilt(gate) : gate;
}
