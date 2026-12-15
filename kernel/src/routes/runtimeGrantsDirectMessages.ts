import { TURN_TIME_ZONE } from '@idaria/orchestrator';

import type { DirectMessageGrantStore } from '../channels/adminDirectSend/grantStore.js';
import {
  parsePolicyBody,
  policyView,
  type DirectMessagePolicy,
  type DirectMessagePolicyView,
  type DirectMessagesDeclaration,
} from '../channels/adminDirectSend/policy.js';
import type { Transaction } from '../platform/transaction.js';
import type { PluginCatalog } from '../plugins/manifestLoader.js';

/**
 * ADR-0420 — the direct-message part of the grants route (`runtimeGrants.ts`):
 * parsing `direct_messages`, the bound "never more than the declaration", the
 * write, and what the view, the revision and the audit row show.
 *
 * `direct_messages: null` revokes the grant; an object is the COMPLETE policy
 * (an absent key of the body leaves the grant alone, like every other key of
 * the route). The route itself, its lock, the re-activation and the audit
 * write stay in `runtimeGrants.ts`; this module has no route of its own.
 */

export interface DirectMessageGrantDeps {
  readonly catalog?: PluginCatalog;
  readonly directMessageGrantStore?: DirectMessageGrantStore;
  /** Whether an agent with this slug exists. Absent: not checked. */
  readonly agentExists?: (agentSlug: string) => boolean;
  /** The ids of these directory people the kernel holds (any status).
   *  Absent: not checked. */
  readonly knownPersonIds?: (personIds: readonly string[]) => Promise<ReadonlySet<string>>;
}

interface Refusal {
  readonly status: number;
  readonly code: string;
  readonly message: string;
}

/** `direct_messages` of a PUT: `null` revokes, a policy replaces. */
export type DirectMessagesRequest = DirectMessagePolicy | null;

/** What the consent surface shows. */
export interface DirectMessagesGrantView {
  /** `permissions.direct_messages` of the installed manifest. */
  readonly declared: DirectMessagesDeclaration | null;
  /** The policy on record, narrowed to the declared channel types. `null` =
   *  nothing granted. */
  readonly granted: DirectMessagePolicyView | null;
  readonly granted_by: string | null;
  readonly granted_at: string | null;
  /** A row exists whose policy the kernel cannot read, or the read failed:
   *  nothing is in effect, and the administrator should grant again. */
  readonly unreadable: boolean;
}

export function declaredDirectMessagesOf(deps: DirectMessageGrantDeps, id: string): DirectMessagesDeclaration | null {
  return deps.catalog?.get(id)?.plugin.permissions_summary?.direct_messages ?? null;
}

/** Parse `body.direct_messages`. */
export function parseDirectMessagesBody(raw: unknown): { readonly value: DirectMessagesRequest } | Refusal {
  if (raw === null) return { value: null };
  const parsed = parsePolicyBody(raw, TURN_TIME_ZONE);
  if (!parsed.ok) {
    return { status: 400, code: 'runtime.invalid_direct_messages', message: `direct_messages: ${parsed.error}` };
  }
  return { value: parsed.value };
}

/** Everything that can be refused without a read. */
export function checkDirectMessagesRequest(
  deps: DirectMessageGrantDeps,
  id: string,
  request: DirectMessagesRequest,
): Refusal | null {
  if (!deps.directMessageGrantStore) {
    return {
      status: 503,
      code: 'runtime.direct_messages_unavailable',
      message: 'direct-message grants require a database — none is configured',
    };
  }
  if (request === null) return null;
  const declared = declaredDirectMessagesOf(deps, id);
  if (!declared) {
    return {
      status: 400,
      code: 'runtime.direct_messages_not_declared',
      message: `agent '${id}' does not declare permissions.direct_messages — consent cannot exceed the declaration`,
    };
  }
  const undeclared = request.channelTypes.filter((type) => !declared.channels.includes(type));
  if (undeclared.length > 0) {
    return {
      status: 400,
      code: 'runtime.direct_messages_channel_not_declared',
      message: `agent '${id}' does not declare ${undeclared.join(', ')} in permissions.direct_messages — consent cannot exceed the declaration`,
    };
  }
  // Without a way to check agents, every agent is unknown (fail closed).
  const agentExists = deps.agentExists ?? ((): boolean => false);
  const unknownAgents = request.agentSlugs.filter((slug) => !agentExists(slug));
  if (unknownAgents.length > 0) {
    return {
      status: 400,
      code: 'runtime.direct_messages_unknown_agent',
      message: `no agent ${unknownAgents.map((slug) => `'${slug}'`).join(', ')} exists on this instance`,
    };
  }
  return null;
}

/** The read-backed part: every listed person must be in the directory. */
export async function checkDirectMessagesPeople(
  deps: DirectMessageGrantDeps,
  request: DirectMessagesRequest,
): Promise<Refusal | null> {
  if (request === null || request.recipients.mode !== 'list' || !deps.knownPersonIds) return null;
  const ids = request.recipients.personIds;
  if (ids.length === 0) return null;
  let known: ReadonlySet<string>;
  try {
    known = await deps.knownPersonIds(ids);
  } catch {
    return {
      status: 503,
      code: 'runtime.direct_messages_unavailable',
      message: 'the directory could not be read to check the recipient list — try again',
    };
  }
  const unknown = ids.filter((personId) => !known.has(personId));
  if (unknown.length === 0) return null;
  return {
    status: 400,
    code: 'runtime.direct_messages_unknown_person',
    message: `the directory holds no person ${unknown.join(', ')}`,
  };
}

export async function writeDirectMessages(
  deps: DirectMessageGrantDeps,
  id: string,
  request: DirectMessagesRequest,
  actor: string,
  tx?: Transaction,
): Promise<void> {
  const store = deps.directMessageGrantStore;
  if (!store) return;
  if (request === null) {
    await store.revoke(id, tx);
    return;
  }
  await store.put(id, request, actor, tx);
}

export async function directMessagesViewOf(deps: DirectMessageGrantDeps, id: string): Promise<DirectMessagesGrantView> {
  const declared = declaredDirectMessagesOf(deps, id);
  const empty = { declared, granted: null, granted_by: null, granted_at: null };
  if (!deps.directMessageGrantStore) return { ...empty, unreadable: false };
  try {
    const grant = await deps.directMessageGrantStore.get(id);
    if (!grant) return { ...empty, unreadable: false };
    if (!grant.policy) return { ...empty, granted_by: grant.grantedBy, granted_at: grant.grantedAt.toISOString(), unreadable: true };
    const narrowed = {
      ...grant.policy,
      channelTypes: grant.policy.channelTypes.filter((type) => declared?.channels.includes(type) === true),
    };
    return {
      declared,
      granted: policyView(narrowed),
      granted_by: grant.grantedBy,
      granted_at: grant.grantedAt.toISOString(),
      unreadable: false,
    };
  } catch {
    return { ...empty, unreadable: true };
  }
}

/** The policy on record for the audit row and the revision; `undefined` =
 *  none. THROWS when the read fails, like the other snapshot reads. */
export async function directMessagesSnapshotOf(
  deps: DirectMessageGrantDeps,
  id: string,
  tx?: Transaction,
): Promise<DirectMessagePolicyView | 'unreadable' | undefined> {
  const grant = await deps.directMessageGrantStore?.get(id, tx);
  if (!grant) return undefined;
  return grant.policy ? policyView(grant.policy) : 'unreadable';
}

type Snapshot = DirectMessagePolicyView | 'unreadable' | undefined;

/** The change lines of the audit row and the log (empty = no change). */
export function directMessagesChanges(before: Snapshot, after: Snapshot): string[] {
  if (JSON.stringify(before ?? null) === JSON.stringify(after ?? null)) return [];
  if (after === undefined) return ['revoked direct messages'];
  if (after === 'unreadable') return ['direct-message grant became unreadable'];
  const lines = [
    before === undefined || before === 'unreadable'
      ? `granted direct messages ${JSON.stringify(after)}`
      : `changed direct-message policy to ${JSON.stringify(after)}`,
  ];
  // ADR-0420 — widening to the whole directory is named on its own.
  const wasDirectory = before !== undefined && before !== 'unreadable' && before.recipients.mode === 'directory';
  if (after.recipients.mode === 'directory' && !wasDirectory) {
    lines.push('widened direct-message recipients to the whole directory');
  }
  return lines;
}
