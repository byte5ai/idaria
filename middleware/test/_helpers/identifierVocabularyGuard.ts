/**
 * Shared scanner of the vocabulary guards for the names that became `bot`,
 * `clarifying question`, `sign-in mode` and `acknowledgement`.
 *
 * Each of those old words has other meanings that stay (a person's channel
 * identity, the tool `ask_user_choice`, Microsoft's delegated permissions, a
 * workflow incident somebody acknowledges). A guard therefore does not forbid
 * a word. It forbids the identifiers, literals, routes and stored names that
 * only the renamed meaning ever had, and it proves with examples that its
 * rules leave the false friends alone.
 *
 * Scanned: `middleware/src`, `middleware/packages`, `middleware/test` and the
 * core migration series, file names included.
 */
import { strict as assert } from 'node:assert';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { it } from 'node:test';

const HERE = dirname(fileURLToPath(import.meta.url));
export const MIDDLEWARE = join(HERE, '..', '..');
const ROOTS = ['src', 'packages', 'test', 'migrations'] as const;

const SCANNED = /\.(ts|tsx|mts|mjs|js|json|md|sql|ya?ml|snap)$/;
const SKIPPED_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage', '.turbo']);

export interface VocabularyRule {
  readonly name: string;
  readonly pattern: RegExp;
}

export interface VocabularyGuard {
  /** The guard's own file, relative to `middleware/`; it spells the old names to forbid them. */
  readonly self: string;
  readonly rules: readonly VocabularyRule[];
  /**
   * Files that may carry an old name, each with the reason. A path ending in
   * `/` allows the directory.
   */
  readonly allowed: Readonly<Record<string, string>>;
  /** Lines in the old spelling; every one must be caught. */
  readonly old: readonly string[];
  /** Lines of the meanings that stay; none may be caught. */
  readonly friends: readonly string[];
  /** What the failure tells the author to write instead. */
  readonly hint: string;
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

let cachedFiles: string[] | undefined;
function scannedFiles(): string[] {
  cachedFiles ??= ROOTS.flatMap((root) => walk(join(MIDDLEWARE, root), [])).map((abs) =>
    relative(MIDDLEWARE, abs).split(sep).join('/'),
  );
  return cachedFiles;
}

export function findingsIn(rules: readonly VocabularyRule[], path: string, text: string): string[] {
  const hits: string[] = [];
  for (const rule of rules) {
    const inName = rule.pattern.exec(path);
    if (inName) hits.push(`${path} (file name) ${rule.name}: ${inName[0]}`);
  }
  text.split('\n').forEach((line, index) => {
    for (const rule of rules) {
      const match = rule.pattern.exec(line);
      if (match) hits.push(`${path}:${String(index + 1)} ${rule.name}: ${match[0]}`);
    }
  });
  return hits;
}

/** The three tests every vocabulary guard runs. Call inside a `describe`. */
export function vocabularyGuardTests(guard: VocabularyGuard): void {
  const allowed = { ...guard.allowed, [guard.self]: 'this guard' };
  const isAllowed = (path: string): boolean =>
    Object.keys(allowed).some((entry) => (entry.endsWith('/') ? path.startsWith(entry) : path === entry));
  const read = (path: string): string => readFileSync(join(MIDDLEWARE, path), 'utf8');

  it('no old identifier, literal, route or stored name is left outside the allow-list', () => {
    const hits = scannedFiles()
      .filter((path) => !isAllowed(path))
      .flatMap((path) => findingsIn(guard.rules, path, read(path)));
    assert.deepEqual(hits, [], guard.hint);
  });

  it('every allow-list entry still exists and still needs its place', () => {
    const files = scannedFiles();
    for (const entry of Object.keys(guard.allowed)) {
      const covered = files.filter((path) => (entry.endsWith('/') ? path.startsWith(entry) : path === entry));
      assert.ok(covered.length > 0, `${entry}: nothing to allow, remove the entry`);
      const used = covered.some((path) => findingsIn(guard.rules, path, read(path)).length > 0);
      assert.ok(used, `${entry}: no old name inside, remove the entry`);
    }
  });

  it('the rules catch the old spelling and leave the false friends alone', () => {
    for (const line of guard.old) assert.ok(findingsIn(guard.rules, 'x.ts', line).length > 0, line);
    for (const line of guard.friends) assert.deepEqual(findingsIn(guard.rules, 'x.ts', line), [], line);
  });
}
