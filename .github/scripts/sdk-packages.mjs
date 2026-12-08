#!/usr/bin/env node
// The four SDK packages that plugin repositories build against are published to
// the public npm registry (ADR 0405). This script is the one place that knows
// which packages those are and what a publishable tarball of them may contain.
//
//   node .github/scripts/sdk-packages.mjs check
//       CI. Packs each package from the built workspace (run `npm run build` in
//       middleware/ first), checks its metadata and file list, and compares it
//       with the version of the same number on npm: a version that is already
//       published must not change its content, so a change needs a version bump.
//       With SDK_VERSION_BASE=<git rev> it also fails a package whose sources or
//       consumer fields changed against that revision while its version did not.
//
//   node .github/scripts/sdk-packages.mjs pack <outDir>
//       Release, job without publish rights. Same checks as `check`, then writes
//       the tarballs of the versions npm does not have yet to <outDir> together
//       with `plan.json`.
//
//   node .github/scripts/sdk-packages.mjs publish <outDir>
//       Release, job with the OIDC token. Publishes the tarballs listed in
//       <outDir>/plan.json, in order, each only if npm still does not have that
//       version. Authenticates through npm trusted publishing; there is no token.
//
// Everything runs `npm` with --ignore-scripts. Nothing here reads a secret.

import { execFileSync, spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MIDDLEWARE = path.join(REPO_ROOT, 'middleware');

export const REPOSITORY_URL = 'git+https://github.com/byte5ai/idaria.git';

/** Publish order: a package comes after the packages it peers on. */
export const SDK_PACKAGES = Object.freeze([
  { name: '@idaria/plugin-api', dir: 'middleware/packages/plugin-api' },
  { name: '@idaria/llm-provider-api', dir: 'middleware/packages/llm-provider-api' },
  { name: '@idaria/plugin-ui-helpers', dir: 'middleware/packages/harness-ui-helpers' },
  { name: '@idaria/channel-sdk', dir: 'middleware/packages/harness-channel-sdk' },
]);

/**
 * package.json fields no consumer resolves through. Every other field counts,
 * so a new resolution field (`imports`, `typesVersions`, …) is covered.
 */
export const NON_CONSUMER_FIELDS = Object.freeze([
  'private', 'description', 'keywords', 'scripts', 'devDependencies', 'publishConfig', 'files',
  'repository', 'homepage', 'bugs', 'author', 'contributors', 'funding',
]);

/** Root documents a published version may change without a new version. */
const DOC_FILES = new Set(['README.md', 'CHANGELOG.md']);

const ROOT_FILES = new Set(['package.json', 'README.md', 'LICENSE', 'CHANGELOG.md']);
const DIST_FILE = /^dist\/[A-Za-z0-9_./-]+\.(js|d\.ts)$/;

/** Problems with a package.json that would be published. Empty when it is fit to publish. */
export function manifestProblems(pkg, { name, dir }) {
  const problems = [];
  if (pkg.name !== name) problems.push(`name is ${JSON.stringify(pkg.name)}, expected ${name}`);
  if (pkg.private) problems.push('is "private": true');
  if (typeof pkg.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(pkg.version)) {
    problems.push(`version ${JSON.stringify(pkg.version)} is not a plain x.y.z release`);
  }
  if (pkg.license !== 'MIT') problems.push('license is not MIT');
  if (pkg.publishConfig?.access !== 'public') problems.push('publishConfig.access is not "public"');
  if (pkg.publishConfig?.provenance !== true) problems.push('publishConfig.provenance is not true');
  if (pkg.publishConfig?.registry !== undefined) problems.push('publishConfig.registry must not be set');
  if (pkg.repository?.url !== REPOSITORY_URL) problems.push(`repository.url is not ${REPOSITORY_URL}`);
  if (pkg.repository?.directory !== dir) problems.push(`repository.directory is not ${dir}`);
  if (!Array.isArray(pkg.files) || !pkg.files.includes('dist')) problems.push('files does not list "dist"');
  // The kernel image provides every @idaria package at runtime; a published SDK
  // package must not pull anything of its own into a plugin's install.
  if (pkg.dependencies && Object.keys(pkg.dependencies).length > 0) {
    problems.push(`has dependencies (${Object.keys(pkg.dependencies).join(', ')}); SDK packages may only have peers`);
  }
  for (const [peer, range] of Object.entries(pkg.peerDependencies ?? {})) {
    if (range === '*' || range === '' || range === 'latest') problems.push(`peer ${peer} has no range (${JSON.stringify(range)})`);
  }
  for (const hook of ['preinstall', 'install', 'postinstall', 'prepare', 'prepack', 'postpack', 'prepublish', 'prepublishOnly', 'publish', 'postpublish']) {
    if (pkg.scripts?.[hook]) problems.push(`defines the lifecycle script "${hook}"`);
  }
  return problems;
}

/** Problems with the file list of a packed tarball (paths relative to the package root). */
export function fileListProblems(files) {
  const problems = [];
  for (const file of files) {
    if (ROOT_FILES.has(file) || DIST_FILE.test(file)) continue;
    problems.push(`unexpected file in the tarball: ${file}`);
  }
  for (const required of ['package.json', 'LICENSE', 'dist/index.js', 'dist/index.d.ts']) {
    if (!files.includes(required)) problems.push(`missing from the tarball: ${required}`);
  }
  return problems;
}

/** package.json reduced to the fields a consumer resolves through, as stable JSON. */
export function consumerView(pkg) {
  const out = {};
  for (const key of Object.keys(pkg)) if (!NON_CONSUMER_FIELDS.includes(key)) out[key] = pkg[key];
  return JSON.stringify(canonical(out));
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonical(value[k])]));
  }
  return value;
}

/**
 * Differences between two unpacked tarballs, each a Map of path -> Buffer.
 * package.json is compared without NON_CONSUMER_FIELDS, so a changed
 * devDependency, script or description does not demand a new version; README
 * and CHANGELOG are documentation; every other file counts byte for byte.
 */
export function contentDifferences(local, published) {
  const diffs = [];
  const paths = [...new Set([...local.keys(), ...published.keys()])].sort();
  for (const file of paths) {
    const a = local.get(file);
    const b = published.get(file);
    if (DOC_FILES.has(file)) continue;
    if (!a) { diffs.push(`only in the published version: ${file}`); continue; }
    if (!b) { diffs.push(`only in the local build: ${file}`); continue; }
    if (file === 'package.json') {
      const left = consumerView(JSON.parse(a.toString('utf8')));
      const right = consumerView(JSON.parse(b.toString('utf8')));
      if (left !== right) diffs.push('package.json differs in a field consumers resolve through');
      continue;
    }
    if (!a.equals(b)) diffs.push(`changed: ${file}`);
  }
  return diffs;
}

/**
 * The registry-free half of the content rule. A released version may sit
 * between "tagged" and "on npm" for many minutes, and two releases build in
 * parallel (ADR 0370); comparing with npm alone would let a second change slip
 * in under the same number. So a pull request that changes a package's
 * sources or a consumer field of its package.json must also change its
 * version. `changed` lists repository paths changed against the base.
 */
export function bumpProblems({ dir, changed, basePkg, headPkg }) {
  if (!basePkg) return [];
  const sourceChanged = changed.some((file) => file.startsWith(`${dir}/src/`));
  const baseView = consumerView({ ...basePkg, version: undefined });
  const headView = consumerView({ ...headPkg, version: undefined });
  const fieldsChanged = baseView !== headView;
  if ((!sourceChanged && !fieldsChanged) || basePkg.version !== headPkg.version) return [];
  const what = sourceChanged ? 'its sources' : 'a field of package.json that consumers resolve through';
  return [`changes ${what} but keeps version ${headPkg.version}; raise the version (ADR 0405)`];
}

/**
 * Reads `npm view <name>@<version> version` output. Returns true when npm has
 * the version, false when it has neither the package nor that version, and
 * throws on anything else (network, auth, registry error): never guess.
 */
export function interpretView({ status, stdout, stderr }, spec) {
  if (status === 0) return stdout.trim().length > 0;
  if (/\bE404\b|404 Not Found|is not in this registry/i.test(`${stdout}\n${stderr}`)) return false;
  throw new Error(`npm view ${spec} failed (exit ${status}): ${stderr.trim() || stdout.trim()}`);
}

/**
 * True when `npm publish` failed because the version is already there or staged:
 * npm answers a second publish of one version with E409 ("Cannot publish over
 * previously staged version") before `npm view` shows it (ADR 0405).
 */
export function isVersionConflict({ stdout = '', stderr = '' }) {
  return /\bE409\b|cannot publish over (the )?previously (published|staged) version/i.test(`${stdout}\n${stderr}`);
}

/** -1, 0 or 1 for two plain x.y.z versions. */
export function compareVersions(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  }
  return 0;
}

/**
 * The dist-tag for a new version. Releases finish out of order (ADR 0370), and
 * npm moves `latest` to whatever was published last, so a version older than
 * the current `latest` goes under `previous` instead of pulling `latest` back.
 */
export function distTagFor(version, latest) {
  // A `latest` that is no plain release (the owner's one-off bootstrap
  // version `0.0.0-placeholder`, see the handoff) is always replaced.
  if (!latest || !/^\d+\.\d+\.\d+$/.test(latest)) return 'latest';
  return compareVersions(version, latest) < 0 ? 'previous' : 'latest';
}

function latestVersion(name) {
  const result = npm(['view', name, 'dist-tags.latest', '--ignore-scripts']);
  return interpretView(result, `${name} dist-tags.latest`) ? result.stdout.trim() : null;
}

function npm(args, options = {}) {
  return spawnSync('npm', args, { encoding: 'utf8', cwd: MIDDLEWARE, ...options });
}

function isPublished(name, version) {
  const spec = `${name}@${version}`;
  return interpretView(npm(['view', spec, 'version', '--ignore-scripts']), spec);
}

function readTree(root) {
  const files = new Map();
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const full = path.join(dir, entry);
      const stat = lstatSync(full);
      if (stat.isDirectory()) walk(full);
      else if (stat.isFile()) files.set(path.relative(root, full).split(path.sep).join('/'), readFileSync(full));
      else throw new Error(`not a regular file in a tarball: ${path.relative(root, full)}`);
    }
  };
  walk(root);
  return files;
}

function unpack(tarball, into) {
  mkdirSync(into, { recursive: true });
  execFileSync('tar', ['-xzf', tarball, '-C', into]);
  return readTree(path.join(into, 'package'));
}

function packOne(target, destination) {
  const result = npm(['pack', '-w', target.name, '--json', '--ignore-scripts', '--pack-destination', destination]);
  if (result.status !== 0) throw new Error(`npm pack -w ${target.name} failed: ${result.stderr.trim()}`);
  const [info] = JSON.parse(result.stdout);
  return path.join(destination, info.filename);
}

function fetchPublished(name, version, destination) {
  const result = npm(['pack', `${name}@${version}`, '--json', '--ignore-scripts', '--pack-destination', destination]);
  if (result.status !== 0) throw new Error(`npm pack ${name}@${version} failed: ${result.stderr.trim()}`);
  const [info] = JSON.parse(result.stdout);
  return path.join(destination, info.filename);
}

/** Packs and checks every SDK package; returns the plan and the problems found. */
function inspectAll(work) {
  const plan = [];
  const problems = [];
  for (const target of SDK_PACKAGES) {
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, target.dir, 'package.json'), 'utf8'));
    const label = `${target.name}@${pkg.version}`;
    const own = manifestProblems(pkg, target);
    const local = path.join(work, target.name.replace('/', '__'));
    mkdirSync(local, { recursive: true });
    const tarball = packOne(target, local);
    const localFiles = unpack(tarball, path.join(local, 'local'));
    own.push(...fileListProblems([...localFiles.keys()]));

    if (isPublished(target.name, pkg.version)) {
      const publishedFiles = unpack(fetchPublished(target.name, pkg.version, local), path.join(local, 'published'));
      const diffs = contentDifferences(localFiles, publishedFiles);
      if (diffs.length > 0) {
        own.push(`${label} is already on npm with different content; raise the version (ADR 0405):\n      ${diffs.slice(0, 20).join('\n      ')}`);
      } else {
        console.log(`= ${label} is on npm with the same content`);
      }
    } else {
      console.log(`+ ${label} is not on npm yet (${localFiles.size} files)`);
      plan.push({ name: target.name, version: pkg.version, tarball });
    }
    problems.push(...own.map((p) => `${label}: ${p}`));
  }
  return { plan, problems };
}

function failWith(problems) {
  for (const problem of problems) console.error(`::error::${problem}`);
  process.exit(1);
}

function git(args) {
  return execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' });
}

/** Problems from bumpProblems for every SDK package against the git revision `base`. */
function bumpProblemsAgainst(base) {
  const problems = [];
  for (const target of SDK_PACKAGES) {
    const headPkg = JSON.parse(readFileSync(path.join(REPO_ROOT, target.dir, 'package.json'), 'utf8'));
    let basePkg = null;
    try {
      basePkg = JSON.parse(git(['show', `${base}:${target.dir}/package.json`]));
    } catch {
      basePkg = null; // the package is new in this change
    }
    const changed = git(['diff', '--name-only', base, 'HEAD', '--', target.dir]).split('\n').filter(Boolean);
    problems.push(...bumpProblems({ dir: target.dir, changed, basePkg, headPkg }).map((p) => `${target.name}: ${p}`));
  }
  return problems;
}

function main(argv) {
  const [command, outDir] = argv;
  if (command === 'check' || command === 'pack') {
    if (command === 'pack' && !outDir) failWith(['usage: sdk-packages.mjs pack <outDir>']);
    const work = mkdtempSync(path.join(tmpdir(), 'idaria-sdk-'));
    try {
      const { plan, problems } = inspectAll(work);
      // CI sets SDK_VERSION_BASE (the pull request's base) once publishing is on.
      const base = command === 'check' ? process.env.SDK_VERSION_BASE : '';
      if (base) problems.push(...bumpProblemsAgainst(base));
      if (problems.length > 0) failWith(problems);
      if (command === 'pack') {
        const out = path.resolve(outDir);
        mkdirSync(out, { recursive: true });
        const entries = plan.map(({ name, version, tarball }) => {
          const file = path.basename(tarball);
          writeFileSync(path.join(out, file), readFileSync(tarball));
          return { name, version, file };
        });
        writeFileSync(path.join(out, 'plan.json'), `${JSON.stringify(entries, null, 2)}\n`);
        console.log(`${entries.length} package(s) to publish`);
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
    return;
  }
  if (command === 'publish') {
    if (!outDir) failWith(['usage: sdk-packages.mjs publish <outDir>']);
    const out = path.resolve(outDir);
    const entries = JSON.parse(readFileSync(path.join(out, 'plan.json'), 'utf8'));
    const known = new Set(SDK_PACKAGES.map((p) => p.name));
    for (const { name, version, file } of entries) {
      if (!known.has(name)) failWith([`plan names ${name}, which is not an SDK package`]);
      if (path.basename(file) !== file) failWith([`plan names a file outside ${out}: ${file}`]);
      const packed = JSON.parse(execFileSync('tar', ['-xOzf', path.join(out, file), 'package/package.json'], { encoding: 'utf8' }));
      if (packed.name !== name || packed.version !== version) {
        failWith([`${file} holds ${packed.name}@${packed.version}, the plan says ${name}@${version}`]);
      }
      if (isPublished(name, version)) {
        console.log(`= ${name}@${version} is already on npm, skipped`);
        continue;
      }
      const tag = distTagFor(version, latestVersion(name));
      console.log(`publishing ${name}@${version} (dist-tag ${tag})`);
      const result = npm(
        ['publish', path.join(out, file), '--access', 'public', '--provenance', '--tag', tag, '--ignore-scripts'],
        { stdio: ['inherit', 'inherit', 'pipe'] },
      );
      if (result.stderr) process.stderr.write(result.stderr);
      if (result.status === 0) continue;
      // E409: the same version was published or staged by a parallel release
      // run, and `npm view` may not show it yet. Skip it, loudly; any other
      // publish error still fails the job below.
      if (isVersionConflict(result)) {
        console.log(`= ${name}@${version} already on npm, skipping (npm answered E409 to the publish)`);
        continue;
      }
      // Releases build in parallel (ADR 0370): a second run of the same version
      // may have published it a moment ago. The content check of `pack` and of
      // CI guarantees that a version has one content, so that counts as done.
      if (isPublished(name, version)) {
        console.log(`= ${name}@${version} was published by a parallel release run`);
        continue;
      }
      failWith([`npm publish ${name}@${version} failed (exit ${result.status})`]);
    }
    return;
  }
  failWith(['usage: sdk-packages.mjs check | pack <outDir> | publish <outDir>']);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
