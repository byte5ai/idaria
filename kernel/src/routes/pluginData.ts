import type { Request, Response, Router } from 'express';

import { auditActorFromRequest } from '../auth/adminAuditLog.js';
import { checkIncludes } from '../platform/pluginDataAttribution.js';
import { messageOf } from '../platform/pluginDataErrors.js';
import { includableOf, inventoryDigest } from '../platform/pluginDataInventory.js';
import type { PreviewTokens } from '../platform/pluginDataPreviewToken.js';
import { PluginDataPurgeError } from '../platform/pluginDataPurge.js';
import { PluginDataUnavailableError, type PluginDataService } from '../platform/pluginDataService.js';
import type { PluginSqlGrantStore } from '../platform/pluginSqlGrantStore.js';
import type { InstalledRegistry } from '../plugins/installedRegistry.js';
import { isValidPluginId } from '../plugins/manifestLoader.js';

/**
 * #2574 (ADR 0425, D2) — the data an uninstalled plugin left behind.
 *
 *   GET    /plugin-data              uninstalled known ids with leftover data,
 *                                    and `plg_` names no known id accounts for
 *   GET    /plugin-data/:id          the inventory (any id); for a plugin that
 *                                    is not installed also a `previewToken`
 *                                    for the selection `?include=a,b`
 *   DELETE /plugin-data/:id          `{ confirm: "<id>", previewToken, include? }`
 *
 * Mounted on the runtime router, behind `requireAuth`. Errors answer
 * `{ code, message }`; a database error never reaches the response. The
 * codes are listed in ADR 0425 D2.
 */

export interface PluginDataRouteDeps {
  readonly pluginData?: PluginDataService;
  readonly previewTokens?: PreviewTokens;
  readonly installedRegistry: Pick<InstalledRegistry, 'has'>;
  readonly sqlGrantStore?: Pick<PluginSqlGrantStore, 'get'>;
  readonly log?: (msg: string) => void;
}

/** A selection is a handful of relation names; more is not a selection. */
const MAX_INCLUDES = 200;
const MAX_NAME_LENGTH = 63;

function fail(res: Response, status: number, code: string, message: string, extra?: Record<string, unknown>): void {
  res.status(status).json({ code, message, ...extra });
}

function pluginIdOf(req: Request, res: Response): string | undefined {
  const raw = req.params['id'];
  if (typeof raw === 'string' && isValidPluginId(raw)) return raw;
  fail(res, 400, 'plugin_data.invalid_id', 'not a plugin id');
  return undefined;
}

function isNameList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= MAX_INCLUDES &&
    value.every((v) => typeof v === 'string' && v.length > 0 && v.length <= MAX_NAME_LENGTH)
  );
}

function includeFromQuery(raw: unknown): string[] | undefined {
  if (raw === undefined || raw === '') return [];
  if (typeof raw !== 'string') return undefined;
  const names = raw.split(',').map((n) => n.trim()).filter((n) => n.length > 0);
  return isNameList(names) ? [...new Set(names)] : undefined;
}

interface DeleteBody {
  readonly confirm: string;
  readonly previewToken: string;
  readonly include: string[];
}

function parseDeleteBody(raw: unknown): DeleteBody | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const body = raw as { confirm?: unknown; previewToken?: unknown; include?: unknown };
  if (typeof body.confirm !== 'string' || typeof body.previewToken !== 'string') return undefined;
  if (body.include !== undefined && !isNameList(body.include)) return undefined;
  return { confirm: body.confirm, previewToken: body.previewToken, include: [...new Set(body.include ?? [])] };
}

function answerReadError(res: Response, err: unknown, log: (msg: string) => void): void {
  if (err instanceof PluginDataUnavailableError) {
    fail(res, 503, 'plugin_data.unavailable', 'plugin data needs a database, and none is configured');
    return;
  }
  log(`[plugin-data] inventory read failed: ${messageOf(err)}`);
  fail(res, 500, 'plugin_data.read_failed', 'the inventory could not be read');
}

const NOTHING_DELETED = 'the purge did not run; nothing was deleted';

/** `outcome_unknown` is the one failure after which data may be gone. */
function messageForPurgeError(code: string): string {
  if (code === 'plugin_data.outcome_unknown') {
    return 'the database did not confirm the purge; it may or may not have run — reload the inventory';
  }
  if (code === 'plugin_data.known_ids_incomplete') return 'not every known plugin id could be read; nothing was deleted, try again';
  if (code === 'plugin_data.declarations_pending') {
    return "the plugin's person-data declaration is not stored yet; nothing was deleted, try again";
  }
  return NOTHING_DELETED;
}

export function registerPluginDataRoutes(router: Router, deps: PluginDataRouteDeps): void {
  const log = deps.log ?? ((msg: string) => console.error(msg));

  router.get('/plugin-data', async (_req: Request, res: Response) => {
    if (!deps.pluginData?.available()) {
      fail(res, 503, 'plugin_data.unavailable', 'plugin data needs a database, and none is configured');
      return;
    }
    try {
      res.json(await deps.pluginData.listLeftovers());
    } catch (err) {
      answerReadError(res, err, log);
    }
  });

  router.get('/plugin-data/:id', async (req: Request, res: Response) => {
    const id = pluginIdOf(req, res);
    if (!id) return;
    const include = includeFromQuery(req.query['include']);
    if (!include) {
      fail(res, 409, 'plugin_data.include_invalid', '`include` is a comma-separated list of relation names');
      return;
    }
    if (!deps.pluginData?.available()) {
      fail(res, 503, 'plugin_data.unavailable', 'plugin data needs a database, and none is configured');
      return;
    }
    try {
      const inventory = await deps.pluginData.inventory(id, include);
      const refusal = checkIncludes(inventory.include, includableOf(inventory), (other) =>
        deps.installedRegistry.has(other),
      );
      if (refusal) {
        const code = refusal.code === 'other_plugin_installed' ? 'plugin_data.other_plugin_installed' : 'plugin_data.include_invalid';
        fail(res, 409, code, `'${refusal.name}' cannot be included`, { refusal });
        return;
      }
      const preview =
        !inventory.installed && deps.previewTokens
          ? deps.previewTokens.issue(id, inventoryDigest(inventory), inventory.include)
          : undefined;
      res.json({
        inventory,
        ...(preview ? { previewToken: preview.token, previewExpiresAt: new Date(preview.expiresAt).toISOString() } : {}),
      });
    } catch (err) {
      answerReadError(res, err, log);
    }
  });

  router.delete('/plugin-data/:id', async (req: Request, res: Response) => {
    const id = pluginIdOf(req, res);
    if (!id) return;
    const body = parseDeleteBody(req.body);
    if (!body) {
      fail(res, 400, 'plugin_data.invalid_body', 'body is `{ confirm, previewToken, include? }`');
      return;
    }
    if (body.confirm !== id) {
      fail(res, 400, 'plugin_data.confirm_mismatch', 'type the plugin id to confirm');
      return;
    }
    if (deps.installedRegistry.has(id)) {
      fail(res, 409, 'plugin_data.installed', 'the plugin is installed; uninstall it first');
      return;
    }
    // R4 — the audit row is written in the purge's own transaction; without a
    // database there is no audit store, and nothing is deleted, memory included.
    if (!deps.pluginData?.available() || !deps.previewTokens) {
      fail(res, 503, 'plugin_data.audit_unavailable', 'a purge is recorded in the audit log, which needs a database');
      return;
    }
    // The MAC covers the selection: another `include` than the previewed one
    // is a bad signature here (S15).
    const token = deps.previewTokens.verify(body.previewToken, id, body.include);
    if (!token.ok) {
      const expired = token.reason === 'expired';
      fail(
        res,
        expired ? 409 : 400,
        'plugin_data.preview_invalid',
        expired ? 'the preview expired; preview again' : 'run a preview of this plugin and exactly this selection first',
      );
      return;
    }
    try {
      if (await deps.sqlGrantStore?.get(id)) {
        fail(res, 409, 'plugin_data.sql_granted', 'the plugin still holds a SQL grant; revoke it first');
        return;
      }
      const result = await deps.pluginData.purge({
        pluginId: id,
        include: body.include,
        digest: token.digest,
        actor: auditActorFromRequest(req),
      });
      res.json(result);
    } catch (err) {
      if (err instanceof PluginDataPurgeError) {
        fail(res, err.status, err.code, messageForPurgeError(err.code));
        return;
      }
      log(`[plugin-data] purge of ${id} failed: ${messageOf(err)}`);
      fail(res, 500, 'plugin_data.purge_failed', NOTHING_DELETED);
    }
  });
}
