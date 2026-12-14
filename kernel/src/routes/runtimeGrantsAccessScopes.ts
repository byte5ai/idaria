/**
 * ADR 0424 §2 — access-scope bindings on the plugin's one consent surface
 * (`GET|PUT /api/v1/admin/runtime/installed/:id/grants`).
 *
 * The rules are the consent surface's own:
 *
 *  - **Consent never exceeds the declaration.** A scope the installed manifest
 *    does not declare cannot be bound; a binding whose scope a later version
 *    no longer declares is shown as orphaned and grants nothing.
 *  - **`access_scopes` is the complete set**, like `public_paths`: every scope
 *    the body names gets exactly the principals listed, every scope it leaves
 *    out (orphaned ones included) loses its bindings. An absent key leaves the
 *    bindings alone.
 *  - **Who bound it comes from the session**, never from the body.
 *  - **Every binding and unbinding is one audit row** (`access_scope.grant` /
 *    `access_scope.revoke`), with plugin, scope and principal.
 *
 * A binding changes nothing the running plugin was activated with (whether
 * `ctx.accessScopes` exists depends on the declaration), so a change that
 * only touches bindings does not re-activate the plugin.
 */

import type { Request } from 'express';
import type { DeclaredAccessScope } from '@idaria/plugin-api';

import type { AccessScopeBinding, AccessScopeGrantStore } from '../accessScopes/accessScopeGrantStore.js';
import {
  ACCESS_SCOPE_MAX_BINDINGS_PER_SCOPE,
  canonicalBindingPrincipal,
} from '../accessScopes/bindingPrincipal.js';
import { declaredAccessScopesOf, type AccessScopeCatalogLike } from '../accessScopes/declaration.js';
import { auditActorFromRequest, type AdminAuditLog } from '../auth/adminAuditLog.js';
import type { Transaction } from '../platform/transaction.js';

/** The bindings of one scope as the view shows them. */
export interface AccessScopeBindingView {
  readonly scope: string;
  /** Canonical principals, sorted. */
  readonly principals: readonly string[];
}

/** What the grants view adds for access scopes. */
export interface AccessScopeConsentView {
  readonly declared: readonly DeclaredAccessScope[];
  /** Bindings of declared scopes, one entry per declared scope (possibly with
   *  no principals), in declaration order. */
  readonly granted: readonly AccessScopeBindingView[];
  /** Bindings whose scope the installed manifest no longer declares. Not in
   *  effect. */
  readonly orphaned: readonly AccessScopeBindingView[];
  /** The bindings could not be read. `granted` and `orphaned` are then empty
   *  and say nothing. */
  readonly unreadable: boolean;
  /** No bindings can be kept here (no store, no database): nothing is bound,
   *  and a PUT answers 503 `runtime.access_scopes_unavailable`. */
  readonly unavailable: boolean;
}

/** Complete requested bindings: scope id → principals. */
export type AccessScopeBindingRequest = ReadonlyMap<string, readonly string[]>;

interface ConsentError {
  readonly status: number;
  readonly code: string;
  readonly message: string;
}

export interface AccessScopeConsentDeps {
  readonly catalog?: AccessScopeCatalogLike;
  readonly accessScopeGrantStore?: AccessScopeGrantStore;
}

/**
 * `{ scope → sorted principals }`, for snapshots and diffs. A prototype-free
 * object: a scope id is the plugin's text, and `constructor` is a valid one.
 */
export function bindingsByScope(bindings: readonly AccessScopeBinding[]): Record<string, string[]> {
  const grouped = new Map<string, string[]>();
  for (const binding of bindings) {
    grouped.set(binding.scopeId, [...(grouped.get(binding.scopeId) ?? []), binding.principal]);
  }
  const out = Object.create(null) as Record<string, string[]>;
  for (const [scope, principals] of grouped) out[scope] = [...principals].sort();
  return out;
}

/** The access-scope half of the grants view. Never throws. */
export async function readAccessScopeConsent(
  deps: AccessScopeConsentDeps,
  pluginId: string,
): Promise<AccessScopeConsentView> {
  const declared = declaredAccessScopesOf(deps.catalog, pluginId);
  if (accessScopeBindingsUnavailable(deps)) {
    return {
      declared: [...declared],
      granted: declared.map((scope) => ({ scope: scope.id, principals: [] })),
      orphaned: [],
      unreadable: false,
      unavailable: true,
    };
  }
  let bindings: readonly AccessScopeBinding[];
  try {
    bindings = (await deps.accessScopeGrantStore?.listForPlugin(pluginId)) ?? [];
  } catch (err) {
    console.error(
      `[access-scopes] bindings of ${JSON.stringify(pluginId)} could not be read for the consent view:`,
      err instanceof Error ? err.message : String(err),
    );
    return { declared: [...declared], granted: [], orphaned: [], unreadable: true, unavailable: false };
  }
  const byScope = new Map(Object.entries(bindingsByScope(bindings)));
  const declaredIds = new Set(declared.map((scope) => scope.id));
  return {
    declared: [...declared],
    granted: declared.map((scope) => ({ scope: scope.id, principals: byScope.get(scope.id) ?? [] })),
    orphaned: [...byScope.keys()]
      .filter((scope) => !declaredIds.has(scope))
      .sort()
      .map((scope) => ({ scope, principals: byScope.get(scope) ?? [] })),
    unreadable: false,
    unavailable: false,
  };
}

/** Bindings cannot be kept: no store, or a store without a database. The
 *  view says so, and a PUT is refused with 503 — one rule for both. */
function accessScopeBindingsUnavailable(deps: AccessScopeConsentDeps): boolean {
  return !deps.accessScopeGrantStore || deps.accessScopeGrantStore.hasDatabase?.() === false;
}

/**
 * Parse `access_scopes: { "<scope id>": ["user:…", "group:…"], … }`.
 * Principals are canonicalised and de-duplicated here; whether a scope is
 * declared is {@link checkAccessScopeRequest}'s question.
 */
export function parseAccessScopesBody(raw: unknown): AccessScopeBindingRequest | ConsentError {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return {
      status: 400,
      code: 'runtime.invalid_access_scopes',
      message: 'body.access_scopes must be an object of scope id → list of principals (`user:…`, `group:…`)',
    };
  }
  const out = new Map<string, string[]>();
  for (const [scope, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(list)) {
      return {
        status: 400,
        code: 'runtime.invalid_access_scopes',
        message: `body.access_scopes[${JSON.stringify(scope)}] must be a list of principals`,
      };
    }
    const principals = new Set<string>();
    for (const entry of list) {
      const checked = canonicalBindingPrincipal(entry);
      if ('problem' in checked) {
        const why =
          checked.problem === 'api_key'
            ? 'is an API key, which is not a person and holds no scope'
            : checked.problem === 'too_long'
              ? 'is too long'
              : 'is not a person (`user:<e-mail>`, `user:<kind>:<id>`) or a group (`group:<key>`)';
        return {
          status: 400,
          code: 'runtime.invalid_access_scope_principal',
          message: `${JSON.stringify(entry)} in access scope ${JSON.stringify(scope)} ${why}`,
        };
      }
      principals.add(checked.principal);
    }
    if (principals.size > ACCESS_SCOPE_MAX_BINDINGS_PER_SCOPE) {
      return {
        status: 400,
        code: 'runtime.invalid_access_scopes',
        message: `access scope ${JSON.stringify(scope)} lists more than ${String(ACCESS_SCOPE_MAX_BINDINGS_PER_SCOPE)} principals — bind a group instead`,
      };
    }
    out.set(scope, [...principals].sort());
  }
  return out;
}

/** Refusals before anything is written. */
export function checkAccessScopeRequest(
  deps: AccessScopeConsentDeps,
  pluginId: string,
  request: AccessScopeBindingRequest,
): ConsentError | null {
  if (accessScopeBindingsUnavailable(deps)) {
    return {
      status: 503,
      code: 'runtime.access_scopes_unavailable',
      message: 'access-scope bindings require a database — none is configured',
    };
  }
  const declared = new Set(declaredAccessScopesOf(deps.catalog, pluginId).map((scope) => scope.id));
  const undeclared = [...request.keys()].filter((scope) => !declared.has(scope));
  if (undeclared.length > 0) {
    return {
      status: 400,
      code: 'runtime.access_scope_not_declared',
      message:
        `agent '${pluginId}' does not declare ${undeclared.join(', ')} in ` +
        'permissions.access_scopes — consent cannot exceed the declaration',
    };
  }
  return null;
}

/**
 * Write the complete requested bindings: unbindings first, bindings last, so
 * a half-applied change narrows. Throws on a failed write; the caller audits
 * whatever did change by re-reading.
 */
export async function applyAccessScopeBindings(
  store: AccessScopeGrantStore,
  pluginId: string,
  request: AccessScopeBindingRequest,
  actor: string,
  tx?: Transaction,
): Promise<void> {
  const current = await store.listForPlugin(pluginId, tx);
  for (const binding of current) {
    if (!request.get(binding.scopeId)?.includes(binding.principal)) {
      await store.unbind(pluginId, binding.scopeId, binding.principal, tx);
    }
  }
  for (const [scope, principals] of request) {
    for (const principal of principals) {
      if (!current.some((b) => b.scopeId === scope && b.principal === principal)) {
        await store.bind(pluginId, scope, principal, actor, tx);
      }
    }
  }
}

interface BindingChange {
  readonly scope: string;
  readonly principal: string;
}

/** Bindings in `after` and not in `before` (`added`), and the reverse. */
export function diffBindings(
  before: Readonly<Record<string, readonly string[]>>,
  after: Readonly<Record<string, readonly string[]>>,
): { readonly added: readonly BindingChange[]; readonly removed: readonly BindingChange[] } {
  const pairs = (map: Readonly<Record<string, readonly string[]>>): BindingChange[] =>
    Object.entries(map).flatMap(([scope, principals]) => principals.map((principal) => ({ scope, principal })));
  const keys = (map: Readonly<Record<string, readonly string[]>>): Set<string> =>
    new Set(pairs(map).map((change) => `${change.scope}\u0000${change.principal}`));
  const beforeKeys = keys(before);
  const afterKeys = keys(after);
  const has = (set: Set<string>, change: BindingChange): boolean => set.has(`${change.scope}\u0000${change.principal}`);
  return {
    added: pairs(after).filter((change) => !has(beforeKeys, change)),
    removed: pairs(before).filter((change) => !has(afterKeys, change)),
  };
}

/**
 * One `access_scope.grant` / `access_scope.revoke` row per changed binding,
 * from what is on record before and after. Best-effort and loud (ADR-0100):
 * the binding stands when the audit write fails.
 */
export async function auditAccessScopeChanges(
  audit: Pick<AdminAuditLog, 'record'> | undefined,
  req: Request,
  pluginId: string,
  before: Readonly<Record<string, readonly string[]>>,
  after: Readonly<Record<string, readonly string[]>>,
  log: (line: string) => void,
  tx?: Transaction,
): Promise<void> {
  const { added, removed } = diffBindings(before, after);
  if (added.length === 0 && removed.length === 0) return;
  const actor = auditActorFromRequest(req);
  // Who and to whom stays in the audit trail, not in the server log.
  log(
    `[access-scopes] bindings of ${JSON.stringify(pluginId)} changed: ${String(added.length)} bound, ${String(removed.length)} unbound`,
  );
  if (!audit) return;
  const rows = [
    ...removed.map((change) => ({
      action: 'access_scope.revoke' as const,
      before: { plugin: pluginId, scope: change.scope, principal: change.principal },
      after: null,
    })),
    ...added.map((change) => ({
      action: 'access_scope.grant' as const,
      before: null,
      after: { plugin: pluginId, scope: change.scope, principal: change.principal },
    })),
  ];
  for (const row of rows) {
    // Inside a step (ADR 0481) the row commits with the bindings, and a failed
    // write rolls them back.
    if (tx) {
      await audit.record({ actor, target: `plugin:${pluginId}`, ...row }, tx);
      continue;
    }
    try {
      await audit.record({ actor, target: `plugin:${pluginId}`, ...row });
    } catch (err) {
      console.error(
        `[access-scopes] audit write failed for ${row.action} on ${JSON.stringify(pluginId)}:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }
}

/** The parts of the consent surface's dependencies the bindings audit reads. */
export interface BindingAuditDeps {
  readonly accessScopeGrantStore?: AccessScopeGrantStore;
  readonly audit?: Pick<AdminAuditLog, 'record'>;
  readonly log?: (line: string) => void;
}

/**
 * `access_scope.grant` / `.revoke` rows for what changed, from the record
 * before (`undefined`: it could not be read) and a re-read after. With an
 * unknown before no change can be shown, so ONE row records the bindings
 * after the change with `before: 'unknown'`.
 */
export async function auditBindingChange(
  deps: BindingAuditDeps,
  req: Request,
  pluginId: string,
  before: Readonly<Record<string, readonly string[]>> | undefined,
  tx?: Transaction,
): Promise<void> {
  if (!deps.accessScopeGrantStore) return;
  const log = deps.log ?? ((m: string) => console.log(m));
  let after: Record<string, string[]>;
  try {
    after = bindingsByScope(await deps.accessScopeGrantStore.listForPlugin(pluginId, tx));
  } catch (err) {
    // Inside a step an unreadable result fails the step: nothing is changed
    // without its record.
    if (tx) throw err;
    console.error(
      `[access-scopes] could not re-read the bindings of ${JSON.stringify(pluginId)} to audit them:`,
      err instanceof Error ? err.message : String(err),
    );
    return;
  }
  if (before !== undefined) {
    await auditAccessScopeChanges(deps.audit, req, pluginId, before, after, log, tx);
    return;
  }
  log(`[access-scopes] bindings of ${JSON.stringify(pluginId)} changed from an unknown prior state`);
  const entry = {
    actor: auditActorFromRequest(req),
    action: 'access_scope.grant' as const,
    target: `plugin:${pluginId}`,
    before: 'unknown',
    after: { plugin: pluginId, bindings: after },
  };
  if (tx) {
    await deps.audit?.record(entry, tx);
    return;
  }
  try {
    await deps.audit?.record(entry);
  } catch (err) {
    console.error(
      `[access-scopes] audit write failed for ${JSON.stringify(pluginId)}:`,
      err instanceof Error ? err.message : String(err),
    );
  }
}
