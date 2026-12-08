/**
 * ADR 0424 — access scopes at registration.
 *
 * A route registered with `scope` and a tool registered with `accessScope`
 * must name a scope the INSTALLED manifest declares
 * (`permissions.access_scopes`); anything else throws, so the activation
 * fails where an operator sees it instead of serving a route, or running a
 * tool, whose check could never pass or could never mean what the plugin
 * believes. The declaration is read once, from the catalogue entry the plugin
 * was activated with.
 */

export type AccessScopeRegistrationKind = 'route' | 'tool';

/**
 * The scope id a registration names, after checking it is declared;
 * `undefined` when the registration names none. Throws otherwise.
 */
export function declaredRegistrationScope(
  pluginId: string,
  kind: AccessScopeRegistrationKind,
  target: string,
  scopeId: unknown,
  declaredScopeIds: readonly string[],
): string | undefined {
  if (scopeId === undefined) return undefined;
  const option = kind === 'route' ? 'scope' : 'accessScope';
  if (typeof scopeId !== 'string' || !declaredScopeIds.includes(scopeId)) {
    throw new Error(
      `plugin '${pluginId}' registered ${kind} '${target}' with ${option} ${JSON.stringify(scopeId)}, ` +
        'which its installed manifest does not declare in permissions.access_scopes (ADR 0424) — ' +
        `declared: ${declaredScopeIds.length > 0 ? declaredScopeIds.join(', ') : 'none'}`,
    );
  }
  return scopeId;
}

/**
 * Tools: refused until the kernel checks tool scopes per call. Kept separate
 * so the route check above cannot be mistaken for it.
 */
export function refuseUnenforcedAccessScope(
  pluginId: string,
  kind: AccessScopeRegistrationKind,
  target: string,
  scopeId: unknown,
): void {
  if (scopeId === undefined) return;
  const option = kind === 'route' ? 'scope' : 'accessScope';
  throw new Error(
    `plugin '${pluginId}' registered ${kind} '${target}' with ${option} ${JSON.stringify(scopeId)}, ` +
      'but this kernel does not enforce access scopes yet (ADR 0424) — ' +
      'refusing instead of serving it unchecked. Register it only when ctx.accessScopes is present.',
  );
}
