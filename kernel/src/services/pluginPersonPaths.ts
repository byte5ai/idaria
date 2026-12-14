/**
 * ADR 0426 D5 / K4 — per-person files and folders in plugins' own memory
 * trees (`permissions.memory.person_paths`) join the scratch targets of a user
 * purge, so preview and delete count and remove them with the rest of the
 * person's memory. Delete only.
 *
 * A template has one placeholder naming an identity form; every value of the
 * person's set for that form is filled in. A value that is no plain path
 * segment (`/`, `\`, `.`, `..`, control characters) is skipped, so a value
 * can never reach outside the template's folder. The first segment must still
 * be a tree a plugin may own (ADR 0256): a stored row is data, not code.
 */

import type { MemoryStore, PersonIdentityForm } from '@idaria/plugin-api';

import { isDeclarableMemoryTree } from '../platform/memoryTrees.js';
import { valuesForKey, type PersonValueSets } from './personIdentityValues.js';

/** A declared template, stored or read from an installed manifest. */
export interface PersonPathDeclaration {
  readonly pluginId: string;
  readonly template: string;
  readonly form: PersonIdentityForm;
}

const MEMORIES_ROOT = '/memories';
const MAX_VALUE_LENGTH = 200;
// eslint-disable-next-line no-control-regex
const UNSAFE_VALUE = /[/\\\u0000-\u001f\u007f]/;

function isSafeSegmentValue(value: string): boolean {
  return value.length > 0 && value.length <= MAX_VALUE_LENGTH && value !== '.' && value !== '..' && !UNSAFE_VALUE.test(value);
}

/** The concrete paths a template names for the person (unchecked for existence). */
export function personPathCandidates(declaration: PersonPathDeclaration, sets: PersonValueSets): string[] {
  const tree = declaration.template.split('/')[0] ?? '';
  if (!isDeclarableMemoryTree(tree)) return [];
  const placeholder = `{${declaration.form}}`;
  if (!declaration.template.includes(placeholder)) return [];
  const values = valuesForKey(sets, { column: 'path', form: declaration.form });
  return values
    .filter(isSafeSegmentValue)
    .map((value) => `${MEMORIES_ROOT}/${declaration.template.replace(placeholder, value)}`);
}

export interface PersonPathTargets {
  readonly targets: readonly string[];
  /** Existing targets per plugin, for the preview. */
  readonly perPlugin: Readonly<Record<string, number>>;
}

/** The existing files and folders the person's declared paths name. */
export async function resolvePersonPathTargets(
  store: MemoryStore,
  declarations: readonly PersonPathDeclaration[],
  sets: PersonValueSets,
): Promise<PersonPathTargets> {
  const targets: string[] = [];
  const perPlugin: Record<string, number> = {};
  for (const declaration of declarations) {
    for (const candidate of personPathCandidates(declaration, sets)) {
      if (targets.includes(candidate)) continue;
      if ((await store.fileExists(candidate)) || (await store.directoryExists(candidate))) {
        targets.push(candidate);
        perPlugin[declaration.pluginId] = (perPlugin[declaration.pluginId] ?? 0) + 1;
      }
    }
  }
  return { targets, perPlugin };
}
