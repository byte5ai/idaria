import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { adaptManifestV1 } from '../src/plugins/manifestLoader.js';

/**
 * ADR-0393 — `permissions.kernel_capabilities` names the kernel capabilities
 * a plugin asks to run through `ctx.tools.invoke` when no agent's grant
 * covers the call.
 */

function manifest(permissions: Record<string, unknown>): Record<string, unknown> {
  return {
    schema_version: '1',
    identity: {
      id: 'de.byte5.integration.kernel-caps',
      kind: 'integration',
      domain: 'test',
      name: 'Kernel capability declarer',
      version: '1.0.0',
    },
    permissions,
  };
}

function declared(permissions: Record<string, unknown>): string[] | undefined {
  const plugin = adaptManifestV1(manifest(permissions));
  assert.ok(plugin, 'the manifest must adapt');
  return plugin.permissions_summary.kernel_capabilities;
}

describe('permissions.kernel_capabilities', () => {
  it('defaults to none', () => {
    assert.deepEqual(declared({}), []);
  });

  it('keeps known capability ids, once each', () => {
    assert.deepEqual(declared({ kernel_capabilities: ['calendar', 'sandbox', 'calendar'] }), [
      'calendar',
      'sandbox',
    ]);
  });

  it('drops what is not a kernel capability instead of rejecting the manifest', () => {
    assert.deepEqual(
      declared({ kernel_capabilities: ['sandbox', 'kernel:calendar', 'execute', '*', 7, null] }),
      ['sandbox'],
    );
  });

  it('ignores a value that is not a list', () => {
    assert.deepEqual(declared({ kernel_capabilities: 'sandbox' }), []);
    assert.deepEqual(declared({ kernel_capabilities: true }), []);
  });
});
