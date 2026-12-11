import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import type { McpServerRow } from '@idaria/orchestrator';

import { mcpNode, stdioRefusedEnvKeys } from '../src/routes/agentBuilder.js';

/**
 * #2529 / ADR-0402 — the MCP server list names the stored stdio config keys the
 * spawn check refuses, so the administrator sees why a server does not start.
 */

function row(transport: 'stdio' | 'http', keys: readonly string[]): McpServerRow {
  return {
    id: '2529aaaa-0000-4000-8000-000000002529',
    name: 'refused-keys',
    transport,
    endpoint: transport === 'stdio' ? 'npx -y -- example' : 'https://example.com/mcp',
    headers: {},
    config: {},
    configSchema: keys.map((key) => ({ key, label: key, type: 'string', required: false, secret: false })),
    status: 'enabled',
    lastDiscoveredAt: null,
    discoveredTools: [],
    signInMode: 'service',
    source: 'marketplace',
    mcpSourceId: null,
    license: null,
    author: null,
    sourceUrl: null,
    privacyBypass: false,
    kgIngest: false,
  } as unknown as McpServerRow;
}

describe('MCP server node: refused env keys (#2529)', () => {
  it('lists reserved and malformed stored keys with the reason', () => {
    const node = mcpNode(row('stdio', ['API_KEY', 'NODE_OPTIONS', 'LD_PRELOAD', 'A=B', 'npm_config_cache']));
    assert.deepEqual(node.refusedEnvKeys, [
      { key: 'NODE_OPTIONS', reason: 'reserved' },
      { key: 'LD_PRELOAD', reason: 'reserved' },
      { key: 'A=B', reason: 'invalid' },
    ]);
  });

  it('is empty for a clean stdio server and for http/sse', () => {
    assert.deepEqual(mcpNode(row('stdio', ['API_KEY'])).refusedEnvKeys, []);
    // An http field is a URL placeholder, never an environment variable.
    assert.deepEqual(stdioRefusedEnvKeys(row('http', ['PATH'])), []);
  });
});
