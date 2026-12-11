/**
 * ADR 0459 — the plugin kind is `system-function`; the former name is gone
 * from the kernel, its packages and its tests.
 *
 * The old word may appear in exactly these places:
 *
 *   - the retired-kind table, which names it to refuse it;
 *   - the tests that prove that refusal;
 *   - package changelogs, which are history.
 *
 * Anywhere else it is a leftover: a comparison on the old literal never
 * matches, and a text with the old word tells an administrator or a plugin author
 * a name the kernel no longer accepts.
 */

import { strict as assert } from 'node:assert';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const middlewareRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Every spelling: `system-module`, `systemModule`, `system_module`, "system module",
 * "System-Modul", and the two words wrapped over a line break in a comment
 * ("… a system\n * module …").
 */
const FORMER_NAME = /system(?:[-_ ]?|[-_]?\s*\n[ \t]*(?:\*|\/\/|#|--)?[ \t]*)modul/gi;

/** Files that name the former kind on purpose, relative to `middleware/`. */
const ALLOWED: ReadonlySet<string> = new Set([
  'src/plugins/retiredPluginKinds.ts',
  'test/retiredKindPackage.test.ts',
  'test/pluginBoundary.test.ts',
  'test/retiredAgentPlugins.test.ts',
  // Feeds the manifest of the released canvas plugin, which still declares the former kind, to prove it is stopped.
  'test/fastLanePackageVersion.test.ts',
  'test/systemFunctionVocabularyGuard.test.ts',
]);

const SKIPPED_DIRS: ReadonlySet<string> = new Set(['node_modules', 'dist', 'build', 'coverage', '.turbo', '.git']);
const TEXT_FILE = /\.(?:ts|tsx|mts|cts|js|mjs|cjs|json|ya?ml|md|sql|txt|snap|html|css)$/;

function* textFiles(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) yield* textFiles(path.join(dir, entry.name));
    } else if (entry.isFile() && TEXT_FILE.test(entry.name)) {
      yield path.join(dir, entry.name);
    }
  }
}

function leftovers(): string[] {
  const found: string[] = [];
  for (const top of ['src', 'packages', 'test']) {
    for (const file of textFiles(path.join(middlewareRoot, top))) {
      const rel = path.relative(middlewareRoot, file).split(path.sep).join('/');
      // History: a package changelog keeps the names of its day.
      if (ALLOWED.has(rel) || path.basename(file) === 'CHANGELOG.md') continue;
      const text = readFileSync(file, 'utf8');
      for (const match of text.matchAll(FORMER_NAME)) {
        const line = text.slice(0, match.index).split('\n').length;
        found.push(`${rel}:${String(line)}: ${match[0].replace(/\s+/g, ' ')}`);
      }
    }
  }
  return found;
}

describe('ADR 0459 — the former name of the kind system-function', () => {
  it('appears only in the retired-kind table and the tests of its refusal', () => {
    assert.deepEqual(leftovers(), [], 'say `system-function` / `systemFunction` / "system function"');
  });

  it('finds the two words wrapped over a comment line break', () => {
    for (const wrapped of ['a system\n * module that', 'is a system\n// module, not', 'a system\n            // module\'s old', 'System-\n * Modul']) {
      assert.equal([...wrapped.matchAll(FORMER_NAME)].length, 1, wrapped);
    }
    assert.equal([...'the system\n * function, a module'.matchAll(FORMER_NAME)].length, 0);
  });

  it('is still named where it is refused', () => {
    const table = readFileSync(path.join(middlewareRoot, 'src/plugins/retiredPluginKinds.ts'), 'utf8');
    assert.match(table, /\['system-module', \{ successors: \['system-function'\]/);
  });
});
