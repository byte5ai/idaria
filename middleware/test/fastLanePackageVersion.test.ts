/**
 * `@idaria/fast-path` renamed its exports without an alias. The package keeps
 * its name (it is a frozen plugin id), so the version is what tells a consumer
 * apart, and the released canvas plugin, which imports the old export as a
 * value, must not reach that import.
 *
 * Pinned here:
 *   - the version is a breaking step from 0.7.0 (0.x: the minor), the same in
 *     package.json, manifest.yaml and the lockfile;
 *   - the old runtime exports are gone and the new ones are there;
 *   - `@idaria/ui-orchestrator` 0.8.2, the last release that imports
 *     `FAST_PATH_SERVICE`, is stopped by name before any of its code is
 *     imported: installed, by its retired kind (`kind_retired`); coming in, by
 *     its `compat.core` range.
 */
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import semver from 'semver';
import YAML from 'yaml';

import * as fastLane from '../packages/harness-plugin-fast-lane/src/index.js';
import { classifyActivationError } from '../src/plugins/activationFailure.js';
import { checkCoreCompat } from '../src/plugins/coreCompat.js';
import { RetiredPluginKindError } from '../src/plugins/retiredAgentPlugins.js';
import { retiredManifestKind } from '../src/plugins/retiredPluginKinds.js';

const MIDDLEWARE = path.join(fileURLToPath(new URL('.', import.meta.url)), '..');
const PACKAGE_DIR = path.join(MIDDLEWARE, 'packages', 'harness-plugin-fast-lane');

/** What the last release of the canvas plugin that imports the old export declares. */
const RELEASED_CANVAS_PLUGIN = {
  id: '@idaria/ui-orchestrator',
  version: '0.8.2',
  kind: 'system-module',
  compat_core: '>=1.139.0 <2.0',
};

describe('@idaria/fast-path — the export rename is a breaking version, and old consumers stop by name', () => {
  it('the package is 0.8.0 or later in package.json, manifest.yaml and the lockfile', () => {
    const pkg = JSON.parse(readFileSync(path.join(PACKAGE_DIR, 'package.json'), 'utf8')) as { name: string; version: string };
    const manifest = YAML.parse(readFileSync(path.join(PACKAGE_DIR, 'manifest.yaml'), 'utf8')) as {
      identity: { id: string; version: string };
    };
    const lock = JSON.parse(readFileSync(path.join(MIDDLEWARE, 'package-lock.json'), 'utf8')) as {
      packages: Record<string, { name?: string; version?: string }>;
    };
    assert.equal(pkg.name, '@idaria/fast-path');
    assert.equal(manifest.identity.id, '@idaria/fast-path');
    assert.ok(semver.gte(pkg.version, '0.8.0'), `the export rename needs a breaking version; found ${pkg.version}`);
    assert.equal(manifest.identity.version, pkg.version);
    assert.equal(lock.packages['packages/harness-plugin-fast-lane']?.version, pkg.version);
  });

  it('the old runtime exports are gone, with no alias, and the new ones exist', () => {
    const exported = fastLane as Record<string, unknown>;
    for (const gone of ['FAST_PATH_SERVICE', 'createFastPathService', 'parseFastPathTools', 'parseFastPathChannels']) {
      assert.equal(gone in exported, false, `${gone} is exported again`);
    }
    assert.equal(typeof exported['FAST_LANE_SERVICE'], 'string');
    for (const now of ['createFastLaneService', 'parseFastLaneTools', 'parseFastLaneChannels']) {
      assert.equal(typeof exported[now], 'function', `${now} is not exported`);
    }
  });

  it('the released canvas plugin, once installed, is stopped by its retired kind before its code is imported', () => {
    const retired = retiredManifestKind(RELEASED_CANVAS_PLUGIN.kind);
    assert.ok(retired, 'system-module is no longer listed as a retired kind');
    const error = new RetiredPluginKindError(RELEASED_CANVAS_PLUGIN.id, RELEASED_CANVAS_PLUGIN.kind);
    assert.equal(classifyActivationError(error), 'kind_retired');
    assert.match(error.message, /@idaria\/ui-orchestrator/);
    assert.match(error.message, /system-function/);
  });

  it('an upload or install of the released canvas plugin is refused by its compat.core range', () => {
    const hostPluginApi = (
      JSON.parse(readFileSync(path.join(MIDDLEWARE, 'packages', 'plugin-api', 'package.json'), 'utf8')) as { version: string }
    ).version;
    assert.equal(semver.major(hostPluginApi), 2);
    const refusal = checkCoreCompat(RELEASED_CANVAS_PLUGIN, hostPluginApi);
    assert.equal(refusal?.reason, 'unsatisfied');
    assert.match(refusal?.message ?? '', /@idaria\/ui-orchestrator/);
  });
});
