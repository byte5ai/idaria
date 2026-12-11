/**
 * Spec 2042 §5.10, §6 criterion 15 — what a plugin delivers, and the
 * agent/plugin boundary at ingest.
 *
 *   - a manifest declaring an identity or speaker of its own, or kind `agent`,
 *     is rejected;
 *   - a channel plugin transporting two agents' bots and an agent template
 *     with a personality load;
 *   - the contract step (S3b): a package of the retired kind `agent` never
 *     enters, not even as the update of one installed under it;
 *   - ADR 0458: a kind that is gone is no plugin kind. A package that still
 *     declares it is refused by name on load, upload and install and never
 *     activates.
 */

import { strict as assert } from 'node:assert';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import yazl from 'yazl';

import {
  CAPABILITY_PLUGIN_KINDS,
  installNeedsConfirmation,
  isInstallableKind,
  isLegacyKind,
  PLUGIN_KINDS,
  type PluginKind,
} from '../src/api/admin-v1.js';
import { InMemoryInstalledRegistry } from '../src/plugins/installedRegistry.js';
import { activationResultOf, classifyActivationError } from '../src/plugins/activationFailure.js';
import { InstallError, InstallService } from '../src/plugins/installService.js';
import { PluginCatalog } from '../src/plugins/manifestLoader.js';
import { PackageUploadService } from '../src/plugins/packageUploadService.js';
import { checkPluginBoundary } from '../src/plugins/pluginBoundary.js';
import { isDataOnlyPlugin, pluginRuntimeOf } from '../src/plugins/pluginRuntimeOf.js';
import { blockRetiredAgentPlugins, noRuntimeError } from '../src/plugins/retiredAgentPlugins.js';
import { retiredManifestKinds } from '../src/plugins/retiredPluginKinds.js';
import type { UploadedPackage, UploadedPackageStore } from '../src/plugins/uploadedPackageStore.js';

/** ADR 0458 — the kind that is gone. Named only to prove it is refused. */
const GONE_KIND = 'extension';
/** ADR 0459 — the former spelling of `system-function`. Named only to prove it is refused. */
const FORMER_SYSTEM_KIND = 'system-module';
/** ADR 0457 — the former spelling of `blueprint`. Named only to prove it is refused. */
const FORMER_BLUEPRINT_KIND = 'archetype';

describe('spec 2042 §5.10 — plugin kinds', () => {
  it('knows the delivery kinds and the retired `agent`, nothing else', () => {
    assert.deepEqual([...PLUGIN_KINDS].sort(), [
      'agent',
      'agent-template',
      'blueprint',
      'channel',
      'integration',
      'model',
      'skill',
      'system-function',
      'tool',
    ]);
    assert.ok(!(PLUGIN_KINDS as readonly string[]).includes('provider'));
    assert.ok(!(PLUGIN_KINDS as readonly string[]).includes('ui'));
    // ADR 0458 — the hard cut: a kind that is gone is in no list of kinds.
    for (const { kind } of retiredManifestKinds()) {
      assert.ok(!(PLUGIN_KINDS as readonly string[]).includes(kind), kind);
    }
    assert.deepEqual(retiredManifestKinds().map((r) => r.kind), [GONE_KIND, FORMER_SYSTEM_KIND, FORMER_BLUEPRINT_KIND]);
  });

  it('only capabilities are granted to agents', () => {
    assert.deepEqual([...CAPABILITY_PLUGIN_KINDS].sort(), ['integration', 'skill', 'tool']);
  });

  it('never installs the retired kind `agent`; asks before a blueprint or a system function', () => {
    assert.equal(isInstallableKind('agent'), false);
    assert.equal(isLegacyKind('agent'), true);
    for (const kind of PLUGIN_KINDS.filter((k) => k !== 'agent')) {
      assert.equal(isInstallableKind(kind), true);
      assert.equal(isLegacyKind(kind), false);
    }
    assert.deepEqual(PLUGIN_KINDS.filter(installNeedsConfirmation).sort(), ['blueprint', 'system-function']);
  });

  it('an agent template is data only; a skill package is when it ships no code', () => {
    assert.equal(isDataOnlyPlugin('agent-template', {}), true);
    assert.equal(isDataOnlyPlugin('skill', { lifecycle: {} }), true);
    assert.equal(isDataOnlyPlugin('skill', { lifecycle: { entry: 'dist/plugin.js' } }), false);
    assert.equal(isDataOnlyPlugin('tool', {}), false);
  });
});

describe('spec 2042 §5.10 — checkPluginBoundary', () => {
  const base = { pluginId: '@t/p', hasAgentMd: false } as const;

  it('refuses kind `agent`, with the plugin id and kind for the client', () => {
    const v = checkPluginBoundary({ ...base, kind: 'agent', manifest: {} });
    assert.equal(v?.code, 'package.retired_kind');
    assert.deepEqual(v?.params, { pluginId: '@t/p', kind: 'agent' });
  });

  for (const [label, manifest] of [
    ['a persona block', { persona: { tone: 'warm' } }],
    ['a personality block', { personality: { axes: { warmth: 80 } } }],
    ['a speaker', { speaker: { name: 'Mira' } }],
    ['identity.persona', { identity: { persona: 'Mira' } }],
    ['a system prompt', { system_prompt: 'You are Mira' }],
    ['a prompt_partial skill', { skills: [{ id: 's', kind: 'prompt_partial', path: 'skills/x.md' }] }],
  ] as const) {
    it(`refuses ${label} in a capability plugin`, () => {
      const v = checkPluginBoundary({ ...base, kind: 'integration', manifest });
      assert.equal(v?.code, 'package.identity_declared');
      assert.ok(v?.params['field']);
    });
  }

  it('refuses an AGENT.md identity file outside an agent template', () => {
    assert.equal(
      checkPluginBoundary({ ...base, kind: 'tool', manifest: {}, hasAgentMd: true })?.code,
      'package.identity_declared',
    );
    assert.equal(checkPluginBoundary({ ...base, kind: 'agent-template', manifest: {}, hasAgentMd: true }), undefined);
  });

  it('lets an agent template with a personality in: inactive presets', () => {
    const manifest = {
      agent_templates: [{ id: 'hr', name: 'Hanna', instructions: 'You are the HR colleague.', personality: { axes: { warmth: 80 } } }],
    };
    assert.equal(checkPluginBoundary({ ...base, kind: 'agent-template', manifest }), undefined);
    assert.equal(checkPluginBoundary({ ...base, kind: 'integration', manifest }), undefined);
  });

  it('lets a channel plugin that transports several agents’ bots in', () => {
    const manifest = {
      channel: { transport: { kind: 'webhook' }, identities: 'per-agent' },
      playbook: { when_to_use: 'Teams' },
    };
    assert.equal(checkPluginBoundary({ ...base, kind: 'channel', manifest }), undefined);
  });
});

// --- ingest ----------------------------------------------------------------

function buildZip(files: Record<string, string>): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const zip = new yazl.ZipFile();
    const chunks: Buffer[] = [];
    zip.outputStream.on('data', (c: Buffer) => chunks.push(c));
    zip.outputStream.on('end', () => resolve(Buffer.concat(chunks)));
    zip.outputStream.on('error', reject);
    for (const [name, content] of Object.entries(files)) {
      zip.addBuffer(Buffer.from(content, 'utf-8'), name, { mtime: new Date(0) });
    }
    zip.end();
  });
}

function manifest(kind: PluginKind | typeof GONE_KIND | typeof FORMER_SYSTEM_KIND, extra = '', withEntry = true): string {
  return `schema_version: "1"

identity:
  id: "@test/boundary"
  name: "Boundary"
  version: "1.0.0"
  kind: "${kind}"
  description: "Fixture plugin for boundary tests."

compat:
  core: ">=2.0 <3.0"
${withEntry ? '\nlifecycle:\n  entry: "dist/plugin.js"\n' : ''}${extra}`;
}

function fakeStore(): UploadedPackageStore {
  const packages = new Map<string, UploadedPackage>();
  return {
    get: (id: string) => packages.get(id),
    has: (id: string) => packages.has(id),
    list: () => [...packages.values()],
    register: async (pkg: UploadedPackage) => {
      packages.set(pkg.id, pkg);
    },
  } as unknown as UploadedPackageStore;
}

function catalogWith(kind?: PluginKind): PluginCatalog {
  return {
    get: (id: string) => (kind && id === '@test/boundary' ? { plugin: { id, kind } } : undefined),
    retiredKindOf: () => undefined,
    load: async () => undefined,
    list: () => [],
    isBundledId: () => false,
  } as unknown as PluginCatalog;
}

describe('spec 2042 §6 criterion 15 — the boundary at ingest', () => {
  let packagesDir: string;
  beforeEach(async () => {
    packagesDir = await fs.mkdtemp(path.join(os.tmpdir(), 'boundary-test-'));
  });
  afterEach(async () => {
    await fs.rm(packagesDir, { recursive: true, force: true });
  });

  async function ingest(
    files: Record<string, string>,
    installed?: PluginKind,
  ): Promise<{ ok: boolean; code?: string; message?: string; params?: unknown }> {
    const registry = new InMemoryInstalledRegistry();
    if (installed) {
      await registry.register({
        id: '@test/boundary',
        installed_version: '0.9.0',
        installed_at: '2026-11-01T00:00:00.000Z',
        status: 'active',
        config: {},
      });
    }
    const store = fakeStore();
    if (installed) {
      // The installed version came in through an earlier upload.
      const dir = path.join(packagesDir, '@test/boundary', '0.9.0');
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'manifest.yaml'), manifest(installed).replace('1.0.0', '0.9.0'));
      await store.register({
        id: '@test/boundary',
        version: '0.9.0',
        path: dir,
        uploaded_at: '2026-11-01T00:00:00.000Z',
        uploaded_by: 'seed@example.com',
        sha256: 'a'.repeat(64),
        peers_missing: [],
        zip_bytes: 1,
        extracted_bytes: 1,
        file_count: 1,
      } as UploadedPackage);
    }
    const svc = new PackageUploadService({
      store,
      catalog: catalogWith(installed),
      packagesDir,
      limits: { maxBytes: 1024 * 1024, maxExtractedBytes: 4 * 1024 * 1024, maxEntries: 50 },
      hostDependencies: {},
      registry,
      log: () => undefined,
    });
    return (await svc.ingest({
      fileBuffer: await buildZip(files),
      originalFilename: 'boundary.zip',
      uploadedBy: 'operator@example.com',
    })) as { ok: boolean; code?: string; message?: string; params?: unknown };
  }

  const code = { 'dist/plugin.js': 'export async function activate() { return { close: async () => {} }; }\n' };

  it('rejects a package of kind `agent`', async () => {
    const r = await ingest({ 'manifest.yaml': manifest('agent'), ...code });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'package.retired_kind');
  });

  it('rejects a capability plugin that declares an identity', async () => {
    const r = await ingest({ 'manifest.yaml': manifest('integration', 'persona:\n  tone: "warm"\n'), ...code });
    assert.equal(r.code, 'package.identity_declared');
    assert.deepEqual(r.params, { pluginId: '@test/boundary', field: 'persona' });
  });

  it('criterion 15: rejects a capability plugin that declares a speaker', async () => {
    const r = await ingest({ 'manifest.yaml': manifest('tool', 'speaker:\n  name: "Mira"\n  avatar: "mira.png"\n'), ...code });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'package.identity_declared');
    assert.deepEqual(r.params, { pluginId: '@test/boundary', field: 'speaker' });
  });

  it('rejects a tool that ships an AGENT.md', async () => {
    const r = await ingest({ 'manifest.yaml': manifest('tool'), 'AGENT.md': '---\nname: Mira\n---\n', ...code });
    assert.equal(r.code, 'package.identity_declared');
  });

  it('accepts an agent template with a personality and no code', async () => {
    const templates = 'agent_templates:\n  - id: "hr"\n    name: "Hanna"\n    instructions: "You are the HR colleague."\n    personality:\n      axes:\n        warmth: 80\n';
    const r = await ingest({ 'manifest.yaml': manifest('agent-template', templates, false), 'AGENT.md': 'x' });
    assert.equal(r.ok, true, JSON.stringify(r));
  });

  it('criterion 15: accepts a channel plugin that transports two agents’ bots', async () => {
    // The shape of the channel plugins with agents' own bots (S7): the
    // shared bot's token in setup, one token per agent bot written at
    // runtime into the plugin's vault (\`agent_bot_token_<appId>\`), the
    // turns handed to the agents' chat agents. The identities are the
    // kernel's (\`registerAgentIdentityProvider\`); the plugin has none.
    const perAgentBots = [
      'requires:',
      '  - "chatAgent@^1"',
      'setup:',
      '  fields:',
      '    - key: "bot_token"',
      '      type: "secret"',
      '      label: "Shared bot token"',
      '      required: true',
      'permissions:',
      '  secrets:',
      '    runtime_write: true',
      '  network:',
      '    outbound:',
      '      - "discord.com"',
      'playbook:',
      '  when_to_use: "Messages of the agents Hanna and Sales on Discord, each through its own bot."',
      '',
    ].join('\n');
    const r = await ingest({ 'manifest.yaml': manifest('channel', perAgentBots), ...code });
    assert.equal(r.ok, true, JSON.stringify(r));
  });

  it('rejects the update of an installed `agent` package (contract step): it runs on as legacy', async () => {
    const r = await ingest({ 'manifest.yaml': manifest('agent'), ...code }, 'agent');
    assert.equal(r.ok, false);
    assert.equal(r.code, 'package.retired_kind');
  });

  it('ADR 0458 (upload): refuses a package of a kind that is gone by name, also as an update', async () => {
    for (const installed of [undefined, 'system-function'] as const) {
      const r = await ingest({ 'manifest.yaml': manifest(GONE_KIND), ...code }, installed);
      assert.equal(r.ok, false);
      assert.equal(r.code, 'package.retired_kind', 'the named code, not package.manifest_invalid');
      assert.deepEqual(r.params, { pluginId: '@test/boundary', kind: GONE_KIND });
      assert.match(r.message ?? '', /kind 'extension' is retired.*declare 'system-function' or 'model' instead/);
    }
  });

  it('ADR 0459 (upload): refuses the former kind of a system function by name, also as an update', async () => {
    for (const installed of [undefined, 'system-function'] as const) {
      const r = await ingest({ 'manifest.yaml': manifest(FORMER_SYSTEM_KIND), ...code }, installed);
      assert.equal(r.ok, false);
      assert.equal(r.code, 'package.retired_kind', 'the named code, not package.manifest_invalid');
      assert.deepEqual(r.params, { pluginId: '@test/boundary', kind: FORMER_SYSTEM_KIND });
      assert.match(r.message ?? '', /kind 'system-module' is retired.*declare 'system-function' instead \(ADR 0459\)/);
    }
  });

  it('an unknown kind that never was one stays an unreadable manifest', async () => {
    const r = await ingest({ 'manifest.yaml': manifest('provider' as PluginKind), ...code });
    assert.equal(r.code, 'package.manifest_invalid');
  });

  it('accepts the migrated version of an installed `agent` package', async () => {
    const r = await ingest({ 'manifest.yaml': manifest('tool'), ...code }, 'agent');
    assert.equal(r.ok, true, JSON.stringify(r));
  });
});

// ADR 0458 — a package that still declares a kind that is gone. The loader
// rejects its manifest, so no catalog entry exists; the catalog keeps only
// which kind it declared, and each path reports that by its named code.
describe('ADR 0458 — a package of a kind that is gone', () => {
  const ID = '@test/boundary';
  let root: string;
  let catalog: PluginCatalog;
  let warn: typeof console.warn;
  let warnings: string[];

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'retired-kind-test-'));
    const gone = path.join(root, 'gone');
    const current = path.join(root, 'current');
    await fs.mkdir(gone);
    await fs.mkdir(current);
    await fs.writeFile(path.join(gone, 'manifest.yaml'), manifest(GONE_KIND));
    await fs.writeFile(
      path.join(current, 'manifest.yaml'),
      manifest('tool').replace('@test/boundary', '@test/current'),
    );
    warnings = [];
    warn = console.warn;
    console.warn = (...args: unknown[]) => void warnings.push(args.map(String).join(' '));
    catalog = new PluginCatalog({
      manifestDir: path.join(root, 'no-examples'),
      extraSources: () => [{ packageRoot: gone }, { packageRoot: current }],
    });
    await catalog.load();
  });
  afterEach(async () => {
    console.warn = warn;
    await fs.rm(root, { recursive: true, force: true });
  });

  it('load: has no catalog entry and is not read as its successor; the catalog keeps the kind it declared', () => {
    assert.equal(catalog.get(ID), undefined);
    assert.deepEqual(catalog.list().map((e) => e.plugin.id), ['@test/current']);
    const retired = catalog.retiredKindOf(ID);
    assert.equal(retired?.kind, GONE_KIND);
    assert.equal(retired?.version, '1.0.0');
    assert.deepEqual(retired?.successors, ['system-function', 'model']);
    assert.equal(catalog.retiredKindOf('@test/current'), undefined);
    assert.equal(catalog.retiredKindOf('@test/unknown'), undefined);
    assert.ok(
      warnings.some((w) => w.includes("retired kind 'extension'") && w.includes(ID)),
      'the skip is logged by name',
    );
  });

  it('load: an installed one is recorded errored with kind_retired and never activates', async () => {
    const registry = new InMemoryInstalledRegistry();
    for (const id of [ID, '@test/current']) {
      await registry.register({
        id,
        installed_version: '1.0.0',
        installed_at: '2026-11-01T00:00:00.000Z',
        status: 'active',
        config: { region: 'eu' },
      });
    }
    const blocked = await blockRetiredAgentPlugins({ registry, catalog, log: () => undefined });
    assert.deepEqual(blocked, [ID]);
    const result = activationResultOf(registry.get(ID));
    assert.equal(result?.state, 'errored');
    assert.equal(result?.error_code, 'kind_retired');
    assert.match(result?.error ?? '', /retired kind 'extension'.*version of kind 'system-function' or 'model'/);
    assert.deepEqual(registry.get(ID)?.config, { region: 'eu' }, 'its config stays for the updated version');
    assert.equal(registry.get('@test/current')?.status, 'active');

    // No runtime runs it: the dispatch sites read the kind from the catalog
    // (`pluginRuntimeOf(undefined)`), and a reactivation ends in the same code.
    assert.equal(pluginRuntimeOf(catalog.get(ID)?.plugin.kind), 'none');
    const reactivation = noRuntimeError(ID, catalog.get(ID)?.plugin.kind ?? catalog.retiredKindOf(ID)?.kind);
    assert.equal(classifyActivationError(reactivation), 'kind_retired');
  });

  it('load: it blocks its id; a built-in package of the same id does not stand in for it', async () => {
    // The runtimes resolve the uploaded package first, so an entry of the
    // built-in one would start the rejected package's code
    // (`retiredKindPackage.test.ts` runs a runtime over this state).
    const builtIn = path.join(root, 'built-in');
    await fs.mkdir(builtIn);
    await fs.writeFile(path.join(builtIn, 'manifest.yaml'), manifest('tool'));
    const both = new PluginCatalog({
      manifestDir: path.join(root, 'no-examples'),
      extraSources: () => [{ packageRoot: builtIn, origin: 'bundled' }, { packageRoot: path.join(root, 'gone') }],
    });
    await both.load();
    assert.equal(both.get(ID), undefined);
    assert.equal(both.retiredKindOf(ID)?.kind, GONE_KIND);
    assert.equal(pluginRuntimeOf(both.get(ID)?.plugin.kind), 'none');
    assert.ok(warnings.some((w) => w.includes(`'${ID}' is blocked`)), 'the block is logged');
  });

  it('install: refuses it with install.retired_kind and the kind, not as an unknown plugin', () => {
    const service = new InstallService({
      catalog,
      registry: new InMemoryInstalledRegistry(),
      vault: {} as never,
    });
    for (const attempt of [() => service.assertInstallable(ID), () => service.create(ID)]) {
      assert.throws(attempt, (err: unknown) => {
        assert.ok(err instanceof InstallError);
        assert.equal(err.code, 'install.retired_kind');
        assert.equal(err.status, 422);
        assert.deepEqual(err.details, { kind: GONE_KIND });
        assert.match(err.message, /install a version that declares 'system-function' or 'model'/);
        return true;
      });
    }
    assert.throws(
      () => service.assertInstallable('@test/unknown'),
      (err: unknown) => err instanceof InstallError && err.code === 'store.plugin_not_found',
    );
  });
});
