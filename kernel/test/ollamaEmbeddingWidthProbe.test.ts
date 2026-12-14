import { strict as assert } from 'node:assert';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, describe, it } from 'node:test';

import type { EmbeddingClient, PluginContext } from '../packages/plugin-api/src/index.js';
import { activate } from '../packages/harness-embeddings/src/plugin.js';

// #2834 (MOD-14) — an Ollama model without a verified width publishes the
// width one probe embedding measured at activation, not no metadata at all.

const servers: Server[] = [];
after(async () => {
  await Promise.all(servers.map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
});

async function fakeOllama(width: number | 'fail'): Promise<string> {
  const server = createServer((_req, res) => {
    if (width === 'fail') {
      res.writeHead(500).end('model not pulled');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ embedding: Array.from({ length: width }, () => 0.1) }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
}

function makeCtx(config: Record<string, unknown>) {
  const services = new Map<string, unknown>();
  const ctx = {
    log: () => undefined,
    config: { get: <T>(key: string): T | undefined => config[key] as T | undefined },
    services: {
      get: <T>(name: string): T | undefined => services.get(name) as T | undefined,
      provide: (name: string, impl: unknown) => {
        services.set(name, impl);
        return () => services.delete(name);
      },
    },
  } as unknown as PluginContext;
  return { ctx, services };
}

describe('@idaria/embeddings — width probe for an unknown model (#2834)', () => {
  it('publishes the width the probe embedding measured', async () => {
    const { ctx, services } = makeCtx({ ollama_base_url: await fakeOllama(512), ollama_model: 'custom-embed' });
    const handle = await activate(ctx);
    const client = services.get('embeddingClient') as EmbeddingClient | undefined;
    assert.equal(client?.dimensions, 512);
    assert.equal(client?.modelId, 'ollama:custom-embed');
    await handle.close();
  });

  it('publishes without metadata when the probe fails', async () => {
    const { ctx, services } = makeCtx({ ollama_base_url: await fakeOllama('fail'), ollama_model: 'custom-embed' });
    const handle = await activate(ctx);
    const client = services.get('embeddingClient') as EmbeddingClient | undefined;
    assert.ok(client);
    assert.equal(client.dimensions, undefined);
    await handle.close();
  });
});
