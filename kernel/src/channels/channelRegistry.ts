import { createPluginContext } from '../platform/pluginContext.js';
import {
  assertConductorOnlyAccepted,
  recordConductorOnlyAccepted,
  UpdateConfirmationRequiredError,
} from '../plugins/conductorOnlyAcceptance.js';
import type { PluginKernelCapabilityGrantStore } from '../platform/pluginKernelCapabilityGrantStore.js';
import { pruneUndeclaredDirectMessageGrant, type DirectMessageGrantStore } from './adminDirectSend/grantStore.js';
import { pruneUndeclaredKernelCapabilityGrants } from '../platform/pluginKernelCapabilityGrants.js';
import type { PluginSqlGrantStore } from '../platform/pluginSqlGrantStore.js';
import { readSqlGrant, runDeclaredSqlBoot } from '../plugins/pluginSqlBoot.js';
import { knownPluginIds, recordPersonDataDeclarations } from '../platform/pluginPersonData.js';
import type { PersonDataDeclarationStore } from '../platform/personDataDeclarationStore.js';
import { ChannelTypeClaims, scopeCoreApiToChannel } from './scopedCoreApi.js';
import { eventEmitIds } from '../platform/eventCatalogRegistry.js';
import type { EventCatalogRegistry } from '../platform/eventCatalogRegistry.js';
import type { PluginRouteRegistry } from '../platform/pluginRouteRegistry.js';
import { claimDeclaredPublicPaths } from '../platform/publicPathClaim.js';
import type { PublicPathGrantRegistry } from '../platform/publicPathGrants.js';
import type { PublicPathGrantStore } from '../platform/publicPathGrantStore.js';
import type { NotificationRouter } from '../platform/notificationRouter.js';
import type { PluginStatusRegistry } from '../platform/pluginStatusRegistry.js';
import type { UiRouteCatalog } from '../platform/uiRouteCatalog.js';
import type { ServiceRegistry } from '../platform/serviceRegistry.js';
import {
  recordActivationSuccess,
  type InstalledRegistry,
} from '../plugins/installedRegistry.js';
import type { JobScheduler } from '../plugins/jobScheduler.js';
import type { PluginCatalog } from '../plugins/manifestLoader.js';
import type { SecretVault } from '../secrets/vault.js';
import type { NativeToolRegistry } from '@idaria/orchestrator';
import type { AdminSessionAccessor } from '@idaria/plugin-api';

import type {
  ChannelHandle,
  ChannelPlugin,
  ChannelPluginResolver,
  ChannelRegistry,
  CoreApi,
} from '@idaria/channel-sdk';
import type { ExpressRouteRegistry } from './routeRegistry.js';
import type { WebSocketRegistry } from './webSocketRegistry.js';
import type { ChatRosterRegistry } from './rosterRegistry.js';
import type { PeopleDirectoryRegistry } from './peopleDirectoryRegistry.js';
import type { TargetedSendRegistry } from './targetedSendRegistry.js';
import type { ChatSendRegistry } from './chatSendRegistry.js';
import { describeActivationFailure } from '../plugins/activationFailure.js';
import type { KernelBuiltMarker } from '@idaria/orchestrator/dist/kernelBuilt.js';
import {
  ActivationNotAllowedError,
  ActivationLeases,
  closeWithin,
  CLOSE_TIMEOUT_MS,
  runReleaseSteps,
  settleActivation,
  type ActivationLease,
  type ReleaseStep,
} from '../plugins/activationLease.js';

/**
 * Runtime registry for installed channel packages. At kernel startup it
 * walks the installed-registry, picks every entry whose catalog-manifest
 * declares `kind: channel`, and calls `activate()` on the corresponding
 * ChannelPlugin (looked up via the resolver). Handles are retained so a
 * later deactivate / uninstall can `close()` them cleanly.
 *
 * v1 scope: fixed-imports resolver (see `FixedChannelPluginResolver` below).
 * Dynamic load/unload from tarballs arrives with Slice 2.5.
 */
export interface ChannelRegistryDeps {
  /** ADR 0447 rule 2 — the kernel's marker, handed by `src/index.ts` (kernel wiring only). */
  readonly markKernelBuilt?: KernelBuiltMarker;
  catalog: PluginCatalog;
  installedRegistry: InstalledRegistry;
  vault: SecretVault;
  serviceRegistry: ServiceRegistry;
  nativeToolRegistry: NativeToolRegistry;
  pluginRouteRegistry: PluginRouteRegistry;
  /** Epic #470 C4 / H1 — claims for a channel's `permissions.public_paths`
   *  (S3-G: Teams' Hub/Tab-Config under `/p/channel-teams`). Optional; absent
   *  means nothing is claimed and every route stays behind the session gate. */
  publicPathGrants?: PublicPathGrantRegistry;
  publicPathGrantStore?: PublicPathGrantStore;
  corePublicPaths?: readonly RegExp[];
  notificationRouter: NotificationRouter;
  uiRouteCatalog: UiRouteCatalog;
  jobScheduler: JobScheduler;
  /** Spec 004 — key + origin for the `ctx.flows` toolkit (optional in tests). */
  flowSigningKey?: Uint8Array;
  flowPublicBaseUrl?: string;
  /** Spec 004 — backing store for `ctx.status`; cleared on deactivate. */
  pluginStatusRegistry?: PluginStatusRegistry;
  /** Issue #438 follow-up — kernel-published `ctx.adminSession`, threaded
   *  straight into every `createPluginContext`. Optional so narrow test
   *  contexts can omit it (an admin router relying on it then fails closed).
   *  This is how `@idaria/channel-api`'s `/admin/keys` router — a channel
   *  plugin — gets a real admin-session check. */
  adminSession?: AdminSessionAccessor;
  /**
   * US4 event-emit catalog. A channel plugin that declares `event_emit` capabilities (e.g. Teams
   * emitting `teams.message.posted`) has them registered here on activate, so `ctx.events.emit` is
   * allowed (deny-by-default otherwise) and the Conductor event-trigger picker lists them, as the
   * tool runtime does.
   */
  eventCatalogRegistry?: EventCatalogRegistry;
  resolver: ChannelPluginResolver;
  /**
   * idaria#838 / ADR-0050 — the administrator's `permissions.sql` grants. A
   * channel that declares `permissions.sql` (Teams) gets `ctx.sql` and its
   * migrations applied before `activate()` only when granted, exactly as in
   * the tool runtime. Absent (tests, no database): every channel is
   * ungranted and no migration runs.
   */
  sqlGrantStore?: PluginSqlGrantStore;
  /** ADR 0426 — where a channel's person-data declaration is stored. */
  personDataDeclarationStore?: PersonDataDeclarationStore;
  /** ADR-0407 — administrator grants of kernel capabilities without an agent:
   *  handed to the plugin's context (read per call) and cleaned up at
   *  activation for capabilities the installed manifest no longer declares. */
  kernelCapabilityGrantStore?: PluginKernelCapabilityGrantStore;
  /** ADR-0420 — narrowed to the declaration at activation. */
  directMessageGrantStore?: DirectMessageGrantStore;
  /** The installed package root of a channel, where its migrations live. */
  packagePathOf?: (agentId: string) => string | undefined;
  coreApi: CoreApi;
  routes: ExpressRouteRegistry;
  /** Optional — WebSocket lifecycle mirror of `routes` (idaria UI canvas). */
  webSockets?: WebSocketRegistry;
  /** #330 B1 — optional group-chat registries; deactivation drops the
   *  channel's roster + targeted-send contributions like routes/webSockets. */
  rosterRegistry?: ChatRosterRegistry;
  peopleDirectories?: PeopleDirectoryRegistry;
  /** ADR-0300 — directory sources a channel contributed, dropped on deactivation. */
  directories?: { unregisterChannel(channelId: string): void };
  /** ADR 0446 — the `channelDirectoryRegistry@1` entries; a plugin's go when it deactivates. */
  channelKeyDirectories?: { unregisterPlugin(originPluginId: string): void };
  targetedSends?: TargetedSendRegistry;
  chatSends?: ChatSendRegistry;
  /** #2043 — readiness providers and meeting sources, dropped the same way. */
  readinessProviders?: { unregisterChannel(channelId: string): void };
  meetingSources?: { unregisterChannel(channelId: string): void };
  /** Spec 2042 §5.3 — per-agent bots, dropped the same way. */
  agentIdentities?: { unregisterChannel(channelId: string): void };
  /** The default bot of a channel without identity provider, dropped the same way. */
  defaultChannelKeys?: { unregisterChannel(channelId: string): void };
  /** ADR-0386 — co-invite providers, dropped the same way. */
  coInvites?: { unregisterChannel(channelId: string): void };
  /** How long a channel's `activate()` may take before it counts as failed and
   *  is rolled back. Default {@link CHANNEL_ACTIVATE_TIMEOUT_MS}. */
  activateTimeoutMs?: number;
  /** How long a channel's `close()` may take. Default {@link CLOSE_TIMEOUT_MS}. */
  closeTimeoutMs?: number;
  /**
   * ADR 0448 — asked right before an activation starts. `false` refuses it:
   * the plugin is being uninstalled or is not installed any more. Absent:
   * every activation is allowed.
   */
  mayActivate?: (pluginId: string) => boolean;
}

/**
 * ADR 0448 — a channel's `activate()` that does not settle in this time fails
 * and is rolled back; its context is revoked, so a late call registers
 * nothing. Longer than the tool runtime's 10 s: a channel connects to its
 * platform (bot registration, socket handshake) while it activates.
 */
export const CHANNEL_ACTIVATE_TIMEOUT_MS = 30_000;

const log = (message: string): void => console.warn(message);

export class DefaultChannelRegistry implements ChannelRegistry {
  private readonly handles = new Map<string, ChannelHandle>();
  /** Activations in progress, per id: a second call joins the running one, so
   *  the rollback of a failed activation never meets a live instance. */
  private readonly activating = new Map<string, Promise<void>>();
  /** #2733 — deactivations in progress, per id: an activation waits for it, a
   *  second deactivation joins it, so the two never overlap for one id. */
  private readonly deactivating = new Map<string, Promise<void>>();
  /** ADR 0448 — the lease of the running or active activation, per id. */
  private readonly leases = new ActivationLeases();
  /** #2043 — which channel plugin acts for which channel type. */
  private readonly channelTypeClaims = new ChannelTypeClaims();

  /** ADR 0447 rule 2 — the kernel's marker, held where no member reaches it. */
  readonly #markKernelBuilt: KernelBuiltMarker | undefined;
  private readonly deps: Omit<ChannelRegistryDeps, 'markKernelBuilt'>;

  constructor(deps: ChannelRegistryDeps) {
    const { markKernelBuilt, ...rest } = deps;
    this.deps = rest;
    this.#markKernelBuilt = markKernelBuilt;
  }

  async activateAllInstalled(): Promise<void> {
    for (const entry of this.deps.installedRegistry.list()) {
      const plugin = this.deps.catalog.get(entry.id);
      if (!plugin || plugin.plugin.kind !== 'channel') continue;
      try {
        await this.activate(entry.id);
        // #1452 — `activate()` warns and returns when the resolver yields no
        // usable ChannelPlugin, so a normal return is not proof the channel is
        // up. Ask the handle map instead.
        if (!this.isActive(entry.id)) {
          throw new Error(
            `the package exports no usable ChannelPlugin (resolver returned nothing for ${entry.id})`,
          );
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(
          `[channels] failed to activate ${entry.id}:`,
          message,
        );
        // #1452 — write it down. This runtime used to record nothing at all,
        // which is why `kind: channel` had no circuit breaker and a dead
        // channel kept reading `active`. Deliberately `markActivationFailed`
        // alone, no explicit status flip: at boot the threshold is the right
        // policy (a transient infra outage must not latch the entry on the
        // first try), exactly as the tool runtime's boot loop does it.
        // The administrator-triggered seams flip immediately instead.
        try {
          // ADR-0423 — waiting for the administrator is no transient failure:
          // blocked at once, as in the tool runtime.
          if (err instanceof UpdateConfirmationRequiredError) {
            await this.deps.installedRegistry.markActivationBlocked(entry.id, describeActivationFailure(err));
          } else {
            await this.deps.installedRegistry.markActivationFailed(
              entry.id,
              describeActivationFailure(err),
              entry.unresolved_requires,
            );
          }
        } catch (regErr) {
          console.error(
            `[channels] registry markActivationFailed FAILED for ${entry.id}:`,
            regErr instanceof Error ? regErr.message : String(regErr),
          );
        }
      }
    }
  }

  activate(agentId: string): Promise<void> {
    // #2733 — after a deactivation of the same id that is still closing: its
    // release by plugin id must not meet this activation's registrations.
    const closing = this.deactivating.get(agentId);
    if (closing) return closing.then(() => this.activate(agentId));
    if (this.handles.has(agentId)) return Promise.resolve();
    const running = this.activating.get(agentId);
    if (running) return running;
    // ADR 0448 — after the wait above, so a restart an uninstall overtook
    // stops here. An activation already running is the uninstall's to take down.
    if (this.deps.mayActivate?.(agentId) === false) {
      return Promise.reject(new ActivationNotAllowedError(agentId));
    }
    const lease = this.leases.begin(agentId);
    const activation = this.activateOnce(agentId, lease)
      .then((active) => {
        // Nothing came up (no ChannelPlugin): the lease ends with the call.
        if (!active) this.leases.revoke(lease, 'not activated');
      })
      .catch((err: unknown) => {
        if (!this.handles.has(agentId)) this.leases.revoke(lease, 'failed');
        throw err;
      })
      .finally(() => {
        this.activating.delete(agentId);
      });
    this.activating.set(agentId, activation);
    return activation;
  }

  /** `true` once the channel is up; `false` when there was nothing to run. */
  private async activateOnce(agentId: string, lease: ActivationLease): Promise<boolean> {

    const catalogEntry = this.deps.catalog.get(agentId);
    if (!catalogEntry || catalogEntry.plugin.kind !== 'channel') {
      throw new Error(`channel not in catalog: ${agentId}`);
    }

    // ADR-0423 — a dropped `conductor_only` flag waits for the administrator, as
    // in the tool runtime (before the resolver imports the package: no plugin code runs).
    assertConductorOnlyAccepted(this.deps.installedRegistry, agentId, catalogEntry.plugin);

    // Phase 5B: resolver may be sync (FixedChannelPluginResolver) or async
    // (DynamicChannelPluginResolver — dynamic-imports dist/plugin.js).
    // `await` accepts both shapes.
    const impl: ChannelPlugin | undefined = await this.deps.resolver.resolve(
      agentId,
    );
    if (!impl) {
      // Manifest lists the channel but the core has no code for it yet.
      // Expected during Slice 2.2 (scaffold without concrete channels).
      console.warn(
        `[channels] no ChannelPlugin implementation registered for ${agentId} — manifest loaded, runtime skipped (expected until Slice 2.3)`,
      );
      return false;
    }

    // idaria#838 — the same database steps as the tool runtime: read the
    // grant before the context exists, run handoff and migrations before
    // `activate()` (pluginSqlBoot.ts, ADR-0050).
    const declaredSql = catalogEntry?.plugin.permissions_summary?.sql;
    const packageRoot = this.deps.packagePathOf?.(agentId);
    const sqlGranted =
      packageRoot !== undefined &&
      (await readSqlGrant({
        agentId,
        declaredSql,
        sqlGrantStore: this.deps.sqlGrantStore,
        log: (m) => console.log(m),
        tag: 'channels',
      }));

    await pruneUndeclaredKernelCapabilityGrants({
      pluginId: agentId,
      declared: this.deps.catalog.get(agentId)?.plugin.permissions_summary.kernel_capabilities ?? [],
      store: this.deps.kernelCapabilityGrantStore,
      log: (m) => console.log(m),
      tag: 'channels',
    });
    // ADR-0420 — likewise for the direct-message grant.
    await pruneUndeclaredDirectMessageGrant({
      pluginId: agentId,
      declaredChannels: this.deps.catalog.get(agentId)?.plugin.permissions_summary.direct_messages?.channels,
      store: this.deps.directMessageGrantStore,
      log: (m) => console.log(m),
      tag: '[channels]',
    });
    const ctx = createPluginContext({
      ...(this.#markKernelBuilt ? { markKernelBuilt: this.#markKernelBuilt } : {}),
      agentId,
      ...(this.deps.kernelCapabilityGrantStore
        ? { kernelCapabilityGrantStore: this.deps.kernelCapabilityGrantStore }
        : {}),
      vault: this.deps.vault,
      registry: this.deps.installedRegistry,
      catalog: this.deps.catalog,
      serviceRegistry: this.deps.serviceRegistry,
      sqlGranted,
      ...(packageRoot !== undefined ? { packageRoot } : {}),
      nativeToolRegistry: this.deps.nativeToolRegistry,
      routeRegistry: this.deps.pluginRouteRegistry,
      notificationRouter: this.deps.notificationRouter,
      uiRouteCatalog: this.deps.uiRouteCatalog,
      jobScheduler: this.deps.jobScheduler,
      flowSigningKey: this.deps.flowSigningKey,
      flowPublicBaseUrl: this.deps.flowPublicBaseUrl,
      pluginStatusRegistry: this.deps.pluginStatusRegistry,
      adminSession: this.deps.adminSession,
      activationLease: lease,
    });

    // #2043 — each channel gets the CoreApi bound to itself: what it emits
    // carries its own id and only its own channel type (`scopedCoreApi.ts`).
    // ADR 0448 — bound to this activation too: revoked with its lease.
    const coreApi = scopeCoreApiToChannel(this.deps.coreApi, agentId, this.channelTypeClaims, log, lease);
    // #3372 — as in the tool runtime: a public path another plugin holds is
    // refused before the migrations, without claiming anything.
    const pathConflict = this.deps.publicPathGrants?.conflictFor(
      agentId,
      catalogEntry.plugin.permissions_summary?.public_paths ?? [],
    );
    if (pathConflict) throw pathConflict;
    if (declaredSql && packageRoot !== undefined) {
      await runDeclaredSqlBoot({
        agentId,
        declaredSql,
        sql: ctx.sql,
        packageRoot,
        log: (m) => console.log(m),
        tag: 'channels',
      });
    }
    // ADR 0426 — the person-data declaration, as in the tool runtime.
    await recordPersonDataDeclarations({
      agentId,
      plugin: catalogEntry.plugin,
      store: this.deps.personDataDeclarationStore,
      log: (m) => console.log(m),
      tag: 'channels',
      knownPluginIds: () =>
        knownPluginIds({
          catalog: this.deps.catalog,
          ...(this.deps.sqlGrantStore ? { sqlGrants: this.deps.sqlGrantStore } : {}),
          ...(this.deps.personDataDeclarationStore ? { declarations: this.deps.personDataDeclarationStore } : {}),
        }),
    });
    let handle: ChannelHandle;
    try {
      // ADR 0448 — under a time bound. A throw or a timeout revokes the lease
      // first, so nothing the activation does later takes effect; a handle it
      // returns after the timeout is closed unless a newer activation of the
      // channel runs or is active by then.
      handle = await settleActivation({
        pluginId: agentId,
        lease,
        leases: this.leases,
        start: () => impl.activate(ctx, coreApi),
        timeoutMs: this.deps.activateTimeoutMs ?? CHANNEL_ACTIVATE_TIMEOUT_MS,
        // The timed-out lease is revoked and no longer current by then: a live
        // lease is a newer activation that runs or is active.
        newerActivationHolds: () => this.leases.isLive(agentId),
        log,
        tag: 'channels',
      });
    } catch (err) {
      // A channel that registered something and THEN threw never reaches
      // `handles`, so no later deactivate() would clean up: its channel-type
      // claims, directory entry, providers and routes would outlive it, and a
      // retry would meet its own leftovers. Roll back, as the tool runtime does.
      this.rollBackActivation(agentId, lease, err);
      throw err;
    }
    // S3-G — claim the declared public paths AFTER activate(), exactly like the
    // tool runtime; without the claim a granted `auth:'custom'` route is never
    // served (the public-path mount only dispatches to claimed prefixes).
    const grants = this.deps.publicPathGrants;
    if (grants) {
      try {
        await claimDeclaredPublicPaths(
          agentId,
          catalogEntry.plugin.permissions_summary?.public_paths ?? [],
          {
            grants,
            store: this.deps.publicPathGrantStore,
            corePublicPaths: this.deps.corePublicPaths,
            routeRegistry: this.deps.pluginRouteRegistry,
            log: (m) => console.log(m),
            tag: 'channels',
          },
        );
      } catch (err) {
        this.rollBackActivation(agentId, lease, err);
        // Still this activation's own: no newer one can start while it runs.
        await closeWithin(handle, CLOSE_TIMEOUT_MS, `close(${agentId})`).catch((closeErr: unknown) => {
          log(
            `[channels] closing ${agentId} after the failed public-path claim failed: ${closeErr instanceof Error ? closeErr.message : String(closeErr)}`,
          );
        });
        throw err;
      }
    }
    this.handles.set(agentId, handle);
    // Register declared event-emit ids (raw manifest `capabilities[].event_emit`) so the channel's
    // `ctx.events.emit(...)` passes the deny-by-default catalog gate and the events surface in the
    // Conductor trigger picker. No-op when the manifest declares none.
    const emitIds = eventEmitIds(catalogEntry.manifest);
    if (emitIds.length > 0) {
      this.deps.eventCatalogRegistry?.register(agentId, emitIds);
      console.log(`[channels] event-emit capabilities registered for ${agentId}: ${emitIds.join(', ')}`);
    }
    this.deps.routes.setActive(agentId, true);
    this.deps.webSockets?.setActive(agentId, true);
    // #1452 — the channel is up; say so in the registry. Mirrors
    // `toolPluginRuntime.activate`, which has always stamped its own success
    // here. Lifting a previous `errored` is part of it: a channel the update
    // seam flipped must stop reading failed once a version comes up. Contained
    // — a registry write must not undo an activation that already happened.
    try {
      await recordActivationSuccess(this.deps.installedRegistry, agentId);
      await recordConductorOnlyAccepted(this.deps.installedRegistry, agentId, catalogEntry.plugin);
    } catch (err) {
      console.error(
        `[channels] registry markActivationSucceeded FAILED for ${agentId}:`,
        err instanceof Error ? err.message : String(err),
      );
    }
    console.log(`[channels] ✓ activated ${agentId}`);
    return true;
  }

  deactivate(agentId: string): Promise<void> {
    const closing = this.deactivating.get(agentId);
    if (closing) return closing;
    const deactivation = this.deactivateOnce(agentId).finally(() => {
      this.deactivating.delete(agentId);
    });
    this.deactivating.set(agentId, deactivation);
    return deactivation;
  }

  private async deactivateOnce(agentId: string): Promise<void> {
    // #2733 — a hot swap or an uninstall during a running activation acts on
    // its outcome, not around it: wait for it to settle (its `activate()` is
    // time-bounded), then take down whatever came up. Its error is the
    // caller's of `activate()`, not ours.
    const running = this.activating.get(agentId);
    if (running) await running.catch(() => undefined);
    const lease = this.leases.currentOf(agentId);
    const handle = this.handles.get(agentId);
    this.releaseChannelContributions(agentId);
    // Drop the cached ChannelPlugin implementation BEFORE the rest of
    // teardown so an immediately-following re-activate (upgrade flow)
    // can never observe the stale module. Without this, the resolver's
    // agentId-keyed cache hands back the old dist/plugin.js even though
    // a newer version was just unpacked at /data/uploaded-packages/.
    this.deps.resolver.invalidate?.(agentId);
    if (handle) {
      this.handles.delete(agentId);
      try {
        // #2733 — bounded: every later activate() and deactivate() of this id
        // waits for this one, so a hanging close() would hold them for good.
        await closeWithin(handle, this.deps.closeTimeoutMs ?? CLOSE_TIMEOUT_MS, `close(${agentId})`);
        console.log(`[channels] · deactivated ${agentId}`);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(
          `[channels] error closing ${agentId}:`,
          message,
        );
      }
    }
    // ADR 0448 — revoked after close(), which may still use its context to
    // tear down. From here on nothing the old instance does registers, and
    // what it registered is released by plugin id, also what a close() forgot
    // (as the tool runtime does) and what it contributed while closing.
    if (lease) this.leases.revoke(lease, 'deactivated');
    this.releaseChannelContributions(agentId);
    this.releaseContextContributions(agentId);
  }

  /** ADR 0448 — whether an activation of the plugin runs or is active. A
   *  kernel service a channel plugin uses under a channel type asks this. */
  hasLiveActivation(channelId: string): boolean {
    return this.leases.isLive(channelId);
  }

  /**
   * What a channel contributed to the kernel's channel registries while it
   * was (being) activated: routes, sockets, providers, its channel-type
   * claims and directory entry, UI routes, status, event ids, public paths.
   * Shared by deactivate() and a failed activation. One step each, so a
   * failing step does not keep the others from running.
   */
  private releaseChannelContributions(agentId: string): string[] {
    const steps: ReleaseStep[] = [
      ['channel routes', () => this.deps.routes.deactivateChannel(agentId)],
      ['web sockets', () => this.deps.webSockets?.deactivateChannel(agentId)],
      // #330 B1 — drop this channel's roster + targeted-send contributions.
      ['roster providers', () => this.deps.rosterRegistry?.unregisterChannel(agentId)],
      ['people directories', () => this.deps.peopleDirectories?.unregisterChannel(agentId)],
      ['directory sources', () => this.deps.directories?.unregisterChannel(agentId)],
      ['channel directory entries', () => this.deps.channelKeyDirectories?.unregisterPlugin(agentId)],
      ['targeted-send providers', () => this.deps.targetedSends?.unregisterChannel(agentId)],
      ['chat-send providers', () => this.deps.chatSends?.unregisterChannel(agentId)],
      ['channel-type claims', () => this.channelTypeClaims.release(agentId)],
      ['readiness providers', () => this.deps.readinessProviders?.unregisterChannel(agentId)],
      ['meeting sources', () => this.deps.meetingSources?.unregisterChannel(agentId)],
      ['agent identities', () => this.deps.agentIdentities?.unregisterChannel(agentId)],
      ['default channel keys', () => this.deps.defaultChannelKeys?.unregisterChannel(agentId)],
      ['co-invite providers', () => this.deps.coInvites?.unregisterChannel(agentId)],
      // Fail-safe: drop any uiRoute descriptors this plugin published.
      // Plugin close() should dispose its own handles, but a leaked one
      // would otherwise outlive its plugin in the catalogue and surface
      // a stale entry in channel-teams' Hub + Tab-Config dropdown.
      ['ui routes', () => this.deps.uiRouteCatalog.disposeBySource(agentId)],
      ['status', () => this.deps.pluginStatusRegistry?.clear(agentId)],
      ['event ids', () => this.deps.eventCatalogRegistry?.unregister(agentId)],
      // S3-G — ownership goes with the plugin; re-activation claims again.
      ['public paths', () => this.deps.publicPathGrants?.releaseBySource(agentId)],
    ];
    return runReleaseSteps(agentId, steps, log, 'channels');
  }

  /**
   * What the plugin context handed out that a running plugin's close() would
   * dispose (`ctx.routes`, `ctx.services.provide`, `ctx.tools`, jobs,
   * `ctx.notifications.registerChannel`), released by plugin id. One step each.
   */
  private releaseContextContributions(agentId: string): string[] {
    const steps: ReleaseStep[] = [
      ['plugin routes', () => this.deps.pluginRouteRegistry.disposeBySource(agentId)],
      ['services', () => this.deps.serviceRegistry.disposeBySource(agentId)],
      ['tools', () => this.deps.nativeToolRegistry.unregisterBySource(agentId)],
      ['jobs', () => this.deps.jobScheduler.stopForPlugin(agentId)],
      // #2733 — keyed by channel type, so it needs the owner record.
      ['notification handlers', () => this.deps.notificationRouter.unregisterByOwner(agentId)],
    ];
    return runReleaseSteps(agentId, steps, log, 'channels');
  }

  /**
   * A failed activation leaves nothing behind: its lease is revoked (nothing
   * it does later registers), then what deactivate() releases, plus what the
   * context handed out, as in the tool runtime. Without it a retry fails on
   * its own leftovers ("duplicate provider", "duplicate native-tool name").
   * A failing step is logged next to the activation error, which is what
   * propagates.
   */
  private rollBackActivation(agentId: string, lease: ActivationLease, cause: unknown): void {
    this.leases.revoke(lease, 'rolled back');
    const failed = [...this.releaseChannelContributions(agentId), ...this.releaseContextContributions(agentId)];
    if (failed.length > 0) {
      console.error(
        `[channels] rollback after the failed activation of ${agentId} left ${failed.join(', ')} — activation error:`,
        cause instanceof Error ? cause.message : String(cause),
      );
    }
  }

  /**
   * The channel types an active channel plugin acts for: the ones it claimed
   * by registering a provider or emitting an event under them (`teams`,
   * `discord`). Empty for a plugin that claimed none (yet).
   */
  channelTypesOf(channelId: string): readonly string[] {
    return this.channelTypeClaims.typesOf(channelId);
  }

  /**
   * #2552 — whether `channelId` holds `channelType`, claiming it when nobody
   * does (ADR-0302: first claim wins). For a kernel service a channel plugin
   * uses under a channel type, as registering a provider claims one.
   */
  claimChannelType(channelId: string, channelType: string): boolean {
    // ADR 0448 — only a plugin whose activation runs or is active claims; the
    // late call of an ended activation holds nothing.
    if (!this.leases.isLive(channelId)) return false;
    return this.channelTypeClaims.claim(channelId, channelType);
  }

  /** The channel plugin that claimed `channelType`, if one did (ADR-0302). Never claims. */
  channelTypeOwner(channelType: string): string | undefined {
    return this.channelTypeClaims.ownerOf(channelType);
  }

  isActive(agentId: string): boolean {
    return this.handles.has(agentId);
  }

  activeIds(): string[] {
    return Array.from(this.handles.keys()).sort();
  }
}

// ---------------------------------------------------------------------------
// Fixed-imports resolver — swap for dynamic loader in Slice 2.5
// ---------------------------------------------------------------------------

/**
 * Static lookup of channel-id → ChannelPlugin implementation. Populate
 * entries as real channel packages land in the core. Slice 2.3 adds Teams;
 * Slice 2.4 adds Telegram; future slices swap this out for a dynamic loader
 * that reads `lifecycle.entry` from the catalog manifest and `import()`s.
 */
export class FixedChannelPluginResolver implements ChannelPluginResolver {
  private readonly impls = new Map<string, ChannelPlugin>();

  register(agentId: string, plugin: ChannelPlugin): void {
    this.impls.set(agentId, plugin);
  }

  resolve(agentId: string): ChannelPlugin | undefined {
    return this.impls.get(agentId);
  }

  registeredIds(): string[] {
    return Array.from(this.impls.keys()).sort();
  }
}
