/**
 * ADR 0424 §1 — the kernel's reading of `permissions.access_scopes`.
 *
 * The one parser is `parseAccessScopesDeclaration` in `@idaria/plugin-api`, so
 * the kernel and tooling that checks a manifest accept the same entries. This
 * module only turns its rejections into catalogue warnings and answers "what
 * does the INSTALLED manifest of this plugin declare", which is the question
 * every consumer here asks (registration, consent, checks).
 */

import { parseAccessScopesDeclaration, type DeclaredAccessScope } from '@idaria/plugin-api';

/** Read the declaration of one manifest. An entry that is not valid is left
 *  out with a warning and never repaired: a route or tool naming it then fails
 *  to register, which is the closed direction. */
export function readAccessScopesDeclaration(
  raw: unknown,
  pluginId: string,
  warn: (line: string) => void = (line) => console.warn(line),
): DeclaredAccessScope[] {
  const { scopes, rejected } = parseAccessScopesDeclaration(raw);
  for (const entry of rejected) {
    const where = entry.index < 0 ? '' : ` entry ${String(entry.index)}`;
    const id = entry.id !== undefined ? ` (${JSON.stringify(entry.id)})` : '';
    warn(
      `[catalog] plugin '${pluginId}': permissions.access_scopes${where}${id} ${entry.problem.replace(/_/g, ' ')} — ignored.`,
    );
  }
  return [...scopes];
}

/** What a catalogue answers about one plugin, structurally. */
export interface AccessScopeCatalogLike {
  get(id: string): { readonly plugin: { readonly permissions_summary?: { readonly access_scopes?: readonly DeclaredAccessScope[] } } } | undefined;
}

/** The scopes the installed manifest of `pluginId` declares; `[]` when it
 *  declares none or is not in the catalogue. */
export function declaredAccessScopesOf(
  catalog: AccessScopeCatalogLike | undefined,
  pluginId: string,
): readonly DeclaredAccessScope[] {
  return catalog?.get(pluginId)?.plugin.permissions_summary?.access_scopes ?? [];
}

/** Whether the installed manifest of `pluginId` declares `scopeId`. */
export function declaresAccessScope(
  catalog: AccessScopeCatalogLike | undefined,
  pluginId: string,
  scopeId: string,
): boolean {
  return declaredAccessScopesOf(catalog, pluginId).some((scope) => scope.id === scopeId);
}
