import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import express from 'express';

import {
  isMcpConfigEnvUnavailable,
  MCP_CONFIG_ENV_UNAVAILABLE,
  type McpAuthProvider,
  type McpServerConfig,
} from '@idaria/orchestrator';

import { createAgentBuilderRouter } from '../src/routes/agentBuilder.js';
import { McpManager } from './_helpers/kernelBuiltHolders.js';

/**
 * #2530 — when the environment of a stdio server's config cannot be resolved
 * (`getConfigEnv` throws, a Vault read fails), the connect fails with
 * `config_env_unavailable` and no process is started. Before, the error was
 * swallowed and the child started without its variables.
 */

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'stdioMcpServer.mjs');
const CAUSE = 'vault read failed: internal-detail-4711';

function failingEnvAuth(): McpAuthProvider {
  return {
    getToken: () => Promise.resolve(null),
    onAuthFailure: () => Promise.resolve(null),
    getConfigEnv: () => Promise.reject(new Error(CAUSE)),
  };
}

function stdioServer(marker: string): McpServerConfig {
  return {
    id: '2530aaaa-0000-4000-8000-000000002530',
    name: 'env-fixture',
    transport: 'stdio',
    endpoint: `"${process.execPath}" "${FIXTURE}"`,
    env: { MCP_FIXTURE_MARKER: marker, MCP_FIXTURE_MODE: 'ok' },
  };
}

async function withDir<T>(fn: (marker: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'idaria-mcp-env-'));
  try {
    return await fn(join(dir, 'spawned.log'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Process start is asynchronous; give a wrongly spawned child time to write. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 200));
}

describe('stdio MCP config env fails closed (#2530)', () => {
  it('listTools rejects with config_env_unavailable and starts nothing', async () => {
    await withDir(async (marker) => {
      const manager = new McpManager({ auth: failingEnvAuth() });
      const warn = console.warn;
      const warned: string[] = [];
      console.warn = (...args: unknown[]) => warned.push(args.map(String).join(' '));
      try {
        await assert.rejects(manager.listTools(stdioServer(marker), { fresh: true }), (err: unknown) => {
          assert.ok(isMcpConfigEnvUnavailable(err));
          assert.equal(err.code, MCP_CONFIG_ENV_UNAVAILABLE);
          assert.match(err.message, /config_env_unavailable/);
          assert.doesNotMatch(err.message, /internal-detail-4711/, 'the cause stays in the log');
          return true;
        });
        await settle();
        assert.equal(existsSync(marker), false, 'no child process may be spawned');
        assert.ok(warned.some((line) => line.includes(CAUSE)), 'the cause is logged');
        assert.equal(manager.poolSize, 0);
      } finally {
        console.warn = warn;
        await manager.closeAll();
      }
    });
  });

  it('callToolResult returns failed with the code and starts nothing', async () => {
    await withDir(async (marker) => {
      const manager = new McpManager({ auth: failingEnvAuth() });
      const warn = console.warn;
      console.warn = () => undefined;
      try {
        const outcome = await manager.callToolResult(stdioServer(marker), 'ping', {});
        assert.equal(outcome.status, 'failed');
        assert.match(outcome.text, /^Error: /);
        assert.match(outcome.text, /config_env_unavailable/);
        assert.doesNotMatch(outcome.text, /internal-detail-4711/);
        await settle();
        assert.equal(existsSync(marker), false, 'no child process may be spawned');
      } finally {
        console.warn = warn;
        await manager.closeAll();
      }
    });
  });

  it('keeps using a running child when the env cannot be resolved, but spawns no new one', async () => {
    await withDir(async (marker) => {
      let failing = false;
      const manager = new McpManager({
        auth: {
          ...failingEnvAuth(),
          getConfigEnv: () =>
            failing ? Promise.reject(new Error(CAUSE)) : Promise.resolve({ API_KEY: 'k' }),
        },
      });
      const warn = console.warn;
      console.warn = () => undefined;
      const starts = async (): Promise<number> =>
        (await readFile(marker, 'utf8')).split('\n').filter((l) => l.startsWith('start ')).length;
      try {
        assert.equal(await manager.callTool(stdioServer(marker), 'ping', {}), 'pong');
        failing = true;
        // A short Vault/DB hiccup must not take down a healthy child.
        assert.equal(await manager.callTool(stdioServer(marker), 'ping', {}), 'pong');
        assert.equal(await starts(), 1);
        await manager.closeAll();
        const outcome = await manager.callToolResult(stdioServer(marker), 'ping', {});
        assert.equal(outcome.status, 'failed');
        assert.match(outcome.text, /config_env_unavailable/);
        await settle();
        assert.equal(await starts(), 1, 'no second child may be spawned');
      } finally {
        console.warn = warn;
        await manager.closeAll();
      }
    });
  });

  it('reports a refusing connect guard (stdio switch) before the env failure', async () => {
    await withDir(async (marker) => {
      const manager = new McpManager({
        auth: failingEnvAuth(),
        connectGuard: () => Promise.reject(new Error('stdio is switched off')),
      });
      const warn = console.warn;
      console.warn = () => undefined;
      try {
        await assert.rejects(manager.listTools(stdioServer(marker), { fresh: true }), /stdio is switched off/);
      } finally {
        console.warn = warn;
        await manager.closeAll();
      }
    });
  });

  it('an empty env still starts the server', async () => {
    await withDir(async (marker) => {
      const manager = new McpManager({
        auth: { ...failingEnvAuth(), getConfigEnv: () => Promise.resolve({}) },
      });
      try {
        assert.equal(await manager.callTool(stdioServer(marker), 'ping', {}), 'pong');
      } finally {
        await manager.closeAll();
      }
    });
  });

  it('Discover answers 502 mcp_discover_failed with the code', async () => {
    await withDir(async (marker) => {
      const id = '2530bbbb-0000-4000-8000-000000002530';
      const row = {
        id,
        name: 'env-route',
        transport: 'stdio',
        endpoint: `touch ${marker}`,
        headers: {},
        status: 'enabled',
        lastDiscoveredAt: null,
        discoveredTools: [],
        signInMode: 'service',
        source: 'manual',
        registryId: null,
        privacyBypass: false,
        kgIngest: false,
        configSchema: [],
        config: {},
      };
      const graph = {
        listMcpServers: () => Promise.resolve([row]),
        listMcpRegistries: () => Promise.resolve([]),
        listMcpToolVerdicts: () => Promise.resolve([]),
        listMcpToolVerdictAcknowledgements: () => Promise.resolve([]),
      };
      const app = express();
      app.use(express.json());
      app.use(
        '/op',
        createAgentBuilderRouter({
          getConfigStore: () => ({}) as never,
          getGraphStore: () => graph as never,
          getRegistry: () => undefined,
          mcpConfig: {
            getSecret: () => Promise.resolve(undefined),
            setSecret: () => Promise.resolve(),
            deleteSecret: () => Promise.resolve(),
            secretsSet: () => Promise.resolve({}),
            secretValuesFor: () => Promise.resolve([]),
            getConfigHeaders: () => Promise.resolve({}),
            getConfigEnv: () => Promise.reject(new Error(CAUSE)),
          },
        }),
      );
      const server: Server = await new Promise((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
      });
      const warn = console.warn;
      console.warn = () => undefined;
      try {
        const port = (server.address() as AddressInfo).port;
        const res = await fetch(`http://127.0.0.1:${String(port)}/op/mcp-servers/${id}/discover`, {
          method: 'POST',
        });
        assert.equal(res.status, 502);
        const body = (await res.json()) as Record<string, unknown>;
        assert.equal(body['error'], 'mcp_discover_failed');
        assert.equal(body['code'], MCP_CONFIG_ENV_UNAVAILABLE);
        assert.doesNotMatch(String(body['message']), /internal-detail-4711/);
        await settle();
        assert.equal(existsSync(marker), false, 'no child process may be spawned');
      } finally {
        console.warn = warn;
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });
});
