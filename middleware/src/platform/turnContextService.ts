// #2578 / ADR-0427 — `turnContext@1` as plugins get it.
//
// The contract (`TurnContextService` in `@idaria/plugin-api`) has three
// read-only members, answered from the kernel's record of the agent turn
// (`kernelTurnRecord`, `kernelTurnUnattended`), never from the turn scope: a
// plugin can read that scope and run code under one of its own making, so the
// scope is no authority for which turn this is (ADR-0409).
//
// The facade follows ADR-0408: a new frozen object with exactly the contract's
// members, closures only, data copied into the contract's fields.

import { kernelTurnRecord, kernelTurnUnattended } from '@idaria/orchestrator';
import {
  TURN_CONTEXT_SERVICE_NAME,
  perCallerService,
  type TurnContextService,
  type TurnContextToolCall,
} from '@idaria/plugin-api';

import { KERNEL_SERVICE_CALLER, type ServiceRegistry } from './serviceRegistry.js';

const nonEmpty = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

/** The `turnContext@1` facade: exactly the members of `TurnContextService`. */
export function turnContextFacade(): TurnContextService {
  const facade: TurnContextService = {
    turnId: () => nonEmpty(kernelTurnRecord()?.turnId),
    isUnattended: () => kernelTurnUnattended(),
    toolCall: () => {
      const record = kernelTurnRecord();
      const call = record?.toolCall;
      const agentSlug = nonEmpty(call?.agentSlug);
      // No id, no turn: the tool call is answered wherever the turn id is.
      if (call === undefined || agentSlug === undefined || nonEmpty(record?.turnId) === undefined) return undefined;
      const channelType = nonEmpty(call.channelType);
      const conversationId = nonEmpty(call.conversationId);
      const callerPrincipalId = nonEmpty(call.callerPrincipalId);
      const copy: TurnContextToolCall = {
        agentSlug,
        ...(channelType !== undefined ? { channelType } : {}),
        ...(conversationId !== undefined ? { conversationId } : {}),
        ...(callerPrincipalId !== undefined ? { callerPrincipalId } : {}),
      };
      return Object.freeze(copy);
    },
  };
  return Object.freeze(facade);
}

/**
 * What a plugin resolves under `turnContext` until the last reader of the
 * turn scope has moved to the facade (#2578, follow-up): the facade's three
 * members, and beside them the members of the kernel's turn scope accessor
 * as before (the "pre-S+8 bridge": `current`, `currentTurnId`, `run`, …).
 * The bridge members are not part of `turnContext@1`. A bridge member of a
 * contract member's name never wins: the facade's are set last.
 *
 * Remove the bridge half once `idaria-integration-odoo` and the bundled
 * readers (knowledge-graph, transcription adapter) ask the facade; the
 * service is then `turnContextFacade()` alone (ADR-0408).
 */
export function turnContextWithBridge(kernelTurnScope: object): TurnContextService {
  return Object.freeze({ ...kernelTurnScope, ...turnContextFacade() });
}

/**
 * Publishes `turnContext`: the kernel's own reads keep the turn scope
 * accessor, every plugin gets {@link turnContextWithBridge}. The name is
 * decorated, so no plugin can `provide` or `replace` it (ADR-0408): a plugin's
 * object in front of the facade would answer other plugins' questions about
 * their turn.
 */
export function provideTurnContextService(registry: ServiceRegistry, kernelTurnScope: object): void {
  registry.decorateOnProvide<object>(
    TURN_CONTEXT_SERVICE_NAME,
    (kernelObject) => {
      const forPlugins = turnContextWithBridge(kernelObject);
      return perCallerService((caller) =>
        caller.pluginId === KERNEL_SERVICE_CALLER.pluginId ? kernelObject : forPlugins,
      ) as unknown as object;
    },
    { providers: [] },
  );
  registry.provide(TURN_CONTEXT_SERVICE_NAME, kernelTurnScope);
}
