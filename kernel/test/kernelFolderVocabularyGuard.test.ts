import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { findings, leftovers, staleAllowances, type WordGuard } from './_helpers/vocabularyGuard.js';

// The kernel's source lives in `kernel/` (ADR 0479, DEP-16). Until 2026-12-11
// the folder was `middleware/`, and the same word was the product word for the
// core software in identifiers (`MIDDLEWARE_ROOT`), the log prefix
// (`[middleware]`), comments and model texts. The cut was hard, so this guard
// fails when a tracked path starts with the old folder again, when a build or
// documentation file names a path under it, or when the word comes back in
// `kernel/src`, `kernel/packages`, `kernel/test` or `kernel/migrations`.
//
// Two things keep the word and are listed here with their reason.
//
// Frozen names: what an installed instance or branch protection holds. The
// Compose service `middleware`, its DNS name, the volume `middleware-data`,
// the image `ghcr.io/byte5ai/idaria-middleware`, `MIDDLEWARE_URL`, the CI job
// ids and check names. They are pinned at the end of this file where they are
// set, so a rename there fails here and is not done by accident.
//
// False friends: "middleware" as a function in a request handler chain
// (Express). That was never the product word.

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..');
const SELF = 'test/kernelFolderVocabularyGuard.test.ts';
const repoFile = (path: string): string => readFileSync(join(REPO, path), 'utf8');

/** Deployment names. Each is removed from a line before the word is searched. */
const FROZEN_NAMES: readonly RegExp[] = [
  // The image, the Render service, the Fly apps, containers and local tags built on the image name.
  /(?:ghcr\.io\/)?(?:byte5ai\/)?idaria-middleware(?![A-Za-z])/g,
  /idaria-(?:test|dev)[-/]middleware/g,
  /registry\.local:5000\/idaria\/middleware/g,
  /<middleware-app>/g,
  /middleware\.fly\.toml|IDARIA_FLY_MIDDLEWARE_TOML/g,
  // The Compose service: DNS name, volume, the updater's service list and what it derives from it.
  /\b(?:https?|wss?):\/\/middleware\b/g,
  /middleware-data/g,
  /middleware,\s?web-ui/g,
  /UPDATER_FLY_(?:APP|TOKEN)_MIDDLEWARE/g,
  /(?:service|services|container|Image|serviceIn|mergedNetworks|environmentOf|env|loadServices\(\))[:(\[ ]+(?:UPDATE_OVERLAY, )?['"`]middleware['"`]/g,
  /['"`]middleware['"`]\s*(?:\]|:| service| container| job)|hostOf\([^)]*\)\), 'middleware'\)|`middleware`/g,
  /SERVICES\.middleware|middleware\.(?:Config|depends_on)\b/g,
  /(?:compose|docker compose)[a-z -]* (?:logs|exec|stop|pull|restart|up -d)(?: -[a-zA-Z]+| --tail \d+)* middleware\b/g,
  // What idaria Admin and the Teams app template read.
  /MIDDLEWARE_URL|MIDDLEWARE_HOST/g,
  /middleware\.example\.com/g,
  /middleware-proxy|[mM]iddlewareProxy/g,
  // CI: job ids and check names (CIP-5, CIP-8).
  /middleware-(?:checks|unit|pg|image)\b/g,
  /middleware \((?:lint|build)|middleware (?:checks|unit|postgres) \(|\(middleware\)|`middleware` job/g,
  // The folder inside the desktop app bundle and the staging folder it is copied from.
  /idaria\/middleware|runtime\/middleware/g,
  // File names of earlier decision records.
  /\d{4}-[a-z0-9-]*middleware[a-z0-9-]*\.md/g,
];

/** "Middleware" as a request handler. */
const FALSE_FRIENDS: readonly RegExp[] = [
  /\bmiddleware\(|\.middleware\b|\b[a-z][A-Za-z]*Middleware\b/g,
  /\b(?:Express|express|auth|authentication|session|session-injecting|error|Error-trap|CORS|router-level|rate-limit|route|cookie-parser|static|stub|fixture|re-mounted|earlier|explicit|real|first|bearer-auth|per-request|mountable|inject|un-register)\s+(?:\*\s+|\/\/\s+)?middleware\b/g,
  /`[A-Za-z.']+` middleware/g,
  /\b(?:a|the|The|same|this|which|own|no|so) middleware\b(?= (?:for a router|below adds|itself|chain|ordering|upstream|router|in which order|around|over the same|suffices|is the second|would normally|now live|in front of|anyway|in mount order|\(including|for\b))/g,
  /\bmiddleware (?:chain|or mount plumbing|ordering|upstream|around the contributed)\b/g,
  /Middleware-Kette/g,
];

const WORD: WordGuard = {
  word: /middleware/i,
  frozen: [...FROZEN_NAMES, ...FALSE_FRIENDS],
  allowed: {
    [SELF]: 'this guard names the retired word and the frozen names',
    'migrations/': 'applied migration files and their README are history; comments name the folder of their day',
    'src/conductor/migrations/': 'applied migration files are never edited',
    'packages/harness-knowledge-graph-neon/src/migrations/': 'applied migration files are never edited',
    'packages/plugin-api/CHANGELOG.md': 'a package changelog is history',
    'packages/harness-api-key-auth/': 'the package is a request handler (`requireApiKey`)',
    'src/mcp/': 'the public MCP router documents the order of its request handlers',
    'test/publicMcp/': 'drives the request handler chain of the public MCP router',
  },
};

/** Path form of the old folder: `middleware/` that is not the tail of another word. */
const OLD_PATH = /(^|[^A-Za-z0-9_-])middleware\//;

/** Tracked files outside the word scan that must not name a path under the old folder. */
const PATH_HISTORY: Readonly<Record<string, string>> = {
  'specs/': 'feature specs are history',
  'docs/CHANGELOG.md': 'history',
  'docs/changelog-journal-2026-07-06-to-2026-12-03.md': 'the frozen journal',
  'docs/changelog.d/': 'changelog fragments are written once; the one of this move names the old folder',
  'docs/adr/': 'earlier decision records keep their text and file names; 0479 names the old folder',
  'docs/areas/deployment.md': 'DEP-16 names the old folder and the path that is no longer read',
  'docs/upgrading.md': 'upgrade notes of released versions, and the entry of this move',
  'docs/terminology.md': 'the glossary names the former folder',
  'docs/creating-plugins.md': 'tells plugin repositories that the sibling path changed',
  'scripts/plugin-sdk-setup.mjs': 'says which refs it cannot build: those from before the move',
  'docs/dev-platform/': 'planning manifests of a finished wave',
  '.specify/': 'the spec-kit constitution of the first repository',
  'kernel/src/': 'covered by the word scan',
  'kernel/packages/': 'covered by the word scan',
  'kernel/test/': 'covered by the word scan',
  'kernel/migrations/': 'covered by the word scan',
};

const pathAllowed = (path: string): boolean =>
  Object.keys(PATH_HISTORY).some((entry) => (entry.endsWith('/') ? path.startsWith(entry) : path === entry));

function trackedFiles(): string[] {
  return execFileSync('git', ['ls-files', '-z'], { cwd: REPO, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0')
    .filter(Boolean);
}

const TEXT = /\.(ts|tsx|mts|mjs|cjs|js|json|md|yaml|yml|toml|sh|py|env|example|txt|html|css)$|(^|\/)(Dockerfile|\.dockerignore|\.gitignore|setup|idaria-dev|pre-commit)$/;

describe('the kernel lives in kernel/, the word middleware is gone', () => {
  it('no tracked path is under middleware/', () => {
    const old = trackedFiles().filter((path) => path === 'middleware' || path.startsWith('middleware/'));
    assert.deepEqual(old.slice(0, 20), [], 'files under middleware/: move them to kernel/ (ADR 0479)');
  });

  it('no build file, script or living document names a path under middleware/', () => {
    const hits: string[] = [];
    for (const path of trackedFiles()) {
      if (pathAllowed(path) || !TEXT.test(path) || path.endsWith('package-lock.json')) continue;
      let text: string;
      try {
        text = repoFile(path);
      } catch {
        continue; // a tracked file deleted in the working tree
      }
      text.split('\n').forEach((line, index) => {
        let rest = line;
        for (const name of FROZEN_NAMES) rest = rest.replace(name, ' ');
        if (OLD_PATH.test(rest)) hits.push(`${path}:${String(index + 1)} ${line.trim().slice(0, 160)}`);
      });
    }
    assert.deepEqual(hits, [], 'say kernel/…, or add the file to PATH_HISTORY with its reason');
  });

  it('kernel/src, kernel/packages, kernel/test and kernel/migrations do not say middleware', () => {
    assert.deepEqual(
      leftovers(WORD),
      [],
      'say kernel (KERNEL_ROOT, [kernel], "the kernel"); a deployment name belongs in FROZEN_NAMES, a request handler in FALSE_FRIENDS, each with its reason',
    );
  });

  it('every allow-list entry still covers a file that carries the word', () => {
    assert.deepEqual(staleAllowances(WORD, SELF), []);
  });

  it('finds the old spellings and leaves frozen names and false friends alone', () => {
    const old = [
      "const MIDDLEWARE_ROOT = path.resolve(HERE, '..', '..');",
      'console.log(`[middleware] listening on ${port}`);',
      '// the middleware persists the knowledge graph',
      "path.join(REPO_ROOT, 'middleware', 'assets')",
      '* Lives at `<middleware>/profiles/` regardless of dev vs. compiled',
      'Der Middleware-Log hat die Zeile',
    ];
    for (const line of old) assert.equal(findings(WORD, 'x.ts', line).length, 1, line);
    const kept = [
      'image: ghcr.io/byte5ai/idaria-middleware:${IDARIA_VERSION:-latest}',
      "MIDDLEWARE_URL: 'http://middleware:8080',",
      "const services = (env.UPDATER_SERVICES ?? 'middleware,web-ui')",
      "assert.equal(hostOf(env.get('UPDATER_HEALTH_URL')), 'middleware');",
      "{ HOSTNAME: 'idaria-middleware-1' }",
      'app.post(route, requireAuth, modelWork.middleware(kind));',
      'server.bodyCapMiddleware(),',
      '// Express middleware: the rest of the request is one administrator job.',
      '// the `requireAuth` middleware checks the cookie',
      '`<app bundle>/Resources/idaria/middleware`, i.e. INSIDE the signed bundle',
      'CI runs the Postgres suites in exactly one job, `middleware-pg`',
    ];
    for (const line of kept) assert.deepEqual(findings(WORD, 'x.ts', line), [], line);
  });
});

describe('frozen deployment names of the kernel (ADR 0479)', () => {
  it('Compose: service middleware, volume middleware-data, the image, MIDDLEWARE_URL, env files under kernel/', () => {
    const compose = repoFile('docker-compose.yaml');
    assert.match(compose, /\n {2}middleware:\n {4}image: ghcr\.io\/byte5ai\/idaria-middleware:\$\{IDARIA_VERSION:-latest\}\n/);
    assert.match(compose, /\n {6}- middleware-data:\/data\n/);
    assert.match(compose, /\nvolumes:\n(?:.*\n)*? {2}middleware-data:/);
    assert.match(compose, /MIDDLEWARE_URL: http:\/\/middleware:8080\n/);
    assert.match(compose, /kernel\/compose\.defaults\.env/);
    assert.match(compose, /path: kernel\/\.env\n/);
    assert.doesNotMatch(compose, /middleware\/\.env|middleware\/compose\.defaults\.env/);
  });

  it('the build overlay and the updater overlay name the same service', () => {
    assert.match(repoFile('docker-compose.build.yaml'), /\n {2}middleware:\n/);
    const update = repoFile('docker-compose.update.yaml');
    assert.match(update, /UPDATER_SERVICES: middleware,web-ui\n/);
    assert.match(update, /UPDATER_HEALTH_URL: http:\/\/middleware:8080\/health\n/);
    const config = repoFile('kernel/sidecars/updater/src/config.mjs');
    assert.match(config, /env\.UPDATER_SERVICES \?\? 'middleware,web-ui'/);
    assert.match(config, /env\.UPDATER_HEALTH_URL \?\? 'http:\/\/middleware:8080\/health'/);
  });

  it('release and pull-request builds push and tag the image under its name', () => {
    const publish = repoFile('.github/workflows/publish-images.yml');
    assert.match(publish, /- name: middleware\n\s+image: ghcr\.io\/byte5ai\/idaria-middleware\n/);
    assert.match(repoFile('.github/workflows/build.yml'), /name: middleware \(build, no push\)\n/);
    assert.match(repoFile('render.yaml'), /name: idaria-middleware\n/);
    assert.match(repoFile('fly/deploy.sh'), /MW_APP="idaria-middleware-\$\{SUFFIX\}"/);
    assert.match(repoFile('fly/deploy.sh'), /--config middleware\.fly\.toml/);
  });

  it('CI: the required check names stay, their jobs work in kernel/', () => {
    const ci = repoFile('.github/workflows/ci.yml');
    assert.match(ci, /\n {2}middleware:\n {4}name: middleware \(lint \+ typecheck \+ test\)\n/);
    assert.match(ci, /\n {2}middleware-checks:\n {4}name: middleware checks \(build, lint, typecheck\)\n/);
    // The kernel leg of the audit reports as `audit (high+critical block) (middleware)`.
    assert.match(
      ci,
      /\n {4}name: audit \(high\+critical block\) \(\$\{\{ matrix\.workspace == 'kernel' && 'middleware' \|\| matrix\.workspace \}\}\)\n/,
    );
    assert.match(ci, /\n {8}workspace: \[kernel, desktop\]\n/);
    assert.doesNotMatch(ci, /working-directory: middleware\b/);
    for (const workflow of ['adversarial-eval', 'golden-eval', 'memory-acl-mutation', 'auto-release', 'desktop-apps']) {
      assert.doesNotMatch(repoFile(`.github/workflows/${workflow}.yml`), /working-directory: middleware\b|middleware\/package-lock/, workflow);
    }
  });

  it('the desktop app stages the repository folder kernel/ into the bundle folder idaria/middleware', () => {
    assert.match(repoFile('desktop/scripts/stage-runtime.mjs'), /const mwSrc = path\.join\(repo, 'kernel'\);/);
    assert.match(repoFile('desktop/scripts/stage-runtime.mjs'), /const mwDest = path\.join\(runtime, 'middleware'\);/);
    assert.match(repoFile('desktop/electron-builder.yml'), /- from: runtime\/middleware\n\s+to: idaria\/middleware\n/);
    const paths = repoFile('desktop/src/paths.ts');
    assert.match(paths, /path\.join\(devRuntimeRoot\(\), 'kernel'\)/);
    assert.match(paths, /path\.join\(runtimeRoot\(\), 'middleware'\)/);
  });
});
