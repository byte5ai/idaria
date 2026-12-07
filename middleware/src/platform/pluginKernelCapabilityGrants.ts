/**
 * ADR-0407 — a plugin's request for kernel capabilities it runs without an
 * agent (`permissions.kernel_capabilities`), and what of it is in effect.
 *
 * The manifest asks; the operator grants per capability on the plugin's
 * consent surface (`routes/runtimeGrants.ts`); the gate reads the grant on
 * every call it would allow through it, so a revoke counts at once. In effect
 * is what the installed manifest declares AND the operator granted, nothing
 * else. A version change keeps a grant only for a capability both versions
 * declare (`PackageUploadService`, step 9a''), so a later version that asks
 * again is asked like a first request.
 *
 * The gate of ADR-0393 asks the result at one point only: a call that runs
 * for no agent, for a kernel tool of a granted capability.
 */

import {
  isKernelCapabilityGrantId,
  kernelCapabilityGrantId,
  type KernelCapabilityId,
} from '@idaria/orchestrator';

import type { PluginKernelCapabilityGrantStore } from './pluginKernelCapabilityGrantStore.js';

/**
 * Capabilities a plugin may be granted to run without an agent. Listed by
 * hand, not derived: a capability qualifies only when its tools can run
 * through `ctx.tools.invoke` at all (none is bound to an agent's own
 * instances, ADR-0393 point 2) and its handlers have a defined owner for a
 * call without a turn. A new kernel capability is therefore not grantable to
 * a plugin until someone checked that and added it here (ADR-0407
 * "The declaration").
 */
export const AGENTLESS_GRANTABLE_KERNEL_CAPABILITIES: ReadonlySet<KernelCapabilityId> = new Set<KernelCapabilityId>([
  'sandbox',
]);

/** The grant ids (`kernel:<capability>`) a plugin may declare. */
export function grantableKernelCapabilityIds(): readonly string[] {
  return [...AGENTLESS_GRANTABLE_KERNEL_CAPABILITIES].map((cap) => kernelCapabilityGrantId(cap)).sort();
}

/** Upper bound on declared entries; there are fewer capabilities than this. */
const MAX_DECLARED_KERNEL_CAPABILITIES = 32;

/**
 * Shape-validate `permissions.kernel_capabilities`: a list of grant ids of
 * grantable kernel capabilities (`kernel:sandbox`). Anything else is dropped
 * with a warning; dropping is the safe direction (one capability fewer, never
 * one more), matching the loader's rule for `sql` and `public_paths`.
 */
export function parseKernelCapabilitiesDeclaration(
  raw: unknown,
  pluginId: string,
  warn: (line: string) => void = (line) => console.warn(line),
): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    warn(
      `[catalog] plugin '${pluginId}': permissions.kernel_capabilities must be a list of kernel capability ids (kernel:<capability>) — ignored.`,
    );
    return [];
  }
  const grantable = new Set(grantableKernelCapabilityIds());
  const kept: string[] = [];
  for (const entry of raw.slice(0, MAX_DECLARED_KERNEL_CAPABILITIES)) {
    if (typeof entry === 'string' && grantable.has(entry)) {
      if (!kept.includes(entry)) kept.push(entry);
      continue;
    }
    const why =
      typeof entry === 'string' && isKernelCapabilityGrantId(entry)
        ? 'runs only in an agent’s own tool loop and cannot be granted to a plugin'
        : `is not a kernel capability id (${[...grantable].join(', ')})`;
    warn(
      `[catalog] plugin '${pluginId}': permissions.kernel_capabilities entry ${JSON.stringify(entry)} ${why} — ignored.`,
    );
  }
  if (raw.length > MAX_DECLARED_KERNEL_CAPABILITIES) {
    warn(
      `[catalog] plugin '${pluginId}': permissions.kernel_capabilities lists more than ${String(MAX_DECLARED_KERNEL_CAPABILITIES)} entries — the rest is ignored.`,
    );
  }
  return kept;
}

/** Declared ∩ granted, in declaration order. */
export function effectiveKernelCapabilities(
  declared: readonly string[],
  granted: ReadonlySet<string>,
): string[] {
  return declared.filter((capability) => granted.has(capability));
}

/** The grant ids of `declared` that are capabilities the kernel knows. */
export function capabilityIdOfGrant(grantId: string): KernelCapabilityId | undefined {
  if (!isKernelCapabilityGrantId(grantId)) return undefined;
  return grantId.slice('kernel:'.length) as KernelCapabilityId;
}

export interface ReadKernelCapabilityGrantInput {
  readonly pluginId: string;
  /** `permissions_summary.kernel_capabilities` of the INSTALLED manifest. */
  readonly declared: readonly string[];
  readonly store: PluginKernelCapabilityGrantStore | undefined;
}

/**
 * What is in effect for one plugin now: declared ∩ granted ∩ grantable, as
 * capability ids (`sandbox`), the form the gate compares with
 * `kernelCapabilityOfTool`. Never throws: the store's reads fail closed, so an
 * unreadable table means nothing is in effect.
 */
export async function readKernelCapabilityGrant(
  input: ReadKernelCapabilityGrantInput,
): Promise<ReadonlySet<KernelCapabilityId>> {
  const { pluginId, declared, store } = input;
  if (!store || declared.length === 0) return new Set();
  const granted = await store.listForPlugin(pluginId);
  const effective = new Set<KernelCapabilityId>();
  for (const grantId of effectiveKernelCapabilities(declared, granted)) {
    const capability = capabilityIdOfGrant(grantId);
    if (capability !== undefined && AGENTLESS_GRANTABLE_KERNEL_CAPABILITIES.has(capability)) {
      effective.add(capability);
    }
  }
  return effective;
}

export interface PruneInput {
  readonly pluginId: string;
  readonly declared: readonly string[];
  readonly store: PluginKernelCapabilityGrantStore | undefined;
  readonly log: (line: string) => void;
  readonly tag: string;
}

/**
 * Best-effort clean-up when the kernel reads the grant (activation, and with
 * it a bundled module whose version came with the image): delete grants whose
 * capability `declared` does not contain. The binding clean-up is the ingest's
 * (`PackageUploadService`, step 9a''), which fails the ingest when it cannot
 * delete; here a failure is logged and the row stays out of effect anyway,
 * because what is in effect is always filtered by the declaration.
 * Returns the removed capability grant ids. Never throws.
 */
export async function pruneUndeclaredKernelCapabilityGrants(input: PruneInput): Promise<string[]> {
  const { pluginId, declared, store, log, tag } = input;
  if (!store) return [];
  let removed: string[] = [];
  try {
    removed = await store.revokeAllExcept(pluginId, declared);
  } catch (err) {
    log(
      `[${tag}] ${pluginId}: could not remove kernel-capability grants it no longer declares (not in effect either way): ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
  if (removed.length > 0) {
    log(
      `[${tag}] ${pluginId}: removed kernel-capability grant(s) ${removed.join(', ')} — the installed version no longer declares them`,
    );
  }
  return removed;
}
