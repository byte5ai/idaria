import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

import { adaptManifestV1 } from '../src/plugins/manifestLoader.js';

/**
 * #2574 (ADR 0425, D5) — `lifecycle.uninstall_policy` is accepted, never
 * evaluated, and named deprecated once per plugin. The boilerplate and the
 * reference plugins no longer ship it.
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function manifest(id: string): Record<string, unknown> {
  return {
    schema_version: '1',
    identity: { id, kind: 'tool', domain: 'test.policy', name: 'Policy', version: '1.0.0' },
    lifecycle: { entry: 'dist/index.js', uninstall_policy: { entities: 'delete', memory: 'delete', secrets: 'delete' } },
  };
}

describe('#2574 lifecycle.uninstall_policy', () => {
  it('still loads, and warns once per plugin', () => {
    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => void warnings.push(args.map(String).join(' '));
    try {
      assert.ok(adaptManifestV1(manifest('de.test.uninstall-policy-a')));
      assert.ok(adaptManifestV1(manifest('de.test.uninstall-policy-a')));
      assert.ok(adaptManifestV1(manifest('de.test.uninstall-policy-b')));
    } finally {
      console.warn = original;
    }
    const notices = warnings.filter((w) => w.includes('uninstall_policy is deprecated'));
    assert.equal(notices.length, 2);
    assert.match(notices[0] ?? '', /de\.test\.uninstall-policy-a/);
  });

  it('is gone from the boilerplate and the reference plugins', async () => {
    for (const rel of [
      'assets/boilerplate/tool/manifest.yaml',
      'assets/boilerplate/integration/manifest.yaml',
      'packages/agent-reference-maximum/manifest.yaml',
      'packages/agent-seo-analyst/manifest.yaml',
    ]) {
      assert.doesNotMatch(await readFile(join(ROOT, rel), 'utf8'), /uninstall_policy/, rel);
    }
  });
});
