import { describe, it, beforeEach, afterEach } from 'node:test';
import { strict as assert } from 'node:assert';
import express from 'express';
import type { Express } from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { createRuntimeRouter } from '../src/routes/runtime.js';
import { ConfigChangeRefusedError, InMemoryInstalledRegistry } from '../src/plugins/installedRegistry.js';
import type {
  PluginCatalog,
  PluginCatalogEntry,
} from '../src/plugins/manifestLoader.js';
import { extractAuditConfig } from '../src/platform/pluginContext.js';
import { InMemorySecretVault } from '../src/secrets/vault.js';
import { CHANGE_FAILED_TEXT, READ_FAILED_TEXT } from '../src/routes/internalErrorAnswer.js';

/**
 * Theme D: post-install credential editing via
 * GET /installed/:id/secrets and PATCH /installed/:id/secrets.
 * The vault namespace per pluginId is shared across users in the
 * current architecture; the route therefore only checks installation
 * status, not per-user ACL (see route docstring).
 */

interface Harness {
  server: Server;
  baseUrl: string;
  vault: InMemorySecretVault;
  registry: InMemoryInstalledRegistry;
  close(): Promise<void>;
}

interface HarnessOpts {
  wireVault?: boolean;
  reactivate?: (id: string) => Promise<void>;
  /** When provided, the harness wires a stub catalog whose `get('de.byte5.agent.test')`
   *  returns a manifest declaring these setup fields. Mirrors the install-time
   *  schema-driven secret-vs-config split. Other plugin IDs return undefined. */
  setupFields?: Array<{
    key: string;
    type: 'secret' | 'oauth' | 'string' | 'url' | 'enum' | 'boolean' | 'integer' | 'host_list';
    min?: number;
    required?: boolean;
    enum?: Array<{ value: string; label: string }>;
  }>;
  /** Initial registry config — simulates non-secret values seeded at install time. */
  initialConfig?: Record<string, unknown>;
  /** The administrator audit log; absent by default. */
  audit?: { record: (...args: never[]) => Promise<unknown> };
}

async function makeHarness(opts: HarnessOpts = {}): Promise<Harness> {
  const wireVault = opts.wireVault ?? true;
  const vault = new InMemorySecretVault();
  const registry = new InMemoryInstalledRegistry();
  await registry.register({
    id: 'de.byte5.agent.test',
    installed_version: '0.1.0',
    installed_at: new Date().toISOString(),
    status: 'active',
    config: opts.initialConfig ?? {},
  });

  let catalog: PluginCatalog | undefined;
  if (opts.setupFields) {
    const fields = opts.setupFields;
    const stubEntry: PluginCatalogEntry = {
      plugin: {
        id: 'de.byte5.agent.test',
        name: 'Test Agent',
        version: '0.1.0',
      } as never,
      manifest: { setup: { fields } },
      source_path: '<test>',
      source_kind: 'manifest-v1',
      // #794 — test fixtures are unprivileged: only the built-in package
      // store may assert 'bundled'.
      origin: 'installed',
    };
    catalog = {
      get: (id: string): PluginCatalogEntry | undefined =>
        id === 'de.byte5.agent.test' ? stubEntry : undefined,
    } as unknown as PluginCatalog;
  }

  const app: Express = express();
  app.use(express.json());
  // Stub-out the registries that this route needs as a TYPE shape but
  // doesn't exercise (we test only the secrets endpoints).
  const stubReg = {
    names: () => [],
    counts: () => ({ before_turn: 0, after_tool_call: 0, after_turn: 0 }),
  };
  const router = createRuntimeRouter({
    installedRegistry: registry,
    ...(opts.reactivate ? { reactivate: opts.reactivate } : {}),
    // #1453 — required dependency; this suite does not exercise the verify
    // endpoint, so it answers "this plugin declares no probe".
    verifyConnection: async () => undefined,
    serviceRegistry: stubReg as never,
    turnHookRegistry: stubReg as never,
    backgroundJobRegistry: stubReg as never,
    chatAgentWrapRegistry: { labels: () => [], count: () => 0 } as never,
    promptContributionRegistry: { labels: () => [], count: () => 0 } as never,
    ...(wireVault ? { vault } : {}),
    ...(catalog ? { catalog } : {}),
    ...(opts.audit ? { audit: opts.audit as never } : {}),
  });
  app.use('/api/v1/admin/runtime', router);

  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;
  return {
    server,
    baseUrl: `http://127.0.0.1:${String(port)}`,
    vault,
    registry,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe('runtime secrets route — GET /installed/:id/secrets', () => {
  let h: Harness;
  afterEach(async () => {
    if (h) await h.close();
  });

  it('returns sorted key list (no values)', async () => {
    h = await makeHarness();
    await h.vault.setMany('de.byte5.agent.test', {
      zeta: 'should-not-leak',
      alpha: 'should-not-leak',
      mu: 'should-not-leak',
    });
    const res = await fetch(
      `${h.baseUrl}/api/v1/admin/runtime/installed/de.byte5.agent.test/secrets`,
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as { keys: string[] };
    assert.deepEqual(body.keys, ['alpha', 'mu', 'zeta']);
    assert.ok(!JSON.stringify(body).includes('should-not-leak'));
  });

  it('returns 404 when the agent is not installed', async () => {
    h = await makeHarness();
    const res = await fetch(
      `${h.baseUrl}/api/v1/admin/runtime/installed/de.byte5.agent.unknown/secrets`,
    );
    assert.equal(res.status, 404);
    const body = (await res.json()) as { code: string };
    assert.equal(body.code, 'runtime.not_installed');
  });

  it('returns 503 when the route was wired without a vault', async () => {
    h = await makeHarness({ wireVault: false });
    const res = await fetch(
      `${h.baseUrl}/api/v1/admin/runtime/installed/de.byte5.agent.test/secrets`,
    );
    assert.equal(res.status, 503);
    const body = (await res.json()) as { code: string };
    assert.equal(body.code, 'runtime.vault_unavailable');
  });
});

describe('runtime secrets route — PATCH /installed/:id/secrets', () => {
  let h: Harness;
  afterEach(async () => {
    if (h) await h.close();
  });

  it('upserts new keys via `set` and returns the post-update key list', async () => {
    h = await makeHarness();
    const res = await fetch(
      `${h.baseUrl}/api/v1/admin/runtime/installed/de.byte5.agent.test/secrets`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          set: { api_key: 'k1', refresh_token: 't1' },
        }),
      },
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as { keys: string[] };
    assert.deepEqual(body.keys, ['api_key', 'refresh_token']);
    // Vault should hold the actual values.
    const stored = await h.vault.listKeys('de.byte5.agent.test');
    assert.deepEqual(stored.sort(), ['api_key', 'refresh_token']);
  });

  it('removes keys via `delete`', async () => {
    h = await makeHarness();
    await h.vault.setMany('de.byte5.agent.test', {
      keep: 'k',
      remove_me: 'r',
    });
    const res = await fetch(
      `${h.baseUrl}/api/v1/admin/runtime/installed/de.byte5.agent.test/secrets`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ delete: ['remove_me'] }),
      },
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as { keys: string[] };
    assert.deepEqual(body.keys, ['keep']);
  });

  it('combines set + delete in a single patch', async () => {
    h = await makeHarness();
    await h.vault.setMany('de.byte5.agent.test', { old_key: 'o' });
    const res = await fetch(
      `${h.baseUrl}/api/v1/admin/runtime/installed/de.byte5.agent.test/secrets`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          set: { new_key: 'n' },
          delete: ['old_key'],
        }),
      },
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as { keys: string[] };
    assert.deepEqual(body.keys, ['new_key']);
  });

  it('returns 400 on empty patch body', async () => {
    h = await makeHarness();
    const res = await fetch(
      `${h.baseUrl}/api/v1/admin/runtime/installed/de.byte5.agent.test/secrets`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      },
    );
    assert.equal(res.status, 400);
    const body = (await res.json()) as { code: string };
    assert.equal(body.code, 'runtime.empty_secrets_patch');
  });

  it('rejects non-string secret values with 400', async () => {
    h = await makeHarness();
    const res = await fetch(
      `${h.baseUrl}/api/v1/admin/runtime/installed/de.byte5.agent.test/secrets`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ set: { api_key: 42 } }),
      },
    );
    assert.equal(res.status, 400);
    const body = (await res.json()) as { code: string };
    assert.equal(body.code, 'runtime.invalid_secrets_body');
  });

  it('rejects non-array `delete` with 400', async () => {
    h = await makeHarness();
    const res = await fetch(
      `${h.baseUrl}/api/v1/admin/runtime/installed/de.byte5.agent.test/secrets`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ delete: 'just_one' }),
      },
    );
    assert.equal(res.status, 400);
  });

  it('returns 404 when patching secrets for an uninstalled agent', async () => {
    h = await makeHarness();
    const res = await fetch(
      `${h.baseUrl}/api/v1/admin/runtime/installed/de.byte5.agent.unknown/secrets`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ set: { k: 'v' } }),
      },
    );
    assert.equal(res.status, 404);
  });
});

describe('runtime secrets route — schema-driven secret/config split', () => {
  let h: Harness;
  afterEach(async () => {
    if (h) await h.close();
  });

  it('GET surfaces existing config keys (initial install seeded into registry)', async () => {
    h = await makeHarness({
      setupFields: [
        { key: 'tenant_id', type: 'string' },
        { key: 'app_id', type: 'string' },
        { key: 'app_password', type: 'secret' },
      ],
      initialConfig: { tenant_id: 't-123', app_id: 'a-456' },
    });
    await h.vault.setMany('de.byte5.agent.test', { app_password: 'shh' });
    const res = await fetch(
      `${h.baseUrl}/api/v1/admin/runtime/installed/de.byte5.agent.test/secrets`,
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      keys: string[];
      config_keys: string[];
      config_values: Record<string, string>;
    };
    // Vault keys (secrets/oauth)
    assert.deepEqual(body.keys, ['app_password']);
    // Registry config keys (everything else)
    assert.deepEqual(body.config_keys, ['app_id', 'tenant_id']);
    // Non-secret values are surfaced verbatim so the post-install editor
    // can render the current selection / prefill text inputs.
    assert.deepEqual(body.config_values, {
      tenant_id: 't-123',
      app_id: 'a-456',
    });
    // Secret values must still NOT leak — vault stays opaque.
    assert.ok(!JSON.stringify(body).includes('shh'));
  });

  it('PATCH routes secret-typed values to the vault and non-secret values to registry config', async () => {
    h = await makeHarness({
      setupFields: [
        { key: 'tenant_id', type: 'string' },
        { key: 'app_id', type: 'string' },
        { key: 'app_password', type: 'secret' },
      ],
    });
    const res = await fetch(
      `${h.baseUrl}/api/v1/admin/runtime/installed/de.byte5.agent.test/secrets`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          set: {
            tenant_id: 't-new',
            app_id: 'a-new',
            app_password: 'p-new',
          },
        }),
      },
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      keys: string[];
      config_keys: string[];
      config_values: Record<string, string>;
    };
    assert.deepEqual(body.keys, ['app_password']);
    assert.deepEqual(body.config_keys, ['app_id', 'tenant_id']);
    assert.deepEqual(body.config_values, {
      tenant_id: 't-new',
      app_id: 'a-new',
    });
    // Vault holds only the secret
    const vaultKeys = await h.vault.listKeys('de.byte5.agent.test');
    assert.deepEqual(vaultKeys.sort(), ['app_password']);
    // Registry config holds the non-secret values verbatim
    const installed = h.registry.get('de.byte5.agent.test');
    assert.equal(installed?.config['tenant_id'], 't-new');
    assert.equal(installed?.config['app_id'], 'a-new');
  });

  it('PATCH delete removes vault entries vs config entries based on field type', async () => {
    h = await makeHarness({
      setupFields: [
        { key: 'tenant_id', type: 'string' },
        { key: 'app_password', type: 'secret' },
      ],
      initialConfig: { tenant_id: 't-old' },
    });
    await h.vault.setMany('de.byte5.agent.test', { app_password: 'p-old' });
    const res = await fetch(
      `${h.baseUrl}/api/v1/admin/runtime/installed/de.byte5.agent.test/secrets`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ delete: ['tenant_id', 'app_password'] }),
      },
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      keys: string[];
      config_keys: string[];
      config_values: Record<string, string>;
    };
    assert.deepEqual(body.keys, []);
    assert.deepEqual(body.config_keys, []);
    assert.deepEqual(body.config_values, {});
    const vaultKeys = await h.vault.listKeys('de.byte5.agent.test');
    assert.deepEqual(vaultKeys, []);
    const installed = h.registry.get('de.byte5.agent.test');
    assert.equal(installed?.config['tenant_id'], undefined);
  });

  it('#1468 — PATCH delete removes a vault key the manifest does not declare', async () => {
    // An orphaned provider key in an LLM scope: written by the settings page,
    // never part of the plugin's own setup schema.
    h = await makeHarness({
      setupFields: [{ key: 'tenant_id', type: 'string' }],
      initialConfig: { tenant_id: 't-keep' },
    });
    await h.vault.setMany('de.byte5.agent.test', {
      'provider:ollama/api_key': 'ollama-test-123',
      'provider:ollama/verified_at': '2026-10-27T08:16:44Z',
    });
    const res = await fetch(
      `${h.baseUrl}/api/v1/admin/runtime/installed/de.byte5.agent.test/secrets`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ delete: ['provider:ollama/api_key'] }),
      },
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as { keys: string[] };
    assert.deepEqual(body.keys, ['provider:ollama/verified_at']);
    assert.equal(
      await h.vault.get('de.byte5.agent.test', 'provider:ollama/api_key'),
      undefined,
    );
    // A non-secret config key is still deleted from config, untouched here.
    assert.equal(h.registry.get('de.byte5.agent.test')?.config['tenant_id'], 't-keep');
  });

  it('#1468 — an undeclared vault key outside provider:* keeps its manifest routing', async () => {
    h = await makeHarness({ setupFields: [{ key: 'tenant_id', type: 'string' }] });
    await h.vault.setMany('de.byte5.agent.test', { database_url: 'postgres://x' });
    const res = await fetch(
      `${h.baseUrl}/api/v1/admin/runtime/installed/de.byte5.agent.test/secrets`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ delete: ['database_url'] }),
      },
    );
    assert.equal(res.status, 200);
    assert.equal(await h.vault.get('de.byte5.agent.test', 'database_url'), 'postgres://x');
  });

  it('PATCH config update merges into existing registry config (preserves untouched keys)', async () => {
    h = await makeHarness({
      setupFields: [
        { key: 'tenant_id', type: 'string' },
        { key: 'app_id', type: 'string' },
      ],
      initialConfig: { tenant_id: 't-keep', app_id: 'a-old' },
    });
    const res = await fetch(
      `${h.baseUrl}/api/v1/admin/runtime/installed/de.byte5.agent.test/secrets`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ set: { app_id: 'a-new' } }),
      },
    );
    assert.equal(res.status, 200);
    const installed = h.registry.get('de.byte5.agent.test');
    assert.equal(installed?.config['tenant_id'], 't-keep');
    assert.equal(installed?.config['app_id'], 'a-new');
  });

  it('falls back to vault-only when no catalog is wired (legacy behaviour)', async () => {
    // No `setupFields` → no catalog. Mirrors test wiring used by callers
    // that don't need schema-driven splits (existing harness tests).
    h = await makeHarness();
    const res = await fetch(
      `${h.baseUrl}/api/v1/admin/runtime/installed/de.byte5.agent.test/secrets`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          set: { tenant_id: 't', app_password: 'p' },
        }),
      },
    );
    assert.equal(res.status, 200);
    const vaultKeys = await h.vault.listKeys('de.byte5.agent.test');
    // Both keys land in the vault when the catalog is unavailable —
    // preserves the original Theme D behaviour for tests/dev wiring
    // without a manifest source.
    assert.deepEqual(vaultKeys.sort(), ['app_password', 'tenant_id']);
  });
});

describe('runtime secrets route — boolean setup fields edited after install', () => {
  let h: Harness;
  afterEach(async () => {
    if (h) await h.close();
  });

  const url = (): string =>
    `${h.baseUrl}/api/v1/admin/runtime/installed/de.byte5.agent.test/secrets`;

  it("stores 'true' / 'false' as real booleans, like the install path does", async () => {
    h = await makeHarness({
      setupFields: [
        { key: 'card_trace', type: 'boolean' },
        { key: 'card_follow_ups', type: 'boolean' },
        { key: 'label', type: 'string' },
      ],
    });
    const res = await fetch(url(), {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        set: { card_trace: 'false', card_follow_ups: 'true', label: 'false' },
      }),
    });
    assert.equal(res.status, 200);
    const config = h.registry.get('de.byte5.agent.test')?.config ?? {};
    assert.equal(config['card_trace'], false);
    assert.equal(config['card_follow_ups'], true);
    // A string field that happens to say "false" stays a string.
    assert.equal(config['label'], 'false');
    const body = (await res.json()) as { config_values: Record<string, string> };
    assert.equal(body.config_values['card_trace'], 'false');
  });

  it('refuses a boolean field value that is not true/false and writes nothing', async () => {
    h = await makeHarness({
      setupFields: [
        { key: 'card_trace', type: 'boolean' },
        { key: 'label', type: 'string' },
      ],
    });
    const res = await fetch(url(), {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ set: { card_trace: 'ja', label: 'x' } }),
    });
    assert.equal(res.status, 400);
    const body = (await res.json()) as { code: string; field: string };
    assert.equal(body.code, 'runtime.setup_field_invalid');
    assert.equal(body.field, 'card_trace');
    const config = h.registry.get('de.byte5.agent.test')?.config ?? {};
    assert.equal(config['label'], undefined);
  });
});

describe('runtime secrets route — integer setup fields edited after install (#1958)', () => {
  let h: Harness;
  afterEach(async () => {
    if (h) await h.close();
  });

  const url = (): string =>
    `${h.baseUrl}/api/v1/admin/runtime/installed/de.byte5.agent.test/secrets`;
  const patch = (set: Record<string, string>): Promise<Response> =>
    fetch(url(), {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ set }),
    });

  it('stores an integer value as a number, like the install path does', async () => {
    h = await makeHarness({
      setupFields: [
        { key: 'signed_url_ttl_sec', type: 'integer', min: 1 },
        { key: 'label', type: 'string' },
      ],
    });
    const res = await patch({ signed_url_ttl_sec: '1800', label: '1800' });
    assert.equal(res.status, 200);
    const config = h.registry.get('de.byte5.agent.test')?.config ?? {};
    assert.equal(config['signed_url_ttl_sec'], 1800);
    // A string field that happens to hold digits stays a string.
    assert.equal(config['label'], '1800');
    const body = (await res.json()) as { config_values: Record<string, string> };
    assert.equal(body.config_values['signed_url_ttl_sec'], '1800');
  });

  for (const value of ['abc', '1.5', '1e3', '']) {
    it(`refuses the non-integer ${JSON.stringify(value)} and writes nothing`, async () => {
      h = await makeHarness({
        setupFields: [
          { key: 'max_rows', type: 'integer' },
          { key: 'label', type: 'string' },
        ],
        initialConfig: { max_rows: 100 },
      });
      const res = await patch({ max_rows: value, label: 'x' });
      assert.equal(res.status, 400);
      const body = (await res.json()) as { code: string; field: string; reason: string };
      assert.equal(body.code, 'runtime.setup_field_invalid');
      assert.equal(body.field, 'max_rows');
      assert.equal(body.reason, 'wrong_type');
      const config = h.registry.get('de.byte5.agent.test')?.config ?? {};
      assert.equal(config['max_rows'], 100);
      assert.equal(config['label'], undefined);
    });
  }

  it("refuses a value below the manifest's `min` and writes nothing", async () => {
    h = await makeHarness({
      setupFields: [{ key: 'signed_url_ttl_sec', type: 'integer', min: 1 }],
      initialConfig: { signed_url_ttl_sec: 3600 },
    });
    for (const value of ['-60', '0']) {
      const res = await patch({ signed_url_ttl_sec: value });
      assert.equal(res.status, 400);
      const body = (await res.json()) as {
        code: string;
        field: string;
        reason: string;
        params: Record<string, string>;
        message: string;
      };
      assert.equal(body.code, 'runtime.setup_field_invalid');
      assert.equal(body.field, 'signed_url_ttl_sec');
      assert.equal(body.reason, 'below_min');
      assert.deepEqual(body.params, { min: '1' });
      assert.match(body.message, /at least 1/);
    }
    const config = h.registry.get('de.byte5.agent.test')?.config ?? {};
    assert.equal(config['signed_url_ttl_sec'], 3600);
  });

  it('accepts a negative integer when the field declares no `min`', async () => {
    h = await makeHarness({ setupFields: [{ key: 'offset', type: 'integer' }] });
    const res = await patch({ offset: '-5' });
    assert.equal(res.status, 200);
    assert.equal(h.registry.get('de.byte5.agent.test')?.config['offset'], -5);
  });
});

describe('runtime secrets route — setup fields edited after install (#1998)', () => {
  let h: Harness;
  afterEach(async () => {
    if (h) await h.close();
  });
  const policy = {
    key: 'dm_policy',
    type: 'enum' as const,
    enum: [
      { value: 'pairing', label: 'Pairing' },
      { value: 'open', label: 'Open' },
    ],
  };
  const patch = (set: Record<string, string>): Promise<Response> =>
    fetch(`${h.baseUrl}/api/v1/admin/runtime/installed/de.byte5.agent.test/secrets`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ set }),
    });

  it('checks URLs before writing config or secrets and reactivating', async () => {
    let starts = 0;
    h = await makeHarness({
      setupFields: [{ key: 'endpoint', type: 'url' }, { key: 'token', type: 'secret' }],
      reactivate: async () => { starts++; },
    });
    const id = 'de.byte5.agent.test';
    const endpoint = 'https://example.org/api';
    assert.equal((await patch({ endpoint })).status, 200);
    for (const invalid of ['bad url', 'ftp://example.org']) {
      const res = await patch({ endpoint: invalid, token: 'new' });
      assert.equal(res.status, 400);
      const body = await res.json() as { code: string; field: string; reason: string };
      assert.equal(body.code, 'runtime.setup_field_invalid');
      assert.equal(body.field, 'endpoint');
      assert.equal(body.reason, 'invalid_url');
    }
    assert.equal(h.registry.get(id)?.config?.['endpoint'], endpoint);
    assert.deepEqual(await h.vault.listKeys(id), []);
    assert.equal(starts, 1);
  });

  it('reports a conflict when uninstall finishes during reactivation', async () => {
    h = await makeHarness({ reactivate: (id) => h.registry.remove(id) });
    const res = await patch({ token: 'new' });
    assert.equal(res.status, 409);
    assert.equal((await res.json() as { code: string }).code, 'runtime.not_installed');
  });

  it('stores a listed value', async () => {
    h = await makeHarness({ setupFields: [policy] });
    const res = await patch({ dm_policy: 'open' });
    assert.equal(res.status, 200);
    assert.equal(h.registry.get('de.byte5.agent.test')?.config?.['dm_policy'], 'open');
  });

  it('refuses a value the manifest does not list and writes nothing', async () => {
    h = await makeHarness({ setupFields: [policy], initialConfig: { dm_policy: 'pairing' } });
    const res = await patch({ dm_policy: 'Pairing' });
    assert.equal(res.status, 400);
    const body = (await res.json()) as { code: string; field: string; reason: string; message: string };
    assert.equal(body.code, 'runtime.setup_field_invalid');
    assert.equal(body.field, 'dm_policy');
    assert.equal(body.reason, 'enum_mismatch');
    assert.match(body.message, /must be one of: pairing, open/);
    assert.equal(h.registry.get('de.byte5.agent.test')?.config?.['dm_policy'], 'pairing');
  });

  it('an empty value clears an optional enum: the key is removed', async () => {
    h = await makeHarness({ setupFields: [{ ...policy, required: false }], initialConfig: { dm_policy: 'open' } });
    const res = await patch({ dm_policy: '' });
    assert.equal(res.status, 200);
    assert.equal(Object.hasOwn(h.registry.get('de.byte5.agent.test')?.config ?? {}, 'dm_policy'), false);
  });

  it('a required enum (the manifest default) cannot be cleared', async () => {
    h = await makeHarness({
      setupFields: [policy],
      initialConfig: { dm_policy: 'open' },
    });
    const res = await patch({ dm_policy: '' });
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { reason: string }).reason, 'required');
    assert.equal(h.registry.get('de.byte5.agent.test')?.config?.['dm_policy'], 'open');
  });
});

describe('runtime secrets route — host_list setup fields edited after install (#3331)', () => {
  let h: Harness;
  afterEach(async () => {
    if (h) await h.close();
  });
  const id = 'de.byte5.agent.test';
  const url = (): string => `${h.baseUrl}/api/v1/admin/runtime/installed/${id}/secrets`;
  const patch = (set: Record<string, string>): Promise<Response> =>
    fetch(url(), {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ set }),
    });

  it('GET shows the stored hosts, and PATCH stores the edit as a checked list the allowlist reads', async () => {
    h = await makeHarness({
      setupFields: [{ key: 'extra_hosts', type: 'host_list' }],
      initialConfig: { extra_hosts: ['a.example.com'] },
    });
    const before = (await (await fetch(url())).json()) as { config_values: Record<string, string> };
    assert.equal(before.config_values['extra_hosts'], 'a.example.com');

    const res = await patch({ extra_hosts: 'a.example.com, B.example.com\n*.c.example.com' });
    assert.equal(res.status, 200);
    const after = (await res.json()) as { config_values: Record<string, string> };
    assert.equal(after.config_values['extra_hosts'], 'a.example.com\nb.example.com\n*.c.example.com');
    assert.deepEqual(h.registry.get(id)?.config?.['extra_hosts'], [
      'a.example.com',
      'b.example.com',
      '*.c.example.com',
    ]);
    const catalog = {
      get: () => ({ plugin: { setup_fields: [{ key: 'extra_hosts', type: 'host_list' }], permissions_summary: {} } }),
    } as unknown as PluginCatalog;
    assert.deepEqual(extractAuditConfig(id, catalog, h.registry).extraHosts, [
      'a.example.com',
      'b.example.com',
      '*.c.example.com',
    ]);
  });

  it('refuses a URL in place of a hostname with invalid_host and keeps the stored list', async () => {
    h = await makeHarness({
      setupFields: [{ key: 'extra_hosts', type: 'host_list' }],
      initialConfig: { extra_hosts: ['a.example.com'] },
    });
    const res = await patch({ extra_hosts: 'a.example.com, https://b.example.com/path' });
    assert.equal(res.status, 400);
    const body = (await res.json()) as { code: string; field: string; reason: string; params?: Record<string, string> };
    assert.equal(body.code, 'runtime.setup_field_invalid');
    assert.equal(body.field, 'extra_hosts');
    assert.equal(body.reason, 'invalid_host');
    assert.deepEqual(body.params, { host: 'https://b.example.com/path' });
    assert.deepEqual(h.registry.get(id)?.config?.['extra_hosts'], ['a.example.com']);
  });

  it('an empty value clears the list', async () => {
    h = await makeHarness({
      setupFields: [{ key: 'extra_hosts', type: 'host_list' }],
      initialConfig: { extra_hosts: ['a.example.com'] },
    });
    assert.equal((await patch({ extra_hosts: '' })).status, 200);
    assert.deepEqual(h.registry.get(id)?.config?.['extra_hosts'], []);
  });
});

describe('#2727 · a refused config change leaves the vault as it was', () => {
  let h: Harness | undefined;
  afterEach(async () => {
    if (h) await h.close();
  });

  it('answers install.write_failed (503) with a neutral text; no secret is written', async () => {
    h = await makeHarness({
      setupFields: [
        { key: 'api_key', type: 'secret' },
        { key: 'base_url', type: 'url' },
      ],
      initialConfig: { base_url: 'https://a.example' },
    });
    const registry = h.registry;
    registry.updateConfig = () => Promise.reject(new ConfigChangeRefusedError('de.byte5.agent.test'));
    const res = await fetch(`${h.baseUrl}/api/v1/admin/runtime/installed/de.byte5.agent.test/secrets`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ set: { api_key: 'k1', base_url: 'https://b.example' } }),
    });
    assert.equal(res.status, 503);
    const body = (await res.json()) as { code: string; message: string };
    assert.equal(body.code, 'install.write_failed');
    assert.equal(body.message, new ConfigChangeRefusedError('x').message);
    assert.deepEqual(await h.vault.listKeys('de.byte5.agent.test'), []);
    assert.equal(registry.get('de.byte5.agent.test')?.config?.['base_url'], 'https://a.example');
  });

  it('a failed vault write restores the previous config', async () => {
    h = await makeHarness({
      setupFields: [
        { key: 'api_key', type: 'secret' },
        { key: 'base_url', type: 'url' },
      ],
      initialConfig: { base_url: 'https://a.example' },
    });
    h.vault.setMany = () => Promise.reject(new Error('vault locked'));
    const res = await fetch(`${h.baseUrl}/api/v1/admin/runtime/installed/de.byte5.agent.test/secrets`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ set: { api_key: 'k1', base_url: 'https://b.example' } }),
    });
    assert.equal(res.status, 500);
    const answer = (await res.json()) as { code: string; message: string };
    assert.equal(answer.code, 'runtime.vault_write_failed');
    // the vault write had started: a vault applies a batch before it persists it
    assert.equal(answer.message, CHANGE_FAILED_TEXT);
    assert.doesNotMatch(answer.message, /vault locked/);
    assert.equal(h.registry.get('de.byte5.agent.test')?.config?.['base_url'], 'https://a.example');
  });

  // #2734 — a delete that fails after setMany keeps the new secret: the
  // answer must not say nothing was saved.
  it('a vault delete failing after the set answers that part may be saved', async () => {
    h = await makeHarness({
      setupFields: [
        { key: 'api_key', type: 'secret' },
        { key: 'old_key', type: 'secret' },
      ],
    });
    await h.vault.setMany('de.byte5.agent.test', { old_key: 'o1' });
    h.vault.deleteKey = () => Promise.reject(new Error('internal-detail: vault file locked'));
    const res = await fetch(`${h.baseUrl}/api/v1/admin/runtime/installed/de.byte5.agent.test/secrets`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ set: { api_key: 'k1' }, delete: ['old_key'] }),
    });
    assert.equal(res.status, 500);
    const text = await res.text();
    assert.doesNotMatch(text, /internal-detail/);
    const answer = JSON.parse(text) as { code: string; message: string };
    assert.equal(answer.code, 'runtime.vault_write_failed');
    assert.equal(answer.message, CHANGE_FAILED_TEXT);
    assert.deepEqual((await h.vault.listKeys('de.byte5.agent.test')).sort(), ['api_key', 'old_key']);
  });

  // #2730 — an error after the setup write (here: reading the key names
  // back) answers its code and a text that does not claim nothing was saved.
  it('an error after the write answers runtime.vault_write_failed without claiming nothing was saved', async () => {
    h = await makeHarness({
      setupFields: [{ key: 'api_key', type: 'secret' }],
    });
    h.vault.listKeys = () => Promise.reject(new Error('internal-detail: vault index unreadable'));
    const res = await fetch(`${h.baseUrl}/api/v1/admin/runtime/installed/de.byte5.agent.test/secrets`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ set: { api_key: 'k1' } }),
    });
    assert.equal(res.status, 500);
    const text = await res.text();
    assert.doesNotMatch(text, /internal-detail/);
    const answer = JSON.parse(text) as { code: string; message: string };
    assert.equal(answer.code, 'runtime.vault_write_failed');
    // the values were written; only reading the key names back failed
    assert.equal(answer.message, CHANGE_FAILED_TEXT);
  });

  it('GET answers runtime.vault_read_failed with a neutral text', async () => {
    h = await makeHarness({ setupFields: [{ key: 'api_key', type: 'secret' }] });
    h.vault.listKeys = () => Promise.reject(new Error('internal-detail: vault index unreadable'));
    const res = await fetch(`${h.baseUrl}/api/v1/admin/runtime/installed/de.byte5.agent.test/secrets`);
    assert.equal(res.status, 500);
    const text = await res.text();
    assert.doesNotMatch(text, /internal-detail/);
    const answer = JSON.parse(text) as { code: string; message: string };
    assert.equal(answer.code, 'runtime.vault_read_failed');
    assert.equal(answer.message, READ_FAILED_TEXT);
  });

  it('a failing audit write leaves the change whole: config and secret written, no cause in the answer', async () => {
    // `recordAdminAudit` logs a failed audit write and carries on.
    h = await makeHarness({
      setupFields: [
        { key: 'api_key', type: 'secret' },
        { key: 'base_url', type: 'url' },
      ],
      initialConfig: { base_url: 'https://a.example' },
      audit: { record: () => Promise.reject(new Error('audit table unavailable')) },
    });
    const res = await fetch(`${h.baseUrl}/api/v1/admin/runtime/installed/de.byte5.agent.test/secrets`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ set: { api_key: 'k1', base_url: 'https://b.example' } }),
    });
    assert.equal(res.status, 200);
    assert.doesNotMatch(await res.text(), /audit table/);
    assert.equal(h.registry.get('de.byte5.agent.test')?.config?.['base_url'], 'https://b.example');
    assert.deepEqual(await h.vault.listKeys('de.byte5.agent.test'), ['api_key']);
  });

});
