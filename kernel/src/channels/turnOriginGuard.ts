// #2324 / ADR-0302 — a turn's origin channel type is checked against the
// plugin that states it.
//
// A plugin channel turn names its sender only through `origin` + `userId`
// (`resolveTurnOwnerIdentity`). An administrator link (ADR-0280) or a directory
// person (ADR-0300) turns that sender into an account or a person with
// `per_user` MCP tokens. So the kernel must know the stating plugin holds the
// channel type: Teams for `teams`, Telegram for `telegram`. Every plugin-facing
// entry point that takes an origin — `chatAgent@1`, the `chatAgent` of a
// `channelResolver@1` answer, `CoreApi.handleTurnStream` — is wrapped per
// calling plugin, and a foreign origin is dropped before the turn runs.

import type { ChannelBindingResolver, ChatAgent, ChatTurnInput, ChannelUserKind } from '@idaria/channel-sdk';
import type { ServiceCaller } from '@idaria/plugin-api';
import {
  attestationOf,
  runGeneratorInTurnScope,
  runInTurnScope,
  scopeWithoutIdentity,
  turnContext,
  type AttestedChannelTurn,
} from '@idaria/orchestrator';

import { KERNEL_SERVICE_CALLER } from '../platform/serviceRegistry.js';

import {
  channelResolverFacade,
  chatAgentFacade,
  type KernelChannelResolver,
  type TurnCallScope,
} from './pluginServiceFacades.js';

import type { KernelBuiltMarker } from '@idaria/orchestrator/dist/kernelBuilt.js';
import { installChannelAttestation } from '@idaria/orchestrator/dist/attestedChannelTurn.js';

/** #2716 / ADR 0442 — the origin guard's slot of the attester, taken when this module loads. */
// ADR 0447 rule 3 — writes only for a turn scope of a guard the kernel built.
const attesterFor = installChannelAttestation('originGuard');

/** The Public API channel plugin, the one channel that may state an `api` origin (ADR-0182). */
export const PUBLIC_API_CHANNEL_ID = '@idaria/channel-api';

/** Whether `pluginId` may state `channelType` as a turn origin. */
export type OriginTypeCheck = (pluginId: string, channelType: string) => boolean;

/**
 * The rule. `http` is the kernel's web account room: nobody states it. `api`
 * only the Public API channel. Any other type: the plugin must hold it
 * (`channelTypesOf`: what it claimed, else what its manifest derives).
 */
export function createOriginTypeCheck(channelTypesOf: (pluginId: string) => readonly string[]): OriginTypeCheck {
  return (pluginId, channelType) => {
    const type = channelType.trim().toLowerCase();
    if (type === 'http') return false;
    if (type === 'api') return pluginId === PUBLIC_API_CHANNEL_ID;
    return channelTypesOf(pluginId).some((held) => held.trim().toLowerCase() === type);
  };
}

/** The channel type a `userRef.kind` attests, when it names one. */
export const CHANNEL_TYPE_BY_USER_KIND: Readonly<Partial<Record<ChannelUserKind, string>>> = {
  'teams-aad': 'teams',
  'slack-user': 'slack',
  'telegram-chat': 'telegram',
  'discord-user': 'discord',
  'whatsapp-phone': 'whatsapp',
};

/**
 * #2525 — whether `ref` is an API-key sender: the `custom` kind with the
 * `key:` prefix the API channel gives its keys. The dispatcher turns such a
 * sender into the `api` channel identity of that key, so only the API channel
 * may state one.
 */
export function isApiKeyUserRef(ref: unknown): boolean {
  if (ref === null || typeof ref !== 'object') return false;
  const { kind, id } = ref as { kind?: unknown; id?: unknown };
  return kind === 'custom' && typeof id === 'string' && id.startsWith('key:');
}

/** The sender the kernel established for the work in progress (#2525). */
export interface KernelTurnUser {
  readonly userId?: string;
  readonly channelIdentity?: ChatTurnInput['channelIdentity'];
}

/**
 * ADR-0302 + ADR-0409 — what the kernel checks on a turn a plugin states
 * through `chatAgent@1`.
 */
export interface PluginTurnRules {
  /** Whether a plugin may state a channel type as origin (ADR-0302). */
  readonly mayState: OriginTypeCheck;
  /**
   * Whether the plugin is a channel plugin: a turn it states with neither an
   * origin nor a channel identity is a turn of its own channel, and it names
   * its sender (`userId`).
   */
  readonly isChannelPlugin: (pluginId: string) => boolean;
  /**
   * The sender the kernel established for the work in progress (the agent
   * turn, else the turn the dispatcher handed out), or `undefined`. Taken for
   * a plugin that does not hold the turn's channel.
   */
  readonly kernelUser: () => KernelTurnUser | undefined;
}

/**
 * The ADR-0302 check alone: every caller counts as a channel plugin and there
 * is no kernel turn to take a user from. For unit tests of the origin check;
 * the kernel wires {@link PluginTurnRules} in full.
 */
function rulesOf(rules: PluginTurnRules | OriginTypeCheck): PluginTurnRules {
  return typeof rules === 'function'
    ? { mayState: rules, isChannelPlugin: () => true, kernelUser: () => undefined }
    : rules;
}

type Log = (message: string) => void;

/**
 * `input` without the identity it may not state: an `origin` of a channel type
 * the caller does not hold, and likewise a `channelIdentity` of a channel kind
 * it does not hold (that field names the sender as directly as an origin).
 */
export function guardTurnInputOrigin<T extends Pick<ChatTurnInput, 'origin' | 'channelIdentity'>>(
  input: T,
  pluginId: string,
  mayState: OriginTypeCheck,
  log: Log,
): T {
  if (input === null || typeof input !== 'object') return input;
  const drop: string[] = [];
  const origin = input.origin;
  if (origin) {
    const channelType = typeof origin.channelType === 'string' ? origin.channelType : '';
    if (channelType === '' || !mayState(pluginId, channelType)) drop.push('origin');
  }
  const identity = input.channelIdentity;
  if (identity) {
    const kind = typeof identity.channelKind === 'string' ? identity.channelKind : '';
    if (kind === '' || !mayState(pluginId, kind)) drop.push('channelIdentity');
  }
  if (drop.length === 0) return input;
  log(
    `[security-audit] turn-origin-guard: plugin ${pluginId} stated ${drop.join(' and ')} of a channel it does not hold (${String(
      origin?.channelType ?? identity?.channelKind,
    )}) — dropped, turn runs context-free`,
  );
  return Object.fromEntries(Object.entries(input).filter(([key]) => !drop.includes(key))) as T;
}

/**
 * #2525 / #2526 / ADR-0409 — a turn input a plugin states, with what the
 * kernel does not take from it:
 *
 *  - an `origin` / `channelIdentity` of a channel the plugin does not hold
 *    (ADR-0302, {@link guardTurnInputOrigin});
 *  - `fastLaneCall`: the kernel's fast-lane wrapper sets it below this facade,
 *    no plugin does (the fact check counts it as evidence);
 *  - `userId`, unless the plugin is a channel plugin that holds the channel
 *    of the turn: the origin or channel identity it states passed the check,
 *    or it states neither (the turn is its own channel's). Otherwise the
 *    sender is the kernel's
 *    ({@link PluginTurnRules.kernelUser}) or there is none.
 */
export function guardPluginStatedTurn<T extends ChatTurnInput>(
  input: T,
  pluginId: string,
  rules: PluginTurnRules,
  log: Log,
): T {
  if (input === null || typeof input !== 'object') return input;
  const checked = guardTurnInputOrigin(input, pluginId, rules.mayState, log);
  const dropped =
    (input.origin !== undefined && checked.origin === undefined) ||
    (input.channelIdentity !== undefined && checked.channelIdentity === undefined);
  const out = { ...checked } as Record<string, unknown>;
  if (out['fastLaneCall'] !== undefined) {
    delete out['fastLaneCall'];
    log(`[security-audit] turn-origin-guard: plugin ${pluginId} stated a fastLaneCall — dropped, only the kernel's fast lane sets it`);
  }
  // Only a channel plugin names a sender, and only for a channel it holds:
  // nothing it stated was dropped (an origin-less turn is its own channel's).
  // A plugin of another kind "holds" only the type derived from its own id,
  // which names no channel.
  const holdsChannel = rules.isChannelPlugin(pluginId) && !dropped;
  if (holdsChannel) return out as T;
  const kernel = rules.kernelUser();
  const stated = typeof input.userId === 'string' && input.userId !== '' ? input.userId : undefined;
  delete out['userId'];
  if (kernel?.userId) out['userId'] = kernel.userId;
  if (out['channelIdentity'] === undefined && kernel?.channelIdentity) {
    out['channelIdentity'] = { ...kernel.channelIdentity };
  }
  if (stated !== undefined && stated !== kernel?.userId) {
    log(
      `[security-audit] turn-origin-guard: plugin ${pluginId} named the user of a turn whose channel it does not hold — ${
        kernel?.userId ? "replaced by the kernel's" : 'dropped'
      }`,
    );
  }
  return out as T;
}

/**
 * #2525 — a plugin-stated turn runs in the scope the plugin called from, minus
 * that scope's identity fields (`agentSlug`, `userId`, `mcpUserKey`, …): the
 * turn establishes its own, and a value a plugin put into its scope is not one
 * the kernel accepts (`agentRuntime.ts` inherits `mcpUserKey` from the scope it
 * is called in).
 */
/**
 * ADR-0415 — a channel plugin attests the turn it states for its own channel
 * (room and channel user, `attestedChannelTurn.ts`); any other plugin's turn
 * runs with the attestation cleared, also inside a real person turn, so it
 * never counts as one that answers a person.
 */
function attestationFor(input: ChatTurnInput, pluginId: string, rules: PluginTurnRules): AttestedChannelTurn | null {
  if (!rules.isChannelPlugin(pluginId)) return null;
  const kind: string | undefined = input.channelIdentity?.channelKind;
  const type = input.origin?.channelType;
  if (typeof kind !== 'string' || kind === '' || !rules.mayState(pluginId, kind)) return null;
  if (typeof type !== 'string' || type === '' || !rules.mayState(pluginId, type)) return null;
  // The room must be one of the held channel too: a channel plugin cannot
  // attest a turn in another channel's room (security review of #2649, S4).
  const room = scopeChannelOf(input.sessionScope);
  if (room === undefined || !sameChannel(room, kind, type) || !rules.mayState(pluginId, room)) return null;
  return attestationOf(input);
}

/**
 * ADR-0415 — the channel a session scope names in its leading segment, as
 * every channel spells its rooms (`teams-<id>`, `slack:<id>`, `telegram:<id>`,
 * `<channel>::<id>`); `undefined` when the scope names none (`personal:`,
 * `group:`, `org:`, an opaque id). Without a named channel nothing is attested.
 */
export function scopeChannelOf(sessionScope: unknown): string | undefined {
  if (typeof sessionScope !== 'string') return undefined;
  const match = /^([a-z0-9][a-z0-9_.]*?)(?:::|:|-)./i.exec(sessionScope.trim());
  const channel = match?.[1]?.toLowerCase();
  if (channel === undefined || NON_CHANNEL_SCOPE_PREFIXES.has(channel)) return undefined;
  return channel;
}

/** Leading segments of scopes that name no channel (`scopeId.ts`). */
const NON_CHANNEL_SCOPE_PREFIXES: ReadonlySet<string> = new Set([
  'personal',
  'group',
  'org',
  'routine',
  'schedule',
  'conductor',
]);

const sameChannel = (room: string, kind: string, type: string): boolean =>
  room === kind.toLowerCase() || room === type.toLowerCase();

function pluginStatedTurnScope(
  pluginId: string,
  rules: PluginTurnRules,
  markKernelBuilt: KernelBuiltMarker | undefined,
): TurnCallScope {
  const scope: TurnCallScope = {
    call: (fn, input) =>
      attesterFor(scope).run(attestationFor(input, pluginId, rules), () =>
        runInTurnScope(scopeWithoutIdentity(turnContext.current()), fn),
      ),
    callStream: (make, input) => {
      const attestation = attestationFor(input, pluginId, rules);
      // called by the facade at the stream's first advance (#2550)
      const turnScope = scopeWithoutIdentity(turnContext.current());
      // started in that scope (the subscription-CLI agent captures its context
      // at the call, #1016), and advanced in it
      const attester = attesterFor(scope);
      const inner = attester.run(attestation, () => runInTurnScope(turnScope, make));
      return attester.runGenerator(attestation, () => runGeneratorInTurnScope(turnScope, () => inner));
    },
  };
  return markKernelBuilt ? markKernelBuilt(scope) : scope;
}

/**
 * A `ChatAgent` whose `chat` / `chatStream` take from a turn only what
 * `pluginId` may state ({@link guardPluginStatedTurn}). ADR-0408: a facade
 * with the SDK members only, never the kernel agent.
 *
 * ADR 0447 rule 2 — `markKernelBuilt` is the kernel's marker: only a facade
 * the kernel built attests a channel turn; without it the facade's turns are
 * refused (rule 4).
 */
export function guardChatAgent(
  agent: ChatAgent,
  pluginId: string,
  rules: PluginTurnRules | OriginTypeCheck,
  log: Log,
  markKernelBuilt?: KernelBuiltMarker,
): ChatAgent {
  const full = rulesOf(rules);
  return chatAgentFacade(
    agent,
    (input) => guardPluginStatedTurn(input, pluginId, full, log),
    pluginStatedTurnScope(pluginId, full, markKernelBuilt),
  );
}

const isKernel = (caller: ServiceCaller): boolean => caller.pluginId === KERNEL_SERVICE_CALLER.pluginId;

/**
 * `chatAgent@1` for one caller. The kernel's own reads get the whole bundle
 * (the dispatcher checked the origin). A plugin gets only the guarded `agent`
 * — the part the SDK types (`ChatAgentBundle`): the raw agent runtime and the
 * stores in the bundle would run turns around the guard.
 */
export function chatAgentBundleFor<B extends { readonly agent: ChatAgent }>(
  bundle: B,
  caller: ServiceCaller,
  rules: PluginTurnRules | OriginTypeCheck,
  log: Log,
  markKernelBuilt?: KernelBuiltMarker,
): B | { readonly agent: ChatAgent } {
  if (isKernel(caller)) return bundle;
  return Object.freeze({ agent: guardChatAgent(bundle.agent, caller.agentId, rules, log, markKernelBuilt) });
}

/**
 * `channelResolver@1` for one caller. The kernel's own reads get the resolver.
 * A plugin gets the SDK's `ChannelBindingResolver` (ADR-0408): `resolve` and
 * `resolveAgent`, answers with the SDK's fields only, and the `chatAgent` of
 * every answer guarded.
 */
export function channelResolverFor<R extends KernelChannelResolver>(
  resolver: R,
  caller: ServiceCaller,
  rules: PluginTurnRules | OriginTypeCheck,
  log: Log,
  markKernelBuilt?: KernelBuiltMarker,
): R | ChannelBindingResolver {
  if (isKernel(caller)) return resolver;
  return channelResolverFacade(resolver, (agent) => guardChatAgent(agent, caller.agentId, rules, log, markKernelBuilt));
}
