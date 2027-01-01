import path from 'node:path';
import { promises as fs } from 'node:fs';
import { readConductorOnlyDeclarations } from '@idaria/plugin-api';

import {
  assertConductorOnlyAccepted,
  recordConductorOnlyAccepted,
  UpdateConfirmationRequiredError,
} from './conductorOnlyAcceptance.js';

import { createPluginContext } from '../platform/pluginContext.js';
import { MIGRATION_TIMEOUT_MS, readSqlGrant, runDeclaredSqlBoot, withTimeout } from './pluginSqlBoot.js';
import { knownPluginIds, recordPersonDataDeclarations } from '../platform/pluginPersonData.js';
import type { PersonDataDeclarationStore } from '../platform/personDataDeclarationStore.js';
import { canvasOutputToolIds } from '../platform/canvasOutputRegistry.js';
import {
  deterministicActionOutputSchemas,
  deterministicActionToolIds,
} from '../platform/deterministicActionRegistry.js';
import { eventEmitIds } from '../platform/eventCatalogRegistry.js';
import type { PluginRouteRegistry } from '../platform/pluginRouteRegistry.js';
import { claimDeclaredPublicPaths } from '../platform/publicPathClaim.js';
import { PublicPathClaimError } from '../platform/publicPathGrants.js';
import type { PublicPathGrantRegistry } from '../platform/publicPathGrants.js';
import type { PublicPathGrantStore } from '../platform/publicPathGrantStore.js';
import type { NotificationRouter } from '../platform/notificationRouter.js';
import type { PluginStatusRegistry } from '../platform/pluginStatusRegistry.js';
import type { UiRouteCatalog } from '../platform/uiRouteCatalog.js';
import type { ServiceRegistry } from '../platform/serviceRegistry.js';
import {
  BlueprintDatabaseError,
  ownDatabaseEdges,
  ownsItsDatabase,
  type BlueprintDatabase,
  type BlueprintDatabaseHandle,
} from '../platform/blueprintDatabase.js';
import type { PluginKernelCapabilityGrantStore } from '../platform/pluginKernelCapabilityGrantStore.js';
import { pruneUndeclaredDirectMessageGrant, type DirectMessageGrantStore } from '../channels/adminDirectSend/grantStore.js';
import { pruneUndeclaredKernelCapabilityGrants } from '../platform/pluginKernelCapabilityGrants.js';
import type { PluginSqlGrantStore } from '../platform/pluginSqlGrantStore.js';
import type { SecretVault } from '../secrets/vault.js';
import type { OAuthReadinessTracker } from './oauth/oauthReadinessTracker.js';
import type { NativeToolRegistry } from '@idaria/orchestrator';
import type {
  ApprovedExtension,
  ExtensionTemplate,
  AdminSessionAccessor,
} from '@idaria/plugin-api';
import type { BuiltInPackageStore } from './builtInPackageStore.js';
import type { SelfExtendRegistry } from './selfExtension/selfExtendRegistry.js';
import type { ExtensionStore } from './selfExtension/extensionStore.js';
import { resolveEligiblePlugins } from './capabilityResolver.js';
import {
  PluginProbeTracker,
  credentialFingerprint,
  type BoundProbe,
  type ConnectionProbeOutcome,
} from './connectionProbe.js';
import { describeActivationFailure, isAdministratorBlockedActivation } from './activationFailure.js';
import {
  ActivationNotAllowedError,
  ActivationLeases,
  closeWithin,
  CLOSE_TIMEOUT_MS,
  runReleaseSteps,
  settleActivation,
  type ActivationLease,
  type ReleaseStep,
} from './activationLease.js';
import { assertStartable, PluginNotStartableError } from './coreCompat.js';
import type { InstalledRegistry } from './installedRegistry.js';
import type { JobScheduler } from './jobScheduler.js';
import type { PluginCatalog, PluginCatalogEntry } from './manifestLoader.js';
import { EntryImportUrls } from './entryImportUrl.js';
import { isDataOnlyPlugin, pluginRuntimeOf } from './pluginRuntimeOf.js';
import { topoSortByDependsOn } from './topoSort.js';
import type { UploadedPackageStore } from './uploadedPackageStore.js';
import type { KernelBuiltMarker } from '@idaria/orchestrator/dist/kernelBuilt.js';

/**
 * Runtime for every plugin kind that is not a channel: tools, integrations,
 * skills, models, blueprints and idaria's own infrastructure plugins
 * (`pluginRuntimeOf` → `tool`).
 *
 * A plugin's `activate(ctx)` registers into the kernel's native-tool /
 * route / turn-hook / job / service registries during the call and returns
 * a close-only handle. The runtime's responsibilities: dynamic-import,
 * invoke activate with timeout, remember the handle so deactivate can call
 * close().
 *
 * Idempotent across boots: if a plugin's activate() throws repeatedly, the
 * InstalledRegistry circuit-breaker flips status to 'errored' and
 * activateAllInstalled skips it.
 */

interface ToolPluginHandle {
  close(): Promise<void>;
}

/** Plugin self-extension SDK surface a module may export next to `activate`. */
interface ModuleSelfExtend {
  templates?: readonly ExtensionTemplate[];
  apply?: (
    approved: ApprovedExtension,
    ctx: unknown,
  ) => Promise<() => void> | (() => void);
}

interface ToolPluginModuleShape {
  activate?: (ctx: unknown) => Promise<ToolPluginHandle>;
  /** Issue #1453 — optional credential check. See `connectionProbe.ts`. */
  verifyConnection?: (ctx: unknown) => unknown;
  selfExtend?: ModuleSelfExtend;
  default?: {
    activate?: (ctx: unknown) => Promise<ToolPluginHandle>;
    verifyConnection?: (ctx: unknown) => unknown;
    selfExtend?: ModuleSelfExtend;
  };
}

interface ActiveEntry {
  agentId: string;
  handle: ToolPluginHandle;
  /** Dispose handles from `selfExtend.apply()` of each approved extension. */
  extDisposes: Array<() => void>;
  /** Issue #1453 — bound connection probe, kept so the administrator-triggered
   *  re-check can run it against the SAME context the plugin activated with.
   *  Absent for a plugin that exports no `verifyConnection`. */
  probe?: BoundProbe;
}

export interface ToolPluginRuntimeDeps {
  /** ADR 0447 rule 2 — the kernel's marker, handed by `src/index.ts` (kernel wiring only). */
  readonly markKernelBuilt?: KernelBuiltMarker;
  catalog: PluginCatalog;
  registry: InstalledRegistry;
  vault: SecretVault;
  uploadedStore: UploadedPackageStore;
  builtInStore?: BuiltInPackageStore;
  serviceRegistry: ServiceRegistry;
  nativeToolRegistry: NativeToolRegistry;
  pluginRouteRegistry: PluginRouteRegistry;
  /** Epic #470 C4 / H1 — exclusive ownership of manifest-declared public path
   *  prefixes. Optional so narrow test wiring can omit it; when absent, NO
   *  prefix is ever claimed and every plugin route stays behind `requireAuth`
   *  (the fail-closed direction). */
  publicPathGrants?: PublicPathGrantRegistry;
  /** Administrator consent backing `publicPathGrants`. Optional for the same
   *  reason, and with the same consequence: no store, no consent, no public
   *  path. */
  publicPathGrantStore?: PublicPathGrantStore;
  /** The core exemption list, injected rather than imported so a declaration
   *  is checked against the SAME array `requireAuth` runs (see the doc comment
   *  on `auth/publicPaths.ts`). Optional; absent means "no core exemptions to
   *  collide with", which only widens what a plugin may declare in tests. */
  corePublicPaths?: readonly RegExp[];
  notificationRouter: NotificationRouter;
  uiRouteCatalog: UiRouteCatalog;
  jobScheduler: JobScheduler;
  /** Spec 004 — key + origin for the `ctx.flows` toolkit, threaded straight
   *  into every `createPluginContext`. Optional so test harnesses can omit
   *  them (flows simply stays unavailable). */
  flowSigningKey?: Uint8Array;
  flowPublicBaseUrl?: string;
  /** Spec 004 — backing store for `ctx.status`; cleared on deactivate. */
  pluginStatusRegistry?: PluginStatusRegistry;
  /** Issue #438 follow-up — kernel-published `ctx.adminSession`, threaded
   *  straight into every `createPluginContext`. Optional so narrow test
   *  contexts can omit it (an admin router relying on it then fails closed). */
  adminSession?: AdminSessionAccessor;
  /** Issue #474 (round 5) — automatic OAuth-connection readiness signal,
   *  refreshed from the vault on every activate() and cleared on
   *  deactivate(). Separate from `pluginStatusRegistry` — see
   *  `OAuthReadinessTracker`'s doc comment for why. */
  oauthConnectionTracker?: OAuthReadinessTracker;
  /** Epic #470 C7 / G4 — durable administrator consent for `permissions.sql`, read
   *  once per activate. Optional so narrow test contexts can omit it; absent
   *  means ungranted, so a context built without it gets no database access. */
  sqlGrantStore?: PluginSqlGrantStore;
  /** ADR 0426 — where a plugin's person-data declaration is stored at
   *  activation. Absent without Postgres; a malformed declaration still fails
   *  the activation. */
  personDataDeclarationStore?: PersonDataDeclarationStore;
  /** ADR-0407 — administrator grants of kernel capabilities without an agent:
   *  handed to the plugin's context (read per call) and cleaned up at
   *  activation for capabilities the installed manifest no longer declares. */
  kernelCapabilityGrantStore?: PluginKernelCapabilityGrantStore;
  /** ADR-0420 — narrowed to the declaration at activation. */
  directMessageGrantStore?: DirectMessageGrantStore;
  /** #2088 — sets up the schema and the two database roles of a blueprint
   *  plugin that owns its database, before its context is built. Absent (no
   *  database, narrow test contexts): such a plugin gets no `ctx.sql`. */
  blueprintDatabase?: BlueprintDatabase;
  /** Canvas-output autodiscovery: manifest capability entries declaring
   *  `canvas_output: true` are resolved into this registry on (de)activation
   *  so the @idaria/ui-orchestrator can derive its sentinel allow-set without
   *  administrator config. Optional — absent in narrow test contexts. */
  canvasOutputRegistry?: {
    register(pluginId: string, toolIds: readonly string[]): void;
    unregister(pluginId: string): void;
  };
  /** Deterministic-action autodiscovery: manifest capability entries declaring
   *  `deterministic_action: true` are resolved into this registry on
   *  (de)activation so the @idaria/ui-orchestrator can dispatch them without a model
   *  turn (through `ctx.tools.invoke` for the turn's agent, ADR-0393). Optional
   *  — absent in narrow test contexts. */
  deterministicActionRegistry?: {
    register(pluginId: string, toolIds: readonly string[], outputSchemas?: Readonly<Record<string, string>>): void;
    unregister(pluginId: string): void;
  };
  /** Event-catalog autodiscovery (US4 Conductor Surface): capability entries declaring
   *  `event_emit: true` are resolved into this registry on (de)activation. This runtime is the
   *  only resolve site (spec 2042 §5.10: the agent runtime that had its own is gone).
   *  Optional — absent in narrow test contexts. */
  eventCatalogRegistry?: {
    register(pluginId: string, eventIds: readonly string[]): void;
    unregister(pluginId: string): void;
  };
  /**
   * Fired after a plugin's activate() succeeds and it is recorded active.
   * Used to register the plugin's manifest-declared `service_types` into the
   * agent-builder's `serviceTypeRegistry` (and link its package into the
   * build template) without a kernel restart — see the wiring in
   * index.ts. Receives the catalog entry plus the resolved on-disk package
   * root (symlink target for the build-template node_modules). Hook failures
   * are logged, never propagated: a builder-registry hiccup must not flip a
   * healthy plugin to errored.
   */
  onActivated?: (
    entry: PluginCatalogEntry,
    packagePath: string,
  ) => void | Promise<void>;
  /** Fired right before a plugin's own `activate()` runs, i.e. before it reads
   *  anything (config, the model catalog). Lets the wiring record what the
   *  activation is about to see (#1359). Synchronous; a throw is logged. */
  onActivating?: (agentId: string) => void;
  /** Counterpart to `onActivated`: fired after a plugin is removed from the
   *  active set, so the wiring can `unregisterServiceType` its entries. */
  onDeactivated?: (agentId: string) => void | Promise<void>;
  /** Plugin self-extension (Theme B): when present, a plugin exporting
   *  `selfExtend` has its templates registered here on activate and its
   *  administrator-approved extensions (from {@link extensionStore}) re-materialised
   *  via `selfExtend.apply(...)`. Both optional — absent ⇒ self-extension is
   *  simply not offered for standalone plugins. */
  selfExtendRegistry?: SelfExtendRegistry;
  extensionStore?: ExtensionStore;
  log?: (msg: string) => void;
  /** How long a plugin's `activate()` may take. Default {@link TOOL_ACTIVATE_TIMEOUT_MS}. */
  activateTimeoutMs?: number;
  /** How long a plugin's `close()`, and closing its database pool, may take.
   *  Default {@link CLOSE_TIMEOUT_MS}. */
  closeTimeoutMs?: number;
  /**
   * ADR 0448 — asked right before an activation starts. `false` refuses it:
   * the plugin is being uninstalled or is not installed any more. Absent:
   * every activation is allowed.
   */
  mayActivate?: (pluginId: string) => boolean;
}


// ADR-0423 — shared with the channel runtime.
export { UpdateConfirmationRequiredError } from './conductorOnlyAcceptance.js';

/**
 * ADR-0423 — refuse a plugin whose manifest declares `conductor_only` in a
 * way the kernel cannot enforce (not a boolean, without
 * `deterministic_action: true`, with `canvas_output: true`). The message names
 * the capability, where the administrator sees it.
 */
export function assertConductorOnlyDeclarations(agentId: string, manifest: unknown): void {
  const { errors } = readConductorOnlyDeclarations(manifest);
  if (errors.length > 0) {
    throw new Error(`tool-runtime: cannot activate '${agentId}' — ${errors.join('; ')} (ADR-0423)`);
  }
}

/** ADR-0046 — the time a tool plugin's `activate()` has. */
export const TOOL_ACTIVATE_TIMEOUT_MS = 10_000;

export class ToolPluginRuntime {
  private readonly active = new Map<string, ActiveEntry>();
  /** #2733 — activations in progress, per id: a second call joins the running
   *  one instead of activating the plugin twice in parallel. */
  private readonly activating = new Map<string, Promise<void>>();
  /** #2733 — deactivations in progress, per id: an activation waits for it, a
   *  second deactivation joins it, so the two never overlap for one id. */
  private readonly deactivating = new Map<string, Promise<boolean>>();
  /** ADR 0448 — the lease of the running or active activation, per id. */
  private readonly leases = new ActivationLeases();
  private readonly entryImportUrls = new EntryImportUrls();

  /** Issue #1453 — binds and backgrounds each plugin's credential check. The
   *  sink guard asks `active` on every write, so a verdict cannot outlive the
   *  plugin it is about. */
  private readonly probes: PluginProbeTracker;

  /** ADR 0447 rule 2 — the kernel's marker, held where no member reaches it. */
  readonly #markKernelBuilt: KernelBuiltMarker | undefined;
  private readonly deps: Omit<ToolPluginRuntimeDeps, 'markKernelBuilt'>;

  constructor(deps: ToolPluginRuntimeDeps) {
    const { markKernelBuilt, ...rest } = deps;
    this.deps = rest;
    this.#markKernelBuilt = markKernelBuilt;
    // #1453 — built in the body, not as a field initializer: field
    // initializers run before the parameter property `deps` is assigned.
    this.probes = new PluginProbeTracker({
      isActive: (id) => this.active.has(id),
      log: (msg) => {
        this.log(msg);
      },
    });
  }

  /** The runtime's own logger, resolved per call so a dep set later still
   *  wins over the console fallback. */
  private log(msg: string): void {
    (this.deps.log ?? ((m: string) => {
      console.log(m);
    }))(msg);
  }

  /** Activates every package of this runtime that the registry
   *  marks as active. Fails per-plugin (logs + circuit-breaker) rather
   *  than failing the whole boot. */
  async activateAllInstalled(): Promise<void> {
    const log = this.deps.log ?? ((m) => console.log(m));

    const ids = new Set<string>();
    for (const pkg of this.deps.uploadedStore.list()) ids.add(pkg.id);
    if (this.deps.builtInStore) {
      for (const pkg of this.deps.builtInStore.list()) ids.add(pkg.id);
    }

    // Pre-filter to candidates of this runtime that are registry-active, then
    // topologically sort so a plugin's dependencies activate first.
    const eligible: string[] = [];
    const installedAtById = new Map<string, string>();
    for (const id of ids) {
      const catalogEntry = this.deps.catalog.get(id);
      if (!catalogEntry) continue;
      // Every kind this runtime runs (`pluginRuntimeOf`), blueprint plugins
      // included (#2088): they register tools and jobs for their agents.
      if (pluginRuntimeOf(catalogEntry.plugin.kind) !== 'tool') continue;
      // OB-29-5 — builder-reference plugins never run (see activate()).
      if (catalogEntry.plugin.is_reference_only === true) continue;
      const reg = this.deps.registry.get(id);
      if (!reg || reg.status !== 'active') continue;
      eligible.push(id);
      installedAtById.set(id, reg.installed_at);
    }

    // Resolve capabilities BEFORE topo-sorting. Three guarantees land here:
    //   (1) implicit provider→consumer edges flow into topoSort so that
    //       `ctx.services.get(<cap>)` inside a consumer's activate() sees
    //       the provider's service already registered;
    //   (2) consumers whose `requires` cannot be satisfied by the
    //       eligible set are dropped and marked errored — the boot does
    //       not abort, the unresolved plugin surfaces in the UI with an
    //       actionable message, and the administrator can install the
    //       missing provider via the wizard;
    //   (3) OM-87 / #1053 — a younger duplicate provider is reported and
    //       excluded without aborting boot. Pass installation timestamps as
    //       plain data because this runtime already owns the registry, while
    //       capability resolution should not depend on its storage contract.
    const resolution = resolveEligiblePlugins(eligible, this.deps.catalog, {
      installedAtById,
    });

    for (const duplicate of resolution.duplicateProviders) {
      log(`[tool-runtime] ${duplicate.droppedId} not activated — ${duplicate.message}`);
      try {
        // OM-87 — this is a conflicting `provides`, not an unresolved
        // `requires`. Persisting it as a requires-list would let the S+8.5
        // retry loop mistake the surviving provider for a repaired dependency.
        // Block immediately: retries cannot fix the configuration conflict.
        // A manifest-mtime reset in retryErroredPlugins is self-correcting:
        // the next resolution drops and blocks the duplicate again, with a
        // fresh error timestamp, without aborting boot or looping here.
        await this.deps.registry.markActivationBlocked(duplicate.droppedId, {
          message: duplicate.message,
          code: 'provider_conflict',
        });
      } catch (regErr) {
        log(
          `[tool-runtime] registry markActivationBlocked FAILED for ${duplicate.droppedId}: ${regErr instanceof Error ? regErr.message : String(regErr)}`,
        );
      }
    }

    for (const u of resolution.unresolved) {
      const msg = `unresolved capability requires: ${u.requires.join(', ')}`;
      log(`[tool-runtime] ${u.consumerId} not activated — ${msg}`);
      try {
        // Persist the raw `requires:` list alongside the error so the
        // bootstrap retry-loop on next boot can re-check resolvability
        // without re-running the resolver itself (S+8.5 sub-commit 3).
        await this.deps.registry.markActivationFailed(
          u.consumerId,
          { message: msg, code: 'dependency_unresolved' },
          u.requires,
        );
      } catch (regErr) {
        log(
          `[tool-runtime] registry markActivationFailed FAILED for ${u.consumerId}: ${regErr instanceof Error ? regErr.message : String(regErr)}`,
        );
      }
    }

    const sorted = topoSortByDependsOn(resolution.resolved, this.deps.catalog, [
      ...resolution.edges,
      // #2088 — a plugin with its own database starts after the plugin that
      // publishes the kernel's pool, though it no longer requires it.
      ...ownDatabaseEdges(resolution.resolved, (id) => this.deps.catalog.get(id)?.plugin),
    ]);

    for (const id of sorted) {
      try {
        await this.activate(id);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log(`[tool-runtime] activate FAILED for ${id}: ${msg}`);
        try {
          // A version this core refuses to start is not a transient failure:
          // record it once, terminally, instead of counting three boots.
          if (err instanceof PluginNotStartableError) {
            await this.deps.registry.markActivationBlocked(id, describeActivationFailure(err));
            continue;
          }
          // ADR-0423 — waits for the administrator, not for three boots.
          if (err instanceof UpdateConfirmationRequiredError) {
            await this.deps.registry.markActivationBlocked(id, describeActivationFailure(err));
            continue;
          }
          // ADR 0462 — a retired config key waits for the administrator; it
          // is named at once, not after three boots. Checked again at the
          // next boot (see retryErroredPlugins).
          if (isAdministratorBlockedActivation(err)) {
            await this.deps.registry.markActivationBlocked(id, describeActivationFailure(err));
            continue;
          }
          // #2088 — a plugin without its database does not run, and waiting
          // for three failed boots would show it as active meanwhile. Recorded
          // at once; the next boot tries again (see retryErroredPlugins).
          if (err instanceof BlueprintDatabaseError) {
            await this.deps.registry.markActivationBlocked(id, describeActivationFailure(err));
            continue;
          }
          await this.deps.registry.markActivationFailed(
            id,
            describeActivationFailure(err),
          );
        } catch (regErr) {
          log(
            `[tool-runtime] registry markActivationFailed FAILED for ${id}: ${regErr instanceof Error ? regErr.message : String(regErr)}`,
          );
        }
      }
    }
  }

  /** Activate a single plugin of this runtime. Idempotent — returns early
   *  if the plugin is already active, and joins an activation of the same id
   *  that is already running (#2733). */
  activate(agentId: string): Promise<void> {
    // #2733 — after a deactivation of the same id that is still closing; it
    // would otherwise read "already active" and leave the plugin down.
    const closing = this.deactivating.get(agentId);
    if (closing) return closing.then(() => this.activate(agentId));
    if (this.active.has(agentId)) return Promise.resolve();
    const running = this.activating.get(agentId);
    if (running) return running;
    // ADR 0448 — after the wait above, so a restart an uninstall overtook
    // stops here. An activation already running is the uninstall's to take down.
    if (this.deps.mayActivate?.(agentId) === false) {
      return Promise.reject(new ActivationNotAllowedError(agentId));
    }
    const lease = this.leases.begin(agentId);
    const activation = this.activateOnce(agentId, lease)
      .catch((err: unknown) => {
        // A step after the plugin went active must not revoke a live plugin.
        if (!this.active.has(agentId)) this.leases.revoke(lease, 'failed');
        throw err;
      })
      .finally(() => {
        this.activating.delete(agentId);
      });
    this.activating.set(agentId, activation);
    return activation;
  }

  private async activateOnce(agentId: string, lease: ActivationLease): Promise<void> {
    const log = this.deps.log ?? ((m) => console.log(m));
    if (this.active.has(agentId)) return;

    const packagePath = this.resolvePackagePath(agentId);
    if (!packagePath) {
      throw new Error(`tool-runtime: no package source for '${agentId}'`);
    }
    const catalogEntry = this.deps.catalog.get(agentId);
    if (!catalogEntry) {
      throw new Error(`tool-runtime: ${agentId} not in plugin catalog`);
    }
    assertStartable(catalogEntry.plugin);
    // ADR-0423 — an invalid `conductor_only` declaration would otherwise be
    // dropped, which drops a restriction: refuse the activation instead.
    assertConductorOnlyDeclarations(agentId, catalogEntry.manifest);
    // ADR-0423 — a version that stops declaring a tool `conductor_only` hands
    // that tool to the agents holding the plugin: it does not start until an
    // administrator confirmed it, on every path that changed the version (upload
    // and Hub confirm in the ingest; a bundled reconcile or anything else
    // confirms through `POST /installed/:id/confirm-update`).
    assertConductorOnlyAccepted(this.deps.registry, agentId, catalogEntry.plugin);
    // OB-29-5 — a builder-reference plugin (now a capability plugin, spec
    // 2042 §5.10) is a read_reference pattern source only; it never runs.
    if (catalogEntry.plugin.is_reference_only === true) {
      throw new Error(
        `tool-runtime: cannot activate '${agentId}' — plugin is marked is_reference_only=true (Builder-Reference, read_reference-only)`,
      );
    }

    // Issue #474 (round 5) — refresh the automatic OAuth-connection signal
    // BEFORE the plugin's own activate() runs, so a plugin that separately
    // calls `ctx.status.report(...)` inside activate() lays its own signal
    // on top rather than this one overwriting it (the two are ANDed at the
    // gate, not merged into one entry). No-op when the plugin declares no
    // `type:'oauth'` field.
    if (this.deps.oauthConnectionTracker) {
      await this.deps.oauthConnectionTracker.refresh(
        agentId,
        catalogEntry,
        this.deps.vault,
      );
    }

    // Spec 2042 §5.10 — an agent template (or a skill package without code)
    // delivers data only: nothing is imported, nothing runs.
    if (isDataOnlyPlugin(catalogEntry.plugin.kind, catalogEntry.manifest)) {
      await this.activateDataOnly(catalogEntry, packagePath);
      return;
    }

    const entryRel = extractEntryPath(catalogEntry) ?? 'dist/plugin.js';
    const entryAbs = path.resolve(packagePath, entryRel);
    if (!entryAbs.startsWith(packagePath + path.sep)) {
      throw new Error(
        `tool-runtime: entry path escapes package root (${entryRel})`,
      );
    }
    await fs.access(entryAbs).catch(() => {
      throw new Error(`tool-runtime: entry file not readable at ${entryAbs}`);
    });

    if (this.deps.onActivating) {
      try {
        this.deps.onActivating(agentId);
      } catch (err) {
        log(
          `[tool-runtime] onActivating hook FAILED for ${agentId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    // A package uploaded again under the version this process already
    // imported must not run the module loaded before (EntryImportUrls).
    const entryUrl = this.entryImportUrls.urlFor(entryAbs, this.deps.uploadedStore.get(agentId)?.sha256);
    const mod = (await import(entryUrl)) as ToolPluginModuleShape;
    const activateFn = mod.activate ?? mod.default?.activate;
    if (typeof activateFn !== 'function') {
      throw new Error(
        `tool-runtime: ${entryAbs} exports neither activate() nor default.activate()`,
      );
    }

    // Epic #470 C7 / G4 — read the administrator's SQL grant BEFORE building the
    // context (`ctx.services.get` is synchronous and cannot await); see
    // `readSqlGrant` for why a grant for another ledger does not count.
    const declaredSql = catalogEntry.plugin.permissions_summary.sql;
    const sqlGranted = await readSqlGrant({
      agentId,
      declaredSql,
      sqlGrantStore: this.deps.sqlGrantStore,
      log,
      tag: 'tool-runtime',
    });
    // ADR-0407 — best-effort clean-up; what is in effect is filtered by the
    // declaration on every call anyway.
    await pruneUndeclaredKernelCapabilityGrants({
      pluginId: agentId,
      declared: catalogEntry.plugin.permissions_summary.kernel_capabilities ?? [],
      store: this.deps.kernelCapabilityGrantStore,
      log,
      tag: 'tool-runtime',
    });
    // ADR-0420 — likewise for the direct-message grant.
    await pruneUndeclaredDirectMessageGrant({
      pluginId: agentId,
      declaredChannels: catalogEntry.plugin.permissions_summary.direct_messages?.channels,
      store: this.deps.directMessageGrantStore,
      log,
      tag: '[tool-runtime]',
    });

    // #2088 — a blueprint plugin that does not require `graphPool` has its
    // database in its own schema under its own roles. Set up here, before the
    // context exists, for the same reason the grant is read here. A failure
    // fails the activation: the plugin has no other database.
    let blueprintDatabase: BlueprintDatabaseHandle | undefined;
    if (
      ownsItsDatabase(catalogEntry.plugin) &&
      sqlGranted &&
      this.deps.blueprintDatabase
    ) {
      blueprintDatabase = await withTimeout(
        this.deps.blueprintDatabase.ensure(agentId),
        MIGRATION_TIMEOUT_MS,
        `database setup of ${agentId} timed out after ${String(MIGRATION_TIMEOUT_MS / 1000)}s`,
      );
      log(
        `[tool-runtime] ${agentId}: database is schema '${blueprintDatabase.schema}' as role '${blueprintDatabase.runtimeRole}' (migrations as '${blueprintDatabase.migrationRole}')`,
      );
    }

    const ctx = createPluginContext({
      ...(this.#markKernelBuilt ? { markKernelBuilt: this.#markKernelBuilt } : {}),
      agentId,
      ...(this.deps.kernelCapabilityGrantStore
        ? { kernelCapabilityGrantStore: this.deps.kernelCapabilityGrantStore }
        : {}),
      vault: this.deps.vault,
      registry: this.deps.registry,
      catalog: this.deps.catalog,
      serviceRegistry: this.deps.serviceRegistry,
      sqlGranted,
      ...(blueprintDatabase ? { blueprintDatabase } : {}),
      packageRoot: packagePath,
      nativeToolRegistry: this.deps.nativeToolRegistry,
      routeRegistry: this.deps.pluginRouteRegistry,
      notificationRouter: this.deps.notificationRouter,
      uiRouteCatalog: this.deps.uiRouteCatalog,
      jobScheduler: this.deps.jobScheduler,
      flowSigningKey: this.deps.flowSigningKey,
      flowPublicBaseUrl: this.deps.flowPublicBaseUrl,
      pluginStatusRegistry: this.deps.pluginStatusRegistry,
      adminSession: this.deps.adminSession,
      logger: (...args) => console.log(`[${agentId}]`, ...args),
      activationLease: lease,
    });

    // #3372 — a declared public path another plugin already holds fails the
    // claim after `activate()` anyway; found here, before the migrations, it
    // changes no schema. Claims nothing.
    const pathConflict = this.deps.publicPathGrants?.conflictFor(
      agentId,
      catalogEntry.plugin.permissions_summary?.public_paths ?? [],
    );
    if (pathConflict) {
      throw new Error(`tool-runtime: ${agentId} cannot activate — ${pathConflict.message}`, { cause: pathConflict });
    }

    // Epic #470 C15 + C7 / G4 — the declared ledger handoff, then the
    // plugin's migrations, both BEFORE `activate()` (pluginSqlBoot.ts; the
    // channel runtime runs the same steps, idaria#838).
    if (declaredSql) {
      await runDeclaredSqlBoot({
        agentId,
        declaredSql,
        sql: ctx.sql,
        packageRoot: packagePath,
        log,
        tag: 'tool-runtime',
      });
    }
    // ADR 0426 — the person-data declaration: refused when malformed, stored
    // after the migrations (the tables exist) and before `activate()`.
    await recordPersonDataDeclarations({
      agentId,
      plugin: catalogEntry.plugin,
      store: this.deps.personDataDeclarationStore,
      log,
      tag: 'tool-runtime',
      knownPluginIds: () =>
        knownPluginIds({
          catalog: this.deps.catalog,
          ...(this.deps.sqlGrantStore ? { sqlGrants: this.deps.sqlGrantStore } : {}),
          ...(this.deps.personDataDeclarationStore ? { declarations: this.deps.personDataDeclarationStore } : {}),
        }),
    });

    let handle: ToolPluginHandle;
    try {
      // ADR 0448 — a throw or a timeout revokes the lease before the rollback
      // below, so nothing the activation does later takes effect; a handle it
      // returns after the timeout is closed unless a newer activation of the
      // plugin runs or is active by then.
      handle = await settleActivation({
        pluginId: agentId,
        lease,
        leases: this.leases,
        start: () => activateFn(ctx),
        timeoutMs: this.deps.activateTimeoutMs ?? TOOL_ACTIVATE_TIMEOUT_MS,
        // The timed-out lease is revoked and no longer current by then: a live
        // lease is a newer activation that runs or is active.
        newerActivationHolds: () => this.leases.isLive(agentId),
        log,
        tag: 'tool-runtime',
      });
    } catch (err) {
      // A plugin that registered a router or a nav entry and THEN threw (or
      // timed out) never reaches `active.set`, so deactivate() would later
      // return false and never clean up — the orphaned route would keep
      // serving and the orphaned menu entry would keep rendering for the
      // life of the process. Roll back what the context handed out before
      // letting the failure propagate to the circuit-breaker. Services are
      // part of that: a plugin that called ctx.services.provide() and then
      // threw would otherwise make every retry fail with 'duplicate
      // provider' instead of the real activation error.
      // #2043 — and its tools. A plugin that registered tools and then threw
      // (the moderation engine registers its tools before its routes) left
      // them in the registry; the retry after the administrator fixed the cause
      // then failed with "duplicate native-tool name" for good.
      this.rollBack(agentId, lease);
      await this.releaseDatabase(agentId);
      throw err;
    }

    // Epic #470 C4 / H1 — claim the manifest-declared public-path prefixes.
    //
    // AFTER activate(), deliberately. The rule "a plugin may only make public
    // something it actually serves" needs the prefixes the plugin registered,
    // and those only exist once activate() has run. Claiming earlier would mean
    // trusting the manifest about which routers exist, which is the same
    // mistake as trusting it about authentication.
    //
    // A rejected claim is a hard activation failure with the SAME rollback the
    // catch above performs. #1465 — "rejected" excludes a declared prefix the
    // plugin serves nothing under while it is ungranted: that one makes nothing
    // public, so `claim()` reserves it and reports it instead. Half-activating a plugin whose public-path
    // declaration conflicts with another plugin's is the one outcome worse than
    // refusing it: the administrator would see a healthy plugin serving a prefix
    // somebody else owns.
    if (this.deps.publicPathGrants) {
      const declared = catalogEntry.plugin.permissions_summary?.public_paths ?? [];
      if (declared.length > 0) {
        try {
          await claimDeclaredPublicPaths(agentId, declared, {
            grants: this.deps.publicPathGrants,
            store: this.deps.publicPathGrantStore,
            corePublicPaths: this.deps.corePublicPaths,
            routeRegistry: this.deps.pluginRouteRegistry,
            log,
            tag: 'tool-runtime',
          });
        } catch (err) {
          this.rollBack(agentId, lease);
          // The plugin's own close() still has to run — it may hold a socket or
          // a timer that activate() opened. Best-effort; the claim error is
          // what propagates; a failing close() is logged.
          await closeWithin(handle, CLOSE_TIMEOUT_MS, `close(${agentId})`).catch((closeErr: unknown) => {
            log(
              `[tool-runtime] closing ${agentId} after the failed public-path claim failed: ${closeErr instanceof Error ? closeErr.message : String(closeErr)}`,
            );
          });
          if (err instanceof PublicPathClaimError) {
            throw new Error(
              `tool-runtime: ${agentId} cannot activate — ${err.message}`,
              { cause: err },
            );
          }
          throw err;
        }
      }
    }

    // Plugin self-extension (Theme B): if the module opted into the selfExtend
    // SDK, register its declarative templates and re-materialise every
    // administrator-approved extension via the plugin's OWN `apply()`, passing the
    // SAME capability-scoped ctx. Best-effort: a failing extension is logged,
    // never flips the (healthy) base plugin to errored.
    const extDisposes: Array<() => void> = [];
    const selfExtend = mod.selfExtend ?? mod.default?.selfExtend;
    if (selfExtend) {
      if (this.deps.selfExtendRegistry && selfExtend.templates) {
        this.deps.selfExtendRegistry.register(agentId, selfExtend.templates);
      }
      const applyFn = selfExtend.apply;
      if (this.deps.extensionStore && typeof applyFn === 'function') {
        for (const approved of this.deps.extensionStore.list(agentId)) {
          try {
            // Plugin code, so under the activation's time bound (#2733): a
            // hanging apply would otherwise hold a waiting deactivate.
            const dispose = await withTimeout(
              Promise.resolve().then(() => applyFn(approved, ctx)),
              this.deps.activateTimeoutMs ?? TOOL_ACTIVATE_TIMEOUT_MS,
              `selfExtend.apply(${agentId}) timed out`,
            );
            if (typeof dispose === 'function') extDisposes.push(dispose);
            log(
              `[tool-runtime] applied self-extension ${agentId} template=${approved.templateId}`,
            );
          } catch (err) {
            log(
              `[tool-runtime] selfExtend.apply FAILED for ${agentId} template=${approved.templateId}: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
      }
    }

    // Issue #1453 — bind the plugin's own credential check, if it exports one.
    // The fingerprint keys the verdict cache: a provider write reactivates
    // every dependent plugin, and re-probing each target system for
    // credentials that did not change is exactly the waste the cache exists
    // to avoid. It spans the secrets AND the non-secret config, because a
    // `PATCH /installed/:id/config` reactivates too — a repaired `url` must
    // not be served the rejection the wrong one earned.
    // Unavailable vault ⇒ no fingerprint ⇒ no caching.
    const fingerprint = await credentialFingerprint(
      this.deps.vault,
      agentId,
      this.deps.registry.get(agentId)?.config,
    );
    const probe = this.probes.bind(
      agentId,
      mod,
      ctx,
      fingerprint !== undefined ? { credentialFingerprint: fingerprint } : {},
    );

    this.active.set(agentId, { agentId, handle, extDisposes, ...(probe ? { probe } : {}) });

    // Canvas-output and deterministic-action autodiscovery: resolve the
    // manifest's `canvas_output: true` / `deterministic_action: true`
    // capability declarations into the kernel registries. Hot installs flow
    // through this same path, so a fresh plugin needs no agent runtime
    // re-activation to be authorised for canvas sentinels or the fast-lane.
    const canvasOutputIds = canvasOutputToolIds(catalogEntry.manifest);
    if (canvasOutputIds.length > 0) {
      this.deps.canvasOutputRegistry?.register(agentId, canvasOutputIds);
      log(`[tool-runtime] canvas-output capabilities registered for ${agentId}: ${canvasOutputIds.join(', ')}`);
    }
    const deterministicActionIds = deterministicActionToolIds(catalogEntry.manifest);
    if (deterministicActionIds.length > 0) {
      this.deps.deterministicActionRegistry?.register(
        agentId,
        deterministicActionIds,
        deterministicActionOutputSchemas(catalogEntry.manifest),
      );
      log(
        `[tool-runtime] deterministic-action capabilities registered for ${agentId}: ${deterministicActionIds.join(', ')}`,
      );
    }

    // Event-catalog autodiscovery (US4 / landmine K): the plugin's `event_emit: true`
    // capabilities are resolved here. Lets the Designer list emittable events +
    // ctx.events.emit deny-by-default.
    const eventEmitIdList = eventEmitIds(catalogEntry.manifest);
    if (eventEmitIdList.length > 0) {
      this.deps.eventCatalogRegistry?.register(agentId, eventEmitIdList);
      log(`[tool-runtime] event-emit capabilities registered for ${agentId}: ${eventEmitIdList.join(', ')}`);
    }

    try {
      await this.deps.registry.markActivationSucceeded(agentId);
      // ADR-0423 — what runs now is what the next version is compared with.
      await recordConductorOnlyAccepted(this.deps.registry, agentId, catalogEntry.plugin);
    } catch (err) {
      log(
        `[tool-runtime] registry markActivationSucceeded FAILED for ${agentId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (this.deps.onActivated) {
      try {
        await this.deps.onActivated(catalogEntry, packagePath);
      } catch (err) {
        log(
          `[tool-runtime] onActivated hook FAILED for ${agentId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    log(
      `[tool-runtime] ACTIVATED ${agentId} (${catalogEntry.plugin.kind}, entry=${entryRel})`,
    );

    // Issue #1453 — the credential check runs AFTER the plugin is up and is
    // NOT awaited. Both halves are deliberate: the plugin's own client exists
    // by now, and an activation must never wait on a third-party system that
    // may be slow, rate-limiting or gone. The verdict lands in `ctx.status`
    // whenever it arrives, which is where the badge, the banner and the
    // agent runtime's tool gate already read from.
    if (probe) this.probes.start(agentId, probe);
  }

  /**
   * Issue #1453 — settle every connection probe this runtime has started.
   *
   * Exists for tests and for a caller that genuinely needs the verdict (the
   * administrator-triggered re-check awaits its own probe instead). Nothing on the
   * boot path calls it: waiting for probes is exactly what activation does not
   * do.
   */
  async whenConnectionProbesSettled(): Promise<void> {
    await this.probes.settled();
  }

  /**
   * Issue #1453 — re-run one active plugin's credential check now, in place.
   *
   * Backs `POST /api/v1/admin/runtime/installed/:id/verify`, so an administrator who
   * fixed a key upstream can clear a red badge without saving a field to force
   * a reactivation. Returns `undefined` when the plugin is not active here or
   * exports no `verifyConnection` — "no answer", which the route must not
   * render as a healthy one.
   */
  async verifyConnectionNow(
    agentId: string,
  ): Promise<ConnectionProbeOutcome | undefined> {
    const probe = this.active.get(agentId)?.probe;
    if (!probe) return undefined;
    // `force`: a "check now" that answers from a cache is not a check.
    return this.probes.run(agentId, probe, { force: true });
  }

  deactivate(agentId: string): Promise<boolean> {
    const closing = this.deactivating.get(agentId);
    if (closing) return closing;
    const deactivation = this.deactivateOnce(agentId).finally(() => {
      this.deactivating.delete(agentId);
    });
    this.deactivating.set(agentId, deactivation);
    return deactivation;
  }

  private async deactivateOnce(agentId: string): Promise<boolean> {
    const log = this.deps.log ?? ((m) => console.log(m));
    // #2733 — a hot swap or an uninstall during a running activation acts on
    // its outcome: wait for it to settle (the plugin's own steps are
    // time-bounded), then take down whatever came up. Its error belongs to
    // the caller of `activate()`.
    const running = this.activating.get(agentId);
    if (running) await running.catch(() => undefined);
    const entry = this.active.get(agentId);
    if (!entry) return false;
    const lease = this.leases.currentOf(agentId);
    // Dispose self-extension registrations first (they registered tools), then
    // drop the plugin's templates from the registry.
    for (const dispose of entry.extDisposes) {
      try {
        dispose();
      } catch (err) {
        log(
          `[tool-runtime] selfExtend dispose FAILED for ${agentId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    // Take the externally-reachable surfaces down BEFORE awaiting close().
    // close() is plugin-controlled and gets a 5s budget, so disposing after
    // it would leave routers answering and the menu entry visible for up to
    // five seconds into a deactivation the administrator already triggered —
    // and for the full budget when a plugin's close() hangs.
    //
    // Express cannot unmount, so the route registry flips its entries to
    // disposed and the mounted closure falls through to next(). Without
    // this call a deactivated plugin's routers stay live and — because
    // Express matches first-mount-wins — keep serving after uninstall or
    // across a hot-upgrade.
    //
    // Same reasoning one layer down for the service registry: a provider
    // whose close() forgets its handle leaves the service registered
    // against a torn-down module, so consumers keep resolving a dead
    // implementation and the reinstall throws 'duplicate provider'.
    //
    // Epic #470 C4 / H1 — release the public-path ownership in the SAME breath
    // as the routers. These two must never drift apart: an ownership claim that
    // outlives its routers is a granted prefix with nothing behind it, and a
    // router disposed while the claim stands is a prefix nobody else can take.
    // (The mount answers 404 for the window in between either way — it resolves
    // the live router on every request, not once at claim time.)
    runReleaseSteps(
      agentId,
      [
        ['self-extension templates', () => this.deps.selfExtendRegistry?.unregister(agentId)],
        ['canvas-output ids', () => this.deps.canvasOutputRegistry?.unregister(agentId)],
        ['deterministic-action ids', () => this.deps.deterministicActionRegistry?.unregister(agentId)],
        ['event ids', () => this.deps.eventCatalogRegistry?.unregister(agentId)],
        ['plugin routes', () => this.deps.pluginRouteRegistry.disposeBySource(agentId)],
        ['ui routes', () => this.deps.uiRouteCatalog.disposeBySource(agentId)],
        ['services', () => this.deps.serviceRegistry.disposeBySource(agentId)],
        ['public paths', () => this.deps.publicPathGrants?.releaseBySource(agentId)],
      ],
      log,
      'tool-runtime',
    );
    try {
      await closeWithin(entry.handle, this.deps.closeTimeoutMs ?? CLOSE_TIMEOUT_MS, `close(${agentId})`);
    } catch (err) {
      log(
        `[tool-runtime] close FAILED for ${agentId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    // ADR 0448 — revoked after close(), which may still use its context to
    // tear down; from here on nothing the old instance does registers.
    if (lease) this.leases.revoke(lease, 'deactivated');
    // Same for tools: a close() that forgot (or failed before) its disposers
    // must not leave the plugin's tools offered and block its next activation.
    // Bulk-stop any background jobs the plugin registered. Belt-and-braces
    // alongside the per-registration dispose handles that the plugin's own
    // close() should already invoke — a leaked dispose still won't outlive
    // its plugin's lifecycle. Then, by plugin id, whatever close() left or
    // registered while closing. One step each (#2733).
    runReleaseSteps(
      agentId,
      [
        ['tools', () => this.deps.nativeToolRegistry.unregisterBySource(agentId)],
        ['jobs', () => this.deps.jobScheduler.stopForPlugin(agentId)],
        ['status', () => this.deps.pluginStatusRegistry?.clear(agentId)],
        ['oauth connection status', () => this.deps.oauthConnectionTracker?.clear(agentId)],
        ['notification handlers', () => this.deps.notificationRouter.unregisterByOwner(agentId)],
        ['plugin routes', () => this.deps.pluginRouteRegistry.disposeBySource(agentId)],
        ['ui routes', () => this.deps.uiRouteCatalog.disposeBySource(agentId)],
        ['services', () => this.deps.serviceRegistry.disposeBySource(agentId)],
        ['public paths', () => this.deps.publicPathGrants?.releaseBySource(agentId)],
      ],
      log,
      'tool-runtime',
    );
    // #2088 — close the plugin's own database pool. Schema, tables and roles
    // stay: they are the plugin's last state, kept for the administrator.
    await this.releaseDatabase(agentId);
    this.active.delete(agentId);

    if (this.deps.onDeactivated) {
      try {
        await this.deps.onDeactivated(agentId);
      } catch (err) {
        log(
          `[tool-runtime] onDeactivated hook FAILED for ${agentId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    log(`[tool-runtime] DEACTIVATED ${agentId}`);
    return true;
  }

  /**
   * A failed activation leaves nothing behind: its lease is revoked (nothing
   * it does later registers), then everything the context handed out is
   * released by plugin id, one step each so one failing step does not skip
   * the rest (#2733).
   */
  private rollBack(agentId: string, lease: ActivationLease): void {
    const log = this.deps.log ?? ((m) => console.log(m));
    this.leases.revoke(lease, 'rolled back');
    const steps: ReleaseStep[] = [
      ['public paths', () => this.deps.publicPathGrants?.releaseBySource(agentId)],
      ['plugin routes', () => this.deps.pluginRouteRegistry.disposeBySource(agentId)],
      ['ui routes', () => this.deps.uiRouteCatalog.disposeBySource(agentId)],
      ['services', () => this.deps.serviceRegistry.disposeBySource(agentId)],
      ['tools', () => this.deps.nativeToolRegistry.unregisterBySource(agentId)],
      ['jobs', () => this.deps.jobScheduler.stopForPlugin(agentId)],
      ['status', () => this.deps.pluginStatusRegistry?.clear(agentId)],
      ['notification handlers', () => this.deps.notificationRouter.unregisterByOwner(agentId)],
    ];
    runReleaseSteps(agentId, steps, log, 'tool-runtime');
  }

  /**
   * Close the plugin's own database pool. Bounded and never throwing (#2733):
   * closing the pool waits for every client the plugin still holds (a
   * transaction that hangs), and every later lifecycle call of this id waits
   * for this one.
   */
  private async releaseDatabase(agentId: string): Promise<void> {
    const databases = this.deps.blueprintDatabase;
    if (!databases) return;
    const timeoutMs = this.deps.closeTimeoutMs ?? CLOSE_TIMEOUT_MS;
    try {
      await withTimeout(
        Promise.resolve().then(() => databases.release(agentId)),
        timeoutMs,
        `timed out after ${String(timeoutMs / 1000)}s`,
      );
    } catch (err) {
      this.log(
        `[tool-runtime] releasing the database of ${agentId} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  isActive(agentId: string): boolean {
    return this.active.has(agentId);
  }

  activeIds(): string[] {
    return Array.from(this.active.keys());
  }

  /** A data-only package is active once it is in the catalog: no code, no
   *  context, nothing to close. */
  private async activateDataOnly(catalogEntry: PluginCatalogEntry, packagePath: string): Promise<void> {
    const log = this.deps.log ?? ((m) => console.log(m));
    const agentId = catalogEntry.plugin.id;
    this.active.set(agentId, { agentId, handle: { close: async () => {} }, extDisposes: [] });
    try {
      await this.deps.registry.markActivationSucceeded(agentId);
    } catch (err) {
      log(
        `[tool-runtime] registry markActivationSucceeded FAILED for ${agentId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (this.deps.onActivated) {
      try {
        await this.deps.onActivated(catalogEntry, packagePath);
      } catch (err) {
        log(
          `[tool-runtime] onActivated hook FAILED for ${agentId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    log(`[tool-runtime] ACTIVATED ${agentId} (${catalogEntry.plugin.kind}, data only)`);
  }

  private resolvePackagePath(agentId: string): string | undefined {
    const uploaded = this.deps.uploadedStore.get(agentId);
    if (uploaded) return uploaded.path;
    return this.deps.builtInStore?.get(agentId)?.path;
  }
}

function extractEntryPath(entry: PluginCatalogEntry): string | undefined {
  const manifest = entry.manifest as Record<string, unknown> | undefined;
  const lifecycle = manifest?.['lifecycle'] as Record<string, unknown> | undefined;
  const raw = lifecycle?.['entry'];
  return typeof raw === 'string' && raw.length > 0 ? raw : undefined;
}

