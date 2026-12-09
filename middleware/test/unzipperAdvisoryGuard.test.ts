/**
 * GHSA-2756-j7rr-9464 (high, CWE-22): `unzipper` up to 0.12.3 lets an archive
 * write outside the target directory of `unzipper.Extract`. The kernel reaches
 * `unzipper` only through ExcelJS, whose streaming `WorkbookReader` calls
 * `unzipper.Parse` (never `Extract`); the kernel itself reads workbooks with
 * `workbook.xlsx.load`, which goes through JSZip. The `overrides` entry in
 * package.json lifts the transitive copy to a fixed release anyway.
 *
 * This guard keeps both halves of that analysis true: the lockfile resolves
 * `unzipper` to 0.12.4 or later, and no kernel source (`src/`, every package
 * under `packages/`, `sidecars/`, `scripts/`) imports `unzipper` or uses
 * ExcelJS's streaming `WorkbookReader`. That reader is no drop-in either: with
 * unzipper 0.12 it stops early on small workbooks, so adding it needs a review
 * and a test of its own. Archives the kernel extracts to disk go through
 * `src/plugins/zipExtractor.ts` (yauzl), which has its own path-escape and size
 * tests.
 */

import { strict as assert } from 'node:assert';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import semver from 'semver';

const MIDDLEWARE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIRST_FIXED = '0.12.4';
const SCANNED_ROOTS = ['src', 'packages', 'sidecars', 'scripts'];
const SOURCE_FILE = /\.(?:ts|mts|cts|js|mjs|cjs)$/;
const SKIPPED_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage']);
const FORBIDDEN_USES = [
  { pattern: /['"`]unzipper(?:\/[^'"`]*)?['"`]/, label: "a reference to 'unzipper'" },
  { pattern: /\bWorkbookReader\b/, label: "ExcelJS's streaming WorkbookReader" },
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (SKIPPED_DIRS.has(entry.name)) return [];
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return SOURCE_FILE.test(entry.name) ? [full] : [];
  });
}

function kernelSourceRoots(): string[] {
  return SCANNED_ROOTS.map((dir) => path.join(MIDDLEWARE_ROOT, dir)).filter((dir) =>
    existsSync(dir),
  );
}

describe('GHSA-2756-j7rr-9464 (unzipper zip slip) guard', () => {
  it('resolves every unzipper copy in the lockfile to 0.12.4 or later', () => {
    const lock = JSON.parse(
      readFileSync(path.join(MIDDLEWARE_ROOT, 'package-lock.json'), 'utf8'),
    ) as { packages: Record<string, { version?: string }> };
    const copies = Object.entries(lock.packages).filter(([key]) =>
      /(^|\/)node_modules\/unzipper$/.test(key),
    );
    assert.ok(copies.length > 0, 'expected ExcelJS to pull in unzipper');
    for (const [key, meta] of copies) {
      assert.ok(meta.version, `${key} has no version`);
      assert.ok(
        semver.gte(meta.version, FIRST_FIXED),
        `${key} is ${meta.version}; GHSA-2756-j7rr-9464 is fixed in ${FIRST_FIXED}`,
      );
    }
  });

  it('keeps kernel code off unzipper and the ExcelJS streaming reader', () => {
    const offenders = kernelSourceRoots()
      .flatMap(sourceFiles)
      .flatMap((file) => {
        const text = readFileSync(file, 'utf8');
        return FORBIDDEN_USES.filter(({ pattern }) => pattern.test(text)).map(
          ({ label }) => `${path.relative(MIDDLEWARE_ROOT, file)}: ${label}`,
        );
      });
    assert.deepEqual(
      offenders,
      [],
      'a new archive reader needs its own zip-slip review (see zipExtractor.ts)',
    );
  });
});
