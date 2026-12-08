// Tests for the SDK package rules of ADR 0405 (.github/scripts/sdk-packages.mjs).
// Pure functions only; nothing here packs, reads the registry or publishes.
//
//   node --test .github/scripts/sdk-packages.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  REPOSITORY_URL,
  SDK_PACKAGES,
  bumpProblems,
  compareVersions,
  contentDifferences,
  distTagFor,
  fileListProblems,
  interpretView,
  isVersionConflict,
  manifestProblems,
} from './sdk-packages.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TARGET = { name: '@idaria/example', dir: 'middleware/packages/example' };

function fitManifest(overrides = {}) {
  return {
    name: '@idaria/example',
    version: '1.2.3',
    license: 'MIT',
    files: ['dist', '!dist/**/*.map'],
    repository: { type: 'git', url: REPOSITORY_URL, directory: 'middleware/packages/example' },
    publishConfig: { access: 'public', provenance: true },
    peerDependencies: { express: '^5.0.0' },
    scripts: { build: 'tsc' },
    ...overrides,
  };
}

test('the four SDK packages in this repository are fit to publish', () => {
  assert.deepEqual(
    SDK_PACKAGES.map((p) => p.name),
    ['@idaria/plugin-api', '@idaria/llm-provider-api', '@idaria/plugin-ui-helpers', '@idaria/channel-sdk'],
  );
  for (const target of SDK_PACKAGES) {
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, target.dir, 'package.json'), 'utf8'));
    assert.deepEqual(manifestProblems(pkg, target), [], target.name);
  }
});

test('channel-sdk is published after the plugin-api it peers on', () => {
  const order = SDK_PACKAGES.map((p) => p.name);
  assert.ok(order.indexOf('@idaria/plugin-api') < order.indexOf('@idaria/channel-sdk'));
});

test('a fit manifest has no problems', () => {
  assert.deepEqual(manifestProblems(fitManifest(), TARGET), []);
});

test('a manifest is refused for each rule it breaks', () => {
  const cases = [
    [{ private: true }, /private/],
    [{ name: '@idaria/other' }, /name is/],
    [{ version: '1.2.3-beta.1' }, /plain x\.y\.z/],
    [{ license: 'UNLICENSED' }, /license/],
    [{ publishConfig: { provenance: true } }, /access/],
    [{ publishConfig: { access: 'public' } }, /provenance/],
    [{ publishConfig: { access: 'public', provenance: true, registry: 'https://evil.example' } }, /registry/],
    [{ repository: { url: 'https://github.com/someone/else.git', directory: TARGET.dir } }, /repository\.url/],
    [{ repository: { url: REPOSITORY_URL, directory: 'middleware/packages/other' } }, /repository\.directory/],
    [{ files: undefined }, /files/],
    [{ dependencies: { '@idaria/orchestrator': '*' } }, /dependencies/],
    [{ peerDependencies: { '@idaria/plugin-api': '*' } }, /no range/],
    [{ scripts: { postinstall: 'node x.js' } }, /postinstall/],
    [{ scripts: { prepack: 'node x.js' } }, /prepack/],
  ];
  for (const [overrides, pattern] of cases) {
    const problems = manifestProblems(fitManifest(overrides), TARGET);
    assert.ok(problems.some((p) => pattern.test(p)), `${JSON.stringify(overrides)} -> ${problems.join('; ')}`);
  }
});

test('a tarball may hold only built JS, declarations and the root documents', () => {
  const ok = ['package.json', 'LICENSE', 'README.md', 'dist/index.js', 'dist/index.d.ts', 'dist/sub/a.js', 'dist/sub/a.d.ts'];
  assert.deepEqual(fileListProblems(ok), []);

  for (const bad of ['src/index.ts', 'test/a.test.ts', 'dist/index.js.map', 'dist/index.d.ts.map', 'dist/tsconfig.tsbuildinfo', 'tsconfig.json', '.env', 'dist/.env']) {
    const problems = fileListProblems([...ok, bad]);
    assert.ok(problems.some((p) => p.includes(bad)), `${bad} must be refused`);
  }
  assert.ok(fileListProblems(['package.json', 'LICENSE', 'dist/index.js']).some((p) => p.includes('dist/index.d.ts')));
  assert.ok(fileListProblems(['package.json', 'dist/index.js', 'dist/index.d.ts']).some((p) => p.includes('LICENSE')));
});

const pkgJson = (fields) => Buffer.from(JSON.stringify({ name: '@idaria/example', version: '1.0.0', ...fields }));

test('identical content has no differences', () => {
  const files = new Map([['package.json', pkgJson({})], ['dist/index.js', Buffer.from('export {}')]]);
  assert.deepEqual(contentDifferences(files, new Map(files)), []);
});

test('a changed, added or removed file is a difference', () => {
  const base = new Map([['package.json', pkgJson({})], ['dist/index.js', Buffer.from('export {}')]]);
  const changed = new Map(base).set('dist/index.js', Buffer.from('export const a = 1'));
  assert.deepEqual(contentDifferences(changed, base), ['changed: dist/index.js']);
  const added = new Map(base).set('dist/new.d.ts', Buffer.from(''));
  assert.deepEqual(contentDifferences(added, base), ['only in the local build: dist/new.d.ts']);
  assert.deepEqual(contentDifferences(base, added), ['only in the published version: dist/new.d.ts']);
});

test('README and CHANGELOG may change without a new version', () => {
  const base = new Map([['package.json', pkgJson({})], ['README.md', Buffer.from('a')], ['CHANGELOG.md', Buffer.from('x')]]);
  const docs = new Map(base).set('README.md', Buffer.from('b')).set('CHANGELOG.md', Buffer.from('y'));
  assert.deepEqual(contentDifferences(docs, base), []);
  assert.deepEqual(contentDifferences(new Map(base).set('LICENSE', Buffer.from('MIT')), base), ['only in the local build: LICENSE']);
});

test('package.json counts only where a consumer resolves through it', () => {
  const published = new Map([['package.json', pkgJson({ peerDependencies: { a: '^1.0.0' }, scripts: { build: 'tsc' } })]]);
  const cosmetic = new Map([['package.json', pkgJson({
    scripts: { build: 'tsc -p .' },
    devDependencies: { '@types/react': '^18.3.13' },
    description: 'new words',
    peerDependencies: { a: '^1.0.0' },
  })]]);
  assert.deepEqual(contentDifferences(cosmetic, published), []);

  const peer = new Map([['package.json', pkgJson({ peerDependencies: { a: '^2.0.0' }, scripts: { build: 'tsc' } })]]);
  assert.deepEqual(contentDifferences(peer, published), ['package.json differs in a field consumers resolve through']);

  const imports = new Map([['package.json', pkgJson({ peerDependencies: { a: '^1.0.0' }, imports: { '#x': './dist/x.js' } })]]);
  assert.deepEqual(contentDifferences(imports, published), ['package.json differs in a field consumers resolve through']);
});

test('npm view: found, not found and errors are told apart', () => {
  assert.equal(interpretView({ status: 0, stdout: '1.2.3\n', stderr: '' }, 'x@1.2.3'), true);
  // The package exists, the version does not: npm prints nothing and exits 0.
  assert.equal(interpretView({ status: 0, stdout: '', stderr: '' }, 'x@9.9.9'), false);
  assert.equal(
    interpretView({ status: 1, stdout: '', stderr: "npm error code E404\nnpm error 404 '@idaria/x@1.0.0' is not in this registry." }, 'x'),
    false,
  );
  assert.throws(() => interpretView({ status: 1, stdout: '', stderr: 'npm error code ECONNRESET' }, 'x@1'), /ECONNRESET/);
  assert.throws(() => interpretView({ status: 1, stdout: '', stderr: 'npm error code E401' }, 'x@1'), /E401/);
});

test('an older version than latest does not take the latest dist-tag', () => {
  assert.equal(compareVersions('1.117.0', '1.117.0'), 0);
  assert.equal(compareVersions('1.9.0', '1.10.0'), -1);
  assert.equal(compareVersions('2.0.0', '1.99.99'), 1);
  assert.equal(distTagFor('1.117.0', null), 'latest');
  assert.equal(distTagFor('1.118.0', '1.117.0'), 'latest');
  assert.equal(distTagFor('1.117.0', '1.118.0'), 'previous');
  assert.equal(distTagFor('0.1.0', '0.0.0-placeholder'), 'latest');
});

test('a pull request that changes sources or consumer fields must raise the version', () => {
  const dir = 'middleware/packages/example';
  const basePkg = { name: '@idaria/example', version: '1.0.0', peerDependencies: { a: '^1.0.0' }, devDependencies: { t: '1' } };
  const same = { ...basePkg };
  const src = [`${dir}/src/index.ts`];

  assert.match(bumpProblems({ dir, changed: src, basePkg, headPkg: same })[0], /sources but keeps version 1\.0\.0/);
  assert.deepEqual(bumpProblems({ dir, changed: src, basePkg, headPkg: { ...same, version: '1.0.1' } }), []);

  const peer = { ...same, peerDependencies: { a: '^2.0.0' } };
  assert.match(bumpProblems({ dir, changed: [`${dir}/package.json`], basePkg, headPkg: peer })[0], /package\.json/);

  // Tests, docs, scripts and devDependencies are no reason to bump.
  const devOnly = { ...same, devDependencies: { t: '2' } };
  assert.deepEqual(bumpProblems({ dir, changed: [`${dir}/package.json`, `${dir}/test/a.test.ts`, `${dir}/README.md`], basePkg, headPkg: devOnly }), []);
  // A package that is new in the change has nothing to compare with.
  assert.deepEqual(bumpProblems({ dir, changed: src, basePkg: null, headPkg: same }), []);
});

test('isVersionConflict recognises the npm E409 on a staged or published version', () => {
  const stderr = 'npm error code E409\nnpm error 409 Conflict - Cannot publish over previously staged version 0.3.32';
  assert.equal(isVersionConflict({ stderr }), true);
  assert.equal(isVersionConflict({ stderr: 'You cannot publish over the previously published versions: 0.3.32.' }), true);
});

test('isVersionConflict leaves every other publish error alone', () => {
  assert.equal(isVersionConflict({ stderr: 'npm error code E403\nnpm error 403 Forbidden' }), false);
  assert.equal(isVersionConflict({ stderr: 'npm error code ENEEDAUTH' }), false);
  assert.equal(isVersionConflict({}), false);
});
