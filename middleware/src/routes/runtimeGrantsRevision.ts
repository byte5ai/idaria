/**
 * idaria-admin#51 — the revision of one plugin's consent, so a save from a
 * stale grants panel cannot put back what was revoked elsewhere.
 *
 * `GET …/grants` answers `revision`; a `PUT` that sends it back as
 * `expected_revision` is refused with 409 `runtime.grants_revision_conflict`
 * (`expected_revision`, `current_revision`, the ADR-0216/0277 shape) when the
 * consent on record changed since, and the panel reloads. A `PUT` without it
 * is applied unchecked, as in ADR-0216, so older admin UIs keep working.
 *
 * The revision is a digest of what is on record (`GrantSnapshot`: public
 * paths, SQL ledger, TLS trust, kernel capabilities, direct-message policy, access-scope bindings),
 * not a stored counter.
 * ADR-0277 turned a content hash down for agent config because of its
 * read-then-write window; here that window is closed by the one-consent-
 * change-per-plugin lock (`consentInFlight` in runtimeGrants.ts), which holds
 * across the check and the write, in the one kernel process an instance runs
 * today (the same assumption as #2517). No migration, and a change and its
 * revert give the same revision again, which is correct here: the panel then
 * shows exactly what is on record.
 */

import { createHash } from 'node:crypto';

/** The parts of `GrantSnapshot` (runtimeGrants.ts) the revision covers. */
export interface RevisionedGrants {
  readonly public_paths: readonly string[];
  readonly sql: { readonly ledger: string } | null;
  readonly tls_trust?: readonly { readonly host: string; readonly fingerprints: readonly string[] }[];
  readonly kernel_capabilities?: readonly string[];
  /** ADR 0424 — access-scope bindings, scope id → principals. */
  readonly access_scopes?: Readonly<Record<string, readonly string[]>>;
  /** ADR-0420 — the direct-message policy on record (snake_case view). */
  readonly direct_messages?: unknown;
  /** ADR-0418 — MCP grants with a tool list. */
  readonly mcp_tools?: readonly { readonly server_id: string; readonly tools: readonly string[] }[];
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
    // Only when there are bindings, so the revision of a plugin without any
    // stays what it was before ADR 0424 and an open panel does not go stale.
    ...(snapshot.access_scopes && Object.keys(snapshot.access_scopes).length > 0
      ? {
          access_scopes: Object.keys(snapshot.access_scopes)
            .sort()
            .map((scope) => [scope, [...(snapshot.access_scopes?.[scope] ?? [])].sort()]),
        }
      : {}),
    // Absent keeps the canonical form (and so the revision) of plugins
    // without a direct-message grant as it was.
    ...(snapshot.direct_messages !== undefined ? { direct_messages: snapshot.direct_messages } : {}),
    // Only when present, so the revision of a plugin without MCP grants is
    // the one it had before ADR-0418.
    ...((snapshot.mcp_tools ?? []).length > 0
      ? {
          mcp_tools: [...(snapshot.mcp_tools ?? [])]
            .map((g) => ({ server_id: g.server_id, tools: [...g.tools].sort() }))
            .sort((a, b) => a.server_id.localeCompare(b.server_id)),
        }
      : {}),
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex').slice(0, REVISION_LENGTH);
}
