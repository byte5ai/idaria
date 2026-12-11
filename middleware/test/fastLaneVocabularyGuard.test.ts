import { strict as assert } from 'node:assert';
import { readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

// Glossary rename of 2026-12-11 — the lane that answers a turn without the
// full agent loop is the `fast lane`. Before that the code said `fast path`.
// The cut was hard (no alias, no second read), so this guard fails when the
// old spelling comes back in `middleware/src`, `middleware/packages` or
// `middleware/test`.
//
// Two rules. The identifier forms (`fastPath`, `fast_path`, `fast-path`,
// `fastpath`, any case, and the German `Schnellpfad`) only ever meant the
// feature and are forbidden everywhere. The two words `fast path` are also
// plain English for "the branch that returns early"; those comments stay, in
// the files listed under FALSE_FRIENDS.
//
// What keeps its old name on purpose is listed in FROZEN and pinned below.

const HERE = dirname(fileURLToPath(import.meta.url));
const MIDDLEWARE = join(HERE, '..');
const ROOTS = ['src', 'packages', 'test'] as const;

const SCANNED = /\.(ts|tsx|mts|mjs|js|json|md|sql|ya?ml)$/;
const SKIPPED_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage', '.turbo']);

const IDENTIFIER = /fast[_-]?path|schnellpfad/i;
const TWO_WORDS = /fast path/i;

/**
 * Names that stay. Each is removed from a line before the rules look at it,
 * so the name is allowed and anything else on the line is still checked.
 */
const FROZEN: ReadonlyArray<{ readonly name: string; readonly reason: string }> = [
  {
    name: '@idaria/fast-path',
    reason:
      'plugin id and npm package name: installed.json, the vault namespace, plugin_migrations, agent grants and ' +
      'sister repos (depends_on) key on it; renaming it is a data migration of its own',
  },
  {
    name: 'fastpath/plans.json',
    reason: 'memory path of the learned plans: the memory store is itself a plugin, so nothing can move the file before the plugin reads it',
  },
  {
    name: 'fastpath/answer-cache.json',
    reason: 'memory path of the answer cache, same reason',
  },
];

/** Files that may carry the old spelling, each with the reason. A path ending in `/` allows the directory. */
const ALLOWED: Readonly<Record<string, string>> = {
  // History: applied migration files are never edited.
  'migrations/': 'core migration series (0096 describes the step from the fast path to the agent fast lane)',
  'packages/plugin-api/CHANGELOG.md': 'released entries name the feature as it was called then',
  // The cut itself: code and tests that name the retired spelling to refuse or move it.
  'packages/harness-plugin-fast-lane/src/retiredConfigKeys.ts': 'refuses the retired setup keys by name',
  'src/plugins/fastLaneStoredConfig.ts': 'moves the retired setup keys of the stored configuration',
  'src/plugins/archetypeManifest.ts': 'refuses the retired omission value by name',
  'test/fastLaneVocabularyGuard.test.ts': 'this guard',
};

/**
 * `fast path` as plain English for an early return. Matched by file name, not
 * by path, so the entry survives when another rename moves a directory.
 */
const FALSE_FRIENDS: Readonly<Record<string, string>> = {
  'migrator.ts': 'a migration runner returns early when nothing is pending',
  'neonKnowledgeGraph.ts': 'identity lookup that needs no write',
  'inMemoryKnowledgeGraph.ts': 'identity lookup that needs no write',
  'authSetup.ts': 'setup status without a database read',
  'setupRoute.test.ts': 'tests that',
  'publicMcpServer.ts': 'Content-Length check before the body is read',
  'publicMcpEndpoint.e2e.test.ts': 'tests that',
  'promptMask.ts': 'nothing to mask',
  'privacyCustomTermsAndIdnum.test.ts': 'detector list without custom terms',
  'memoryNoteSurrogates.ts': 'no surrogate in the text',
  'mcpSourceClient.ts': 'entry found on the first page',
  'index.ts': 'agent registry reload with an empty plan (packages/harness-agent-runtime/src/registry)',
  'orchestrator.ts': 'the hardcoded memory-tool dispatch (issue #474)',
  'pluginToolsReadyGate.test.ts': 'tests that dispatch',
  'slice1bUserCluster.test.ts': 'known identity at login',
  'channelIdentityAuthSubject.pg.test.ts': 'known identity at login',
  'channelIdentityRouting.test.ts': 'known identity at login',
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

/** A frozen name counts only as a whole name: `@idaria/fast-path-extras` is not the frozen id. */
const FROZEN_PATTERNS = FROZEN.map(({ name }) => new RegExp(`${name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}(?![\\w-])`, 'g'));

function withoutFrozen(line: string): string {
  return FROZEN_PATTERNS.reduce((rest, pattern) => rest.replace(pattern, ''), line);
}

function findings(path: string, text: string): string[] {
  const hits: string[] = [];
  const friend = basename(path) in FALSE_FRIENDS;
  text.split('\n').forEach((raw, index) => {
    const line = withoutFrozen(raw);
    const match = IDENTIFIER.exec(line) ?? (friend ? null : TWO_WORDS.exec(line));
    if (match) hits.push(`${path}:${String(index + 1)} ${match[0]}`);
  });
  return hits;
}

function read(path: string): string {
  return readFileSync(join(MIDDLEWARE, path), 'utf8');
}

describe('glossary — the fast path is spelled fast lane', () => {
  it('no old spelling is left outside the allow-list', () => {
    const hits = scannedFiles()
      .filter((path) => !isAllowed(path))
      .flatMap((path) => findings(path, read(path)));
    assert.deepEqual(hits, [], 'say fast lane, or add a false friend with its reason');
  });

  it('no file or directory carries the old name', () => {
    const named = scannedFiles().filter((path) => !path.startsWith('migrations/') && IDENTIFIER.test(path));
    assert.deepEqual(named, []);
  });

  it('every allow-list entry and every false friend still exists and still needs its place', () => {
    const files = scannedFiles();
    for (const entry of Object.keys(ALLOWED)) {
      const covered = files.filter((path) => (entry.endsWith('/') ? path.startsWith(entry) : path === entry));
      assert.ok(covered.length > 0, `${entry}: nothing to allow, remove the entry`);
      if (entry === 'test/fastLaneVocabularyGuard.test.ts') continue;
      const used = covered.some((path) => read(path).split('\n').some((line) => IDENTIFIER.test(withoutFrozen(line)) || TWO_WORDS.test(line)));
      assert.ok(used, `${entry}: no old name inside, remove the entry`);
    }
    for (const name of Object.keys(FALSE_FRIENDS)) {
      const used = files.some((path) => basename(path) === name && !isAllowed(path) && TWO_WORDS.test(read(path)));
      assert.ok(used, `${name}: no file of that name says "fast path", remove the entry`);
    }
  });

  it('the rules catch the old spelling and leave the false friends alone', () => {
    const old = [
      "import { createFastPathService } from './service.js';",
      "const svc = ctx.services.get<FastLaneService>('fastPath');",
      "omits: ['fast_path']",
      'fast_path_tools: ""',
      'if (done.fastPathDecision) render(done.fastPathDecision);',
      "taskId: 'fast-path.gate'",
      'const FAST_PATH_SERVICE = 1;',
      "await memory.read('fastpath/other.json')",
      '// the fast path answers this turn',
      'de: "Tools für den Schnellpfad"',
      "import x from '@idaria/fast-path-extras';",
    ];
    for (const line of old) assert.equal(findings('src/x.ts', line).length, 1, line);

    const fine = [
      "import { createFastLaneService } from '@idaria/fast-path';",
      "const PLANS_PATH = 'fastpath/plans.json';",
      "const CACHE_PATH = 'fastpath/answer-cache.json';",
      "omits: ['fast_lane']",
      '// the fast lane answers this turn',
      '// a fast, pathless lookup',
    ];
    for (const line of fine) assert.deepEqual(findings('src/x.ts', line), [], line);

    // The two words are plain English in a listed file; an identifier is not, anywhere.
    assert.deepEqual(findings('src/auth/migrator.ts', '// Fast path: nothing pending.'), []);
    assert.equal(findings('src/auth/migrator.ts', 'const fastPath = true;').length, 1);
    assert.equal(findings('src/other.ts', '// Fast path: nothing pending.').length, 1);
  });
});

describe('glossary — fast lane names that stay', () => {
  it('each frozen name has a reason and is still in use', () => {
    const files = scannedFiles().filter((path) => path !== 'test/fastLaneVocabularyGuard.test.ts');
    for (const { name, reason } of FROZEN) {
      assert.ok(reason.length > 20, name);
      assert.ok(files.some((path) => read(path).includes(name)), `${name}: no longer used, remove it from FROZEN`);
    }
  });

  it('the plugin keeps its id and package name, in a directory that carries the new name', () => {
    const dir = 'packages/harness-plugin-fast-lane';
    const pkg = JSON.parse(read(`${dir}/package.json`)) as { name: string };
    assert.equal(pkg.name, '@idaria/fast-path');
    assert.match(read(`${dir}/manifest.yaml`), /^\s*id: "?@idaria\/fast-path"?\s*$/m);
  });

  it('the service, the omission value and the setup keys carry the new name', () => {
    const manifest = read('packages/harness-plugin-fast-lane/manifest.yaml');
    assert.match(manifest, /fastLane@1/);
    assert.match(manifest, /key: "fast_lane_tools"/);
    assert.match(read('src/plugins/archetypeManifest.ts'), /'fast_lane'/);
  });

  it('the learned plans and the answer cache stay at their memory paths', () => {
    assert.match(read('packages/harness-plugin-fast-lane/src/learnedPlanStore.ts'), /'fastpath\/plans\.json'/);
    assert.match(read('packages/harness-plugin-fast-lane/src/answerCache.ts'), /'fastpath\/answer-cache\.json'/);
  });
});
