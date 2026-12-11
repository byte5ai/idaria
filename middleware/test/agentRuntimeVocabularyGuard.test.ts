/**
 * Vocabulary guard: the code that runs an agent's turns is the agent runtime,
 * the deterministic layer below it is the management layer.
 *
 * The former word for both is gone from `middleware/src`,
 * `middleware/packages`, `middleware/test` and `middleware/assets`: from
 * identifiers, file and directory names, strings, comments, manifests and
 * model-facing text. This test fails when it comes back. It widens the guard
 * of spec 2042 §6 criterion 12, which only looked at prose shown to people.
 *
 * Two allow-lists, both complete and both with a reason per entry:
 *
 *   - FROZEN_IDS: plugin ids and npm package names that key stored data
 *     (installed plugins, grants, vault scopes, memory paths of plugin data).
 *     They are removed from a line before it is checked (also in the form a
 *     regular-expression literal needs, with the slash escaped), so they may
 *     appear anywhere; everything around them is still checked.
 *   - ALLOW_LIST: paths that still spell the former word, for history that is
 *     never rewritten and for the modules that refuse or move the retired
 *     names. An entry that no longer matches anything fails too, so the list
 *     cannot outlive its reasons.
 *
 * The second half pins the frozen ids themselves: a rename of one of them
 * would orphan stored data and has to fail here first.
 *
 * The patterns are assembled from parts so that this file does not match
 * itself.
 */

import { strict as assert } from 'node:assert';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import YAML from 'yaml';

import { AGENT_RUNTIME_PLUGIN_ID } from '../src/plugins/capabilityPlugins.js';

const MIDDLEWARE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCANNED_ROOTS = ['src', 'packages', 'test', 'assets'] as const;

const WORD = ['orchest', 'rator'].join('');
/** Any spelling: every case, plural, German plural, inside identifiers. */
const FORMER_WORD = new RegExp(WORD, 'i');

interface FrozenId {
  readonly id: string;
  readonly reason: string;
}

/** Longest first: an id that is a prefix of another must not eat its head. */
const FROZEN_IDS: readonly FrozenId[] = [
  {
    id: `@idaria/${WORD}-extras`,
    reason:
      'plugin id and npm name of the runtime extras: keys installed.json, agent_plugins, the grant tables and its vault scope',
  },
  {
    id: `@idaria/ui-${WORD}`,
    reason: 'plugin id of the canvas presentation plugin in byte5ai/idaria-ui-support: keys its installed entry, grants and vault scope',
  },
  {
    id: `@idaria/${WORD}`,
    reason:
      'plugin id and npm name of the agent runtime: keys installed.json, agent_plugins, the grant tables, the vault scope that holds the provider keys, and the module specifier uploaded plugins resolve',
  },
  {
    id: `@omadia/${WORD}`,
    reason: 'the same plugin id before the product was renamed; the instance migration tests map it on purpose',
  },
];

/** Build output and dependencies: not sources, and stale after a rename. */
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', '.turbo', 'coverage']);
const SKIPPED_FILE = /\.tsbuildinfo$/;
const TEXT_FILE = /\.(ts|tsx|mts|cts|js|mjs|cjs|json|jsonl|ya?ml|md|sql|sh|txt|snap|html|css)$/;

interface AllowedPath {
  /** Matched against the path relative to `middleware/`, with forward slashes. */
  readonly pattern: RegExp;
  readonly reason: string;
}

const ALLOW_LIST: readonly AllowedPath[] = [
  {
    pattern: /(^|\/)CHANGELOG\.md$/,
    reason: 'release history of a package; published entries are never rewritten',
  },
  {
    // Up to the last file of this wave (core 0162): a later migration that spells the old word is found.
    pattern: /\/migrations\/(?:00\d\d|01[0-5]\d|016[0-2])_[a-z0-9_]+\.sql$/,
    reason:
      'applied migrations are never edited; the renaming migrations (core 0162, routines 0016 and 0017) name the old values they move',
  },
  {
    pattern: /^src\/retiredAgentRuntimeEnv\.ts$/,
    reason: 'the one module that spells the retired environment variables, to refuse boot by name',
  },
  {
    pattern: /^packages\/harness-agent-runtime\/src\/retiredConfigKeys\.ts$/,
    reason: 'the one module that spells the retired config keys of the agent runtime, to refuse activation by name',
  },
  {
    pattern: /^packages\/harness-agent-runtime\/src\/registry\/retiredCoreLedger\.ts$/,
    reason: 'the one module that spells the former name of the core migration ledger, to move the table before it is read',
  },
  {
    pattern: /^packages\/harness-memory\/src\/retiredSeedTrees\.ts$/,
    reason: 'the one module that spells the retired per-agent seed folder, to refuse seeding by name',
  },
  {
    pattern: /^packages\/harness-knowledge-graph-neon\/src\/agentRuntimeNamesBackfill\.ts$/,
    reason: 'the one module that spells the former stored values of the knowledge graph, to move them in the background',
  },
  {
    pattern: /^src\/platform\/kernelSqlRelations\.ts$/,
    reason:
      'the settings table of migration 0001 stays protected from plugin SQL while applied migrations still name it',
  },
  {
    pattern: /^packages\/harness-agent-runtime\/src\/registry\/configStore\.ts$/,
    reason: 'names the applied migration file 0001 that created its tables; the file name is recorded in every ledger',
  },
  {
    pattern: /^test\/(agentBlueprint|agentIdentityStore|chatMessages|managementLayerTables|turnUploadStore)\.pg\.test\.ts$/,
    reason: 'apply the applied migration file 0001 by its name, or assert on the settings table it created and 0081 dropped',
  },
  {
    pattern: /^test\/agentRuntimeRenameMigration\.pg\.test\.ts$/,
    reason: 'builds the old-shaped rows that core 0162, routines 0016 and 0017 and the knowledge-graph backfill move',
  },
];

function* walk(directory: string): Generator<string> {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) yield* walk(path.join(directory, entry.name));
    } else if (entry.isFile() && !SKIPPED_FILE.test(entry.name)) {
      yield path.join(directory, entry.name);
    }
  }
}

/** A frozen id as it has to be written inside a regular-expression literal. */
const inRegExp = (id: string): string => id.replace('/', '\\/');

function withoutFrozenIds(text: string): string {
  let rest = text;
  for (const { id } of FROZEN_IDS) rest = rest.split(id).join('').split(inRegExp(id)).join('');
  return rest;
}

interface Hit {
  readonly file: string;
  readonly where: string;
}

function scan(): { hits: Hit[]; allowedUsed: Set<AllowedPath>; frozenUsed: Set<string> } {
  const hits: Hit[] = [];
  const allowedUsed = new Set<AllowedPath>();
  const frozenUsed = new Set<string>();
  for (const root of SCANNED_ROOTS) {
    for (const absolute of walk(path.join(MIDDLEWARE_ROOT, root))) {
      const file = path.relative(MIDDLEWARE_ROOT, absolute).split(path.sep).join('/');
      const found: string[] = [];
      if (FORMER_WORD.test(file)) found.push('file name');
      if (TEXT_FILE.test(file)) {
        const text = readFileSync(absolute, 'utf8');
        if (FORMER_WORD.test(text)) {
          for (const { id } of FROZEN_IDS) if (text.includes(id)) frozenUsed.add(id);
          for (const [index, line] of text.split('\n').entries()) {
            if (FORMER_WORD.test(withoutFrozenIds(line))) found.push(`line ${String(index + 1)}: ${line.trim().slice(0, 140)}`);
          }
        }
      }
      if (found.length === 0) continue;
      const allowed = ALLOW_LIST.find((entry) => entry.pattern.test(file));
      if (allowed) allowedUsed.add(allowed);
      else for (const where of found.slice(0, 5)) hits.push({ file, where });
    }
  }
  return { hits, allowedUsed, frozenUsed };
}

describe('the former word for the agent runtime stays out of the code', () => {
  const { hits, allowedUsed, frozenUsed } = scan();

  it('no file outside the allow-lists spells the former word', () => {
    assert.deepEqual(
      hits.map((hit) => `${hit.file} — ${hit.where}`),
      [],
      'Say "agent runtime" (the code that runs an agent\'s turns), "management layer" (routing, configuration, memory scoping, ' +
        'migrations) or "agent". If the match is history, add the path to ALLOW_LIST with its reason.',
    );
  });

  it('every allow-list entry still has a file that needs it', () => {
    const unused = ALLOW_LIST.filter((entry) => !allowedUsed.has(entry)).map((entry) => `${String(entry.pattern)} (${entry.reason})`);
    assert.deepEqual(unused, [], 'remove the allow-list entries nothing needs any more');
  });

  it('every frozen id is still used', () => {
    assert.deepEqual(
      FROZEN_IDS.filter(({ id }) => !frozenUsed.has(id)).map(({ id }) => id),
      [],
      'remove the frozen ids nothing spells any more',
    );
  });

  it('the pattern catches every spelling the code used, and nothing of the words that only share a stem', () => {
    const cap = WORD[0]!.toUpperCase() + WORD.slice(1);
    for (const spelling of [
      WORD,
      cap,
      `${WORD}s`,
      WORD.toUpperCase(),
      `${cap}en`,
      `multi_${WORD}_unavailable`,
      `build${cap}ForAgent`,
      `harness-${WORD}`,
      `${WORD}-extras`,
      `ui-${WORD}`,
      `/memories/${WORD}s/mira`,
      `${WORD.toUpperCase()}_MODEL`,
    ]) {
      assert.ok(FORMER_WORD.test(withoutFrozenIds(`x ${spelling} y`)), spelling);
    }
    for (const fine of ['orchestration', 'orchestrates', 'ORCHESTRATES', 'Orchestrierung', 'agent runtime', 'AgentRuntimeRegistry']) {
      assert.ok(!FORMER_WORD.test(fine), fine);
    }
    // A frozen id is allowed, what stands around it is not.
    assert.ok(!FORMER_WORD.test(withoutFrozenIds(`import x from '${FROZEN_IDS[2]!.id}/dist/agentRuntime.js'`)));
    assert.ok(FORMER_WORD.test(withoutFrozenIds(`import x from '${FROZEN_IDS[2]!.id}/dist/${WORD}.js'`)));
    assert.ok(!FORMER_WORD.test(withoutFrozenIds(`${FROZEN_IDS[0]!.id} and ${FROZEN_IDS[1]!.id}`)));
    assert.ok(!FORMER_WORD.test(withoutFrozenIds(`assert.match(message, /${inRegExp(FROZEN_IDS[0]!.id)} failed/)`)));
  });
});

describe('the frozen plugin ids and vault scopes keep their strings', () => {
  const read = (relative: string): string => readFileSync(path.join(MIDDLEWARE_ROOT, relative), 'utf8');
  const manifestId = (relative: string): unknown =>
    (YAML.parse(read(relative)) as { identity?: { id?: unknown } }).identity?.id;
  const packageName = (relative: string): unknown => (JSON.parse(read(relative)) as { name?: unknown }).name;

  const RUNTIME = FROZEN_IDS[2]!.id;
  const EXTRAS = FROZEN_IDS[0]!.id;
  const UI = FROZEN_IDS[1]!.id;

  it('the agent runtime: plugin id, npm name, and the constants the kernel keys stored data by', () => {
    assert.equal(manifestId('packages/harness-agent-runtime/manifest.yaml'), RUNTIME);
    assert.equal(packageName('packages/harness-agent-runtime/package.json'), RUNTIME);
    assert.equal(AGENT_RUNTIME_PLUGIN_ID, RUNTIME);
    // The id the first boot installs the plugin under and seeds its vault scope with.
    assert.match(read('src/plugins/bootstrap.ts'), new RegExp(`const AGENT_RUNTIME_TOOL_ID = '${RUNTIME}';`));
    // The vault scope the provider keys are read from.
    assert.match(read('src/index.ts'), new RegExp(`const AGENT_RUNTIME_SECRET_SOURCE = '${RUNTIME}';`));
    assert.match(read('src/issues/issuesRouter.ts'), new RegExp(`const AGENT_RUNTIME_ID = '${RUNTIME}';`));
  });

  it('the runtime extras: plugin id, npm name and the bootstrap constant', () => {
    assert.equal(manifestId('packages/harness-agent-runtime-extras/manifest.yaml'), EXTRAS);
    assert.equal(packageName('packages/harness-agent-runtime-extras/package.json'), EXTRAS);
    assert.match(read('src/plugins/bootstrap.ts'), new RegExp(`const AGENT_RUNTIME_EXTRAS_TOOL_ID = '${EXTRAS}';`));
  });

  it('the canvas presentation plugin: the id the kernel mirrors provider keys to and resolves a repository for', () => {
    assert.match(read('src/plugins/bootstrap.ts'), new RegExp(`const UI_SUPPORT_TOOL_ID = '${UI}';`));
    assert.match(read('src/plugins/packagelessEntries.ts'), new RegExp(`'${UI}': 'byte5ai/idaria-ui-support'`));
  });

  it('the directories around the frozen ids are renamed: the id is all that is left of the word', () => {
    const directories = readdirSync(path.join(MIDDLEWARE_ROOT, 'packages'));
    assert.ok(directories.includes('harness-agent-runtime'));
    assert.ok(directories.includes('harness-agent-runtime-extras'));
    assert.deepEqual(directories.filter((name) => FORMER_WORD.test(name)), []);
  });
});
