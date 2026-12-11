// Publishes 'targetedSend' and 'chatSend@2' as PER-CALLER services
// (#2043, #2091). The facade adds what a plugin cannot be trusted to state
// itself: which plugin is calling. A scope, a process and a subscription
// belong to the plugin that created them.

import {
  CHAT_SEND_V2_SERVICE_NAME,
  perCallerService,
  type ExecutionAuthorizationService,
} from '@idaria/plugin-api';

import { KERNEL_SERVICE_CALLER, type ServiceRegistry } from '../platform/serviceRegistry.js';
import type { ChatSendService } from './chatSendService.js';
import { sendDirectAsOwnIdentity, type OwnIdentityDirectSendDeps } from './ownIdentityDirectSend.js';
import { createScopedSendService, type ScopedSendServiceDeps } from './scopedSendService.js';
import type { TargetedDeliveryService } from './targetedDeliveryService.js';

type SendInput<T extends (...args: never[]) => unknown> = Parameters<T>[0];

export function publishSendServices(deps: {
  serviceRegistry: ServiceRegistry;
  targeted: TargetedDeliveryService;
  chat: ChatSendService;
  /** #2091 — what 'chatSend@2' needs beyond the delivery itself.
   *  Absent (no database): it is not published. */
  scoped?: {
    executionFor: (pluginId: string) => ExecutionAuthorizationService | undefined;
    direct: OwnIdentityDirectSendDeps;
    messages?: () => ScopedSendServiceDeps['messages'];
    readiness?: ScopedSendServiceDeps['readiness'];
    log?: (message: string) => void;
  };
}): void {
  const callerPluginId = (pluginId: string): string | undefined =>
    pluginId === KERNEL_SERVICE_CALLER.pluginId ? undefined : pluginId;

  deps.serviceRegistry.provide(
    'targetedSend',
    perCallerService((caller) => ({
      sendToPrincipal: (input: SendInput<TargetedDeliveryService['sendToPrincipal']>) =>
        deps.targeted.sendToPrincipal(input, callerPluginId(caller.pluginId)),
    })),
  );
  // #2091 — a post into a chat is drawn from an execution scope
  // (`chatSend@2`); the bare name `chatSend` provides nothing.
  // `targetedSend` above has one major and stays.
  const scoped = deps.scoped;
  if (!scoped) return;
  deps.serviceRegistry.provide(
    CHAT_SEND_V2_SERVICE_NAME,
    perCallerService((caller) => {
      const messages = scoped.messages?.();
      return createScopedSendService({
        // The kernel runs no process: with an empty id no scope is its own.
        callerPluginId: callerPluginId(caller.pluginId) ?? '',
        execution: () => scoped.executionFor(caller.pluginId),
        chat: deps.chat,
        direct: async (input, subscriptions) => {
          const report = await sendDirectAsOwnIdentity(scoped.direct, input, caller.pluginId, { subscriptions });
          const delivery = report.deliveries[0]?.outcome;
          if (delivery) return delivery;
          const diagnostic = report.diagnostics[0];
          return {
            outcome: 'unreachable',
            code: 'channel_error',
            message: diagnostic ? `${diagnostic.code}: ${diagnostic.message}` : 'the message could not be sent',
          };
        },
        ...(messages ? { messages } : {}),
        ...(scoped.readiness ? { readiness: scoped.readiness } : {}),
        ...(scoped.log ? { log: scoped.log } : {}),
      });
    }),
  );
}
