/**
 * Shared scan of the vocabulary guards that forbid a WORD (not a list of
 * identifiers): every line of `middleware/src`, `middleware/packages`,
 * `middleware/test` and `middleware/migrations` is searched for the word after
 * the frozen names that contain it are taken out. What is left must be in a
 * file of the allow-list.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const MIDDLEWARE = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOTS = ['src', 'packages', 'test', 'migrations'] as const;
const SCANNED = /\.(ts|tsx|mts|mjs|js|json|md|sql|yaml|yml|txt)$/;
const SKIPPED_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage', '.turbo']);

export interface WordGuard {
  /** The retired word, in every spelling the scan must find. */
  readonly word: RegExp;
  /** Names that contain the word and stay (frozen names): removed from a line before the search. */
  readonly frozen: readonly RegExp[];
  /** Path (or directory ending in `/`) → why it may carry the word. */
  readonly allowed: Readonly<Record<string, string>>;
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

/** Every scanned file, relative to `middleware/`, with forward slashes. */
export function scannedFiles(): readonly string[] {
  cachedFiles ??= ROOTS.flatMap((root) => walk(join(MIDDLEWARE, root), [])).map((abs) =>
    relative(MIDDLEWARE, abs).split(sep).join('/'),
  );
  return cachedFiles;
}

export function readScanned(path: string): string {
  return readFileSync(join(MIDDLEWARE, path), 'utf8');
}

export function isAllowed(guard: WordGuard, path: string): boolean {
  return Object.keys(guard.allowed).some((entry) => (entry.endsWith('/') ? path.startsWith(entry) : path === entry));
}

/** The lines of `text` that still carry the word, as `path:line text`. */
export function findings(guard: WordGuard, path: string, text: string): string[] {
  const hits: string[] = [];
  text.split('\n').forEach((line, index) => {
    let rest = line;
    for (const name of guard.frozen) rest = rest.replace(name, ' ');
    if (guard.word.test(rest)) hits.push(`${path}:${String(index + 1)} ${line.trim().slice(0, 160)}`);
  });
  return hits;
}

/** Findings of every scanned file outside the allow-list. */
export function leftovers(guard: WordGuard): string[] {
  return scannedFiles()
    .filter((path) => !isAllowed(guard, path))
    .flatMap((path) => findings(guard, path, readScanned(path)));
}

/** Allow-list entries that cover no file, or no file that still carries the word. */
export function staleAllowances(guard: WordGuard, self: string): string[] {
  const stale: string[] = [];
  for (const entry of Object.keys(guard.allowed)) {
    const covered = scannedFiles().filter((path) => (entry.endsWith('/') ? path.startsWith(entry) : path === entry));
    if (covered.length === 0) {
      stale.push(`${entry}: nothing to allow`);
      continue;
    }
    if (entry === self) continue;
    if (!covered.some((path) => findings(guard, path, readScanned(path)).length > 0)) stale.push(`${entry}: no old word inside`);
  }
  return stale;
}
