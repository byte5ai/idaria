import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import yaml from 'yaml';

import { activate, verifyConnection } from '../../assets/boilerplate/integration/index.js';
import type { PluginContext } from '../../assets/boilerplate/integration/types.js';
import { loadBoilerplate } from '../../src/plugins/builder/boilerplateSource.js';

describe('manual integration boilerplate', () => {
  it('declares both required inputs read by the standalone example', async () => {
    const bundle = await loadBoilerplate('integration');
    const manifest = yaml.parse(bundle.files.get('manifest.yaml')!.toString());
    assert.partialDeepStrictEqual(manifest.setup.fields, [
      { key: 'API_TOKEN', type: 'secret', required: true },
      { key: 'base_url', type: 'url', required: true },
    ]);
  });

  it('keeps tools registered through an outage and checks credentials only in the probe', async () => {
    let tools = 0;
    let requests = 0;
    let status = 500;
    let body = '';
    const ctx = {
      log: () => {},
      secrets: { require: async (key: string) => { assert.equal(key, 'API_TOKEN'); return 'example'; } },
      config: {
        require: (key: string) => { assert.equal(key, 'base_url'); return 'https://api.example/v1/'; },
        get: () => undefined,
      },
      tools: { register: () => { tools++; return () => { tools--; }; } },
      http: {
        fetch: async (url: string, init: RequestInit) => {
          requests++;
          assert.equal(url, 'https://api.example/v1/ping');
          assert.equal(new Headers(init.headers).get('authorization'), 'Bearer example');
          if (status === 0) throw new Error('offline');
          return new Response(body, { status });
        },
      },
    } as unknown as PluginContext;
    const handle = await activate(ctx);
    assert.equal(tools, 1);
    assert.equal(requests, 0);
    assert.deepEqual(await verifyConnection(ctx), { status: 'inconclusive', detail: 'HTTP 500' });
    status = 0;
    assert.equal((await verifyConnection(ctx)).status, 'inconclusive');
    status = 403;
    assert.equal((await verifyConnection(ctx)).status, 'inconclusive');
    body = 'invalid_token';
    assert.equal((await verifyConnection(ctx)).cause, 'http_403_auth');
    status = 401;
    assert.equal((await verifyConnection(ctx)).cause, 'http_401');
    status = 200;
    assert.equal((await verifyConnection(ctx)).status, 'connected');
    assert.equal(tools, 1);
    await handle.close();
    assert.equal(tools, 0);
  });
});
