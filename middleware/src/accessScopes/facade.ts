/**
 * ADR 0424 §7/§8/§11 — `ctx.accessScopes`: the kernel's answers about a
 * plugin's own scopes, as a facade with exactly the contract's two members
 * (ADR-0408). Published only for a plugin that declares a scope, and only by
 * a kernel that enforces scopes at routes AND tools: its presence is the one
 * feature test.
 *
 * The kernel installs the answers once it is wired (`installAccessScopeAnswers`);
 * a context built without them gets no facade. ADR 0447 rule 6 — the setter
 * is a one-time handle `src/index.ts` takes when it loads.
 */

import type { AccessScopesAccessor, RouteScopeCheck, TurnScopeCheck } from '@idaria/plugin-api';
import { checkToolAccessScope, markScopedResult } from '@idaria/orchestrator';

import type { AccessScopeResolver } from './accessScopeResolver.js';
import { routeCallerRecordOf } from './routeAccess.js';

let installed: AccessScopeResolver | undefined;

/** Sets the resolver the facades answer from (`undefined`: no answers). */
export type AccessScopeAnswersSetter = (resolver: AccessScopeResolver | undefined) => void;

let answersInstalled = false;

/**
 * ADR 0447 rule 6 — the one-time handle of the setter of the resolver the
 * facades answer from. `src/index.ts` takes it when it loads, before any
 * plugin is loaded; a second take throws.
 */
export function installAccessScopeAnswers(): AccessScopeAnswersSetter {
  if (answersInstalled) throw new Error('the access scope answers handle is already taken');
  answersInstalled = true;
  return (resolver) => {
    installed = resolver;
  };
}

/** The facade for `pluginId`, or `undefined` when it declares no scope or the
 *  kernel installed no answers. Never throws; every failure is a refusal. */
export function accessScopesFacadeFor(pluginId: string): AccessScopesAccessor | undefined {
  const resolver = installed;
  if (!resolver || resolver.declaredScopeIds(pluginId).length === 0) return undefined;

  async function routeCallerHolds(req: unknown, scopeId: string): Promise<RouteScopeCheck> {
    try {
      if (!resolver?.declares(pluginId, scopeId)) return { outcome: 'refused', reason: 'unknown_scope' };
      // The kernel's own record of the request, never `req.idariaCaller`.
      const record = routeCallerRecordOf(req);
      if (!record || record.pluginId !== pluginId) return { outcome: 'refused', reason: 'no_caller' };
      const answer = await resolver.holds(pluginId, scopeId, record.person, 'route');
      return answer.outcome === 'held' ? { outcome: 'held', via: answer.via } : answer;
    } catch {
      return { outcome: 'refused', reason: 'unavailable' };
    }
  }

  async function turnAudienceHolds(scopeId: string): Promise<TurnScopeCheck> {
    try {
      if (!resolver?.declares(pluginId, scopeId)) return { outcome: 'refused', reason: 'unknown_scope' };
      const check = await checkToolAccessScope(pluginId, scopeId, undefined);
      if (check.outcome === 'refused') return check;
      // ADR 0424 §10 — `held` means the plugin serves that scope's data now:
      // the turn carries its label from here on, as after a scoped tool.
      markScopedResult(pluginId, scopeId);
      return check.by === 'readers'
        ? { outcome: 'held', by: 'readers' }
        : { outcome: 'held', by: 'originator', run: check.run };
    } catch {
      return { outcome: 'refused', reason: 'unavailable' };
    }
  }

  return Object.freeze({ routeCallerHolds, turnAudienceHolds });
}
