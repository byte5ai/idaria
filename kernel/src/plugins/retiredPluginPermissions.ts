/**
 * ADR 0462 — names a plugin could once use to ask an agent, and that are gone.
 *
 * A plugin delivers capabilities and returns data to the agent that calls it;
 * it never consults an agent (spec 2042 §5.4). The accessor, its error classes
 * and the manifest permission were removed with plugin-api 2.0.0. What is left
 * is this one module, read only to REFUSE by name: a manifest that still
 * declares the permission is rejected (loader, upload), and the builder
 * refuses a spec patch or a slot that uses it.
 *
 * This is the single place the retired names are spelled. Nothing here grants
 * a right or keeps the old behaviour alive.
 */

/** The manifest key under `permissions` that is gone. */
export const RETIRED_PERMISSION_KEY = 'subAgents';

/** Its full path, as refusals name it. */
export const RETIRED_PERMISSION_PATH = `permissions.${RETIRED_PERMISSION_KEY}` as const;

/** The `ctx` accessor the permission used to gate. */
export const RETIRED_CTX_ACCESSOR = 'subAgent';

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

/**
 * The retired permission path a parsed manifest document declares, if any.
 * The key counts as declared whenever it is present, whatever its value: an
 * empty block is still a manifest written for a kernel that no longer exists.
 */
export function retiredPermissionOf(manifest: unknown): typeof RETIRED_PERMISSION_PATH | undefined {
  const permissions = asRecord(asRecord(manifest)?.['permissions']);
  return permissions && RETIRED_PERMISSION_KEY in permissions ? RETIRED_PERMISSION_PATH : undefined;
}

/** Refusal text of a manifest that declares it (`package.retired_permission`). */
export function retiredPermissionMessage(): string {
  return (
    `'${RETIRED_PERMISSION_PATH}' was removed with plugin-api 2.0.0 (ADR 0462): a plugin no longer asks an agent ` +
    `(ctx.${RETIRED_CTX_ACCESSOR} is gone). Remove the key from the manifest; the plugin returns data to the agent that calls it`
  );
}
