import { Router } from 'express';
import { removedConductorOnlyTools } from '../plugins/blueprintUpdateConfirmation.js';
import type { Request, Response } from 'express';

import { isDeepStrictEqual } from 'node:util';
import { auditActorFromRequest, recordAdminAudit } from '../auth/adminAuditLog.js';
import type { AdminAuditLog } from '../auth/adminAuditLog.js';

import type { BackgroundJobRegistry } from '../platform/backgroundJobRegistry.js';
import type { ChatAgentWrapIntrospection } from '../platform/chatAgentWrapRegistry.js';
import type { PromptContributionRegistry } from '../platform/promptContributionRegistry.js';
import type { PluginStatusRegistry } from '../platform/pluginStatusRegistry.js';
import type { ServiceRegistry } from '../platform/serviceRegistry.js';
import type { RunInTransaction } from '../platform/transaction.js';
import type { TurnHookRegistry } from '../platform/turnHookRegistry.js';
import { isAuditMode } from '../platform/httpAccessor.js';
import {
  ProviderDependentRebuildError,
  ProviderPluginRebuildError,
  isEffectiveProviderChange,
  reactivateAfterProviderWrite,
} from '../platform/providerDependents.js';
import type { InstallSetupField, PluginActivationResult, SetupOption } from '../api/admin-v1.js';
import { SetupOptionsResolveError, type SetupOptionsResolver } from '../plugins/setupOptionsResolver.js';
import type { ConnectionProbeOutcome } from '../plugins/connectionProbe.js';
import { coerceSetupFieldValue, extractSetupSchema } from '../plugins/installService.js';
import { checkMcpServerSetting, type McpServerSettingSource } from '../plugins/mcpServerSetting.js';
import type { PluginMcpToolGrantStore } from '../plugins/pluginMcpToolGrants.js';
import {
  ConfigChangeRefusedError,
  type InstalledAgent,
  type InstalledRegistry,
} from '../plugins/installedRegistry.js';
import type { PluginCatalog } from '../plugins/manifestLoader.js';
import { pluginLlmProviderId } from '../platform/llmProviderManifest.js';
import {
  isProviderApiKeyVaultKey,
  KERNEL_PROVIDER_CREDENTIAL_SCOPE,
  LEGACY_PROVIDER_CREDENTIAL_SCOPES,
} from '../platform/kernelProviderCredentials.js';
import {
  buildPrivacyPosture,
  readOpenFieldClassification,
  readNameDetectorPosture,
  checkPrivacyConfigValue,
  isPrivacyConfigKey,
  privacySettingsOf,
  type OpenFieldClassificationCounts,
} from '../plugins/privacyPosture.js';
import { checkSetupFieldPattern } from '../plugins/setupFieldPattern.js';
import type { PatternViolation } from '../plugins/setupFieldPattern.js';
import { extractFromJsonFile } from '../plugins/setupJsonFile.js';
import type { JsonFileFailureCode, JsonFileFieldSpec } from '../plugins/setupJsonFile.js';
import type { PublicPathGrantRegistry } from '../platform/publicPathGrants.js';
import type { PublicPathGrantStore } from '../platform/publicPathGrantStore.js';
import type { AccessScopeGrantStore } from '../accessScopes/accessScopeGrantStore.js';
import type { PluginKernelCapabilityGrantStore } from '../platform/pluginKernelCapabilityGrantStore.js';
import type { DirectMessageGrantStore } from '../channels/adminDirectSend/grantStore.js';
import type { SendLogStore } from '../channels/adminDirectSend/sendLog.js';
import { registerDirectSendLogRoute } from './runtimeDirectSends.js';
import type { PluginSandboxTeardown } from '../platform/pluginSandboxTeardown.js';
import type { PluginSqlGrantStore } from '../platform/pluginSqlGrantStore.js';
import type { SecretVault } from '../secrets/vault.js';
import {
  commitGrants,
  declaredPublicPathsOf,
  registerGrantRoutes,
} from './runtimeGrants.js';
import { registerPluginDataRoutes } from './pluginData.js';
import type { PluginDataService } from '../platform/pluginDataService.js';
import type { PreviewTokens } from '../platform/pluginDataPreviewToken.js';
import { activationResultOf } from '../plugins/activationFailure.js';
import { fieldVisitorKey } from '../privacy/fieldClassification/live.js';
import { answerInternalError, CHANGE_FAILED_TEXT, READ_FAILED_TEXT, REQUEST_FAILED_TEXT, WRITE_FAILED_TEXT } from './internalErrorAnswer.js';
import { sessionOf } from '../auth/requestIdentity.js';

/** Per-call budget for invoking a plugin's dynamic options provider. */
const SETUP_OPTIONS_TIMEOUT_MS = 8_000;
/** Hard cap on options returned to the editor. */
const MAX_SETUP_OPTIONS = 500;

/**
 * Runtime introspection endpoints — diagnostic view into what the harness
 * is running right now. Separate from the Store API because the Store
 * contract is shared with the admin UI and has strict typing; the runtime
 * view is administrator-only and can evolve freely.
 *
 * Endpoints mounted under /api/v1/admin/runtime:
 *   GET /installed  — per-agent health (status, activation failures, last
 *                     error). Merges the installed-registry with
 *                     circuit-breaker fields added in M2.
 *   GET /registries — registry counts (services, turn hooks, background
 *                     jobs, chat-agent wrappers, prompt contributions).
 *                     One-shot snapshot of the Phase-0c plumbing state.
 */

interface RuntimeDeps {
  installedRegistry: InstalledRegistry;
  serviceRegistry: ServiceRegistry;
  turnHookRegistry: TurnHookRegistry;
  backgroundJobRegistry: BackgroundJobRegistry;
  // Type-erased read-only view — keeps the route/service layer seam clean.
  chatAgentWrapRegistry: ChatAgentWrapIntrospection;
  promptContributionRegistry: PromptContributionRegistry;
  /** Theme D: post-install credential edits route through the same vault
   *  the install-commit step seeds. Optional so existing test wiring
   *  without secret editing keeps compiling. */
  vault?: SecretVault;
  /** Required by the secret-editor PATCH path to look up which keys are
   *  `secret`/`oauth` (→ vault) vs everything else (→ registry config),
   *  mirroring the install-time `splitSecretsAndConfig`. Optional so
   *  existing test wiring without a catalog keeps compiling — the PATCH
   *  handler falls back to vault-only behaviour when absent. */
  catalog?: PluginCatalog;
  /** Whether a package for this id is on disk (uploaded or built-in).
   *  Without it `GET /installed` cannot tell and reports every entry as it
   *  is stored. */
  hasPackage?: (id: string) => boolean;
  /** Called after a successful config or secret edit. Tears down the
   *  current runtime instance and re-activates it so the plugin reads
   *  the fresh values — most plugins cache config at activate-time. */
  reactivate?: (agentId: string) => Promise<void>;
  /** #2043 — see `GrantRouteDeps.onGrantsChanged`. */
  onGrantsChanged?: (agentId: string) => Promise<void>;
  /** #2043 — see `GrantRouteDeps.onGrantsWritten`. */
  onGrantsWritten?: (agentId: string) => Promise<void>;
  /** #1860 — did the last reactivation of `agentId` wait for a restart? */
  restartPending?: (agentId: string) => boolean;
  /** See `GrantRouteDeps.uninstalling`. */
  uninstalling?: (agentId: string) => boolean;
  /** Live-plugin tool invoker for dynamic setup-field options (post-install).
   *  Optional so existing test wiring keeps compiling — the setup-options
   *  endpoint 503s when absent, and PATCH /config falls back to opaque-id
   *  validation for multiselect fields. */
  setupOptions?: SetupOptionsResolver;
  /** Epic #470 C4 / H1 — durable administrator consent for unauthenticated plugin
   *  path prefixes. Optional so existing test wiring keeps compiling; the
   *  public-path endpoints 503 when absent. */
  publicPathGrantStore?: PublicPathGrantStore;
  /** The live ownership registry, so a consent change takes effect without a
   *  restart. Optional for the same reason — without it, a grant is persisted
   *  and applies on the plugin's next activation. */
  publicPathGrants?: PublicPathGrantRegistry;
  /** Epic #470 C16 (#817) — durable administrator consent for `permissions.sql`.
   *  Optional for the same reason as the two above; the grants endpoint answers
   *  503 for an `sql: true` request when it is absent, and reports the SQL grant
   *  as ungranted (the fail-closed reading the activation path already uses). */
  sqlGrantStore?: PluginSqlGrantStore;
  /** ADR-0407 — administrator grants of kernel capabilities without an agent. */
  kernelCapabilityGrantStore?: PluginKernelCapabilityGrantStore;
  /** ADR 0424 — administrator bindings of a plugin's access scopes. */
  accessScopeGrantStore?: AccessScopeGrantStore;
  /** ADR-0420 — administrator grants of direct messages, with their policy. */
  directMessageGrantStore?: DirectMessageGrantStore;
  /** ADR-0420 — see `DirectMessageGrantDeps.agentExists`. */
  agentExists?: (agentSlug: string) => boolean;
  /** ADR-0420 — see `DirectMessageGrantDeps.knownPersonIds`. */
  knownPersonIds?: (personIds: readonly string[]) => Promise<ReadonlySet<string>>;
  /** ADR-0420 — the send log behind `GET /installed/:id/direct-sends`. */
  adminDirectSendLog?: SendLogStore;
  /** #2522 — see `GrantRouteDeps.tearDownPluginSandbox`. */
  tearDownPluginSandbox?: PluginSandboxTeardown;
  /** #1347 — consent changes land in the admin audit trail. */
  audit?: Pick<AdminAuditLog, 'record'>;
  /** ADR 0482 — see `GrantRouteDeps.transaction`. */
  transaction?: RunInTransaction;
  /** #1453 — the plugins' pushed `ctx.status`, so `GET /installed` can report
   *  a refused credential next to the registry's own view. Without it the
   *  endpoint answers `action_status: null` for everything, which is what it
   *  did before this issue. */
  pluginStatusRegistry?: Pick<PluginStatusRegistry, 'get'>;
  /** #1453 — re-run one plugin's `verifyConnection` export in place. Resolves
   *  to `undefined` when that plugin declares no probe.
   *
   *  REQUIRED, unlike most of this interface: an optional verifier would ship
   *  a 503 branch, and administrator-facing copy for it, describing a state no
   *  deployment can reach — `index.ts` always wires one. Test wiring passes a
   *  stub. */
  verifyConnection: (
    agentId: string,
  ) => Promise<ConnectionProbeOutcome | undefined>;
  /** #1556 follow-up — open field-classification candidates for the posture
   *  banner; `visitor` (the requesting admin, `fieldVisitorKey`) scopes the
   *  "auto-approved since your last visit" count. Absent on the in-memory
   *  backend: the posture reports zeros. */
  countOpenFieldClassification?: (visitor?: string) => Promise<OpenFieldClassificationCounts>;
  /** #2574 (ADR 0425) — inventory and purge of what an uninstalled plugin
   *  left. Absent: the `/plugin-data` routes answer 503, and a SQL grant is
   *  not checked for leftover data. */
  pluginData?: PluginDataService;
  /** #2574 — signs the purge preview token. Absent: no purge. */
  pluginDataPreviewTokens?: PreviewTokens;
  /** ADR-0418 — server registry for `mcp_server` setup fields. Absent: an
   *  edit of such a field is refused (fail closed). */
  mcpServerSettingSource?: McpServerSettingSource;
  /** ADR-0418 — plugin MCP grants with a tool list (`mcp_tools` on the grants surface). */
  mcpToolGrantStore?: PluginMcpToolGrantStore;
}

/** `status` of an installed entry without a package in `GET /installed`. */
export const PACKAGE_MISSING_STATUS = 'package_missing';

export function createRuntimeRouter(deps: RuntimeDeps): Router {
  const router = Router();

  router.get('/installed', (_req: Request, res: Response) => {
    const rows = deps.installedRegistry.list().map((entry) => {
      // An entry whose package is gone is visited by no runtime: it is not
      // running, and the status the registry still holds says nothing. The
      // answer is derived here; the registry is not rewritten.
      const packageMissing = deps.hasPackage ? !deps.hasPackage(entry.id) : false;
      return {
        id: entry.id,
        installed_version: entry.installed_version,
        installed_at: entry.installed_at,
        status: packageMissing ? PACKAGE_MISSING_STATUS : entry.status,
        registry_status: entry.status,
        package_missing: packageMissing,
        activation_failure_count: entry.activation_failure_count ?? 0,
        last_activation_error: entry.last_activation_error ?? null,
        last_activation_error_at: entry.last_activation_error_at ?? null,
        last_activation_error_code: activationResultOf(entry)?.error_code ?? null,
        // #1453 — a plugin can activate perfectly and still be unusable because
        // the target system refuses its credentials. That verdict lives in the
        // status channel, so an administrator reading this endpoint alone used to see
        // `active` / `last_activation_error: null` and nothing else.
        action_status: deps.pluginStatusRegistry?.get(entry.id) ?? null,
      };
    });
    res.json({ items: rows, total: rows.length });
  });

  // GET /privacy-posture — #1507/#1508. Is a Privacy Shield provider live, and
  // does the org-wide `IDARIA_PRIVACY_FORCE_SHIELDED` clamp apply? Read by the
  // dashboard/admin banner and the per-plugin privacy picker. Behind
  // requireAuth with the rest of this router, never on /health.
  router.get('/privacy-posture', async (req: Request, res: Response) => {
    const posture = buildPrivacyPosture({
      serviceRegistry: deps.serviceRegistry,
      installedRegistry: deps.installedRegistry,
      ...(deps.catalog ? { catalog: deps.catalog } : {}),
      env: process.env,
    });
    // #1562 — the name detector's state; probes the sidecar (short timeout).
    const nameDetector = posture.shield_active
      ? await readNameDetectorPosture(deps.serviceRegistry)
      : null;
    const openFields = await readOpenFieldClassification(
      deps.countOpenFieldClassification,
      sessionOf(req) ? fieldVisitorKey(req) : undefined,
    );
    res.json({ ...posture, name_detector: nameDetector, ...openFields });
  });

  // GET /installed/:id — full entry for ONE installed plugin including
  // its non-secret `config`. Slice 2.5 — used by the Admin-UI's
  // Privacy-Mode quick-picker to read the current `_privacy_mode` value
  // so the dropdown can initialise with the stored selection.
  router.get('/installed/:id', (req: Request, res: Response) => {
    const rawId = req.params['id'];
    const id = typeof rawId === 'string' ? rawId : undefined;
    if (!id) {
      res
        .status(400)
        .json({ code: 'runtime.invalid_id', message: 'missing id' });
      return;
    }
    const entry = deps.installedRegistry.get(id);
    if (!entry) {
      res.status(404).json({
        code: 'runtime.not_installed',
        message: `agent '${id}' is not installed`,
      });
      return;
    }
    // The same derived answer as the list: an entry without a package.
    const packageMissing = deps.hasPackage ? !deps.hasPackage(entry.id) : false;
    res.json({
      id: entry.id,
      installed_version: entry.installed_version,
      installed_at: entry.installed_at,
      status: packageMissing ? PACKAGE_MISSING_STATUS : entry.status,
      registry_status: entry.status,
      package_missing: packageMissing,
      config: entry.config,
      activation_failure_count: entry.activation_failure_count ?? 0,
      last_activation_error: entry.last_activation_error ?? null,
      last_activation_error_at: entry.last_activation_error_at ?? null,
      last_activation_error_code: activationResultOf(entry)?.error_code ?? null,
    });
  });

  // POST /installed/:id/confirm-update — ADR-0423. The installed package
  // stopped declaring tools `conductor_only` (a bundled reconcile, or a path
  // that asked no one); it does not start until an administrator confirms that
  // agents holding the plugin may now reach them. Records the current
  // declaration as accepted and reactivates.
  router.post('/installed/:id/confirm-update', async (req: Request, res: Response) => {
    const id = readId(req);
    if (!id) {
      res.status(400).json({ code: 'runtime.invalid_id', message: 'missing id' });
      return;
    }
    const entry = deps.installedRegistry.get(id);
    if (!entry) {
      res.status(404).json({ code: 'runtime.not_installed', message: `agent '${id}' is not installed` });
      return;
    }
    const plugin = deps.catalog?.get(id)?.plugin;
    if (!plugin || !deps.installedRegistry.acceptConductorOnlyTools) {
      res.status(503).json({ code: 'runtime.confirm_unavailable', message: 'no catalog or registry to confirm against' });
      return;
    }
    const dropped = removedConductorOnlyTools(entry, plugin);
    if (dropped.length === 0) {
      res.status(409).json({ code: 'runtime.nothing_to_confirm', message: `agent '${id}' has no update waiting for confirmation` });
      return;
    }
    // The administrator confirms the version they saw: a different one (a newer
    // bundle after a restart) is not confirmed by this click.
    const toVersion = (req.body as { to_version?: unknown } | undefined)?.to_version;
    if (toVersion !== plugin.version) {
      res.status(409).json({
        code: 'runtime.version_mismatch',
        message: `confirm the version that waits: '${plugin.version}'`,
        details: { to_version: plugin.version, conductor_only_removed: dropped },
      });
      return;
    }
    await deps.installedRegistry.acceptConductorOnlyTools(id, plugin.conductor_only_tools ?? []);
    await recordAdminAudit(deps.audit, req, {
      action: 'plugin.conductor_only_removed',
      target: 'plugin:' + id,
      before: { conductor_only_tools: entry.conductor_only_tools ?? [] },
      after: { conductor_only_tools: plugin.conductor_only_tools ?? [], removed: dropped, to_version: plugin.version },
    });
    console.warn(`[security-audit] conductor_only removed confirmed for ${id} ${plugin.version}: ${dropped.join(', ')}`);
    // A plugin an administrator set inactive stays so; the confirmation only lets it start.
    if (entry.status === 'inactive') {
      res.json({ confirmed: true, conductor_only_removed: dropped, to_version: plugin.version, activated: false });
      return;
    }
    await deps.installedRegistry.clearActivationError(id);
    if (!deps.reactivate) {
      res.json({ confirmed: true, conductor_only_removed: dropped, to_version: plugin.version, activated: false, restart_pending: true });
      return;
    }
    try {
      await deps.reactivate(id);
      res.json({ confirmed: true, conductor_only_removed: dropped, to_version: plugin.version, activated: true });
    } catch (err) {
      // A plugin that does not start is recorded on its entry, not thrown.
      const details = { confirmed: true, conductor_only_removed: dropped, to_version: plugin.version };
      answerInternalError(res, { status: 502, code: 'runtime.reactivate_failed', text: CHANGE_FAILED_TEXT, extra: { details } }, err, 'runtime');
    }
  });

  // POST /installed/:id/verify — #1453. Re-run the plugin's OWN credential
  // check against the target system, now, without a reactivation.
  //
  // The same probe runs automatically on every activation (fresh install, boot,
  // and the reactivation that follows a setup-field edit). This endpoint exists
  // for the case none of those cover: a key revoked or repaired UPSTREAM, with
  // nothing on the idaria side having changed. Without it the only way to
  // re-check was to save a field you did not want to change.
  //
  // Deliberately a POST: it talks to a third-party system and writes the
  // plugin's administrator-facing status. Mirrors POST /admin/providers/:id/verify,
  // which does the same job for LLM credentials.
  router.post('/installed/:id/verify', async (req: Request, res: Response) => {
    const id = readId(req);
    if (!id) {
      res.status(400).json({ code: 'runtime.invalid_id', message: 'missing id' });
      return;
    }
    const entry = deps.installedRegistry.get(id);
    if (!entry) {
      res.status(404).json({
        code: 'runtime.not_installed',
        message: `agent '${id}' is not installed`,
      });
      return;
    }
    if (entry.status !== 'active') {
      // A plugin that never came up has no context to probe with, and the
      // answer the administrator needs is already in `last_activation_error`.
      // Answering 'inconclusive' here would blur the two failures #1452 and
      // #1453 exist to keep apart.
      res.status(409).json({
        code: 'runtime.not_active',
        message: `agent '${id}' is not active (status '${entry.status}') — there is nothing running to probe`,
      });
      return;
    }
    let outcome: ConnectionProbeOutcome | undefined;
    try {
      outcome = await deps.verifyConnection(id);
    } catch (err) {
      // `runConnectionProbe` never rejects, so reaching this means the kernel
      // wiring itself failed, not the plugin's check. Still not a 500 story
      // about the credentials: say what is unknown.
      answerInternalError(res, { status: 502, code: 'runtime.verify_failed', text: REQUEST_FAILED_TEXT }, err, 'runtime');
      return;
    }

    // `undefined` means the plugin exports no `verifyConnection`. That is not
    // a healthy answer and must never read as one — same vocabulary the LLM
    // provider verifier uses for a credential it could not probe.
    res.json(
      outcome ?? { status: 'inconclusive' as const, reason: 'no_probe' as const },
    );
  });

  // PATCH /installed/:id/config — merges into non-secret config values.
  // Caller supplies a PARTIAL config patch as request body; the patch is
  // shallow-merged into the existing config (only the keys present in the
  // body are touched). To explicitly clear a key, send it with `null`.
  // Secrets stay in the vault and are not touched here. Some plugins cache
  // config at activate-time; a restart/re-activate may be needed for those
  // to see the change. The response echoes the updated entry so the UI can
  // refresh inline.
  //
  // Slice 2.5 — Used by the Admin-UI's Privacy-Mode quick-picker on
  // an installed plugin to send `{ _privacy_mode: 'bypass' }` without
  // having to round-trip the entire setup_schema.
  router.patch(
    '/installed/:id/config',
    async (req: Request, res: Response) => {
      const rawId = req.params['id'];
      const id = typeof rawId === 'string' ? rawId : undefined;
      if (!id) {
        res
          .status(400)
          .json({ code: 'runtime.invalid_id', message: 'missing id' });
        return;
      }
      const body: unknown = req.body;
      if (typeof body !== 'object' || body === null || Array.isArray(body)) {
        res.status(400).json({
          code: 'runtime.invalid_config',
          message: 'body must be a JSON object',
        });
        return;
      }
      const installed = deps.installedRegistry.get(id);
      if (!installed) {
        res.status(404).json({
          code: 'runtime.not_installed',
          message: `agent '${id}' is not installed`,
        });
        return;
      }
      // Shallow merge: existing config + body patch. `null` values clear
      // the key, anything else overwrites or adds.
      const patch = body as Record<string, unknown>;
      const written = Object.keys(patch).filter((k) => patch[k] !== null);
      if (refuseProviderKeyOutsideKernelScope(res, id, written)) return;
      const nextConfig: Record<string, unknown> = { ...installed.config };
      for (const [k, v] of Object.entries(patch)) {
        if (v === null) {
          delete nextConfig[k];
          continue;
        }
        // #1510 — the two kernel-synthetic privacy keys are validated and
        // normalised; every other key keeps the behaviour below.
        if (isPrivacyConfigKey(k)) {
          const checked = checkPrivacyConfigValue(k, v);
          if (!checked.ok) {
            res.status(400).json({
              code: 'runtime.invalid_config',
              message: checked.message,
            });
            return;
          }
          nextConfig[k] = checked.value;
          continue;
        }
        // Fields declaring `options_provider` carry a multiselect array; they
        // are validated against the live provider and stored JSON-encoded.
        // Every other key keeps the legacy blind-merge behaviour.
        const optField = findOptionsProviderField(deps.catalog, id, k);
        if (optField) {
          const checked = await validateMultiselectValue(
            v,
            id,
            optField,
            deps.setupOptions,
          );
          if ('error' in checked) {
            res.status(400).json(checked.error);
            return;
          }
          nextConfig[k] = checked.value;
          continue;
        }
        nextConfig[k] = v;
      }
      try {
        await deps.installedRegistry.updateConfig(id, nextConfig);
        await auditPrivacyChange(deps, req, id, installed.config, nextConfig);
        await auditPluginConfigChange(deps, req, id, installed.config, nextConfig);
        // #1076 — an `llm_provider` change also rebuilds the plugins that
        // inherit it (extras from the agent runtime), dependents first.
        await reactivateAfterProviderWrite(providerWriteDeps(deps), id, {
          providerChanged: isEffectiveProviderChange(installed.config, nextConfig),
          providerWritten: Object.hasOwn(patch, 'llm_provider'),
        });
        const updated = deps.installedRegistry.get(id);
        res.json({
          updated: updated
            ? {
                id: updated.id,
                config: updated.config,
                status: updated.status,
              }
            : null,
          // #1497 — did the plugin come back up on the new values?
          activation: activationWithRestart(deps, updated),
        });
      } catch (err) {
        if (err instanceof ProviderDependentRebuildError || err instanceof ProviderPluginRebuildError) {
          res.status(500).json(dependentRebuildFailure(err));
          return;
        }
        if (answerConfigChangeRefused(res, err)) return;
        answerInternalError(res, { code: 'runtime.update_failed', text: CHANGE_FAILED_TEXT }, err, `runtime ${JSON.stringify(id)}`);
      }
    },
  );

  // GET /installed/:id/setup-options/:fieldKey — dynamic, post-install options
  // for a field that declares `options_provider`. Resolves the named toolkit
  // tool on the ACTIVE plugin and returns the choices for the editor. Advisory
  // for the UI only; PATCH /config re-validates server-side (trust boundary).
  // Concurrent identical requests share one provider invocation.
  const optionsInFlight = new Map<string, Promise<SetupOption[] | null>>();
  router.get(
    '/installed/:id/setup-options/:fieldKey',
    async (req: Request, res: Response) => {
      const id = readId(req);
      const rawField = req.params['fieldKey'];
      const fieldKey = typeof rawField === 'string' ? rawField : '';
      if (!id || !fieldKey) {
        res.status(400).json({
          code: 'runtime.invalid_id',
          message: 'missing id or fieldKey',
        });
        return;
      }
      if (!deps.installedRegistry.get(id)) {
        res.status(404).json({
          code: 'runtime.not_installed',
          message: `agent '${id}' is not installed`,
        });
        return;
      }
      const field = findOptionsProviderField(deps.catalog, id, fieldKey);
      if (!field) {
        res.status(400).json({
          code: 'runtime.no_options_provider',
          message: `field '${fieldKey}' declares no options_provider`,
        });
        return;
      }
      const resolver = deps.setupOptions;
      if (!resolver) {
        res.status(503).json({
          code: 'runtime.options_unavailable',
          message: 'dynamic setup-options are not available on this core',
        });
        return;
      }
      const cacheKey = `${id}::${fieldKey}`;
      try {
        let pending = optionsInFlight.get(cacheKey);
        if (!pending) {
          pending = withTimeout(
            resolver.resolveSetupOptions(id, field.toolId, {}),
            SETUP_OPTIONS_TIMEOUT_MS,
            'setup-options provider timed out',
          ).then((raw) => normalizeSetupOptions(raw));
          optionsInFlight.set(cacheKey, pending);
          void pending
            .catch(() => undefined)
            .finally(() => optionsInFlight.delete(cacheKey));
        }
        const options = await pending;
        if (options === null) {
          res.status(502).json({
            code: 'runtime.options_provider_bad_shape',
            message: 'provider did not return an options array',
          });
          return;
        }
        res.json({ options });
      } catch (err) {
        sendOptionsError(res, err);
      }
    },
  );

  // ── Epic #470 C16 (#817) — the unified administrator consent surface ───────────
  //
  // GET  /installed/:id/grants   what the manifest asks for, what the admin
  //                              granted, the resulting install state, and what
  //                              is still missing
  // PUT  /installed/:id/grants   { sql?: boolean, public_paths?: string[] }
  //
  // Lives in `runtimeGrants.ts`; see that module's header for why both grants
  // share one route, why the ledger comes from the manifest and the consenting
  // identity from the session, and why the plugin is re-activated in-process
  // rather than the administrator being told to restart the kernel.
  registerGrantRoutes(router, deps);
  // ADR-0420 — whom a plugin let an agent write to (no text).
  registerDirectSendLogRoute(router, deps);

  // ── #2574 (ADR 0425) — data an uninstalled plugin left behind ─────────────
  // GET /plugin-data, GET|DELETE /plugin-data/:id — see `pluginData.ts`.
  registerPluginDataRoutes(router, {
    installedRegistry: deps.installedRegistry,
    ...(deps.pluginData ? { pluginData: deps.pluginData } : {}),
    ...(deps.pluginDataPreviewTokens ? { previewTokens: deps.pluginDataPreviewTokens } : {}),
    ...(deps.sqlGrantStore ? { sqlGrantStore: deps.sqlGrantStore } : {}),
  });

  // ── Epic #470 C4 / H1 — public-path consent (ALIAS over the same core) ────
  //
  // GET  /installed/:id/public-paths        what the manifest asks for, and
  //                                         which of those the administrator granted
  // PUT  /installed/:id/public-paths        { paths: string[] } — the complete
  //                                         consented set (grants what is new,
  //                                         revokes what is missing)
  //
  // PUT takes the FULL set rather than a single path on purpose: consent to an
  // unauthenticated surface should be reviewed as a whole. "Add one more" and
  // "here is the complete list I agree to" are different administrator intents, and
  // only the second one is safe to build a UI on.
  //
  // SUPERSEDED BY `/grants`, KEPT VERBATIM. Every shipped administrator guide
  // documents this exact URL and body — `@idaria/dev-platform`'s ships a `curl`
  // for it — so it stays, answering the shape it always has, over the same core
  // the new route uses. Deleting it would break the one documented way an
  // administrator grants a public path today, in the very release that finally gives
  // them a UI for it.
  router.get('/installed/:id/public-paths', async (req: Request, res: Response) => {
    const id = typeof req.params['id'] === 'string' ? req.params['id'] : undefined;
    if (!id) {
      res.status(400).json({ code: 'runtime.invalid_id', message: 'missing id' });
      return;
    }
    if (!deps.publicPathGrantStore) {
      res.status(503).json({
        code: 'runtime.public_paths_unavailable',
        message: 'public-path grants require a database — none is configured',
      });
      return;
    }
    const declared = declaredPublicPathsOf(deps, id);
    const granted = await deps.publicPathGrantStore.listForPlugin(id);
    res.json({
      id,
      declared,
      // Reported per declared path rather than as a bare list, so the UI can
      // render "asked for, not granted" — the state that matters — without
      // having to diff two arrays and get the semantics wrong.
      paths: declared.map((path) => ({ path, granted: granted.has(path) })),
      // A grant whose declaration disappeared (plugin downgraded, manifest
      // edited). Surfaced rather than hidden: it grants nothing today, but an
      // administrator should be able to see and clear it.
      orphaned: [...granted].filter((path) => !declared.includes(path)),
    });
  });

  router.put('/installed/:id/public-paths', async (req: Request, res: Response) => {
    const id = typeof req.params['id'] === 'string' ? req.params['id'] : undefined;
    if (!id) {
      res.status(400).json({ code: 'runtime.invalid_id', message: 'missing id' });
      return;
    }
    if (!deps.publicPathGrantStore) {
      res.status(503).json({
        code: 'runtime.public_paths_unavailable',
        message: 'public-path grants require a database — none is configured',
      });
      return;
    }
    const body = req.body as { paths?: unknown } | null;
    const requested = body?.paths;
    if (!Array.isArray(requested) || requested.some((p) => typeof p !== 'string')) {
      res.status(400).json({
        code: 'runtime.invalid_public_paths',
        message: 'body.paths must be an array of strings',
      });
      return;
    }
    // Everything past this point — the "consent cannot exceed the declaration"
    // gate, the syntactic re-check, the one transaction for the rows and their
    // audit row (ADR 0482), the registry update after the commit — is
    // `commitGrants`. This route only translates the old
    // body in and the old body out.
    //
    // The RESPONSE shape stays `{ id, paths }`, because that is what this route
    // has always answered and what an administrator's script parses. The richer state
    // view is one GET on `/grants` away for anyone who wants it.
    const view = await commitGrants(
      deps,
      id,
      { publicPaths: [...new Set(requested as string[])] },
      req,
      res,
    );
    if (view) res.json({ id, paths: [...view.granted.public_paths] });
  });

  // PATCH /installed/:id/audit-mode — #91 administrator mode switch for an
  // audit/scanner plugin. Body: { mode: 'single-host'|'allowlist'|'public-web' }.
  // Rejected unless the manifest declares permissions.network.web_scanner.
  // Merges `audit_mode` into the registry config (other keys untouched) and
  // re-activates so the egress filter picks up the new mode.
  router.patch(
    '/installed/:id/audit-mode',
    async (req: Request, res: Response) => {
      const rawId = req.params['id'];
      const id = typeof rawId === 'string' ? rawId : undefined;
      if (!id) {
        res
          .status(400)
          .json({ code: 'runtime.invalid_id', message: 'missing id' });
        return;
      }
      const body = req.body as { mode?: unknown } | null;
      const mode = body?.mode;
      if (!isAuditMode(mode)) {
        res.status(400).json({
          code: 'runtime.invalid_audit_mode',
          message:
            "mode must be one of 'single-host', 'allowlist', 'public-web'",
        });
        return;
      }
      const installed = deps.installedRegistry.get(id);
      if (!installed) {
        res.status(404).json({
          code: 'runtime.not_installed',
          message: `agent '${id}' is not installed`,
        });
        return;
      }
      const permissions = deps.catalog?.get(id)?.plugin.permissions_summary;
      if (permissions?.network_web_scanner !== true) {
        res.status(400).json({
          code: 'runtime.not_web_scanner',
          message:
            `agent '${id}' does not declare permissions.network.web_scanner — ` +
            'audit_mode applies only to audit/scanner plugins',
        });
        return;
      }
      const stored = installed.config?.['audit_mode'];
      const fallback = permissions.network_default_audit_mode;
      const previous = isAuditMode(stored) ? stored : isAuditMode(fallback) ? fallback : 'single-host';
      try {
        await deps.installedRegistry.updateConfig(id, {
          ...installed.config,
          audit_mode: mode,
        });
        // The override is durable even if reactivation fails. Audit only the effective modes.
        if (previous !== mode) {
          await recordAdminAudit(deps.audit, req, {
            action: 'plugin.config_change',
            target: 'plugin:' + id,
            before: { settings: { audit_mode: previous } },
            after: { settings: { audit_mode: mode }, fieldsChanged: 1 },
          });
        }
        if (deps.reactivate) {
          await deps.reactivate(id);
        }
        res.json({ id, audit_mode: mode });
      } catch (err) {
        if (answerConfigChangeRefused(res, err)) return;
        answerInternalError(res, { code: 'runtime.update_failed', text: CHANGE_FAILED_TEXT }, err, `runtime ${JSON.stringify(id)}`);
      }
    },
  );

  // ── GET /installed/:id/secrets ─────────────────────────────────────
  // Vault key NAMES only — values are never returned. The non-secret
  // setup values stored in `registry.config` are returned in full as
  // `config_values`, because they're not sensitive (enum choices, URLs,
  // public flags) and the post-install editor needs them to render the
  // current selection in dropdowns / text fields.
  //
  // `keys`          — secret-typed key names (→ vault). Names only.
  // `config_keys`   — non-secret setup-field names stored in
  //                   registry.config. Sorted; redundant with
  //                   `config_values` keys but kept for backwards-compat
  //                   with older clients.
  // `config_values` — actual stored non-secret values, stringified.
  //                   Mirrors the install-time split: `field.type ===
  //                   'secret' | 'oauth'` → vault (no value here),
  //                   everything else → registry.config (value here).
  router.get(
    '/installed/:id/secrets',
    async (req: Request, res: Response) => {
      const id = readId(req);
      if (!id) {
        res
          .status(400)
          .json({ code: 'runtime.invalid_id', message: 'missing id' });
        return;
      }
      const installed = deps.installedRegistry.get(id);
      if (!installed) {
        res.status(404).json({
          code: 'runtime.not_installed',
          message: `agent '${id}' is not installed`,
        });
        return;
      }
      if (!deps.vault) {
        res.status(503).json({
          code: 'runtime.vault_unavailable',
          message: 'vault not wired into runtime route',
        });
        return;
      }
      try {
        const keys = await deps.vault.listKeys(id);
        const configValues = stringifyConfigValues(installed.config, resolveTypedFields(deps.catalog, id));
        const configKeys = Object.keys(configValues);
        res.json({
          keys: keys.sort(),
          config_keys: configKeys.sort(),
          config_values: configValues,
        });
      } catch (err) {
        answerInternalError(res, { code: 'runtime.vault_read_failed', text: READ_FAILED_TEXT }, err, `runtime ${JSON.stringify(id)}`);
      }
    },
  );

  // ── PATCH /installed/:id/secrets ───────────────────────────────────
  // Theme D: post-install credential edits. Some plugins emit secrets
  // only after the first authenticated call (refresh-tokens, webhook
  // secrets returned by the provider after registration), so the
  // install-commit form is the wrong moment to capture them. This
  // endpoint mirrors `installService.deps.vault.setMany` and lets the
  // administrator upsert / delete keys after install.
  //
  // Routing rule (mirrors install-time `splitSecretsAndConfig`):
  //   field.type === 'secret' | 'oauth'  →  vault
  //   anything else (string/url/enum/…)   →  registry.config
  // Falls back to vault-only when no catalog entry / setup-schema is
  // available (legacy plugins without a manifest).
  //
  // Body shape: { set?: Record<string, string>, delete?: string[] }
  // Response  : { keys: string[], config_keys: string[] }  (sorted, post-update)
  //
  // Owner-scope: vault namespaces are per-pluginId, not per-user. The
  // platform's auth layer gates the admin route mount; this handler
  // does NOT add a second per-user check because installed agents are
  // a global resource in the current architecture. Adding per-user
  // ACL would require a wider auth-model change (see roadmap).
  router.patch(
    '/installed/:id/secrets',
    async (req: Request, res: Response) => {
      const id = readId(req);
      if (!id) {
        res
          .status(400)
          .json({ code: 'runtime.invalid_id', message: 'missing id' });
        return;
      }
      const installed = deps.installedRegistry.get(id);
      if (!installed) {
        res.status(404).json({
          code: 'runtime.not_installed',
          message: `agent '${id}' is not installed`,
        });
        return;
      }
      if (!deps.vault) {
        res.status(503).json({
          code: 'runtime.vault_unavailable',
          message: 'vault not wired into runtime route',
        });
        return;
      }

      const body: unknown = req.body;
      if (typeof body !== 'object' || body === null || Array.isArray(body)) {
        res.status(400).json({
          code: 'runtime.invalid_secrets_body',
          message: 'body must be a JSON object with `set` and/or `delete`',
        });
        return;
      }
      const setEntries = parseSetEntries(
        (body as { set?: unknown }).set,
      );
      const deleteKeys = parseDeleteKeys(
        (body as { delete?: unknown }).delete,
      );
      if (setEntries === 'invalid' || deleteKeys === 'invalid') {
        res.status(400).json({
          code: 'runtime.invalid_secrets_body',
          message:
            '`set` must be Record<string,string>; `delete` must be string[]',
        });
        return;
      }
      if (
        Object.keys(setEntries).length === 0 &&
        deleteKeys.length === 0
      ) {
        res.status(400).json({
          code: 'runtime.empty_secrets_patch',
          message: 'patch must include at least one `set` or `delete` entry',
        });
        return;
      }

      // OM-17 — validate VALUES before anything is written. Until this landed,
      // the only checks here were shape checks (`Record<string,string>`), so a
      // masked field happily accepted a Google account password and reported
      // "gespeichert". The vault write is the server's responsibility, so the
      // gate has to be here — a client-side check alone is theatre.
      //
      // Fail-closed on the FIRST violation and write NOTHING: a partial write
      // would leave the plugin in a half-configured state that the readiness
      // computation would report as configured.
      const violation = await findPatternViolation(deps.catalog, id, setEntries);
      if (violation) {
        res.status(400).json({
          code: 'runtime.setup_field_invalid',
          message: `value for '${violation.field}' does not match the expected format`,
          field: violation.field,
          // Only ever the manifest's own hint, resolved to ENGLISH — this
          // process has no request locale, and guessing one would smuggle an
          // untranslatable string through the API. It is the fallback for
          // clients without a manifest; the web-ui resolves `pattern_hint`
          // itself from `field`. When the manifest declared no hint, this is
          // absent and the UI renders its own localized copy.
          // See `setupFieldPattern.ts` → `PatternViolation.hint`.
          ...(violation.hint !== undefined ? { hint: violation.hint } : {}),
        });
        return;
      }

      await applySetupValues(deps, req, id, installed, setEntries, deleteKeys, res);
    },
  );

  // ── POST /installed/:id/secrets/from-json ──────────────────────────
  // #603 (OM-17) — a `json_file` setup field: the administrator uploads the
  // credential file instead of transcribing values out of it.
  //
  // The near-miss this closes: a tester typed their real Google account
  // password into `gw_sa_private_key`, because the form asked them to copy two
  // values out of a service-account key into an email field and a masked field
  // stacked beneath it — the visual pattern of a login. #599 made that mistake
  // detectable; this makes it unavailable.
  //
  // The parse happens HERE, not in the browser: a client that decides which
  // bytes become `gw_sa_private_key` is a client that can be made to decide
  // wrongly. The raw document is never persisted and never echoed back — the
  // response names the derived KEYS only, exactly like the PATCH above.
  //
  // The derived values then go down the SAME `applySetupValues` path as typed
  // ones, so pattern validation, the vault/config split, reactivation and the
  // response shape cannot drift between "typed it" and "uploaded it".
  router.post(
    '/installed/:id/secrets/from-json',
    async (req: Request, res: Response) => {
      const id = readId(req);
      if (!id) {
        res.status(400).json({ code: 'runtime.invalid_id', message: 'missing id' });
        return;
      }
      const installed = deps.installedRegistry.get(id);
      if (!installed) {
        res.status(404).json({
          code: 'runtime.not_installed',
          message: `agent '${id}' is not installed`,
        });
        return;
      }
      if (!deps.vault) {
        res.status(503).json({
          code: 'runtime.vault_unavailable',
          message: 'vault not wired into runtime route',
        });
        return;
      }
      const body: unknown = req.body;
      const fieldKey =
        typeof body === 'object' && body !== null && !Array.isArray(body)
          ? (body as { field?: unknown }).field
          : undefined;
      const content =
        typeof body === 'object' && body !== null && !Array.isArray(body)
          ? (body as { content?: unknown }).content
          : undefined;
      if (typeof fieldKey !== 'string' || typeof content !== 'string') {
        res.status(400).json({
          code: 'runtime.invalid_json_file_body',
          message: 'body must be { field: string, content: string }',
        });
        return;
      }

      // The SPEC comes from the manifest, never from the request: the caller
      // names which field it is uploading for, and the server looks up what
      // that field is allowed to extract. A caller-supplied `extracts` would let
      // anyone write any vault key from any file.
      const spec = resolveJsonFileField(deps.catalog, id, fieldKey);
      if (!spec) {
        res.status(400).json({
          code: 'runtime.unknown_json_file_field',
          message: `'${fieldKey}' is not a json_file setup field of '${id}'`,
        });
        return;
      }

      const outcome = extractFromJsonFile(content, spec);
      if (!outcome.ok) {
        res.status(400).json({
          // Spelled out as LITERALS in JSON_FILE_ERROR_CODES rather than built
          // with a template. The errorHelp coverage guard
          // (`web-ui/app/_lib/__tests__/errorHelpCoverage.test.ts`) scans these
          // sources for error-code literals to prove every emitted one has
          // administrator help copy — a template-built value is invisible to it, so
          // the copy could silently rot. Literals also make each value greppable
          // from the message catalogue back to the line that emits it.
          code: JSON_FILE_ERROR_CODES[outcome.failure.code],
          message: outcome.failure.message,
          field: fieldKey,
        });
        return;
      }
      await applySetupValues(deps, req, id, installed, outcome.values, [], res);
    },
  );

  router.get('/registries', (_req: Request, res: Response) => {
    res.json({
      services: {
        providers: deps.serviceRegistry.names(),
        count: deps.serviceRegistry.names().length,
      },
      turn_hooks: deps.turnHookRegistry.counts(),
      background_jobs: {
        names: deps.backgroundJobRegistry.names(),
        count: deps.backgroundJobRegistry.names().length,
      },
      chat_agent_wrappers: {
        labels: deps.chatAgentWrapRegistry.labels(),
        count: deps.chatAgentWrapRegistry.count(),
      },
      prompt_contributions: {
        labels: deps.promptContributionRegistry.labels(),
        count: deps.promptContributionRegistry.count(),
      },
    });
  });

  return router;
}

/**
 * #603 — `JsonFileFailure['code']` → the wire error code.
 *
 * Exhaustive by type: adding a failure kind to `setupJsonFile.ts` without a
 * code here is a compile error, which is the point. Each value is a literal so
 * the errorHelp coverage guard can see it.
 */
const JSON_FILE_ERROR_CODES: Record<JsonFileFailureCode, string> = {
  too_large: 'runtime.json_file_too_large',
  not_json: 'runtime.json_file_not_json',
  not_an_object: 'runtime.json_file_not_an_object',
  unexpected_document: 'runtime.json_file_unexpected_document',
  bad_extract_path: 'runtime.json_file_bad_extract_path',
  missing_value: 'runtime.json_file_missing_value',
  invalid_spec: 'runtime.json_file_invalid_spec',
};

/**
 * #2727 — the audit or a vault write after the config write failed; the
 * config was restored. Neutral text; the cause is in the server log.
 * `vaultTouched`: a vault write or delete had started, so part of the change
 * may be kept (a vault applies a batch in memory before it persists it, and
 * a delete after a `setMany` keeps the new secrets).
 */
class SetupValuesWriteError extends Error {
  constructor(readonly vaultTouched: boolean) {
    super(vaultTouched ? CHANGE_FAILED_TEXT : WRITE_FAILED_TEXT);
    this.name = 'SetupValuesWriteError';
  }
}

/**
 * #2727 — the config change guard (ADR 0446) refused the write: a neutral
 * code and text, never the cause. Returns whether it answered.
 */
function answerConfigChangeRefused(res: Response, err: unknown): boolean {
  if (!(err instanceof ConfigChangeRefusedError)) return false;
  res.status(err.status).json({ code: err.code, message: err.message });
  return true;
}

function readId(req: Request): string | null {
  const raw = req.params['id'];
  return typeof raw === 'string' && raw.length > 0 ? raw : null;
}

/**
 * Stringifies the non-secret values stored in `installed.config` so the
 * post-install editor can render the current selection. Drops keys with
 * `undefined` / `null` and skips values that don't have a sensible
 * scalar representation (objects, arrays other than a `host_list`).
 * `boolean` and `integer` SetupField types coerce to their string form
 * (`"true"`, `"42"`).
 */
function stringifyConfigValues(
  config: Record<string, unknown> | undefined,
  typedFields: ReadonlyMap<string, InstallSetupField>,
): Record<string, string> {
  if (!config) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(config)) {
    if (v === undefined || v === null) continue;
    if (typeof v === 'string') out[k] = v;
    else if (typeof v === 'number' || typeof v === 'boolean') out[k] = String(v);
    // #3331 — a `host_list`, one host per line, as the editor sends it back.
    else if (typedFields.get(k)?.type === 'host_list' && Array.isArray(v)) {
      out[k] = v.filter((h) => typeof h === 'string').join('\n');
    }
    // Skip other object/array values — no sensible rendering and the
    // post-install editor only handles scalar SetupField types.
  }
  return out;
}

function parseSetEntries(raw: unknown): Record<string, string> | 'invalid' {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) return 'invalid';
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof k !== 'string' || k.length === 0) return 'invalid';
    if (typeof v !== 'string') return 'invalid';
    out[k] = v;
  }
  return out;
}

function parseDeleteKeys(raw: unknown): string[] | 'invalid' {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) return 'invalid';
  for (const k of raw) {
    if (typeof k !== 'string' || k.length === 0) return 'invalid';
  }
  return raw as string[];
}

/**
 * Returns the set of setup-field keys whose `type` is `secret` or `oauth` for
 * the given pluginId, or `null` when the catalog/manifest is unavailable. The
 * PATCH handler treats `null` as "route everything to the vault" — preserving
 * the legacy behaviour for plugins without a setup schema.
 */
/**
 * #603 — resolve the manifest's declaration for ONE `json_file` field.
 *
 * The extraction map is looked up here rather than accepted from the request, on
 * purpose: a caller-supplied `extracts` would let anyone write any vault key
 * from any file. The request names WHICH field it is uploading for; the manifest
 * decides what that field may produce.
 *
 * Returns undefined for an unknown field, a field of any other type, or a
 * plugin with no setup schema — all of which are "there is no upload contract
 * here", which the route reports as a 400 rather than inventing one.
 */
function resolveJsonFileField(
  catalog: PluginCatalog | undefined,
  pluginId: string,
  fieldKey: string,
): JsonFileFieldSpec | undefined {
  const entry = catalog?.get(pluginId);
  if (!entry) return undefined;
  const schema = extractSetupSchema(entry);
  if (!schema) return undefined;
  const field = schema.fields.find((f) => f.key === fieldKey);
  if (!field || field.type !== 'json_file' || !field.extracts) return undefined;
  return {
    key: field.key,
    extracts: field.extracts,
    ...(field.expect ? { expect: field.expect } : {}),
  };
}

/**
 * The write half of a setup-value update, shared by the typed path
 * (`PATCH …/secrets`) and the uploaded path (`POST …/secrets/from-json`).
 *
 * Shared deliberately rather than copied. The security claim of #603 is that an
 * extracted value is treated EXACTLY like a typed one — same pattern
 * validation, same vault/config split, same reactivation, same response. Two
 * implementations of that would be two implementations that can drift, and the
 * drift would be invisible until a `json_file` field quietly skipped a check the
 * typed path applies.
 *
 * Writes NOTHING on a validation failure: a partial write leaves the plugin
 * half-configured, which the readiness computation would then report as
 * configured.
 *
 * Sends the response itself (including error responses), so callers must not
 * write to `res` afterwards.
 */
/**
 * #2240 / ADR-0215 — a provider API key written into the fact check's or
 * extras' own scope would never be read (they use the kernel pool), so the
 * write is refused with a pointer to LLM access instead of being saved as a
 * silent no-op. Answers the 400 and returns `true` when it refused.
 */
function refuseProviderKeyOutsideKernelScope(
  res: Response,
  id: string,
  keys: Iterable<string>,
): boolean {
  if (!LEGACY_PROVIDER_CREDENTIAL_SCOPES.includes(id)) return false;
  const key = [...keys].find(isProviderApiKeyVaultKey);
  if (key === undefined) return false;
  res.status(400).json({
    code: 'runtime.provider_key_in_kernel_scope',
    message: `'${key}' is not stored per plugin any more — enter provider API keys under LLM access`,
  });
  return true;
}

/**
 * #1891 — the reactivation deps of a config or secret write: a provider
 * plugin's own write (e.g. its base URL) rebuilds every LLM plugin too.
 */
function providerWriteDeps(deps: RuntimeDeps): RuntimeDeps & {
  readonly providerIdOf: (pluginId: string) => string | undefined;
} {
  return {
    ...deps,
    providerIdOf: (pluginId) => pluginLlmProviderId(deps.catalog?.get(pluginId)?.manifest),
  };
}

async function applySetupValues(
  deps: RuntimeDeps,
  req: Request,
  id: string,
  installed: { config?: Record<string, unknown> },
  setEntries: Record<string, string>,
  deleteKeys: readonly string[],
  res: Response,
): Promise<void> {
  const vault = deps.vault;
  if (!vault) {
    res.status(503).json({
      code: 'runtime.vault_unavailable',
      message: 'vault not wired into runtime route',
    });
    return;
  }
  if (refuseProviderKeyOutsideKernelScope(res, id, Object.keys(setEntries))) return;
  // OM-17 — validate VALUES before anything is written. Until this landed, the
  // only checks were shape checks, so a masked field happily accepted a Google
  // account password and reported "gespeichert". The vault write is the
  // server's responsibility, so the gate has to be here — a client-side check
  // alone is theatre.
  const violation = await findPatternViolation(deps.catalog, id, setEntries);
  if (violation) {
    res.status(400).json({
      code: 'runtime.setup_field_invalid',
      message: `value for '${violation.field}' does not match the expected format`,
      field: violation.field,
      // Only ever the manifest's own hint, resolved to ENGLISH — this process
      // has no request locale. See `setupFieldPattern.ts` → `PatternViolation`.
      ...(violation.hint !== undefined ? { hint: violation.hint } : {}),
    });
    return;
  }

  const secretFieldKeys = resolveSecretFieldKeys(deps.catalog, id);
  const isSecret = (key: string): boolean =>
    secretFieldKeys === null ? true : secretFieldKeys.has(key);
  // #1464, #1958 — a `boolean` or `integer` field edited after install arrives
  // as a string (the patch body is string-only). Convert it with the install
  // path's own `coerceSetupFieldValue`, so an edit stores the same real type —
  // and refuses the same values — as the install did. A plugin reading
  // `config.get<number>()` would otherwise compute `now + "1800"`. Refused
  // before anything is written.
  const typedFields = resolveTypedFields(deps.catalog, id);
  const typedValues: Record<string, unknown> = {};
  // #1998 — an empty `enum` value is a clear: the key is removed, so the
  // plugin applies its own default (as an install without the value does).
  // A required enum cannot be cleared.
  const clearedEnums = new Set<string>();
  for (const [k, v] of Object.entries(setEntries)) {
    const field = typedFields.get(k);
    if (!field) continue;
    if (field.type === 'enum' && v === '') {
      if (field.required) {
        res.status(400).json({
          code: 'runtime.setup_field_invalid',
          message: `value for '${k}' is required`,
          field: k,
          reason: 'required',
        });
        return;
      }
      clearedEnums.add(k);
      continue;
    }
    // #3331 — a `host_list` arrives as the editor's text; split it as the
    // install form does, so the install path's check sees the same list.
    const coerced = coerceSetupFieldValue(
      field,
      field.type === 'host_list' ? v.split(/[\s,]+/).filter(Boolean) : v,
    );
    if ('error' in coerced) {
      res.status(400).json({
        code: 'runtime.setup_field_invalid',
        message: `value for '${k}' ${typedValueExpectation(field)}`,
        field: k,
        reason: coerced.error.code,
        ...(coerced.error.params ? { params: coerced.error.params } : {}),
      });
      return;
    }
    if (field.type === 'mcp_server' && typeof coerced.value === 'string') {
      // ADR-0418 — the server must exist and match the field's catalog entry.
      const refusal = await checkMcpServerSetting(field, coerced.value, deps.mcpServerSettingSource);
      if (refusal) {
        res.status(400).json({
          code: 'runtime.setup_field_invalid',
          message: refusal.message,
          field: k,
          reason: refusal.code,
          ...(refusal.params ? { params: refusal.params } : {}),
        });
        return;
      }
    }
    typedValues[k] = coerced.value;
  }

  const vaultSet: Record<string, string> = {};
  const vaultDelete: string[] = [];
  const configSet: Record<string, unknown> = {};
  const configDelete: string[] = [];
  for (const [k, v] of Object.entries(setEntries)) {
    if (clearedEnums.has(k)) configDelete.push(k);
    else if (isSecret(k)) vaultSet[k] = v;
    else configSet[k] = Object.hasOwn(typedValues, k) ? typedValues[k] : v;
  }

  try {
    // #1468 — a delete goes wherever the key actually is. Classifying it by
    // the manifest alone sent a vault key the manifest does not declare (an
    // orphaned `provider:<id>/api_key` in the agent runtime scope, written by
    // the settings page for a provider that is gone) to the config branch,
    // which answered 200 and left the secret in the vault.
    const storedVaultKeys = new Set(
      deleteKeys.length > 0 ? await vault.listKeys(id) : [],
    );
    for (const k of deleteKeys) {
      // Only the `provider:<id>/<leaf>` namespace is reachable this way: that
      // is what the settings page leaves behind. Other undeclared leaves
      // (e.g. a scope's database URL) keep their manifest routing.
      const inVault = storedVaultKeys.has(k) && /^provider:[^/]+\/[^/]+$/.test(k);
      if (isSecret(k) || inVault) vaultDelete.push(k);
      if (!isSecret(k) && (!inVault || Object.hasOwn(installed.config ?? {}, k))) {
        configDelete.push(k);
      }
    }

    // #2727 — the config first: its write runs the config change guard
    // (ADR 0446), and a refusal there must leave the vault as it was.
    // A failed vault write then restores the previous config.
    let providerChanged = false;
    const providerWritten =
      Object.hasOwn(configSet, 'llm_provider') || configDelete.includes('llm_provider');
    let writtenConfig: Record<string, unknown> | undefined;
    if (Object.keys(configSet).length > 0 || configDelete.length > 0) {
      const nextConfig: Record<string, unknown> = {
        ...installed.config,
        ...configSet,
      };
      for (const k of configDelete) delete nextConfig[k];
      await deps.installedRegistry.updateConfig(id, nextConfig);
      providerChanged = isEffectiveProviderChange(installed.config, nextConfig);
      writtenConfig = nextConfig;
    }
    // Known partial states: a vault delete that fails after `setMany` keeps
    // the new secrets; a config change by another request between the write
    // above and the restore below is overwritten by the restore.
    let configAudited = false;
    let vaultTouched = false;
    try {
      if (writtenConfig) {
        await auditPluginConfigChange(deps, req, id, installed.config ?? {}, writtenConfig);
        configAudited = true;
      }
      if (Object.keys(vaultSet).length > 0) {
        vaultTouched = true;
        await vault.setMany(id, vaultSet);
        await recordAdminAudit(deps.audit, req, {
          action: 'plugin.secret_change',
          target: 'plugin:' + id,
          after: { operation: 'set', count: Object.keys(vaultSet).length },
        });
      }
      for (const key of vaultDelete) {
        vaultTouched = true;
        await vault.deleteKey(id, key);
        if (storedVaultKeys.has(key)) {
          await recordAdminAudit(deps.audit, req, {
            action: 'plugin.secret_change',
            target: 'plugin:' + id,
            before: { present: true },
            after: { operation: 'delete', present: false },
          });
        }
      }
    } catch (err) {
      console.error(`[runtime] writing the setup values of ${id} failed:`, err instanceof Error ? err.message : err);
      if (writtenConfig) {
        try {
          await deps.installedRegistry.updateConfig(id, installed.config ?? {});
          if (configAudited) await auditPluginConfigChange(deps, req, id, writtenConfig, installed.config ?? {});
        } catch (restoreErr) {
          console.error(
            `[runtime] restoring the config of ${id} after a failed write failed:`,
            restoreErr instanceof Error ? restoreErr.message : restoreErr,
          );
        }
      }
      throw new SetupValuesWriteError(vaultTouched);
    }
    // #1076 — same dependent rebuild as PATCH /installed/:id/config.
    // #2240 / ADR-0215 — a provider key written to the kernel scope (the
    // agent runtime's editor) is read by every LLM plugin: rebuild them all.
    const kernelCredentialWritten =
      id === KERNEL_PROVIDER_CREDENTIAL_SCOPE &&
      [...Object.keys(vaultSet), ...vaultDelete].some(isProviderApiKeyVaultKey);
    await reactivateAfterProviderWrite(providerWriteDeps(deps), id, {
      providerChanged,
      providerWritten,
      kernelCredentialWritten,
    });
    const keys = await vault.listKeys(id);
    const updated = deps.installedRegistry.get(id);
    if (!updated) {
      res.status(409).json({
        code: 'runtime.not_installed',
        message: 'The plugin was uninstalled while its setup was being saved.',
      });
      return;
    }
    const configValues = stringifyConfigValues(updated.config, typedFields);
    const configKeys = Object.keys(configValues);
    // Key NAMES only — never a value, not even masked. Identical on both paths.
    res.json({
      keys: keys.sort(),
      config_keys: configKeys.sort(),
      config_values: configValues,
      // #1497 — the write re-activated the plugin; this is whether it came
      // back up. Without it the store rendered "✓ Saved" over a plugin that
      // had just failed to start on the new values (or had just recovered),
      // and the page kept the old badge until a reload.
      activation: activationWithRestart(deps, updated),
    });
  } catch (err) {
    if (err instanceof ProviderDependentRebuildError || err instanceof ProviderPluginRebuildError) {
      res.status(500).json(dependentRebuildFailure(err));
      return;
    }
    if (answerConfigChangeRefused(res, err)) return;
    if (err instanceof SetupValuesWriteError) {
      // Logged where it was thrown. The config was restored; the text says
      // whether a vault write had started (see SetupValuesWriteError).
      res.status(500).json({ code: 'runtime.vault_write_failed', message: err.message });
      return;
    }
    answerInternalError(res, { code: 'runtime.vault_write_failed', text: CHANGE_FAILED_TEXT }, err, `runtime ${JSON.stringify(id)}`);
  }
}

/**
 * #1076 — the envelope for a config write whose `llm_provider` rebuild left a
 * provider dependent (extras) down. The write itself IS persisted, so neither
 * `update_failed` nor `vault_write_failed` ("could not be written") would be
 * true. `primaryApplied` says whether the plugin itself came back up on it.
 */
function dependentRebuildFailure(err: ProviderDependentRebuildError | ProviderPluginRebuildError): {
  readonly code: 'runtime.dependent_rebuild_failed';
  readonly message: string;
  readonly dependentId: string;
  readonly primaryApplied: boolean;
} {
  // #1891 — a provider plugin that itself stayed down: it is the plugin that
  // failed, and nothing was rebuilt onto it.
  if (err instanceof ProviderPluginRebuildError) {
    return {
      code: 'runtime.dependent_rebuild_failed',
      message: err.message,
      dependentId: err.pluginId,
      primaryApplied: false,
    };
  }
  return {
    code: 'runtime.dependent_rebuild_failed',
    message: err.message,
    dependentId: err.dependentId,
    primaryApplied: err.primaryApplied,
  };
}

/**
 * The plugin's typed setup fields by key — the types
 * the install path coerces or checks beyond the string the patch body carries
 * (#1998: an `enum` edit refuses a value the manifest does not list, as the
 * install does — ADR-0054, one validation for both paths). Empty without a
 * catalog entry. Other types are stored as sent (their format check is the
 * `pattern` gate above).
 */
function resolveTypedFields(
  catalog: PluginCatalog | undefined,
  pluginId: string,
): Map<string, InstallSetupField> {
  const entry = catalog?.get(pluginId);
  const schema = entry ? extractSetupSchema(entry) : null;
  return new Map(
    (schema?.fields ?? [])
      .filter(
        (f) =>
          f.type === 'boolean' || f.type === 'integer' || f.type === 'enum' ||
          f.type === 'url' || f.type === 'host_list' || f.type === 'mcp_server',
      )
      .map((f) => [f.key, f]),
  );
}

/** English (no request locale) tail of the 400 message for a typed field. */
function typedValueExpectation(field: InstallSetupField): string {
  if (field.type === 'url') return 'must be an HTTP or HTTPS URL';
  if (field.type === 'host_list') return 'must be bare hostnames, without protocol or path';
  if (field.type === 'boolean') return "must be 'true' or 'false'";
  if (field.type === 'mcp_server') return 'must be the id of a connected MCP server';
  if (field.type === 'enum') {
    return `must be one of: ${(field.enum ?? []).map((o) => o.value).join(', ')}`;
  }
  return field.min !== undefined
    ? `must be a whole number of at least ${field.min}`
    : 'must be a whole number';
}

function resolveSecretFieldKeys(
  catalog: PluginCatalog | undefined,
  pluginId: string,
): Set<string> | null {
  if (!catalog) return null;
  const entry = catalog.get(pluginId);
  if (!entry) return null;
  const schema = extractSetupSchema(entry);
  if (!schema) return null;
  const out = new Set<string>();
  for (const f of schema.fields) {
    if (f.type === 'secret' || f.type === 'oauth') out.add(f.key);
  }
  return out;
}

/**
 * OM-17 — run every incoming value through its field's declared `pattern`.
 *
 * Returns the first violation, or null when everything is acceptable. "Acceptable"
 * deliberately includes:
 *   - no catalog entry / no setup schema (legacy plugins without a manifest),
 *   - a key that no declared field matches (free-form vault keys stay allowed),
 *   - a field that declares no `pattern` (backward compatibility — the whole
 *     ecosystem predates this feature),
 *   - a `pattern` the load-time safety screen dropped.
 * The check only ever tightens behaviour for a field that explicitly asked for it.
 */
async function findPatternViolation(
  catalog: PluginCatalog | undefined,
  pluginId: string,
  values: Record<string, string>,
): Promise<PatternViolation | null> {
  if (!catalog) return null;
  const entry = catalog.get(pluginId);
  if (!entry) return null;
  const schema = extractSetupSchema(entry);
  if (!schema) return null;

  const byKey = new Map(schema.fields.map((f) => [f.key, f]));
  for (const [key, value] of Object.entries(values)) {
    const field = byKey.get(key);
    if (!field) continue;
    const violation = await checkSetupFieldPattern(
      field,
      value,
      `${pluginId}/${key}`,
    );
    if (violation) return violation;
  }
  return null;
}

interface OptionsProviderField {
  toolId: string;
  multi: boolean;
}

/**
 * Reads a setup field's `options_provider` / `multi` straight from the raw
 * manifest (mirrors `extractSetupSchema`'s raw read, so it stays decoupled from
 * the InstallSetupField type). Returns null when the field does not declare a
 * dynamic options provider — the caller then treats the key as an ordinary
 * config value, preserving legacy behaviour.
 */
function findOptionsProviderField(
  catalog: PluginCatalog | undefined,
  pluginId: string,
  fieldKey: string,
): OptionsProviderField | null {
  if (!catalog) return null;
  const entry = catalog.get(pluginId);
  if (!entry) return null;
  const manifest = entry.manifest;
  if (!manifest || typeof manifest !== 'object') return null;
  const setup = (manifest as Record<string, unknown>)['setup'];
  if (!setup || typeof setup !== 'object') return null;
  const fieldsRaw = (setup as Record<string, unknown>)['fields'];
  if (!Array.isArray(fieldsRaw)) return null;
  for (const raw of fieldsRaw) {
    if (!raw || typeof raw !== 'object') continue;
    const f = raw as Record<string, unknown>;
    if (f['key'] !== fieldKey) continue;
    const toolId =
      typeof f['options_provider'] === 'string' ? f['options_provider'] : '';
    if (!toolId) return null;
    return { toolId, multi: f['multi'] === true };
  }
  return null;
}

/**
 * Coerce a provider's raw return into well-formed SetupOption rows. Returns
 * null when the shape is wrong (not an array) so the caller can 502; an empty
 * array is legitimate (e.g. nothing shared yet) and passes through. Caps the
 * list and keeps only `{value,label}` string rows (rendered as text only).
 */
function normalizeSetupOptions(raw: unknown): SetupOption[] | null {
  if (!Array.isArray(raw)) return null;
  const out: SetupOption[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    const value = typeof o['value'] === 'string' ? o['value'] : undefined;
    const label = typeof o['label'] === 'string' ? o['label'] : undefined;
    if (!value || !label) continue;
    const opt: SetupOption = { value, label };
    if (typeof o['group'] === 'string') opt.group = o['group'];
    out.push(opt);
    if (out.length >= MAX_SETUP_OPTIONS) break;
  }
  return out;
}

/** Map a provider-invocation failure to the typed HTTP response. */
function sendOptionsError(res: Response, err: unknown): void {
  if (err instanceof SetupOptionsResolveError) {
    res
      .status(409)
      .json({ code: 'runtime.agent_inactive', message: err.message });
    return;
  }
  const message = err instanceof Error ? err.message : String(err);
  if (message.includes('timed out')) {
    res
      .status(504)
      .json({ code: 'runtime.options_provider_timeout', message });
    return;
  }
  res
    .status(502)
    .json({ code: 'runtime.options_provider_failed', message });
}

/**
 * Server-side validation of a submitted multiselect value (do NOT trust the
 * client). Requires a `string[]`; re-invokes the provider and rejects any value
 * not in the live set. If the provider is inactive/throws/times out at save
 * time, degrades to accepting only syntactically-safe opaque ids rather than
 * bricking the save. Returns the value JSON-encoded for scalar config storage.
 */
async function validateMultiselectValue(
  raw: unknown,
  pluginId: string,
  field: OptionsProviderField,
  resolver: RuntimeDeps['setupOptions'],
): Promise<{ value: string } | { error: { code: string; message: string } }> {
  if (!Array.isArray(raw) || !raw.every((x) => typeof x === 'string')) {
    return {
      error: {
        code: 'runtime.invalid_multiselect',
        message: 'value must be an array of strings',
      },
    };
  }
  const values = raw as string[];

  let allowed: Set<string> | null = null;
  if (resolver) {
    try {
      const result = await withTimeout(
        resolver.resolveSetupOptions(pluginId, field.toolId, {}),
        SETUP_OPTIONS_TIMEOUT_MS,
        'setup-options provider timed out',
      );
      const opts = normalizeSetupOptions(result);
      if (opts) allowed = new Set(opts.map((o) => o.value));
    } catch {
      // provider down / inactive / threw → fall through to degraded check
    }
  }

  if (allowed) {
    const allowedSet = allowed;
    const bad = values.find((x) => !allowedSet.has(x));
    if (bad !== undefined) {
      return {
        error: {
          code: 'runtime.value_not_offered',
          message: `value '${bad}' is not an offered option`,
        },
      };
    }
  } else {
    const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
    const bad = values.find((x) => !SAFE_ID.test(x));
    if (bad !== undefined) {
      return {
        error: {
          code: 'runtime.invalid_multiselect',
          message: `value '${bad}' is not a safe opaque id`,
        },
      };
    }
  }
  return { value: JSON.stringify(values) };
}

/**
 * #1510/#1508 — record a change of a plugin's privacy keys in the admin audit
 * trail. Best-effort like the grants audit: the config is already written, and
 * a failed audit write must not turn a saved setting into a 500.
 */
async function auditPrivacyChange(
  deps: RuntimeDeps,
  req: Request,
  pluginId: string,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): Promise<void> {
  const prior = privacySettingsOf(before);
  const next = privacySettingsOf(after);
  if (!deps.audit || JSON.stringify(prior) === JSON.stringify(next)) return;
  try {
    await deps.audit.record({
      actor: auditActorFromRequest(req),
      action: 'plugin.privacy_change',
      target: `plugin:${pluginId}`,
      before: prior,
      after: next,
    });
  } catch (err) {
    console.error(
      `[runtime] privacy audit write failed for ${JSON.stringify(pluginId)}:`,
      err instanceof Error ? err.message : err,
    );
  }
}

/** Arbitrary plugin config may contain credentials, including in undeclared fields. */
async function auditPluginConfigChange(
  deps: RuntimeDeps,
  req: Request,
  id: string,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): Promise<void> {
  if (!deps.audit) return;
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const privacyKeys = new Set([
    ...Object.keys(privacySettingsOf(before)),
    ...Object.keys(privacySettingsOf(after)),
  ]);
  const changed = [...keys].filter((key) =>
    !privacyKeys.has(key) && !isDeepStrictEqual(before[key], after[key]),
  );
  if (changed.length === 0) return;
  const typed = resolveTypedFields(deps.catalog, id);
  const summarize = (config: Record<string, unknown>) => ({
    fieldsPresent: changed.filter((key) => Object.hasOwn(config, key)).length,
    settings: Object.fromEntries(changed.flatMap((key) => {
      const type = typed.get(key)?.type;
      const value = config[key];
      return (type === 'boolean' && typeof value === 'boolean') ||
        (type === 'integer' && typeof value === 'number' && Number.isSafeInteger(value))
        ? [[key, value]]
        : [];
    })),
  });
  await recordAdminAudit(deps.audit, req, {
    action: 'plugin.config_change',
    target: 'plugin:' + id,
    before: summarize(before),
    after: { ...summarize(after), fieldsChanged: changed.length },
  });
}

/** #1497 activation result, plus #1860's note when the new values wait for
 *  the next restart instead of a hot reactivation. */
function activationWithRestart(
  deps: Pick<RuntimeDeps, 'restartPending'>,
  entry: InstalledAgent | undefined,
): PluginActivationResult | null {
  const result = activationResultOf(entry);
  if (result === null || entry === undefined) return result;
  return deps.restartPending?.(entry.id) === true ? { ...result, restart_pending: true } : result;
}

async function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<T>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
