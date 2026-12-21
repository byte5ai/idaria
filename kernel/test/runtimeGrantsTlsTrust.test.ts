import { strict as assert } from 'node:assert';
import { after, before, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

import express from 'express';
import type { Express, NextFunction, Request, Response } from 'express';

import type { AuditEntryInput } from '../src/auth/adminAuditLog.js';
import { MAX_TLS_TRUST_ENTRIES, holdTlsTrust, readStoredTlsTrust, tlsTrustInEffect } from '../src/platform/pluginTlsTrust.js';
import type { CreatePluginContextOptions } from '../src/platform/pluginContext.js';
import { ServiceRegistry } from '../src/platform/serviceRegistry.js';
import { InMemoryInstalledRegistry } from '../src/plugins/installedRegistry.js';
import { adaptManifestV1 } from '../src/plugins/manifestLoader.js';
import type { PluginCatalog, PluginCatalogEntry } from '../src/plugins/manifestLoader.js';
import { readGrantSnapshot, type GrantsView } from '../src/routes/runtimeGrants.js';
import { createRuntimeRouter } from '../src/routes/runtime.js';
import { restoreTlsTrust } from '../src/routes/runtimeGrantsTlsTrust.js';
import {
  createTestCa,
  skipWithoutOpenssl,
  startHttpsServer,
  type TestCa,
  type TestHttpsServer,
} from './_helpers/tlsFixtures.js';
import { createPluginContext } from './_helpers/kernelBuiltFactories.js';
import { signIn } from './_helpers/requestIdentity.js';
import { inMemoryTransaction } from './_helpers/inMemoryTransaction.js';

/**
 * ADR-0395 — the administrator sets TLS trust for one host of one plugin through
 * the grants route. These tests walk that loop: what the route accepts, where
 * the entry is kept, what is recorded, and that the plugin's `ctx.http` then
 * reaches the host while `ctx.config` never sees the entry.
 */

type FetchResponse = Awaited<ReturnType<typeof fetch>>;

const PLUGIN = '@test/tls-trust';
const ADMIN = 'admin@example.com';
const ADMIN_UID = '5e4d3c2b-1a09-48f7-a6e5-d4c3b2a19087';

function catalogOf(network: Record<string, unknown>): PluginCatalog {
  const manifest = {
    schema_version: '1',
    identity: { id: PLUGIN, kind: 'integration', domain: 'test', name: 'TLS Trust Fixture', version: '1.0.0' },
    permissions: { network },
    setup: { fields: [{ key: 'base_url', type: 'url', label: 'Base URL' }] },
  };
  const plugin = adaptManifestV1(manifest);
  assert.ok(plugin);
  const entry = {
    plugin,
    manifest,
    source_path: `/abs/${PLUGIN}/manifest.yaml`,
    source_kind: 'manifest-v1',
    origin: 'installed',
  } as unknown as PluginCatalogEntry;
  return {
    get: (id: string): PluginCatalogEntry | undefined => (id === PLUGIN ? entry : undefined),
    list: () => [entry],
  } as unknown as PluginCatalog;
}

interface Harness {
  baseUrl: string;
  registry: InMemoryInstalledRegistry;
  catalog: PluginCatalog;
  auditRows: AuditEntryInput[];
  logLines: string[];
  reactivations: number;
  /** Hosts whose trust the last activation built the HTTP client with. */
  liveTrust: string[];
  /** With `liveAccessor`: the plugin context the last activation built, whose
   *  `http` holds the trust it read then. */
  liveContext?: ReturnType<typeof createPluginContext>;
  /** #1860 — set to make the re-activation wait for the next restart. */
  restartPending: boolean;
  close(): Promise<void>;
}

async function makeHarness(opts: {
  network?: Record<string, unknown>;
  config?: Record<string, unknown>;
  /** ADR 0482 — the audit write rejects, so the consent step rolls back. */
  failAudit?: boolean;
  /** Runs inside the consent step, before the audit write is answered. */
  duringAudit?: (h: Harness) => Promise<void>;
  /** Every activation builds a real plugin context (`liveContext`). */
  liveAccessor?: boolean;
} = {}): Promise<Harness> {
  const registry = new InMemoryInstalledRegistry();
  await registry.register({
    id: PLUGIN,
    installed_version: '1.0.0',
    installed_at: new Date().toISOString(),
    status: 'active',
    config: opts.config ?? {},
  });
  const catalog = catalogOf(opts.network ?? { outbound: ['erp.internal.example', 'localhost'] });
  const harness: Partial<Harness> = { reactivations: 0, liveTrust: [], auditRows: [], logLines: [], restartPending: false };

  const app: Express = express();
  app.use(express.json({ limit: '1mb' }));
  app.use((req: Request, _res: Response, next: NextFunction) => {
    signIn(req, { email: ADMIN, uid: ADMIN_UID });
    next();
  });
  const stub = { names: () => [], counts: () => ({}) };
  app.use(
    '/api/v1/admin/runtime',
    createRuntimeRouter({
      installedRegistry: registry,
      sqlGrantStore: {
        get: async () => undefined,
        listAll: async () => [],
        grant: async () => {},
        revoke: async () => false,
      },
      verifyConnection: async () => undefined,
      serviceRegistry: stub as never,
      turnHookRegistry: stub as never,
      backgroundJobRegistry: stub as never,
      chatAgentWrapRegistry: { labels: () => [], count: () => 0 } as never,
      promptContributionRegistry: { labels: () => [], count: () => 0 } as never,
      catalog,
      reactivate: async () => {
        harness.reactivations = (harness.reactivations ?? 0) + 1;
        // What an activation does: it reads the trust in effect once and
        // keeps it for the HTTP client of the running plugin.
        harness.liveTrust = tlsTrustInEffect(registry, PLUGIN).map((t) => t.host);
        if (opts.liveAccessor) harness.liveContext = contextFor(harness as Harness);
      },
      restartPending: () => harness.restartPending === true,
      audit: {
        record: async (entry: AuditEntryInput) => {
          await opts.duringAudit?.(harness as Harness);
          if (opts.failAudit) throw new Error('admin_audit is unwritable');
          harness.auditRows?.push(entry);
        },
      },
      transaction: inMemoryTransaction(),
      // `log` is read by the grants routes; RuntimeDeps does not name it.
      ...{ log: (m: string) => harness.logLines?.push(m) },
    }),
  );
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  Object.assign(harness, {
    baseUrl: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    registry,
    catalog,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  });
  return harness as Harness;
}

function grantsUrl(h: Harness): string {
  return `${h.baseUrl}/api/v1/admin/runtime/installed/${encodeURIComponent(PLUGIN)}/grants`;
}

function putGrants(h: Harness, body: unknown): Promise<FetchResponse> {
  return fetch(grantsUrl(h), {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function getGrants(h: Harness): Promise<GrantsView> {
  return (await (await fetch(grantsUrl(h))).json()) as GrantsView;
}

function contextFor(h: Harness, logs: string[] = []): ReturnType<typeof createPluginContext> {
  return createPluginContext({
    agentId: PLUGIN,
    vault: { get: async () => undefined, listKeys: async () => [] } as unknown as CreatePluginContextOptions['vault'],
    registry: h.registry,
    catalog: h.catalog,
    serviceRegistry: new ServiceRegistry(),
    nativeToolRegistry: {
      register: () => () => {},
      registerHandler: () => () => {},
    } as unknown as CreatePluginContextOptions['nativeToolRegistry'],
    routeRegistry: {
      register: () => () => {},
      list: () => [],
      disposeBySource: () => 0,
    } as unknown as CreatePluginContextOptions['routeRegistry'],
    jobScheduler: {
      register: () => () => {},
      stopForPlugin: () => {},
    } as unknown as CreatePluginContextOptions['jobScheduler'],
    notificationRouter: {
      dispatch: () => {},
      registerChannel: () => () => {},
    } as unknown as CreatePluginContextOptions['notificationRouter'],
    uiRouteCatalog: {
      register: () => () => {},
      registerNav: () => () => {},
    } as unknown as CreatePluginContextOptions['uiRouteCatalog'],
    logger: (...args: unknown[]) => logs.push(args.map(String).join(' ')),
  } satisfies CreatePluginContextOptions);
}

describe('grants route — TLS trust', { skip: skipWithoutOpenssl() }, () => {
  let ca: TestCa;
  let secondCa: TestCa;
  let server: TestHttpsServer;

  before(async () => {
    ca = createTestCa();
    secondCa = createTestCa('idaria test second CA');
    server = await startHttpsServer(ca.issue(['localhost']));
  });
  after(async () => {
    await server.close();
    ca.dispose();
    secondCa.dispose();
  });

  it('shows the hosts the plugin names and no trust on a fresh install', async () => {
    const h = await makeHarness();
    try {
      const view = await getGrants(h);
      assert.deepEqual(view.declared.network_hosts, ['erp.internal.example', 'localhost']);
      assert.deepEqual(view.granted.tls_trust, []);
    } finally {
      await h.close();
    }
  });

  it('stores trust for a named host outside the plugin config, re-activates and records it', async () => {
    const h = await makeHarness();
    try {
      const res = await putGrants(h, { tls_trust: [{ host: 'ERP.internal.example', ca_pem: ca.caPem }] });
      assert.equal(res.status, 200);
      const view = (await res.json()) as GrantsView;
      assert.equal(view.granted.tls_trust.length, 1);
      const trust = view.granted.tls_trust[0]!;
      assert.equal(trust.host, 'erp.internal.example');
      assert.equal(trust.applies, true);
      assert.equal(trust.granted_by, ADMIN);
      assert.equal(trust.certificates[0]!.subject, 'CN=idaria test private CA');
      assert.ok(trust.ca_pem.startsWith('-----BEGIN CERTIFICATE-----'));

      const entry = h.registry.get(PLUGIN)!;
      assert.equal(entry.http_tls_trust?.length, 1);
      assert.deepEqual(entry.config, {}, 'nothing may land in the plugin-readable config');
      assert.equal(h.reactivations, 1);

      assert.equal(h.auditRows.length, 1);
      const row = h.auditRows[0]!;
      assert.equal(row.action, 'plugin.grants_change');
      assert.equal(row.target, `plugin:${PLUGIN}`);
      assert.deepEqual(row.before, { public_paths: [], sql: null });
      assert.deepEqual(row.after, {
        public_paths: [],
        sql: null,
        tls_trust: [{ host: 'erp.internal.example', fingerprints: [trust.certificates[0]!.fingerprint_sha256] }],
      });
      assert.ok(h.logLines.some((l) => l.includes('set TLS trust for ["erp.internal.example"]')));
      assert.equal(JSON.stringify(h.auditRows).includes('BEGIN CERTIFICATE'), false);
    } finally {
      await h.close();
    }
  });

  it('ADR 0482 — a failing audit write answers 500 and takes the trust it wrote back out of the registry', async () => {
    const h = await makeHarness({ failAudit: true });
    try {
      const res = await putGrants(h, { tls_trust: [{ host: 'erp.internal.example', ca_pem: ca.caPem }] });
      assert.equal(res.status, 500);
      assert.equal(h.registry.get(PLUGIN)!.http_tls_trust, undefined, 'no trust without its audit row');
      assert.equal(h.reactivations, 0, 'the running plugin never had the trust, so it is left alone');
    } finally {
      await h.close();
    }
  });

  it('an activation during an open consent change does not get the uncommitted trust', async () => {
    const h = await makeHarness({
      network: { outbound: ['erp.internal.example'], web_scanner: true },
      failAudit: true,
      // An audit-mode change lands between the trust write and the audit
      // write that fails.
      duringAudit: async (running) => {
        assert.equal(readStoredTlsTrust(running.registry.get(PLUGIN)).length, 1, 'the registry holds the pending trust');
        const res = await fetch(`${running.baseUrl}/api/v1/admin/runtime/installed/${encodeURIComponent(PLUGIN)}/audit-mode`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ mode: 'allowlist' }),
        });
        assert.equal(res.status, 200);
        assert.equal(running.reactivations, 1);
        assert.deepEqual(running.liveTrust, [], 'the activation in between did not see the pending trust');
      },
    });
    try {
      const res = await putGrants(h, { tls_trust: [{ host: 'erp.internal.example', ca_pem: ca.caPem }] });
      assert.equal(res.status, 500);
      assert.equal(h.registry.get(PLUGIN)!.http_tls_trust, undefined);
      assert.deepEqual(h.liveTrust, []);
      assert.equal(h.registry.get(PLUGIN)!.config['audit_mode'], 'allowlist', 'the mode change itself stands');
    } finally {
      await h.close();
    }
  });

  it('an HTTP client built during an open consent change trusts only the CA on record', async () => {
    const otherServer = await startHttpsServer(secondCa.issue(['localhost']));
    const underPendingCa = `https://localhost:${String(server.port)}/`;
    const underRecordedCa = `https://localhost:${String(otherServer.port)}/`;
    const opts: Parameters<typeof makeHarness>[0] = {
      network: { outbound: ['localhost'], web_scanner: true },
      liveAccessor: true,
    };
    const h = await makeHarness(opts);
    try {
      assert.equal((await putGrants(h, { tls_trust: [{ host: 'localhost', ca_pem: secondCa.caPem }] })).status, 200);
      assert.equal((await h.liveContext!.http!.fetch(underRecordedCa)).status, 200);

      // An audit-mode change lands between the trust write and the audit
      // write: the client it builds must not hold the pending CA.
      let windows = 0;
      opts.duringAudit = async (running) => {
        windows += 1;
        const res = await fetch(`${running.baseUrl}/api/v1/admin/runtime/installed/${encodeURIComponent(PLUGIN)}/audit-mode`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ mode: 'allowlist' }),
        });
        assert.equal(res.status, 200);
        const between = running.liveContext!.http!;
        await assert.rejects(() => between.fetch(underPendingCa), 'the pending CA is not trusted before its consent committed');
        assert.equal((await between.fetch(underRecordedCa)).status, 200, 'the CA on record still is');
      };

      opts.failAudit = true;
      assert.equal((await putGrants(h, { tls_trust: [{ host: 'localhost', ca_pem: ca.caPem }] })).status, 500);
      const afterFailure = h.liveContext!.http!;
      await assert.rejects(() => afterFailure.fetch(underPendingCa), 'the refused CA is not trusted');
      assert.equal((await afterFailure.fetch(underRecordedCa)).status, 200);

      opts.failAudit = false;
      assert.equal((await putGrants(h, { tls_trust: [{ host: 'localhost', ca_pem: ca.caPem }] })).status, 200);
      assert.equal(windows, 2, 'both changes had an activation inside their window');
      const committed = h.liveContext!.http!;
      assert.equal((await committed.fetch(underPendingCa)).status, 200, 'the committed CA is trusted after the re-activation');
      await assert.rejects(() => committed.fetch(underRecordedCa), 'the replaced CA is not');
    } finally {
      await h.close();
      await otherServer.close();
    }
  });

  it('held trust is the registry\'s own, ends with its release, and does not pass to a plugin installed again', async () => {
    const h = await makeHarness();
    try {
      const first = h.registry.get(PLUGIN)!;
      const entry = { host: 'erp.internal.example', ca_pem: ca.caPem, granted_by: ADMIN, granted_at: first.installed_at };
      const release = holdTlsTrust(h.registry, PLUGIN);
      await h.registry.register({ ...first, http_tls_trust: [entry] });
      assert.deepEqual(tlsTrustInEffect(h.registry, PLUGIN), []);
      release();
      assert.deepEqual(tlsTrustInEffect(h.registry, PLUGIN).map((t) => t.host), ['erp.internal.example']);

      holdTlsTrust(h.registry, PLUGIN);
      const { http_tls_trust: _earlier, ...rest } = first;
      await h.registry.register({ ...rest, installed_at: '2031-01-01T00:00:00.000Z' });
      assert.deepEqual(tlsTrustInEffect(h.registry, PLUGIN), [], 'another installation reads its own entry');
    } finally {
      await h.close();
    }
  });

  it('takes the trust back out when the registry file cannot be written', async () => {
    const h = await makeHarness();
    try {
      const register = h.registry.register.bind(h.registry);
      let failing = true;
      // As the file registry does: the entry is in memory before the persist that fails.
      h.registry.register = async (entry) => {
        await register(entry);
        if (failing) {
          failing = false;
          throw new Error('registry file not writable');
        }
      };
      const res = await putGrants(h, { tls_trust: [{ host: 'erp.internal.example', ca_pem: ca.caPem }] });
      assert.equal(res.status, 500);
      assert.equal(h.registry.get(PLUGIN)!.http_tls_trust, undefined, 'no trust without its audit row');
    } finally {
      await h.close();
    }
  });

  it('a failed change does not put its earlier trust onto a plugin that was installed again meanwhile', async () => {
    const h = await makeHarness();
    try {
      const first = h.registry.get(PLUGIN)!;
      const earlierTrust = [{ host: 'erp.internal.example', ca_pem: ca.caPem, granted_by: 'a@example.org', granted_at: first.installed_at }];
      const { http_tls_trust: _none, ...rest } = first;
      await h.registry.register({ ...rest, installed_at: '2031-01-01T00:00:00.000Z' });
      await restoreTlsTrust({ installedRegistry: h.registry }, PLUGIN, { ...first, http_tls_trust: earlierTrust });
      assert.equal(h.registry.get(PLUGIN)!.http_tls_trust, undefined);
    } finally {
      await h.close();
    }
  });

  it('refuses a host the plugin does not name', async () => {
    const h = await makeHarness();
    try {
      const res = await putGrants(h, { tls_trust: [{ host: 'other.internal.example', ca_pem: ca.caPem }] });
      assert.equal(res.status, 400);
      assert.equal(((await res.json()) as { code: string }).code, 'runtime.tls_trust_host_not_allowed');
      assert.equal(h.registry.get(PLUGIN)!.http_tls_trust, undefined);
      assert.equal(h.reactivations, 0);
      assert.equal(h.auditRows.length, 0);
    } finally {
      await h.close();
    }
  });

  it('refuses a wildcard, a URL, a repeated host, too many hosts and a malformed body', async () => {
    const h = await makeHarness({ network: { outbound: ['*.internal.example', 'localhost'] } });
    try {
      const cases: unknown[] = [
        { tls_trust: [{ host: '*.internal.example', ca_pem: ca.caPem }] },
        { tls_trust: [{ host: 'https://localhost', ca_pem: ca.caPem }] },
        { tls_trust: [{ host: 'localhost:8443', ca_pem: ca.caPem }] },
        { tls_trust: [{ host: 'localhost', ca_pem: ca.caPem }, { host: 'LOCALHOST', ca_pem: ca.caPem }] },
        { tls_trust: Array.from({ length: MAX_TLS_TRUST_ENTRIES + 1 }, (_, i) => ({ host: `h${String(i)}.internal.example`, ca_pem: ca.caPem })) },
        { tls_trust: { host: 'localhost', ca_pem: ca.caPem } },
        { tls_trust: ['localhost'] },
        { tls_trust: [{ host: 'localhost' }] },
        { tls_trust: [{ host: 'localhost', ca_pem: 'not a certificate' }] },
      ];
      for (const body of cases) {
        const res = await putGrants(h, body);
        assert.equal(res.status, 400, JSON.stringify(body).slice(0, 80));
        assert.equal(((await res.json()) as { code: string }).code, 'runtime.invalid_tls_trust');
      }
      assert.equal(h.registry.get(PLUGIN)!.http_tls_trust, undefined);
      // A wildcard in the manifest names its sub-hosts; trust is still per exact host.
      const ok = await putGrants(h, { tls_trust: [{ host: 'erp.internal.example', ca_pem: ca.caPem }] });
      assert.equal(ok.status, 200);
    } finally {
      await h.close();
    }
  });

  it('refuses a private key and neither stores nor repeats it', async () => {
    const h = await makeHarness();
    try {
      const res = await putGrants(h, { tls_trust: [{ host: 'localhost', ca_pem: ca.caPem + ca.someKeyPem }] });
      assert.equal(res.status, 400);
      const text = await res.text();
      assert.match(text, /runtime\.invalid_tls_trust/);
      assert.equal(text.includes(ca.someKeyPem.split('\n')[1]!), false);
      assert.equal(h.registry.get(PLUGIN)!.http_tls_trust, undefined);
    } finally {
      await h.close();
    }
  });

  it('accepts a host the administrator configured through $config', async () => {
    const h = await makeHarness({
      network: { outbound: ['$config.base_url'] },
      config: { base_url: 'https://odoo.internal.example:8069/web' },
    });
    try {
      assert.deepEqual((await getGrants(h)).declared.network_hosts, ['odoo.internal.example']);
      const res = await putGrants(h, { tls_trust: [{ host: 'odoo.internal.example', ca_pem: ca.caPem }] });
      assert.equal(res.status, 200);
    } finally {
      await h.close();
    }
  });

  it('keeps who set an unchanged entry, stamps a changed one, and removes what is left out', async () => {
    const h = await makeHarness();
    try {
      await putGrants(h, { tls_trust: [{ host: 'localhost', ca_pem: ca.caPem }] });
      const first = h.registry.get(PLUGIN)!.http_tls_trust![0]!;
      // An earlier administrator set it; the next request repeats it unchanged.
      await h.registry.register({
        ...h.registry.get(PLUGIN)!,
        http_tls_trust: [{ ...first, granted_by: 'earlier@example.com', granted_at: '2026-01-01T00:00:00.000Z' }],
      });
      const stored = (await getGrants(h)).granted.tls_trust[0]!;
      const res = await putGrants(h, {
        tls_trust: [
          { host: 'localhost', ca_pem: stored.ca_pem },
          { host: 'erp.internal.example', ca_pem: secondCa.caPem },
        ],
      });
      assert.equal(res.status, 200);
      const view = (await res.json()) as GrantsView;
      const byHost = new Map(view.granted.tls_trust.map((t) => [t.host, t]));
      assert.equal(byHost.get('localhost')!.granted_by, 'earlier@example.com');
      assert.equal(byHost.get('erp.internal.example')!.granted_by, ADMIN);

      // A changed certificate is a new decision.
      await putGrants(h, { tls_trust: [{ host: 'localhost', ca_pem: secondCa.caPem }] });
      const after = h.registry.get(PLUGIN)!.http_tls_trust!;
      assert.deepEqual(after.map((e) => e.host), ['localhost']);
      assert.equal(after[0]!.granted_by, ADMIN);
      assert.ok(h.logLines.some((l) => l.includes('removed TLS trust for ["erp.internal.example"]')));

      // The empty set removes the field altogether.
      const cleared = await putGrants(h, { tls_trust: [] });
      assert.equal(cleared.status, 200);
      assert.equal(Object.hasOwn(h.registry.get(PLUGIN)!, 'http_tls_trust'), false);
      assert.deepEqual(h.auditRows.at(-1)!.after, { public_paths: [], sql: null });
    } finally {
      await h.close();
    }
  });

  it('leaves the trust alone when a request speaks only to another grant', async () => {
    const h = await makeHarness();
    try {
      await putGrants(h, { tls_trust: [{ host: 'localhost', ca_pem: ca.caPem }] });
      const res = await putGrants(h, { sql: false });
      assert.equal(res.status, 200);
      assert.equal(h.registry.get(PLUGIN)!.http_tls_trust?.length, 1);
    } finally {
      await h.close();
    }
  });

  it('shows trust for a host the plugin no longer names as not applied, and lets it be removed', async () => {
    const h = await makeHarness({
      network: { outbound: ['$config.base_url'] },
      config: { base_url: 'https://old.internal.example' },
    });
    try {
      await putGrants(h, { tls_trust: [{ host: 'old.internal.example', ca_pem: ca.caPem }] });
      await h.registry.updateConfig(PLUGIN, { base_url: 'https://new.internal.example' });

      const view = await getGrants(h);
      assert.deepEqual(view.declared.network_hosts, ['new.internal.example']);
      assert.equal(view.granted.tls_trust[0]!.applies, false);

      const logs: string[] = [];
      contextFor(h, logs);
      assert.ok(logs.some((l) => l.includes('[security-audit]') && l.includes('not applied for old.internal.example')));

      // Sending the set back unchanged would renew trust for a host that is
      // not named any more: refused. Removing it is always possible.
      const again = await putGrants(h, { tls_trust: [{ host: 'old.internal.example', ca_pem: ca.caPem }] });
      assert.equal(again.status, 400);
      assert.equal((await putGrants(h, { tls_trust: [] })).status, 200);
    } finally {
      await h.close();
    }
  });

  it("makes the plugin's ctx.http reach the host, and ctx.config never sees the entry", async () => {
    const h = await makeHarness();
    try {
      const url = `https://localhost:${String(server.port)}/`;
      await assert.rejects(() => contextFor(h).http!.fetch(url), 'no trust yet: the handshake must fail');

      assert.equal((await putGrants(h, { tls_trust: [{ host: 'localhost', ca_pem: ca.caPem }] })).status, 200);
      const logs: string[] = [];
      const ctx = contextFor(h, logs);
      const res = await ctx.http!.fetch(url);
      assert.equal(res.status, 200);
      assert.ok(logs.some((l) => l.includes('[security-audit]') && l.includes('localhost')));

      assert.equal(ctx.config.get('http_tls_trust'), undefined);
      assert.equal(ctx.config.get('tls_trust'), undefined);
    } finally {
      await h.close();
    }
  });

  it('says when the running plugin still has the trust that was removed', async () => {
    const h = await makeHarness();
    try {
      const set = (await (await putGrants(h, { tls_trust: [{ host: 'localhost', ca_pem: ca.caPem }] })).json()) as GrantsView;
      assert.equal(Object.hasOwn(set, 'restart_pending'), false);
      // Another plugin wraps this one's service: it cannot be restarted in place.
      h.restartPending = true;
      const removed = (await (await putGrants(h, { tls_trust: [] })).json()) as GrantsView;
      assert.deepEqual(removed.granted.tls_trust, []);
      assert.equal(removed.restart_pending, true);
    } finally {
      await h.close();
    }
  });

  it('lists the trust that leaves with the plugin in the uninstall snapshot', async () => {
    const h = await makeHarness();
    try {
      await putGrants(h, { tls_trust: [{ host: 'localhost', ca_pem: ca.caPem }] });
      const snapshot = await readGrantSnapshot({ installedRegistry: h.registry }, PLUGIN);
      assert.equal(snapshot.tls_trust?.[0]?.host, 'localhost');
      assert.deepEqual(await readGrantSnapshot({}, PLUGIN), { public_paths: [], sql: null });
    } finally {
      await h.close();
    }
  });
});
