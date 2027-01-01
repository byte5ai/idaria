import { extractFromJsonFile } from './setupJsonFile.js';
import { parseBooleanSetupValue, parseIntegerSetupValue } from './setupFieldValue.js';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';

import {
  parseCapabilityRef,
  PRIVACY_BYPASS_SCOPES_CONFIG_KEY,
  PRIVACY_MODE_CONFIG_KEY,
  PRIVACY_MODE_DEFAULT,
  PRIVACY_MODE_VALUES,
} from '@idaria/plugin-api';
import type { TemplateManifest } from '@idaria/conductor-core';

import type {
  ApiError,
  InstallActivationState,
  InstallJob,
  InstallJobState,
  InstallJobStep,
  InstallSetupField,
  InstallSetupSchema,
  SetupEnumOption,
} from '../api/admin-v1.js';
import { isInstallableKind } from '../api/admin-v1.js';
import type { PluginSqlGrantStore } from '../platform/pluginSqlGrantStore.js';
import type { PublicPathGrantStore } from '../platform/publicPathGrantStore.js';
import { cleanUpBindings, type AccessScopeGrantStore } from '../accessScopes/accessScopeGrantStore.js';
import type { AdminAuditLog } from '../auth/adminAuditLog.js';
import type { RunInTransaction, Transaction } from '../platform/transaction.js';
import { runStep } from '../platform/optionalTransaction.js';
import type { PluginKernelCapabilityGrantStore } from '../platform/pluginKernelCapabilityGrantStore.js';
import type { DirectMessageGrantStore } from '../channels/adminDirectSend/grantStore.js';
import type { PluginSandboxTeardown } from '../platform/pluginSandboxTeardown.js';
import type { SecretVault } from '../secrets/vault.js';
import {
  activationErrorCodeOf,
  describeActivationFailure,
  type ActivationFailure,
} from './activationFailure.js';
import {
  describeProviderCollision,
  findActiveProviderCollision,
  walkCapabilityInstallChain,
} from './capabilityResolver.js';
import {
  recordActivationFailure,
  recordActivationSuccess,
  type InstalledAgent,
  type InstalledRegistry,
} from './installedRegistry.js';
import type { BuiltInOptOutStore } from './builtInOptOuts.js';
import { checkCoreCompat } from './coreCompat.js';
import { checkPluginBoundary } from './pluginBoundary.js';
import { retiredKindInstallMessage } from './retiredPluginKinds.js';
import { readGrantGap } from './grantGap.js';
import { extractTemplateDeclarations } from './manifestLoader.js';
import { uninstallVoidsForceShielded } from './privacyPosture.js';
import type { PluginCatalog, PluginCatalogEntry } from './manifestLoader.js';
import { loadPluginTemplates } from './pluginTemplates.js';
import type { PluginTemplateRegistrar } from './pluginTemplates.js';
import {
  checkSetupFieldPattern,
  compileSetupPattern,
} from './setupFieldPattern.js';
import { enumOption, normalizeLocalized, resolveLocalized } from './manifestLocalized.js';
import { readSetupCatalogId } from './mcpDependencies.js';
import { checkMcpServerSetting, UUID_RE, type McpServerSettingSource } from './mcpServerSetting.js';
import type { PluginMcpToolGrantStore } from './pluginMcpToolGrants.js';

export interface AgentPluginBindingStore {
  deleteAgentPluginsForPlugin(pluginId: string, tx?: Transaction): Promise<number>;
}

/**
 * OM-95 — agent bindings are administrator consent and leave with the plugin.
 * Runtime reactivation must NOT invoke it: `onUninstall` fires on that path
 * too, and purging there would destroy grants the administrator never revoked.
 *
 * Exported and store-injected so it is also used for the bootstrap
 * auto-removals (#1070): `bootstrap.ts` drops a losing provider at four sites
 * (the memory self-heal, the #1053 embeddings conflict, the legacy-KG
 * migration and the KG conflict) and reports each id through
 * `BootstrapDeps.onPluginRemoved`. Those removals run before the agent runtime
 * store exists, so the host queues them in `pendingBindingPurge.ts` and calls
 * this function per id once the store is available.
 * Resolve the store lazily because the agent runtime can become available after
 * this service is constructed. Hosts without it have no binding store to clean;
 * lookup/query failures are best-effort and must never abort plugin removal.
 */
export async function purgePluginAgentBindings(
  pluginId: string,
  getStore?: () => AgentPluginBindingStore | undefined,
): Promise<void> {
  try {
    const removed = await getStore?.()?.deleteAgentPluginsForPlugin(pluginId);
    if (removed) {
      console.log(
        `[install] removed ${String(removed)} agent-plugin binding(s) for ${pluginId}`,
      );
    }
  } catch (err) {
    console.error(
      `[install] agent-plugin binding purge failed for ${pluginId}:`,
      err instanceof Error ? err.message : err,
    );
  }
}

export interface InstallServiceDeps {
  catalog: PluginCatalog;
  registry: InstalledRegistry;
  vault: SecretVault;
  /** #1507 — process env for the org privacy policy; defaults to
   *  `process.env`. Injectable for tests. */
  env?: NodeJS.ProcessEnv;
  /** Called after a successful `configure()` — e.g. to activate an uploaded
   *  plugin in its runtime. Errors in the hook do not cause the
   *  installation to be marked `failed`: registry entries are already
   *  persisted and the agent counts as installed. The caller must handle
   *  hook errors separately. */
  onInstalled?: (
    agentId: string,
    /** #1491 — `install` for a fresh install, `reactivate` for a runtime
     *  restart of an installed plugin. Only an install attaches the plugin to
     *  the default agent runtime; a reactivation must not re-attach a plugin
     *  the administrator detached. */
    reason: 'install' | 'reactivate',
  ) => Promise<void>;
  /**
   * #1860 — why `agentId` cannot be restarted in this process, or `undefined`
   * when it can. Asked before every reactivation; when it answers, the
   * plugin keeps running on its current instance, the reactivation is
   * recorded as pending a restart ({@link InstallService.restartPending}),
   * and nothing is torn down. Omitted: every plugin can be restarted.
   */
  reactivationBlocker?: (agentId: string) => string | undefined;
  /** Runtime teardown before uninstall or reactivation. The reason keeps
   *  consent-removal hooks from deleting grants during a runtime restart. */
  onUninstall?: (
    agentId: string,
    reason: 'uninstall' | 'reactivate',
  ) => Promise<void>;
  /** #478 — plugin-borne workflow templates. Resolves the conductor's
   *  composite-catalog registrar LAZILY: the conductor wires long after this
   *  service is constructed (same late-binding pattern as channelRegistryRef
   *  in src/index.ts). The install-time VALIDATION gate runs regardless —
   *  only the catalog registration is skipped when no registrar is wired
   *  (boot re-registers via registerInstalledPluginTemplates). */
  conductorTemplates?: () => PluginTemplateRegistrar | undefined;
  /**
   * Epic #470 C16 / B6 — administrator consent that must not outlive the plugin.
   *
   * B6 in the epic's design notes: the per-plugin grant tables were never
   * cleaned on uninstall, so a plugin that re-claimed a used id silently
   * inherited the previous one's consent. For `plugin_public_path_grants` that
   * means inheriting an UNAUTHENTICATED surface; for `plugin_sql_grants` it
   * means inheriting the administrator's database and a ledger table full of another
   * package's migration history. Neither is something the administrator agreed to.
   *
   * Both are optional so existing wiring (and every test) keeps compiling; a
   * deployment without a database has no rows to clean either way. Failures are
   * logged and swallowed for the same reason `vault.purge` failures are: the
   * uninstall itself must complete, and a surviving row is visible in the
   * grants panel where a half-uninstalled plugin would not be.
   *
   * `plugin_mcp_grants` (migration 0012) is deliberately absent: nothing in
   * `src/` reads or writes that table today, so there is no store to call and
   * no consent that could be inherited through it. It joins this list the day
   * it gets a reader.
   */
  publicPathGrantStore?: PublicPathGrantStore;
  sqlGrantStore?: PluginSqlGrantStore;
  /** ADR-0407 — kernel capabilities granted without an agent; purged on
   *  uninstall so a reinstall is asked again. */
  kernelCapabilityGrantStore?: PluginKernelCapabilityGrantStore;
  /** ADR 0424 — access-scope bindings; purged on uninstall and dropped before
   *  a fresh install, so a reinstall is bound again. */
  accessScopeGrantStore?: AccessScopeGrantStore;
  /** ADR 0424 — where a removed binding is recorded (late-bound). */
  audit?: () => Pick<AdminAuditLog, 'record'> | undefined;
  /** ADR 0482 — the clean-up rows of a fresh install, and the purge rows of
   *  an uninstall with their audit rows, each commit as one step. Late-bound
   *  like the stores (the pool is published after plugins activate);
   *  `undefined` (no database): the writes run as before. */
  transaction?: () => RunInTransaction | undefined;
  /** ADR-0420 — removed at uninstall and before a fresh install. */
  directMessageGrantStore?: DirectMessageGrantStore;
  /** #2522 — removes the plugin's own sandbox (`plugin:<id>`, ADR-0407) on a
   *  real uninstall. Best effort; never throws. */
  tearDownPluginSandbox?: PluginSandboxTeardown;
  /** Whether a consent change of the plugin is being applied right now. An
   *  uninstall is refused meanwhile: its grant purge commits before the
   *  plugin is gone, and a consent step that commits after it would leave a
   *  grant behind the uninstall. */
  consentInFlight?: (agentId: string) => boolean;
  /** #2574 (ADR 0425, D4) — whether an earlier installation of the plugin
   *  left SQL data. Marks a missing SQL grant in `activation_state` with
   *  `existing_data: true`, so the grant is known to need `adopt_existing_data`. */
  hasLeftoverSqlData?: (pluginId: string) => Promise<boolean>;
  /** OM-95 — late-resolved agent runtime config store. Bindings are purged only
   *  on real uninstall; `onUninstall` also runs during `reactivate()`. */
  agentPluginBindingStore?: () => AgentPluginBindingStore | undefined;
  /** #2088 — after a real uninstall, once the registry entry is gone. A
   *  failure is logged; the uninstall is complete. */
  onUninstalled?: (agentId: string) => Promise<void>;
  /** ADR 0446 — what a later data purge needs of the installed entry (the
   *  object key prefix from the plugin's own setup field), recorded before
   *  anything is torn down. A failed write refuses the uninstall
   *  (`install.write_failed`, 503), so the purge never reads less than the
   *  plugin wrote under. */
  recordKeptData?: (agentId: string, config: Readonly<Record<string, unknown>>) => Promise<void>;
  /** #1481 — uninstalling a package that ships in the image records the id
   *  here so the boot seeders stop re-installing it; installing it again
   *  clears the mark. Optional: without it built-ins come back at boot. */
  builtInOptOuts?: BuiltInOptOutStore;
  /**
   * This host's `@idaria/plugin-api` version, which a plugin's `compat.core`
   * must admit. Default: read from the installed package (coreCompat.ts).
   * Tests pin it.
   */
  hostPluginApiVersion?: string;
  /** ADR-0418 — server registry for `mcp_server` setup fields. Absent: such
   *  a field accepts no value (fail closed). */
  mcpServerSettingSource?: McpServerSettingSource;
  /** ADR-0418 — plugin MCP grants with a tool list, for `missing[]`. */
  mcpToolGrantStore?: PluginMcpToolGrantStore;
}

/**
 * #825 — terminal states in which the plugin IS installed.
 *
 * `active` and `errored` differ in whether the plugin came up, not in whether
 * it is installed, so every guard that asks "is this job done and the plugin on
 * disk?" must accept both. Written as one predicate because the two call sites
 * that ask (`cancel`, `uninstall`) got it wrong in opposite directions when the
 * check was an inline `=== 'active'`.
 */
function isInstalledTerminal(state: InstallJobState): boolean {
  return state === 'active' || state === 'errored';
}

/**
 * Service layer for the install flow. HTTP routes delegate to this; the
 * business logic (validation, vault/registry writes, state transitions)
 * lives here, so we can call it from tests or future CLIs without touching
 * Express.
 *
 * Slice 1.2a scope: synchronous jobs with two meaningful states —
 * `awaiting_config` after creation, and a terminal state after configure.
 * SSE progress, persistent jobs, and self-test hooks arrive in 1.2b.
 *
 * #825 — that terminal state is `active` or `errored` depending on whether the
 * plugin ACTIVATED, not merely on whether the writes landed. See
 * `finishInstall`.
 *
 * #1494 — a validation failure (`install.validation_failed`) is NOT terminal.
 * It is the one refusal the administrator fixes in the same form, so the job goes
 * back to `awaiting_config` with the field errors on `error`, and the
 * corrected submit configures the same job. It used to `fail()` the job,
 * which made every corrected submit a 409 `install.wrong_state`.
 */
export class InstallService {
  private readonly jobs = new Map<string, InstallJob>();
  /** #1860 — plugins whose reactivation was deferred to the next start.
   *  Process-local on purpose: the restart that applies the values clears it. */
  private readonly deferredUntilRestart = new Set<string>();
  /** ADR 0448 — uninstalls in progress, until the registry entry is gone: no
   *  activation starts meanwhile, and a second uninstall joins the first. */
  private readonly uninstalling = new Map<string, Promise<void>>();

  constructor(private readonly deps: InstallServiceDeps) {}

  // -------------------------------------------------------------------------
  // Create — derives the setup schema from the plugin manifest
  // -------------------------------------------------------------------------

  /**
   * `opts.confirmedBlueprint` (#2088): the administrator's explicit confirmation
   * that a new kind of agent is added. Required for a plugin of kind
   * `blueprint`, ignored for every other kind.
   */
  create(pluginId: string, opts: { readonly confirmedBlueprint?: boolean } = {}): InstallJob {
    const entry = this.assertInstallable(pluginId, opts);
    const setupSchema = extractSetupSchema(entry);

    const now = new Date().toISOString();
    const job: InstallJob = {
      id: randomUUID(),
      plugin_id: pluginId,
      plugin_version: entry.plugin.version,
      state: 'awaiting_config',
      current_step: 'Warte auf Konfiguration',
      step_code: 'awaiting_config',
      error: null,
      setup_schema: setupSchema,
      activation_state: null,
      created_at: now,
      updated_at: now,
    };
    this.jobs.set(job.id, job);
    return job;
  }

  /**
   * Every gate `create` applies, without creating a job. #2650 (ADR 0441):
   * the install route runs these first, then asks about kept data, so the
   * kept-data question never comes before a refusal the administrator could not
   * get past anyway. Throws `InstallError`; returns the catalog entry.
   */
  assertInstallable(
    pluginId: string,
    opts: { readonly confirmedBlueprint?: boolean } = {},
  ): PluginCatalogEntry {
    const entry = this.deps.catalog.get(pluginId);
    if (!entry) {
      // ADR 0458 — a package in the store whose kind is gone has no catalog
      // entry. It is refused by name instead of reading as "no such plugin".
      const retired = this.deps.catalog.retiredKindOf(pluginId);
      if (retired) {
        throw new InstallError('install.retired_kind', retiredKindInstallMessage(pluginId, retired), 422, {
          kind: retired.kind,
        });
      }
      // ADR 0460, ADR 0461, ADR 0462 — so is a package whose manifest still
      // uses a retired name: the refusal says what to change in it.
      const retiredName = this.deps.catalog.retiredManifestNameOf?.(pluginId);
      if (retiredName) {
        throw new InstallError(`install.${retiredName.reason}`, retiredName.message, 422, {
          field: retiredName.field,
          name: retiredName.name,
          ...(retiredName.renamedTo === undefined ? {} : { renamed_to: retiredName.renamedTo }),
        });
      }
      throw new InstallError(
        'store.plugin_not_found',
        `no plugin with id '${pluginId}'`,
        404,
      );
    }

    if (this.deps.registry.has(pluginId)) {
      throw new InstallError(
        'install.already_installed',
        `plugin '${pluginId}' is already installed; uninstall first`,
        409,
      );
    }

    if (entry.plugin.install_state === 'incompatible') {
      throw new InstallError(
        'install.blocked',
        entry.plugin.incompatibility_reasons?.join('; ') ??
          'plugin is marked incompatible',
        409,
      );
    }

    // compat.core gate: the plugin links against THIS host's
    // @idaria/plugin-api at runtime, so a range that excludes it means the
    // plugin may not even load. Also covers a package uploaded before the
    // ingest-time check (PackageUploadService) existed.
    const coreRefusal = checkCoreCompat(entry.plugin, this.deps.hostPluginApiVersion);
    if (coreRefusal) {
      throw new InstallError('install.incompatible_core', coreRefusal.message, 409, {
        compat_core: coreRefusal.compat_core,
        host_plugin_api: coreRefusal.host_plugin_api,
      });
    }

    // Spec 2042 §5.10, criterion 15 — the kind `agent` is retired: never
    // installed anew. A package uploaded before the boundary existed may
    // still sit in the store; it stays there, uninstalled.
    if (!isInstallableKind(entry.plugin.kind)) {
      throw new InstallError(
        'install.retired_kind',
        `'${pluginId}' is of the retired kind 'agent'; a plugin delivers capabilities and may ship agent templates, never an agent of its own`,
        422,
        { kind: entry.plugin.kind },
      );
    }

    // Spec 2042 §5.10, criterion 15 — nor does an identity or speaker of its
    // own come in at install. Ingest refuses such a package, but one uploaded
    // before the boundary existed may still sit in the store. Packages that
    // ship in the image are kernel code and not checked here.
    if (entry.origin !== 'bundled') {
      const boundary = checkPluginBoundary({
        pluginId,
        kind: entry.plugin.kind,
        manifest: entry.manifest,
        hasAgentMd: hasAgentMdFile(entry.source_path),
      });
      if (boundary) {
        throw new InstallError('install.identity_declared', boundary.message, 422, { ...boundary.params });
      }
    }

    // #2088 — a blueprint plugin adds a new kind of agent to the instance:
    // what agents of it may do and never get is decided by its descriptor,
    // not by per-agent grants. That is installed only on an explicit
    // confirmation, and the refusal carries what is being confirmed so the
    // UI shows exactly the descriptor the kernel will enforce.
    if (entry.plugin.kind === 'blueprint' && opts.confirmedBlueprint !== true) {
      throw new InstallError(
        'install.blueprint_confirmation_required',
        `'${pluginId}' adds the agent blueprint '${entry.plugin.blueprint?.id ?? '?'}' to this instance; confirm the install explicitly`,
        409,
        { blueprint: entry.plugin.blueprint ?? null },
      );
    }
    // Spec 2042 §5.10 — a system function is infrastructure of idaria itself;
    // it is installed on an explicit confirmation, like a blueprint. The
    // same flag carries both confirmations: the administrator confirmed exactly
    // the kind the refusal named.
    if (entry.plugin.kind === 'system-function' && opts.confirmedBlueprint !== true) {
      throw new InstallError(
        'install.system_function_confirmation_required',
        `'${pluginId}' is a system function (infrastructure of idaria itself); confirm the install explicitly`,
        409,
        { kind: entry.plugin.kind },
      );
    }

    // Dependency gate: every parent in depends_on must already be installed.
    // The UI can chain installs, but the service stays strict — it refuses a
    // job that would leave a dangling reference.
    const missingParents = entry.plugin.depends_on.filter(
      (parentId) => !this.deps.registry.has(parentId),
    );
    if (missingParents.length > 0) {
      throw new InstallError(
        'install.missing_dependencies',
        `plugin requires these parents to be installed first: ${missingParents.join(', ')}`,
        409,
        // #1973 — the drawer names them; the message alone is replaced by
        // the localized help line.
        { missing: missingParents },
      );
    }

    // Provider-collision gate: if the candidate's `provides` overlaps a
    // `<name>@<major>` already published by an active installed plugin,
    // refuse the install. Without this gate the registry can persist two
    // active providers for the same capability — boot then crashes in
    // `buildProviderIndex` (capabilityResolver.ts) with no automatic
    // recovery, because the kernel has no administrator-intent signal to pick
    // a winner. The administrator must uninstall the existing provider first.
    const collision = findActiveProviderCollision(
      pluginId,
      this.deps.catalog,
      this.deps.registry,
    );
    if (collision) {
      throw new InstallError(
        'install.capability_already_provided',
        describeProviderCollision(collision),
        409,
        collision,
      );
    }

    // Capability gate: walk the requires-chain transitively against the
    // catalog and reject if any cap lacks an active provider. The
    // response carries `details.available_providers` so the admin
    // wizard can do a single chained install (provider(s) → target) in
    // topo-order. Server-side and complete — frontend never recomputes
    // the chain.
    const chain = walkCapabilityInstallChain(
      pluginId,
      this.deps.catalog,
      this.deps.registry,
    );
    if (chain.unresolved_requires.length > 0) {
      throw new InstallError(
        'install.missing_capability',
        `plugin requires capabilities not yet provided: ${chain.unresolved_requires.join(', ')}`,
        409,
        chain,
      );
    }
    return entry;
  }

  // -------------------------------------------------------------------------
  // Get
  // -------------------------------------------------------------------------

  get(jobId: string): InstallJob {
    const job = this.jobs.get(jobId);
    if (!job) {
      throw new InstallError(
        'install.job_not_found',
        `no job with id '${jobId}'`,
        404,
      );
    }
    return job;
  }

  // -------------------------------------------------------------------------
  // Configure — validates, splits secrets vs config, persists, activates
  // -------------------------------------------------------------------------

  async configure(
    jobId: string,
    values: Record<string, unknown>,
    jsonFiles?: Record<string, string>,
  ): Promise<InstallJob> {
    const job = this.get(jobId);

    if (job.state !== 'awaiting_config') {
      throw new InstallError(
        'install.wrong_state',
        `job is in state '${job.state}', expected 'awaiting_config'`,
        409,
      );
    }

    const schema = job.setup_schema;
    if (!schema) {
      throw new InstallError(
        'install.no_schema',
        'job has no setup_schema — cannot configure',
        500,
      );
    }

    // #1494 — the field errors of a previous, rejected submit are stale now.
    job.error = null;
    this.transition(job, 'configuring', 'Validiere Eingaben', 'validating');

    // #603 (OM-17) — a `json_file` upload submitted WITH the install form. The
    // parse happens HERE, per the platform doctrine on the post-install
    // `secrets/from-json` route: a client that decides which bytes become
    // `gw_sa_private_key` is a client that can be made to decide wrongly. The
    // raw document is never persisted; only the extracted values continue, and
    // they continue through the SAME validation as typed input (patterns,
    // required, vault/config split), so "uploaded it" cannot drift from
    // "typed it". A value the administrator explicitly typed wins over the file —
    // the visible field is the truth the administrator sees.
    if (jsonFiles) {
      for (const field of schema.fields) {
        if (field.type !== 'json_file') continue;
        const raw = jsonFiles[field.key];
        if (typeof raw !== 'string' || raw.length === 0) continue;
        const out = extractFromJsonFile(raw, {
          key: field.key,
          extracts: field.extracts ?? {},
          ...(field.expect ? { expect: field.expect } : {}),
        });
        if (!out.ok) {
          this.rejectInput(job, {
            code: 'install.validation_failed',
            message: 'Eingaben enthalten Fehler',
            details: [
              {
                key: field.key,
                code: out.failure.code,
                message: out.failure.message,
                ...(out.failure.params ? { params: { ...out.failure.params } } : {}),
              },
            ],
          });
          return job;
        }
        for (const [k, v] of Object.entries(out.values)) {
          const existing = values[k];
          if (existing === undefined || existing === '') values[k] = v;
        }
      }
    }

    const validated = await validateValues(schema, values, this.deps.mcpServerSettingSource);
    if (validated.errors.length > 0) {
      this.rejectInput(job, {
        code: 'install.validation_failed',
        message: 'Eingaben enthalten Fehler',
        details: validated.errors,
      });
      return job;
    }

    const { secrets, config } = splitSecretsAndConfig(
      schema,
      validated.values,
    );

    // #478 — plugin-template import gate, FAIL-CLOSED and BEFORE any persistent
    // write: every manifest declared under `permissions.templates` must pass the
    // strict distributed-manifest validation (path confinement incl. symlink
    // unwrapping, `plugin:<id>:` namespacing, checkTemplateManifest strict mode,
    // cron syntax). A single bad template refuses the whole install — nothing
    // is executed, the error carries the per-template findings.
    let templateManifests: TemplateManifest[] = [];
    const entry = this.deps.catalog.get(job.plugin_id);
    if (entry) {
      const declared = extractTemplateDeclarations(entry.manifest);
      const loaded =
        declared.paths.length > 0
          ? await loadPluginTemplates(
              job.plugin_id,
              path.dirname(entry.source_path),
              declared.paths,
            )
          : { manifests: [], errors: [] };
      const problems = [...declared.errors, ...loaded.errors];
      if (problems.length > 0) {
        this.fail(job, {
          code: 'install.template_invalid',
          message:
            'Plugin-Workflow-Templates haben die Validierung nicht bestanden',
          details: problems,
        });
        return job;
      }
      templateManifests = loaded.manifests;
    }

    // #825 — the activation hook's verdict, captured where it happens. The
    // hook's failure is swallowed (the install itself completed and must not be
    // rolled back over it), so without this the only surviving trace inside
    // this function would be a console line.
    let hookError: ActivationFailure | undefined;

    try {
      // ADR 0482 — the clean-up rows and the `access_scope.revoke` row of
      // the kernel commit together, before anything outside Postgres is
      // touched: a failure fails the install with nothing changed.
      await runStep(this.deps.transaction?.(), async (tx) => {
        // ADR-0407 — a fresh install starts with no kernel-capability grant,
        // whatever an earlier install under this id left behind. Strict: a
        // failure fails the install.
        await this.deps.kernelCapabilityGrantStore?.revokeAllExcept(job.plugin_id, [], tx);
        // ADR 0424 — nor with bindings of an earlier install under this id.
        if (this.deps.accessScopeGrantStore) {
          await cleanUpBindings(this.deps.accessScopeGrantStore, job.plugin_id, [], 'install', this.deps.audit?.(), tx);
        }
        // ADR-0420 — and with no direct-message grant either.
        await this.deps.directMessageGrantStore?.revoke(job.plugin_id, tx);
      });
      // #2522 — and with no sandbox of an earlier install under this id.
      await this.deps.tearDownPluginSandbox?.(job.plugin_id, 'install');
      if (Object.keys(secrets).length > 0) {
        await this.deps.vault.setMany(job.plugin_id, secrets);
      }
      await this.deps.registry.register({
        id: job.plugin_id,
        installed_version: job.plugin_version,
        installed_at: new Date().toISOString(),
        status: 'active',
        // #1089 — this is THE administrator install path (source install and ZIP
        // upload both land here), and the onboarding surfaces count exactly
        // these. Bundled ids reached this way — a built-in the admin
        // uninstalled and installed again, or one the boot auto-install skips
        // on purpose — are administrator installs from here on.
        origin: 'admin',
        config,
      });
      // #1481 — the administrator wants this built-in again; boot may seed it.
      await this.forgetBuiltInOptOut(job.plugin_id);
      // #825 — NOT `active` yet. The registry row above says `active` because
      // that is what an install intends; whether the plugin actually comes up
      // is decided by the `onInstalled` hook a few lines down, and the job's
      // terminal word is now derived from that outcome in `finishInstall`
      // rather than written optimistically here. Writing `active` at this point
      // is the whole of #825: it made the job disagree with the registry (and
      // with `GET …/grants`) for every install whose activation failed.
      this.transition(job, 'configuring', 'Aktiviere Plugin', 'activating');

      // #478 — register the gated template manifests as read-only 'plugin'
      // catalog entries. Registration is in-memory; boot re-registers via
      // registerInstalledPluginTemplates (pluginTemplates.ts).
      if (templateManifests.length > 0) {
        const registrar = this.deps.conductorTemplates?.();
        if (registrar) {
          registrar.registerPluginTemplates(job.plugin_id, templateManifests);
        } else {
          console.warn(
            `[install] plugin '${job.plugin_id}' declares workflow templates but the conductor catalog is not wired — they register at next boot`,
          );
        }
      }

      if (this.deps.onInstalled) {
        try {
          await this.deps.onInstalled(job.plugin_id, 'install');
        } catch (err) {
          // #825 — remember the throw. This is the FIRST-HAND observation of
          // whether the plugin came up; everything below is the recording of it.
          // #1456 — classified here, while the error object still exists: the
          // string alone cannot say what the administrator can do about it.
          hookError = describeActivationFailure(err, 'onInstalled threw without a message');
          console.error(
            `[install] onInstalled hook failed for ${job.plugin_id}:`,
            hookError.message,
          );
          // The registry was written `status: 'active'` a few lines above —
          // BEFORE the hook that does the activating. Swallowing the hook's
          // failure there left the entry claiming `active` while the plugin's
          // own `undo()` had rolled back every route, tool and nav entry it
          // registered: a green status over a plugin serving nothing, with the
          // only trace a console line. Correct it here.
          //
          // Two writes, because they answer different questions — see
          // `recordActivationFailure` (installedRegistry.ts), which owns the
          // pair for every seam that activates on an administrator's behalf: the
          // reason via `markActivationFailed`, then the status explicitly,
          // because `CIRCUIT_BREAKER_THRESHOLD` is 3 and an install-time
          // failure is one definitive event, not the first of three strikes.
          await recordActivationFailure(this.deps.registry, job.plugin_id, hookError);
        }
      }

      // #825 — the job's terminal word, derived from the activation outcome.
      // Deliberately AFTER the catch above, so it sees both the hook's verdict
      // and the corrected registry status rather than the optimistic one.
      await this.finishInstall(job, hookError);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.fail(job, {
        code: 'install.write_failed',
        message,
      });
    }

    return job;
  }

  /**
   * #825 — settle a completed install into `active` or `errored`, and attach
   * the machine-readable reason.
   *
   * The plugin IS installed by the time this runs: the vault and registry
   * writes landed, and `uninstall` is the only way back out. So neither outcome
   * here is `failed` — that word belongs to installs that never got that far,
   * and a client that retried the form on an activation failure would be
   * answering the wrong question. What it needs is a GRANT.
   */
  private async finishInstall(
    job: InstallJob,
    hookError: ActivationFailure | undefined,
  ): Promise<void> {
    const activation = await this.buildActivationState(job.plugin_id, hookError);
    job.activation_state = activation;
    if (activation.ok) {
      this.transition(job, 'active', 'Installation abgeschlossen', 'completed');
      return;
    }
    // ADR-0407 — an ungranted kernel capability never stops an activation,
    // so it is not why one failed: granting it would not help. ADR-0418
    // (PLG-89) — nor does a missing MCP tool grant: the tool is refused when
    // used, the activation goes on.
    const blocking = activation.missing.filter(
      (grant) => grant.kind !== 'kernel_capability' && grant.kind !== 'mcp_tools',
    );
    if (blocking.length > 0) {
      this.transition(
        job,
        'errored',
        'Installiert — Berechtigungen fehlen',
        'installed_missing_permissions',
      );
    } else {
      this.transition(
        job,
        'errored',
        'Installiert — Aktivierung fehlgeschlagen',
        'installed_activation_failed',
      );
    }
  }

  /**
   * Read the activation outcome for an installed plugin: whether it came up,
   * why not, and which declared permissions it was never granted.
   *
   * WHAT COUNTS AS FAILURE, AND WHY IT IS NOT "the registry did not say active"
   * --------------------------------------------------------------------------
   * There are two sources here and they are not interchangeable:
   *
   *   * `hookError` — the first-hand observation. `onInstalled` threw, so the
   *     plugin did not come up. Nothing beats this.
   *   * the registry status — the RECORDING of that fact (#799
   *     `markActivationFailed` plus the explicit flip), which also carries
   *     failures this call did not cause: a circuit breaker that had already
   *     tripped, or a boot-path verdict written by `toolPluginRuntime`.
   *
   * So failure is `hookError` OR an explicit `errored` on record. Anything else
   * is success — INCLUDING a registry that reports no status at all.
   *
   * That last clause is load-bearing and was got wrong once already. Treating
   * "no status" as failure sounds pleasingly fail-closed and is simply untrue:
   * a registry implementation that does not track a status field is not
   * claiming the plugin is broken, it is saying nothing, and inventing an
   * `errored` from silence would break every install on such a core — which is
   * exactly what it did, across three existing test suites, before this was
   * corrected. Absence of a claim is not a claim. A failure must be OBSERVED
   * (the hook threw) or RECORDED (the status literally reads `errored`).
   *
   * The grant-gap read is wrapped: it touches two optional stores, and a
   * database hiccup while reading a DIAGNOSTIC must not turn a completed
   * install into `install.write_failed`. An empty `missing` on a plugin that is
   * genuinely missing grants is a less-informative answer to a question the
   * grants panel also answers; a spurious failure would be a wrong one.
   */
  private async buildActivationState(
    pluginId: string,
    hookError: ActivationFailure | undefined,
  ): Promise<InstallActivationState> {
    const entry = this.deps.registry.get(pluginId);
    const recordedStatus = entry?.status;
    const failed = hookError !== undefined || recordedStatus === 'errored';

    // Start with the registry's word when it has one, so this field and
    // `GET …/grants` read identically. Fall back to the observation only when
    // the registry tracks no status — silence is not failure.
    const recorded: InstallActivationState['state'] =
      recordedStatus ?? (failed ? 'errored' : 'active');
    // The hook throw is first-hand observation. If that says the plugin did
    // not come up, a stale recorded `active` may not overrule it.
    const state: InstallActivationState['state'] =
      failed && recorded === 'active' ? 'errored' : recorded;

    let missing: InstallActivationState['missing'] = [];
    try {
      const gap = await readGrantGap(this.deps, pluginId);
      missing = [...gap.missing];
    } catch (err) {
      console.error(
        `[install] grant-gap read failed for ${pluginId}:`,
        err instanceof Error ? err.message : err,
      );
    }
    missing = await this.markExistingSqlData(pluginId, missing);

    return {
      state,
      ok: state === 'active',
      // Prefer what the registry recorded (it is what the grants panel shows);
      // fall back to the throw we saw, for registries that record nothing.
      error: entry?.last_activation_error ?? hookError?.message ?? null,
      // #1456 — the code travels with the reason it explains: the registry's
      // when it recorded one, the hook's observation otherwise.
      error_code:
        state === 'active'
          ? null
          : entry?.last_activation_error !== undefined
            ? activationErrorCodeOf(entry)
            : (hookError?.code ?? 'unknown'),
      missing,
    };
  }

  /** #2574 — a missing SQL grant over data an earlier installation left says
   *  so. A failed read leaves `missing` as it is: this is a hint, never a
   *  reason to fail an install. */
  private async markExistingSqlData(
    pluginId: string,
    missing: InstallActivationState['missing'],
  ): Promise<InstallActivationState['missing']> {
    if (!this.deps.hasLeftoverSqlData || !missing.some((m) => m.kind === 'sql')) return missing;
    try {
      if (!(await this.deps.hasLeftoverSqlData(pluginId))) return missing;
    } catch (err) {
      console.error(
        `[install] leftover-data read failed for ${pluginId}:`,
        err instanceof Error ? err.message : err,
      );
      return missing;
    }
    return missing.map((m) => (m.kind === 'sql' ? { ...m, existing_data: true as const } : m));
  }

  // -------------------------------------------------------------------------
  // Uninstall — reverses `configure()`:
  //   1) purge agent-plugin bindings while the agent runtime store is available
  //   2) onUninstall hook (runtime: close handle, unregister domain tool)
  //   3) vault.purge (namespace deleted), then purge administrator grants
  //   4) registry.remove (installed → available)
  //
  // Dependents check: if another installed agent points at this one via
  // `depends_on`, the call is rejected with 409. The caller (UI) must
  // uninstall the dependent first.
  // -------------------------------------------------------------------------

  /**
   * Reapply the install hooks for an already-installed plugin: tear the
   * current runtime instance down via `onUninstall`, then bring it back up
   * via `onInstalled`. The registry entry, vault secrets, and config stay
   * untouched — this is the "config changed, please re-read it" path used
   * by the post-install config-editor.
   *
   * Many plugins cache their config at `activate()` time (closures around
   * endpoint URLs, timeouts, model IDs). Without a re-activation, edits in
   * the Store UI sit in the registry but the running plugin instance keeps
   * using the boot-time values.
   *
   * No-op if the plugin is not installed. Hook errors are logged but not
   * re-thrown: a stuck old instance is better than a hard failure that
   * blocks the administrator from saving config.
   *
   * NOT RE-THROWING IS NOT THE SAME AS NOT RECORDING (epic #470 C16).
   *
   * `completeInstall` learned this in #799: swallowing the activation hook's
   * failure left the registry claiming `active` over a plugin whose `undo()`
   * had already rolled everything back. This path had exactly the same bug for
   * exactly the same reason, and it matters more here than there — the grant
   * consent flow (C16) re-activates a plugin precisely to find out whether the
   * grant took, and answering "fine" out of a swallowed catch would make the
   * whole consent surface a liar.
   *
   * So the hook failure is still not re-thrown (the administrator's config save must
   * not fail over a stuck plugin) and is now WRITTEN DOWN: `markActivationFailed`
   * records why, and the status is flipped explicitly rather than waiting for
   * `CIRCUIT_BREAKER_THRESHOLD` — a re-activation the administrator triggered and is
   * watching is a single definitive event, not the first of three strikes.
   *
   * @returns the registry status after the attempt, or `undefined` when the
   *          plugin is not installed. Reading it is optional; every existing
   *          caller ignores it.
   */
  async reactivate(agentId: string): Promise<InstalledAgent['status'] | undefined> {
    const status = await this.reactivateOne(agentId);
    // A deferred plugin is still the instance its dependents resolved.
    if (status !== undefined && !this.deferredUntilRestart.has(agentId)) {
      // The cascade is a consequence of this call, not part of its verdict:
      // nothing it does may turn the caller's save into a failure.
      try {
        await this.reactivateDependents(agentId);
      } catch (err) {
        console.error(
          `[install] re-activating the dependents of ${agentId} failed:`,
          err instanceof Error ? err.message : err,
        );
      }
    }
    return status;
  }

  /**
   * #1462 — re-activate every installed plugin that `depends_on` `parentId`,
   * transitively, parents before children.
   *
   * A dependent fetches its parent's service objects (`odoo.client`, a
   * toolkit closing over it) once, in its own `activate()`. Re-activating
   * only the parent publishes a NEW client and leaves the dependent on the
   * old one: a rotated key, a moved host or an updated package never reach
   * it, and a parent that failed to come back up stays hidden behind a
   * dependent that keeps answering through the client of the version that is
   * no longer running. Re-activating the dependent makes it re-resolve —
   * against the new client, or, when the parent is down, into its own
   * recorded activation failure instead of stale answers.
   *
   * Every installed dependent is re-activated whatever its status except
   * `inactive` (stood down on purpose): one left `errored` by a broken parent
   * is exactly the one a fixed parent must bring back. Each one is re-activated alone (no further cascade from inside the
   * loop), because the walk below already covers the grandchildren once.
   * Failures are recorded per dependent by `reactivateOne` and never stop the
   * walk or reach the caller — the same contract `reactivate` has.
   */
  async reactivateDependents(parentId: string): Promise<void> {
    const affected: string[] = [];
    const seen = new Set<string>([parentId]);
    for (let i = -1; i < affected.length; i += 1) {
      const id = i < 0 ? parentId : affected[i]!;
      for (const dependent of this.findDependents(id)) {
        if (seen.has(dependent)) continue;
        seen.add(dependent);
        affected.push(dependent);
      }
    }
    // Longest-path depth from `parentId`, so a dependent that also depends on
    // another affected plugin comes after it (diamond: A ← B ← C and A ← C).
    // Bounded relaxation: a `depends_on` cycle cannot loop forever.
    const depth = new Map<string, number>([[parentId, 0]]);
    for (let round = 0; round <= affected.length; round += 1) {
      for (const id of affected) {
        const parents = this.deps.catalog.get(id)?.plugin.depends_on ?? [];
        const d =
          1 + Math.max(0, ...parents.map((p) => depth.get(p) ?? -1));
        depth.set(id, Math.min(d, affected.length));
      }
    }
    const order = [...affected].sort(
      (a, b) => (depth.get(a) ?? 0) - (depth.get(b) ?? 0),
    );
    for (const dependent of order) {
      // `inactive` is a deliberate stand-down (the exclusive embedding /
      // transcription provider switch); a parent's change must not start it.
      if (this.deps.registry.get(dependent)?.status === 'inactive') continue;
      console.log(
        `[install] re-activating ${dependent} — it depends on ${parentId}, which was re-activated`,
      );
      await this.reactivateOne(dependent);
    }
  }

  /**
   * ADR 0448 — whether a runtime may start an activation of the plugin: it is
   * installed and no uninstall of it is running. The runtimes ask right before
   * they start one, so a restart an uninstall overtook stays down.
   */
  /** Whether an uninstall of the plugin is running: its grants are purged
   *  or about to be, the registry entry is still there. */
  isUninstalling(agentId: string): boolean {
    return this.uninstalling.has(agentId);
  }

  mayActivate(agentId: string): boolean {
    return this.deps.registry.has(agentId) && !this.uninstalling.has(agentId);
  }

  /** #1860 — did a reactivation of `agentId` wait for the next restart? */
  restartPending(agentId: string): boolean {
    return this.deferredUntilRestart.has(agentId);
  }

  private async reactivateOne(
    agentId: string,
  ): Promise<InstalledAgent['status'] | undefined> {
    if (!this.mayActivate(agentId)) return undefined;
    // #1860 — a hot restart would fail half-way (the old service stays
    // registered under the wrapper) and record the plugin `errored`. Leave
    // the running instance alone; the saved values apply at the next start.
    const blocker = this.deps.reactivationBlocker?.(agentId);
    if (blocker !== undefined) {
      this.deferredUntilRestart.add(agentId);
      console.log(`[install] ${agentId} not re-activated until the next restart — ${blocker}`);
      return this.deps.registry.get(agentId)?.status;
    }
    this.deferredUntilRestart.delete(agentId);
    if (this.deps.onUninstall) {
      try {
        await this.deps.onUninstall(agentId, 'reactivate');
      } catch (err) {
        console.error(
          `[install] reactivate.onUninstall hook failed for ${agentId}:`,
          err instanceof Error ? err.message : err,
        );
      }
    }
    // An uninstall started meanwhile: nothing to bring back, no outcome to record.
    if (!this.mayActivate(agentId)) return undefined;
    if (!this.deps.onInstalled) {
      // NO HOOK MEANS NOTHING WAS ACTIVATED, SO THERE IS NO SUCCESS TO RECORD.
      //
      // Falling through to the success writes below would run
      // `clearActivationError`, which lifts `errored` → `active` and deletes
      // `last_activation_error` / `unresolved_requires` — over a plugin this
      // call never started. That is the #799 bug in its mirror image, and worse
      // in one respect: the registry would also forget WHY the plugin was
      // errored, so the next administrator has neither the status nor the reason.
      await this.refreshInstalledJobs(agentId, undefined);
      return this.deps.registry.get(agentId)?.status;
    }
    try {
      await this.deps.onInstalled(agentId, 'reactivate');
    } catch (err) {
      const failure = describeActivationFailure(err, 'onInstalled threw without a message');
      console.error(
        `[install] reactivate.onInstalled hook failed for ${agentId}:`,
        failure.message,
      );
      await recordActivationFailure(this.deps.registry, agentId, failure);
      await this.refreshInstalledJobs(agentId, failure);
      return this.deps.registry.get(agentId)?.status;
    }
    // Success. Both writes, in that order (see `recordActivationSuccess`):
    // lift the circuit breaker, then stamp `last_activated_at`. A plugin that
    // comes back up after the administrator granted the missing permission must
    // stop reading `errored`, or the consent flow would appear not to have
    // worked.
    await recordActivationSuccess(this.deps.registry, agentId);
    await this.refreshInstalledJobs(agentId, undefined);
    return this.deps.registry.get(agentId)?.status;
  }

  /**
   * `recordInStep` — rows the caller writes with the purge (the route's
   * `plugin.uninstall` audit row): they commit in the same step as the
   * plugin's grants and bindings (ADR 0482), and a failure leaves all of it
   * in place.
   */
  async uninstall(
    agentId: string,
    recordInStep?: (tx: Transaction | undefined) => Promise<void>,
  ): Promise<void> {
    if (!this.deps.registry.has(agentId)) {
      throw new InstallError(
        'install.not_installed',
        `plugin '${agentId}' is not installed`,
        404,
      );
    }

    if (
      uninstallVoidsForceShielded({
        pluginId: agentId,
        installedRegistry: this.deps.registry,
        catalog: this.deps.catalog,
        env: this.deps.env ?? process.env,
      })
    ) {
      throw new InstallError(
        'install.privacy_shield_required',
        `cannot uninstall '${agentId}' — it is the only Privacy Shield provider and IDARIA_PRIVACY_FORCE_SHIELDED=true requires masking`,
        409,
      );
    }

    const dependents = [
      ...new Set([...this.findDependents(agentId), ...this.findCapabilityDependents(agentId)]),
    ];
    if (dependents.length > 0) {
      throw new InstallError(
        'install.has_dependents',
        `cannot uninstall — still required by: ${dependents.join(', ')}`,
        409,
      );
    }

    if (this.deps.recordKeptData) {
      const config = this.deps.registry.get(agentId)?.config ?? {};
      try {
        await this.deps.recordKeptData(agentId, config);
      } catch (err) {
        console.error(
          `[install] recording kept data for ${agentId} failed, uninstall refused:`,
          err instanceof Error ? err.message : err,
        );
        throw new InstallError(
          'install.write_failed',
          `cannot uninstall '${agentId}' — what its data purge needs could not be recorded`,
          503,
        );
      }
    }

    // Checked in the same tick that sets the `uninstalling` mark below, which
    // in turn refuses a new consent change: neither can slip past the other.
    if (!this.uninstalling.has(agentId) && this.deps.consentInFlight?.(agentId)) {
      throw new InstallError(
        'install.consent_in_flight',
        `cannot uninstall '${agentId}' while a consent change for it is being applied — try again`,
        409,
      );
    }

    // Remove from all open jobs so the re-install path is clean. Jobs that
    // already reached a terminal INSTALLED state are kept, so a client still
    // polling one keeps getting its final answer instead of a 404.
    //
    // #825 — `errored` is such a state: the install completed and the plugin
    // was installed, it just did not come up. Testing `!== 'active'` alone
    // would have deleted exactly the jobs whose outcome a caller most needs to
    // read back.
    for (const [jobId, job] of this.jobs) {
      if (job.plugin_id === agentId && !isInstalledTerminal(job.state)) {
        this.jobs.delete(jobId);
      }
    }

    const running = this.uninstalling.get(agentId);
    if (running) return running;
    const removal = this.removeInstalled(agentId, recordInStep).finally(() => {
      // Once the entry is gone `registry.has` refuses on its own, and a
      // reinstall must be able to activate. A failed removal lifts it too.
      this.uninstalling.delete(agentId);
    });
    this.uninstalling.set(agentId, removal);
    await removal;
    await this.recordBuiltInOptOut(agentId);
    // #2088 — the plugin is no longer installed NOW; whoever derives state
    // from the set of installed plugins (the blueprint registry) reads it
    // here, not in `onUninstall`, which runs while the entry still exists.
    if (this.deps.onUninstalled) {
      try {
        await this.deps.onUninstalled(agentId);
      } catch (err) {
        console.error(
          `[install] onUninstalled hook failed for ${agentId}:`,
          err instanceof Error ? err.message : err,
        );
      }
    }
  }

  /** Drop what belongs to the plugin in Postgres, stop it, remove the
   *  registry entry. Runs under the `uninstalling` mark.
   *
   *  ADR 0482 — the Postgres part comes FIRST and is one step: the agent
   *  bindings, every grant, the access-scope bindings with the kernel's
   *  `access_scope.revoke` row, and the caller's rows. A failure throws
   *  `install.write_failed` before the plugin is stopped or anything outside
   *  Postgres is touched, so a retry starts from the installed plugin. The
   *  stop, the vault purge, the sandbox, the templates and the registry file
   *  follow the commit. Failures of the first four are logged; a registry
   *  entry that cannot be removed throws `install.registry_write_failed`,
   *  because the plugin is then still installed and the uninstall can be
   *  repeated. */
  private async removeInstalled(
    agentId: string,
    recordInStep?: (tx: Transaction | undefined) => Promise<void>,
  ): Promise<void> {
    try {
      await runStep(this.deps.transaction?.(), async (tx) => {
        // The removed plugin may own the agent runtime store. Clean its
        // bindings before runtime teardown makes that store unavailable.
        await this.purgeAgentBindings(agentId, tx);
        // Epic #470 C16 / B6 — administrator consent leaves with the plugin.
        // A reinstall under the same id must start un-granted; anything else
        // is consent the administrator gave to a package that is no longer there.
        await this.purgeGrants(agentId, tx);
        await recordInStep?.(tx);
      });
    } catch (err) {
      if (err instanceof InstallError) throw err;
      console.error(
        `[install] purging the grants of ${agentId} failed, uninstall refused:`,
        err instanceof Error ? err.message : err,
      );
      throw new InstallError(
        'install.write_failed',
        `cannot uninstall '${agentId}' — its grants could not be removed; nothing was changed, try again`,
        500,
      );
    }

    if (this.deps.onUninstall) {
      try {
        await this.deps.onUninstall(agentId, 'uninstall');
      } catch (err) {
        console.error(
          `[install] onUninstall hook failed for ${agentId}:`,
          err instanceof Error ? err.message : err,
        );
      }
    }

    try {
      await this.deps.vault.purge(agentId);
    } catch (err) {
      console.error(
        `[install] vault.purge failed for ${agentId}:`,
        err instanceof Error ? err.message : err,
      );
    }
    // #2522 — the plugin's own sandbox leaves with its kernel-capability grant.
    await this.deps.tearDownPluginSandbox?.(agentId, 'uninstall');
    // #478 — contributed workflow templates leave the catalog with the plugin.
    this.deps.conductorTemplates?.()?.unregisterPluginTemplates(agentId);
    try {
      await this.deps.registry.remove(agentId);
    } catch (err) {
      // The purge above is committed and the plugin is stopped, but it is
      // still installed. Said as such, so the caller neither reports an
      // uninstall nor an unknown failure; a second uninstall finishes it.
      console.error(
        `[install] removing the registry entry of ${agentId} failed — its grants are removed and it is stopped, but it is still installed:`,
        err instanceof Error ? err.message : err,
      );
      throw new InstallError(
        'install.registry_write_failed',
        `'${agentId}' was stopped and its grants were removed, but its registry entry could not be removed — it is still installed; uninstall it again to finish`,
        500,
      );
    }
  }

  /**
   * #1481 — make the uninstall of a built-in survive the next boot. Only
   * packages the image ships are recorded (an uploaded package has nothing
   * that could re-seed it). A failed write is logged, not thrown: the
   * uninstall itself completed, and the worst case is the pre-#1481
   * behaviour (the built-in comes back at the next boot).
   */
  private async recordBuiltInOptOut(agentId: string): Promise<void> {
    const optOuts = this.deps.builtInOptOuts;
    if (!optOuts) return;
    if (this.deps.catalog.get(agentId)?.origin !== 'bundled') return;
    try {
      await optOuts.add(agentId);
    } catch (err) {
      console.error(
        `[install] recording the built-in uninstall FAILED for ${agentId} — it will be re-installed at the next boot:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  private async forgetBuiltInOptOut(agentId: string): Promise<void> {
    const optOuts = this.deps.builtInOptOuts;
    if (!optOuts?.has(agentId)) return;
    try {
      await optOuts.remove(agentId);
    } catch (err) {
      console.error(
        `[install] clearing the built-in uninstall mark FAILED for ${agentId}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  /** OM-95 — the agent bindings of the plugin. Inside a step the delete
   *  always runs and a failure throws: the agent runtime's store is used
   *  while it is published, and the step's own client otherwise. That store
   *  is unpublished while the agent runtime restarts, and an uninstall that
   *  committed without this delete would leave the plugin bound to its
   *  agents for a reinstall. `agent_plugins` is a table of the kernel's own
   *  migrations, so it exists whether or not the agent runtime is active.
   *  Without a step it is best effort, as `purgePluginAgentBindings` is. */
  private async purgeAgentBindings(agentId: string, tx: Transaction | undefined): Promise<void> {
    if (!tx) {
      await purgePluginAgentBindings(agentId, this.deps.agentPluginBindingStore);
      return;
    }
    // A host wired without the agent runtime has no bindings.
    if (!this.deps.agentPluginBindingStore) return;
    let store: AgentPluginBindingStore | undefined;
    try {
      store = this.deps.agentPluginBindingStore();
    } catch {
      store = undefined;
    }
    const removed = store
      ? await store.deleteAgentPluginsForPlugin(agentId, tx)
      : ((await tx.db.query('DELETE FROM agent_plugins WHERE plugin_id = $1', [agentId])).rowCount ?? 0);
    if (removed) {
      tx.afterCommit(() => {
        console.log(`[install] removed ${String(removed)} agent-plugin binding(s) for ${agentId}`);
      });
    }
  }

  /**
   * Drop every administrator grant recorded for one plugin.
   *
   * Inside a step (ADR 0482) every delete and the kernel's
   * `access_scope.revoke` row run on the transaction and a failure throws:
   * a swallowed error would leave the transaction aborted, and its COMMIT
   * would silently roll back what the uninstall believes gone. Without a
   * transaction (no database) each table is best effort, as before: one
   * store being unreachable must not stop the other from being cleaned.
   */
  private async purgeGrants(agentId: string, tx: Transaction | undefined): Promise<void> {
    const note = (line: string): void => {
      if (tx) tx.afterCommit(() => console.log(line));
      else console.log(line);
    };
    const each = async (what: string, purge: () => Promise<void>): Promise<void> => {
      if (tx) {
        await purge();
        return;
      }
      try {
        await purge();
      } catch (err) {
        console.error(
          `[install] ${what} purge failed for ${agentId}:`,
          err instanceof Error ? err.message : err,
        );
      }
    };
    await each('public-path grant', async () => {
      const removed = await this.deps.publicPathGrantStore?.revokeAllForPlugin(agentId, tx);
      if (removed) note(`[install] removed ${String(removed)} public-path grant(s) for ${agentId}`);
    });
    await each('SQL grant', async () => {
      if (await this.deps.sqlGrantStore?.revoke(agentId, tx)) note(`[install] removed the SQL grant for ${agentId}`);
    });
    await each('kernel-capability grant', async () => {
      const removed = await this.deps.kernelCapabilityGrantStore?.revokeAllForPlugin(agentId, tx);
      if (removed) note(`[install] removed ${String(removed)} kernel-capability grant(s) for ${agentId}`);
    });
    await each('direct-message grant', async () => {
      if (await this.deps.directMessageGrantStore?.revoke(agentId, tx)) {
        note(`[install] removed the direct-message grant for ${agentId}`);
      }
    });
    await each('access-scope binding', async () => {
      const removed = this.deps.accessScopeGrantStore
        ? await cleanUpBindings(this.deps.accessScopeGrantStore, agentId, [], 'uninstall', this.deps.audit?.(), tx)
        : 0;
      if (removed) note(`[install] removed ${String(removed)} access-scope binding(s) for ${agentId}`);
    });
  }

  private findDependents(parentId: string): string[] {
    const dependents: string[] = [];
    for (const installed of this.deps.registry.list()) {
      if (installed.id === parentId) continue;
      const entry = this.deps.catalog.get(installed.id);
      if (!entry) continue;
      if (entry.plugin.depends_on.includes(parentId)) {
        dependents.push(installed.id);
      }
    }
    return dependents;
  }

  /**
   * #3325 — active plugins that `requires` a capability `providerId` provides
   * while no other active plugin provides it. A consumer resolves the service
   * once in `activate()` and keeps calling it, so removing its only provider
   * would leave it running against an uninstalled plugin.
   */
  private findCapabilityDependents(providerId: string): string[] {
    const keyOf = (raw: string): string | undefined => {
      try {
        const ref = parseCapabilityRef(raw);
        return `${ref.name}@${String(ref.major)}`;
      } catch {
        return undefined;
      }
    };
    const provided = new Set(
      (this.deps.catalog.get(providerId)?.plugin.provides ?? []).map(keyOf),
    );
    const active = this.deps.registry
      .list()
      .filter((installed) => installed.id !== providerId && installed.status === 'active');
    for (const other of active) {
      for (const raw of this.deps.catalog.get(other.id)?.plugin.provides ?? []) {
        provided.delete(keyOf(raw));
      }
    }
    provided.delete(undefined);
    if (provided.size === 0) return [];
    return active
      .filter((installed) =>
        (this.deps.catalog.get(installed.id)?.plugin.requires ?? []).some((raw) =>
          provided.has(keyOf(raw)),
        ),
      )
      .map((installed) => installed.id);
  }

  /**
   * #825 — keep every completed install job in sync with the plugin's current
   * activation outcome, not just the registry row.
   *
   * The install route already settled jobs through `buildActivationState` →
   * `finishInstall`. Re-activation must reuse that SAME derivation, or the job
   * and `GET …/grants` drift apart again as soon as a later grant changes the
   * truth. Only terminal installed jobs are refreshed: `failed`/`cancelled`
   * describe a different lifecycle, and in-flight jobs are answering work that
   * is still happening.
   *
   * Errors are logged with the job + plugin id and swallowed. `reactivate()` is
   * called from config-save and consent paths that must not fail because a
   * stale job object could not be re-derived.
   */
  private async refreshInstalledJobs(
    agentId: string,
    hookError: ActivationFailure | undefined,
  ): Promise<void> {
    for (const job of this.jobs.values()) {
      if (job.plugin_id !== agentId || !isInstalledTerminal(job.state)) continue;
      try {
        await this.finishInstall(job, hookError);
      } catch (err) {
        console.error(
          `[install] failed to refresh install job '${job.id}' for ${agentId}:`,
          err instanceof Error ? err.message : err,
        );
      }
    }
  }

  // -------------------------------------------------------------------------
  // Cancel
  // -------------------------------------------------------------------------

  cancel(jobId: string): InstallJob {
    const job = this.get(jobId);
    // #825 — `errored` is as un-cancellable as `active`: both mean the plugin
    // is installed. Stamping `cancelled` over one would tell the administrator the
    // install was called off while the plugin sits in the registry — the same
    // class of untruth this issue removed from `active`. Uninstall is the way
    // back out of both.
    if (isInstalledTerminal(job.state) || job.state === 'cancelled') {
      return job;
    }
    this.transition(job, 'cancelled', 'Vom Nutzer abgebrochen', 'cancelled');
    return job;
  }

  // -------------------------------------------------------------------------
  // internal state helpers
  // -------------------------------------------------------------------------

  private transition(
    job: InstallJob,
    state: InstallJobState,
    step: string,
    stepCode: InstallJobStep,
  ): void {
    job.state = state;
    job.current_step = step;
    job.step_code = stepCode;
    job.updated_at = new Date().toISOString();
  }

  /** #1494 — the submitted values were refused; the job waits for the
   *  corrected ones. `error` carries the per-field details for the form. */
  private rejectInput(job: InstallJob, error: ApiError): void {
    this.transition(job, 'awaiting_config', 'Warte auf Konfiguration', 'awaiting_config');
    job.error = error;
  }

  private fail(job: InstallJob, error: ApiError): void {
    job.state = 'failed';
    job.current_step = 'Fehlgeschlagen';
    job.step_code = 'failed';
    job.error = error;
    job.updated_at = new Date().toISOString();
  }
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** Whether the package of `manifestPath` holds the identity file of the
 *  retired agent plugins. A catalog entry without a source path has none. */
function hasAgentMdFile(manifestPath: string | undefined): boolean {
  if (manifestPath === undefined || manifestPath.length === 0) return false;
  const dir = path.dirname(manifestPath);
  return existsSync(path.join(dir, 'AGENT.md')) || existsSync(path.join(dir, 'agent.md'));
}

export class InstallError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number,
    /** Structured payload propagated as `details` on the HTTP response.
     *  Used by `install.missing_capability` to ship the
     *  `available_providers` chain so the wizard can issue a chained
     *  install without recomputing on the client. */
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'InstallError';
  }
}

// ---------------------------------------------------------------------------
// Manifest → SetupSchema
// ---------------------------------------------------------------------------

export function extractSetupSchema(
  entry: PluginCatalogEntry,
): InstallSetupSchema | null {
  // Legacy manifests expose no setup block — they can still be "installed"
  // in 1.2a with empty config so the flow is exercisable end-to-end.
  const manifest = entry.manifest;
  if (!manifest || typeof manifest !== 'object') {
    return { fields: [] };
  }
  const setup = (manifest as Record<string, unknown>)['setup'];
  if (!setup || typeof setup !== 'object') {
    return { fields: [] };
  }
  const fieldsRaw = (setup as Record<string, unknown>)['fields'];
  if (!Array.isArray(fieldsRaw)) {
    return { fields: [] };
  }
  const fields: InstallSetupField[] = [];
  for (const raw of fieldsRaw) {
    if (!raw || typeof raw !== 'object') continue;
    const f = raw as Record<string, unknown>;
    const key = asString(f['key']);
    const type = asString(f['type']);
    if (!key || !type || !isSupportedType(type)) continue;
    const field: InstallSetupField = {
      key,
      type,
      // #602 (OM-17) — localized label map, byte-for-byte identical to the
      // catalog projection in manifestLoader (bare string → English, empty →
      // the field key). The shared-fixture test guards that agreement.
      label: normalizeLocalized(f['label']) ?? { en: key },
      required: f['required'] !== false,
    };
    const help = normalizeLocalized(f['help']);
    if (help) field.help = help;
    // OM-17 — forward the manifest placeholder to the install wizard, which
    // previously masked every secret field with a hardcoded `••••••••`.
    const placeholder = asString(f['placeholder']);
    if (placeholder) field.placeholder = placeholder;
    // #603 (OM-17) — the `json_file` upload contract. Must stay in agreement
    // with the catalog projection in `manifestLoader.ts`, which applies the SAME
    // "no usable extracts ⇒ drop the field" rule: a `json_file` field that
    // survives one projection but not the other is a file picker that renders on
    // one screen and cannot save from the other.
    if (type === 'json_file') {
      const extractsRaw = f['extracts'];
      const extracts: Record<string, string> = {};
      if (extractsRaw && typeof extractsRaw === 'object' && !Array.isArray(extractsRaw)) {
        for (const [target, path] of Object.entries(
          extractsRaw as Record<string, unknown>,
        )) {
          const p = asString(path);
          if (target.length > 0 && p !== undefined) extracts[target] = p;
        }
      }
      if (Object.keys(extracts).length === 0) continue;
      field.extracts = extracts;
      const expectRaw = f['expect'];
      if (expectRaw && typeof expectRaw === 'object' && !Array.isArray(expectRaw)) {
        const expect = expectRaw as Record<string, unknown>;
        if (Object.keys(expect).length > 0) field.expect = expect;
      }
      const accept = asString(f['accept']);
      if (accept) field.accept = accept;
    }
    if (type === 'boolean') {
      // #1464 — normalized exactly like the catalog projection (manifestLoader),
      // so a `default: "true"` pre-checks the box and the missing-value
      // fallback below stores `true`, not the string.
      const defaultValue = parseBooleanSetupValue(f['default']);
      if (defaultValue !== undefined) field.default = defaultValue;
    } else if (type === 'integer') {
      // #1524 — normalized exactly like the catalog projection (manifestLoader).
      const defaultValue = parseIntegerSetupValue(f['default']);
      if (defaultValue !== undefined) field.default = defaultValue;
      // #1958 — lower bound, enforced by `coerceSetupFieldValue` on install and
      // on every later edit. Parsed exactly like the catalog projection.
      const min = parseIntegerSetupValue(f['min']);
      if (min !== undefined) field.min = min;
    } else if (f['default'] !== undefined) {
      field.default = f['default'];
    }
    // OM-17 — same load-time compile gate as manifestLoader: an uncompilable or
    // catastrophically-backtracking pattern is dropped (warned once, cached) so
    // it can never reach the request path. Keeps the install-schema projection
    // byte-for-byte in agreement with the catalog projection.
    const pattern = asString(f['pattern']);
    if (pattern) {
      if (compileSetupPattern(pattern, `install/${key}`)) {
        field.pattern = pattern;
        const patternHint = normalizeLocalized(f['pattern_hint']);
        if (patternHint) field.pattern_hint = patternHint;
      } else {
        // OM-17 / F2 — a DROPPED pattern must never silently look like a field
        // that was never pattern-checked. The manifest asked for a format check
        // and is not getting one; say so at the field instead of only in a log
        // line, otherwise this path quietly reinstates the very defect the
        // module exists to prevent.
        field.pattern_unavailable = true;
      }
    }
    if (type === 'mcp_server') {
      // ADR-0418 — same reader as the catalog projection (manifestLoader).
      const catalogId = readSetupCatalogId(f['catalog_id'], `install/${key}`);
      if (catalogId) field.catalog_id = catalogId;
    }
    if ((type === 'string' || type === 'secret') && f['multiline'] === true) {
      field.multiline = true;
    }
    if (f['install_hidden'] === true) {
      field.install_hidden = true;
    }
    if (type === 'enum') {
      const enumRaw = f['enum'];
      if (Array.isArray(enumRaw)) {
        const options: SetupEnumOption[] = [];
        for (const e of enumRaw) {
          if (!e || typeof e !== 'object') continue;
          const obj = e as Record<string, unknown>;
          const value = asString(obj['value']);
          if (!value) continue;
          options.push(enumOption(value, obj['label']));
        }
        field.enum = options;
      }
    }
    if (type === 'oauth') {
      const provider = asString(f['provider']);
      if (provider) field.provider = provider;
      const scopesRaw = f['scopes'];
      if (Array.isArray(scopesRaw)) {
        field.scopes = scopesRaw.filter(
          (s): s is string => typeof s === 'string',
        );
      }
    }
    fields.push(field);
  }
  // Slice 2.5 — kernel-injected synthetic `_privacy_mode` field. Appears
  // on every plugin's install form regardless of whether the manifest
  // declares it. The administrator picks how the agent runtime's dispatch hook
  // should treat raw tool results from this plugin (`shielded` default,
  // `bypass`, or `per_tool` for the advanced override). The chosen value
  // lands in `installedRegistry.get(id).config['_privacy_mode']` via the
  // standard `configure()` validation path and is read back at dispatch
  // time by the agent runtime's `resolveBypass` resolver.
  //
  // Skipped for plugins that contribute no tools — they have nothing to
  // privacy-route. We approximate "contributes tools" as "any catalog
  // entry whose manifest has a non-empty `tools` block or whose `kind`
  // is `tool` / `integration` / `agent`". Channels with kind `channel`
  // do not contribute LLM-visible tools and skip the field.
  if (pluginContributesTools(entry)) {
    fields.push(privacyModeField(entry));
    // Slice 2.5d — per-tool whitelist for advanced administrators. Consulted
    // by `resolveEffectivePrivacyMode` only when `_privacy_mode = 'per_tool'`;
    // the resolver tolerates both comma-separated strings (manual entry)
    // and arrays (programmatic API). Optional string field — admins
    // using `shielded` or `bypass` simply leave it empty.
    fields.push(privacyBypassScopesField());
  }
  return { fields };
}

function pluginContributesTools(entry: PluginCatalogEntry): boolean {
  const manifest = entry.manifest as Record<string, unknown> | undefined;
  if (!manifest) return false;
  const kind = typeof manifest['kind'] === 'string' ? manifest['kind'] : '';
  // Channels never expose LLM-callable tools; everything else may. We
  // err on the inclusive side — adding a shielded-by-default dropdown
  // to a plugin without tools is harmless (the dispatch hook simply
  // never consults it). Excluding channels keeps the install UI tidy
  // for the most common no-tool case.
  return kind !== 'channel';
}

function privacyModeField(entry: PluginCatalogEntry): InstallSetupField {
  const baseHelp =
    'Wie behandelt der Privacy Shield die Tool-Ergebnisse dieses Plugins? ' +
    '"Geschützt" (Default) interniert jedes rohe Tool-Ergebnis hinter dem ' +
    'Privacy Shield v4 — der LLM sieht nur einen identitätsfreien Digest. ' +
    '"Bypass" reicht rohe Ergebnisse unmaskiert durch (für vertrauenswürdige ' +
    'interne Quellen, deren Inhalte v4 strukturell nicht sinnvoll digestieren ' +
    'kann — z.B. Confluence-Seiten-Bodies). "Per-Tool" erlaubt eine ' +
    'Whitelist einzelner Tools (Advanced).';
  // Slice 2.5c — Plugin-author recommendation. Optional block on the
  // manifest (`privacy.recommendation: { mode, reason }`). When present
  // and the mode is valid, prepend it as a 📌 hint to the help text so
  // the administrator sees the author's intent before choosing. NOT a
  // constraint — the administrator is always free to override.
  const recommendation = readPrivacyRecommendation(entry);
  const help = recommendation
    ? `📌 Plugin-Autor empfiehlt: »${privacyModeLabel(recommendation.mode)}«` +
      (recommendation.reason ? ` — ${recommendation.reason}` : '') +
      `\n\n${baseHelp}`
    : baseHelp;
  return {
    key: PRIVACY_MODE_CONFIG_KEY,
    type: 'enum',
    // #602 (OM-17) — label/help are localized maps now. These kernel-injected
    // fields carry German copy, so tag them `de`; a non-German UI resolves via
    // the same fallback and still shows this text (unchanged from before).
    label: { de: 'Privacy Mode' },
    required: false,
    default: PRIVACY_MODE_DEFAULT,
    help: { de: help },
    enum: PRIVACY_MODE_VALUES.map((value) => ({
      value,
      label: privacyModeLabel(value),
    })),
  };
}

function readPrivacyRecommendation(
  entry: PluginCatalogEntry,
): { mode: (typeof PRIVACY_MODE_VALUES)[number]; reason: string } | undefined {
  const manifest = entry.manifest as Record<string, unknown> | undefined;
  if (!manifest) return undefined;
  const privacy = manifest['privacy'];
  if (!privacy || typeof privacy !== 'object') return undefined;
  const rec = (privacy as Record<string, unknown>)['recommendation'];
  if (!rec || typeof rec !== 'object') return undefined;
  const mode = (rec as Record<string, unknown>)['mode'];
  const reason = (rec as Record<string, unknown>)['reason'];
  if (typeof mode !== 'string') return undefined;
  if (!(PRIVACY_MODE_VALUES as readonly string[]).includes(mode)) {
    return undefined;
  }
  return {
    mode: mode as (typeof PRIVACY_MODE_VALUES)[number],
    reason: typeof reason === 'string' ? reason : '',
  };
}

function privacyBypassScopesField(): InstallSetupField {
  return {
    key: PRIVACY_BYPASS_SCOPES_CONFIG_KEY,
    type: 'string',
    // #602 (OM-17) — German kernel copy tagged `de`; see privacyModeField.
    label: { de: 'Bypass-Tool-Whitelist (nur bei Privacy Mode = Per-Tool)' },
    required: false,
    help: {
      de:
        'Komma- oder Leerzeichen-getrennte Liste von Tool-Namen, die bei ' +
        'Privacy Mode "Per-Tool" unmaskiert durchgelassen werden. Beispiel: ' +
        '"confluence_get_page, confluence_get_page_by_title". Tools die hier ' +
        'NICHT stehen bleiben "shielded". Wird ignoriert wenn Privacy Mode auf ' +
        '"Geschützt" oder "Bypass" steht.',
    },
  };
}

function privacyModeLabel(value: string): string {
  switch (value) {
    case 'shielded':
      return 'Geschützt (Default — Privacy Shield v4)';
    case 'bypass':
      return 'Bypass (Roh durchlassen — Administrator übernimmt Verantwortung)';
    case 'per_tool':
      return 'Per-Tool (Advanced — Tool-Whitelist)';
    default:
      return value;
  }
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

interface ValidationResult {
  values: Record<string, unknown>;
  errors: InstallFieldError[];
}

async function validateValues(
  schema: InstallSetupSchema,
  incoming: Record<string, unknown>,
  mcpServerSettingSource?: McpServerSettingSource,
): Promise<ValidationResult> {
  const values: Record<string, unknown> = {};
  const errors: InstallFieldError[] = [];

  for (const field of schema.fields) {
    // #602 (OM-17) — these validation messages are German templates and this
    // path has no request locale, so resolve the localized label to German
    // (falling back to en/any, else the key). A German sentence with a German
    // label beats the mixed-locale message that was a named cause of OM-17.
    // NB: 'de' is hardcoded because the surrounding templates are German-only.
    // They are a fallback: the web UI renders each error from its catalog by
    // `code` (+ `params`) in the administrator's locale (#1401), so a new error
    // here needs a code and a catalog key, not a request locale.
    const label = resolveLocalized(field.label, 'de') ?? field.key;
    const raw = incoming[field.key];
    const missing =
      raw === undefined ||
      raw === null ||
      (typeof raw === 'string' && raw.length === 0);

    if (field.type === 'oauth') {
      // Spec 005 — an oauth field carries no value submitted at configure.
      // The kernel OAuth broker establishes the connection AFTER install (via
      // the Connect flow on the store-detail page) and stores the tokens in
      // the plugin's vault namespace under `oauth.<key>`. So configure simply
      // skips it — it is neither required here nor coercible from form input.
      continue;
    }

    if (missing) {
      if (field.required) {
        errors.push({
          key: field.key,
          code: 'required',
          message: `Feld "${label}" ist erforderlich.`,
        });
      } else if (field.default !== undefined) {
        values[field.key] = field.default;
      }
      continue;
    }

    const coerced = coerceSetupFieldValue(field, raw);
    if ('error' in coerced) {
      errors.push({
        key: field.key,
        code: coerced.error.code,
        message: coerced.error.message,
        ...(coerced.error.params ? { params: coerced.error.params } : {}),
      });
      continue;
    }
    if (field.type === 'mcp_server' && typeof coerced.value === 'string') {
      // ADR-0418 — the server must exist (and come from the field's catalog entry).
      const refusal = await checkMcpServerSetting(field, coerced.value, mcpServerSettingSource);
      if (refusal) {
        errors.push({
          key: field.key,
          code: refusal.code,
          message: refusal.message,
          ...(refusal.params ? { params: { ...refusal.params } } : {}),
        });
        continue;
      }
    }

    if (typeof coerced.value === 'string') {
      // OM-17 — one shared implementation with the post-install secrets patch
      // (routes/runtime.ts), so an install-time reject and a later credential
      // edit can never disagree about what a field accepts. `checkSetupFieldPattern`
      // returns null for fields without a pattern and for patterns that were
      // dropped by the load-time safety screen — backward compatible by design.
      const violation = await checkSetupFieldPattern(
        field,
        coerced.value,
        `install/${field.key}`,
      );
      if (violation) {
        errors.push({
          key: field.key,
          code: 'pattern_mismatch',
          // The manifest's own hint when it declared one, otherwise the
          // pre-existing generic message (kept byte-identical so existing
          // install-flow assertions and administrator muscle memory still hold).
          //
          // The hint is ENGLISH — this process has no request locale. The
          // wizard's `FieldRow` re-resolves it from `field.pattern_hint` in the
          // active locale, keyed on this entry's `code`, so a German admin
          // reads German. See `setupFieldPattern.ts` → `PatternViolation.hint`.
          message:
            violation.hint ??
            `"${label}" entspricht nicht dem erwarteten Muster.`,
        });
        continue;
      }
    }

    values[field.key] = coerced.value;
  }

  return { values, errors };
}

/**
 * One field-level install validation error. `message` is German display text
 * (no request locale here); `code` plus `params` let a client render the error
 * in the administrator's locale instead (#1401). `params` carries only what the
 * client cannot read from the setup schema it already holds.
 */
interface InstallFieldError {
  key: string;
  code: string;
  message: string;
  params?: Record<string, string>;
}

export type CoerceResult =
  | { value: unknown }
  | {
      error: {
        code: string;
        message: string;
        params?: Record<string, string>;
      };
    };

/**
 * One submitted setup value → the value to store, or a field-level error.
 *
 * #1958 — exported so the post-install edit (`PATCH …/secrets` in
 * routes/runtime.ts) converts typed values with this same function instead of
 * a second implementation. Two implementations had drifted: the edit path
 * converted only `boolean`, and every `integer` edited after install was stored
 * as a string.
 */
export function coerceSetupFieldValue(
  field: InstallSetupField,
  raw: unknown,
): CoerceResult {
  // #602 (OM-17) — see validateValues: German templates, no request locale.
  const label = resolveLocalized(field.label, 'de') ?? field.key;
  switch (field.type) {
    // #603 (OM-17) — a `json_file` field is an INPUT affordance, not a stored
    // value: the server explodes the upload into the keys named in `extracts`
    // and stores only those. So nothing may be submitted under this field's own
    // key, and a value arriving here means the client tried to write the raw
    // document into the vault — which is exactly what this feature exists to
    // avoid. Refused rather than ignored: silently dropping it would let a
    // client believe it had stored a credential.
    case 'json_file':
      return {
        error: {
          code: 'not_submittable',
          message: `"${label}" wird hochgeladen, nicht eingegeben — es kann nicht direkt gesetzt werden.`,
        },
      };
    case 'mcp_server':
      // ADR-0418 — the id of a connected server. Existence and catalog match
      // need the registry and are checked by the caller (`checkMcpServerSetting`).
      return typeof raw === 'string' && UUID_RE.test(raw)
        ? { value: raw.toLowerCase() }
        : {
            error: {
              code: 'wrong_type',
              message: `"${label}" muss die ID eines verbundenen MCP-Servers sein.`,
            },
          };
    case 'string':
    case 'secret':
      return typeof raw === 'string'
        ? { value: raw }
        : {
            error: {
              code: 'wrong_type',
              message: `"${label}" muss Text sein.`,
            },
          };
    case 'url': {
      if (typeof raw !== 'string') {
        return {
          error: {
            code: 'wrong_type',
            message: `"${label}" muss eine URL sein.`,
          },
        };
      }
      try {
        const url = new URL(raw);
        if (url.protocol !== 'http:' && url.protocol !== 'https:') {
          throw new Error('non-http');
        }
      } catch {
        return {
          error: {
            code: 'invalid_url',
            message: `"${label}" ist keine gültige http(s)-URL.`,
          },
        };
      }
      return { value: raw };
    }
    case 'boolean': {
      const b = parseBooleanSetupValue(raw);
      if (b === undefined) {
        return {
          error: {
            code: 'wrong_type',
            message: `"${label}" muss true oder false sein.`,
          },
        };
      }
      return { value: b };
    }
    case 'integer': {
      const n = parseIntegerSetupValue(raw);
      if (n === undefined) {
        return {
          error: {
            code: 'wrong_type',
            message: `"${label}" muss eine ganze Zahl sein.`,
          },
        };
      }
      if (field.min !== undefined && n < field.min) {
        return {
          error: {
            code: 'below_min',
            message: `"${label}" muss mindestens ${field.min} sein.`,
            params: { min: String(field.min) },
          },
        };
      }
      return { value: n };
    }
    case 'enum': {
      if (typeof raw !== 'string') {
        return {
          error: {
            code: 'wrong_type',
            message: `"${label}" muss ein Text sein.`,
          },
        };
      }
      const allowed = (field.enum ?? []).map((o) => o.value);
      if (!allowed.includes(raw)) {
        return {
          error: {
            code: 'enum_mismatch',
            message: `"${label}" muss einer der erlaubten Werte sein: ${allowed.join(', ')}.`,
          },
        };
      }
      return { value: raw };
    }
    case 'host_list': {
      // #91 Option B — administrator-curated list of bare hostnames. Unioned
      // into the plugin's effective ctx.http allowlist at runtime. Stored
      // as config (non-secret). Entries are normalised (trim + lowercase);
      // protocol prefixes and paths are rejected. A subdomain wildcard
      // (`*.example.com`) is permitted — the egress matcher supports it.
      if (raw === undefined || raw === null) return { value: [] };
      if (!Array.isArray(raw)) {
        return {
          error: {
            code: 'wrong_type',
            message: `"${label}" muss eine Liste von Hostnamen sein.`,
          },
        };
      }
      const hosts: string[] = [];
      for (const h of raw) {
        if (typeof h !== 'string') {
          return {
            error: {
              code: 'wrong_type',
              message: `"${label}" darf nur Text-Hostnamen enthalten.`,
            },
          };
        }
        const host = h.trim().toLowerCase();
        if (host.length === 0) continue;
        if (host.includes('://') || host.includes('/') || /\s/.test(host)) {
          return {
            error: {
              code: 'invalid_host',
              message: `"${host}" ist kein gültiger Hostname (kein Protokoll, kein Pfad).`,
              params: { host },
            },
          };
        }
        hosts.push(host);
      }
      return { value: hosts };
    }
    case 'oauth':
      return {
        error: {
          code: 'unsupported_type',
          message: 'OAuth-Felder werden in Slice 1.2a nicht unterstützt.',
        },
      };
  }
}

// ---------------------------------------------------------------------------
// Secret vs config split
// ---------------------------------------------------------------------------

function splitSecretsAndConfig(
  schema: InstallSetupSchema,
  validated: Record<string, unknown>,
): { secrets: Record<string, string>; config: Record<string, unknown> } {
  const secrets: Record<string, string> = {};
  const config: Record<string, unknown> = {};
  for (const field of schema.fields) {
    const v = validated[field.key];
    if (v === undefined) continue;
    if (field.type === 'secret' || field.type === 'oauth') {
      if (typeof v === 'string') secrets[field.key] = v;
    } else {
      config[field.key] = v;
    }
  }
  return { secrets, config };
}

// ---------------------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------------------

const SUPPORTED_TYPES = new Set<string>([
  'string',
  'url',
  'secret',
  'oauth',
  'enum',
  'boolean',
  'integer',
  'host_list',
  // #603 (OM-17). Fifth place this union is mirrored — the issue named three
  // (`admin-v1.ts`, `manifestLoader.isSetupFieldType`, `agentSpec`'s z.enum);
  // this set and `InstallSetupField`'s shape are the other two. A member missing
  // HERE does not error: `isSupportedType` simply skips the field, so the upload
  // disappears from the install wizard with no diagnostic at all.
  'json_file',
  // ADR-0418 — the id of a connected MCP server.
  'mcp_server',
]);

function isSupportedType(t: string): t is InstallSetupField['type'] {
  return SUPPORTED_TYPES.has(t);
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}
