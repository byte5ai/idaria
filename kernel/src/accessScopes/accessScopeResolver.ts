/**
 * ADR 0424 §2–§4 — does a person hold a plugin's access scope?
 *
 * One answer for every surface (route, tool, `ctx.accessScopes`):
 *
 *  1. The scope must be declared by the installed manifest; otherwise nobody
 *     holds it, administrators included (`unknown_scope`). A binding of an
 *     undeclared scope is orphaned and grants nothing.
 *  2. A binding to the person's principal, or to a group (`group:<key>`) the
 *     person is a member of, holds it (`binding`). Membership comes from the
 *     Conductor's group snapshot, the one availability reads.
 *  3. Otherwise an administrator holds it (`administrator`); that use is
 *     recorded once per account, scope and day.
 *  4. Otherwise it is refused: `not_held`, or `unavailable` when the bindings
 *     or a group's membership could not be read in full. A partial answer is
 *     never a yes.
 *
 * A person without a principal holds no scope through a binding.
 */

import type { AccessScopeHolding, AccessScopeRefusalReason, HeldAccessScope } from '@idaria/plugin-api';
import { parsePrincipal } from '@idaria/channel-sdk';

import type { AccessScopeBinding, AccessScopeGrantStore } from './accessScopeGrantStore.js';
import { declaredAccessScopesOf, type AccessScopeCatalogLike } from './declaration.js';
import type { AccessScopeSurface, AdminUseRecorder } from './adminUseRecorder.js';
import type { AuditActor } from '../auth/adminAuditLog.js';

/** Who asks, as the kernel established it. */
export interface ScopePerson {
  /** The person in availability form (`user:<e-mail>`, `user:<kind>:<id>`). */
  readonly principal?: string;
  /** Whether the kernel resolved the person to an administrator account. */
  readonly administrator: boolean;
  /** The administrator's account, for `access_scope.admin_use`. */
  readonly account?: AuditActor;
}

export type ScopeAnswer =
  | { readonly outcome: 'held'; readonly via: AccessScopeHolding }
  | { readonly outcome: 'refused'; readonly reason: AccessScopeRefusalReason };

/** `member` / `not_member` / `unknown` for one person and one group. */
export type GroupMembershipReader = (principal: string, groupKey: string) => 'member' | 'not_member' | 'unknown';

export interface AccessScopeResolverDeps {
  readonly catalog: () => AccessScopeCatalogLike | undefined;
  readonly store: AccessScopeGrantStore;
  /** Absent: no groups exist, so a group binding admits nobody. */
  readonly membership?: () => GroupMembershipReader | undefined;
  readonly adminUse?: AdminUseRecorder;
  readonly log?: (line: string) => void;
}

export interface AccessScopeResolver {
  /** Whether `person` holds `scopeId` of `pluginId`. With `use`, a hold that
   *  rests on administrator status alone is recorded as a use on that surface. */
  holds(
    pluginId: string,
    scopeId: string,
    person: ScopePerson,
    use?: AccessScopeSurface,
  ): Promise<ScopeAnswer>;
  /** Every declared scope of `pluginId` the person holds, with how. Records
   *  nothing: listing is not using. */
  heldScopes(pluginId: string, person: ScopePerson): Promise<readonly HeldAccessScope[]>;
  /**
   * {@link heldScopes} and, with `check`, {@link holds} for that one scope,
   * from ONE read of the bindings: what a route request needs.
   */
  evaluate(
    pluginId: string,
    person: ScopePerson,
    check?: { readonly scopeId: string; readonly use: AccessScopeSurface },
  ): Promise<{ readonly held: readonly HeldAccessScope[]; readonly answer?: ScopeAnswer }>;
  /** Whether the plugin's installed manifest declares `scopeId`. */
  declares(pluginId: string, scopeId: string): boolean;
  /** The scope ids the plugin's installed manifest declares. */
  declaredScopeIds(pluginId: string): readonly string[];
}

type BindingRead = { readonly ok: true; readonly bindings: readonly AccessScopeBinding[] } | { readonly ok: false };

export function createAccessScopeResolver(deps: AccessScopeResolverDeps): AccessScopeResolver {
  const log = deps.log ?? ((line: string) => console.warn(line));

  const declaredScopeIds = (pluginId: string): readonly string[] =>
    declaredAccessScopesOf(deps.catalog(), pluginId).map((scope) => scope.id);

  async function readBindings(pluginId: string): Promise<BindingRead> {
    try {
      return { ok: true, bindings: await deps.store.listForPlugin(pluginId) };
    } catch (err) {
      log(
        `[access-scopes] bindings of ${JSON.stringify(pluginId)} could not be read — no binding counts: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return { ok: false };
    }
  }

  /** Binding answer for one scope, given the plugin's bindings. */
  function viaBinding(
    bindings: readonly AccessScopeBinding[],
    scopeId: string,
    principal: string | undefined,
  ): 'held' | 'not_held' | 'unknown' {
    if (principal === undefined) return 'not_held';
    const membership = deps.membership?.();
    let unknown = false;
    for (const binding of bindings) {
      if (binding.scopeId !== scopeId) continue;
      if (binding.principal === principal) return 'held';
      const parsed = parsePrincipal(binding.principal);
      if (parsed?.kind !== 'group') continue;
      const answer = membership ? membership(principal, parsed.groupKey) : 'unknown';
      if (answer === 'member') return 'held';
      if (answer === 'unknown') unknown = true;
    }
    return unknown ? 'unknown' : 'not_held';
  }

  function decide(
    pluginId: string,
    scopeId: string,
    person: ScopePerson,
    read: BindingRead,
    use: AccessScopeSurface | undefined,
  ): ScopeAnswer {
    const bound = read.ok ? viaBinding(read.bindings, scopeId, person.principal) : 'unknown';
    if (bound === 'held') return { outcome: 'held', via: 'binding' };
    if (person.administrator) {
      if (use !== undefined && person.account !== undefined) {
        deps.adminUse?.record({ account: person.account, pluginId, scopeId, surface: use });
      }
      return { outcome: 'held', via: 'administrator' };
    }
    return { outcome: 'refused', reason: bound === 'unknown' ? 'unavailable' : 'not_held' };
  }

  return {
    declares: (pluginId, scopeId) => declaredScopeIds(pluginId).includes(scopeId),
    declaredScopeIds,
    async holds(pluginId, scopeId, person, use) {
      if (!declaredScopeIds(pluginId).includes(scopeId)) return { outcome: 'refused', reason: 'unknown_scope' };
      return decide(pluginId, scopeId, person, await readBindings(pluginId), use);
    },
    async evaluate(pluginId, person, check) {
      const declared = declaredScopeIds(pluginId);
      if (declared.length === 0) {
        return check ? { held: [], answer: { outcome: 'refused', reason: 'unknown_scope' } } : { held: [] };
      }
      const read = await readBindings(pluginId);
      const held: HeldAccessScope[] = [];
      for (const scopeId of declared) {
        const answer = decide(pluginId, scopeId, person, read, undefined);
        if (answer.outcome === 'held') held.push(Object.freeze({ id: scopeId, via: answer.via }));
      }
      if (!check) return { held };
      const answer: ScopeAnswer = declared.includes(check.scopeId)
        ? decide(pluginId, check.scopeId, person, read, check.use)
        : { outcome: 'refused', reason: 'unknown_scope' };
      return { held, answer };
    },
    async heldScopes(pluginId, person) {
      const declared = declaredScopeIds(pluginId);
      if (declared.length === 0) return [];
      const read = await readBindings(pluginId);
      const held: HeldAccessScope[] = [];
      for (const scopeId of declared) {
        const answer = decide(pluginId, scopeId, person, read, undefined);
        if (answer.outcome === 'held') held.push(Object.freeze({ id: scopeId, via: answer.via }));
      }
      return held;
    },
  };
}

/** One scope a person holds, across plugins, for `GET /api/v1/auth/me`. */
export interface HeldPluginScope {
  readonly plugin: string;
  readonly scope: string;
  readonly via: AccessScopeHolding;
}

/** Every declared scope of `pluginIds` the person holds. Records nothing. */
export async function listHeldScopes(
  resolver: AccessScopeResolver,
  pluginIds: readonly string[],
  person: ScopePerson,
): Promise<readonly HeldPluginScope[]> {
  const out: HeldPluginScope[] = [];
  for (const plugin of [...pluginIds].sort()) {
    if (resolver.declaredScopeIds(plugin).length === 0) continue;
    for (const held of await resolver.heldScopes(plugin, person)) {
      out.push({ plugin, scope: held.id, via: held.via });
    }
  }
  return out;
}
