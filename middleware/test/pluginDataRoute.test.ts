import { strict as assert } from 'node:assert';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';

import express, { Router } from 'express';
import type { NextFunction, Request, Response } from 'express';

import { inventoryDigest, type PluginDataInventory } from '../src/platform/pluginDataInventory.js';
import { createPluginDataPreviewTokens, PLUGIN_DATA_PREVIEW_TTL_MS } from '../src/platform/pluginDataPreviewToken.js';
import { PluginDataPurgeError, type PurgeRequest, type PurgeResult } from '../src/platform/pluginDataPurge.js';
import type { PluginDataService } from '../src/platform/pluginDataService.js';
import { registerPluginDataRoutes } from '../src/routes/pluginData.js';
import { inventory as baseInventory } from './_helpers/pluginDataFixtures.js';
import { signIn } from './_helpers/requestIdentity.js';

/**
 * #2574 (ADR 0425, D2) — the routes in front of the purge: every refusal
 * code, the typed confirmation, the preview token and what reaches the purge.
 * The purge itself is a fake here; `pluginDataPurge.test.ts` covers it.
 */

type FetchResponse = Awaited<ReturnType<typeof fetch>>;

const PLUGIN = '@acme/old';
const OPERATOR_UID = '5e4d3c2b-1a09-48f7-a6e5-d4c3b2a19087';

function inventory(id: string, include: readonly string[], installed: boolean): PluginDataInventory {
  return baseInventory({
    plugin_id: id,
    table_prefix: 'plg_acme_old_',
    installed,
    relations: [{ name: 'plg_acme_old_t', kind: 'table', rows: 2, estimated: false, evidence: 'ledger' }],
    unattributed: [{ name: 'plg_acme_old_stray', kind: 'table', rows: 1, estimated: false, also_prefix_of: ['@acme/old-stray'], evidence: null }],
    include: [...include].sort(),
  });
}

interface State {
  installed: Set<string>;
  available: boolean;
  grant: boolean;
  now: number;
  purges: PurgeRequest[];
  purgeError?: PluginDataPurgeError;
}

const state: State = { installed: new Set(), available: true, grant: false, now: 1_000_000, purges: [] };
let server: Server;
let base: string;

const service: PluginDataService = {
  available: () => state.available,
  inventory: (id, include) => Promise.resolve(inventory(id, include, state.installed.has(id))),
  listLeftovers: () => Promise.resolve({ plugins: [], unknown_namespaces: [{ kind: 'relation', name: 'plg_gone_t' }] }),
  purge: (req) => {
    state.purges.push(req);
    if (state.purgeError) return Promise.reject(state.purgeError);
    return Promise.resolve({ plugin_id: req.pluginId } as PurgeResult);
  },
  keptData: () => Promise.resolve({ memory_trees: [], kernel_tables: [], object_files: 0 }),
};

before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: Request, _res: Response, next: NextFunction) => {
    signIn(req, { email: 'op@example.com', uid: OPERATOR_UID });
    next();
  });
  const router = Router();
  registerPluginDataRoutes(router, {
    pluginData: service,
    previewTokens: createPluginDataPreviewTokens(Buffer.alloc(32, 1), () => state.now),
    installedRegistry: { has: (id) => state.installed.has(id) },
    sqlGrantStore: { get: () => Promise.resolve(state.grant ? ({ ledger: 'x' } as never) : undefined) },
    log: () => undefined,
  });
  app.use('/rt', router);
  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/rt/plugin-data`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function reset(): void {
  state.installed = new Set();
  state.available = true;
  state.grant = false;
  state.now = 1_000_000;
  state.purges = [];
  delete state.purgeError;
}

const url = (id: string, query = ''): string => `${base}/${encodeURIComponent(id)}${query}`;

async function preview(include?: string): Promise<{ previewToken?: string; inventory: PluginDataInventory }> {
  const res = await fetch(url(PLUGIN, include ? `?include=${include}` : ''));
  assert.equal(res.status, 200);
  return (await res.json()) as { previewToken?: string; inventory: PluginDataInventory };
}

function del(body: unknown, id = PLUGIN): Promise<FetchResponse> {
  return fetch(url(id), { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

async function code(res: FetchResponse): Promise<string> {
  return ((await res.json()) as { code: string }).code;
}

describe('#2574 GET /plugin-data', () => {
  it('lists leftovers and unknown namespaces', async () => {
    reset();
    const res = await fetch(base);
    assert.equal(res.status, 200);
    assert.deepEqual(((await res.json()) as { unknown_namespaces: unknown[] }).unknown_namespaces, [
      { kind: 'relation', name: 'plg_gone_t' },
    ]);
  });

  it('answers 503 without a database', async () => {
    reset();
    state.available = false;
    assert.equal(await code(await fetch(base)), 'plugin_data.unavailable');
  });
});

describe('#2574 GET /plugin-data/:id', () => {
  it('returns a preview token for a plugin that is not installed, bound to the selection', async () => {
    reset();
    const body = await preview('plg_acme_old_stray');
    assert.ok(body.previewToken);
    assert.deepEqual(body.inventory.include, ['plg_acme_old_stray']);
    const digest = body.previewToken.split('.')[2];
    assert.equal(digest, inventoryDigest(inventory(PLUGIN, ['plg_acme_old_stray'], false)));
  });

  it('answers for an installed plugin too, without a token', async () => {
    reset();
    state.installed.add(PLUGIN);
    const body = await preview();
    assert.equal(body.previewToken, undefined);
    assert.equal(body.inventory.installed, true);
  });

  it('409 include_invalid for a name that is not includable', async () => {
    reset();
    const res = await fetch(url(PLUGIN, '?include=agents'));
    assert.equal(res.status, 409);
    assert.equal(await code(res), 'plugin_data.include_invalid');
  });

  it('409 other_plugin_installed for a name under an installed plugin\'s prefix', async () => {
    reset();
    state.installed.add('@acme/old-stray');
    const res = await fetch(url(PLUGIN, '?include=plg_acme_old_stray'));
    assert.equal(res.status, 409);
    assert.equal(await code(res), 'plugin_data.other_plugin_installed');
  });

  it('refuses an id that is not a plugin id', async () => {
    reset();
    const res = await fetch(url('../etc'));
    assert.equal(res.status, 400);
    assert.equal(await code(res), 'plugin_data.invalid_id');
  });
});

describe('#2574 DELETE /plugin-data/:id refusals', () => {
  it('400 plugin_data.invalid_body', async () => {
    reset();
    const res = await del({ confirm: PLUGIN });
    assert.equal(res.status, 400);
    assert.equal(await code(res), 'plugin_data.invalid_body');
  });

  it('400 plugin_data.confirm_mismatch', async () => {
    reset();
    const { previewToken } = await preview();
    const res = await del({ confirm: '@acme/other', previewToken });
    assert.equal(res.status, 400);
    assert.equal(await code(res), 'plugin_data.confirm_mismatch');
  });

  it('409 plugin_data.installed', async () => {
    reset();
    const { previewToken } = await preview();
    state.installed.add(PLUGIN);
    const res = await del({ confirm: PLUGIN, previewToken });
    assert.equal(res.status, 409);
    assert.equal(await code(res), 'plugin_data.installed');
  });

  it('503 plugin_data.audit_unavailable without a database, nothing deleted', async () => {
    reset();
    const { previewToken } = await preview();
    state.available = false;
    const res = await del({ confirm: PLUGIN, previewToken });
    assert.equal(res.status, 503);
    assert.equal(await code(res), 'plugin_data.audit_unavailable');
    assert.equal(state.purges.length, 0);
  });

  it('400 plugin_data.preview_invalid for a forged token, 409 for an expired one', async () => {
    reset();
    const forged = await del({ confirm: PLUGIN, previewToken: 'v1.9999999999999.abc.def' });
    assert.equal(forged.status, 400);
    assert.equal(await code(forged), 'plugin_data.preview_invalid');
    const { previewToken } = await preview();
    state.now += PLUGIN_DATA_PREVIEW_TTL_MS + 1;
    const expired = await del({ confirm: PLUGIN, previewToken });
    assert.equal(expired.status, 409);
    assert.equal(await code(expired), 'plugin_data.preview_invalid');
    assert.equal(state.purges.length, 0);
  });

  it('400 plugin_data.preview_invalid when the include list differs from the previewed one', async () => {
    reset();
    const { previewToken } = await preview('plg_acme_old_stray');
    const res = await del({ confirm: PLUGIN, previewToken, include: [] });
    assert.equal(res.status, 400);
    assert.equal(await code(res), 'plugin_data.preview_invalid');
    assert.equal(state.purges.length, 0);
  });

  it('500 plugin_data.outcome_unknown does not claim that nothing was deleted', async () => {
    reset();
    const { previewToken } = await preview();
    state.purgeError = new PluginDataPurgeError('plugin_data.outcome_unknown');
    const res = await del({ confirm: PLUGIN, previewToken });
    assert.equal(res.status, 500);
    const body = (await res.json()) as { code: string; message: string };
    assert.equal(body.code, 'plugin_data.outcome_unknown');
    assert.doesNotMatch(body.message, /nothing was deleted/);
  });

  it('409 plugin_data.sql_granted', async () => {
    reset();
    const { previewToken } = await preview();
    state.grant = true;
    const res = await del({ confirm: PLUGIN, previewToken });
    assert.equal(res.status, 409);
    assert.equal(await code(res), 'plugin_data.sql_granted');
    assert.equal(state.purges.length, 0);
  });

  it('409 plugin_data.inventory_changed from the purge, without database text', async () => {
    reset();
    const { previewToken } = await preview();
    state.purgeError = new PluginDataPurgeError('plugin_data.inventory_changed');
    const res = await del({ confirm: PLUGIN, previewToken });
    assert.equal(res.status, 409);
    const body = (await res.json()) as { code: string; message: string };
    assert.equal(body.code, 'plugin_data.inventory_changed');
    assert.doesNotMatch(body.message, /relation|SQL|pg_/);
  });
});

describe('#2574 DELETE /plugin-data/:id success', () => {
  it('hands the previewed digest, the selection and the session actor to the purge', async () => {
    reset();
    const { previewToken } = await preview('plg_acme_old_stray');
    assert.ok(previewToken);
    const res = await del({ confirm: PLUGIN, previewToken, include: ['plg_acme_old_stray'] });
    assert.equal(res.status, 200);
    assert.deepEqual(state.purges, [
      {
        pluginId: PLUGIN,
        include: ['plg_acme_old_stray'],
        digest: previewToken.split('.')[2],
        actor: { id: OPERATOR_UID, email: 'op@example.com' },
      },
    ]);
  });
});
