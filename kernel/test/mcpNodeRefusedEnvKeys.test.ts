import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import type { AgentGraphStore, McpServerConfig, McpServerRow } from '@idaria/orchestrator';

import { mcpNode, stdioRefusedEnvKeys } from '../src/routes/agentBuilder.js';
import { McpConfigService } from '../src/services/mcpConfigService.js';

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

  it('#2906 — names a stored key outside the save pattern that is no placeholder', () => {
    const r = { ...row('stdio', ['my-key', 'api-token', 'API_KEY']), endpoint: 'npx -y example --token {api-token}' } as McpServerRow;
    assert.deepEqual(stdioRefusedEnvKeys(r), [{ key: 'my-key', reason: 'invalid' }]);
  });

  it('is empty for a clean stdio server and for http/sse', () => {
    assert.deepEqual(mcpNode(row('stdio', ['API_KEY'])).refusedEnvKeys, []);
    // An http field is a URL placeholder, never an environment variable.
    assert.deepEqual(stdioRefusedEnvKeys(row('http', ['PATH'])), []);
  });
});

describe('#2906 — the spawn env refuses a stored key outside the save rule', () => {
  function service(r: McpServerRow): McpConfigService {
    return new McpConfigService({
      graph: { listMcpServers: async () => [r] } as unknown as AgentGraphStore,
      vault: { get: async () => undefined, set: async () => undefined },
    });
  }
  const cfg = { id: '2529aaaa-0000-4000-8000-000000002529', name: 'x', transport: 'stdio' } as McpServerConfig;

  it('throws naming a valued key that is neither a variable name nor a placeholder', async () => {
    const r = { ...row('stdio', ['my-key', 'API_KEY']), config: { 'my-key': 'v', API_KEY: 'k' } } as McpServerRow;
    await assert.rejects(service(r).getConfigEnv(cfg), /stdio config field "my-key" cannot be set as an environment variable \(invalid\)/);
  });

  it('passes variable names and command-line placeholders as before', async () => {
    const r = {
      ...row('stdio', ['api-token', 'API_KEY']),
      endpoint: 'npx -y example --token {api-token}',
      config: { 'api-token': 't', API_KEY: 'k' },
    } as McpServerRow;
    assert.deepEqual(await service(r).getConfigEnv(cfg), { 'api-token': 't', API_KEY: 'k' });
  });

  it('a refused key without a value does not block the spawn', async () => {
    const r = { ...row('stdio', ['my-key', 'API_KEY']), config: { API_KEY: 'k' } } as McpServerRow;
    assert.deepEqual(await service(r).getConfigEnv(cfg), { API_KEY: 'k' });
  });
});
