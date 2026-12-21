import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import type { Plugin } from '../src/api/admin-v1.js';
import {
  blockActivation,
  type InstalledAgent,
  type InstalledRegistry,
} from '../src/plugins/installedRegistry.js';
import {
  extractSetupSchema,
  InstallError,
  InstallService,
  purgePluginAgentBindings,
} from '../src/plugins/installService.js';
import type { AgentPluginBindingStore } from '../src/plugins/installService.js';
import type {
  PluginCatalog,
  PluginCatalogEntry,
} from '../src/plugins/manifestLoader.js';
import type { SecretVault } from '../src/secrets/vault.js';
import { InMemoryAccessScopeGrantStore } from '../src/accessScopes/accessScopeGrantStore.js';
import { inMemoryTransaction } from './_helpers/inMemoryTransaction.js';
import { signIn } from './_helpers/requestIdentity.js';
import { createInstallRouter } from '../src/routes/install.js';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { AuditEntryInput } from '../src/auth/adminAuditLog.js';

/**
 * S+8.5 Sub-Commit 1 — install-time capability gate.
 *
 * The interesting surface is `InstallService.create()`'s requires-check:
 * given a target plugin whose `requires:` chain isn't fully covered by
 * active installed providers, the service must throw a 409
 * `install.missing_capability` with `details.available_providers` (a
 * topo-ordered chain that the wizard can render directly).
 *
 * Pre-S+8.5 the check did not exist — boot-time `resolveCapabilities`
 * threw at activation. We now block at install-time, in addition to the
 * runtime soft-fail.
 */

type Partial_Plugin = Pick<
  Plugin,
  'id' | 'provides' | 'requires' | 'depends_on'
> & {
  kind?: Plugin['kind'];
  name?: string;
};

function makePlugin(p: Partial_Plugin): Plugin {
  return {
    id: p.id,
    kind: p.kind ?? 'tool',
    multi_instance: false,
    privacy_class: 'default',
    name: p.name ?? p.id,
    version: '0.1.0',
    latest_version: '0.1.0',
    description: '',
    authors: [],
    license: 'proprietary',
    icon_url: null,
    categories: [],
    domain: 'test',
    compat_core: '>=2.0 <3.0',
    signed: false,
    signed_by: null,
    setup_fields: [],
    permissions_summary: {
      memory_reads: [],
      memory_writes: [],
      graph_reads: [],
      graph_writes: [],
      network_outbound: [],
    },
    integrations_summary: [],
    install_state: 'available',
    depends_on: p.depends_on,
    jobs: [],
    provides: p.provides,
    requires: p.requires,
  };
}

function makeCatalog(plugins: Partial_Plugin[]): PluginCatalog {
  const map = new Map<
    string,
    {
      plugin: Plugin;
      manifest: unknown;
      source_path: string;
      source_kind: 'manifest-v1';
      origin: 'installed';
    }
  >();
  for (const p of plugins) {
    map.set(p.id, {
      plugin: makePlugin(p),
      manifest: {},
      source_path: `<test>/${p.id}.manifest.yaml`,
      source_kind: 'manifest-v1',
      // #794 — test fixtures are unprivileged: only the built-in package
      // store may assert 'bundled'.
      origin: 'installed',
    });
  }
  return {
    get: (id: string) => map.get(id),
    retiredKindOf: () => undefined,
    list: () => Array.from(map.values()),
  } as unknown as PluginCatalog;
}

function makeRegistry(active: InstalledAgent[] = []): InstalledRegistry {
  const map = new Map<string, InstalledAgent>();
  for (const a of active) map.set(a.id, a);
  return {
    list: () => Array.from(map.values()),
    get: (id) => map.get(id),
    has: (id) => map.has(id),
    register: async (entry) => {
      map.set(entry.id, entry);
    },
    remove: async (id) => {
      map.delete(id);
    },
    markActivationBlocked: async (id: string, error: string) => {
      const current = map.get(id);
      if (current) {
        map.set(id, blockActivation(current, error, new Date().toISOString()));
      }
    },
    markActivationFailed: async () => {
      /* no-op */
    },
    markActivationSucceeded: async () => {
      /* no-op */
    },
    clearActivationError: async () => {
      /* no-op */
    },
    updateConfig: async () => {
      /* no-op */
    },
    updateVersion: async () => {
      /* no-op */
    },
  };
}

function makeActive(id: string): InstalledAgent {
  return {
    id,
    installed_version: '0.1.0',
    installed_at: '2026-04-29T00:00:00Z',
    status: 'active',
    config: {},
  };
}

const noopVault: SecretVault = {
  setMany: async () => {
    /* no-op */
  },
  getMany: async () => ({}),
  purge: async () => {
    /* no-op */
  },
  list: async () => [],
} as unknown as SecretVault;

describe('InstallService — pending jobs for the same package', () => {
  function fixture() {
    const catalog = makeCatalog([{ id: 'fleet', provides: [], requires: [], depends_on: [] }]);
    const entry = catalog.get('fleet')!;
    entry.manifest = { setup: { fields: [{ key: 'token', type: 'secret' }] } };
    const registry = makeRegistry();
    const writes: string[] = [];
    const service = new InstallService({
      catalog, registry,
      vault: { ...noopVault, setMany: async () => { writes.push('vault'); } },
      tearDownPluginSandbox: async () => { writes.push('sandbox'); },
      onInstalled: async () => { writes.push('activate'); },
    });
    return { service, registry, catalog, writes };
  }

  for (const parallel of [false, true]) {
    it(`rejects a second ${parallel ? 'concurrent' : 'stale'} submission before cleanup`, async () => {
      const { service, writes } = fixture();
      const first = service.create('fleet');
      const second = service.create('fleet');
      const installing = service.configure(first.id, { token: 'first' });
      if (!parallel) await installing;
      await assert.rejects(service.configure(second.id, { token: 'second' }),
        { code: 'install.already_installed', status: 409 });
      assert.equal((await installing).state, 'active');
      assert.equal(second.state, 'failed');
      assert.equal(second.error?.code, 'install.already_installed');
      assert.deepEqual(writes, ['sandbox', 'vault', 'activate']);
    });
  }

  it('allows another job after a failed write', async (t) => {
    const { service, registry } = fixture();
    const first = service.create('fleet');
    const second = service.create('fleet');
    t.mock.method(registry, 'register', async () => {
      throw new Error('registry unavailable');
    }, { times: 1 });
    await service.configure(first.id, { token: 'first' });
    assert.equal(first.error?.code, 'install.write_failed');
    assert.equal((await service.configure(second.id, { token: 'second' })).state, 'active');
  });

  it('refuses a removed package without writing anything', async (t) => {
    const { service, catalog, registry, writes } = fixture();
    const job = service.create('fleet');
    const removal = service.withPackageLock('fleet', async () => {
      await new Promise<void>((resolve) => setImmediate(resolve));
      t.mock.method(catalog, 'get', () => undefined);
    });
    const submission = service.configure(job.id, { token: 'old' });
    await removal;
    await assert.rejects(submission,
      { code: 'store.plugin_not_found', status: 404 });
    assert.equal(job.state, 'failed');
    assert.equal(job.error?.code, 'store.plugin_not_found');
    assert.equal(registry.has('fleet'), false);
    assert.deepEqual(writes, []);
  });
});

describe('InstallService — agent-plugin binding cleanup (OM-95)', () => {
  it('uninstall deletes every binding for the plugin and preserves other plugins', async (t) => {
    const registry = makeRegistry([makeActive('removed'), makeActive('kept')]);
    let bindings = [
      { agentId: 'one', pluginId: 'removed', enabled: true },
      { agentId: 'two', pluginId: 'removed', enabled: false },
      { agentId: 'one', pluginId: 'kept', enabled: true },
    ];
    const calls: string[] = [];
    const teardownObservations: Array<{
      pluginId: string;
      reason: string;
      bindingCount: number;
    }> = [];
    const store: AgentPluginBindingStore = {
      deleteAgentPluginsForPlugin: async (pluginId) => {
        calls.push(pluginId);
        const before = bindings.length;
        bindings = bindings.filter((row) => row.pluginId !== pluginId);
        return before - bindings.length;
      },
    };
    const log = t.mock.method(console, 'log', () => {});
    // The registry wires later than the install service during a real boot.
    let wiredStore: AgentPluginBindingStore | undefined;
    const service = new InstallService({
      catalog: makeCatalog([]),
      registry,
      vault: noopVault,
      agentPluginBindingStore: () => wiredStore,
      onUninstall: async (pluginId, reason) => {
        teardownObservations.push({
          pluginId,
          reason,
          bindingCount: bindings.length,
        });
        wiredStore = undefined;
      },
    });
    wiredStore = store;

    await service.uninstall('removed');

    assert.deepEqual(calls, ['removed']);
    assert.deepEqual(bindings, [
      { agentId: 'one', pluginId: 'kept', enabled: true },
    ]);
    assert.equal(registry.has('removed'), false);
    assert.equal(registry.has('kept'), true);
    assert.deepEqual(teardownObservations, [
      { pluginId: 'removed', reason: 'uninstall', bindingCount: 1 },
    ]);
    assert.equal(wiredStore, undefined, 'runtime teardown removed the store');
    assert.deepEqual(log.mock.calls.map((call) => call.arguments), [
      ['[install] removed 2 agent-plugin binding(s) for removed'],
    ]);
  });

  it('refuses an uninstall while a consent change of the plugin is applied, and a consent sees the uninstall', async () => {
    const registry = makeRegistry([makeActive('consenting')]);
    let consenting = true;
    let duringTeardown: boolean | undefined;
    const service: InstallService = new InstallService({
      catalog: makeCatalog([]),
      registry,
      vault: noopVault,
      consentInFlight: (id) => id === 'consenting' && consenting,
      onUninstall: async (pluginId) => {
        duringTeardown = service.isUninstalling(pluginId);
      },
    });
    await assert.rejects(
      service.uninstall('consenting'),
      (err: unknown) => (err as { code?: string }).code === 'install.consent_in_flight',
    );
    assert.equal(registry.has('consenting'), true);
    assert.equal(service.isUninstalling('consenting'), false);

    consenting = false;
    await service.uninstall('consenting');
    assert.equal(duringTeardown, true, 'the mark is up while the plugin is torn down');
    assert.equal(service.isUninstalling('consenting'), false);
    assert.equal(registry.has('consenting'), false);
  });

  it('uninstall completes silently when the plugin has no bindings', async (t) => {
    const registry = makeRegistry([makeActive('unbound')]);
    const calls: string[] = [];
    const log = t.mock.method(console, 'log', () => {});
    const error = t.mock.method(console, 'error', () => {});
    const service = new InstallService({
      catalog: makeCatalog([]),
      registry,
      vault: noopVault,
      agentPluginBindingStore: () => ({
        deleteAgentPluginsForPlugin: async (pluginId) => {
          calls.push(pluginId);
          return 0;
        },
      }),
    });

    await service.uninstall('unbound');

    assert.deepEqual(calls, ['unbound']);
    assert.equal(registry.has('unbound'), false);
    assert.equal(log.mock.callCount(), 0);
    assert.equal(error.mock.callCount(), 0);
  });

  it('ADR 0446: uninstall records kept data from the installed config before anything is torn down', async () => {
    const entry = { ...makeActive('@idaria/channel-teams'), config: { teams_attachment_key_prefix: 'own-files' } };
    const registry = makeRegistry([entry]);
    const steps: string[] = [];
    const service = new InstallService({
      catalog: makeCatalog([]),
      registry,
      vault: noopVault,
      recordKeptData: async (id, config) => {
        steps.push(`record ${id} ${String(config['teams_attachment_key_prefix'])} installed=${String(registry.has(id))}`);
      },
      onUninstall: async (id) => {
        steps.push(`teardown ${id}`);
      },
    });

    await service.uninstall('@idaria/channel-teams');

    assert.deepEqual(steps, ['record @idaria/channel-teams own-files installed=true', 'teardown @idaria/channel-teams']);
    assert.equal(registry.has('@idaria/channel-teams'), false);
  });

  it('ADR 0446: a failed record refuses the uninstall; the plugin stays installed and running', async (t) => {
    t.mock.method(console, 'error', () => {});
    const registry = makeRegistry([makeActive('@idaria/channel-teams')]);
    let tornDown = false;
    const service = new InstallService({
      catalog: makeCatalog([]),
      registry,
      vault: noopVault,
      recordKeptData: async () => {
        throw new Error('database unavailable');
      },
      onUninstall: async () => {
        tornDown = true;
      },
    });

    await assert.rejects(
      service.uninstall('@idaria/channel-teams'),
      (err: unknown) => err instanceof InstallError && err.code === 'install.write_failed' && err.status === 503,
    );
    assert.equal(registry.has('@idaria/channel-teams'), true);
    assert.equal(tornDown, false);
  });

  it('uninstall works when no agent runtime getter is wired', async (t) => {
    const registry = makeRegistry([makeActive('standalone')]);
    const log = t.mock.method(console, 'log', () => {});
    const error = t.mock.method(console, 'error', () => {});
    const service = new InstallService({
      catalog: makeCatalog([]),
      registry,
      vault: noopVault,
    });

    await service.uninstall('standalone');

    assert.equal(registry.has('standalone'), false);
    assert.equal(log.mock.callCount(), 0);
    assert.equal(error.mock.callCount(), 0);
  });

  it('uninstall works when the agent runtime getter has no store yet', async (t) => {
    const registry = makeRegistry([makeActive('standalone')]);
    const log = t.mock.method(console, 'log', () => {});
    const error = t.mock.method(console, 'error', () => {});
    const service = new InstallService({
      catalog: makeCatalog([]),
      registry,
      vault: noopVault,
      agentPluginBindingStore: () => undefined,
    });

    await service.uninstall('standalone');

    assert.equal(registry.has('standalone'), false);
    assert.equal(log.mock.callCount(), 0);
    assert.equal(error.mock.callCount(), 0);
  });

  it('uninstall logs a database failure with plugin context and still removes the plugin', async (t) => {
    const registry = makeRegistry([makeActive('db-down')]);
    const error = t.mock.method(console, 'error', () => {});
    const service = new InstallService({
      catalog: makeCatalog([]),
      registry,
      vault: noopVault,
      agentPluginBindingStore: () => ({
        deleteAgentPluginsForPlugin: async () => {
          throw new Error('database unavailable');
        },
      }),
    });

    await assert.doesNotReject(service.uninstall('db-down'));

    assert.equal(registry.has('db-down'), false);
    assert.deepEqual(error.mock.calls.map((call) => call.arguments), [
      [
        '[install] agent-plugin binding purge failed for db-down:',
        'database unavailable',
      ],
    ]);
  });

  it('uninstall also contains a failure resolving the binding store', async (t) => {
    const registry = makeRegistry([makeActive('lookup-down')]);
    const error = t.mock.method(console, 'error', () => {});
    const service = new InstallService({
      catalog: makeCatalog([]),
      registry,
      vault: noopVault,
      agentPluginBindingStore: () => {
        throw new Error('service lookup unavailable');
      },
    });

    await assert.doesNotReject(service.uninstall('lookup-down'));

    assert.equal(registry.has('lookup-down'), false);
    assert.deepEqual(error.mock.calls.map((call) => call.arguments), [
      [
        '[install] agent-plugin binding purge failed for lookup-down:',
        'service lookup unavailable',
      ],
    ]);
  });

  it('reactivate tears down and restarts the plugin without deleting bindings', async () => {
    const registry = makeRegistry([makeActive('configured')]);
    let bindings = [{ agentId: 'one', pluginId: 'configured', enabled: true }];
    const hooks: string[] = [];
    let storeLookups = 0;
    const service = new InstallService({
      catalog: makeCatalog([]),
      registry,
      vault: noopVault,
      onUninstall: async (pluginId, reason) => {
        hooks.push(`teardown:${pluginId}:${reason}`);
      },
      onInstalled: async (pluginId) => {
        hooks.push(`activate:${pluginId}`);
      },
      agentPluginBindingStore: () => {
        storeLookups++;
        return {
          deleteAgentPluginsForPlugin: async () => {
            const removed = bindings.length;
            bindings = [];
            return removed;
          },
        };
      },
    });

    const status = await service.reactivate('configured');

    assert.deepEqual(hooks, [
      'teardown:configured:reactivate',
      'activate:configured',
    ]);
    assert.equal(status, 'active');
    assert.equal(registry.has('configured'), true);
    assert.equal(storeLookups, 0);
    assert.deepEqual(bindings, [
      { agentId: 'one', pluginId: 'configured', enabled: true },
    ]);
  });

  it('exposes cleanup independently for bootstrap removal and repeated calls are silent', async (t) => {
    let bindings = [{ agentId: 'one', pluginId: 'auto-removed' }];
    const store: AgentPluginBindingStore = {
      deleteAgentPluginsForPlugin: async (pluginId) => {
        const before = bindings.length;
        bindings = bindings.filter((row) => row.pluginId !== pluginId);
        return before - bindings.length;
      },
    };
    const log = t.mock.method(console, 'log', () => {});

    await purgePluginAgentBindings('auto-removed', () => store);
    await purgePluginAgentBindings('auto-removed', () => store);

    assert.deepEqual(bindings, []);
    assert.deepEqual(log.mock.calls.map((call) => call.arguments), [
      ['[install] removed 1 agent-plugin binding(s) for auto-removed'],
    ]);
  });

  it('independent cleanup logs non-Error rejections without throwing', async (t) => {
    const error = t.mock.method(console, 'error', () => {});
    const store: AgentPluginBindingStore = {
      deleteAgentPluginsForPlugin: () => Promise.reject('connection closed'),
    };

    await assert.doesNotReject(
      purgePluginAgentBindings('auto-removed', () => store),
    );

    assert.deepEqual(error.mock.calls.map((call) => call.arguments), [
      [
        '[install] agent-plugin binding purge failed for auto-removed:',
        'connection closed',
      ],
    ]);
  });
});

describe('InstallService.create — capability gate', () => {
  it('allows install when target has no requires', () => {
    const cat = makeCatalog([
      { id: 'standalone', provides: [], requires: [], depends_on: [] },
    ]);
    const service = new InstallService({
      catalog: cat,
      registry: makeRegistry(),
      vault: noopVault,
    });
    const job = service.create('standalone');
    assert.equal(job.plugin_id, 'standalone');
    assert.equal(job.state, 'awaiting_config');
  });

  it('allows install when every requires is covered by an active provider', () => {
    const cat = makeCatalog([
      { id: 'kg', provides: ['knowledgeGraph@1'], requires: [], depends_on: [] },
      {
        id: 'consumer',
        provides: [],
        requires: ['knowledgeGraph@^1'],
        depends_on: [],
      },
    ]);
    const service = new InstallService({
      catalog: cat,
      registry: makeRegistry([makeActive('kg')]),
      vault: noopVault,
    });
    const job = service.create('consumer');
    assert.equal(job.plugin_id, 'consumer');
    assert.equal(job.state, 'awaiting_config');
  });

  it('blocks install with 409 install.missing_capability when a requires has no active provider', () => {
    const cat = makeCatalog([
      { id: 'kg', provides: ['knowledgeGraph@1'], requires: [], depends_on: [] },
      {
        id: 'consumer',
        provides: [],
        requires: ['knowledgeGraph@^1'],
        depends_on: [],
      },
    ]);
    // KG plugin exists in catalog but is NOT installed → consumer install
    // must fail with the chain pointing administrator at the missing provider.
    const service = new InstallService({
      catalog: cat,
      registry: makeRegistry(),
      vault: noopVault,
    });

    let caught: InstallError | undefined;
    try {
      service.create('consumer');
    } catch (err) {
      assert.ok(err instanceof InstallError);
      caught = err;
    }
    assert.ok(caught, 'expected InstallError to be thrown');
    assert.equal(caught.code, 'install.missing_capability');
    assert.equal(caught.status, 409);
    const details = caught.details as
      | {
          unresolved_requires: string[];
          available_providers: Array<{
            capability: string;
            providers: Array<{ id: string }>;
          }>;
        }
      | undefined;
    assert.ok(details, 'expected details payload');
    assert.deepEqual(details.unresolved_requires, ['knowledgeGraph@^1']);
    assert.equal(details.available_providers.length, 1);
    assert.deepEqual(
      details.available_providers[0]?.providers.map((p) => p.id),
      ['kg'],
    );
  });

  it('surfaces transitive pre-requisites in details (server-side, no client recursion needed)', () => {
    // confluence → kg-neon → embeddings
    const cat = makeCatalog([
      {
        id: 'embeddings',
        provides: ['embeddingClient@1'],
        requires: [],
        depends_on: [],
      },
      {
        id: 'kg-neon',
        provides: ['knowledgeGraph@1'],
        requires: ['embeddingClient@^1'],
        depends_on: [],
      },
      {
        id: 'confluence',
        provides: [],
        requires: ['knowledgeGraph@^1'],
        depends_on: [],
      },
    ]);
    const service = new InstallService({
      catalog: cat,
      registry: makeRegistry(),
      vault: noopVault,
    });

    let caught: InstallError | undefined;
    try {
      service.create('confluence');
    } catch (err) {
      caught = err as InstallError;
    }
    assert.ok(caught instanceof InstallError);
    const details = caught.details as
      | { unresolved_requires: string[] }
      | undefined;
    assert.ok(details);
    // Deepest first — embeddings must be installed before kg-neon, kg-neon
    // before confluence. Frontend wizard installs in the order returned.
    assert.deepEqual(details.unresolved_requires, [
      'embeddingClient@^1',
      'knowledgeGraph@^1',
    ]);
  });

  it('returns empty providers list when the catalog has no candidate at all', () => {
    const cat = makeCatalog([
      {
        id: 'orphan',
        provides: [],
        requires: ['neverProvided@^1'],
        depends_on: [],
      },
    ]);
    const service = new InstallService({
      catalog: cat,
      registry: makeRegistry(),
      vault: noopVault,
    });
    let caught: InstallError | undefined;
    try {
      service.create('orphan');
    } catch (err) {
      caught = err as InstallError;
    }
    assert.ok(caught instanceof InstallError);
    const details = caught.details as
      | {
          available_providers: Array<{
            capability: string;
            providers: unknown[];
          }>;
        }
      | undefined;
    assert.equal(details?.available_providers[0]?.providers.length, 0);
  });

  it('still rejects an unknown plugin id with store.plugin_not_found', () => {
    const cat = makeCatalog([
      { id: 'a', provides: [], requires: [], depends_on: [] },
    ]);
    const service = new InstallService({
      catalog: cat,
      registry: makeRegistry(),
      vault: noopVault,
    });
    assert.throws(
      () => service.create('does-not-exist'),
      (err: Error) => {
        assert.ok(err instanceof InstallError);
        assert.equal(err.code, 'store.plugin_not_found');
        assert.equal(err.status, 404);
        return true;
      },
    );
  });

  it('still rejects an already-installed plugin', () => {
    const cat = makeCatalog([
      { id: 'a', provides: [], requires: [], depends_on: [] },
    ]);
    const service = new InstallService({
      catalog: cat,
      registry: makeRegistry([makeActive('a')]),
      vault: noopVault,
    });
    assert.throws(
      () => service.create('a'),
      (err: Error) => {
        assert.ok(err instanceof InstallError);
        assert.equal(err.code, 'install.already_installed');
        assert.equal(err.status, 409);
        return true;
      },
    );
  });
});

describe('InstallService.create — provides-collision gate', () => {
  it('blocks install with 409 install.capability_already_provided when an active plugin already publishes the same <name>@<major>', () => {
    // Two siblings declare the same capability — the kg-inmemory / kg-neon
    // shape. Once one is active, installing the other must be refused at
    // install-time so the registry can never end up with two active
    // providers of `knowledgeGraph@1` (which would crash boot in
    // `buildProviderIndex`).
    const cat = makeCatalog([
      { id: 'kg-neon', provides: ['knowledgeGraph@1'], requires: [], depends_on: [] },
      {
        id: 'kg-inmemory',
        provides: ['knowledgeGraph@1'],
        requires: [],
        depends_on: [],
      },
    ]);
    const service = new InstallService({
      catalog: cat,
      registry: makeRegistry([makeActive('kg-neon')]),
      vault: noopVault,
    });

    let caught: InstallError | undefined;
    try {
      service.create('kg-inmemory');
    } catch (err) {
      assert.ok(err instanceof InstallError);
      caught = err;
    }
    assert.ok(caught, 'expected InstallError to be thrown');
    assert.equal(caught.code, 'install.capability_already_provided');
    assert.equal(caught.status, 409);
    const details = caught.details as
      | { capability: string; ownerId: string }
      | undefined;
    assert.ok(details, 'expected details payload');
    assert.equal(details.capability, 'knowledgeGraph@1');
    assert.equal(details.ownerId, 'kg-neon');
  });

  it('allows install when an inactive (errored) plugin nominally provides the same capability', () => {
    // Only `active` providers count as live owners — a plugin marked
    // errored has not run `ctx.services.provide`, so its slot is free.
    const cat = makeCatalog([
      { id: 'kg-neon', provides: ['knowledgeGraph@1'], requires: [], depends_on: [] },
      {
        id: 'kg-inmemory',
        provides: ['knowledgeGraph@1'],
        requires: [],
        depends_on: [],
      },
    ]);
    const erroredNeon: InstalledAgent = {
      ...makeActive('kg-neon'),
      status: 'errored',
    };
    const service = new InstallService({
      catalog: cat,
      registry: makeRegistry([erroredNeon]),
      vault: noopVault,
    });
    const job = service.create('kg-inmemory');
    assert.equal(job.plugin_id, 'kg-inmemory');
    assert.equal(job.state, 'awaiting_config');
  });

  it('allows install when no installed plugin claims the candidate capability', () => {
    const cat = makeCatalog([
      { id: 'kg-neon', provides: ['knowledgeGraph@1'], requires: [], depends_on: [] },
    ]);
    const service = new InstallService({
      catalog: cat,
      registry: makeRegistry(),
      vault: noopVault,
    });
    const job = service.create('kg-neon');
    assert.equal(job.plugin_id, 'kg-neon');
  });
});

describe('InstallError.details', () => {
  it('exposes details as a public, optional field', () => {
    const err = new InstallError('x', 'msg', 409, { a: 1 });
    assert.deepEqual(err.details, { a: 1 });
  });

  it('leaves details undefined when not provided (backward compat)', () => {
    const err = new InstallError('x', 'msg', 409);
    assert.equal(err.details, undefined);
  });
});

describe('extractSetupSchema — multiline flag', () => {
  function makeEntry(fields: unknown[]): PluginCatalogEntry {
    return {
      plugin: makePlugin({
        id: 'multiline-test',
        provides: [],
        requires: [],
        depends_on: [],
      }),
      manifest: { setup: { fields } },
      source_path: '<test>/multiline-test.manifest.yaml',
      source_kind: 'manifest-v1',
      // #794 — test fixtures are unprivileged: only the built-in package
      // store may assert 'bundled'.
      origin: 'installed',
    } as unknown as PluginCatalogEntry;
  }

  function fieldByKey(
    schema: ReturnType<typeof extractSetupSchema>,
    key: string,
  ) {
    return schema?.fields.find((f) => f.key === key);
  }

  it('passes multiline: true through for secret and string fields', () => {
    const schema = extractSetupSchema(
      makeEntry([
        { key: 'private_key', type: 'secret', label: 'Key', multiline: true },
        { key: 'notes', type: 'string', label: 'Notes', multiline: true },
      ]),
    );
    assert.equal(fieldByKey(schema, 'private_key')?.multiline, true);
    assert.equal(fieldByKey(schema, 'notes')?.multiline, true);
  });

  it('leaves multiline undefined when the manifest does not set it', () => {
    const schema = extractSetupSchema(
      makeEntry([{ key: 'token', type: 'secret', label: 'Token' }]),
    );
    assert.equal(fieldByKey(schema, 'token')?.multiline, undefined);
  });

  it('ignores multiline on non-text field types', () => {
    const schema = extractSetupSchema(
      makeEntry([
        { key: 'count', type: 'integer', label: 'Count', multiline: true },
        { key: 'endpoint', type: 'url', label: 'URL', multiline: true },
      ]),
    );
    assert.equal(fieldByKey(schema, 'count')?.multiline, undefined);
    assert.equal(fieldByKey(schema, 'endpoint')?.multiline, undefined);
  });

  it('ignores non-boolean multiline values', () => {
    const schema = extractSetupSchema(
      makeEntry([
        { key: 'pem', type: 'secret', label: 'PEM', multiline: 'yes' },
      ]),
    );
    assert.equal(fieldByKey(schema, 'pem')?.multiline, undefined);
  });
});

describe('extractSetupSchema — install_hidden flag', () => {
  function makeEntry(fields: unknown[]): PluginCatalogEntry {
    return {
      plugin: makePlugin({
        id: 'install-hidden-test',
        provides: [],
        requires: [],
        depends_on: [],
      }),
      manifest: { setup: { fields } },
      source_path: '<test>/install-hidden-test.manifest.yaml',
      source_kind: 'manifest-v1',
      // #794 — test fixtures are unprivileged: only the built-in package
      // store may assert 'bundled'.
      origin: 'installed',
    } as unknown as PluginCatalogEntry;
  }

  function fieldByKey(
    schema: ReturnType<typeof extractSetupSchema>,
    key: string,
  ) {
    return schema?.fields.find((f) => f.key === key);
  }

  it('passes install_hidden: true through (any field type)', () => {
    const schema = extractSetupSchema(
      makeEntry([
        { key: 'app_id', type: 'string', label: 'App ID', install_hidden: true },
        { key: 'org', type: 'string', label: 'Org' },
      ]),
    );
    assert.equal(fieldByKey(schema, 'app_id')?.install_hidden, true);
    assert.equal(fieldByKey(schema, 'org')?.install_hidden, undefined);
  });

  it('ignores non-boolean install_hidden values', () => {
    const schema = extractSetupSchema(
      makeEntry([
        { key: 'app_id', type: 'string', label: 'App ID', install_hidden: 'yes' },
      ]),
    );
    assert.equal(fieldByKey(schema, 'app_id')?.install_hidden, undefined);
  });
});

describe('InstallService.reactivate — #1462 depends_on cascade', () => {
  function harness(opts: { failOn?: ReadonlySet<string> } = {}) {
    // integration ← agent-a, integration ← agent-b ← agent-c, and agent-c
    // also depends on integration directly (diamond); `other` is unrelated.
    const catalog = makeCatalog([
      { id: 'integration', provides: [], requires: [], depends_on: [] },
      { id: 'agent-a', provides: [], requires: [], depends_on: ['integration'] },
      { id: 'agent-c', provides: [], requires: [], depends_on: ['integration', 'agent-b'] },
      { id: 'agent-b', provides: [], requires: [], depends_on: ['integration'] },
      { id: 'other', provides: [], requires: [], depends_on: [] },
      { id: 'not-installed', provides: [], requires: [], depends_on: ['integration'] },
    ]);
    const errored = makeActive('agent-b');
    const registry = makeRegistry([
      makeActive('integration'),
      makeActive('agent-a'),
      makeActive('agent-c'),
      { ...errored, status: 'errored' },
      makeActive('other'),
    ]);
    const activated: string[] = [];
    const service = new InstallService({
      catalog,
      registry,
      vault: noopVault,
      onUninstall: async () => {},
      onInstalled: async (id) => {
        activated.push(id);
        if (opts.failOn?.has(id)) throw new Error(`${id} down`);
      },
    });
    return { service, activated };
  }

  it('re-activates every installed dependent after the parent, parents before children', async (t) => {
    t.mock.method(console, 'log', () => {});
    const { service, activated } = harness();

    await service.reactivate('integration');

    assert.equal(activated[0], 'integration');
    assert.deepEqual(new Set(activated.slice(1)), new Set(['agent-a', 'agent-b', 'agent-c']));
    // Once each, and agent-c (depends on agent-b too) after agent-b.
    assert.equal(activated.length, 4);
    assert.ok(activated.indexOf('agent-b') < activated.indexOf('agent-c'));
  });

  it('still reaches the dependents when the parent fails to come back up', async (t) => {
    t.mock.method(console, 'log', () => {});
    t.mock.method(console, 'error', () => {});
    const { service, activated } = harness({ failOn: new Set(['integration']) });

    const status = await service.reactivate('integration');

    assert.equal(status, 'errored');
    assert.deepEqual(new Set(activated), new Set(['integration', 'agent-a', 'agent-b', 'agent-c']));
  });

  it('keeps going past a dependent that fails, and does not cascade from a leaf', async (t) => {
    t.mock.method(console, 'log', () => {});
    t.mock.method(console, 'error', () => {});
    const { service, activated } = harness({ failOn: new Set(['agent-a']) });

    await service.reactivate('integration');
    assert.equal(activated.length, 4);

    activated.length = 0;
    await service.reactivate('agent-a');
    assert.deepEqual(activated, ['agent-a']);
  });

  it('leaves a dependent that was stood down (inactive) alone', async (t) => {
    t.mock.method(console, 'log', () => {});
    const catalog = makeCatalog([
      { id: 'parent', provides: [], requires: [], depends_on: [] },
      { id: 'standby', provides: [], requires: [], depends_on: ['parent'] },
    ]);
    const registry = makeRegistry([
      makeActive('parent'),
      { ...makeActive('standby'), status: 'inactive' },
    ]);
    const activated: string[] = [];
    const service = new InstallService({
      catalog,
      registry,
      vault: noopVault,
      onUninstall: async () => {},
      onInstalled: async (id) => {
        activated.push(id);
      },
    });
    await service.reactivate('parent');
    assert.deepEqual(activated, ['parent']);
  });

  it('is a no-op for a plugin that is not installed', async () => {
    const { service, activated } = harness();
    assert.equal(await service.reactivate('not-installed'), undefined);
    assert.deepEqual(activated, []);
  });
});

describe('InstallService.create — the plugin boundary (spec 2042 criterion 15)', () => {
  function catalogOf(entry: {
    kind: Plugin['kind'];
    manifest: unknown;
    dir?: string;
    origin?: 'installed' | 'bundled';
  }): PluginCatalog {
    const plugin = makePlugin({ id: '@t/legacy', kind: entry.kind, provides: [], requires: [], depends_on: [] });
    const value = {
      plugin,
      manifest: entry.manifest,
      source_path: path.join(entry.dir ?? '/nonexistent', 'manifest.yaml'),
      source_kind: 'manifest-v1' as const,
      origin: entry.origin ?? 'installed',
    };
    return {
      get: (id: string) => (id === plugin.id ? value : undefined),
      list: () => [value],
    } as unknown as PluginCatalog;
  }

  function create(catalog: PluginCatalog): () => unknown {
    const service = new InstallService({ catalog, registry: makeRegistry(), vault: noopVault });
    return () => service.create('@t/legacy');
  }

  it('criterion 15: refuses kind `agent` at install with install.retired_kind', () => {
    assert.throws(create(catalogOf({ kind: 'agent', manifest: {} })), (err: unknown) => {
      assert.ok(err instanceof InstallError);
      assert.equal(err.code, 'install.retired_kind');
      assert.equal(err.status, 422);
      assert.deepEqual(err.details, { kind: 'agent' });
      return true;
    });
  });

  // A package uploaded before the boundary existed still sits in the store;
  // installing it anew must not bring its identity in.
  for (const [label, manifest] of [
    ['a persona block', { persona: { tone: 'warm' } }],
    ['a speaker', { speaker: { name: 'Mira' } }],
    ['a prompt_partial skill', { skills: [{ id: 's', kind: 'prompt_partial', path: 'skills/x.md' }] }],
  ] as const) {
    it(`criterion 15: refuses a stored capability plugin that declares ${label} at install`, () => {
      assert.throws(create(catalogOf({ kind: 'integration', manifest })), (err: unknown) => {
        assert.ok(err instanceof InstallError);
        assert.equal(err.code, 'install.identity_declared');
        assert.equal(err.status, 422);
        return true;
      });
    });
  }

  it('criterion 15: refuses a stored tool that ships an AGENT.md at install', (t) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'install-boundary-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(path.join(dir, 'AGENT.md'), '---\nname: Mira\n---\n');
    assert.throws(create(catalogOf({ kind: 'tool', manifest: {}, dir })), (err: unknown) => {
      assert.ok(err instanceof InstallError);
      assert.equal(err.code, 'install.identity_declared');
      return true;
    });
  });

  it('installs a channel plugin, an agent template with a personality, and a built-in as before', () => {
    assert.doesNotThrow(create(catalogOf({ kind: 'channel', manifest: { permissions: { secrets: { runtime_write: true } } } })));
    assert.doesNotThrow(
      create(
        catalogOf({
          kind: 'agent-template',
          manifest: { agent_templates: [{ id: 'hr', name: 'Hanna', personality: { axes: { warmth: 80 } } }] },
        }),
      ),
    );
    // Packages shipped in the image are kernel code, not checked here.
    assert.doesNotThrow(create(catalogOf({ kind: 'tool', manifest: { skills: [{ id: 's', kind: 'prompt_partial' }] }, origin: 'bundled' })));
  });
});

describe('InstallService — clean-up and purge are one step each (ADR 0482)', () => {
  const failingAudit = {
    record: async (): Promise<void> => {
      throw new Error('admin_audit is unwritable');
    },
  };

  it('uninstall: a failing audit row leaves the grants, the bindings and the plugin as they were', async (t) => {
    t.mock.method(console, 'error', () => {});
    const registry = makeRegistry([makeActive('@test/scoped')]);
    const scopes = new InMemoryAccessScopeGrantStore();
    await scopes.bind('@test/scoped', 'hr.absences', 'group:hr', 'admin@example.com');
    let pathRows = new Set(['/api/plugins/test-scoped/hook']);
    let bindings = 1;
    const steps: string[] = [];
    const service = new InstallService({
      catalog: makeCatalog([]),
      registry,
      vault: {
        ...noopVault,
        purge: async () => {
          steps.push('vault purge');
        },
      } as unknown as SecretVault,
      accessScopeGrantStore: scopes,
      publicPathGrantStore: {
        listForPlugin: async () => new Set(pathRows),
        listAll: async () => [],
        grant: async () => undefined,
        revoke: async () => false,
        revokeAllForPlugin: async () => {
          const n = pathRows.size;
          pathRows = new Set();
          return n;
        },
      },
      agentPluginBindingStore: () => ({
        deleteAgentPluginsForPlugin: async () => {
          const n = bindings;
          bindings = 0;
          return n;
        },
      }),
      audit: () => failingAudit,
      transaction: () =>
        inMemoryTransaction(() => {
          const paths = new Set(pathRows);
          const bound = bindings;
          const scopeRows = scopes.listForPlugin('@test/scoped');
          return () => {
            pathRows = paths;
            bindings = bound;
            void scopeRows.then(async (rows) => {
              for (const row of rows) await scopes.bind('@test/scoped', row.scopeId, row.principal, row.grantedBy);
            });
          };
        }),
      onUninstall: async () => {
        steps.push('teardown');
      },
    });

    await assert.rejects(
      service.uninstall('@test/scoped'),
      (err: unknown) => err instanceof InstallError && err.code === 'install.write_failed' && err.status === 500,
    );
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(registry.has('@test/scoped'), true, 'still installed');
    assert.deepEqual([...pathRows], ['/api/plugins/test-scoped/hook']);
    assert.equal(bindings, 1);
    assert.equal((await scopes.listForPlugin('@test/scoped')).length, 1);
    assert.deepEqual(steps, [], 'neither stopped nor its secrets purged');
  });

  it('uninstall: the caller\'s row is written in the step, before the plugin is stopped', async () => {
    const registry = makeRegistry([makeActive('@test/plain')]);
    const steps: string[] = [];
    const service = new InstallService({
      catalog: makeCatalog([]),
      registry,
      vault: noopVault,
      transaction: () => inMemoryTransaction(),
      onUninstall: async () => {
        steps.push('teardown');
      },
    });
    await service.uninstall('@test/plain', async (tx) => {
      steps.push(tx ? 'audit in step' : 'audit without step');
    });
    assert.deepEqual(steps, ['audit in step', 'teardown']);
    assert.equal(registry.has('@test/plain'), false);
  });

  it('uninstall: a registry entry that cannot be removed leaves the plugin installed, says so in the trail, and a second uninstall finishes', async (t) => {
    t.mock.method(console, 'error', () => {});
    const registry = makeRegistry([makeActive('@test/stuck')]);
    const remove = registry.remove.bind(registry);
    let fileWritable = false;
    registry.remove = async (id) => {
      if (!fileWritable) throw new Error('registry file not writable');
      await remove(id);
    };
    const rows: AuditEntryInput[] = [];
    const service = new InstallService({
      catalog: makeCatalog([]),
      registry,
      vault: noopVault,
      transaction: () => inMemoryTransaction(),
    });
    const app = express();
    app.use((req, _res, next) => {
      signIn(req, { email: 'admin@example.com', uid: '5e4d3c2b-1a09-48f7-a6e5-d4c3b2a19087' });
      next();
    });
    app.use(
      '/install',
      createInstallRouter({
        service,
        audit: {
          record: async (entry: AuditEntryInput) => {
            rows.push(entry);
          },
        } as never,
      }),
    );
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/install/installed/${encodeURIComponent('@test/stuck')}`;
    try {
      const failed = await fetch(url, { method: 'DELETE' });
      assert.equal(failed.status, 500);
      assert.equal(((await failed.json()) as { code: string }).code, 'install.registry_write_failed');
      assert.equal(registry.has('@test/stuck'), true);
      assert.deepEqual(
        rows.map((r) => [r.action, r.after]),
        [
          ['plugin.uninstall', { phase: 'grants_removed', completed: false }],
          [
            'plugin.uninstall',
            { phase: 'registry_entry_kept', completed: false, grants_removed: true, registry_entry_removed: false },
          ],
        ],
      );

      fileWritable = true;
      const retried = await fetch(url, { method: 'DELETE' });
      assert.equal(retried.status, 204, 'not a 404: the plugin was still installed');
      assert.equal(registry.has('@test/stuck'), false);
      assert.deepEqual(
        rows.slice(2).map((r) => r.after),
        [
          { phase: 'grants_removed', completed: false },
          { phase: 'completed', completed: true },
        ],
      );
    } finally {
      server.close();
    }
  });

  it('uninstall: the row written with the purge names that phase, and completion is a row of its own', async (t) => {
    t.mock.method(console, 'error', () => {});
    const registry = makeRegistry([makeActive('@test/gone')]);
    const rows: Array<{ after: unknown; inStep: boolean }> = [];
    const app = express();
    app.use((req, _res, next) => {
      signIn(req, { email: 'admin@example.com', uid: '5e4d3c2b-1a09-48f7-a6e5-d4c3b2a19087' });
      next();
    });
    app.use(
      '/install',
      createInstallRouter({
        service: new InstallService({
          catalog: makeCatalog([]),
          registry,
          vault: noopVault,
          transaction: () => inMemoryTransaction(),
        }),
        audit: {
          record: async (entry: AuditEntryInput, tx?: unknown) => {
            // The trail takes the row of the step and loses the one after it.
            if (!tx) throw new Error('admin_audit is unwritable');
            rows.push({ after: entry.after, inStep: true });
          },
        } as never,
      }),
    );
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    try {
      const port = String((server.address() as AddressInfo).port);
      const res = await fetch(`http://127.0.0.1:${port}/install/installed/${encodeURIComponent('@test/gone')}`, {
        method: 'DELETE',
      });
      assert.equal(res.status, 204);
      assert.equal(registry.has('@test/gone'), false);
      assert.deepEqual(rows, [{ after: { phase: 'grants_removed', completed: false }, inStep: true }]);
    } finally {
      server.close();
    }
  });

  it('uninstall: the bindings are deleted on the step\'s client while the agent runtime store is unpublished', async () => {
    const registry = makeRegistry([makeActive('@test/bound')]);
    const statements: Array<[string, unknown[]]> = [];
    const steps: string[] = [];
    const service = new InstallService({
      catalog: makeCatalog([]),
      registry,
      vault: noopVault,
      agentPluginBindingStore: () => undefined,
      transaction: () => async (work) => {
        const effects: Array<() => void> = [];
        const result = await work({
          db: {
            query: (async (text: string, values: unknown[]) => {
              statements.push([text, values]);
              return { rowCount: 2 };
            }) as never,
          },
          afterCommit: (effect) => {
            effects.push(effect);
          },
        });
        steps.push('commit');
        for (const effect of effects) effect();
        return result;
      },
      onUninstall: async () => {
        steps.push('teardown');
      },
    });
    await service.uninstall('@test/bound', async () => {
      steps.push('audit');
    });
    assert.deepEqual(statements, [['DELETE FROM agent_plugins WHERE plugin_id = $1', ['@test/bound']]]);
    assert.deepEqual(steps, ['audit', 'commit', 'teardown']);
    assert.equal(registry.has('@test/bound'), false);
  });

  it('uninstall: a binding delete that fails while the agent runtime store is unpublished refuses the uninstall', async (t) => {
    t.mock.method(console, 'error', () => {});
    const registry = makeRegistry([makeActive('@test/bound')]);
    const steps: string[] = [];
    const service = new InstallService({
      catalog: makeCatalog([]),
      registry,
      vault: noopVault,
      agentPluginBindingStore: () => {
        throw new Error('service lookup unavailable');
      },
      transaction: () => (work) =>
        work({
          db: {
            query: (async () => {
              throw new Error('connection closed');
            }) as never,
          },
          afterCommit: () => undefined,
        }),
      onUninstall: async () => {
        steps.push('teardown');
      },
    });
    await assert.rejects(
      service.uninstall('@test/bound', async () => {
        steps.push('audit');
      }),
      (err: unknown) => err instanceof InstallError && err.code === 'install.write_failed' && err.status === 500,
    );
    assert.deepEqual(steps, [], 'no audit row, not stopped');
    assert.equal(registry.has('@test/bound'), true);
  });

  it('configure: a failing clean-up audit row fails the install before the vault and the registry are written', async () => {
    const registry = makeRegistry();
    const scopes = new InMemoryAccessScopeGrantStore();
    await scopes.bind('@test/fresh', 'hr.absences', 'group:hr', 'earlier@example.com');
    const steps: string[] = [];
    const service = new InstallService({
      catalog: makeCatalog([{ id: '@test/fresh', provides: [], requires: [], depends_on: [] }]),
      registry,
      vault: {
        ...noopVault,
        setMany: async () => {
          steps.push('vault');
        },
      } as unknown as SecretVault,
      accessScopeGrantStore: scopes,
      audit: () => failingAudit,
      transaction: () =>
        inMemoryTransaction(() => {
          const bound = scopes.listForPlugin('@test/fresh');
          return () => {
            void bound.then(async (rows) => {
              for (const row of rows) await scopes.bind('@test/fresh', row.scopeId, row.principal, row.grantedBy);
            });
          };
        }),
      tearDownPluginSandbox: async () => {
        steps.push('sandbox');
      },
    });
    const job = service.create('@test/fresh');
    const done = await service.configure(job.id, {});
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(done.state, 'failed');
    assert.equal(done.error?.code, 'install.write_failed');
    assert.equal(registry.has('@test/fresh'), false);
    assert.deepEqual(
      (await scopes.listForPlugin('@test/fresh')).map((row) => [row.scopeId, row.principal]),
      [['hr.absences', 'group:hr']],
      'the earlier binding is back with the rolled-back step',
    );
    assert.deepEqual(steps, []);
  });
});
