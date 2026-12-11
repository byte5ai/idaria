/**
 * ADR 0424 §2/§3 — what a binding may name: a person in the form agent
 * availability uses (`user:<e-mail>`, `user:<kind>:<id>`) or a group
 * (`group:<key>`, a Conductor group). Never an API key (ADR-0101: a key is not
 * a person) and never an agent.
 */

import { formatPrincipal, parsePrincipal } from '@idaria/channel-sdk';

/** Longest principal a binding stores; an e-mail address is at most 320. */
export const ACCESS_SCOPE_PRINCIPAL_MAX_LENGTH = 320;

/** Most bindings one scope may hold; a list beyond this is a group's job. */
export const ACCESS_SCOPE_MAX_BINDINGS_PER_SCOPE = 500;

/** The principal form of an API key caller (`ChannelUserRef { kind: 'custom', id: 'key:<id>' }`). */
const API_KEY_PRINCIPAL_PREFIX = 'user:custom:key:';

export type BindingPrincipalProblem = 'not_a_principal' | 'too_long' | 'api_key';

/** The canonical wire form of `raw`, or why it cannot be bound. */
export function canonicalBindingPrincipal(
  raw: unknown,
): { readonly principal: string } | { readonly problem: BindingPrincipalProblem } {
  if (typeof raw !== 'string') return { problem: 'not_a_principal' };
  const parsed = parsePrincipal(raw);
  if (!parsed) return { problem: 'not_a_principal' };
  const principal = formatPrincipal(parsed);
  if (principal.length > ACCESS_SCOPE_PRINCIPAL_MAX_LENGTH) return { problem: 'too_long' };
  if (principal.startsWith(API_KEY_PRINCIPAL_PREFIX)) return { problem: 'api_key' };
  return { principal };
}
