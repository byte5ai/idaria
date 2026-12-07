/**
 * idaria-admin#51 — the revision of one plugin's consent, so a save from a
 * stale grants panel cannot put back what was revoked elsewhere.
 *
 * `GET …/grants` answers `revision`; a `PUT` that sends it back is refused
 * with 409 `runtime.grants_stale` when the consent on record changed since,
 * and the panel reloads. A `PUT` without `revision` is applied as before, so
 * older admin UIs keep working.
 *
 * The revision is a digest of what is on record (`GrantSnapshot`: public
 * paths, SQL ledger, TLS trust, kernel capabilities), not a stored counter:
 * no migration, and two reads of the same state always agree. A change and
 * its revert give the same revision again, which is correct here: the panel
 * then shows exactly what is on record.
 */

import { createHash } from 'node:crypto';

/** The parts of `GrantSnapshot` (runtimeGrants.ts) the revision covers. */
export interface RevisionedGrants {
  readonly public_paths: readonly string[];
  readonly sql: { readonly ledger: string } | null;
  readonly tls_trust?: readonly { readonly host: string; readonly fingerprints: readonly string[] }[];
  readonly kernel_capabilities?: readonly string[];
}

const REVISION_LENGTH = 16;
/** A revision is short hex; anything longer is not one of ours. */
export const MAX_REVISION_LENGTH = 64;

export function grantsRevision(snapshot: RevisionedGrants): string {
  const canonical = JSON.stringify({
    public_paths: [...snapshot.public_paths].sort(),
    sql: snapshot.sql?.ledger ?? null,
    tls_trust: [...(snapshot.tls_trust ?? [])]
      .map((entry) => ({ host: entry.host, fingerprints: [...entry.fingerprints].sort() }))
      .sort((a, b) => a.host.localeCompare(b.host)),
    kernel_capabilities: [...(snapshot.kernel_capabilities ?? [])].sort(),
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex').slice(0, REVISION_LENGTH);
}
