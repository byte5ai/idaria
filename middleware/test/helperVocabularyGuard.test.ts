/**
 * ADR 0462 — vocabulary guard: what one agent runs inside itself is a helper.
 *
 * The two former words (the one with "sub", and the one that put "internal" in
 * front of the new word) are gone
 * from `middleware/src`, `middleware/packages` and `middleware/test`: from
 * identifiers, file names, strings, comments and model-facing text. This test
 * fails when one comes back.
 *
 * The allow-list below is the complete set of places that still spell a
 * former word, each for a stated reason: history that is never rewritten, the
 * modules that refuse the retired names, and a third-party concept that only
 * shares the word. An entry that no longer matches anything fails too, so the
 * list cannot outlive its reasons.
 *
 * The patterns are assembled from parts so that this file does not match
 * itself.
 */

import { strict as assert } from 'node:assert';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const MIDDLEWARE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCANNED_ROOTS = ['src', 'packages', 'test'] as const;

/** Any spelling of the former word: joined, hyphen, underscore or space, any case. */
const FORMER_WORD = new RegExp(['sub', '[-_ ]?', 'agent'].join(''), 'i');
/** The new word with "internal" in front, any spelling; the glossary retires it with the other. */
const FORMER_QUALIFIER = new RegExp(['internal', '[-_ ]?', 'helper'].join(''), 'i');

/** Build output and dependencies: not sources, and stale after a rename. */
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', '.turbo', 'coverage']);
const SKIPPED_FILE = /\.tsbuildinfo$/;
const TEXT_FILE = /\.(ts|tsx|mts|cts|js|mjs|cjs|json|ya?ml|md|sql|sh|txt|snap|html|css)$/;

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
    pattern: /\/migrations\/\d{4}_[a-z0-9_]+\.sql$/,
    reason:
      'applied migrations are never edited; the renaming migrations (core 0153, knowledge-graph 0042) name the old objects and values they move',
  },
  {
    pattern: /^src\/plugins\/retiredPluginPermissions\.ts$/,
    reason: 'the one module that spells the retired manifest permission and ctx accessor, to refuse them by name',
  },
  {
    pattern: /^src\/retiredHelperEnv\.ts$/,
    reason: 'the one module that spells the retired environment variables, to refuse boot by name',
  },
  {
    pattern: /^packages\/harness-agent-runtime\/src\/retiredConfigKeys\.ts$/,
    reason: 'the one module that spells the retired agent runtime config key, to refuse activation by name',
  },
  {
    pattern: /^packages\/harness-agent-runtime\/src\/cliSpawnGate\.ts$/,
    reason: "the Claude Code CLI's own tool name on the deny list and the comment about it: a third-party concept",
  },
  {
    pattern: /^src\/plugins\/archetypeManifest\.ts$/,
    reason: 'the renamed archetype omission, spelled once to reject a manifest that still names it',
  },
  {
    pattern: /^test\/retiredManifestNames\.test\.ts$/,
    reason: 'feeds manifests with the retired names in to prove upload, install and boot refuse them by name',
  },
  {
    pattern: /^src\/platform\/kernelSqlRelations\.ts$/,
    reason: 'the old relation name stays protected from plugin SQL while migration 0003 still creates it',
  },
  {
    pattern: /^test\/mcpDelegationBackfillMigration\.pg\.test\.ts$/,
    reason: 'asserts the column list of migration 0003 as that file wrote it',
  },
  {
    pattern: /^test\/helperRenameMigration\.pg\.test\.ts$/,
    reason: 'builds the old-shaped rows and objects that migration 0153 and 0042 move',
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

interface Hit {
  readonly file: string;
  readonly where: string;
}

function scan(): { hits: Hit[]; allowedUsed: Set<AllowedPath> } {
  const hits: Hit[] = [];
  const allowedUsed = new Set<AllowedPath>();
  for (const root of SCANNED_ROOTS) {
    for (const absolute of walk(path.join(MIDDLEWARE_ROOT, root))) {
      const file = path.relative(MIDDLEWARE_ROOT, absolute).split(path.sep).join('/');
      const found: string[] = [];
      if (FORMER_WORD.test(file) || FORMER_QUALIFIER.test(file)) found.push('file name');
      if (TEXT_FILE.test(file)) {
        const lines = readFileSync(absolute, 'utf8').split('\n');
        for (const [index, line] of lines.entries()) {
          if (FORMER_WORD.test(line) || FORMER_QUALIFIER.test(line)) found.push(`line ${String(index + 1)}: ${line.trim().slice(0, 140)}`);
        }
      }
      if (found.length === 0) continue;
      const allowed = ALLOW_LIST.find((entry) => entry.pattern.test(file));
      if (allowed) allowedUsed.add(allowed);
      else for (const where of found.slice(0, 5)) hits.push({ file, where });
    }
  }
  return { hits, allowedUsed };
}

describe('ADR 0462 — the former words for a helper stay out of the code', () => {
  const { hits, allowedUsed } = scan();

  it('no file outside the allow-list spells a former word', () => {
    assert.deepEqual(
      hits.map((hit) => `${hit.file} — ${hit.where}`),
      [],
      'Say "helper" (what one agent runs inside itself) or "agent" (what people address). ' +
        'If the match is history or a third-party name, add the path to ALLOW_LIST with its reason.',
    );
  });

  it('every allow-list entry still has a file that needs it', () => {
    const unused = ALLOW_LIST.filter((entry) => !allowedUsed.has(entry)).map((entry) => `${String(entry.pattern)} (${entry.reason})`);
    assert.deepEqual(unused, [], 'remove the allow-list entries nothing needs any more');
  });

  it('the patterns catch every spelling the code used', () => {
    for (const spelling of [
      ['sub', 'agent'].join('-'),
      ['Sub', 'Agent'].join(''),
      ['sub', 'Agents'].join(''),
      ['SUB', 'AGENT'].join('_'),
      ['sub', 'agent'].join(''),
      ['Sub', 'Agenten'].join('-'),
      ['sub', 'agent'].join(' '),
    ]) {
      assert.ok(FORMER_WORD.test(`x ${spelling} y`), spelling);
    }
    for (const spelling of [['internal', 'Helper'].join(''), ['INTERNAL', 'HELPER'].join('_'), ['internal', 'helpers'].join(' ')]) {
      assert.ok(FORMER_QUALIFIER.test(spelling), spelling);
    }
    // False friends that share only the new word stay untouched.
    for (const fine of ['ToolErrorHelpers', '@idaria/plugin-ui-helpers', 'test/_helpers', 'HelperRefusalError']) {
      assert.ok(!FORMER_WORD.test(fine) && !FORMER_QUALIFIER.test(fine), fine);
    }
  });
});
