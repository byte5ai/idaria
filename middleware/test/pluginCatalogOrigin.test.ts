/**
 * #794 / ADR-0393 — "bundled" is where the kernel found a package, never
 * something a package says about itself. The bundled-only services
 * (`nativeToolRegistry`, `orchestratorRegistry`) and the dated service ramps
 * rest on this, so it is pinned against the real loader here.
 */

import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import { PluginCatalog } from '../src/plugins/manifestLoader.js';

const tmpRoot = mkdtempSync(join(tmpdir(), 'plugin-catalog-origin-'));
after(() => rmSync(tmpRoot, { recursive: true, force: true }));

/** A package root whose manifest claims every privilege a YAML file can spell. */
function packageRoot(dir: string, id: string): string {
  const root = join(tmpRoot, dir);
  mkdirSync(root, { recursive: true });
  writeFileSync(
    join(root, 'manifest.yaml'),
    [
      'schema_version: "1"',
      'origin: bundled',
      'bundled: true',
      'identity:',
      `  id: "${id}"`,
      '  name: "Origin probe"',
      '  version: "1.0.0"',
      '  kind: "system-function"',
      '  domain: "test.origin"',
      '  origin: bundled',
      'source:',
      '  origin: bundled',
      '',
    ].join('\n'),
  );
  return root;
}

async function catalogOf(
  sources: Array<{ packageRoot: string; origin?: 'bundled' | 'installed' }>,
): Promise<PluginCatalog> {
  const catalog = new PluginCatalog({ manifestDir: join(tmpRoot, 'no-manifests'), extraSources: () => sources });
  await catalog.load();
  return catalog;
}

describe('where a package was found decides its origin', () => {
  it('an uploaded or Hub-installed package is `installed`, whatever its manifest says', async () => {
    const catalog = await catalogOf([{ packageRoot: packageRoot('upload', '@acme/claims-bundled') }]);
    const entry = catalog.get('@acme/claims-bundled');
    assert.ok(entry, 'the manifest loads');
    assert.equal(entry.origin, 'installed');
    assert.equal(catalog.isBundledId('@acme/claims-bundled'), false);
  });

  it('only a source the kernel wiring marks is `bundled`', async () => {
    const catalog = await catalogOf([
      { packageRoot: packageRoot('image', '@idaria/in-the-image'), origin: 'bundled' },
    ]);
    assert.equal(catalog.get('@idaria/in-the-image')?.origin, 'bundled');
    assert.equal(catalog.isBundledId('@idaria/in-the-image'), true);
  });

  it('a package that takes the id of a bundled one reads as `installed`', async () => {
    const catalog = await catalogOf([
      { packageRoot: packageRoot('image-2', '@idaria/shadowed'), origin: 'bundled' },
      { packageRoot: packageRoot('upload-2', '@idaria/shadowed') },
    ]);
    assert.equal(catalog.get('@idaria/shadowed')?.origin, 'installed');
    assert.equal(catalog.isBundledId('@idaria/shadowed'), true, 'the image still ships that id');
  });
});
