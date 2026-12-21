import { strict as assert } from 'node:assert';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';

import express, { Router } from 'express';
import type { NextFunction, Request, Response } from 'express';

import type { AuditEntryInput } from '../src/auth/adminAuditLog.js';
import type { PluginDataInventory } from '../src/platform/pluginDataInventory.js';
import { inventory as baseInventory } from './_helpers/pluginDataFixtures.js';
import type { PluginSqlGrantRow, PluginSqlGrantStore } from '../src/platform/pluginSqlGrantStore.js';
import { InstallService } from '../src/plugins/installService.js';
import { InMemoryInstalledRegistry } from '../src/plugins/installedRegistry.js';
import type { PluginCatalog, PluginCatalogEntry } from '../src/plugins/manifestLoader.js';
import { registerGrantRoutes, type GrantSnapshot } from '../src/routes/runtimeGrants.js';
import type { SecretVault } from '../src/secrets/vault.js';
import { signIn } from './_helpers/requestIdentity.js';

/**
 * #2574 (ADR 0425, D4) — a first SQL grant over data an earlier installation
 * left is refused with a summary unless the administrator adopts the data, and the
 * adoption is on record. The install job marks a missing SQL grant over
 * leftover data with `existing_data: true`.
 */

type FetchResponse = Awaited<ReturnType<typeof fetch>>;

const PLUGIN = '@acme/notes';
const LEDGER = 'plg_acme_notes_migrations';

function leftover(withData: boolean, overrides: Partial<PluginDataInventory> = {}): PluginDataInventory {
  return baseInventory({
    plugin_id: PLUGIN,
    table_prefix: 'plg_acme_notes_',
    installed: true,
    relations: withData ? [{ name: LEDGER, kind: 'table', rows: 3, estimated: false, evidence: 'ledger' }] : [],
    unattributed: [],
    memory: [{ path: '/memories/agents/@acme/notes', kind: 'plugin_wide' }],
    ...overrides,
  });
}

function catalogFor(id: string, origin: 'installed' | 'bundled'): PluginCatalog {
  const entry = {
    plugin: { id, name: 'Notes', version: '1.0.0', permissions_summary: { sql: { ledger: LEDGER }, public_paths: [] } },
    manifest: {},
    source_path: '<test>',
    source_kind: 'manifest-v1',
    origin,
  } as unknown as PluginCatalogEntry;
  return { get: (other: string) => (other === id ? entry : undefined), list: () => [entry] } as unknown as PluginCatalog;
}

const catalog = catalogFor(PLUGIN, 'installed');

/** `failGets`: how many `get` calls reject before they answer. */
function sqlStore(rows: Map<string, PluginSqlGrantRow>, failGets = 0): PluginSqlGrantStore {
  let failures = failGets;
  return {
    get: (id) => (failures-- > 0 ? Promise.reject(new Error('db hiccup')) : Promise.resolve(rows.get(id))),
    listAll: () => Promise.resolve([...rows.values()]),
    grant: (pluginId, ledger, grantedBy) => {
      rows.set(pluginId, { pluginId, ledger, grantedBy, grantedAt: new Date() });
      return Promise.resolve();
    },
    revoke: (id) => Promise.resolve(rows.delete(id)),
  };
}

interface HarnessOptions {
  readFails?: boolean;
  failGets?: number;
  pluginId?: string;
  catalog?: PluginCatalog;
  inventory?: PluginDataInventory;
  alsoInstalled?: string[];
}

async function harness(withData: boolean, opts: HarnessOptions = {}) {
  const registry = new InMemoryInstalledRegistry();
  const pluginId = opts.pluginId ?? PLUGIN;
  for (const id of [pluginId, ...(opts.alsoInstalled ?? [])]) {
    await registry.register({ id, installed_version: '1.0.0', installed_at: new Date().toISOString(), status: 'active', config: {} });
  }
  const rows = new Map<string, PluginSqlGrantRow>();
  const audits: AuditEntryInput[] = [];
  const app = express();
  app.use(express.json());
  app.use((req: Request, _res: Response, next: NextFunction) => {
    signIn(req, { email: 'op@example.com' });
    next();
  });
  const router = Router();
  registerGrantRoutes(router, {
    installedRegistry: registry,
    catalog: opts.catalog ?? catalog,
    sqlGrantStore: sqlStore(rows, opts.failGets),
    audit: { record: (e) => (audits.push(e), Promise.resolve()) },
    pluginData: {
      available: () => true,
      inventory: () =>
        opts.readFails ? Promise.reject(new Error('db down')) : Promise.resolve(opts.inventory ?? leftover(withData)),
    },
    log: () => undefined,
  });
  app.use('/rt', router);
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/rt/installed/${encodeURIComponent(pluginId)}/grants`;
  const put = (body: unknown): Promise<FetchResponse> =>
    fetch(url, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { rows, audits, put, close: () => new Promise<void>((r) => server.close(() => r())) };
}

describe('#2574 D4 — SQL grant over leftover data', () => {
  it('409 runtime.sql_existing_data with names and counts, and no grant written', async () => {
    const h = await harness(true);
    try {
      const res = await h.put({ sql: true });
      assert.equal(res.status, 409);
      const body = (await res.json()) as { code: string; message: string; existing_data: { relations: unknown[] } };
      assert.equal(body.code, 'runtime.sql_existing_data');
      assert.doesNotMatch(body.message, /earlier installation/);
      assert.deepEqual(body.existing_data.relations, [{ name: LEDGER, kind: 'table', rows: 3, estimated: false }]);
      assert.equal(h.rows.size, 0);
      assert.equal(h.audits.length, 0);
    } finally {
      await h.close();
    }
  });

  it('grants with adopt_existing_data and records the adoption', async () => {
    const h = await harness(true);
    try {
      const res = await h.put({ sql: true, adopt_existing_data: true });
      assert.equal(res.status, 200);
      assert.equal(h.rows.get(PLUGIN)?.ledger, LEDGER);
      assert.equal(h.audits.length, 1);
      assert.equal(h.audits[0]?.action, 'plugin.grants_change');
      assert.deepEqual((h.audits[0]?.after as GrantSnapshot).sql, { ledger: LEDGER, adopted_existing_data: true });
    } finally {
      await h.close();
    }
  });

  it('memory alone is not SQL data: the grant goes through without the flag', async () => {
    const h = await harness(false);
    try {
      const res = await h.put({ sql: true });
      assert.equal(res.status, 200);
      assert.deepEqual((h.audits[0]?.after as GrantSnapshot).sql, { ledger: LEDGER });
    } finally {
      await h.close();
    }
  });

  it('a grant already on record is not asked again', async () => {
    const h = await harness(true);
    try {
      h.rows.set(PLUGIN, { pluginId: PLUGIN, ledger: LEDGER, grantedBy: 'earlier', grantedAt: new Date() });
      assert.equal((await h.put({ sql: true })).status, 200);
    } finally {
      await h.close();
    }
  });

  it('fails closed when leftover data cannot be read', async () => {
    const h = await harness(true, { readFails: true });
    try {
      const res = await h.put({ sql: true });
      assert.equal(res.status, 503);
      assert.equal(((await res.json()) as { code: string }).code, 'runtime.sql_existing_data_unreadable');
      assert.equal(h.rows.size, 0);
    } finally {
      await h.close();
    }
  });

  it('S12: an unreadable grant snapshot falls back to the grant store, and still asks', async () => {
    const h = await harness(true, { failGets: 1 });
    try {
      const res = await h.put({ sql: true });
      assert.equal(res.status, 409);
      assert.equal(((await res.json()) as { code: string }).code, 'runtime.sql_existing_data');
    } finally {
      await h.close();
    }
  });

  it('S12: when the grant store cannot be read either, 503 runtime.sql_existing_data_unreadable', async () => {
    const h = await harness(true, { failGets: 2 });
    try {
      const res = await h.put({ sql: true });
      assert.equal(res.status, 503);
      assert.equal(((await res.json()) as { code: string }).code, 'runtime.sql_existing_data_unreadable');
      assert.equal(h.rows.size, 0);
    } finally {
      await h.close();
    }
  });

  it("S14: a leftover under an installed plugin's prefix is not asked about", async () => {
    const h = await harness(false, {
      alsoInstalled: ['@acme/notes-extra'],
      inventory: leftover(false, {
        unattributed: [{ name: 'plg_acme_notes_extra_t', kind: 'table', rows: 1, estimated: false, also_prefix_of: ['@acme/notes-extra'], evidence: null }],
      }),
    });
    try {
      assert.equal((await h.put({ sql: true })).status, 200);
    } finally {
      await h.close();
    }
  });

  it('S14: a bundled plugin on the dated ramp is never asked', async () => {
    const id = '@idaria/memory-postgres';
    const h = await harness(true, { pluginId: id, catalog: catalogFor(id, 'bundled') });
    try {
      assert.equal((await h.put({ sql: true })).status, 200);
    } finally {
      await h.close();
    }
  });

  it('refuses a non-boolean adopt_existing_data', async () => {
    const h = await harness(true);
    try {
      const res = await h.put({ sql: true, adopt_existing_data: 'yes' });
      assert.equal(res.status, 400);
    } finally {
      await h.close();
    }
  });
});

describe('#2574 D4 — install job activation_state', () => {
  it('marks the missing SQL grant with existing_data when leftover data exists', async () => {
    const registry = new InMemoryInstalledRegistry();
    const service = new InstallService({
      catalog,
      registry,
      vault: { get: () => Promise.resolve(undefined), setMany: () => Promise.resolve(), purge: () => Promise.resolve() } as unknown as SecretVault,
      sqlGrantStore: sqlStore(new Map()),
      hasLeftoverSqlData: () => Promise.resolve(true),
    });
    const state = await (service as unknown as {
      buildActivationState(id: string, hookError: undefined): Promise<{ missing: unknown[] }>;
    }).buildActivationState(PLUGIN, undefined);
    assert.deepEqual(state.missing, [{ kind: 'sql', ledger: LEDGER, existing_data: true }]);
  });
});
