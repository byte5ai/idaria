/**
 * Loads the kernel's own functions from the BUILT kernel, so the
 * migration derives names, checksums and archives exactly as the kernel that
 * will boot afterwards does. Dependencies (pg, better-sqlite3, yaml) are
 * resolved from `kernel/node_modules` as well: this directory has none.
 */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
/**
 * The built kernel: `kernel/` of this checkout, or the directory in
 * REBRAND_KERNEL_DIR (`/app` inside the idaria image, where the tool runs
 * next to the volume). Read at import; the CLI sets it from --kernel-dir
 * before it imports this module.
 */
export const KERNEL_DIR = process.env['REBRAND_KERNEL_DIR']
  ? path.resolve(process.env['REBRAND_KERNEL_DIR'])
  : path.join(REPO_ROOT, 'kernel');
const DIST = path.join(KERNEL_DIR, 'dist');

const requireFromKernel = createRequire(path.join(KERNEL_DIR, 'package.json'));

/** A dependency of the kernel (`pg`, `better-sqlite3`, `yaml`). */
export function kernelDependency(name) {
  return requireFromKernel(name);
}

async function distModule(relative) {
  const file = path.join(DIST, relative);
  if (!existsSync(file)) {
    throw new Error(
      `kernel module ${relative} not found under ${DIST}. Build the kernel of the idaria checkout first (cd kernel && npm install && npm run build), or point --kernel-dir at an installed idaria kernel (/app in the image)`,
    );
  }
  return import(pathToFileURL(file).href);
}

let cached;

/** The kernel functions this tool uses, loaded once. */
export async function loadKernel() {
  if (cached) return cached;
  const [grants, blueprint, migrations, zip] = await Promise.all([
    distModule('platform/pluginSqlGrants.js'),
    distModule('platform/blueprintDatabase.js'),
    distModule('platform/pluginMigrations.js'),
    distModule('plugins/zipExtractor.js'),
  ]);
  cached = {
    sanitizedPluginPrefix: grants.sanitizedPluginPrefix,
    PLUGIN_LEDGER_NAMESPACE: grants.PLUGIN_LEDGER_NAMESPACE,
    blueprintDatabaseNames: blueprint.blueprintDatabaseNames,
    migrationChecksum: migrations.migrationChecksum,
    listMigrationFiles: migrations.listMigrationFiles,
    extractZipToDir: zip.extractZipToDir,
  };
  return cached;
}
