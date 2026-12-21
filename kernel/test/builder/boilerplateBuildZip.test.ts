import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BOILERPLATE = path.resolve(HERE, '..', '..', 'assets', 'boilerplate');
const TEMPLATES = ['integration', 'tool'] as const;

/**
 * #1739 — a failing step of the boilerplate's build script ends with one line
 * on stderr, not an uncaught exception: Node's stack trace carries absolute
 * staging paths, and the Builder's tsc parser used to fold its indented frames
 * into the last TypeScript error.
 */
describe('boilerplate scripts/build-zip.mjs (#1739)', () => {
  it('is identical in every boilerplate', () => {
    const [first, ...rest] = TEMPLATES.map((t) =>
      readFileSync(path.join(BOILERPLATE, t, 'scripts', 'build-zip.mjs'), 'utf-8'),
    );
    for (const other of rest) assert.equal(other, first);
    assert.doesNotMatch(first!, /\bthrow\b/);
  });

  it('reports missing TypeScript and runs an installed compiler without PATH', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'build-zip-1739-'));
    try {
      const pkgRoot = path.join(root, 'pkg');
      mkdirSync(path.join(pkgRoot, 'scripts'), { recursive: true });
      cpSync(
        path.join(BOILERPLATE, 'integration', 'scripts', 'build-zip.mjs'),
        path.join(pkgRoot, 'scripts', 'build-zip.mjs'),
      );
      const run = () => spawnSync(process.execPath, ['scripts/build-zip.mjs'], {
        cwd: pkgRoot,
        env: { ...process.env, PATH: '', NODE_PATH: '' },
        encoding: 'utf-8',
      });
      const missing = run();
      assert.equal(missing.status, 1);
      assert.match(missing.stderr, /^✗ build-zip: TypeScript missing: .*npm ci.*npm install.*\n$/);

      // Like a workspace, the compiler lives one directory above the plugin.
      const compiler = path.join(root, 'node_modules', 'typescript', 'bin');
      mkdirSync(compiler, { recursive: true });
      writeFileSync(path.join(compiler, '..', 'package.json'), '{}');
      writeFileSync(path.join(compiler, 'tsc'), 'console.log("a.ts(1,1): error TS2322: bad"); process.exit(2);');
      const res = run();
      assert.match(res.stdout, /error TS2322/);
      assert.equal(res.status, 1);
      const stderrLines = res.stderr.split('\n').filter((l) => l.trim().length > 0);
      assert.deepEqual(stderrLines, ['✗ build-zip: tsc --project ./tsconfig.json failed with code 2']);
      assert.doesNotMatch(res.stderr, /\s+at\s|node:internal|file:\/\/|throw new Error/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
