import { Router } from 'express';
import type { Request, Response } from 'express';

import type {
  InstallConfigureResponse,
  InstallCreateResponse,
  InstallGetResponse,
} from '../api/admin-v1.js';
import type {
  InstallService} from '../plugins/installService.js';
import {
  InstallError
} from '../plugins/installService.js';
import type { OAuthBrokerService } from '../plugins/oauth/brokerService.js';
import { OAuthBrokerError } from '../plugins/oauth/brokerService.js';
import { auditActorFromRequest, type AdminAuditLog, type AuditEntryInput } from '../auth/adminAuditLog.js';
import type { GrantSnapshot } from './runtimeGrants.js';
import type { InstallChainResolution } from '../plugins/capabilityResolver.js';
import { hasKeptData, withKeptDataBudget, type KeptDataSummary } from '../platform/pluginKeptData.js';
import { answerInternalError, REQUEST_FAILED_TEXT } from './internalErrorAnswer.js';

interface InstallDeps {
  service: InstallService;
  /** Spec 005 — kernel OAuth broker. When present, mounts
   *  `GET /oauth/start` (administrator-authed) + `GET /oauth/callback` (public,
   *  state-verified). Absent on cores running without the broker. */
  oauthBroker?: OAuthBrokerService;
  /** ADR 0449 — the router that gets `GET /oauth/callback`, which serves a
   *  public path. The kernel mounts it outside the session gate. Default: the
   *  returned router. */
  oauthCallbackRouter?: Router;
  /** #1347 — `plugin.install` / `plugin.uninstall` rows in admin_audit. */
  audit?: Pick<AdminAuditLog, 'record'>;
  /** Reads the grants a plugin holds, so the uninstall row can list what
   *  left with it (the uninstall DELETEs them). */
  grantsOf?: (pluginId: string) => Promise<GrantSnapshot>;
  /** #1463 — enrich a 409 `install.missing_capability` whose capabilities
   *  have no catalog provider with Hub candidates (an update of an outdated
   *  installed parent, or a Hub install). Absent: the chain is sent as is. */
  enrichMissingCapability?: (
    chain: InstallChainResolution,
  ) => Promise<InstallChainResolution>;
  /** #2650 (ADR 0441) — what an earlier installation of the id left (memory
   *  trees, owned kernel rows, object files). Absent: no question asked. */
  keptData?: (pluginId: string) => Promise<KeptDataSummary>;
}

/**
 * Install flow endpoints — first half of Slice 1.2.
 *
 * Contract: docs/harness-platform/api/admin-api.v1.ts, namespace `Install`.
 * Mounted at /api/v1/install.
 *
 * Scope:
 *   POST /plugins/:id                   — create a job, derive setup schema
 *   GET  /jobs/:id                      — poll job state
 *   POST /jobs/:id/configure            — submit setup form, activate
 *   POST /jobs/:id/cancel               — abort
 *   GET  /oauth/start                   — spec 005 broker: begin a flow
 *   GET  /oauth/callback                — spec 005 broker: finish a flow
 */
export function createInstallRouter(deps: InstallDeps): Router {
  const router = Router();

  if (deps.oauthBroker) {
    mountOAuthBroker(router, deps.oauthCallbackRouter ?? router, deps.service, deps.oauthBroker);
  }

  // #2650 (ADR 0441) — kept data a job's administrator agreed to adopt, keyed by
  // job id, for the `plugin.install` audit row. Process-local like the jobs.
  const adoptions = new Map<string, KeptDataSummary>();

  router.post('/plugins/:id', async (req: Request, res: Response) => {
    const rawId = req.params['id'];
    const pluginId = typeof rawId === 'string' ? rawId : '';
    if (!pluginId) {
      res
        .status(400)
        .json({ code: 'install.invalid_plugin_id', message: 'missing id' });
      return;
    }
    const body = req.body as { confirm_blueprint?: unknown; adopt_kept_data?: unknown } | undefined;
    let job: InstallCreateResponse['job'];
    let adopted: KeptDataSummary | undefined;
    try {
      // #2088 — the explicit confirmation a blueprint plugin needs; any other
      // value than `true` is "not confirmed".
      const confirmedBlueprint = body?.confirm_blueprint === true;
      deps.service.assertInstallable(pluginId, { confirmedBlueprint });
      const kept = await askAboutKeptData(deps, pluginId, body?.adopt_kept_data === true, res);
      if (kept === null) return;
      adopted = kept;
      job = deps.service.create(pluginId, { confirmedBlueprint });
    } catch (err) {
      if (
        deps.enrichMissingCapability &&
        err instanceof InstallError &&
        err.code === 'install.missing_capability' &&
        isInstallChain(err.details)
      ) {
        const details = await deps
          .enrichMissingCapability(err.details)
          .catch(() => err.details);
        handleError(res, new InstallError(err.code, err.message, err.status, details));
        return;
      }
      handleError(res, err);
      return;
    }
    if (adopted) adoptions.set(job.id, adopted);
    const created: InstallCreateResponse = { job };
    res.status(201).json(created);
  });

  router.get('/jobs/:id', (req: Request, res: Response) => {
    withService(res, () => {
      const rawId = req.params['id'];
      const jobId = typeof rawId === 'string' ? rawId : '';
      if (!jobId) {
        res
          .status(400)
          .json({ code: 'install.invalid_job_id', message: 'missing id' });
        return;
      }
      const job = deps.service.get(jobId);
      const body: InstallGetResponse = { job };
      res.json(body);
    });
  });

  router.post('/jobs/:id/configure', async (req: Request, res: Response) => {
    await withServiceAsync(res, async () => {
      const rawId = req.params['id'];
      const jobId = typeof rawId === 'string' ? rawId : '';
      if (!jobId) {
        res
          .status(400)
          .json({ code: 'install.invalid_job_id', message: 'missing id' });
        return;
      }
      const incoming = req.body as
        | { values?: unknown; json_files?: unknown }
        | undefined;
      if (!incoming || typeof incoming.values !== 'object' || !incoming.values) {
        res.status(400).json({
          code: 'install.invalid_body',
          message: 'body must be { values: Record<string, unknown> }',
        });
        return;
      }
      // #603 — optional raw json_file documents, keyed by setup-field key.
      // Parsed SERVER-side in installService.configure (same doctrine as the
      // post-install secrets/from-json route). Non-string entries are dropped.
      let jsonFiles: Record<string, string> | undefined;
      if (
        incoming.json_files &&
        typeof incoming.json_files === 'object' &&
        !Array.isArray(incoming.json_files)
      ) {
        jsonFiles = Object.fromEntries(
          Object.entries(incoming.json_files as Record<string, unknown>).filter(
            (e): e is [string, string] => typeof e[1] === 'string',
          ),
        );
      }
      // ADR 0441 — ask again right before the plugin is registered: a job
      // created while nothing was kept may be configured after another
      // installation of the same id came and went. A job whose administrator did
      // not adopt is cancelled and the install starts over; an adoption is
      // recorded with what is kept now.
      const pending = deps.service.get(jobId);
      if (pending.state === 'awaiting_config') {
        const kept = await askAboutKeptData(deps, pending.plugin_id, adoptions.has(jobId), res);
        if (kept === null) {
          if (res.statusCode === 409) {
            deps.service.cancel(jobId);
            adoptions.delete(jobId);
          }
          return;
        }
        if (kept) adoptions.set(jobId, kept);
        else adoptions.delete(jobId);
      }
      const adoptedKept = adoptions.get(jobId);
      const job = await deps.service.configure(
        jobId,
        incoming.values as Record<string, unknown>,
        jsonFiles,
      ).finally(() => {
        if (pending.state !== 'awaiting_config') adoptions.delete(jobId);
      });
      if (job.state === 'active' || job.state === 'errored') {
        // ADR 0441 §5 — the adoption is on record with the administrator who did it.
        await recordAudit(deps, {
          actor: auditActorFromRequest(req),
          action: 'plugin.install',
          target: `plugin:${job.plugin_id}`,
          after: {
            version: job.plugin_version,
            state: job.state,
            ...(adoptedKept ? { adopted_kept_data: adoptedKept } : {}),
          },
        });
      }
      const body: InstallConfigureResponse = {
        job,
        agent_id: job.plugin_id,
      };
      res.json(body);
    });
  });

  router.post('/jobs/:id/cancel', (req: Request, res: Response) => {
    withService(res, () => {
      const rawId = req.params['id'];
      const jobId = typeof rawId === 'string' ? rawId : '';
      if (!jobId) {
        res
          .status(400)
          .json({ code: 'install.invalid_job_id', message: 'missing id' });
        return;
      }
      deps.service.cancel(jobId);
      adoptions.delete(jobId);
      res.status(204).end();
    });
  });

  // Uninstall: removes an installed agent from registry + vault and (via
  // the onUninstall hook) detaches the domain tool from the agent runtime.
  // Idempotent enough: second call → 404.
  router.delete(
    '/installed/:id',
    async (req: Request, res: Response) => {
      await withServiceAsync(res, async () => {
        const rawId = req.params['id'];
        const agentId = typeof rawId === 'string' ? rawId : '';
        if (!agentId) {
          res.status(400).json({
            code: 'install.invalid_plugin_id',
            message: 'missing id',
          });
          return;
        }
        const grants = await readGrantsForAudit(deps, agentId);
        // Two rows, like `plugin.data_purge`. This one commits with the purge
        // of the plugin's grants (ADR 0482; a failed write leaves the plugin
        // installed) and says so: the plugin is not gone yet, and the row
        // that reports the outcome is best effort. Alone it never reads as a
        // completed uninstall. Without a database there is no step and this
        // write is best effort too.
        const entry: AuditEntryInput = {
          actor: auditActorFromRequest(req),
          action: 'plugin.uninstall',
          target: `plugin:${agentId}`,
          ...(grants ? { before: { grants } } : {}),
          after: { phase: 'grants_removed', completed: false },
        };
        const recordOutcome = (after: Record<string, unknown>): Promise<void> =>
          recordAudit(deps, { actor: entry.actor, action: 'plugin.uninstall', target: entry.target, after });
        try {
          await deps.service.uninstall(agentId, async (tx) => {
            if (tx) await deps.audit?.record(entry, tx);
            else await recordAudit(deps, entry);
          });
        } catch (err) {
          // The purge is committed and the plugin stopped, but it is still installed.
          if (err instanceof InstallError && err.code === 'install.registry_write_failed') {
            await recordOutcome({
              phase: 'registry_entry_kept',
              completed: false,
              grants_removed: true,
              registry_entry_removed: false,
            });
          }
          throw err;
        }
        await recordOutcome({ phase: 'completed', completed: true });
        res.status(204).end();
      });
    },
  );

  return router;
}

/**
 * #2650 (ADR 0441) — an earlier installation of `pluginId` left memory trees,
 * owned kernel rows or object files: the new installation would see them, so
 * the install answers `409 install.kept_data` with a summary (paths, names and
 * counts, never contents) unless the administrator sends `adopt_kept_data: true`.
 * The other choice is the plugin-data purge before the install (ADR 0425 D2).
 * A read that fails or overruns its budget fails closed (`503
 * install.kept_data_unreadable`).
 *
 * Answers the response itself and returns null when it refuses; otherwise the
 * adopted summary, or undefined when nothing was kept.
 */
async function askAboutKeptData(
  deps: InstallDeps,
  pluginId: string,
  adopt: boolean,
  res: Response,
): Promise<KeptDataSummary | undefined | null> {
  if (!deps.keptData) return undefined;
  let kept: KeptDataSummary;
  try {
    kept = await withKeptDataBudget(deps.keptData(pluginId));
  } catch (err) {
    console.error(
      `[install] could not check the data an earlier installation of ${JSON.stringify(pluginId)} left:`,
      err instanceof Error ? err.message : err,
    );
    res.status(503).json({
      code: 'install.kept_data_unreadable',
      message: 'whether an earlier installation left data could not be checked — try again',
    });
    return null;
  }
  if (!hasKeptData(kept)) return undefined;
  if (adopt) return kept;
  res.status(409).json({
    code: 'install.kept_data',
    message:
      `an earlier installation of '${pluginId}' left memory, kernel rows or files; install again with ` +
      '`adopt_kept_data: true` to let the plugin use them, or delete them first under plugin data',
    details: { kept_data: kept },
  });
  return null;
}

/** Best-effort, loud: the install or uninstall stands even if the row fails. */
async function recordAudit(deps: InstallDeps, entry: AuditEntryInput): Promise<void> {
  if (!deps.audit) return;
  try {
    await deps.audit.record(entry);
  } catch (err) {
    console.error(
      `[install] audit write failed for ${entry.action} ${JSON.stringify(entry.target)}:`,
      err instanceof Error ? err.message : err,
    );
  }
}

async function readGrantsForAudit(
  deps: InstallDeps,
  pluginId: string,
): Promise<GrantSnapshot | undefined> {
  if (!deps.grantsOf) return undefined;
  try {
    return await deps.grantsOf(pluginId);
  } catch (err) {
    console.error(
      `[install] could not read the grants of ${JSON.stringify(pluginId)} before uninstall:`,
      err instanceof Error ? err.message : err,
    );
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Spec 005 — kernel OAuth broker routes
// ---------------------------------------------------------------------------

/**
 * `GET /oauth/start` (administrator-authed via the mount's `requireAuth`) begins a
 * flow and 302-redirects the browser to the IdP. `GET /oauth/callback`
 * (public — see `publicPaths` in index.ts; self-secured by signed state)
 * finishes it and 302-redirects to the store page with a `connected` flag.
 *
 * Both endpoints ALWAYS redirect (never render JSON), because the browser
 * reaches them by top-level navigation — an error has to land on a page.
 */
function mountOAuthBroker(
  router: Router,
  callbackRouter: Router,
  service: InstallService,
  broker: OAuthBrokerService,
): void {
  router.get('/oauth/start', async (req: Request, res: Response) => {
    const fieldKey = strParam(req.query['fieldKey']);
    const jobId = strParam(req.query['jobId']);
    let pluginId = strParam(req.query['pluginId']);
    if (!pluginId && jobId) {
      try {
        pluginId = service.get(jobId).plugin_id;
      } catch {
        // job vanished — fall through to the missing-params redirect
      }
    }
    if (!pluginId || !fieldKey) {
      res.redirect(broker.redirectForError(pluginId, 'missing_params'));
      return;
    }
    try {
      const { redirectUrl } = await broker.start({
        pluginId,
        fieldKey,
        ...(jobId ? { jobId } : {}),
      });
      res.redirect(redirectUrl);
    } catch (err) {
      const reason =
        err instanceof OAuthBrokerError ? err.code : 'start_failed';
      if (!(err instanceof OAuthBrokerError)) {
        console.error('[oauth-broker] start failed:', err);
      }
      res.redirect(broker.redirectForError(pluginId, reason));
    }
  });

  callbackRouter.get('/oauth/callback', async (req: Request, res: Response) => {
    const { redirectUrl } = await broker.callback({
      state: strParam(req.query['state']),
      code: strParam(req.query['code']),
      error: strParam(req.query['error']),
      errorDescription: strParam(req.query['error_description']),
    });
    res.redirect(redirectUrl);
  });
}

function strParam(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

// ---------------------------------------------------------------------------
// Small helpers — map InstallError to HTTP responses
// ---------------------------------------------------------------------------

function withService(res: Response, fn: () => void): void {
  try {
    fn();
  } catch (err) {
    handleError(res, err);
  }
}

async function withServiceAsync(
  res: Response,
  fn: () => Promise<void>,
): Promise<void> {
  try {
    await fn();
  } catch (err) {
    handleError(res, err);
  }
}

function handleError(res: Response, err: unknown): void {
  if (err instanceof InstallError) {
    const body: { code: string; message: string; details?: unknown } = {
      code: err.code,
      message: err.message,
    };
    if (err.details !== undefined) body.details = err.details;
    res.status(err.status).json(body);
    return;
  }
  answerInternalError(res, { code: 'install.unexpected', text: REQUEST_FAILED_TEXT }, err, 'install');
}

function isInstallChain(value: unknown): value is InstallChainResolution {
  return (
    typeof value === 'object' &&
    value !== null &&
    Array.isArray((value as { available_providers?: unknown }).available_providers) &&
    Array.isArray((value as { unresolved_requires?: unknown }).unresolved_requires)
  );
}
