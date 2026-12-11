/**
 * ADR 0460, ADR 0461, ADR 0462, ADR 0456, ADR 0457 — a manifest that still
 * uses a name the hard cut removed is refused BY NAME at every door, with what to write instead:
 *
 *   upload   `422 package.retired_manifest_name` / `package.retired_permission`
 *   install  `422 install.retired_manifest_name` / `install.retired_permission`
 *   load     the log names it, and an installed plugin is recorded `errored`
 *            with `manifest_name_retired`; a corrected version lifts that
 *
 * Before this, the named message only reached the kernel log: an upload
 * answered `package.manifest_invalid`, an install `store.plugin_not_found`,
 * and an installed plugin simply was not there after the update.
 *
 * The old names are spelled here only to prove they are refused.
 */

import { strict as assert } from 'node:assert';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import yazl from 'yazl';

import { activationResultOf, classifyActivationError } from '../src/plugins/activationFailure.js';
import { InMemoryInstalledRegistry } from '../src/plugins/installedRegistry.js';
import { InstallError, InstallService } from '../src/plugins/installService.js';
import { loadManifestFromPath, PluginCatalog } from '../src/plugins/manifestLoader.js';
import { PackageUploadService } from '../src/plugins/packageUploadService.js';
import { blockRetiredAgentPlugins, noRuntimeError } from '../src/plugins/retiredAgentPlugins.js';
import { retiredManifestNameOf } from '../src/plugins/retiredManifestNames.js';
import type { UploadedPackage, UploadedPackageStore } from '../src/plugins/uploadedPackageStore.js';

const ID = '@test/old-words';

function manifest(kind: string, extra: string, version = '1.0.0'): string {
  return `schema_version: "1"

identity:
  id: "${ID}"
  name: "Old words"
  version: "${version}"
  kind: "${kind}"
  domain: "test.retired-names"
  description: "Fixture."

compat:
  core: ">=2.0 <3.0"

lifecycle:
  entry: "dist/plugin.js"

${extra}`;
}

function blueprintBlock(omits: readonly string[], reasons: Readonly<Record<string, string>> = {}): string {
  return [
    'blueprint:',
    '  id: "old-words"',
    `  omits: [${omits.join(', ')}]`,
    ...(Object.keys(reasons).length > 0
      ? ['  omission_reasons:', ...Object.entries(reasons).map(([k, v]) => `    ${k}: "${v}"`)]
      : []),
    '',
  ].join('\n');
}

interface Case {
  readonly label: string;
  readonly kind: string;
  /** The manifest block in the old spelling. */
  readonly old: string;
  /** The same block as this kernel reads it. */
  readonly current: string;
  readonly reason: 'retired_manifest_name' | 'retired_permission';
  readonly field: string;
  readonly name: string;
  readonly renamedTo?: string;
  /** What the message must say to the person who changes the manifest. */
  readonly says: RegExp;
}

const CASES: readonly Case[] = [
  {
    label: 'ADR 0460: blueprint.omits names persona_skill',
    kind: 'blueprint',
    old: blueprintBlock(['persona_skill']),
    current: blueprintBlock(['working_mode']),
    reason: 'retired_manifest_name',
    field: 'blueprint.omits',
    name: 'persona_skill',
    renamedTo: 'working_mode',
    says: /blueprint\.omits names 'persona_skill', which is called 'working_mode' since ADR 0460: rename it in the manifest/,
  },
  {
    label: 'ADR 0462: blueprint.omits names sub_agent',
    kind: 'blueprint',
    old: blueprintBlock(['sub_agent']),
    current: blueprintBlock(['helper']),
    reason: 'retired_manifest_name',
    field: 'blueprint.omits',
    name: 'sub_agent',
    renamedTo: 'helper',
    says: /blueprint\.omits names 'sub_agent', which is called 'helper' since ADR 0462: rename it in the manifest/,
  },
  {
    label: 'ADR 0462: blueprint.omission_reasons is keyed by sub_agent',
    kind: 'blueprint',
    old: blueprintBlock(['helper'], { sub_agent: 'no helpers' }),
    current: blueprintBlock(['helper'], { helper: 'no helpers' }),
    reason: 'retired_manifest_name',
    field: 'blueprint.omission_reasons',
    name: 'sub_agent',
    renamedTo: 'helper',
    says: /blueprint\.omission_reasons names 'sub_agent', which is called 'helper' since ADR 0462/,
  },
  {
    label: 'bot: archetype.adds names own_identity_send',
    kind: 'archetype',
    old: 'archetype:\n  id: "old-words"\n  omits: []\n  adds: [own_identity_send]\n',
    current: 'archetype:\n  id: "old-words"\n  omits: []\n  adds: [own_bot_send]\n',
    reason: 'retired_manifest_name',
    field: 'archetype.adds',
    name: 'own_identity_send',
    renamedTo: 'own_bot_send',
    says: /archetype\.adds names 'own_identity_send', which is called 'own_bot_send' since an agent's channel account is its bot: rename it in the manifest/,
  },
  {
    label: 'bot: archetype.requires names own_channel_identity',
    kind: 'archetype',
    old: 'archetype:\n  id: "old-words"\n  omits: []\n  requires: [own_channel_identity]\n',
    current: 'archetype:\n  id: "old-words"\n  omits: []\n  requires: [own_bot]\n',
    reason: 'retired_manifest_name',
    field: 'archetype.requires',
    name: 'own_channel_identity',
    renamedTo: 'own_bot',
    says: /archetype\.requires names 'own_channel_identity', which is called 'own_bot' since an agent's channel account is its bot: rename it in the manifest/,
  },
  {
    label: 'ADR 0461: an agent template carries the key persona',
    kind: 'agent-template',
    old: 'agent_templates:\n  - id: "warm"\n    name: "Warm"\n    persona:\n      axes:\n        warmth: 80\n',
    current: 'agent_templates:\n  - id: "warm"\n    name: "Warm"\n    personality:\n      axes:\n        warmth: 80\n',
    reason: 'retired_manifest_name',
    field: 'agent_templates[0].persona',
    name: 'persona',
    renamedTo: 'personality',
    says: /agent_templates\[0\]\.persona: the key is called 'personality' since ADR 0461: rename it in the manifest/,
  },
  {
    label: 'ADR 0457: a blueprint plugin still carries the block archetype',
    kind: 'blueprint',
    old: 'archetype:\n  id: "old-words"\n  omits: [memory]\n',
    current: blueprintBlock(['memory']),
    reason: 'retired_manifest_name',
    field: 'archetype',
    name: 'archetype',
    renamedTo: 'blueprint',
    says: /the block 'archetype:' is called 'blueprint:' since ADR 0457: rename it in the manifest/,
  },
  {
    label: 'ADR 0456: a blueprint plugin still delivers the id facilitator',
    kind: 'blueprint',
    old: 'blueprint:\n  id: "facilitator"\n  omits: [memory]\n',
    current: 'blueprint:\n  id: "moderator"\n  omits: [memory]\n',
    reason: 'retired_manifest_name',
    field: 'blueprint.id',
    name: 'facilitator',
    renamedTo: 'moderator',
    says: /blueprint\.id names the blueprint 'facilitator', which is called 'moderator' since ADR 0456: rename it in the manifest/,
  },
  {
    label: 'ADR 0457: an agent template carries the key archetype',
    kind: 'agent-template',
    old: 'agent_templates:\n  - id: "warm"\n    name: "Warm"\n    archetype: "standard"\n',
    current: 'agent_templates:\n  - id: "warm"\n    name: "Warm"\n    blueprint: "standard"\n',
    reason: 'retired_manifest_name',
    field: 'agent_templates[0].archetype',
    name: 'archetype',
    renamedTo: 'blueprint',
    says: /agent_templates\[0\]\.archetype: the key is called 'blueprint' since ADR 0457: rename it in the manifest/,
  },
  {
    label: 'ADR 0456: an agent template is for the blueprint facilitator',
    kind: 'agent-template',
    old: 'agent_templates:\n  - id: "mo"\n    name: "Mo"\n    blueprint: "facilitator"\n',
    current: 'agent_templates:\n  - id: "mo"\n    name: "Mo"\n    blueprint: "moderator"\n',
    reason: 'retired_manifest_name',
    field: 'agent_templates[0].blueprint',
    name: 'facilitator',
    renamedTo: 'moderator',
    says: /agent_templates\[0\]\.blueprint names the blueprint 'facilitator', which is called 'moderator' since ADR 0456/,
  },
  {
    label: 'ADR 0462: permissions.subAgents is declared',
    kind: 'tool',
    old: 'permissions:\n  subAgents:\n    calls:\n      - "@idaria/agent-seo-analyst"\n',
    current: 'permissions:\n  llm:\n    models_allowed:\n      - "claude-haiku-4-5*"\n',
    reason: 'retired_permission',
    field: 'permissions.subAgents',
    name: 'subAgents',
    says: /'permissions\.subAgents' was removed with plugin-api 2\.0\.0 \(ADR 0462\).*Remove the key from the manifest/,
  },
  {
    label: 'administrator rename: the setup audience is operator',
    kind: 'tool',
    old: 'listing:\n  setup_profile:\n    audience: "operator"\n    estimated_minutes: 5\n',
    current: 'listing:\n  setup_profile:\n    audience: "admin"\n    estimated_minutes: 5\n',
    reason: 'retired_manifest_name',
    field: 'listing.setup_profile.audience',
    name: 'operator',
    renamedTo: 'admin',
    says: /listing\.setup_profile\.audience is 'operator', which is called 'admin' since the administrator is 'admin' in code: rename it in the manifest/,
  },
  {
    label: 'administrator rename: requires names operatorJobs@1',
    kind: 'tool',
    old: 'requires:\n  - "operatorJobs@1"\n',
    current: 'requires:\n  - "adminJobs@1"\n',
    reason: 'retired_manifest_name',
    field: 'requires',
    name: 'operatorJobs@1',
    renamedTo: 'adminJobs@1',
    says: /requires names 'operatorJobs@1', which is called 'adminJobs@1' since the administrator is 'admin' in code/,
  },
  {
    label: 'administrator rename: optional_requires names operatorDirectSend@1',
    kind: 'tool',
    old: 'optional_requires:\n  - "operatorDirectSend@1"\n',
    current: 'optional_requires:\n  - "adminDirectSend@1"\n',
    reason: 'retired_manifest_name',
    field: 'optional_requires',
    name: 'operatorDirectSend@1',
    renamedTo: 'adminDirectSend@1',
    says: /optional_requires names 'operatorDirectSend@1', which is called 'adminDirectSend@1' since the administrator is 'admin' in code/,
  },
];

function buildZip(files: Record<string, string>): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const zip = new yazl.ZipFile();
    const chunks: Buffer[] = [];
    zip.outputStream.on('data', (c: Buffer) => chunks.push(c));
    zip.outputStream.on('end', () => {
      resolve(Buffer.concat(chunks));
    });
    zip.outputStream.on('error', reject);
    for (const [name, content] of Object.entries(files)) {
      zip.addBuffer(Buffer.from(content, 'utf-8'), name, { mtime: new Date(0) });
    }
    zip.end();
  });
}

function memoryStore(): UploadedPackageStore {
  const packages = new Map<string, UploadedPackage>();
  return {
    get: (id: string) => packages.get(id),
    has: (id: string) => packages.has(id),
    list: () => [...packages.values()],
    register: async (pkg: UploadedPackage) => void packages.set(pkg.id, pkg),
    remove: async (id: string) => packages.delete(id),
  } as unknown as UploadedPackageStore;
}

const ENTRY = 'export async function activate() { return { close: async () => {} }; }\n';

async function writePackage(dir: string, manifestText: string): Promise<string> {
  await fs.mkdir(path.join(dir, 'dist'), { recursive: true });
  await fs.writeFile(path.join(dir, 'manifest.yaml'), manifestText);
  await fs.writeFile(path.join(dir, 'dist', 'plugin.js'), ENTRY);
  return dir;
}

describe('ADR 0460, ADR 0461, ADR 0462, ADR 0456, ADR 0457 — a manifest with a retired name is refused by name', () => {
  let root: string;
  let warn: typeof console.warn;
  let warnings: string[];

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'retired-manifest-names-'));
    warn = console.warn;
    warnings = [];
    console.warn = (...args: unknown[]) => void warnings.push(args.map(String).join(' '));
  });
  afterEach(async () => {
    console.warn = warn;
    await fs.rm(root, { recursive: true, force: true });
  });

  async function catalogOver(manifestText: string): Promise<PluginCatalog> {
    const dir = await writePackage(path.join(root, 'pkg'), manifestText);
    const catalog = new PluginCatalog({
      manifestDir: path.join(root, 'none'),
      extraSources: () => [{ packageRoot: dir }],
    });
    await catalog.load();
    return catalog;
  }

  for (const c of CASES) {
    describe(c.label, () => {
      it('the control: the same manifest in the current spelling loads, and names nothing', async () => {
        const catalog = await catalogOver(manifest(c.kind, c.current));
        assert.equal(catalog.get(ID)?.plugin.id, ID, warnings.join('\n'));
        assert.equal(catalog.retiredManifestNameOf(ID), undefined);
      });

      it('upload: answers the named code with field, name and what to write', async () => {
        const service = new PackageUploadService({
          store: memoryStore(),
          catalog: new PluginCatalog({ manifestDir: path.join(root, 'none') }),
          packagesDir: path.join(root, 'packages'),
          limits: { maxBytes: 1024 * 1024, maxExtractedBytes: 4 * 1024 * 1024, maxEntries: 50 },
          hostDependencies: {},
          registry: new InMemoryInstalledRegistry(),
          log: () => undefined,
        });
        const result = (await service.ingest({
          fileBuffer: await buildZip({ 'manifest.yaml': manifest(c.kind, c.old), 'dist/plugin.js': ENTRY }),
          originalFilename: 'old-words.zip',
          uploadedBy: 'admin@example.com',
        })) as { ok: boolean; code?: string; message?: string; details?: unknown; params?: unknown };

        assert.equal(result.ok, false);
        assert.equal(result.code, `package.${c.reason}`, 'the named code, not package.manifest_invalid');
        assert.match(result.message ?? '', c.says);
        assert.deepEqual(result.details, { field: c.field });
        assert.deepEqual(result.params, {
          field: c.field,
          name: c.name,
          ...(c.renamedTo === undefined ? {} : { renamed_to: c.renamedTo }),
        });
      });

      it('load: the package is not an entry, the log and the catalog name what to change', async () => {
        const catalog = await catalogOver(manifest(c.kind, c.old));
        assert.equal(catalog.get(ID), undefined, 'never read as its successor');
        const kept = catalog.retiredManifestNameOf(ID);
        assert.equal(kept?.reason, c.reason);
        assert.equal(kept?.field, c.field);
        assert.equal(kept?.name, c.name);
        assert.equal(kept?.renamedTo, c.renamedTo);
        assert.equal(kept?.version, '1.0.0');
        assert.match(kept?.message ?? '', c.says);
        assert.ok(
          warnings.some((w) => w.includes('[catalog] skipped') && w.includes(`plugin '${ID}' is not loaded`) && c.says.test(w)),
          warnings.join('\n'),
        );
      });

      it('install: refused with the named code, not as an unknown plugin', async () => {
        const catalog = await catalogOver(manifest(c.kind, c.old));
        const service = new InstallService({ catalog, registry: new InMemoryInstalledRegistry(), vault: {} as never });
        for (const attempt of [() => service.assertInstallable(ID), () => service.create(ID)]) {
          assert.throws(attempt, (err: unknown) => {
            assert.ok(err instanceof InstallError);
            assert.equal(err.code, `install.${c.reason}`);
            assert.equal(err.status, 422);
            assert.match(err.message, c.says);
            assert.deepEqual(err.details, {
              field: c.field,
              name: c.name,
              ...(c.renamedTo === undefined ? {} : { renamed_to: c.renamedTo }),
            });
            return true;
          });
        }
      });

      it('boot: an installed plugin is recorded errored with manifest_name_retired and the message', async () => {
        const catalog = await catalogOver(manifest(c.kind, c.old));
        const registry = new InMemoryInstalledRegistry();
        await registry.register({
          id: ID,
          installed_version: '1.0.0',
          installed_at: '2026-11-01T00:00:00.000Z',
          status: 'active',
          config: { region: 'eu' },
        });
        const logs: string[] = [];
        const blocked = await blockRetiredAgentPlugins({ registry, catalog, log: (m) => logs.push(m) });

        assert.deepEqual(blocked, [ID]);
        const result = activationResultOf(registry.get(ID));
        assert.equal(result?.state, 'errored');
        assert.equal(result?.error_code, 'manifest_name_retired');
        assert.match(result?.error ?? '', c.says);
        assert.match(result?.error ?? '', /install a version with the corrected manifest, or uninstall it/);
        assert.deepEqual(registry.get(ID)?.config, { region: 'eu' }, 'its configuration stays for the corrected version');
        assert.ok(logs.some((m) => c.says.test(m)));

        // A reactivation (setup save) ends in the same named error.
        const reactivation = noRuntimeError(ID, catalog.get(ID)?.plugin.kind, catalog.retiredManifestNameOf(ID));
        assert.equal(classifyActivationError(reactivation), 'manifest_name_retired');
        assert.match(reactivation.message, c.says);
      });
    });
  }

  it('boot: an inactive plugin stays inactive, and a plugin blocked for another reason keeps its block', async () => {
    const catalog = await catalogOver(manifest('blueprint', blueprintBlock(['sub_agent'])));
    const registry = new InMemoryInstalledRegistry();
    await registry.register({ id: ID, installed_version: '1.0.0', installed_at: '2026-11-01T00:00:00.000Z', status: 'inactive', config: {} });
    assert.deepEqual(await blockRetiredAgentPlugins({ registry, catalog, log: () => undefined }), []);
    assert.equal(registry.get(ID)?.status, 'inactive');

    const other = new InMemoryInstalledRegistry();
    await other.register({ id: ID, installed_version: '1.0.0', installed_at: '2026-11-01T00:00:00.000Z', status: 'active', config: {} });
    await other.markActivationBlocked(ID, { message: 'two providers', code: 'provider_conflict' });
    assert.deepEqual(await blockRetiredAgentPlugins({ registry: other, catalog, log: () => undefined }), []);
    assert.equal(activationResultOf(other.get(ID))?.error_code, 'provider_conflict');
  });

  it('an upload of the corrected version lifts the block and starts the plugin without a restart', async () => {
    const store = memoryStore();
    const oldDir = await writePackage(path.join(root, 'packages', 'old'), manifest('blueprint', blueprintBlock(['sub_agent', 'persona_skill']), '0.9.0'));
    await store.register({
      id: ID,
      version: '0.9.0',
      path: oldDir,
      uploaded_at: '2026-11-01T00:00:00.000Z',
      uploaded_by: 'seed@example.com',
      sha256: 'a'.repeat(64),
      peers_missing: [],
      zip_bytes: 1,
      extracted_bytes: 1,
      file_count: 1,
    });
    const catalog = new PluginCatalog({
      manifestDir: path.join(root, 'none'),
      extraSources: () => store.list().map((p) => ({ packageRoot: p.path })),
    });
    await catalog.load();
    const registry = new InMemoryInstalledRegistry();
    await registry.register({ id: ID, installed_version: '0.9.0', installed_at: '2026-11-01T00:00:00.000Z', status: 'active', config: { region: 'eu' } });
    assert.deepEqual(await blockRetiredAgentPlugins({ registry, catalog, log: () => undefined }), [ID]);
    assert.equal(activationResultOf(registry.get(ID))?.error_code, 'manifest_name_retired');

    const started: string[] = [];
    const service = new PackageUploadService({
      store,
      catalog,
      packagesDir: path.join(root, 'packages'),
      limits: { maxBytes: 1024 * 1024, maxExtractedBytes: 4 * 1024 * 1024, maxEntries: 50 },
      hostDependencies: {},
      registry,
      onPackageReady: async (id: string) => void started.push(id),
      log: () => undefined,
    });
    const result = await service.ingest({
      fileBuffer: await buildZip({
        'manifest.yaml': manifest('blueprint', blueprintBlock(['helper', 'working_mode']), '1.0.0'),
        'dist/plugin.js': ENTRY,
      }),
      originalFilename: 'corrected.zip',
      uploadedBy: 'admin@example.com',
      confirmBlueprint: true,
    });

    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(catalog.get(ID)?.plugin.blueprint?.omits, ['helper', 'working_mode']);
    assert.equal(catalog.retiredManifestNameOf(ID), undefined);
    assert.deepEqual(started, [ID]);
    const entry = registry.get(ID);
    assert.equal(entry?.status, 'active');
    assert.equal(entry?.last_activation_error ?? null, null);
    assert.deepEqual(entry?.config, { region: 'eu' });
  });

  it('names nothing in a manifest that is unreadable for another reason, or of another kind', async () => {
    // An `blueprint:` block is only read for kind blueprint; the loader ignores it elsewhere.
    assert.equal(retiredManifestNameOf({ identity: { kind: 'tool' }, blueprint: { omits: ['sub_agent'] } }), undefined);
    assert.equal(retiredManifestNameOf({ identity: { kind: 'blueprint' }, blueprint: { omits: ['helper'] } }), undefined);
    assert.equal(retiredManifestNameOf(null), undefined);
    const file = path.join(root, 'manifest.yaml');
    await fs.writeFile(file, manifest('tool', blueprintBlock(['sub_agent'])));
    assert.equal((await loadManifestFromPath(file))?.plugin.id, ID, 'ignored block: the manifest loads as before');
  });
});
