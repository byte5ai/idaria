/**
 * ADR 0460, ADR 0461, ADR 0462, ADR 0456, ADR 0457 — a manifest that still
 * uses a name the hard cut removed, and the one refusal every door gives for it.
 *
 * The loader rejects such a manifest (`adaptManifestV1`): it reads no alias
 * and rewrites nothing. A rejection alone only reaches the kernel log, so the
 * person who has to change the manifest would see "manifest invalid" at
 * upload, "no such plugin" at install and "not in the plugin catalog" for an
 * installed plugin after the update. This module reads the rejected document
 * once more and says which name it is, where it stands and what to write:
 *
 *   upload   `422 package.retired_permission` / `package.retired_manifest_name`
 *   install  `422 install.retired_permission` / `install.retired_manifest_name`
 *   boot     log line `[catalog] skipped …: <message>`; an installed plugin
 *            is recorded `errored` with `manifest_name_retired` and the message
 *
 * The names themselves are spelled where they are read: the removed
 * permission in `retiredPluginPermissions.ts`, the renamed omissions in
 * `blueprintManifest.ts`, the renamed template key in
 * `agentTemplateManifest.ts`, the administrator's audience value and service
 * ids in `retiredAdminManifestNames.ts`. Nothing here keeps an old name alive.
 */
import { renamedTemplateKeyOf } from './agentTemplateManifest.js';
import { renamedBlueprintBlockOf, renamedBlueprintIdOf, renamedOmissionOf } from './blueprintManifest.js';
import { renamedChatNameOf } from './retiredChatManifestNames.js';
import { retiredAdminNameOf } from './retiredAdminManifestNames.js';
import { retiredPermissionMessage, retiredPermissionOf } from './retiredPluginPermissions.js';

/** The last segment of the refusal code (`package.<reason>`, `install.<reason>`). */
export type RetiredManifestNameReason = 'retired_permission' | 'retired_manifest_name';

export interface RetiredManifestName {
  readonly reason: RetiredManifestNameReason;
  /** Path in the manifest (`permissions.<key>`, `blueprint.omits`, `agent_templates[0].<key>`). */
  readonly field: string;
  /** The name the manifest still uses. */
  readonly name: string;
  /** The name to write instead; absent when the name was removed without a successor. */
  readonly renamedTo?: string;
  /** What to change, for the author or administrator. No trailing full stop. */
  readonly message: string;
}

/** {@link RetiredManifestName} of a package the catalog found but did not load. */
export interface RetiredManifestNamePackage extends RetiredManifestName {
  readonly pluginId: string;
  readonly version?: string;
  readonly source_path: string;
}

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

/**
 * The retired name a parsed manifest document uses, if any. Follows the
 * loader: the `blueprint:` block counts only for `identity.kind: blueprint`
 * (the loader ignores it for every other kind), templates count wherever the
 * block stands.
 */
export function retiredManifestNameOf(manifest: unknown): RetiredManifestName | undefined {
  const doc = asRecord(manifest);
  if (!doc) return undefined;
  const permission = retiredPermissionOf(doc);
  if (permission) {
    return {
      reason: 'retired_permission',
      field: permission,
      name: permission.slice(permission.lastIndexOf('.') + 1),
      message: retiredPermissionMessage(),
    };
  }
  if (asRecord(doc['identity'])?.['kind'] === 'blueprint') {
    const inBlock =
      (doc['blueprint'] === undefined ? renamedBlueprintBlockOf(doc) : undefined) ??
      renamedBlueprintIdOf(doc['blueprint']) ??
      renamedOmissionOf(doc['blueprint']);
    if (inBlock) return { reason: 'retired_manifest_name', ...inBlock };
  }
  const templateKey = renamedTemplateKeyOf(doc['agent_templates']);
  if (templateKey) return { reason: 'retired_manifest_name', ...templateKey };
  const chatName = renamedChatNameOf(doc);
  if (chatName) return { reason: 'retired_manifest_name', ...chatName };
  const adminName = retiredAdminNameOf(doc);
  if (adminName) return { reason: 'retired_manifest_name', ...adminName };
  return undefined;
}

/** `params` of the refusal, for clients that render their own text. */
export function retiredManifestNameParams(retired: RetiredManifestName): Record<string, string> {
  return {
    field: retired.field,
    name: retired.name,
    ...(retired.renamedTo === undefined ? {} : { renamed_to: retired.renamedTo }),
  };
}

/** What the store and the log say for an installed plugin whose package is not loaded for it. */
export function retiredManifestNameInstalledMessage(pluginId: string, retired: RetiredManifestName): string {
  return (
    `'${pluginId}' is installed, but its manifest still uses a name this kernel no longer reads: ${retired.message}. ` +
    `Nothing of it was started; install a version with the corrected manifest, or uninstall it`
  );
}

/**
 * Thrown where an installed plugin has no catalog entry because of a retired
 * name. Classified as `manifest_name_retired` (`activationFailure.ts`).
 */
export class RetiredManifestNameError extends Error {
  constructor(
    readonly pluginId: string,
    readonly retired: RetiredManifestName,
  ) {
    super(retiredManifestNameInstalledMessage(pluginId, retired));
    this.name = 'RetiredManifestNameError';
  }
}
