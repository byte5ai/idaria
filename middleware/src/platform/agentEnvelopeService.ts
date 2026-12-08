import {
  perCallerService,
  type AgentEnvelope,
  type AgentEnvelopeResolver,
  type PerCallerFactory,
  type ServiceCaller,
} from '@idaria/plugin-api';

import { effectiveKind, type PluginKind } from '../api/admin-v1.js';

/**
 * Spec 2042 §5.2 / INV-7 — `agentEnvelope@1`: the envelope of ONE agent, by
 * `agents.id`, for a system module that works on that agent's behalf (the
 * canvas presentation helper). A pure lookup in the agent registry: no model,
 * no routing decision (the channel already checked that the user may reach
 * the agent). An agent that cannot serve — unknown, not enabled, not built —
 * has no envelope, and nothing else is ever handed out in its place.
 */

/** What the resolver needs of the agent registry. */
export interface AgentEnvelopeSource<TAgent> {
  getById(agentId: string):
    | {
        readonly agent: { readonly id: string; readonly status: string };
        readonly built: {
          readonly bundle: { readonly agent: TAgent };
          /** ADR 0393 / ADR 0413 — the grant check of the agent's own orchestrator. */
          readonly orchestrator: { holdsPlugin(pluginId: string): boolean };
        };
      }
    | undefined;
}

export class AgentEnvelopeRefusedError extends Error {
  readonly code = 'agent_envelope.not_system_module';
  constructor(pluginId: string) {
    super(`'agentEnvelope' is only given to system modules; plugin '${pluginId}' is not one`);
    this.name = 'AgentEnvelopeRefusedError';
  }
}

export function createAgentEnvelopeResolver<TAgent>(
  source: () => AgentEnvelopeSource<TAgent> | undefined,
): AgentEnvelopeResolver<TAgent> {
  return {
    resolve(agentId: string): AgentEnvelope<TAgent> | undefined {
      if (typeof agentId !== 'string' || agentId.trim().length === 0) return undefined;
      const active = source()?.getById(agentId);
      if (!active || active.agent.id !== agentId || active.agent.status !== 'enabled') return undefined;
      return {
        agentId: active.agent.id,
        agent: active.built.bundle.agent,
        // ADR 0413 — looked up again on every call: a grant change rebuilds
        // the agent, so the orchestrator of this lookup may be stale. An agent
        // that cannot serve any more holds nothing; the instance default
        // (ADR 0366) answers false for every plugin.
        holdsPlugin: (pluginId: string): boolean => {
          if (typeof pluginId !== 'string' || pluginId.length === 0) return false;
          const current = source()?.getById(agentId);
          if (!current || current.agent.id !== agentId || current.agent.status !== 'enabled') return false;
          return current.built.orchestrator.holdsPlugin(pluginId);
        },
      };
    },
  };
}

/**
 * #2550 / ADR-0408 / ADR-0409 — what the caller gets in place of the kernel
 * agent: a facade with exactly the `ChatAgent` contract whose turns follow
 * the rules of a plugin-stated turn (`guardChatAgent`: the user only from the
 * kernel, no identity from the caller's scope, no `fastLaneCall`).
 */
export type EnvelopeAgentFacade<TAgent> = (agent: TAgent, caller: ServiceCaller) => TAgent;

/**
 * The service as the registry publishes it: per caller, system modules only.
 * The agent of an envelope is never the kernel's own object: `wrapAgent`
 * builds the caller's facade for it, and the envelope is a new, frozen
 * object.
 */
export function agentEnvelopeService<TAgent>(
  kindOf: (pluginId: string) => PluginKind | undefined,
  source: () => AgentEnvelopeSource<TAgent> | undefined,
  wrapAgent: EnvelopeAgentFacade<TAgent>,
): PerCallerFactory<AgentEnvelopeResolver<TAgent>> {
  const resolver = createAgentEnvelopeResolver(source);
  return perCallerService((caller) => {
    const kind = kindOf(caller.pluginId);
    if (kind === undefined || effectiveKind(kind) !== 'system-module') {
      throw new AgentEnvelopeRefusedError(caller.pluginId);
    }
    return Object.freeze({
      resolve(agentId: string): AgentEnvelope<TAgent> | undefined {
        const envelope = resolver.resolve(agentId);
        if (envelope === undefined) return undefined;
        return Object.freeze({
          agentId: envelope.agentId,
          agent: wrapAgent(envelope.agent, caller),
          ...(envelope.holdsPlugin !== undefined ? { holdsPlugin: envelope.holdsPlugin } : {}),
        });
      },
    });
  });
}
