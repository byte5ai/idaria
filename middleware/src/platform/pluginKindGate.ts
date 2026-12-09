/**
 * ADR 0446 rule 4 — a kernel service that acts on what only one kind of
 * plugin can state is resolved only by that kind. The kind is the catalogue's
 * (`plugin.kind`); a module whose catalogue origin is bundled (ADR-0393) passes
 * whatever its kind, and an upload on a bundled id is judged as an upload. The
 * gate the kernel applies to the turn scope of `turnContext`.
 */

import { PluginServiceRefusedError, type ServiceCaller } from '@idaria/plugin-api';

import { effectiveKind, type PluginKind } from '../api/admin-v1.js';

/** What the gate reads about a plugin from the catalogue. */
export interface PluginKindFacts {
  readonly kindOf: (pluginId: string) => PluginKind | undefined;
  /** Whether the catalogue entry's origin is `bundled`. */
  readonly isBundled: (pluginId: string) => boolean;
}

/** Whether `pluginId` passes the gate for `kind`. */
export function passesKindGate(facts: PluginKindFacts, pluginId: string, kind: PluginKind): boolean {
  if (facts.isBundled(pluginId)) return true;
  const own = facts.kindOf(pluginId);
  return own !== undefined && effectiveKind(own) === kind;
}

/**
 * Refuses the resolution of `service` to a caller that does not pass the gate
 * for `kind`, with a `[security-audit]` line; the kernel's own reads pass.
 */
export function assertKindGate(
  facts: PluginKindFacts,
  caller: ServiceCaller,
  kernelCallerId: string,
  service: string,
  kind: PluginKind,
  log: (message: string) => void,
): void {
  if (caller.pluginId === kernelCallerId || passesKindGate(facts, caller.pluginId, kind)) return;
  log(`[security-audit] ${service}: plugin ${caller.pluginId} is not a ${kind} plugin — resolution refused`);
  throw new PluginServiceRefusedError(service, 'resolve', caller.pluginId);
}
