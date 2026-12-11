/**
 * Vocabulary guard: the function that masks data before a model sees it is the
 * Privacy Shield, and the mode it runs a plugin's results in is `shielded`.
 *
 * The former words (the one that ended in "guard", the mode family built on
 * its participle, and the clamp variable named after it) are gone from
 * `middleware/src`, `middleware/packages` and `middleware/test`: from
 * identifiers, file names, strings, comments and model-facing text. This test
 * fails when one comes back.
 *
 * Generic guards keep their names (identity guard, loop guard, SSRF guard,
 * quality guard, this very kind of test, …): only the compound with "privacy",
 * the clamp and the quoted mode value are the retired vocabulary.
 *
 * The allow-list below is the complete set of places that still spell a
 * former word, each for a stated reason. An entry that no longer matches
 * anything fails too, so the list cannot outlive its reasons.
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

const PARTICIPLE = ['guard', 'ed'].join('');
/** The former product word: joined, hyphen, underscore or space, any case. */
const FORMER_WORD = new RegExp(['privacy', '[-_ ]?', 'guard'].join(''), 'i');
/** The clamp and everything named after it (`FORCE_…`, `force_…`, `force…`). */
const FORMER_CLAMP = new RegExp(['force', '[-_ ]?', PARTICIPLE].join(''), 'i');
/** The former mode value where it stands as a value: quoted or in backticks. */
const FORMER_MODE_VALUE = new RegExp(`(['"\`])${PARTICIPLE}\\1`);
const PATTERNS = [FORMER_WORD, FORMER_CLAMP, FORMER_MODE_VALUE] as const;

/** Build output and dependencies: not sources, and stale after a rename. */
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', '.turbo', 'coverage']);
const SKIPPED_FILE = /\.tsbuildinfo$/;
const TEXT_FILE = /\.(ts|tsx|mts|cts|js|mjs|cjs|json|ya?ml|md|sql|sh|txt|snap|html|css|py|jsonl)$/;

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
    pattern: /^src\/plugins\/safetyPluginRename\.ts$/,
    reason: 'the one module that spells the former plugin id and mode value, to move stored state before plugins start',
  },
  {
    pattern: /^src\/retiredSafetyEnv\.ts$/,
    reason: 'the one module that spells the retired clamp variable, to refuse boot by name',
  },
  {
    pattern: /^test\/retiredSafetyNames\.test\.ts$/,
    reason: 'feeds the retired variable and mode value in to prove they are refused by name',
  },
  {
    pattern: /^test\/safetyPluginRename\.test\.ts$/,
    reason: 'builds the old-shaped installed registry and vault the boot step moves',
  },
  {
    pattern: /^test\/shieldFactCheckRenameMigration\.pg\.test\.ts$/,
    reason: 'builds the old-shaped rows migration 0157 moves',
  },
  {
    pattern: /^test\/mcpOutboundHostGuard\.test\.ts$/,
    reason: 'false friend: an MCP server fixture that happens to be named with the participle',
  },
  {
    pattern: /^test\/(README\.md|memoryAccess\/lifecycle\.ts)$/,
    reason: 'false friend: the memory-access suite calls one of its lifecycle buckets by the participle',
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

const matches = (text: string): boolean => PATTERNS.some((pattern) => pattern.test(text));

function scan(): { hits: Hit[]; allowedUsed: Set<AllowedPath> } {
  const hits: Hit[] = [];
  const allowedUsed = new Set<AllowedPath>();
  for (const root of SCANNED_ROOTS) {
    for (const absolute of walk(path.join(MIDDLEWARE_ROOT, root))) {
      const file = path.relative(MIDDLEWARE_ROOT, absolute).split(path.sep).join('/');
      const found: string[] = [];
      if (FORMER_WORD.test(file) || FORMER_CLAMP.test(file)) found.push('file name');
      if (TEXT_FILE.test(file)) {
        const lines = readFileSync(absolute, 'utf8').split('\n');
        for (const [index, line] of lines.entries()) {
          if (matches(line)) found.push(`line ${String(index + 1)}: ${line.trim().slice(0, 140)}`);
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

describe('the former words for the Privacy Shield stay out of the code', () => {
  const { hits, allowedUsed } = scan();

  it('no file outside the allow-list spells a former word', () => {
    assert.deepEqual(
      hits.map((hit) => `${hit.file} — ${hit.where}`),
      [],
      'Say "Privacy Shield" (privacyShield, privacy-shield, privacy_shield) and the mode "shielded". ' +
        'If the match is history or a false friend, add the path to ALLOW_LIST with its reason.',
    );
  });

  it('every allow-list entry still has a file that needs it', () => {
    const unused = ALLOW_LIST.filter((entry) => !allowedUsed.has(entry)).map((entry) => `${String(entry.pattern)} (${entry.reason})`);
    assert.deepEqual(unused, [], 'remove the allow-list entries nothing needs any more');
  });

  it('the patterns catch every spelling the code used', () => {
    for (const spelling of [
      ['privacy', 'guard'].join('-'),
      ['Privacy', 'Guard'].join(''),
      ['privacy', 'Guard'].join(''),
      ['PRIVACY', 'GUARD'].join('_'),
      ['Privacy', 'Guard'].join(' '),
      ['Privacy', 'Guard', 'Plugin'].join('-'),
      ['privacy', 'Guarded'].join(''),
      ['install.privacy', 'guard', 'required'].join('_'),
    ]) {
      assert.ok(FORMER_WORD.test(`x ${spelling} y`), spelling);
    }
    for (const spelling of [
      ['IDARIA_PRIVACY_FORCE', 'GUARDED'].join('_'),
      ['force', PARTICIPLE].join('_'),
      ['isForce', 'Guarded'].join(''),
      ['force', PARTICIPLE].join('-'),
    ]) {
      assert.ok(FORMER_CLAMP.test(spelling), spelling);
    }
    for (const quote of ["'", '"', '`']) assert.ok(FORMER_MODE_VALUE.test(`mode === ${quote}${PARTICIPLE}${quote}`));
    // Generic guards and the plain English participle are no retired vocabulary.
    for (const fine of [
      'identityGuard',
      '@idaria/plugin-quality-guard',
      'guardedOutboundFetch',
      `a status-${PARTICIPLE} UPDATE`,
      'createGuardedAgent',
      'docsClaimsGuard.test.ts',
      'privacy shield',
      'IDARIA_PRIVACY_FORCE_SHIELDED',
    ]) {
      assert.ok(!matches(fine), fine);
    }
  });
});
