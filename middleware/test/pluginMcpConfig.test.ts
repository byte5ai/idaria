/**
 * #2543 — a plugin's `ctx.mcp` call connects with the config the kernel builds
 * from the stored row (`pluginMcpConfig`), the same `mcpRowToConfig` mapping
 * the runtime uses: non-secret placeholders are filled into the endpoint and
 * the static headers of an http/sse server, and the plugin supplies nothing
 * but the server id.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { McpServerRow } from '@idaria/orchestrator';

import { mcpRowToConfig, pluginMcpConfig } from '../src/agents/subAgentToolHydration.js';

function httpRow(over: Partial<Record<keyof McpServerRow, unknown>> = {}): McpServerRow {
  return {
    id: '2543aaaa-0000-4000-8000-000000002543',
    name: 'templated-http',
    transport: 'http',
    endpoint: 'https://{tenant}.example.com/mcp?region={region}',
    headers: { 'X-Tenant': '{tenant}', 'X-Fixed': 'static', 'X-Secret': '{apiKey}' },
    config: { tenant: 'acme', region: 'eu' },
    configSchema: [],
    status: 'enabled',
    discoveredTools: [],
    privacyBypass: false,
    ...over,
  } as unknown as McpServerRow;
}

describe('plugin ctx.mcp config (#2543)', () => {
  it('fills non-secret placeholders into the endpoint and the static headers', () => {
    const row = httpRow();
    const cfg = pluginMcpConfig(row.id, [row]);
    assert.equal(cfg?.endpoint, 'https://acme.example.com/mcp?region=eu');
    assert.equal(cfg?.headers?.['X-Tenant'], 'acme');
    assert.equal(cfg?.headers?.['X-Fixed'], 'static');
    // A secret placeholder is left for the vault at connect time.
    assert.equal(cfg?.headers?.['X-Secret'], '{apiKey}');
  });

  it('dials what the runtime dials for the same server', () => {
    for (const transport of ['http', 'sse'] as const) {
      const row = httpRow({ transport });
      const { privacyBypass: _flag, ...runtime } = mcpRowToConfig(row);
      assert.deepEqual(pluginMcpConfig(row.id, [row]), runtime, transport);
    }
  });

  it('builds the config from the stored row only, by server id', () => {
    const row = httpRow();
    const other = httpRow({ id: 'other', endpoint: 'https://other.example.com/mcp', headers: {} });
    assert.equal(pluginMcpConfig(row.id, [other, row])?.endpoint, 'https://acme.example.com/mcp?region=eu');
    assert.equal(pluginMcpConfig('missing', [row]), undefined);
  });

  it('refuses a disabled server', () => {
    const row = httpRow({ status: 'disabled' });
    assert.equal(pluginMcpConfig(row.id, [row]), undefined);
  });

  it('never carries the operator privacy bypass into a plugin call', () => {
    const row = httpRow({ privacyBypass: true });
    assert.equal(mcpRowToConfig(row).privacyBypass, true);
    const cfg = pluginMcpConfig(row.id, [row]);
    assert.ok(cfg);
    assert.equal('privacyBypass' in cfg, false);
  });
});
