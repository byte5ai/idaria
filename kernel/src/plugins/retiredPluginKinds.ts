import type { PluginKind } from '../api/admin-v1.js';

/**
 * ADR 0458, ADR 0459, ADR 0457 — manifest kinds that were kernel kinds and are gone.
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
 *
 * `system-module` is the former spelling of `system-function` (ADR 0459). It
 * is a row here and nothing else: the kernel does not read it as its
 * successor, so a package that still declares it stays refused until a
 * version that declares `system-function` is installed.
 *
 * `archetype` is the former spelling of `blueprint` (ADR 0457), on the same
 * terms: a row here, never read as `blueprint`.
 */
const RETIRED_MANIFEST_KINDS: ReadonlyMap<string, RetiredKindRow> = new Map<string, RetiredKindRow>([
  ['extension', { successors: ['system-function', 'model'], adr: 'ADR 0458' }],
  ['system-module', { successors: ['system-function'], adr: 'ADR 0459' }],
  ['archetype', { successors: ['blueprint'], adr: 'ADR 0457' }],
]);

interface RetiredKindRow {
  readonly successors: readonly PluginKind[];
  /** The decision that retired the kind, named in the upload refusal. */
  readonly adr: string;
}

/** A retired kind and the kinds that replace it. */
export interface RetiredManifestKind {
  readonly kind: string;
  readonly successors: readonly PluginKind[];
  /** The decision that retired the kind. */
  readonly adr: string;
}

/** What a manifest's raw `identity.kind` is when it names a retired kind. */
export function retiredManifestKind(rawKind: unknown): RetiredManifestKind | undefined {
  if (typeof rawKind !== 'string') return undefined;
  const row = RETIRED_MANIFEST_KINDS.get(rawKind);
  return row ? { kind: rawKind, ...row } : undefined;
}

/** Every retired kind, for tests and messages. */
export function retiredManifestKinds(): readonly RetiredManifestKind[] {
  return [...RETIRED_MANIFEST_KINDS].map(([kind, row]) => ({ kind, ...row }));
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
  return `kind '${retired.kind}' is retired and no longer a plugin kind: declare ${successorKindsText(retired)} instead (${retired.adr})`;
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
