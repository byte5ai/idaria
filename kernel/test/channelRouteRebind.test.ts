import { strict as assert } from 'node:assert';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';

import express, { type Express } from 'express';

import type { ExpressRouteRegistry } from '../src/channels/routeRegistry.js';
import { newTestChannelRouteRegistry } from './_helpers/channelRouteRegistry.js';
import { listenLoopback } from './_helpers/listenLoopback.js';

/** Regression coverage for #395: a plugin hot-reinstall must rebind the
 *  inbound handler in place, not serve the stale first-mounted route. */
describe('ExpressRouteRegistry · hot-reinstall handler rebind (#395)', () => {
  let app: Express;
  let registry: ExpressRouteRegistry;
  let baseUrl: string;
  let server: ReturnType<Express['listen']>;

  const CHANNEL = '@test/channel-395';
  const PATH = '/api/test-395/messages';

  before(async () => {
    app = express();
    app.use(express.json());
    registry = newTestChannelRouteRegistry(app);
    server = await listenLoopback(app);
    const { port } = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(() => {
    server.close();
  });

  const post = async (): Promise<{ status: number; body: unknown }> => {
    const res = await fetch(`${baseUrl}${PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    return { status: res.status, body: await res.json() };
  };

  it('serves the freshly-registered handler after a re-registration', async () => {
    registry.register(CHANNEL, 'POST', PATH, (_req, res) => {
      res.json({ version: 'v1' });
    });
    registry.setActive(CHANNEL, true);
    assert.deepEqual((await post()).body, { version: 'v1' });

    // Hot reinstall → v2: deactivate, then re-register with the new handler.
    registry.deactivateChannel(CHANNEL);
    registry.register(CHANNEL, 'POST', PATH, (_req, res) => {
      res.json({ version: 'v2' });
    });
    registry.setActive(CHANNEL, true);

    assert.deepEqual(
      (await post()).body,
      { version: 'v2' },
      'inbound handler must serve the reinstalled module, not the stale one',
    );
  });

  it('does not stack a second Express route on re-registration', async () => {
    const mountsFor = () =>
      registry.describe().filter((r) => r.path === PATH && r.method === 'POST');
    assert.equal(mountsFor().length, 1, 'exactly one mount before re-register');
    registry.register(CHANNEL, 'POST', PATH, (_req, res) => {
      res.json({ version: 'v3' });
    });
    assert.equal(mountsFor().length, 1, 'still one mount after re-register');
    assert.deepEqual((await post()).body, { version: 'v3' });
  });

  it('rejects a different channel claiming an already-owned path/prefix', () => {
    assert.throws(
      () =>
        registry.register('@test/other-channel', 'POST', PATH, (_req, res) => {
          res.json({ version: 'intruder' });
        }),
      /already owned by channel '@test\/channel-395'/,
    );

    const PREFIX = '/api/test-395-router';
    registry.registerRouter(CHANNEL, PREFIX, express.Router());
    assert.throws(
      () => registry.registerRouter('@test/other-channel', PREFIX, express.Router()),
      /already owned by channel '@test\/channel-395'/,
    );
    // Same channel re-registering (hot-reinstall) must not throw.
    assert.doesNotThrow(() =>
      registry.registerRouter(CHANNEL, PREFIX, express.Router()),
    );
  });

  it('gates a deactivated channel with 503 until re-activation', async () => {
    registry.deactivateChannel(CHANNEL);
    const down = await post();
    assert.equal(down.status, 503);
    assert.equal((down.body as { code?: string }).code, 'channel.inactive');

    registry.setActive(CHANNEL, true);
    const up = await post();
    assert.equal(up.status, 200);
  });
});

describe('ExpressRouteRegistry · answers of a channel mount (#2762, #2763)', () => {
  let app: Express;
  let registry: ExpressRouteRegistry;
  let baseUrl: string;
  let server: ReturnType<Express['listen']>;

  const CHANNEL = '@test/channel-answers';

  before(async () => {
    app = express();
    app.use(express.json());
    registry = newTestChannelRouteRegistry(app);
    const router = express.Router();
    router.post('/answers/messages', (_req, res) => {
      res.json({ served: true });
    });
    registry.registerRouter(CHANNEL, '/api', router);
    registry.register(CHANNEL, 'GET', '/api/answers/fails', async () => {
      await Promise.resolve();
      throw new Error('secret detail from the handler');
    });
    // The kernel's normal answer for a path nobody serves.
    app.use((_req, res) => {
      res.status(404).json({ code: 'not_found' });
    });
    server = await listenLoopback(app);
    const { port } = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(() => {
    server.close();
  });

  it('answers a failed handler with a fixed text, the detail only in the log', async () => {
    const res = await fetch(`${baseUrl}/api/answers/fails`);
    assert.equal(res.status, 500);
    assert.deepEqual(await res.json(), {
      code: 'channel.handler_failed',
      message: 'the channel could not handle this request',
    });
  });

  it('a deactivated router answers 503 on its own paths and lets other paths through', async () => {
    registry.deactivateChannel(CHANNEL);
    try {
      const own = await fetch(`${baseUrl}/api/answers/messages`, { method: 'POST' });
      assert.equal(own.status, 503);
      assert.equal(((await own.json()) as { code?: string }).code, 'channel.inactive');

      const unrelated = await fetch(`${baseUrl}/api/unrelated`);
      assert.equal(unrelated.status, 404);
      assert.deepEqual(await unrelated.json(), { code: 'not_found' });
    } finally {
      registry.setActive(CHANNEL, true);
    }
    const served = await fetch(`${baseUrl}/api/answers/messages`, { method: 'POST' });
    assert.deepEqual(await served.json(), { served: true });
  });
});
