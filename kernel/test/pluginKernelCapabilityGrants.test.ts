/**
 * ADR-0407 — a plugin's request for kernel capabilities it runs without an
 * agent: what the manifest may ask for, what of it is in effect, how an
 * update asks again, and that a grant never outlives its declaration.
 */

import { strict as assert } from 'node:assert';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import {
  addedKernelCapabilities,
  updateConfirmationReasons,
} from '../src/plugins/blueprintUpdateConfirmation.js';
import { InMemoryInstalledRegistry } from '../src/plugins/installedRegistry.js';
import { extractPermissions, type PluginCatalog } from '../src/plugins/manifestLoader.js';
import { MigrationHookError, MigrationTimeoutError } from '@idaria/plugin-api';
import { PackageUploadService, type PackageUploadServiceDeps } from '../src/plugins/packageUploadService.js';
import type { UploadedPackage, UploadedPackageStore } from '../src/plugins/uploadedPackageStore.js';
import type { PluginKernelCapabilityGrantStore } from '../src/platform/pluginKernelCapabilityGrantStore.js';
import {
  AGENTLESS_GRANTABLE_KERNEL_CAPABILITIES,
  effectiveKernelCapabilities,
  grantableKernelCapabilityIds,
  parseKernelCapabilitiesDeclaration,
  pruneUndeclaredKernelCapabilityGrants,
  readKernelCapabilityGrant,
} from '../src/platform/pluginKernelCapabilityGrants.js';
import { buildZip } from './_helpers/pluginPackageZip.js';

const SANDBOX = 'kernel:sandbox';

function memoryStore(initial: Record<string, readonly string[]> = {}) {
  const rows = new Map<string, Set<string>>(
    Object.entries(initial).map(([id, caps]) => [id, new Set(caps)]),
  );
  const store: PluginKernelCapabilityGrantStore = {
    listForPlugin: (id) => Promise.resolve(new Set(rows.get(id) ?? [])),
    grant: (id, cap) => {
      rows.set(id, new Set([...(rows.get(id) ?? []), cap]));
      return Promise.resolve();
    },
    revoke: (id, cap) => Promise.resolve(rows.get(id)?.delete(cap) ?? false),
    revokeAllForPlugin: (id) => {
      const n = rows.get(id)?.size ?? 0;
      rows.delete(id);
      return Promise.resolve(n);
    },
    revokeAllExcept: (id, keep) => {
      const mine = rows.get(id) ?? new Set<string>();
      const removed = [...mine].filter((c) => !keep.includes(c)).sort();
      rows.set(id, new Set([...mine].filter((c) => keep.includes(c))));
      return Promise.resolve(removed);
    },
  };
  return { store, rows };
}

describe('ADR-0407 the declaration', () => {
  it('only the sandbox is grantable without an agent', () => {
    assert.deepEqual([...AGENTLESS_GRANTABLE_KERNEL_CAPABILITIES], ['sandbox']);
    assert.deepEqual(grantableKernelCapabilityIds(), [SANDBOX]);
  });

  it('keeps grantable ids, drops the rest with a warning, de-duplicates', () => {
    const warnings: string[] = [];
    const kept = parseKernelCapabilitiesDeclaration(
      [SANDBOX, 'kernel:calendar', 'kernel:publish', 'sandbox', 'kernel:nope', 7, SANDBOX],
      '@t/p',
      (line) => warnings.push(line),
    );
    assert.deepEqual(kept, [SANDBOX]);
    assert.equal(warnings.length, 5);
    assert.match(warnings[0]!, /"kernel:calendar" runs only in an agent’s own tool loop/);
    assert.match(warnings[2]!, /"sandbox" is not a kernel capability id/);
  });

  it('a non-list is ignored as a whole; absence is an empty request', () => {
    const warnings: string[] = [];
    assert.deepEqual(parseKernelCapabilitiesDeclaration(SANDBOX, '@t/p', (l) => warnings.push(l)), []);
    assert.equal(warnings.length, 1);
    assert.deepEqual(parseKernelCapabilitiesDeclaration(undefined, '@t/p'), []);
  });

  it('the loader puts the request into the permissions summary', () => {
    assert.deepEqual(extractPermissions({ kernel_capabilities: [SANDBOX] }, '@t/p').kernel_capabilities, [SANDBOX]);
    assert.deepEqual(extractPermissions({}, '@t/p').kernel_capabilities, []);
  });
});

describe('ADR-0407 what is in effect', () => {
  it('is declared ∩ granted', () => {
    assert.deepEqual(effectiveKernelCapabilities([SANDBOX], new Set([SANDBOX, 'kernel:publish'])), [SANDBOX]);
    assert.deepEqual(effectiveKernelCapabilities([SANDBOX], new Set()), []);
  });

  it('reading answers the capability ids in effect and writes nothing', async () => {
    const { store, rows } = memoryStore({ '@t/p': [SANDBOX, 'kernel:publish'] });
    const effective = await readKernelCapabilityGrant({ pluginId: '@t/p', declared: [SANDBOX], store });
    assert.deepEqual([...effective], ['sandbox']);
    assert.equal(rows.get('@t/p')?.size, 2);
    assert.equal((await readKernelCapabilityGrant({ pluginId: '@t/p', declared: [], store })).size, 0);
  });

  it('the activation clean-up deletes grants the manifest no longer declares', async () => {
    const { store, rows } = memoryStore({ '@t/p': [SANDBOX, 'kernel:publish'] });
    const lines: string[] = [];
    const removed = await pruneUndeclaredKernelCapabilityGrants({
      pluginId: '@t/p',
      declared: [SANDBOX],
      store,
      log: (l) => lines.push(l),
      tag: 'test',
    });
    assert.deepEqual(removed, ['kernel:publish']);
    assert.deepEqual([...(rows.get('@t/p') ?? [])], [SANDBOX]);
    assert.ok(lines.some((l) => /removed kernel-capability grant\(s\) kernel:publish/.test(l)));
  });

  it('no store means nothing in effect, and a failing store never throws', async () => {
    assert.equal((await readKernelCapabilityGrant({ pluginId: '@t/p', declared: [SANDBOX], store: undefined })).size, 0);
    const broken: PluginKernelCapabilityGrantStore = {
      listForPlugin: () => Promise.reject(new Error('down')),
      grant: () => Promise.reject(new Error('down')),
      revoke: () => Promise.reject(new Error('down')),
      revokeAllForPlugin: () => Promise.reject(new Error('down')),
      revokeAllExcept: () => Promise.reject(new Error('down')),
    };
    const lines: string[] = [];
    assert.deepEqual(
      await pruneUndeclaredKernelCapabilityGrants({ pluginId: '@t/p', declared: [], store: broken, log: (l) => lines.push(l), tag: 't' }),
      [],
    );
    assert.match(lines[0]!, /could not remove/);
  });
});

describe('#2523 the grant read is bounded', () => {
  it('a read slower than the timeout means nothing is in effect, and says so', async () => {
    let settle: ((granted: ReadonlySet<string>) => void) | undefined;
    const slow: PluginKernelCapabilityGrantStore = {
      listForPlugin: () =>
        new Promise((resolve) => {
          settle = resolve;
        }),
      grant: () => Promise.resolve(),
      revoke: () => Promise.resolve(false),
      revokeAllForPlugin: () => Promise.resolve(0),
      revokeAllExcept: () => Promise.resolve([]),
    };
    const lines: string[] = [];
    const started = Date.now();
    const effective = await readKernelCapabilityGrant({
      pluginId: '@t/p',
      declared: [SANDBOX],
      store: slow,
      timeoutMs: 20,
      warn: (l) => lines.push(l),
    });
    assert.equal(effective.size, 0);
    assert.ok(Date.now() - started < 1_000, 'the read must not wait for the store');
    assert.match(lines[0]!, /grant read for '@t\/p' timed out after 20 ms/);
    // A late answer changes nothing about the call that was already refused.
    settle?.(new Set([SANDBOX]));
  });

  it('a read that rejects means nothing is in effect, and never throws', async () => {
    const lines: string[] = [];
    const effective = await readKernelCapabilityGrant({
      pluginId: '@t/p',
      declared: [SANDBOX],
      store: {
        listForPlugin: () => Promise.reject(new Error('down')),
        grant: () => Promise.resolve(),
        revoke: () => Promise.resolve(false),
        revokeAllForPlugin: () => Promise.resolve(0),
        revokeAllExcept: () => Promise.resolve([]),
      },
      warn: (l) => lines.push(l),
    });
    assert.equal(effective.size, 0);
    assert.match(lines[0]!, /failed: down/);
  });

  it('a read within the timeout answers what is in effect', async () => {
    const { store } = memoryStore({ '@t/p': [SANDBOX] });
    const effective = await readKernelCapabilityGrant({ pluginId: '@t/p', declared: [SANDBOX], store, timeoutMs: 1_000 });
    assert.deepEqual([...effective], ['sandbox']);
  });
});

describe('ADR-0407 an update that asks for a new capability', () => {
  const v = (caps: string[]) => ({ kind: 'tool', permissions_summary: { kernel_capabilities: caps } }) as never;

  it('is a confirmation reason, naming only what is new', () => {
    assert.deepEqual(updateConfirmationReasons(v([]), v([SANDBOX])), ['adds_kernel_capabilities']);
    assert.deepEqual(addedKernelCapabilities(v([]), v([SANDBOX])), [SANDBOX]);
    assert.deepEqual(updateConfirmationReasons(v([SANDBOX]), v([SANDBOX])), []);
    assert.deepEqual(updateConfirmationReasons(v([SANDBOX]), v([])), []);
    assert.deepEqual(updateConfirmationReasons({ kind: 'tool' } as never, { kind: 'tool' } as never), []);
  });
});

describe('ADR-0407 the ingest of an update', () => {
  const ID = '@e2e/kernel-caps';
  let packagesDir: string;
  beforeEach(async () => {
    packagesDir = await fs.mkdtemp(path.join(os.tmpdir(), 'idaria-kernel-caps-'));
  });
  afterEach(async () => {
    await fs.rm(packagesDir, { recursive: true, force: true });
  });

  const manifestOf = (version: string, caps: readonly string[]) =>
    [
      'schema_version: "1"',
      'identity:',
      `  id: "${ID}"`,
      '  name: "Kernel capabilities fixture"',
      `  version: "${version}"`,
      '  kind: "tool"',
      '  domain: "e2e.caps"',
      '  description:',
      '    en: "Fixture."',
      '    de: "Fixture."',
      'compat:',
      '  core: ">=2.0 <3.0"',
      'lifecycle:',
      '  entry: "dist/plugin.mjs"',
      ...(caps.length > 0 ? ['permissions:', '  kernel_capabilities:', ...caps.map((c) => `    - "${c}"`)] : []),
      '',
    ].join('\n');

  async function setup(opts: {
    installedCaps: string[];
    nextCaps: string[];
    granted: string[];
    installed?: boolean;
    brokenStore?: boolean;
    migration?: Pick<PackageUploadServiceDeps, 'migrationRunner' | 'directMessageGrantStore' | 'mcpToolGrantStore' | 'log' | 'onPackageReady'>;
  }) {
    const seedDir = path.join(packagesDir, ID, '1.0.0');
    await fs.mkdir(seedDir, { recursive: true });
    await fs.writeFile(path.join(seedDir, 'manifest.yaml'), manifestOf('1.0.0', opts.installedCaps), 'utf-8');
    const seed: UploadedPackage = {
      id: ID,
      version: '1.0.0',
      path: seedDir,
      uploaded_at: '2026-12-01T00:00:00.000Z',
      uploaded_by: 'seed@example.test',
      sha256: 'a'.repeat(64),
      peers_missing: [],
      zip_bytes: 1,
      extracted_bytes: 1,
      file_count: 1,
    };
    const packages = new Map<string, UploadedPackage>([[ID, seed]]);
    const store = {
      get: (id: string) => packages.get(id),
      has: (id: string) => packages.has(id),
      list: () => [...packages.values()],
      register: (pkg: UploadedPackage) => {
        packages.set(pkg.id, pkg);
        return Promise.resolve();
      },
    } as unknown as UploadedPackageStore;
    const catalog = {
      get: (id: string) =>
        id === ID
          ? { plugin: { id: ID, version: '1.0.0', kind: 'tool', permissions_summary: { kernel_capabilities: opts.installedCaps } } }
          : undefined,
      load: () => Promise.resolve(),
      list: () => [],
      isBundledId: () => false,
    } as unknown as PluginCatalog;
    const registry = new InMemoryInstalledRegistry();
    if (opts.installed !== false) {
      await registry.register({ id: ID, installed_version: '1.0.0', installed_at: '2026-12-01T00:00:00.000Z', status: 'active', config: {} });
    }
    const grants = memoryStore({ [ID]: opts.granted });
    const sandboxTeardowns: Array<readonly [string, string]> = [];
    if (opts.brokenStore) {
      grants.store.revokeAllExcept = () => Promise.reject(new Error('database down'));
    }
    const service = new PackageUploadService({
      store,
      catalog,
      packagesDir,
      limits: { maxBytes: 1024 * 1024, maxExtractedBytes: 4 * 1024 * 1024, maxEntries: 50 },
      hostDependencies: {},
      registry,
      kernelCapabilityGrantStore: grants.store,
      tearDownPluginSandbox: (pluginId, cause) => {
        sandboxTeardowns.push([pluginId, cause]);
        return Promise.resolve();
      },
      onPackageReady: () => Promise.resolve(),
      log: () => undefined,
      ...opts.migration,
    });
    const zip = await buildZip({
      'manifest.yaml': manifestOf('1.1.0', opts.nextCaps),
      'dist/plugin.mjs': 'export function activate() {}\n',
    });
    const ingest = (confirm?: boolean) =>
      service.ingest({
        fileBuffer: zip,
        originalFilename: 'kernel-caps-1.1.0.zip',
        uploadedBy: 'admin@example.test',
        ...(confirm ? { confirmBlueprint: true } : {}),
      }) as Promise<{ ok: boolean; code?: string; message?: string; details?: Record<string, unknown> }>;
    return { ingest, packages, grants, sandboxTeardowns };
  }

  it('is refused until confirmed and names the new capability; confirming grants nothing', async () => {
    const h = await setup({ installedCaps: [], nextCaps: [SANDBOX], granted: [] });
    const refused = await h.ingest();
    assert.equal(refused.code, 'package.blueprint_confirmation_required');
    assert.deepEqual(refused.details?.['reasons'], ['adds_kernel_capabilities']);
    assert.deepEqual(refused.details?.['kernel_capabilities'], [SANDBOX]);
    assert.equal(h.packages.get(ID)?.version, '1.0.0');

    const done = await h.ingest(true);
    assert.equal(done.ok, true, done.message ?? 'no message');
    assert.equal(h.grants.rows.get(ID)?.size ?? 0, 0, 'the update confirmation is not a grant');
  });

  for (const outcome of ['failed', 'timeout', 'success'] as const) {
    it(`reconciles grants only after migration succeeds (hook: ${outcome})`, async () => {
      const events: string[] = [];
      const logs: string[] = [];
      const h = await setup({
        installedCaps: [SANDBOX], nextCaps: [], granted: [SANDBOX],
        migration: {
          migrationRunner: {
            run: async () => {
              events.push('migrate');
              if (outcome === 'timeout') throw new MigrationTimeoutError(ID, '1.0.0', '1.1.0', 100);
              if (outcome === 'failed') throw new MigrationHookError(ID, '1.0.0', '1.1.0', 'private hook text');
              return { newConfig: {} };
            },
          } as unknown as PackageUploadServiceDeps['migrationRunner'],
          directMessageGrantStore: {
            revoke: async () => { events.push('direct'); return true; },
            get: async () => undefined,
            put: async () => assert.fail('unexpected grant'),
            narrowChannels: async () => assert.fail('unexpected narrowing'),
          },
          mcpToolGrantStore: {
            listForPlugin: async () => { events.push('mcp'); return []; },
            listServers: async () => [],
            revoke: async () => assert.fail('no MCP tools in the fixture'),
            setTools: async () => assert.fail('no MCP tools in the fixture'),
          },
          log: (line) => logs.push(line),
          onPackageReady: async () => {
            assert.equal(h.grants.rows.get(ID)?.size, 0);
            assert.deepEqual(h.sandboxTeardowns, [[ID, 'revoke']]);
            events.push('activate');
          },
        },
      });
      const result = await h.ingest();
      if (outcome === 'success') {
        assert.equal(result.ok, true);
        assert.deepEqual(events, ['migrate', 'direct', 'mcp', 'activate']);
        assert.equal(h.packages.get(ID)?.version, '1.1.0');
        return;
      }
      assert.equal(result.code, `package.migration_${outcome}`);
      assert.deepEqual(events, ['migrate']);
      assert.equal(h.packages.get(ID)?.version, '1.0.0');
      assert.deepEqual([...(h.grants.rows.get(ID) ?? [])], [SANDBOX]);
      assert.deepEqual(h.sandboxTeardowns, []);
      const rejected = logs.filter((line) => line.includes(`package.migration_${outcome}`));
      assert.equal(rejected.length, 1);
      assert.ok(rejected[0]?.includes(ID));
      assert.match(rejected[0]!, /1\.0\.0.*1\.1\.0/);
      assert.doesNotMatch(rejected[0]!, /private hook text/);
    });
  }

  it('a version that no longer declares a granted capability removes the grant', async () => {
    const h = await setup({ installedCaps: [SANDBOX], nextCaps: [], granted: [SANDBOX] });
    const done = await h.ingest();
    assert.equal(done.ok, true, done.message ?? 'no message');
    assert.equal(h.grants.rows.get(ID)?.size ?? 0, 0);
    // #2522 — and with it the plugin's own sandbox.
    assert.deepEqual(h.sandboxTeardowns, [[ID, 'revoke']]);
  });

  it('a version that keeps the capability keeps its grant and asks nothing', async () => {
    const h = await setup({ installedCaps: [SANDBOX], nextCaps: [SANDBOX], granted: [SANDBOX] });
    const done = await h.ingest();
    assert.equal(done.ok, true, done.message ?? 'no message');
    assert.deepEqual([...(h.grants.rows.get(ID) ?? [])], [SANDBOX]);
    assert.deepEqual(h.sandboxTeardowns, [], 'a kept grant keeps its sandbox');
  });

  it('a leftover grant never answers a new request: a capability the new version adds starts ungranted', async () => {
    const h = await setup({ installedCaps: [], nextCaps: [SANDBOX], granted: [SANDBOX] });
    const done = await h.ingest(true);
    assert.equal(done.ok, true, done.message ?? 'no message');
    assert.equal(h.grants.rows.get(ID)?.size ?? 0, 0);
  });

  it('a package of a plugin that is not installed starts with no grant at all', async () => {
    const h = await setup({ installedCaps: [SANDBOX], nextCaps: [SANDBOX], granted: [SANDBOX], installed: false });
    const done = await h.ingest();
    assert.equal(done.ok, true, done.message ?? 'no message');
    assert.equal(h.grants.rows.get(ID)?.size ?? 0, 0);
  });

  it('a failed clean-up fails the ingest and leaves the installed version', async () => {
    const h = await setup({ installedCaps: [SANDBOX], nextCaps: [], granted: [SANDBOX], brokenStore: true });
    const refused = await h.ingest();
    assert.equal(refused.ok, false);
    assert.equal(refused.code, 'package.grant_cleanup_failed');
    assert.equal(h.packages.get(ID)?.version, '1.0.0');
  });
});
