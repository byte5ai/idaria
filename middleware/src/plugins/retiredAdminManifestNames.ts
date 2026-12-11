/**
 * The administrator is `admin` in code — the manifest names that said it with
 * the former word, read only to REFUSE by name.
 *
 *   - `listing.setup_profile.audience: operator` is `admin`. The loader drops
 *     an audience it does not know, so without this a store card would lose
 *     its audience row without a word.
 *   - the kernel services `operatorJobs@1` and `operatorDirectSend@1` are
 *     `adminJobs@1` and `adminDirectSend@1`. A plugin that still lists the old
 *     id under `requires` or `optional_requires` would fail its dependency
 *     check (or run without the service) with nothing that says why.
 *
 * A manifest that uses one is rejected (loader, upload, install, boot — see
 * `retiredManifestNames.ts`); nothing is read as its successor. This is the
 * single place these retired manifest names are spelled.
 */
import type { RenamedManifestWord } from './archetypeManifest.js';

const RETIRED_AUDIENCE = 'operator';
const AUDIENCE = 'admin';

/** Retired kernel service name → the name that replaces it. */
const RETIRED_CAPABILITIES: Readonly<Record<string, string>> = {
  operatorJobs: 'adminJobs',
  operatorDirectSend: 'adminDirectSend',
};

const CAPABILITY_FIELDS = ['requires', 'optional_requires'] as const;

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

function renamedCapabilityIn(list: unknown, field: string): RenamedManifestWord | undefined {
  if (!Array.isArray(list)) return undefined;
  for (const entry of list) {
    if (typeof entry !== 'string') continue;
    const ref = entry.trim();
    const at = ref.indexOf('@');
    const name = at === -1 ? ref : ref.slice(0, at);
    if (!Object.hasOwn(RETIRED_CAPABILITIES, name)) continue;
    const renamedTo = `${RETIRED_CAPABILITIES[name] ?? ''}${at === -1 ? '' : ref.slice(at)}`;
    return {
      field,
      name: ref,
      renamedTo,
      message: `${field} names '${ref}', which is called '${renamedTo}' since the administrator is 'admin' in code: rename it in the manifest`,
    };
  }
  return undefined;
}

/** The retired administrator name a parsed manifest document uses, if any. */
export function retiredAdminNameOf(manifest: unknown): RenamedManifestWord | undefined {
  const doc = asRecord(manifest);
  if (!doc) return undefined;
  const audience = asRecord(asRecord(doc['listing'])?.['setup_profile'])?.['audience'];
  if (audience === RETIRED_AUDIENCE) {
    const field = 'listing.setup_profile.audience';
    return {
      field,
      name: RETIRED_AUDIENCE,
      renamedTo: AUDIENCE,
      message: `${field} is '${RETIRED_AUDIENCE}', which is called '${AUDIENCE}' since the administrator is 'admin' in code: rename it in the manifest`,
    };
  }
  for (const field of CAPABILITY_FIELDS) {
    const renamed = renamedCapabilityIn(doc[field], field);
    if (renamed) return renamed;
  }
  return undefined;
}
