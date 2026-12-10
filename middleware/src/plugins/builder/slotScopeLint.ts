/**
 * ADR 0424 — slot lint for plugins that declare access scopes.
 *
 * In such a plugin, codegen alone registers tools and HTTP routes: each with
 * the scope the spec names (`registerToolkit`, the generated ui_route
 * wiring). Model-written slot code that called `ctx.tools.register` or
 * `ctx.routes.register` itself would register a tool or route the spec never
 * scoped. This lint refuses the slot instead.
 *
 * It reads the slot text, not a syntax tree, so it catches the ordinary ways
 * to write such a call (direct, optional chaining, an alias of the
 * registry, computed access, destructuring). It is a guard against the
 * model's mistakes, not a sandbox: slot code runs in the plugin with the
 * plugin's whole context (ADR-0411). Comments are read too: stripping them
 * from text that is not parsed would open a way around the lint, so a
 * comment naming the call fails it as well.
 *
 * Plugins without access scopes keep the documented pattern of registering
 * an admin router from the activate body.
 */

import type { AgentSpec } from './agentSpec.js';

export const SLOT_REGISTERS_UNSCOPED = 'slot_registers_unscoped';

const RULES: readonly RegExp[] = [
  // ctx.tools / ctx.routes in any form: a call, an alias, an argument.
  /\bctx\s*\??\.\s*(?:tools|routes)\b/,
  // <any receiver>.tools.register / routes.register, incl. an aliased ctx.
  /\b(?:tools|routes)\s*\??\.\s*register\b/,
  // any member named routes (an alias of the route registry: c.routes)
  /\.\s*routes\b/,
  // the tool registry taken into a variable: const t = c.tools;
  /=\s*[\w$?.]*\.\s*tools\s*(?:;|$)/m,
  // ctx['tools'], x["routes"], y[`tools`]
  /\[\s*(['"`])(?:tools|routes)\1\s*\]/,
  // const { tools } = ctx / const { routes: r } = ctx
  /\{[^{}]*\b(?:tools|routes)\b[^{}]*\}\s*=(?![=>])\s*ctx\b/,
  // const { register } = <anything>
  /\{[^{}]*\bregister\b[^{}]*\}\s*=(?![=>])/,
];

export function declaresAccessScopes(spec: AgentSpec): boolean {
  return (spec.permissions?.access_scopes?.length ?? 0) > 0;
}

/**
 * Slot keys whose model-written text registers a tool or route itself, in a
 * spec that declares access scopes. Empty for a spec without scopes.
 */
export function slotsRegisteringUnscoped(
  spec: AgentSpec,
  slots: Readonly<Record<string, string | undefined>>,
): string[] {
  if (!declaresAccessScopes(spec)) return [];
  return Object.entries(slots)
    .filter(([, text]) => typeof text === 'string' && RULES.some((rule) => rule.test(text)))
    .map(([key]) => key)
    .sort();
}

export function slotRegistersUnscopedDetail(key: string): string {
  return (
    `${SLOT_REGISTERS_UNSCOPED}: slot '${key}' registers a tool or HTTP route itself ` +
    '(ctx.tools.register / ctx.routes.register). This plugin declares access scopes ' +
    '(permissions.access_scopes), so codegen registers every tool and page with the scope ' +
    'the spec names. Declare the tool in spec.tools or the page in spec.ui_routes, with ' +
    'its access_scope, and remove the registration from the slot.'
  );
}
