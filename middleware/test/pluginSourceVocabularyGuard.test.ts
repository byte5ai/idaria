import { strict as assert } from 'node:assert';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

// Glossary rename of 2026-12-11 — what the store is fed from is a `plugin
// source`, and where MCP servers are looked up is an `MCP source`. Before
// that the code said `registry` for both and, in places, `hub`. The cut was
// hard, so this guard fails when the old spelling comes back in
// `middleware/src`, `middleware/packages` or `middleware/test`.
//
// `registry` has many meanings that stay: the installed-plugin registry, the
// service, tool, route, channel and sandbox registries, the agent registry of
// the orchestrator, the embedding client registry. `hub` has too: the
// conversation message and event hubs, and `Hub` as the proper name of the
// public plugin source. The guard therefore does not forbid the words. It
// forbids the identifiers, literals, routes and stored names that only the
// plugin-source and MCP-source meaning ever had.

const HERE = dirname(fileURLToPath(import.meta.url));
const MIDDLEWARE = join(HERE, '..');
const ROOTS = ['src', 'packages', 'test'] as const;

const SCANNED = /\.(ts|tsx|mts|mjs|js|json|md|sql|ya?ml)$/;
const SKIPPED_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage', '.turbo']);

interface Rule {
  readonly name: string;
  readonly pattern: RegExp;
}

const RULES: readonly Rule[] = [
  {
    name: 'plugin source type',
    pattern:
      /\bRegistry(?:Client|ClientDeps|Error|FetchError|ListResult|ConfigEntry|ConfigStore|ConfigError|SettingsKV|IndexV1|PluginEntry|VersionEntry|ManifestSummary|Status)\b|\bResolvedRegistryPlugin\b|\bStoredRegistry\b|\b(?:VaultBacked|InMemory)Registry(?:Config|Settings)/,
  },
  {
    name: 'plugin source function',
    pattern:
      /\b(?:seedRegistriesOnFirstBoot|addRegistryCapabilityProviders|createAdminRegistriesRouter|createRegistryInstallRouter|parseRegistryUrls|registrySeedFromEnv|listRegistryPlugins|hasRegistries|registryNames|setRegistries|registryEntryToPlugin|resolveRegistryEntry|enrichWithRegistry|installFromRegistry)\b/,
  },
  { name: 'environment variable or constant', pattern: /\bREGISTRY_(?:URLS|FETCH_TIMEOUT_MS|VAULT_OWNER)\b|\bDEFAULT_REGISTRY\b|\bSETTING_REGISTRY_LIST\b/ },
  { name: 'route', pattern: /\/admin\/registries|\/install\/registry|\/mcp-registries|from-registry/ },
  {
    name: 'error or audit code',
    pattern: /\bregistry_(?:install|config)\b|['"]registry\.[a-z_]+['"]|\b(?:no_registries|invalid_registry|mcp_registry_\w+|registry_create|registry_delete)\b/,
  },
  { name: 'stored prefix or audit target', pattern: /['"`]registry:(?=[$A-Za-z<])|mcp-registry:/ },
  { name: 'log prefix', pattern: /\[registry\]/ },
  { name: 'origin literal', pattern: /\b(?:source|origin|scope)['"]?\s*(?:[:=]=*|!==?)\s*['"]registry['"]|['"]catalog['"]\s*\|\s*['"]registry['"](?!\s*\|)/ },
  { name: 'MCP source symbol', pattern: /(?<!Search)McpRegistr(?:y|ies)|\bmcpRegistr(?:y|ies)|\bisHttpRegistryUrl\b/ },
  { name: 'MCP source stored name', pattern: /\bmcp_registr(?:y|ies)\b|\bregistry_id\b|\bregistryId\b/ },
  { name: 'file name', pattern: /\/(?:registryClient|registryConfigStore|registryCapabilityProviders|adminRegistries|registryInstall|registry-v1|mcpRegistryClient|mcpRegistrySecretService)\.(?:js|ts)\b/ },
  { name: 'prose', pattern: /(?<!installed-)\b[Pp]lugin[- ]registr(?:y|ies)|[Rr]emote[- ]registr(?:y|ies)|\bregistry index\b|\bhub[- ]only\b|\bhub install/ },
];

/**
 * Names that stay. Each is removed from a line before the rules look at it,
 * so the name is allowed and anything else on the line is still checked.
 */
const FROZEN: ReadonlyArray<{ readonly name: string; readonly reason: string }> = [
  { name: '__registries__', reason: 'vault owner of the tokens of private plugin sources; renaming it means moving secrets in every instance vault' },
  { name: '@idaria/mcp-registry', reason: 'vault namespace of the tokens of private MCP sources, same reason' },
  { name: '/registry/index.json', reason: 'hub wire format: the path every published plugin source serves its index at' },
  { name: '/registry/mcp-catalog.json', reason: 'hub wire format: the path of the curated MCP catalog' },
  { name: 'registry.idaria.ai', reason: 'registered host of the idaria Hub, stored as the URL of the default source in every instance' },
  { name: 'registry.modelcontextprotocol.io', reason: 'host of a third party' },
  { name: 'registry.smithery.ai', reason: 'host of a third party' },
  { name: 'io.modelcontextprotocol.registry/official', reason: 'metadata key of the official MCP registry API' },
];

/** Files that may carry an old name, each with the reason. A path ending in `/` allows the directory. */
const ALLOWED: Readonly<Record<string, string>> = {
  // History: applied migration files are never edited; 0159 names the old objects to rename them.
  'migrations/': 'core migration series (applied files and the rename 0159)',
  // The cut itself: code and tests that name the retired spelling to refuse or move it.
  'src/retiredPluginSourceEnv.ts': 'refuses the retired environment variables by name',
  'src/plugins/pluginSourceStoredNames.ts': 'moves the retired settings key and the retired uploaded_by prefix',
  'src/platform/kernelSqlRelations.ts': 'the old relation name stays protected from plugins',
  'test/sourceRenameMigration.pg.test.ts': 'seeds registry-shaped rows for migration 0159',
  'test/pluginSourceStoredNames.test.ts': 'seeds old-shaped stored names',
  'test/pluginSourceVocabularyGuard.test.ts': 'this guard',
  'test/rebrand/migrateInstance.pg.test.ts': 'seeds an instance of the time before the rebrand, which holds the list under the old settings key',
  // False friends.
  'test/turnDateFallback2379.test.ts': '`mcpRegistry` is a local McpToolRegistry fixture',
  'packages/harness-agent-runtime/src/registry/applyDiff.ts': '`[registry]` is the log prefix of the agent registry',
};

function isAllowed(path: string): boolean {
  return Object.keys(ALLOWED).some((entry) => (entry.endsWith('/') ? path.startsWith(entry) : path === entry));
}

function walk(dir: string, out: string[]): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) walk(join(dir, entry.name), out);
    } else if (SCANNED.test(entry.name)) {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

function scannedFiles(): string[] {
  return [...ROOTS, 'migrations']
    .flatMap((root) => walk(join(MIDDLEWARE, root), []))
    .map((abs) => relative(MIDDLEWARE, abs).split(sep).join('/'));
}

function withoutFrozen(line: string): string {
  return FROZEN.reduce((rest, { name }) => rest.split(name).join(''), line);
}

function findings(path: string, text: string): string[] {
  const hits: string[] = [];
  text.split('\n').forEach((raw, index) => {
    const line = withoutFrozen(raw);
    for (const rule of RULES) {
      const match = rule.pattern.exec(line);
      if (match) hits.push(`${path}:${String(index + 1)} ${rule.name}: ${match[0]}`);
    }
  });
  return hits;
}

function read(path: string): string {
  return readFileSync(join(MIDDLEWARE, path), 'utf8');
}

describe('glossary — the plugin registry is spelled plugin source, the MCP registry MCP source', () => {
  it('no old identifier, literal, route or stored name is left outside the allow-list', () => {
    const hits = scannedFiles()
      .filter((path) => !isAllowed(path))
      .flatMap((path) => findings(path, read(path)));
    assert.deepEqual(hits, [], 'say plugin source / MCP source, or add a false friend to ALLOWED with its reason');
  });

  it('no file carries an old name', () => {
    const named = scannedFiles().filter(
      (path) => !path.startsWith('migrations/') && /(?:^|\/)(?:registry(?:Client|Config|Resilience|InstallMerge|CapabilityProviders|SetupProfile|Install)|adminRegistries|mcpRegistry|registry-v1)/.test(path),
    );
    assert.deepEqual(named, []);
  });

  it('every allow-list entry still exists and still needs its place', () => {
    const files = scannedFiles();
    for (const entry of Object.keys(ALLOWED)) {
      const covered = files.filter((path) => (entry.endsWith('/') ? path.startsWith(entry) : path === entry));
      assert.ok(covered.length > 0, `${entry}: nothing to allow, remove the entry`);
      if (entry === 'test/pluginSourceVocabularyGuard.test.ts') continue;
      const used = covered.some((path) => findings(path, read(path)).length > 0);
      assert.ok(used, `${entry}: no old name inside, remove the entry`);
    }
  });

  it('the rules catch the old spelling and leave the false friends alone', () => {
    const old = [
      "import { RegistryClient, RegistryFetchError } from './registryClient.js';",
      'const store = new VaultBackedRegistryConfigStore({ settings, vault });',
      'await seedRegistriesOnFirstBoot(store, env, log);',
      'if (!client.hasRegistries()) return [];',
      'REGISTRY_URLS: z.string().optional(),',
      "await settings.get('registry.list')",
      "app.use('/api/v1/admin/registries', router);",
      "await k.post(`/api/v1/install/registry/${id}`, {});",
      "router.post('/mcp-servers/from-registry', handler);",
      "res.status(502).json({ code: 'registry_install.registry_unavailable' });",
      "audit({ action: 'registry.create', target: `registry:${name}` });",
      "uploaded_by: `registry:${name}`,",
      "log('[registry] index fetched');",
      "providers.push({ ...entry, source: 'registry' });",
      "readonly source?: 'catalog' | 'registry';",
      'const client = new McpRegistryClient(config);',
      'SELECT * FROM mcp_registries ORDER BY created_at',
      'registryId: row.registry_id ?? null,',
      '// fetched from the remote registry',
      '// served from the plugin registry',
      '// a hub-only entry has no local manifest',
    ];
    for (const line of old) assert.ok(findings('src/x.ts', line).length > 0, line);

    const fine = [
      'for (const installed of registry.list()) {',
      'const registry = new InMemoryInstalledRegistry();',
      'serviceRegistry.provide(name, impl);',
      "router.get('/registries', (_req, res) => res.json(counts));",
      'const client = resolveRegistryClient(model);',
      "allowedTools: ['SearchMcpRegistry'],",
      "return { ok: false, reason: 'registry_unavailable' };",
      "deps: Pick<BootstrapDeps, 'catalog' | 'registry' | 'log'>,",
      'deps.log(`registry: orchestrator for "${slug}" hydrated`);',
      "const added = logged.find((l) => l.msg === 'registry: agent added');",
      '// `registry.remove` runs after the deactivate',
      'const registryClient = registry.clientFor(model);',
      '// reaches into the installed-plugin registry',
      "const VAULT_OWNER = '__registries__';",
      "const NAMESPACE = '@idaria/mcp-registry';",
      "const INDEX_PATH = '/registry/index.json';",
      "url: 'https://registry.idaria.ai',",
      'registry_type: pkg.registry_type ?? pkg.registryType,',
      'conversationMessageHub.publish(event);',
      '// a Hub install goes through the same ingest',
      'const client = new PluginSourceClient({ sources });',
      'SELECT * FROM mcp_sources ORDER BY created_at',
    ];
    for (const line of fine) assert.deepEqual(findings('src/x.ts', line), [], line);
  });
});

describe('glossary — plugin source names that stay', () => {
  it('each frozen name has a reason and is still in use', () => {
    const files = scannedFiles().filter((path) => path !== 'test/pluginSourceVocabularyGuard.test.ts');
    for (const { name, reason } of FROZEN) {
      assert.ok(reason.length > 15, name);
      assert.ok(files.some((path) => !path.startsWith('migrations/') && read(path).includes(name)), `${name}: no longer used, remove it from FROZEN`);
    }
  });

  it('the vault owners and the hub wire format are spelled where the kernel reads them', () => {
    assert.match(read('src/plugins/pluginSourceConfigStore.ts'), /PLUGIN_SOURCE_VAULT_OWNER = '__registries__'/);
    assert.match(read('src/plugins/pluginSourceConfigStore.ts'), /url: 'https:\/\/registry\.idaria\.ai'/);
    assert.match(read('src/services/mcpSourceSecretService.ts'), /'@idaria\/mcp-registry'/);
    assert.match(read('src/plugins/pluginSourceClient.ts'), /'\/registry\/index\.json'/);
    assert.match(read('src/services/mcpCuratedCatalog.ts'), /'\/registry\/mcp-catalog\.json'/);
    // The index names its publisher under the key `registry`.
    assert.match(read('src/api/plugin-source-v1.ts'), /^\s+registry: \{/m);
  });

  it('the third-party MCP registry API keeps its field names', () => {
    const client = read('src/services/mcpSourceClient.ts');
    for (const name of ['registry_type', 'registryType', 'io.modelcontextprotocol.registry/official']) {
      assert.ok(client.includes(name), name);
    }
  });
});
