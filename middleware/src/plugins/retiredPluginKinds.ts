import type { PluginKind } from '../api/admin-v1.js';

/**
 * ADR 0458 — manifest kinds that were kernel kinds and are gone.
 *
 * Such a kind is in no type and no branch: `PLUGIN_KINDS` does not hold it,
 * so the manifest loader rejects a manifest that declares it and no catalog
 * entry exists. What is left is this one table, read only to REPORT the
 * refusal by name: a package of such a kind is refused on upload
 * (`package.retired_kind`) and on install (`install.retired_kind`), and one
 * already installed is recorded `errored` with `kind_retired`
 * (`retiredAgentPlugins.ts`). None of these paths loads the package, and none
 * reads the kind as one of its successors.
 *
 * The successors are the kinds the message tells the author to declare. This
 * is the single place a retired kind is listed; add the next one here.
 */
const RETIRED_MANIFEST_KINDS: ReadonlyMap<string, readonly PluginKind[]> = new Map<string, readonly PluginKind[]>([
  ['extension', ['system-function', 'model']],
]);

/** A retired kind and the kinds that replace it. */
export interface RetiredManifestKind {
  readonly kind: string;
  readonly successors: readonly PluginKind[];
}

/** What a manifest's raw `identity.kind` is when it names a retired kind. */
export function retiredManifestKind(rawKind: unknown): RetiredManifestKind | undefined {
  if (typeof rawKind !== 'string') return undefined;
  const successors = RETIRED_MANIFEST_KINDS.get(rawKind);
  return successors ? { kind: rawKind, successors } : undefined;
}

/** Every retired kind, for tests and messages. */
export function retiredManifestKinds(): readonly RetiredManifestKind[] {
  return [...RETIRED_MANIFEST_KINDS].map(([kind, successors]) => ({ kind, successors }));
}

/** `'system-function' or 'model'` — the kinds to declare instead. */
export function successorKindsText(retired: RetiredManifestKind): string {
  return retired.successors.map((k) => `'${k}'`).join(' or ');
}

/**
 * A package whose manifest declares a retired kind: what the loader keeps of
 * it. Never a catalog entry, only the facts a refusal names.
 */
export interface RetiredKindManifest extends RetiredManifestKind {
  readonly pluginId: string;
  /** `identity.version` when the manifest states one. */
  readonly version?: string;
  /** The manifest file, for diagnostics. */
  readonly source_path: string;
}

/** Refusal text of an upload (`package.retired_kind`). */
export function retiredKindUploadMessage(retired: RetiredManifestKind): string {
  return `kind '${retired.kind}' is retired and no longer a plugin kind: declare ${successorKindsText(retired)} instead (ADR 0458)`;
}

/** Refusal text of an install (`install.retired_kind`). */
export function retiredKindInstallMessage(pluginId: string, retired: RetiredManifestKind): string {
  return `'${pluginId}' is of the retired kind '${retired.kind}'; install a version that declares ${successorKindsText(retired)}`;
}

/** What the store shows for one that is still installed (`kind_retired`). */
export function retiredKindInstalledMessage(pluginId: string, retired: RetiredManifestKind): string {
  return (
    `'${pluginId}' is of the retired kind '${retired.kind}'. The kernel no longer loads it: ` +
    `update it to a version of kind ${successorKindsText(retired)}, or uninstall it.`
  );
}
