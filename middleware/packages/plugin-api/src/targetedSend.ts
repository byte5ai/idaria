// Targeted delivery service surface (#330 B3) — how an AGENT plugin (e.g. the
// Facilitator) sends a report/DM to one Principal. Published by the kernel via
// `serviceRegistry.provide(TARGETED_SEND_SERVICE_NAME, …)`; plugins MUST treat
// the service as optional (older kernels, no-Postgres deployments degrade the
// group path) and reach it through `ctx.services.get(...)` after declaring the
// service name in their manifest (deny-by-default) — as `optional_requires`,
// NOT `requires`: no plugin provides this capability (the kernel does), so a
// hard `requires` is unresolvable and keeps the consumer from ever activating.
//
// The shapes are plugin-api-OWN on purpose: the dependency direction is
// channel-sdk → plugin-api, so this file must not import the channel-sdk. They
// stay structurally compatible with the channel-sdk's TargetedSendReport.

export const TARGETED_SEND_SERVICE_NAME = 'targetedSend';

export interface TargetedSendRequest {
  /** The `channel_bindings.channel_type` to deliver on (e.g. 'teams'). */
  channelType: string;
  /** Wire-form principal: 'user:<id>' | 'group:<key>'. A group fans out to ALL
   *  current members at send time (one delivery per member, no quorum). */
  principal: string;
  message: {
    text: string;
  };
  /** Send as this agent's OWN channel identity (#2043). The kernel refuses
   *  with code 'no_identity' when the agent has none; no default-bot
   *  fallback. A user who never installed that bot yields
   *  'app_not_installed', a user who blocked it 'blocked'. Only 'user:<id>'
   *  principals; the agent must hold a message subscription for a
   *  conversation the recipient is part of, otherwise 'not_permitted'. */
  asAgentSlug?: string;
  /** The recipient's channel user reference when the caller knows it (copy
   *  `author.kind` / `author.id` of a stored message, #2043). Needed for a
   *  first contact; without it the kernel looks the person up in the roster
   *  and the stored messages of the agent's conversations. Only read
   *  together with `asAgentSlug`. */
  userRef?: { kind: string; id: string };
}

export type TargetedSendDeliveryOutcome =
  /** `conversationId` is the private conversation the message went into, when
   *  the channel reports it. */
  | { outcome: 'delivered'; messageId?: string; conversationId?: string }
  /**
   * ADR-0406 — what the kernel hands back: `code` is a lower-snake-case
   * identifier of the failure class (`channel_error` when the channel plugin
   * gave none). `message` is the channel plugin's fixed sentence, bounded by
   * the kernel (one line, at most 300 characters, replaced by
   * `the channel reported <code>` when it looked like a raw error), or the
   * kernel's own sentence. A channel plugin that threw is never quoted.
   */
  | { outcome: 'unreachable'; code: string; message: string };

export interface TargetedSendResultDiagnostic {
  code: string;
  message: string;
  principalId?: string;
}

/** Structurally mirrors the channel-sdk's TargetedSendReport. `resolution.partial`
 *  means the member list was a lower bound — "delivered to everyone listed" must
 *  not be read as "delivered to every member". */
export interface TargetedSendResult {
  resolution:
    | { kind: 'single-user' }
    | { kind: 'group'; members: readonly string[]; partial: boolean };
  deliveries: readonly { principalId: string; outcome: TargetedSendDeliveryOutcome }[];
  diagnostics: readonly TargetedSendResultDiagnostic[];
}

export interface TargetedSendService {
  sendToPrincipal(request: TargetedSendRequest): Promise<TargetedSendResult>;
}
