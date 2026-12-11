import { after, before, beforeEach, describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import express from 'express';
import type { Express } from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { stdioChildEnv, stdioEnvKeyRefusal, type McpConfigField } from '@idaria/orchestrator';

import { createAgentBuilderRouter } from '../src/routes/agentBuilder.js';
import {
  droppedStdioSecretKeys,
  STDIO_CONFIG_MAX_FIELDS,
  validateStdioConfigSchema,
} from '../src/services/mcpStdioConfigSchema.js';

/**
 * #2414 — the config schema of a stdio MCP server declares environment
 * variables. The route checks it before storing it and removes the Vault
 * secrets of fields that are gone; the spawn refuses keys it may not set.
 */

function field(key: string, over: Partial<McpConfigField> = {}): McpConfigField {
  return { key, label: key, type: 'string', required: false, secret: false, ...over };
}

describe('validateStdioConfigSchema (#2414)', () => {
  it('accepts environment variable names in either case', () => {
    const out = validateStdioConfigSchema(
      [field('UMBRACO_BASE_URL'), field('npm_config_cache'), field('_X1')],
      'npx -y some-server',
    );
    assert.ok(Array.isArray(out));
    assert.deepEqual(
      out.map((f) => f.key),
      ['UMBRACO_BASE_URL', 'npm_config_cache', '_X1'],
    );
  });

  it('normalises a field: label falls back to the key, flags default to false', () => {
    const out = validateStdioConfigSchema([{ key: 'TOKEN' }], 'cmd');
    assert.deepEqual(out, [field('TOKEN')]);
  });

  it('refuses a key that is not a variable name', () => {
    for (const key of ['1ABC', 'MY-KEY', 'A B', '', 'A=B']) {
      assert.deepEqual(validateStdioConfigSchema([field(key)], 'cmd'), {
        code: 'config_key_invalid',
        message: 'a config key is not an environment variable name',
        key,
      });
    }
  });

  it('keeps a command placeholder that is not a variable name', () => {
    const out = validateStdioConfigSchema([field('tenant-id')], 'server --tenant {tenant-id}');
    assert.ok(Array.isArray(out));
  });

  it('refuses reserved names and prefixes', () => {
    for (const key of ['PATH', 'NODE_OPTIONS', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES']) {
      const out = validateStdioConfigSchema([field(key)], 'cmd');
      assert.equal(Array.isArray(out) ? 'accepted' : out.code, 'config_key_reserved', key);
    }
  });

  it('matches reserved names by case on POSIX, ignoring case on Windows', () => {
    assert.equal(stdioEnvKeyRefusal('path', 'linux'), null);
    assert.equal(stdioEnvKeyRefusal('env', 'darwin'), null);
    assert.equal(stdioEnvKeyRefusal('path', 'win32'), 'reserved');
    assert.equal(stdioEnvKeyRefusal('ld_preload', 'win32'), 'reserved');
  });

  it('keeps lower-case placeholders such as {env} and {path} on POSIX', () => {
    if (process.platform === 'win32') return;
    const out = validateStdioConfigSchema([field('env'), field('path')], 'srv --env {env} --root {path}');
    assert.ok(Array.isArray(out));
  });

  it('shortens a long label instead of refusing it', () => {
    const out = validateStdioConfigSchema([field('A', { label: 'x'.repeat(500) })], 'cmd');
    assert.ok(Array.isArray(out));
    assert.equal(out[0]?.label.length, 200);
  });

  it('accepts exactly the maximum number of fields', () => {
    const max = Array.from({ length: STDIO_CONFIG_MAX_FIELDS }, (_, i) => field(`K${String(i)}`));
    assert.ok(Array.isArray(validateStdioConfigSchema(max, 'cmd')));
  });

  it('refuses a reserved name even as a placeholder', () => {
    const out = validateStdioConfigSchema([field('PATH')], 'server {PATH}');
    assert.equal(Array.isArray(out) ? 'accepted' : out.code, 'config_key_reserved');
  });

  it('refuses duplicates, malformed fields and too many fields', () => {
    const dup = validateStdioConfigSchema([field('A'), field('A')], 'cmd');
    assert.equal(Array.isArray(dup) ? 'accepted' : dup.code, 'config_key_duplicate');
    for (const bad of [null, 'A', { key: 1 }, { key: 'A', type: 'bool' }, { key: 'A', secret: 'yes' }, { key: 'A', label: 3 }]) {
      const out = validateStdioConfigSchema([bad], 'cmd');
      assert.equal(Array.isArray(out) ? 'accepted' : out.code, 'config_schema_invalid');
    }
    const many = Array.from({ length: STDIO_CONFIG_MAX_FIELDS + 1 }, (_, i) => field(`K${String(i)}`));
    const out = validateStdioConfigSchema(many, 'cmd');
    assert.equal(Array.isArray(out) ? 'accepted' : out.code, 'config_schema_too_many');
  });
});

describe('droppedStdioSecretKeys (#2414)', () => {
  it('lists secrets that are removed or no longer secret', () => {
    const stored = [
      field('GONE', { secret: true }),
      field('PLAIN_NOW', { secret: true }),
      field('KEPT', { secret: true }),
      field('PLAIN'),
    ];
    const next = [field('PLAIN_NOW'), field('KEPT', { secret: true })];
    assert.deepEqual(droppedStdioSecretKeys(stored, next), ['GONE', 'PLAIN_NOW']);
  });
});

describe('stdioChildEnv refuses keys it may not set (#2414)', () => {
  it('throws on a reserved or malformed key, keeps ordinary ones', () => {
    assert.throws(() => stdioChildEnv({ NODE_OPTIONS: 'x' }, {}), /cannot be set/);
    assert.throws(() => stdioChildEnv({ 'A=B': 'x' }, {}), /cannot be set/);
    assert.deepEqual(stdioChildEnv({ API_URL: 'u', tenant_id: 't' }, {}), {
      API_URL: 'u',
      tenant_id: 't',
    });
    assert.equal(stdioEnvKeyRefusal('LD_LIBRARY_PATH'), 'reserved');
    assert.equal(stdioEnvKeyRefusal('API_URL'), null);
  });
});

const SERVER_ID = '9d2c4a1e-1b2c-4d3e-8f40-2414aa000001';

describe('PUT /mcp-servers/:id/config — stdio schema (#2414)', { concurrency: 1 }, () => {
  let server: Server | undefined;
  let baseUrl = '';
  let storedSchema: McpConfigField[] = [];
  const schemaWrites: McpConfigField[][] = [];
  const deleted: string[] = [];
  const secretWrites: string[] = [];

  const row = () => ({
    id: SERVER_ID,
    name: 'stdio-fixture',
    transport: 'stdio',
    endpoint: 'npx -y some-server',
    headers: {},
    secretRef: null,
    status: 'enabled',
    lastDiscoveredAt: null,
    discoveredTools: [],
    source: 'manual',
    mcpSourceId: null,
    license: null,
    author: null,
    sourceUrl: null,
    privacyBypass: false,
    kgIngest: false,
    configSchema: storedSchema,
    config: {},
    signInMode: 'service',
  });

  before(async () => {
    const graph = {
      listMcpServers: () => Promise.resolve([row()]),
      setMcpServerConfig: () => Promise.resolve(),
      setMcpServerConfigSchema: (_id: string, schema: McpConfigField[]) => {
        schemaWrites.push(schema);
        return Promise.resolve();
      },
      bumpMcpGrantEpoch: () => Promise.resolve(),
      listMcpToolVerdicts: () => Promise.resolve([]),
      listMcpToolVerdictAcknowledgements: () => Promise.resolve([]),
    };
    const app: Express = express();
    app.use(express.json());
    app.use(
      '/api/v1/operator',
      createAgentBuilderRouter({
        getConfigStore: () => ({}) as never,
        getGraphStore: () => graph as never,
        getRegistry: () => undefined,
        mcpConfig: {
          getSecret: () => Promise.resolve(undefined),
          setSecret: (_id, key) => {
            secretWrites.push(key);
            return Promise.resolve();
          },
          deleteSecret: (_id, key) => {
            deleted.push(key);
            return Promise.resolve();
          },
          secretsSet: () => Promise.resolve({}),
          secretValuesFor: () => Promise.resolve([]),
          getConfigHeaders: () => Promise.resolve({}),
          getConfigEnv: () => Promise.resolve({}),
        },
      }),
    );
    server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/api/v1/operator`;
  });

  after(async () => {
    const running = server;
    server = undefined;
    if (running) await new Promise<void>((resolve) => running.close(() => resolve()));
  });

  beforeEach(() => {
    storedSchema = [];
    schemaWrites.length = 0;
    deleted.length = 0;
    secretWrites.length = 0;
  });

  const put = (body: unknown) =>
    fetch(`${baseUrl}/mcp-servers/${SERVER_ID}/config`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  it('refuses an invalid key with 400 and writes nothing', async () => {
    const res = await put({ schema: [field('API_URL'), field('bad-key')], secrets: { API_URL: 'x' } });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), {
      error: 'invalid_mcp_config_schema',
      code: 'config_key_invalid',
      message: 'a config key is not an environment variable name',
      key: 'bad-key',
    });
    assert.equal(schemaWrites.length, 0);
    assert.equal(secretWrites.length, 0);
  });

  it('refuses a reserved key with config_key_reserved', async () => {
    const res = await put({ schema: [field('NODE_OPTIONS')] });
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { code: string }).code, 'config_key_reserved');
  });

  it('stores a valid schema and deletes the secret of a removed field', async () => {
    storedSchema = [field('OLD_TOKEN', { secret: true }), field('API_URL')];
    const res = await put({
      schema: [field('API_URL'), field('NEW_TOKEN', { secret: true })],
      config: { API_URL: 'https://example.invalid' },
      secrets: { NEW_TOKEN: 's3cret', OLD_TOKEN: 'ignored', UNDECLARED: 'ignored' },
    });
    assert.equal(res.status, 200);
    assert.deepEqual(
      schemaWrites[0]?.map((f) => f.key),
      ['API_URL', 'NEW_TOKEN'],
    );
    assert.deepEqual(deleted, ['OLD_TOKEN']);
    assert.deepEqual(secretWrites, ['NEW_TOKEN']);
  });

  it('a values-only save still writes only declared secret fields', async () => {
    storedSchema = [field('TOKEN', { secret: true })];
    const res = await put({ secrets: { TOKEN: 'a', OTHER: 'b' } });
    assert.equal(res.status, 200);
    assert.deepEqual(secretWrites, ['TOKEN']);
    assert.equal(schemaWrites.length, 0);
  });
});
