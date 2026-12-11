// #2088 — when replacing an INSTALLED plugin's version needs the administrator's
// explicit confirmation.
//
// Installing a blueprint plugin is confirmed at the install job. An update
// swaps the running instance without one, so the same decisions could arrive
// unseen with a new version:
//
//   becomes_blueprint    the plugin was an ordinary plugin and now delivers
//                        an agent blueprint;
//   descriptor_changed   what agents of its blueprint may do and never get
//                        differs from the installed version;
//   moves_database       the new version keeps its tables in its own schema
//                        (it no longer asks for the shared pool): the tables
//                        are moved once and the installed version cannot
//                        read them afterwards;
//   becomes_system_function  (spec 2042 §5.10) the plugin was a capability,
//                        channel or model and now is infrastructure of idaria
//                        itself, which a fresh install confirms too.
//
//   adds_kernel_capabilities  (ADR-0407) the new version asks for a kernel
//                        capability without an agent that the installed
//                        version did not ask for. Confirming the update
//                        GRANTS NOTHING: the capability stays "requested,
//                        not granted" until the administrator grants it on the
//                        plugin's consent surface. The confirmation only
//                        makes sure the update dialog showed the request.
//
//   adds_directory       (ADR-0416) the new version declares
//                        `permissions.directory` (resolve directory people by
//                        mail through `directoryPeople@1`) and the installed
//                        version did not. There is no separate grant; the
//                        confirmation is where the administrator sees it.
//
//   adds_direct_messages  (ADR-0420) the new version newly declares
//                        `direct_messages`, or a channel type for it the
//                        installed version did not. Confirming grants
//                        nothing; what is new starts ungranted.
//
//   adds_turn_uploads    (ADR-0415) the new version newly declares
//                        `permissions.turn_uploads`, or widens its media
//                        types or its size, or drops `requires_upload_ingest_off`
//                        (ADR-0433). There is no separate grant
//                        (assigning the plugin to an agent is the consent);
//                        the confirmation is where the administrator sees it.
//
//   removes_conductor_only  (ADR-0423) a capability the installed version
//                        declared `conductor_only` is no longer one in the new
//                        version: its tool can reach agents that hold the
//                        plugin. Adding the flag narrows and needs nothing.
//
// A plain version bump of a blueprint plugin needs no confirmation.

import type { Plugin, PluginBlueprint } from '../api/admin-v1.js';
import { ownsItsDatabase } from '../platform/blueprintDatabase.js';
import { addsTurnUploads } from '../turnUploads/declaration.js';

export type BlueprintUpdateReason =
  | 'becomes_blueprint'
  | 'descriptor_changed'
  | 'moves_database'
  | 'becomes_system_function'
  | 'adds_kernel_capabilities'
  | 'adds_directory'
  | 'adds_direct_messages'
  | 'adds_turn_uploads'
  | 'removes_conductor_only';

type Described = Pick<Plugin, 'kind' | 'blueprint'> & {
  readonly permissions_summary?: Pick<
    Plugin['permissions_summary'],
    'kernel_capabilities' | 'directory_resolve' | 'direct_messages' | 'turn_uploads'
  >;
  readonly requires?: readonly string[];
  readonly optional_requires?: readonly string[];
  readonly conductor_only_tools?: readonly string[];
};

const sorted = (values: readonly string[] | undefined): string[] => [...(values ?? [])].sort();

/** What the kernel enforces of a descriptor: its id and the three lists.
 *  Labels and texts may change without a confirmation. */
function enforcedPart(blueprint: PluginBlueprint | undefined): string {
  return JSON.stringify({
    id: blueprint?.id ?? null,
    omits: sorted(blueprint?.omits),
    adds: sorted(blueprint?.adds),
    requires: sorted(blueprint?.requires),
  });
}

export function blueprintUpdateReasons(installed: Described, next: Described): BlueprintUpdateReason[] {
  if (next.kind === 'system-function') {
    return installed.kind === 'system-function' ? [] : ['becomes_system_function'];
  }
  if (next.kind !== 'blueprint') return [];
  const reasons: BlueprintUpdateReason[] = [];
  if (installed.kind !== 'blueprint') reasons.push('becomes_blueprint');
  else if (enforcedPart(installed.blueprint) !== enforcedPart(next.blueprint)) reasons.push('descriptor_changed');
  if (ownsItsDatabase(next) && !ownsItsDatabase(installed)) reasons.push('moves_database');
  return reasons;
}

/** ADR-0407 — kernel capabilities the new version asks for and the installed
 *  one did not, in the new version's declaration order. */
export function addedKernelCapabilities(installed: Described, next: Described): string[] {
  const before = new Set(installed.permissions_summary?.kernel_capabilities ?? []);
  return (next.permissions_summary?.kernel_capabilities ?? []).filter((capability) => !before.has(capability));
}

/** ADR-0416 — the new version declares resolving directory people and the
 *  installed one did not. */
export function addsDirectory(installed: Described, next: Described): boolean {
  const before = new Set(installed.permissions_summary?.directory_resolve ?? []);
  return (next.permissions_summary?.directory_resolve ?? []).some((key) => !before.has(key));
}

/** ADR-0420 — channel types for `direct_messages` the new version declares
 *  and the installed one did not (all of them for a first declaration). */
export function addedDirectMessageChannels(installed: Described, next: Described): string[] {
  const before = new Set(installed.permissions_summary?.direct_messages?.channels ?? []);
  return (next.permissions_summary?.direct_messages?.channels ?? []).filter((channel) => !before.has(channel));
}

/** ADR-0423 — tools the installed version declared `conductor_only` that the
 *  new version no longer declares so (dropped tools included: a tool of the
 *  same name the new version registers would reach agents). */
export function removedConductorOnlyTools(
  installed: { readonly conductor_only_tools?: readonly string[] },
  next: { readonly conductor_only_tools?: readonly string[] },
): string[] {
  const after = new Set(next.conductor_only_tools ?? []);
  return (installed.conductor_only_tools ?? []).filter((tool) => !after.has(tool));
}

/** Every reason an update of an installed plugin needs the administrator's
 *  explicit confirmation: the blueprint/kind reasons, ADR-0407's, ADR-0416's,
 *  ADR-0420's and ADR-0415's. */
export function updateConfirmationReasons(installed: Described, next: Described): BlueprintUpdateReason[] {
  return [
    ...blueprintUpdateReasons(installed, next),
    ...(addedKernelCapabilities(installed, next).length > 0 ? (['adds_kernel_capabilities'] as const) : []),
    ...(addsDirectory(installed, next) ? (['adds_directory'] as const) : []),
    ...(addedDirectMessageChannels(installed, next).length > 0 ? (['adds_direct_messages'] as const) : []),
    ...(addsTurnUploads(installed.permissions_summary?.turn_uploads, next.permissions_summary?.turn_uploads)
      ? (['adds_turn_uploads'] as const)
      : []),
    ...(removedConductorOnlyTools(installed, next).length > 0 ? (['removes_conductor_only'] as const) : []),
  ];
}
