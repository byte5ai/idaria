import { strict as assert } from 'node:assert';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, describe, it } from 'node:test';

import {
  readEmbeddingProviderMetadata,
  type EmbeddingClient,
  type MaintenanceRunService,
  type PluginContext,
} from '../packages/plugin-api/src/index.js';
import { activate } from '../packages/harness-embeddings/src/plugin.js';

// #2834 (MOD-14) — an Ollama model without a verified width publishes the
// width one probe embedding measured at activation, not no metadata at all.
// The probe is a model call outside a turn: it runs as a maintenance run.

const servers: Server[] = [];
after(async () => {
  for (const s of servers) s.closeAllConnections();
  await Promise.all(servers.map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
});

async function fakeOllama(width: number | 'fail' | 'hang', hits: { count: number } = { count: 0 }): Promise<string> {
  const server = createServer((_req, res) => {
    hits.count += 1;
    if (width === 'hang') return;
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

function makeCtx(config: Record<string, unknown>, opts: { maintenance?: boolean; admissionDelayMs?: number } = {}) {
  const services = new Map<string, unknown>();
  const runs: string[] = [];
  /** Settles once the maintenance run's work has run (or refused). */
  const settled: Promise<unknown>[] = [];
  if (opts.maintenance !== false) {
    const maintenance: MaintenanceRunService = {
      run: (name, work) => {
        runs.push(name);
        const delay = opts.admissionDelayMs ?? 0;
        const result = delay > 0
          ? new Promise<void>((resolve) => setTimeout(resolve, delay)).then(() => work())
          : work();
        settled.push(Promise.resolve(result).catch(() => undefined));
        return result;
      },
    };
    services.set('maintenanceRun', maintenance);
  }
  const ctx = {
    log: () => undefined,
    config: { get: <T>(key: string): T | undefined => config[key] as T | undefined },
    services: {
      get: <T>(name: string): T | undefined => services.get(name) as T | undefined,
      getOptional: <T>(name: string): T | undefined => services.get(name) as T | undefined,
      provide: (name: string, impl: unknown) => {
        services.set(name, impl);
        return () => services.delete(name);
      },
    },
  } as unknown as PluginContext;
  return { ctx, services, runs, settled };
}

const published = (services: Map<string, unknown>) =>
  readEmbeddingProviderMetadata(services.get('embeddingClient') as EmbeddingClient | undefined);

describe('@idaria/embeddings — width probe for an unknown model (#2834)', () => {
  it('publishes the width the probe embedding measured, in a maintenance run', async () => {
    const { ctx, services, runs } = makeCtx({ ollama_base_url: await fakeOllama(512), ollama_model: 'custom-embed' });
    const handle = await activate(ctx);
    assert.deepEqual(published(services), { modelId: 'ollama:custom-embed', dimensions: 512 });
    assert.deepEqual(runs, ['embedding_width_probe']);
    await handle.close();
  });

  it('publishes without metadata when the probe fails', async () => {
    const { ctx, services } = makeCtx({ ollama_base_url: await fakeOllama('fail'), ollama_model: 'custom-embed' });
    const handle = await activate(ctx);
    assert.ok(services.get('embeddingClient'));
    assert.equal(published(services), undefined);
    await handle.close();
  });

  it('gives up on a probe that does not answer before the activation deadline, and publishes without metadata', { timeout: 9_000 }, async () => {
    const { ctx, services } = makeCtx({ ollama_base_url: await fakeOllama('hang'), ollama_model: 'custom-embed' });
    const started = Date.now();
    const handle = await activate(ctx);
    // The kernel revokes an activation after 10 s; the fallback must be published well before.
    assert.ok(Date.now() - started < 7_000, `activation took ${String(Date.now() - started)} ms`);
    assert.ok(services.get('embeddingClient'));
    assert.equal(published(services), undefined);
    await handle.close();
  });

  it('sends no request when the maintenance run is admitted after the deadline', { timeout: 9_000 }, async () => {
    const hits = { count: 0 };
    const { ctx, services, settled } = makeCtx(
      { ollama_base_url: await fakeOllama(512, hits), ollama_model: 'custom-embed' },
      { admissionDelayMs: 5_300 },
    );
    const handle = await activate(ctx);
    assert.equal(published(services), undefined);
    // The late callback runs after activation has published the fallback.
    await Promise.all(settled);
    assert.equal(hits.count, 0);
    await handle.close();
  });

  it('sends no probe without a maintenance run, and publishes without metadata', async () => {
    const hits = { count: 0 };
    const { ctx, services } = makeCtx(
      { ollama_base_url: await fakeOllama(512, hits), ollama_model: 'custom-embed' },
      { maintenance: false },
    );
    const handle = await activate(ctx);
    assert.equal(hits.count, 0);
    assert.ok(services.get('embeddingClient'));
    assert.equal(published(services), undefined);
    await handle.close();
  });
});
