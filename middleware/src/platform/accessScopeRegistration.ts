/**
 * ADR 0424 — access scopes at registration, before the kernel enforces them.
 *
 * plugin-api 1.126.0 lets a plugin register a route with `scope` and a tool
 * with `accessScope`. This kernel has the types and not yet the check: no
 * scope catalogue, no bindings, no caller on the request. An option the
 * kernel ignored would leave that route or tool reachable by everyone the
 * auth mode or the agent's grant admits, while the plugin believes it is
 * restricted. So the registration is refused, and the activation fails where
 * an operator sees it.
 *
 * The change that brings the check replaces this refusal with it. Until then
 * `ctx.accessScopes` is not published either, which is the feature test
 * plugins are told to use.
 */

export type AccessScopeRegistrationKind = 'route' | 'tool';

/** Throws when a registration names an access scope. `undefined` passes. */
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
