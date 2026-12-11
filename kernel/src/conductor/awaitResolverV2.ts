/**
 * ADR 0446 — `conductorAwaitResolver@2`: a channel plugin reports a person's
 * answer to a pending human step (ADR-0130), and the kernel decides who that
 * person is.
 *
 *  - Only for an await whose channel type the caller holds (ADR-0302); any
 *    other await reads as one that is no longer pending (`already_resolved`).
 *  - The plugin names the channel user of its own channel (`kind`, `id` of a
 *    `ChannelUserRef`; a `kind` that names a channel type names the await's).
 *    The responder is the person the kernel resolves for that channel user:
 *    the directory person (ADR-0300) or the linked account (ADR-0280), as the
 *    addresses a holder is written with, canonicalised as a holder is. A
 *    channel user the kernel cannot resolve is `not_a_holder`.
 *  - The holder check, the quorum and the outcomes are `resolveAwait`'s.
 *
 * The first major (`conductorAwaitResolver@1`, a responder id the plugin
 * stated) is retired with this one: the kernel no longer registers it.
 */

import type { ChannelUserKind } from '@idaria/channel-sdk';
import type {
  ChannelKind,
  ConductorAwaitOutcome,
  ConductorAwaitResolverV2,
  ConductorAwaitResponderRef,
  KnowledgeGraph,
  ServiceCaller,
} from '@idaria/plugin-api';

import { KERNEL_CHANNEL_TYPES } from '../channels/channelDirectoryFacade.js';
import { linkableChannelKind } from '../channels/channelIdentityLinks.js';
import { CHANNEL_TYPE_BY_USER_KIND } from '../channels/turnOriginGuard.js';
import { canonicalizePrincipalId } from './principalId.js';

/** The addresses a person is reachable as; a holder is written with one of them. */
export interface PersonAddresses {
  readonly mail?: string | null;
  readonly upn?: string | null;
}

/** What the kernel reads to resolve a channel user into a person. */
export interface AwaitResponderSources {
  readonly knowledgeGraph: () => Pick<KnowledgeGraph, 'resolveOrCreateChannelIdentity'> | undefined;
  /** The e-mail of an ACTIVE account (`users.id`); `undefined` when disabled or gone. */
  readonly activeAccountEmail: (userId: string) => Promise<string | undefined>;
  /** The addresses of an ACTIVE directory person with an enabled account, by directory id. */
  readonly activePersonById: (personId: string) => Promise<PersonAddresses | undefined>;
  /** The addresses of an ACTIVE directory person with an enabled account, by AAD object id (Teams). */
  readonly activePersonByObjectId: (aadObjectId: string) => Promise<PersonAddresses | undefined>;
}

type Log = (message: string) => void;

/** A plugin-chosen value for a log line: one line, at most 64 characters. */
function logSafe(value: unknown): string {
  return String(value).replace(/[^\x20-\x7e]/g, '?').slice(0, 64);
}

/** Longer than any await id the Conductor writes (a UUID); read as no pending await. */
const MAX_AWAIT_ID_LENGTH = 128;

/**
 * Whether `pluginId` holds `channelType` for an await (ADR-0302, never a
 * claim): what it claimed, else what its manifest derives, but only while no
 * other plugin claimed the type. A second plugin whose manifest names a type
 * another one acts for does not answer that type's awaits.
 */
export function awaitHoldsChannelType(
  mayState: (pluginId: string, channelType: string) => boolean,
  claimedBy: (channelType: string) => string | undefined,
): (pluginId: string, channelType: string) => boolean {
  return (pluginId, channelType) => {
    const owner = claimedBy(channelType.trim().toLowerCase());
    return (owner === undefined || owner === pluginId) && mayState(pluginId, channelType);
  };
}

/**
 * ADR 0448 — a channel plugin holds a channel type for an await only while an
 * activation of it runs or is active. A facade the plugin resolved before its
 * activation was rolled back, timed out or deactivated then answers nothing.
 * Other callers (a bundled module that passes the kind gate) are unaffected.
 */
export function liveChannelPluginOnly(
  holds: (pluginId: string, channelType: string) => boolean,
  isChannelPlugin: (pluginId: string) => boolean,
  hasLiveActivation: (pluginId: string) => boolean,
): (pluginId: string, channelType: string) => boolean {
  return (pluginId, channelType) =>
    (!isChannelPlugin(pluginId) || hasLiveActivation(pluginId)) && holds(pluginId, channelType);
}

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function addressesOf(person: PersonAddresses | undefined): string[] {
  if (!person) return [];
  return [person.mail, person.upn].filter((a): a is string => typeof a === 'string' && a.trim() !== '');
}

function unique(ids: readonly string[]): string[] {
  return [...new Set(ids.map(canonicalizePrincipalId))].filter((id) => id !== '');
}

/**
 * The holder ids of the person the kernel resolves for `ref` on
 * `channelType`; empty when it resolves nobody. An administrator link (to a person
 * or an account) decides first, as for a turn; else a Teams user the directory
 * lists by object id. A link to a disabled account or a deprovisioned person
 * names nobody.
 */
export async function responderHolderIds(
  sources: AwaitResponderSources,
  channelType: string,
  ref: { readonly kind: string; readonly id: string },
  log: Log,
): Promise<string[]> {
  const stated = CHANNEL_TYPE_BY_USER_KIND[ref.kind as ChannelUserKind];
  if (stated !== undefined && stated !== channelType) return [];
  const channelKind: ChannelKind | undefined = linkableChannelKind(channelType);
  const id = ref.id.trim();
  if (channelKind === undefined || id === '') return [];
  const isAadObjectId = channelKind === 'teams' && GUID_RE.test(id);
  try {
    const kg = sources.knowledgeGraph();
    if (kg) {
      const resolved = await kg.resolveOrCreateChannelIdentity({
        channelKind,
        channelUserId: id,
        ...(isAadObjectId ? { aadObjectId: id } : {}),
      });
      if (resolved.linkedDirectoryPersonId) {
        return unique(addressesOf(await sources.activePersonById(resolved.linkedDirectoryPersonId)));
      }
      if (resolved.linkedUserId) {
        const email = await sources.activeAccountEmail(resolved.linkedUserId);
        return email ? unique([email]) : [];
      }
    }
    if (isAadObjectId) return unique(addressesOf(await sources.activePersonByObjectId(id.toLowerCase())));
    return [];
  } catch (err) {
    // A lookup that fails resolves nobody: the answer is `not_a_holder`, never a guess.
    log(`[conductor] await responder lookup failed — ${logSafe(err instanceof Error ? err.message : err)}`);
    return [];
  }
}

/** What the facade needs of the Conductor and of the channel registry. */
export interface AwaitResolverV2Deps {
  /** The channel type of a pending await, or `undefined` when there is none pending. */
  readonly pendingAwaitChannelType: (awaitId: string) => Promise<string | undefined>;
  /** Whether `pluginId` holds `channelType` (ADR-0302: claimed, else derived). Never claims. */
  readonly holdsChannelType: (pluginId: string, channelType: string) => boolean;
  readonly responderHolderIds: (channelType: string, ref: { readonly kind: string; readonly id: string }) => Promise<string[]>;
  /** `resolveAwait` mapped to its outcome (the `@1` mapping). */
  readonly resolve: (awaitId: string, responderIds: readonly string[], approved: boolean) => Promise<ConductorAwaitOutcome>;
}

/** `conductorAwaitResolver@2` for one caller (kind gate applied by the wiring). */
export function conductorAwaitResolverV2For(
  caller: ServiceCaller,
  deps: AwaitResolverV2Deps,
  log: Log,
): ConductorAwaitResolverV2 {
  const pluginId = caller.pluginId;
  return Object.freeze({
    async resolve(awaitId: string, responder: ConductorAwaitResponderRef, approved: boolean): Promise<ConductorAwaitOutcome> {
      // read once: the checks and the kernel see the same values
      const id = typeof awaitId === 'string' ? awaitId : '';
      const ref =
        responder !== null && typeof responder === 'object'
          ? { kind: (responder as { kind?: unknown }).kind, id: (responder as { id?: unknown }).id }
          : { kind: undefined, id: undefined };
      const decision = approved === true;
      if (id === '' || id.length > MAX_AWAIT_ID_LENGTH) return 'already_resolved';
      let channelType: string | undefined;
      try {
        channelType = await deps.pendingAwaitChannelType(id);
      } catch (err) {
        // an id the store cannot read (not a UUID) names no pending await; the plugin learns nothing more
        log(`[conductor] await lookup for ${logSafe(id)} failed — ${logSafe(err instanceof Error ? err.message : err)}`);
        return 'already_resolved';
      }
      if (channelType === undefined) return 'already_resolved';
      if (KERNEL_CHANNEL_TYPES.has(channelType.toLowerCase()) || !deps.holdsChannelType(pluginId, channelType)) {
        log(
          `[security-audit] conductorAwaitResolver@2: plugin ${pluginId} answered await ${logSafe(id)} of channel type '${logSafe(channelType)}', which it does not hold — read as already_resolved`,
        );
        return 'already_resolved';
      }
      if (typeof ref.kind !== 'string' || typeof ref.id !== 'string') return 'not_a_holder';
      const holderIds = await deps.responderHolderIds(channelType, { kind: ref.kind, id: ref.id });
      if (holderIds.length === 0) return 'not_a_holder';
      return deps.resolve(id, holderIds, decision);
    },
  });
}
