/**
 * ADR 0424 §8/§9/§12 — the kernel's side of a scoped tool call: whether the
 * people a call is for hold the scope, whether an unattended run's originator
 * does, and the `access_scope.unattended_use` row. Installed into the
 * agent runtime package as its `ToolAccessAuthority`.
 *
 * A reader or originator is a person the kernel names by keys it holds:
 *
 *  - an account (`users.id`): an administrator when the account is active and
 *    passes the standing check a session of it passes (the allow-list for an
 *    Entra account); named `user:<its e-mail>`;
 *  - a Teams participant: an administrator by the Entra object id rule of
 *    §4 (sign-in tenant, active allow-listed account), with the tenant the
 *    Teams channel verified for the activity — absent, not an administrator;
 *  - the owner of an API key, by the account id the key record names (keys
 *    minted without one have no originator); an administrator only when that
 *    account is not a local one (#2852): a local account's authority is the
 *    browser's and what it set up there, not its keys'.
 *
 * Anything that cannot be resolved names no one: no binding counts, and no
 * administrator.
 */

import type { AccessScopeHolding } from '@idaria/plugin-api';
import type { ReaderIdentity, RunOriginator, ToolAccessAuthority, UnattendedUse } from '@idaria/orchestrator';

import type { AccessScopeResolver, ScopeAnswer, ScopePerson } from './accessScopeResolver.js';
import { entraAdministratorAccount, userPrincipalOf, type AccessScopeIdentityDeps } from './callerIdentity.js';
import { systemAuditActor, type AdminAuditLog, type AuditActor } from '../auth/adminAuditLog.js';
import { ALLOW_LIST_EXEMPT_PROVIDER, passesAllowList } from '../auth/whitelist.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AccountRecord {
  readonly id: string;
  readonly email: string;
  readonly provider: string;
  readonly status: string;
}

export interface ToolAuthorityDeps {
  readonly resolver: AccessScopeResolver;
  readonly identity: AccessScopeIdentityDeps;
  /** The `users` row by id; absent without a database. */
  readonly findAccount?: (id: string) => Promise<AccountRecord | null>;
  /** The owner an API key record names. */
  readonly apiKeyOwner?: (keyId: string) => Promise<{ readonly userId?: string; readonly email: string } | undefined>;
  /** Where `unattended_use` is written; absent = the call is refused. */
  readonly audit: () => Pick<AdminAuditLog, 'record'> | undefined;
  readonly log?: (line: string) => void;
}

export function createToolAccessAuthority(deps: ToolAuthorityDeps): ToolAccessAuthority {
  const log = deps.log ?? ((line: string) => console.warn(line));

  /** The account, when it is active and passes a session's standing check. */
  async function standingAccount(account: AccountRecord | null): Promise<AuditActor | undefined> {
    if (!account || account.status !== 'active') return undefined;
    if (!passesAllowList((email) => deps.identity.isAllowListed(email), account.provider, account.email)) return undefined;
    return { id: account.id, email: account.email };
  }

  async function personOfAccount(account: AccountRecord | null, principal: string | undefined): Promise<ScopePerson> {
    const admin = await standingAccount(account);
    const named = principal ?? (account ? userPrincipalOf(account.email) : undefined);
    return { ...(named ? { principal: named } : {}), administrator: admin !== undefined, ...(admin ? { account: admin } : {}) };
  }

  async function personOfReader(reader: ReaderIdentity): Promise<ScopePerson> {
    try {
      if (reader.accountUserId) {
        const account = UUID.test(reader.accountUserId) ? ((await deps.findAccount?.(reader.accountUserId)) ?? null) : null;
        return personOfAccount(account, reader.principal);
      }
      const admin = reader.entraObjectId
        ? await entraAdministratorAccount(deps.identity, reader.entraTenantId, reader.entraObjectId)
        : undefined;
      return {
        ...(reader.principal ? { principal: reader.principal } : {}),
        administrator: admin !== undefined,
        ...(admin ? { account: admin } : {}),
      };
    } catch (err) {
      log(`[access-scopes] a reader could not be resolved — they hold nothing: ${err instanceof Error ? err.message : String(err)}`);
      return reader.principal ? { principal: reader.principal, administrator: false } : { administrator: false };
    }
  }

  /**
   * ADR 0424 §9 — an originator carries a run only while they still stand:
   *  - an account (or a key's owner) that is no longer active, or no longer
   *    passes the standing check a session of it passes, originates nothing;
   *  - a Teams person whose tenant has a directory source must still be an
   *    active person there (a deprovisioned one originates nothing). Without
   *    a directory source the kernel cannot ask (known gap, documented);
   *  - a person named only by a routing principal has no record the kernel
   *    could ask again: the bindings decide (known gap, documented).
   */
  async function personOfOriginator(originator: RunOriginator): Promise<ScopePerson | undefined> {
    if ('apiKeyId' in originator) {
      const owner = await deps.apiKeyOwner?.(originator.apiKeyId).catch(() => undefined);
      if (!owner) return undefined;
      // By the account id the key record names, never by its address: an
      // address can belong to accounts of two sign-in providers (§4, K3).
      const account = owner.userId && UUID.test(owner.userId) ? ((await deps.findAccount?.(owner.userId)) ?? null) : null;
      if (!account || !(await standingAccount(account))) return undefined;
      // #2852 — a local account is an administrator for work it set up in a
      // browser session, not for what its API key does: a leaked local key
      // holds only the scopes its owner is bound to, never every scope.
      if (account.provider === ALLOW_LIST_EXEMPT_PROVIDER) {
        const principal = userPrincipalOf(account.email);
        return { ...(principal ? { principal } : {}), administrator: false };
      }
      return personOfAccount(account, undefined);
    }
    if (originator.accountUserId) {
      const account = UUID.test(originator.accountUserId) ? ((await deps.findAccount?.(originator.accountUserId)) ?? null) : null;
      if (!(await standingAccount(account))) return undefined;
      return personOfAccount(account, originator.principal);
    }
    if (originator.entraObjectId && !(await directoryStillLists(originator.entraObjectId, originator.entraTenantId))) return undefined;
    const person = await personOfReader(originator);
    return person.principal !== undefined || person.administrator ? person : undefined;
  }

  /**
   * A Teams originator is still an active directory person. Asked in the
   * tenant the channel verified, else in the instance's Entra sign-in tenant
   * (an object id is unique across Entra), wherever that tenant has a
   * directory source. `true` only where no source can be asked (known gap);
   * a failed lookup throws, and the caller then names no originator.
   */
  async function directoryStillLists(oid: string, verifiedTenant: string | undefined): Promise<boolean> {
    const tenant = verifiedTenant ?? deps.identity.entraSignInTenant();
    if (!tenant || !deps.identity.directoryHasSource?.(tenant)) return true;
    const person = await deps.identity.findDirectoryPerson?.(tenant, oid);
    return person?.status === 'active';
  }

  /**
   * ADR 0424 §10 — a label outlives its declaration: a scope the plugin no
   * longer declares (or a removed plugin's) reaches administrators only.
   */
  async function labelReaches(pluginId: string, scopeId: string, person: ScopePerson): Promise<boolean> {
    if (!deps.resolver.declares(pluginId, scopeId)) return person.administrator;
    return (await deps.resolver.holds(pluginId, scopeId, person, 'tool')).outcome === 'held';
  }

  return {
    async forReaders(pluginId, scopeId, readers) {
      let answers: ScopeAnswer[];
      try {
        answers = await Promise.all(
          readers.map(async (reader) => deps.resolver.holds(pluginId, scopeId, await personOfReader(reader), 'tool')),
        );
      } catch (err) {
        log(`[access-scopes] readers could not be checked: ${err instanceof Error ? err.message : String(err)}`);
        return { outcome: 'refused', reason: 'unavailable' };
      }
      const refused = answers.find((answer) => answer.outcome === 'refused' && answer.reason !== 'unavailable');
      if (refused) return refused;
      return answers.some((answer) => answer.outcome === 'refused') ? { outcome: 'refused', reason: 'unavailable' } : { outcome: 'held' };
    },
    async forOriginator(pluginId, scopeId, originator) {
      if (!originator) return { outcome: 'refused', reason: 'no_originator' };
      let person: ScopePerson | undefined;
      try {
        person = await personOfOriginator(originator);
      } catch {
        person = undefined;
      }
      if (!person) return { outcome: 'refused', reason: 'no_originator' };
      try {
        return await deps.resolver.holds(pluginId, scopeId, person, 'tool');
      } catch (err) {
        log(`[access-scopes] the originator could not be checked: ${err instanceof Error ? err.message : String(err)}`);
        return { outcome: 'refused', reason: 'unavailable' };
      }
    },
    async labelReachesReaders(pluginId, scopeId, readers) {
      if (readers.length === 0) return false;
      const reached = await Promise.all(
        readers.map(async (reader) => labelReaches(pluginId, scopeId, await personOfReader(reader))),
      );
      return reached.every(Boolean);
    },
    async labelReachesOriginator(pluginId, scopeId, originator) {
      if (!originator) return false;
      const person = await personOfOriginator(originator).catch(() => undefined);
      return person !== undefined && (await labelReaches(pluginId, scopeId, person));
    },
    async recordUnattendedUse(use: UnattendedUse) {
      const audit = deps.audit();
      if (!audit) throw new Error('no audit store: an unattended use of a scope cannot be recorded');
      await audit.record({
        actor: systemAuditActor('system:access-scope'),
        action: 'access_scope.unattended_use',
        target: `plugin:${use.pluginId}`,
        after: {
          plugin: use.pluginId,
          scope: use.scopeId,
          ...(use.toolName !== undefined ? { tool: use.toolName } : {}),
          ...(use.agentSlug !== undefined ? { agent: use.agentSlug } : {}),
          run: use.run,
          ...(use.ref !== undefined ? { ref: use.ref } : {}),
          originator: originatorSummary(use.originator),
          via: use.via satisfies AccessScopeHolding,
        },
      });
    },
  };
}

/** What the audit row names of an originator: ids, never content. */
function originatorSummary(originator: RunOriginator): Record<string, string> {
  if ('apiKeyId' in originator) return { apiKey: originator.apiKeyId };
  return {
    ...(originator.accountUserId ? { account: originator.accountUserId } : {}),
    ...(originator.principal ? { principal: originator.principal } : {}),
    ...(originator.entraObjectId ? { entraObjectId: originator.entraObjectId } : {}),
  };
}
