import { Router } from 'express';
import type { Request, Response } from 'express';

import type { PluginSourceStatus } from '../api/admin-v1.js';
import {
  auditActorFromRequest,
  type AdminAuditLog,
  type AuditEntryInput,
} from '../auth/adminAuditLog.js';
import type { PluginSourceClient } from '../plugins/pluginSourceClient.js';
import type {
  PluginSourceConfigStore,
  StoredPluginSource,
} from '../plugins/pluginSourceConfigStore.js';
import { PluginSourceConfigError } from '../plugins/pluginSourceConfigStore.js';
import { answerInternalError, REQUEST_FAILED_TEXT } from './internalErrorAnswer.js';

export interface AdminPluginSourcesDeps {
  store: PluginSourceConfigStore;
  /** Live client refreshed after every mutation so changes apply without a
   *  process restart. */
  client: PluginSourceClient;
  /** #1487 — admin_audit writer. Absent on a DB-less boot. */
  audit?: Pick<AdminAuditLog, 'record'>;
  log?: (msg: string) => void;
}

/** One row of `GET /`: the stored source plus its last fetch outcome. */
export interface PluginSourceListItem extends StoredPluginSource {
  /** #1482 — absent when the source was not fetched yet. */
  status?: PluginSourceStatus;
}

/**
 * Admin CRUD for the plugin sources Core pulls from (the "store sources").
 * Mounted at /api/v1/admin/plugin-sources behind requireAuth.
 *
 *   GET    /            list configured sources with their last fetch
 *                        status (tokens NEVER returned)
 *   POST   /            add { name, url, token? }
 *   PATCH  /:name       update { url?, token? }   (token:null clears it)
 *   DELETE /:name       remove
 *
 * The bearer `token` is write-only: it is stored in the encrypted vault and is
 * never echoed back — the listing only reports `has_token`. After each
 * mutation the live `PluginSourceClient` is reloaded from the store, and an
 * admin_audit row records who changed which source (#1487).
 */
export function createAdminPluginSourcesRouter(deps: AdminPluginSourcesDeps): Router {
  const router = Router();
  const log = deps.log ?? (() => {});

  const refresh = async (): Promise<void> => {
    deps.client.setSources(await deps.store.list());
  };

  const audit = async (entry: AuditEntryInput): Promise<void> => {
    if (!deps.audit) return;
    try {
      await deps.audit.record(entry);
    } catch (err) {
      // Best-effort, loud: the change stands even if the row fails.
      console.error(
        `[plugin-source] audit write failed for ${entry.action} ${JSON.stringify(entry.target)}:`,
        err instanceof Error ? err.message : err,
      );
    }
  };

  router.get('/', async (_req: Request, res: Response) => {
    await withStore(res, async () => {
      const stored = await deps.store.listPublic();
      // #1482 — the client caches outcomes and bounds every fetch, so this
      // costs at most one index deadline and usually nothing.
      const { sources: statuses } = await deps.client.listAll();
      const byName = new Map(statuses.map((s) => [s.name, s]));
      const sources: PluginSourceListItem[] = stored.map((r) => {
        const status = byName.get(r.name);
        return status ? { ...r, status } : { ...r };
      });
      res.json({ sources });
    });
  });

  router.post('/', async (req: Request, res: Response) => {
    await withStore(res, async () => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const name = asString(body['name']);
      const url = asString(body['url']);
      if (!name || !url) {
        res.status(400).json({
          code: 'source_config.missing_fields',
          message: 'name and url are required',
        });
        return;
      }
      const token = asString(body['token']);
      await deps.store.add(token ? { name, url, token } : { name, url });
      await refresh();
      log(`[plugin-source] admin added source '${name}' (${url})`);
      await audit({
        actor: auditActorFromRequest(req),
        action: 'plugin_source.create',
        target: `plugin_source:${name}`,
        after: { url, has_token: Boolean(token) },
      });
      res.status(201).json({ ok: true });
    });
  });

  router.patch('/:name', async (req: Request, res: Response) => {
    await withStore(res, async () => {
      const name = readParam(req, 'name');
      if (!name) {
        res.status(400).json({ code: 'source_config.missing_name' });
        return;
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const patch: { url?: string; token?: string | null } = {};
      if ('url' in body) patch.url = asString(body['url']);
      if ('token' in body) {
        // explicit null / "" clears the token; a string sets it
        patch.token = body['token'] === null ? null : asString(body['token']);
      }
      if (patch.url === undefined && patch.token === undefined) {
        res.status(400).json({
          code: 'source_config.empty_patch',
          message: 'provide at least one of url, token',
        });
        return;
      }
      const before = await findStored(deps.store, name);
      await deps.store.update(name, patch);
      await refresh();
      log(`[plugin-source] admin updated source '${name}'`);
      const after = await findStored(deps.store, name);
      await audit({
        actor: auditActorFromRequest(req),
        action: 'plugin_source.update',
        target: `plugin_source:${name}`,
        ...(before ? { before: auditView(before) } : {}),
        ...(after ? { after: auditView(after) } : {}),
      });
      res.json({ ok: true });
    });
  });

  router.delete('/:name', async (req: Request, res: Response) => {
    await withStore(res, async () => {
      const name = readParam(req, 'name');
      if (!name) {
        res.status(400).json({ code: 'source_config.missing_name' });
        return;
      }
      const before = await findStored(deps.store, name);
      await deps.store.remove(name);
      await refresh();
      log(`[plugin-source] admin removed source '${name}'`);
      await audit({
        actor: auditActorFromRequest(req),
        action: 'plugin_source.delete',
        target: `plugin_source:${name}`,
        ...(before ? { before: auditView(before) } : {}),
      });
      res.json({ ok: true });
    });
  });

  return router;
}

async function findStored(
  store: PluginSourceConfigStore,
  name: string,
): Promise<StoredPluginSource | undefined> {
  return (await store.listPublic()).find((r) => r.name === name);
}

/** What an audit row may say about a source: never the token itself. */
function auditView(r: StoredPluginSource): { url: string; has_token: boolean } {
  return { url: r.url, has_token: r.has_token };
}

async function withStore(res: Response, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
  } catch (err) {
    if (err instanceof PluginSourceConfigError) {
      res.status(err.status).json({ code: err.code, message: err.message });
      return;
    }
    answerInternalError(res, { code: 'source_config.internal', text: REQUEST_FAILED_TEXT }, err, 'admin-plugin-sources');
  }
}

function asString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function readParam(req: Request, key: string): string | undefined {
  const v = (req.params as Record<string, string | string[] | undefined>)[key];
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}
