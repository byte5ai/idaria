import { describe, it, afterEach } from 'node:test';
import { strict as assert } from 'node:assert';
import type { AuditEntryInput } from '../src/auth/adminAuditLog.js';
import express from 'express';
import type { Express } from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { createRuntimeRouter } from '../src/routes/runtime.js';
import { ConfigChangeRefusedError, InMemoryInstalledRegistry } from '../src/plugins/installedRegistry.js';
import { CHANGE_FAILED_TEXT } from '../src/routes/internalErrorAnswer.js';
import type {
  PluginCatalog,
  PluginCatalogEntry,
} from '../src/plugins/manifestLoader.js';

/**
 * #91 — PATCH /installed/:id/audit-mode. The administrator mode switch for an
 * audit/scanner plugin. The endpoint validates the mode enum, gates on the
 * manifest's `permissions.network.web_scanner` flag, and merges `audit_mode`
 * into the InstalledRegistry config.
 */

const TEST_ID = 'de.byte5.agent.scanner';

interface Harness {
  server: Server;
  baseUrl: string;
  registry: InMemoryInstalledRegistry;
  audits: AuditEntryInput[];
  close(): Promise<void>;
}

async function makeHarness(opts: {
  webScanner: boolean;
  defaultMode?: 'allowlist';
  initialConfig?: Record<string, unknown>;
}): Promise<Harness> {
  const registry = new InMemoryInstalledRegistry();
  await registry.register({
    id: TEST_ID,
    installed_version: '0.1.0',
    installed_at: new Date().toISOString(),
    status: 'active',
    config: opts.initialConfig ?? {},
  });

  const stubEntry: PluginCatalogEntry = {
    plugin: {
      id: TEST_ID,
      name: 'Scanner Agent',
      version: '0.1.0',
      permissions_summary: { network_web_scanner: opts.webScanner, network_default_audit_mode: opts.defaultMode },
    } as never,
    manifest: {},
    source_path: '<test>',
    source_kind: 'manifest-v1',
    // #794 — test fixtures are unprivileged: only the built-in package
    // store may assert 'bundled'.
    origin: 'installed',
  };
  const catalog = {
    get: (id: string): PluginCatalogEntry | undefined =>
      id === TEST_ID ? stubEntry : undefined,
  } as unknown as PluginCatalog;

  const stubReg = { names: () => [], counts: () => ({}) };
  const audits: AuditEntryInput[] = [];
  const router = createRuntimeRouter({
    installedRegistry: registry,
    audit: { record: async (entry) => { audits.push(entry); } },
    // #1453 — required dependency; this suite does not exercise the verify
    // endpoint, so it answers "this plugin declares no probe".
    verifyConnection: async () => undefined,
    serviceRegistry: stubReg as never,
    turnHookRegistry: stubReg as never,
    backgroundJobRegistry: stubReg as never,
    chatAgentWrapRegistry: { labels: () => [], count: () => 0 } as never,
    promptContributionRegistry: { labels: () => [], count: () => 0 } as never,
    catalog,
  });

  const app: Express = express();
  app.use(express.json());
  app.use('/api/v1/admin/runtime', router);

  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;
  return {
    server,
    baseUrl: `http://127.0.0.1:${String(port)}`,
    registry,
    audits,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function patchMode(
  baseUrl: string,
  id: string,
  body: unknown,
): Promise<Response> {
  return fetch(
    `${baseUrl}/api/v1/admin/runtime/installed/${encodeURIComponent(id)}/audit-mode`,
    {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    },
  );
}

describe('runtime audit-mode route — PATCH /installed/:id/audit-mode', () => {
  let h: Harness;
  afterEach(async () => {
    if (h) await h.close();
  });

  it('sets the mode for a web_scanner plugin and persists audit_mode', async () => {
    h = await makeHarness({ webScanner: true, initialConfig: { other: 'keep' } });
    const res = await patchMode(h.baseUrl, TEST_ID, { mode: 'public-web' });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { audit_mode: string };
    assert.equal(body.audit_mode, 'public-web');
    const stored = h.registry.get(TEST_ID)?.config;
    assert.equal(stored?.['audit_mode'], 'public-web');
    // unrelated config keys survive the merge
    assert.equal(stored?.['other'], 'keep');
  });

  it('audits only effective changes in both directions, starting at the manifest default', async () => {
    h = await makeHarness({
      webScanner: true, defaultMode: 'allowlist',
      initialConfig: { audit_mode: 'private-value', other: 'private-value' },
    });
    for (const mode of ['allowlist', 'public-web', 'public-web', 'single-host']) {
      assert.equal((await patchMode(h.baseUrl, TEST_ID, { mode })).status, 200);
    }
    assert.deepEqual(h.audits.map(({ action, target, before, after }) => ({ action, target, before, after })), [
      ['allowlist', 'public-web'], ['public-web', 'single-host'],
    ].map(([from, to]) => ({
      action: 'plugin.config_change', target: 'plugin:' + TEST_ID,
      before: { settings: { audit_mode: from } }, after: { settings: { audit_mode: to }, fieldsChanged: 1 },
    })));
    assert.doesNotMatch(JSON.stringify(h.audits), /private-value/);
  });

  it('rejects an invalid mode with 400', async () => {
    h = await makeHarness({ webScanner: true });
    const res = await patchMode(h.baseUrl, TEST_ID, { mode: 'wide-open' });
    assert.equal(res.status, 400);
    const body = (await res.json()) as { code: string };
    assert.equal(body.code, 'runtime.invalid_audit_mode');
    assert.deepEqual(h.audits, []);
  });

  it('rejects a plugin that does not declare web_scanner with 400', async () => {
    h = await makeHarness({ webScanner: false });
    const res = await patchMode(h.baseUrl, TEST_ID, { mode: 'public-web' });
    assert.equal(res.status, 400);
    const body = (await res.json()) as { code: string };
    assert.equal(body.code, 'runtime.not_web_scanner');
  });

  it('returns 404 for an uninstalled plugin', async () => {
    h = await makeHarness({ webScanner: true });
    const res = await patchMode(h.baseUrl, 'de.byte5.agent.absent', {
      mode: 'allowlist',
    });
    assert.equal(res.status, 404);
  });
});

describe('#2727 · a refused config change answers a neutral code', () => {
  let h: Harness;
  afterEach(async () => {
    if (h) await h.close();
  });

  for (const [route, body] of [
    ['audit-mode', { mode: 'public-web' }],
    ['config', { other: 'next' }],
  ] as const) {
    it(`PATCH /installed/:id/${route} answers install.write_failed (503) without the cause`, async () => {
      h = await makeHarness({ webScanner: true, initialConfig: { other: 'keep' } });
      h.registry.updateConfig = () => Promise.reject(new ConfigChangeRefusedError(TEST_ID));
      const res = await fetch(`${h.baseUrl}/api/v1/admin/runtime/installed/${encodeURIComponent(TEST_ID)}/${route}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 503);
      const answer = (await res.json()) as { code: string; message: string };
      assert.equal(answer.code, 'install.write_failed');
      assert.equal(answer.message, new ConfigChangeRefusedError(TEST_ID).message);
      assert.equal(h.registry.get(TEST_ID)?.config?.['other'], 'keep');
    });
  }
});

// #2730 — an error the route did not expect answers its code and a fixed text;
// the cause goes to the server log only.
describe('#2730 · an unexpected write error answers a neutral text', () => {
  let h: Harness;
  afterEach(async () => {
    if (h) await h.close();
  });

  for (const [route, body] of [
    ['audit-mode', { mode: 'public-web' }],
    ['config', { other: 'next' }],
  ] as const) {
    it(`PATCH /installed/:id/${route} answers runtime.update_failed without the cause`, async () => {
      h = await makeHarness({ webScanner: true, initialConfig: { other: 'keep' } });
      h.registry.updateConfig = () => Promise.reject(new Error('internal-detail: relation "installed_plugins" is locked'));
      const res = await fetch(`${h.baseUrl}/api/v1/admin/runtime/installed/${encodeURIComponent(TEST_ID)}/${route}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 500);
      assert.deepEqual(h.audits, []);
      const text = await res.text();
      assert.doesNotMatch(text, /internal-detail/);
      const answer = JSON.parse(text) as { code: string; message: string };
      assert.equal(answer.code, 'runtime.update_failed');
      assert.equal(answer.message, CHANGE_FAILED_TEXT);
    });
  }
});
