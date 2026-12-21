import type { Request, Response, Router } from 'express';

import type { SqlPermission } from '@idaria/plugin-api';

import type { ActivationErrorCode, MissingGrant, PluginMcpDependency } from '../api/admin-v1.js';
import {
  applyMcpToolRequest,
  checkMcpToolRequest,
  parseMcpToolsBody,
  readMcpToolSnapshot,
  type McpToolGrantRequest,
  type McpToolGrantSnapshot,
  type PluginMcpToolGrantStore,
} from '../plugins/pluginMcpToolGrants.js';
import { kernelCapabilityEntries, kernelCapabilityGrantId, type KernelCapabilityEntry } from '@idaria/orchestrator';

import {
  declaredKernelCapabilitiesOf,
  declaredPublicPathsOf,
  declaredSqlOf,
  readGrantGap,
} from '../plugins/grantGap.js';
import type { PluginKernelCapabilityGrantStore } from '../platform/pluginKernelCapabilityGrantStore.js';
import type { PluginSandboxTeardown } from '../platform/pluginSandboxTeardown.js';
import { MAX_REVISION_LENGTH, grantsRevision } from './runtimeGrantsRevision.js';
import type { AccessScopeGrantStore } from '../accessScopes/accessScopeGrantStore.js';
import {
  applyAccessScopeBindings,
  auditBindingChange,
  bindingsByScope,
  checkAccessScopeRequest,
  parseAccessScopesBody,
  readAccessScopeConsent,
  type AccessScopeBindingRequest,
  type AccessScopeBindingView,
} from './runtimeGrantsAccessScopes.js';
import type { DeclaredAccessScope } from '@idaria/plugin-api';
import type { PluginSqlGrantStore } from '../platform/pluginSqlGrantStore.js';
import { LedgerAlreadyOwnedError } from '../platform/pluginSqlGrantStore.js';
import type { PluginDataService } from '../platform/pluginDataService.js';
import { checkExistingSqlData } from './runtimeGrantsExistingData.js';
import type { PublicPathGrantRegistry } from '../platform/publicPathGrants.js';
import { validateDeclaredPublicPath } from '../platform/publicPathGrants.js';
import type { PublicPathGrantStore } from '../platform/publicPathGrantStore.js';
import { auditActorFromRequest, type AdminAuditLog } from '../auth/adminAuditLog.js';
import { publicPaths } from '../auth/publicPaths.js';
import { signedInEmail } from '../auth/signedInUser.js';
import type { InstalledAgent, InstalledRegistry } from '../plugins/installedRegistry.js';
import { holdTlsTrust } from '../platform/pluginTlsTrust.js';
import type { PluginCatalog } from '../plugins/manifestLoader.js';
import { activationResultOf } from '../plugins/activationFailure.js';
import {
  checkDirectMessagesPeople,
  checkDirectMessagesRequest,
  directMessagesChanges,
  directMessagesSnapshotOf,
  directMessagesViewOf,
  parseDirectMessagesBody,
  writeDirectMessages,
  type DirectMessageGrantDeps,
  type DirectMessagesGrantView,
  type DirectMessagesRequest,
} from './runtimeGrantsDirectMessages.js';
import type { DirectMessagePolicyView } from '../channels/adminDirectSend/policy.js';
import {
  checkTlsTrustRequest,
  namedHostsOf,
  parseTlsTrustBody,
  tlsTrustChanges,
  tlsTrustSnapshotOf,
  tlsTrustViewOf,
  restoreTlsTrust,
  writeTlsTrust,
  type TlsTrustRequestEntry,
  type TlsTrustSnapshotEntry,
  type TlsTrustView,
} from './runtimeGrantsTlsTrust.js';
import { answerInternalError, CHANGE_FAILED_TEXT } from './internalErrorAnswer.js';
import { CommitOutcomeUnknownError, TransactionAbortedError, type RunInTransaction, type Transaction } from '../platform/transaction.js';
import { runStep } from '../platform/optionalTransaction.js';

/**
 * Epic #470 C16 (issue #817) — ONE administrator consent surface for the two grants
 * a plugin can ask for.
 *
 * WHAT WAS WRONG
 * --------------
 * C4 shipped a consent route for `permissions.public_paths`. C7 shipped the
 * gate for `permissions.sql` but no way to answer it: `pluginSqlGrants.ts` says
 * twice in its own source that nothing in `src/` calls `grant()`, and
 * `@idaria/dev-platform`'s administrator guide documented the workaround —
 * `INSERT INTO plugin_sql_grants …` by hand, then restart the kernel.
 *
 * A permission whose only "yes" is a SQL statement is not a permission an
 * administrator gave; it is one an administrator was talked through. And a consent
 * mechanism that needs a restart to take effect teaches administrators to grant
 * everything up front, because the cost of finding out later is an outage.
 *
 * WHY ONE ROUTE FOR BOTH
 * ----------------------
 * The two grants are asked for together, in one manifest, at one moment — the
 * install. Two routes would mean two dialogs, two half-consented states, and an
 * administrator who has to know that "SQL" and "public paths" are different
 * subsystems in order to answer a question about one plugin. The consented set
 * is reviewed as a whole, which is the same reason C4's PUT takes the complete
 * path list rather than one path at a time.
 *
 * ADR-0407 added a third grant for the same reasons: kernel capabilities a
 * plugin runs without an agent (`kernel_capabilities`, the complete granted
 * set like `public_paths`).
 *
 * The old `/public-paths` route stays as a thin alias over the same core, so
 * the `curl` in every shipped administrator guide keeps working.
 *
 * PARTIAL BODY, TOTAL FIELDS
 * --------------------------
 * `{ sql?: boolean, public_paths?: string[] }`. An ABSENT key means "leave this
 * grant alone" — the panel's per-grant toggle sends one key. A PRESENT
 * `public_paths` is the COMPLETE consented set, so omitting a prefix revokes
 * it, exactly as C4's route behaves. Those two rules do not conflict: one is
 * about which grants this request speaks to, the other about what it says when
 * it does.
 *
 * THE LEDGER NAME IS NEVER TAKEN FROM THE BODY
 * --------------------------------------------
 * `permissions.sql.ledger` is read from the MANIFEST. A caller-supplied ledger
 * would let this route write a grant for a table the administrator never saw named
 * in a consent dialog, and `assertLedgerName`'s ownership rule protects the
 * manifest, not the request body. For the same reason `granted_by` comes from
 * the session, never from the body: a consent record that the consenting party
 * can dictate records nothing.
 *
 * TLS TRUST IS THE THIRD KEY (ADR-0395)
 * -------------------------------------
 * `tls_trust: [{ host, ca_pem }]` is the complete set of hosts for which the
 * administrator adds a certificate to what `ctx.http` trusts. It follows the two
 * rules above: an absent key leaves it alone, a present one replaces the set.
 * The plugin declares nothing for it, and it is still bounded by the
 * declaration: a host is accepted only when the plugin's `ctx.http` names it
 * (manifest hosts, `$config.*` hosts, the administrator's `host_list` hosts in
 * `allowlist` mode). Trust for a host the plugin cannot reach would be a
 * setting with no effect today and an unreviewed one the day it can.
 * The entries live on the installed-registry entry, outside `config`.
 *
 * DIRECT MESSAGES ARE THE FIFTH KEY (ADR-0420)
 * --------------------------------------------
 * `direct_messages: null | { channel_types, agents, recipients, … }` is the
 * administrator's answer to `permissions.direct_messages`: a complete policy that
 * replaces the one on record, or `null` to revoke. Bounded by the declaration
 * like every other grant (`runtimeGrantsDirectMessages.ts`).
 */

/** The subset of `RuntimeDeps` this surface needs. Declared here rather than
 *  imported so the module has no cycle back into `runtime.ts`. */
export interface GrantRouteDeps extends DirectMessageGrantDeps {
  installedRegistry: InstalledRegistry;
  catalog?: PluginCatalog;
  publicPathGrantStore?: PublicPathGrantStore;
  publicPathGrants?: PublicPathGrantRegistry;
  sqlGrantStore?: PluginSqlGrantStore;
  /** ADR-0407 — administrator grants of kernel capabilities without an agent. */
  kernelCapabilityGrantStore?: PluginKernelCapabilityGrantStore;
  /** ADR 0424 — administrator bindings of the plugin's access scopes. */
  accessScopeGrantStore?: AccessScopeGrantStore;
  /** ADR-0418 — plugin MCP grants with a tool list (`mcp_tools`). */
  mcpToolGrantStore?: PluginMcpToolGrantStore;
  /** #2522 — removes the plugin's own sandbox once a consent change revoked
   *  `kernel:sandbox`. Best effort; never throws. */
  tearDownPluginSandbox?: PluginSandboxTeardown;
  /** Tear the running instance down and bring it back up so the grant takes
   *  effect with no restart. `InstallService.reactivate` records the truthful
   *  outcome in the registry (#799), which is where {@link buildGrantsView}
   *  reads the resulting state from — this route never infers success from the
   *  absence of a throw. */
  reactivate?: (agentId: string) => Promise<unknown>;
  /** #1860 — whether a re-activation of the plugin was put off to the next
   *  restart (another plugin wraps one of its services). The running instance
   *  then still has the consent it was activated with, and the view says so. */
  restartPending?: (agentId: string) => boolean;
  /** Whether an uninstall of the plugin is running. A consent change is
   *  refused meanwhile: the uninstall has purged the plugin's grants, or is
   *  about to, and a grant written now would outlive the installation. */
  uninstalling?: (agentId: string) => boolean;
  /** #2043 — runs after a consent change was written and the plugin was
   *  re-activated, for kernel state that is DERIVED from grants (which plugin
   *  is the moderation engine). Without it that state waited for a cache to
   *  age out, so the administrator granted SQL and was still told "not granted".
   *  Must not throw; a throw is logged and never fails the consent. */
  onGrantsChanged?: (agentId: string) => Promise<void>;
  /** #2043 — runs after the consent was written and BEFORE the plugin is
   *  re-activated, for kernel views of the grants that the plugin's own
   *  `activate()` runs into (the engine re-subscribes there, and was refused
   *  as "not the engine" because the view still showed the old grant). Must
   *  not throw; a throw is logged and never fails the consent. */
  onGrantsWritten?: (agentId: string) => Promise<void>;
  /** #1347 — every consent change writes one `plugin.grants_change` row with
   *  the granted set before and after, so the record of who opened an
   *  unauthenticated path survives the revoke that DELETEs its grant row. */
  audit?: Pick<AdminAuditLog, 'record'>;
  /** ADR 0482 — every consent row of one PUT and its audit rows commit
   *  together. Absent (no database): the stores are the null ones and the
   *  writes run as before. */
  transaction?: RunInTransaction;
  /** #2574 (ADR 0425, D4) — a first SQL grant over data an earlier
   *  installation left is refused unless the administrator adopts it. Absent (no
   *  database): not checked. */
  pluginData?: Pick<PluginDataService, 'available' | 'inventory'>;
  log?: (msg: string) => void;
}

/** One thing the manifest asked for that the administrator has not granted.
 *
 *  #825 — re-exported from the DTO module rather than declared here, because
 *  the install job's `activation_state.missing` now carries the same list and
 *  the two must not be able to drift into two shapes. */
export type { MissingGrant };

export interface GrantsView {
  readonly id: string;
  readonly declared: {
    readonly sql: SqlPermission | null;
    readonly public_paths: readonly string[];
    readonly optional_requires: readonly string[];
    /** ADR-0395 — the hosts this plugin's `ctx.http` names, resolved. Only
     *  these can carry TLS trust. */
    readonly network_hosts: readonly string[];
    /** ADR-0407 — kernel capabilities (`kernel:<capability>`) the plugin asks
     *  to run without an agent. */
    readonly kernel_capabilities: readonly string[];
    /** ADR 0424 — the access scopes the plugin declares, with the label and
     *  reason the administrator decides on. */
    readonly access_scopes: readonly DeclaredAccessScope[];
    /** ADR-0418 — `mcp_dependencies`: the catalog services and tools the
     *  plugin asks to call. */
    readonly mcp_dependencies: readonly PluginMcpDependency[];
  };
  readonly granted: {
    /** EFFECTIVE consent: a row exists AND its ledger still matches the
     *  manifest. A grant for a ledger the plugin no longer declares is not
     *  consent to the one it declares now. */
    readonly sql: boolean;
    /** What is actually on record, so the panel can say "granted for a
     *  different table" instead of the indistinguishable "not granted". */
    readonly sql_ledger: string | null;
    readonly public_paths: readonly string[];
    /** ADR-0395 — administrator-set TLS trust of `ctx.http`, per host. */
    readonly tls_trust: readonly TlsTrustView[];
    /** ADR-0407 — in effect: declared AND granted. */
    readonly kernel_capabilities: readonly string[];
    /** ADR 0424 — one entry per declared scope with the people and groups it
     *  is bound to. A scope with no principals admits administrators only. */
    readonly access_scopes: readonly AccessScopeBindingView[];
    /** ADR-0418 — the plugin's MCP grants that carry a tool list. */
    readonly mcp_tools: readonly McpToolGrantSnapshot[];
  };
  readonly state: InstalledAgent['status'];
  /** #1860 — the consent on record is not yet what the running plugin has:
   *  its re-activation waits for the next restart. Matters most for a
   *  removal (TLS trust, ADR-0395): until then the running instance keeps
   *  what was removed. Omitted: false. */
  readonly restart_pending?: boolean;
  /** ADR-0418 — an MCP tool grant change of the plugin is on record, but the
   *  reach policy could not be refreshed since. Until a retry succeeds the
   *  plugin's calls to servers reserved for plugins are refused, whatever
   *  `granted.mcp_tools` lists. Omitted: false. */
  readonly mcp_policy_pending?: boolean;
  readonly missing: readonly MissingGrant[];
  /** Consent whose declaration disappeared (plugin downgraded, manifest
   *  edited). It grants nothing today; an administrator should still see it. */
  readonly orphaned_public_paths: readonly string[];
  /** ADR-0407 — grants whose declaration is gone. Not in effect; the kernel
   *  deletes them at the plugin's next activation. */
  readonly orphaned_kernel_capabilities: readonly string[];
  /** ADR 0424 — bindings whose scope the installed manifest no longer
   *  declares. Not in effect; saving the bindings drops them. */
  readonly orphaned_access_scopes: readonly AccessScopeBindingView[];
  /** ADR 0424 — the bindings could not be read; `granted.access_scopes` then
   *  says nothing. Omitted: false. */
  readonly access_scopes_unreadable?: boolean;
  /** ADR 0424 — no bindings can be kept here (no database): the panel locks
   *  editing, a PUT answers 503 `runtime.access_scopes_unavailable`.
   *  Omitted: false. */
  readonly access_scopes_unavailable?: boolean;
  /** ADR-0407 — name and tools of every capability named above, so a panel
   *  can say what the administrator grants without a second request. */
  readonly kernel_capability_details: readonly KernelCapabilityEntry[];
  /** ADR-0420 — the direct-message request and the policy on record. */
  readonly direct_messages: DirectMessagesGrantView;
  readonly last_activation_error: string | null;
  readonly last_activation_error_at: string | null;
  /** #1456 — classified reason; `null` unless the plugin is `errored`. */
  readonly last_activation_error_code: ActivationErrorCode | null;
  /** idaria-admin#51 — the revision of the consent on record; a `PUT` that
   *  sends it back is refused with 409 once it is stale. `null` when the
   *  consent could not be read. */
  readonly revision: string | null;
}

/** `{ code, message }` — the shape every route in this tree answers errors with. */
interface GrantError {
  readonly status: number;
  readonly code: string;
  readonly message: string;
}

/** Consent requested by one PUT. An absent key speaks to nothing. */
export interface GrantRequest {
  readonly sql?: boolean;
  readonly publicPaths?: readonly string[];
  /** ADR-0395 — the complete TLS trust set, already checked by
   *  {@link parseGrantBody}: host normalised, `caPem` certificates only. */
  readonly tlsTrust?: readonly TlsTrustRequestEntry[];
  /** ADR-0407 — the COMPLETE granted set, like `publicPaths`. */
  readonly kernelCapabilities?: readonly string[];
  /** ADR 0424 — the COMPLETE bindings, scope id → principals. */
  readonly accessScopes?: AccessScopeBindingRequest;
  /** ADR-0420 — the complete policy, or `null` to revoke. */
  readonly directMessages?: DirectMessagesRequest;
  /** ADR-0418 — per named server, the COMPLETE tool list (`[]` revokes).
   *  Servers not named are left as they are. */
  readonly mcpTools?: readonly McpToolGrantRequest[];
  /** idaria-admin#51 — the `revision` of the view the change was made on
   *  (`expected_revision`, as in ADR-0216/0277). Absent: applied unchecked. */
  readonly expectedRevision?: string;
  /** #2574 (ADR 0425, D4) — `adopt_existing_data`: grant SQL over the data an
   *  earlier installation left, knowingly. */
  readonly adoptExistingData?: boolean;
}

/** #825 — re-exported from `plugins/grantGap.ts`, which owns the manifest reads
 *  so the install job and this panel cannot disagree about what was declared. */
export { declaredKernelCapabilitiesOf, declaredPublicPathsOf, declaredSqlOf };

/**
 * Read everything the consent surface shows, from the manifest, the two grant
 * tables and the installed registry.
 *
 * Never throws: the stores already fail closed on read (a lookup that cannot be
 * satisfied answers "no grant"), and a view that 500s would hide the `errored`
 * state it exists to explain.
 */
export async function buildGrantsView(
  deps: GrantRouteDeps,
  id: string,
): Promise<GrantsView> {
  const entry = deps.installedRegistry.get(id);
  const optionalRequires =
    deps.catalog?.get(id)?.plugin.optional_requires ?? [];
  // idaria-admin#51 — read BEFORE the grants the view shows: a change landing
  // between the two reads then makes the view's revision stale (409 on save),
  // never a fresh revision on top of old grants.
  const revision = await readGrantsRevision(deps, id);

  // #825 — the manifest reads, the store reads and the missing-grant rule all
  // come from `readGrantGap`, which the install job's `activation_state` calls
  // too. One derivation, so the panel and the job cannot answer differently.
  const {
    declaredSql,
    declaredPaths,
    grantedPaths,
    sqlLedger,
    sqlEffective,
    declaredKernelCapabilities,
    grantedKernelCapabilities,
    missing,
  } = await readGrantGap(deps, id);
  const orphanedKernelCapabilities = [...grantedKernelCapabilities].filter(
    (capability) => !declaredKernelCapabilities.includes(capability),
  );
  const named = new Set([...declaredKernelCapabilities, ...orphanedKernelCapabilities]);

  const networkHosts = namedHostsOf(deps, id);
  const accessScopes = await readAccessScopeConsent(deps, id);
  let mcpTools: readonly McpToolGrantSnapshot[] = [];
  try {
    mcpTools = await readMcpToolSnapshot(deps.mcpToolGrantStore, id);
  } catch {
    // Never throws (see above): an unreadable store shows no MCP grant.
  }

  return {
    id,
    declared: {
      sql: declaredSql,
      public_paths: [...declaredPaths],
      optional_requires: [...optionalRequires],
      network_hosts: networkHosts,
      kernel_capabilities: [...declaredKernelCapabilities],
      access_scopes: accessScopes.declared,
      mcp_dependencies: deps.catalog?.get(id)?.plugin.mcp_dependencies ?? [],
    },
    granted: {
      sql: sqlEffective,
      sql_ledger: sqlLedger,
      public_paths: declaredPaths.filter((path) => grantedPaths.has(path)),
      tls_trust: tlsTrustViewOf(deps, id, networkHosts),
      kernel_capabilities: declaredKernelCapabilities.filter((capability) =>
        grantedKernelCapabilities.has(capability),
      ),
      access_scopes: accessScopes.granted,
      mcp_tools: mcpTools,
    },
    state: entry?.status ?? 'inactive',
    ...(deps.restartPending?.(id) === true ? { restart_pending: true } : {}),
    ...(deps.mcpToolGrantStore?.policyPending?.(id) === true ? { mcp_policy_pending: true } : {}),
    missing: [...missing],
    orphaned_public_paths: [...grantedPaths].filter(
      (path) => !declaredPaths.includes(path),
    ),
    orphaned_kernel_capabilities: orphanedKernelCapabilities,
    orphaned_access_scopes: accessScopes.orphaned,
    ...(accessScopes.unreadable ? { access_scopes_unreadable: true } : {}),
    ...(accessScopes.unavailable ? { access_scopes_unavailable: true } : {}),
    kernel_capability_details: kernelCapabilityEntries().filter((entry) => named.has(entry.id)),
    direct_messages: await directMessagesViewOf(deps, id),
    last_activation_error: entry?.last_activation_error ?? null,
    last_activation_error_at: entry?.last_activation_error_at ?? null,
    last_activation_error_code: activationResultOf(entry)?.error_code ?? null,
    revision,
  };
}

/** The revision of the consent on record, `null` when it cannot be read. */
async function readGrantsRevision(deps: GrantRouteDeps, id: string): Promise<string | null> {
  try {
    return grantsRevision(await readGrantSnapshot(deps, id));
  } catch {
    return null;
  }
}

/**
 * Everything that must hold before a single row is written.
 *
 * Split out from {@link applyGrants} so the refusals are one readable list
 * rather than a trail of early returns among the writes, and so a test can
 * assert a refusal without a database.
 */
function checkGrantRequest(
  deps: GrantRouteDeps,
  id: string,
  request: GrantRequest,
): GrantError | null {
  if (!deps.installedRegistry.has(id)) {
    return {
      status: 404,
      code: 'runtime.not_installed',
      message: `agent '${id}' is not installed`,
    };
  }

  if (request.sql !== undefined) {
    const declaredSql = declaredSqlOf(deps, id);
    // CONSENT MAY NEVER EXCEED THE DECLARATION. Without this the consent route
    // would itself be a way to hand any installed plugin the administrator's
    // database — a bigger hole than the one C7 closed.
    if (request.sql && declaredSql === null) {
      return {
        status: 400,
        code: 'runtime.sql_not_declared',
        message:
          `agent '${id}' does not declare permissions.sql — there is no ledger ` +
          'to grant, and consent cannot exceed the declaration',
      };
    }
    if (!deps.sqlGrantStore || deps.sqlGrantStore.available === false) {
      return {
        status: 503,
        code: 'runtime.sql_grants_unavailable',
        message: 'SQL grants require a database — none is configured',
      };
    }
  }

  if (request.publicPaths !== undefined) {
    if (!deps.publicPathGrantStore || deps.publicPathGrantStore.available === false) {
      return {
        status: 503,
        code: 'runtime.public_paths_unavailable',
        message: 'public-path grants require a database — none is configured',
      };
    }
    const declared = declaredPublicPathsOf(deps, id);
    const undeclared = request.publicPaths.filter(
      (path) => !declared.includes(path),
    );
    if (undeclared.length > 0) {
      return {
        status: 400,
        code: 'runtime.public_path_not_declared',
        message:
          `agent '${id}' does not declare ${undeclared.join(', ')} in ` +
          'permissions.public_paths — consent cannot exceed the declaration',
      };
    }
    // Re-run the syntactic gate at consent time too. The catalog entry could
    // have been produced by an older core, and this is the last point before a
    // prefix becomes unauthenticated.
    for (const path of request.publicPaths) {
      const check = validateDeclaredPublicPath(path, {
        corePublicPaths: publicPaths(),
        ownRoutePrefixes: declared,
      });
      if (!check.ok) {
        return {
          status: 400,
          code: 'runtime.invalid_public_path',
          message: `'${check.path}' ${check.reason}`,
        };
      }
    }
  }

  if (request.tlsTrust !== undefined) {
    const refusal = checkTlsTrustRequest(deps, id, request.tlsTrust);
    if (refusal) return refusal;
  }
  if (request.kernelCapabilities !== undefined) {
    if (!deps.kernelCapabilityGrantStore) {
      return {
        status: 503,
        code: 'runtime.kernel_capabilities_unavailable',
        message: 'kernel-capability grants require a database — none is configured',
      };
    }
    // CONSENT MAY NEVER EXCEED THE DECLARATION (ADR-0407). The declaration
    // was validated by the loader, so a declared id is a grantable one.
    const declared = declaredKernelCapabilitiesOf(deps, id);
    const undeclared = request.kernelCapabilities.filter(
      (capability) => !declared.includes(capability),
    );
    if (undeclared.length > 0) {
      return {
        status: 400,
        code: 'runtime.kernel_capability_not_declared',
        message:
          `agent '${id}' does not declare ${undeclared.join(', ')} in ` +
          'permissions.kernel_capabilities — consent cannot exceed the declaration',
      };
    }
  }
  if (request.accessScopes !== undefined) {
    const refusal = checkAccessScopeRequest(deps, id, request.accessScopes);
    if (refusal) return refusal;
  }
  if (request.directMessages !== undefined) {
    const refusal = checkDirectMessagesRequest(deps, id, request.directMessages);
    if (refusal) return refusal;
  }

  return null;
}

/**
 * Write the requested consent rows inside one step (ADR 0482, AUT-114).
 *
 * Every Postgres row of the change — public paths, kernel capabilities, MCP
 * tool lists, the direct-message policy, access-scope bindings and the SQL
 * grant — is written on `tx`, so they commit together with the audit rows or
 * not at all. Nothing here touches the in-memory routing registry: the caller
 * applies the committed set to it after the commit. A rolled-back step leaves
 * the registry as it was, which is what the table then still says.
 *
 * Revocations still go before grants within each grant kind, so a write path
 * without a transaction (no database: the null stores) narrows first.
 *
 * TLS trust is not written here: it lives in the installed-registry file,
 * outside the transaction (see {@link commitGrantsExclusively}).
 */
export async function applyGrants(
  deps: GrantRouteDeps,
  id: string,
  request: GrantRequest,
  actor: string,
  tx?: Transaction,
): Promise<void> {
  if (request.publicPaths !== undefined) {
    const next = new Set(request.publicPaths);
    const current =
      (await deps.publicPathGrantStore?.listForPlugin(id, tx)) ??
      new Set<string>();
    for (const path of current) {
      if (!next.has(path)) await deps.publicPathGrantStore?.revoke(id, path, tx);
    }
    for (const path of next) {
      if (!current.has(path)) await deps.publicPathGrantStore?.grant(id, path, actor, tx);
    }
  }

  if (request.kernelCapabilities !== undefined && deps.kernelCapabilityGrantStore) {
    // Revocations first, grants last: a half-applied change narrows. The
    // revoke is one statement that throws on failure — a read that failed
    // closed must never turn a revoke into a silent no-op. Only capabilities
    // not on record are written, so a re-sent set keeps who granted them.
    const store = deps.kernelCapabilityGrantStore;
    await store.revokeAllExcept(id, request.kernelCapabilities, tx);
    const current = await store.listForPlugin(id, tx);
    for (const capability of request.kernelCapabilities) {
      if (!current.has(capability)) await store.grant(id, capability, actor, tx);
    }
  }
  if (request.mcpTools !== undefined && deps.mcpToolGrantStore) {
    // ADR-0418 — checked by `checkMcpToolRequest` before this runs.
    await applyMcpToolRequest(deps.mcpToolGrantStore, id, request.mcpTools, actor, tx);
  }

  if (request.directMessages !== undefined) {
    await writeDirectMessages(deps, id, request.directMessages, actor, tx);
  }

  if (request.accessScopes !== undefined && deps.accessScopeGrantStore) {
    await applyAccessScopeBindings(deps.accessScopeGrantStore, id, request.accessScopes, actor, tx);
  }

  if (request.sql === false) {
    await deps.sqlGrantStore?.revoke(id, tx);
  } else if (request.sql === true) {
    const declaredSql = declaredSqlOf(deps, id);
    // `checkGrantRequest` already refused a `true` with no declaration; this is
    // the type-level restatement, not a second gate.
    if (declaredSql) {
      await deps.sqlGrantStore?.grant(id, declaredSql.ledger, actor, tx);
    }
  }
}

/** Put the routing registry back in step with the consent table after a failed
 *  write. The registry decides whether a URL skips authentication, so it must
 *  never be left describing consent the table no longer records. When the
 *  re-read itself fails there is no trustworthy answer, and the only safe
 *  assumption is that nothing is consented. */
export async function resyncPublicPathGrants(
  deps: Pick<GrantRouteDeps, 'publicPathGrantStore' | 'publicPathGrants'>,
  pluginId: string,
): Promise<void> {
  const registry = deps.publicPathGrants;
  if (!registry) return;
  try {
    const truth =
      (await deps.publicPathGrantStore?.listForPlugin(pluginId)) ??
      new Set<string>();
    registry.setGranted(pluginId, new Set(truth));
  } catch (err) {
    registry.setGranted(pluginId, new Set<string>());
    console.warn(
      `[public-paths] could not re-read consent for '${pluginId}' after a failed update — closing every granted prefix:`,
      err instanceof Error ? err.message : String(err),
    );
  }
}

/** What one plugin has been granted, as `plugin.grants_change` records it. */
export interface GrantSnapshot {
  readonly public_paths: readonly string[];
  /** `adopted_existing_data` only in the audit row of a grant that adopted
   *  an earlier installation's data (#2574, D4). */
  readonly sql: { readonly ledger: string; readonly adopted_existing_data?: true } | null;
  /** ADR-0395 — hosts with administrator-set TLS trust and the SHA-256
   *  fingerprints of their certificates. Present only when there are any, so
   *  rows of plugins without TLS trust read as they always did. */
  readonly tls_trust?: readonly TlsTrustSnapshotEntry[];
  /** ADR-0407 — kernel capabilities granted without an agent. Present only
   *  when there are any, like `tls_trust`. */
  readonly kernel_capabilities?: readonly string[];
  /** ADR 0424 — access-scope bindings on record, scope id → principals.
   *  Present only when there are any, like `tls_trust`. */
  readonly access_scopes?: Readonly<Record<string, readonly string[]>>;
  /** ADR-0420 — the direct-message policy on record. Present only when there
   *  is one, like `tls_trust`. */
  readonly direct_messages?: DirectMessagePolicyView | 'unreadable';
  /** ADR-0418 — MCP grants with a tool list. Present only when there are any. */
  readonly mcp_tools?: readonly McpToolGrantSnapshot[];
}

export async function readGrantSnapshot(
  deps: Pick<GrantRouteDeps, 'publicPathGrantStore' | 'sqlGrantStore'> &
    Partial<
      Pick<
        GrantRouteDeps,
        'installedRegistry' | 'kernelCapabilityGrantStore' | 'directMessageGrantStore' | 'mcpToolGrantStore' | 'accessScopeGrantStore'
      >
    >,
  pluginId: string,
  tx?: Transaction,
): Promise<GrantSnapshot> {
  const paths = (await deps.publicPathGrantStore?.listForPlugin(pluginId, tx)) ?? new Set<string>();
  const sql = await deps.sqlGrantStore?.get(pluginId, tx);
  const tlsTrust = tlsTrustSnapshotOf(deps.installedRegistry?.get(pluginId));
  const capabilities =
    (await deps.kernelCapabilityGrantStore?.listForPlugin(pluginId, tx)) ?? new Set<string>();
  // Throws when unreadable: a snapshot without its bindings would give a
  // revision that matches a different consent.
  const bindings = bindingsByScope((await deps.accessScopeGrantStore?.listForPlugin(pluginId, tx)) ?? []);
  const directMessages = await directMessagesSnapshotOf(deps, pluginId, tx);
  const mcpTools = await readMcpToolSnapshot(deps.mcpToolGrantStore, pluginId, tx);
  return {
    public_paths: [...paths].sort(),
    sql: sql ? { ledger: sql.ledger } : null,
    ...(capabilities.size > 0 ? { kernel_capabilities: [...capabilities].sort() } : {}),
    ...(mcpTools.length > 0 ? { mcp_tools: mcpTools } : {}),
    ...(tlsTrust.length > 0 ? { tls_trust: tlsTrust } : {}),
    ...(Object.keys(bindings).length > 0 ? { access_scopes: bindings } : {}),
    ...(directMessages !== undefined ? { direct_messages: directMessages } : {}),
  };
}

/**
 * #1347 — one audit row and one log line per consent change that changed
 * something. Re-reads the stores rather than trusting the request, so the
 * row says what is on record, not what was asked for.
 *
 * ADR 0482 — runs inside the consent step: the re-read sees the step's own
 * writes, and the row commits with them. A failed re-read or audit write
 * throws and rolls the whole change back; nothing changes without its record.
 * The log line is written only once the step committed.
 */
async function auditGrantChange(
  deps: GrantRouteDeps,
  req: Request,
  pluginId: string,
  before: GrantSnapshot | undefined,
  adoptedExistingData: boolean,
  tx: Transaction | undefined,
): Promise<void> {
  const log = deps.log ?? ((m: string) => console.log(m));
  const read = await readGrantSnapshot(deps, pluginId, tx);
  const after: GrantSnapshot =
    adoptedExistingData && read.sql ? { ...read, sql: { ...read.sql, adopted_existing_data: true } } : read;
  const prior: GrantSnapshot = before ?? { public_paths: [], sql: null };
  const opened = after.public_paths.filter((p) => !prior.public_paths.includes(p));
  const closed = prior.public_paths.filter((p) => !after.public_paths.includes(p));
  const sqlChanged = prior.sql?.ledger !== after.sql?.ledger;
  const { set: trustSet, removed: trustRemoved } = tlsTrustChanges(prior.tls_trust, after.tls_trust);
  const capsBefore = prior.kernel_capabilities ?? [];
  const capsAfter = after.kernel_capabilities ?? [];
  const capsGranted = capsAfter.filter((c) => !capsBefore.includes(c));
  const capsRevoked = capsBefore.filter((c) => !capsAfter.includes(c));
  const capsChanged = capsGranted.length > 0 || capsRevoked.length > 0;
  const directMessageChanges = directMessagesChanges(prior.direct_messages, after.direct_messages);
  const mcpChanges = mcpToolChanges(prior.mcp_tools ?? [], after.mcp_tools ?? []);
  // Unknown prior state: record every request, since "no change" cannot be shown.
  if (
    before !== undefined &&
    opened.length === 0 &&
    closed.length === 0 &&
    !sqlChanged &&
    trustSet.length === 0 &&
    trustRemoved.length === 0 &&
    !capsChanged &&
    directMessageChanges.length === 0 &&
    mcpChanges.length === 0
  ) {
    return;
  }

  const actor = auditActorFromRequest(req);
  const changes = [
    ...(opened.length > 0 ? [`opened public paths ${JSON.stringify(opened)}`] : []),
    ...(closed.length > 0 ? [`closed public paths ${JSON.stringify(closed)}`] : []),
    ...(sqlChanged
      ? [
          after.sql
            ? `granted SQL ledger ${JSON.stringify(after.sql.ledger)}${after.sql.adopted_existing_data ? ' (adopting existing data)' : ''}`
            : `revoked SQL ledger ${JSON.stringify(prior.sql?.ledger)}`,
        ]
      : []),
    ...(trustSet.length > 0 ? [`set TLS trust for ${JSON.stringify(trustSet)}`] : []),
    ...(trustRemoved.length > 0 ? [`removed TLS trust for ${JSON.stringify(trustRemoved)}`] : []),
    ...(capsGranted.length > 0 ? [`granted kernel capabilities ${JSON.stringify(capsGranted)}`] : []),
    ...(capsRevoked.length > 0 ? [`revoked kernel capabilities ${JSON.stringify(capsRevoked)}`] : []),
    ...directMessageChanges,
    ...mcpChanges,
  ];
  const line = `[grants] ${actor.email ?? 'unknown actor'} changed consent for ${JSON.stringify(pluginId)}: ${changes.join('; ')}`;
  if (tx) tx.afterCommit(() => log(line));
  else log(line);
  await deps.audit?.record(
    {
      actor,
      action: 'plugin.grants_change',
      target: `plugin:${pluginId}`,
      before: before ?? 'unknown',
      after,
    },
    tx,
  );
}

/** Whether a request speaks to access-scope bindings and nothing else. */
function onlyAccessScopes(request: GrantRequest): boolean {
  return (
    request.accessScopes !== undefined &&
    request.sql === undefined &&
    request.publicPaths === undefined &&
    request.tlsTrust === undefined &&
    request.kernelCapabilities === undefined
  );
}

/** `:id` or an error. Shared by every handler in this module. */
function idOf(req: Request): string | undefined {
  const raw = req.params['id'];
  return typeof raw === 'string' && raw.length > 0 ? raw : undefined;
}

/**
 * Parse `{ sql?, public_paths? }`.
 *
 * A body that speaks to NO grant is refused rather than treated as a no-op: it
 * is far more likely to be a client sending the wrong key name than an administrator
 * asking for nothing, and answering 200 to a typo'd consent request is how a
 * grant silently never happens.
 */
export function parseGrantBody(raw: unknown): GrantRequest | GrantError {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return {
      status: 400,
      code: 'runtime.invalid_grants',
      message:
        'body must be an object with `sql`, `public_paths`, `tls_trust`, `kernel_capabilities`, ' +
        '`direct_messages`, `mcp_tools` and/or `access_scopes`',
    };
  }
  const body = raw as {
    sql?: unknown;
    public_paths?: unknown;
    tls_trust?: unknown;
    kernel_capabilities?: unknown;
    access_scopes?: unknown;
    direct_messages?: unknown;
    mcp_tools?: unknown;
    expected_revision?: unknown;
    adopt_existing_data?: unknown;
  };
  const request: {
    sql?: boolean;
    publicPaths?: string[];
    tlsTrust?: TlsTrustRequestEntry[];
    kernelCapabilities?: string[];
    accessScopes?: AccessScopeBindingRequest;
    directMessages?: DirectMessagesRequest;
    mcpTools?: readonly McpToolGrantRequest[];
    expectedRevision?: string;
    adoptExistingData?: boolean;
  } = {};

  if (body.adopt_existing_data !== undefined) {
    if (typeof body.adopt_existing_data !== 'boolean') {
      return {
        status: 400,
        code: 'runtime.invalid_grants',
        message: 'body.adopt_existing_data must be a boolean',
      };
    }
    request.adoptExistingData = body.adopt_existing_data;
  }

  if (body.expected_revision !== undefined) {
    const expected = body.expected_revision;
    if (typeof expected !== 'string' || expected.length === 0 || expected.length > MAX_REVISION_LENGTH) {
      return {
        status: 400,
        code: 'runtime.invalid_grants',
        message: 'body.expected_revision must be the `revision` of the grants view',
      };
    }
    request.expectedRevision = expected;
  }

  if (body.sql !== undefined) {
    if (typeof body.sql !== 'boolean') {
      return {
        status: 400,
        code: 'runtime.invalid_grants',
        message: 'body.sql must be a boolean',
      };
    }
    request.sql = body.sql;
  }
  if (body.public_paths !== undefined) {
    if (
      !Array.isArray(body.public_paths) ||
      body.public_paths.some((p) => typeof p !== 'string')
    ) {
      return {
        status: 400,
        code: 'runtime.invalid_public_paths',
        message: 'body.public_paths must be an array of strings',
      };
    }
    request.publicPaths = [...new Set(body.public_paths as string[])];
  }
  if (body.tls_trust !== undefined) {
    const parsed = parseTlsTrustBody(body.tls_trust);
    if ('code' in parsed) return parsed;
    request.tlsTrust = parsed.entries;
  }
  if (body.kernel_capabilities !== undefined) {
    if (
      !Array.isArray(body.kernel_capabilities) ||
      body.kernel_capabilities.some((c) => typeof c !== 'string')
    ) {
      return {
        status: 400,
        code: 'runtime.invalid_grants',
        message: 'body.kernel_capabilities must be an array of capability ids',
      };
    }
    request.kernelCapabilities = [...new Set(body.kernel_capabilities as string[])];
  }
  if (body.access_scopes !== undefined) {
    const parsed = parseAccessScopesBody(body.access_scopes);
    if ('code' in parsed) return parsed;
    request.accessScopes = parsed;
  }
  if (body.direct_messages !== undefined) {
    const parsed = parseDirectMessagesBody(body.direct_messages);
    if ('code' in parsed) return parsed;
    request.directMessages = parsed.value;
  }
  if (body.mcp_tools !== undefined) {
    const parsed = parseMcpToolsBody(body.mcp_tools);
    if ('code' in parsed) return parsed;
    request.mcpTools = parsed;
  }
  if (
    request.sql === undefined &&
    request.publicPaths === undefined &&
    request.tlsTrust === undefined &&
    request.kernelCapabilities === undefined &&
    request.accessScopes === undefined &&
    request.directMessages === undefined &&
    request.mcpTools === undefined
  ) {
    return {
      status: 400,
      code: 'runtime.invalid_grants',
      message:
        'body must set at least one of `sql`, `public_paths`, `tls_trust`, `kernel_capabilities`, ' +
        '`direct_messages`, `mcp_tools` or `access_scopes` — a request ' +
        'that grants and revokes nothing is more likely a mistyped key than ' +
        'an intent',
    };
  }
  return request;
}

function isGrantError(value: GrantRequest | GrantError): value is GrantError {
  return 'code' in value;
}

/**
 * Plugin ids with a consent change in flight.
 *
 * ONE CONSENT CHANGE PER PLUGIN AT A TIME, and a second one is REFUSED rather
 * than queued.
 *
 * {@link applyGrants} is one transaction (ADR 0482), but the change around it
 * is a read-modify-write across the stores, the TLS trust file and the
 * in-memory routing registry. Two overlapping PUTs for the
 * same plugin can interleave so that one request's `revoke` deletes a row while
 * the other's `setGranted` puts that same prefix back into the registry — which
 * is the exact state the write-order comment above exists to prevent: a prefix
 * answering WITHOUT A SESSION whose consent row is gone. The re-activation that
 * follows re-reads the table and converges, so the window is short; on a surface
 * whose entire job is to decide what answers unauthenticated, short is not the
 * same as closed.
 *
 * Refusing beats queueing. A queue makes every waiting request inherit the
 * duration of a re-activation that has no timeout, and it answers 200 to an
 * administrator whose form was already overwritten by the other tab. 409 tells them
 * what actually happened, and the panel re-reads the state either way.
 */
const consentInFlight = new Set<string>();

/** Whether a consent change of the plugin is being applied right now. */
export function isConsentInFlight(id: string): boolean {
  return consentInFlight.has(id);
}

/**
 * Run the write, the re-activation and the read-back that every consent path
 * shares. Returns the resulting view, or answers the response itself on error.
 */
export async function commitGrants(
  deps: GrantRouteDeps,
  id: string,
  request: GrantRequest,
  req: Request,
  res: Response,
): Promise<GrantsView | null> {
  // Whoever is consenting. Never read from the body — see the module header.
  const admin = signedInEmail(req);
  if (consentInFlight.has(id)) {
    res.status(409).json({
      code: 'runtime.grants_in_flight',
      message:
        `another consent change for '${id}' is still being applied — ` +
        'wait for it to finish, re-read the current grants, and try again',
    });
    return null;
  }
  if (deps.uninstalling?.(id)) {
    res.status(409).json({
      code: 'runtime.uninstalling',
      message: `'${id}' is being uninstalled — its consent cannot be changed`,
    });
    return null;
  }
  consentInFlight.add(id);
  try {
    return await commitGrantsExclusively(deps, id, request, admin, req, res);
  } finally {
    consentInFlight.delete(id);
  }
}

/** The body of {@link commitGrants}, with the per-plugin exclusion already
 *  held. Split out so the `finally` that releases it cannot be skipped by one
 *  of the many early returns below. */
async function commitGrantsExclusively(
  deps: GrantRouteDeps,
  id: string,
  request: GrantRequest,
  admin: string,
  req: Request,
  res: Response,
): Promise<GrantsView | null> {
  const refusal =
    checkGrantRequest(deps, id, request) ??
    (request.directMessages !== undefined ? await checkDirectMessagesPeople(deps, request.directMessages) : null);
  if (refusal) {
    res.status(refusal.status).json({
      code: refusal.code,
      message: refusal.message,
    });
    return null;
  }
  if (request.mcpTools !== undefined) {
    // ADR-0418 — needs the server registry, hence after the sync checks.
    const plugin = deps.catalog?.get(id)?.plugin;
    const mcpRefusal = await checkMcpToolRequest(
      deps.mcpToolGrantStore,
      id,
      plugin?.permissions_summary.mcp === true,
      plugin?.mcp_dependencies ?? [],
      request.mcpTools,
    );
    if (mcpRefusal) {
      res.status(mcpRefusal.status).json({ code: mcpRefusal.code, message: mcpRefusal.message });
      return null;
    }
  }

  // The audit's "before" must never stand between an administrator and a consent
  // change — closing a public path during an incident included. A failed read
  // is logged and the row says the prior state is unknown.
  let before: GrantSnapshot | undefined;
  try {
    before = await readGrantSnapshot(deps, id);
  } catch (err) {
    console.error(
      `[grants] could not read the current consent for ${JSON.stringify(id)} before a change — its audit row will not have a before state:`,
      err instanceof Error ? err.message : err,
    );
  }
  if (!assertRevisionCurrent(request, before, res)) return null;
  const existing = await checkExistingSqlData(deps, id, request, before, res);
  if (existing === null) return null;

  // ADR-0395 — TLS trust lives in the installed-registry file, which no
  // transaction covers. It is written before the step, so the audit row's
  // re-read sees it, and put back when the step fails: a failed change leaves
  // no trust the audit trail does not record. Until the step has committed,
  // activations keep the trust from before the write: a plugin never runs
  // with trust whose consent may still roll back.
  const priorEntry = deps.installedRegistry.get(id);
  let releaseTlsTrust = (): void => undefined;
  if (request.tlsTrust !== undefined) {
    releaseTlsTrust = holdTlsTrust(deps.installedRegistry, id);
    try {
      await writeTlsTrust(deps, id, request.tlsTrust, admin);
    } catch (err) {
      // The registry holds the entry in memory before the file write that
      // failed: without this the trust would stand, unrecorded, and an
      // identical retry would see no change to audit.
      await restoreTlsTrust(deps, id, priorEntry);
      releaseTlsTrust();
      answerInternalError(res, { code: 'runtime.update_failed', text: CHANGE_FAILED_TEXT }, err, `runtime-grants ${JSON.stringify(id)}`);
      return null;
    }
  }

  // ADR 0482 — every consent row and its audit rows commit together, or none
  // of them: an error means nothing changed, and a retry starts from the old
  // consent.
  let stepWritesDone = false;
  try {
    await runStep(deps.transaction, async (tx) => {
      await applyGrants(deps, id, request, admin, tx);
      await auditGrantChange(deps, req, id, before, existing.adopted, tx);
      await auditBindingChange(deps, req, id, before === undefined ? undefined : (before.access_scopes ?? {}), tx);
      stepWritesDone = true;
    });
  } catch (err) {
    // A commit whose outcome is unknown may have revoked something, or still
    // do so, while the registries in memory answer with the consent before it.
    // Both close here, ahead of every await: a read below that stalls must not
    // keep a revoked path or tool in use. The store holds the plugin's tool
    // lists closed until the transaction has ended and a refresh has read the
    // table.
    const unknownCommit = err instanceof CommitOutcomeUnknownError ? err : undefined;
    const policyReconciled =
      unknownCommit && request.mcpTools !== undefined
        ? deps.mcpToolGrantStore?.reconcilePolicy?.(id, unknownCommit.hasEnded)
        : undefined;
    const pathsClosed = unknownCommit !== undefined && request.publicPaths !== undefined;
    if (pathsClosed) deps.publicPathGrants?.setGranted(id, new Set<string>());
    if (request.tlsTrust !== undefined) await restoreTlsTrust(deps, id, priorEntry);
    releaseTlsTrust();
    // A transaction that failed before its COMMIT, or whose COMMIT answered
    // with a rollback, wrote nothing, and the routing registry was not touched
    // before the commit: it stays as it is. Re-reading the table here could
    // only lose prefixes, since a failed re-read closes all of them. The
    // re-read is for writes that may stand: a path without a transaction (no
    // database), and a COMMIT whose outcome is unknown. While that commit may
    // still arrive, the table proves nothing, and the paths stay closed until
    // the next consent change or the next start reads it.
    const rolledBack =
      deps.transaction !== undefined && (!stepWritesDone || err instanceof TransactionAbortedError);
    const mayStillCommit = pathsClosed && !(await unknownCommit.hasEnded());
    if (!rolledBack && !mayStillCommit) await resyncPublicPathGrants(deps, id);
    await policyReconciled;
    if (err instanceof LedgerAlreadyOwnedError) {
      res.status(409).json({
        code: 'runtime.ledger_already_owned',
        message: err.message,
      });
      return null;
    }
    answerInternalError(res, { code: 'runtime.update_failed', text: CHANGE_FAILED_TEXT }, err, `runtime-grants ${JSON.stringify(id)}`);
    return null;
  }

  // Committed: the re-activation below builds the HTTP client with the new trust.
  releaseTlsTrust();
  // The routing registry decides whether a URL skips authentication; it
  // follows the committed consent, never a consent that may still roll back.
  if (request.publicPaths !== undefined) {
    deps.publicPathGrants?.setGranted(id, new Set(request.publicPaths));
  }
  // The call guard answers from the refreshed tool list: the answer and the
  // re-activation wait for it. A refresh that failed does not undo the
  // committed change: the store closes the plugin's tool lists and retries,
  // and the view says so (`mcp_policy_pending`).
  if (request.mcpTools !== undefined) await deps.mcpToolGrantStore?.policyRefreshed?.();
  await tearDownRevokedPluginSandbox(deps, id, request);

  // ADR 0424 — bindings are read per check; nothing the running plugin was
  // activated with depends on them, so a change of bindings alone takes effect
  // without a re-activation.
  if (onlyAccessScopes(request)) return buildGrantsView(deps, id);

  // TAKE EFFECT NOW, NOT AT NEXT BOOT.
  //
  // `ctx.services.get` is synchronous, so the SQL grant is read ONCE, before
  // the plugin's context is built — a row written afterwards reaches a context
  // that has already decided. Re-activating is what closes that gap, and it is
  // the difference between a consent surface and a form that tells the admin
  // to restart the kernel. Public-path consent applies live via the
  // registry, but the plugin is re-activated for both so one action has one
  // outcome.
  //
  // A failed re-activation is NOT an error response: the grant was written and
  // asking again would not help. It is reported as the resulting `state`, which
  // `InstallService.reactivate` has by then recorded truthfully (#799).
  if (deps.onGrantsWritten) {
    try {
      await deps.onGrantsWritten(id);
    } catch (err) {
      console.error(
        `[grants] refreshing grant views after a consent change failed for '${id}':`,
        err instanceof Error ? err.message : err,
      );
    }
  }
  if (deps.reactivate) {
    try {
      await deps.reactivate(id);
    } catch (err) {
      console.error(
        `[grants] re-activation after a consent change failed for '${id}':`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  if (deps.onGrantsChanged) {
    try {
      await deps.onGrantsChanged(id);
    } catch (err) {
      console.error(
        `[grants] follow-up after a consent change failed for '${id}':`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  return buildGrantsView(deps, id);
}

/**
 * idaria-admin#51 — a change made on a stale view is refused, so it cannot put
 * back what was revoked since. Answers the response itself and returns false.
 * A change that names no revision passes.
 */
function assertRevisionCurrent(
  request: GrantRequest,
  before: GrantSnapshot | undefined,
  res: Response,
): boolean {
  if (request.expectedRevision === undefined) return true;
  if (before === undefined) {
    res.status(503).json({
      code: 'runtime.grants_unreadable',
      message: 'the current consent could not be read, so the change could not be checked against it — try again',
    });
    return false;
  }
  const current = grantsRevision(before);
  if (current === request.expectedRevision) return true;
  // The ADR-0216/0277 conflict shape, with this router's `{ code, message }`.
  res.status(409).json({
    code: 'runtime.grants_revision_conflict',
    message: 'the grants changed since this view was loaded — reload them and make the change again',
    expected_revision: request.expectedRevision,
    current_revision: current,
  });
  return false;
}

/** ADR-0418 — audit lines for MCP tool-list changes between two snapshots. */
function mcpToolChanges(
  before: readonly McpToolGrantSnapshot[],
  after: readonly McpToolGrantSnapshot[],
): string[] {
  const out: string[] = [];
  const servers = new Set([...before, ...after].map((g) => g.server_id));
  for (const server of [...servers].sort()) {
    const was = before.find((g) => g.server_id === server)?.tools ?? [];
    const now = after.find((g) => g.server_id === server)?.tools ?? [];
    const granted = now.filter((t) => !was.includes(t));
    const revoked = was.filter((t) => !now.includes(t));
    if (granted.length > 0) out.push(`granted MCP tools ${JSON.stringify(granted)} on server ${server}`);
    if (revoked.length > 0) out.push(`revoked MCP tools ${JSON.stringify(revoked)} on server ${server}`);
  }
  return out;
}

const SANDBOX_GRANT_ID = kernelCapabilityGrantId('sandbox');

/**
 * #2522 — a written change that leaves `kernel:sandbox` ungranted removes the
 * plugin's own sandbox. Not conditioned on the prior state: the grant read
 * fails closed to "none", so a revoke during a read hiccup would otherwise
 * leave the container; a plugin without one costs one registry read.
 */
async function tearDownRevokedPluginSandbox(
  deps: GrantRouteDeps,
  id: string,
  request: GrantRequest,
): Promise<void> {
  if (!deps.tearDownPluginSandbox || request.kernelCapabilities === undefined) return;
  if (request.kernelCapabilities.includes(SANDBOX_GRANT_ID)) return;
  await deps.tearDownPluginSandbox(id, 'revoke');
}

/**
 * Mount `GET|PUT /installed/:id/grants` on the runtime router.
 *
 * Same posture as every other endpoint in this tree: the router is mounted
 * behind `requireAuth`, so a caller here already holds an administrator session, and
 * `commitGrants` reads the consenting identity from it.
 */
export function registerGrantRoutes(router: Router, deps: GrantRouteDeps): void {
  router.get('/installed/:id/grants', async (req: Request, res: Response) => {
    const id = idOf(req);
    if (!id) {
      res
        .status(400)
        .json({ code: 'runtime.invalid_id', message: 'missing id' });
      return;
    }
    if (!deps.installedRegistry.has(id)) {
      res.status(404).json({
        code: 'runtime.not_installed',
        message: `agent '${id}' is not installed`,
      });
      return;
    }
    res.json(await buildGrantsView(deps, id));
  });

  router.put('/installed/:id/grants', async (req: Request, res: Response) => {
    const id = idOf(req);
    if (!id) {
      res
        .status(400)
        .json({ code: 'runtime.invalid_id', message: 'missing id' });
      return;
    }
    const parsed = parseGrantBody(req.body);
    if (isGrantError(parsed)) {
      res.status(parsed.status).json({
        code: parsed.code,
        message: parsed.message,
      });
      return;
    }
    const view = await commitGrants(deps, id, parsed, req, res);
    if (view) res.json(view);
  });
}
