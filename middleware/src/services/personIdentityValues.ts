/**
 * ADR 0426 D3 — the person a user purge erases, as one value set per
 * identity form. A declared person key matches a row when the column (or the
 * jsonb value at its path) equals one value of its form's set.
 *
 * Everything comes from the purge's plan (`planPurge`): the resolved idaria
 * user id, the linked channel identities, the accounts and the e-mails, all
 * read before the identity step deletes the links. A `<kind>~<id>` selector
 * the graph knows no person for still yields its own identity, so a
 * channel-only person a plugin stored is reached.
 */

import { channelUserPrincipal } from '@idaria/channel-sdk';
import { conversationPrincipal } from '@idaria/orchestrator';
import type { PersonIdentityForm, PersonKeyDeclaration } from '@idaria/plugin-api';

/** One channel identity of the person: `teams` + AAD object id, `web` + `users.id`, … */
export interface PersonChannelIdentity {
  readonly channelKind: string;
  readonly channelUserId: string;
}

export interface PersonIdentityInput {
  /** The idaria user id (also a uuid no cluster has: datasets and processes
   *  are keyed by the raw id, plugins may be too). */
  readonly idariaUserId?: string;
  /** `users.id` of the person's web accounts. */
  readonly accountIds: readonly string[];
  readonly identities: readonly PersonChannelIdentity[];
  /** The purge's person e-mails (ADR 0417 rule). */
  readonly emails: readonly string[];
  /** The Entra object ids of the person's accounts (their sign-in `sub`),
   *  which may have no linked Teams identity. Added to `aad_object_id`. */
  readonly accountAadObjectIds?: readonly string[];
}

export interface PersonValueSets {
  readonly forms: Readonly<Record<PersonIdentityForm, readonly string[]>>;
  /** For `channel_user_id` keys narrowed by `channel`. */
  readonly identities: readonly PersonChannelIdentity[];
}

/** Forms whose values are compared without case: the producers lower-case
 *  principals and e-mails, and an AAD object id is a GUID. Their sets hold
 *  lower-case values; the column side is lowered in SQL. */
export const CASE_INSENSITIVE_FORMS: ReadonlySet<PersonIdentityForm> = new Set<PersonIdentityForm>([
  'aad_object_id',
  'principal',
  'routing_principal',
  'email',
]);

/** The channel-user kind of spec 2042 §5.3 per channel (`ChannelUserKind`). */
const ROUTING_USER_KIND: Readonly<Record<string, string>> = Object.freeze({
  teams: 'teams-aad',
  slack: 'slack-user',
  discord: 'discord-user',
  whatsapp: 'whatsapp-phone',
  telegram: 'telegram-chat',
});

function unique(values: Iterable<string | undefined>, lower = false): string[] {
  const out = new Set<string>();
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) out.add(lower ? trimmed.toLowerCase() : trimmed);
  }
  return [...out];
}

/** The identities of a `<kind>~<id>` selector, for a person the graph does
 *  not know. Empty for any other selector. */
export function selectorIdentity(selector: string): PersonChannelIdentity[] {
  const tilde = selector.indexOf('~');
  if (tilde <= 0) return [];
  const channelKind = selector.slice(0, tilde).trim();
  const channelUserId = selector.slice(tilde + 1).trim();
  return channelKind && channelUserId ? [{ channelKind, channelUserId }] : [];
}

export function buildPersonValueSets(input: PersonIdentityInput): PersonValueSets {
  const identities = input.identities.filter((i) => i.channelKind.length > 0 && i.channelUserId.length > 0);
  const emails = unique(input.emails, true).filter((e) => e.includes('@'));
  const forms: Record<PersonIdentityForm, readonly string[]> = {
    idaria_user_id: unique([input.idariaUserId]),
    account_id: unique(input.accountIds),
    channel_identity: unique(identities.map((i) => `${i.channelKind}:${i.channelUserId}`)),
    channel_user_id: unique(identities.map((i) => i.channelUserId)),
    aad_object_id: unique(
      [
        ...identities.filter((i) => i.channelKind === 'teams').map((i) => i.channelUserId),
        ...(input.accountAadObjectIds ?? []),
      ],
      true,
    ),
    principal: unique(identities.map((i) => conversationPrincipal(i.channelUserId)), true),
    routing_principal: unique(
      [
        ...identities.map((i) =>
          channelUserPrincipal({ kind: ROUTING_USER_KIND[i.channelKind] ?? i.channelKind, id: i.channelUserId }),
        ),
        ...emails.map((e) => channelUserPrincipal({ kind: 'custom', id: e, email: e })),
      ],
      true,
    ),
    email: emails,
  };
  return { forms, identities };
}

/** The values one declared key is compared with. */
export function valuesForKey(sets: PersonValueSets, key: PersonKeyDeclaration): readonly string[] {
  if (key.form === 'channel_user_id' && key.channel) {
    return unique(sets.identities.filter((i) => i.channelKind === key.channel).map((i) => i.channelUserId));
  }
  return sets.forms[key.form];
}

/** Whether the person has any value at all (else the plugin layer has nothing to match). */
export function hasPersonValues(sets: PersonValueSets): boolean {
  return Object.values(sets.forms).some((values) => values.length > 0);
}
