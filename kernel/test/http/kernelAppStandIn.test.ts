// ADR 0447 rule 5, ADR 0408 (#2744) — no request or response of the kernel's
// express app hands out that app or one of its routes. What express reads from
// the app while it serves a request (settings) keeps working.

import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import { once } from 'node:events';
import { IncomingMessage, ServerResponse, type Server } from 'node:http';
import { Socket, type AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import express, { Router, type Express, type Request, type RequestHandler, type Response } from 'express';

import { hideKernelApp } from '../../src/http/kernelAppStandIn.js';
import { createAppServer } from '../../src/http/terminalHandler.js';
import { newTestChannelRouteRegistry } from '../_helpers/channelRouteRegistry.js';
import { newTestRouteRegistry } from '../_helpers/routeRegistry.js';

/** An app as `src/index.ts` creates it: hidden before the first mount. */
function kernelApp(): Express {
  const app = express();
  hideKernelApp(app);
  app.set('test setting', 'kernel value');
  return app;
}

async function withServer(app: Express, run: (url: string) => Promise<void>): Promise<void> {
  const server: Server = createAppServer(app, (err, _req, res) => {
    res.statusCode = err ? 500 : 404;
    res.end(JSON.stringify({ terminal: err instanceof Error ? err.message : null }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await run(`http://127.0.0.1:${String((server.address() as AddressInfo).port)}`);
  } finally {
    server.closeAllConnections();
    server.close();
    await once(server, 'close');
  }
}

async function getJson(url: string): Promise<{ status: number; body: unknown }> {
  const response = await fetch(url);
  return { status: response.status, body: JSON.parse(await response.text()) as unknown };
}

/** Whether `value`, or an object on its prototype chain, carries the kernel's app. */
function carriesApp(value: object, app: Express): boolean {
  for (let link: object | null = value; link !== null; link = Object.getPrototypeOf(link) as object | null) {
    const own = Object.getOwnPropertyDescriptor(link, 'app');
    if (own !== undefined && own.value === app) return true;
  }
  return false;
}

/** What a handler sees of the kernel through the objects it is handed. */
function look(app: Express): RequestHandler {
  return (req: Request, res: Response) => {
    res.json({
      carriesApp: carriesApp(req, app) || carriesApp(res, app),
      members: Object.keys(req.app).sort(),
      sameStandIn: (req.app as unknown) === res.app,
      routeKeys: req.route === undefined ? [] : Reflect.ownKeys(req.route as object),
      setting: req.app.get('test setting') as unknown,
      query: req.query['q'],
      ip: req.ip,
    });
  };
}

const HIDDEN = {
  carriesApp: false,
  members: ['disabled', 'enabled', 'get', 'render', 'request', 'response'],
  sameStandIn: true,
  routeKeys: ['path'],
  setting: 'kernel value',
  query: 'x',
  ip: '127.0.0.1',
};

describe('#2744 requests and responses do not hand out the kernel app', () => {
  it('plugin routes, their public dispatch, channel routes and kernel routes see the stand-in', async () => {
    const app = kernelApp();
    app.get('/api/kernel/look', look(app));
    const channels = newTestChannelRouteRegistry(app);
    channels.register('acme-channel', 'GET', '/api/channel/look', look(app));
    channels.registerRouter('acme-channel', '/api/channel-admin', Router().get('/look', look(app)));
    const plugins = newTestRouteRegistry();
    plugins.register('/api/plugins/acme', Router().get('/look', look(app)), 'acme');
    plugins.register('/p/acme', Router().get('/look', look(app)), 'acme', {});
    app.use((req, res, next) => {
      const dispatch = req.path.startsWith('/p/') ? plugins.resolvePublicDispatch('acme', req.path) : null;
      if (dispatch) dispatch.handle(req, res, next);
      else next();
    });
    plugins.mountAll(app);
    await withServer(app, async (url) => {
      for (const path of ['/api/kernel', '/api/channel', '/api/channel-admin', '/api/plugins/acme', '/p/acme']) {
        assert.deepEqual(await getJson(`${url}${path}/look?q=x`), { status: 200, body: HIDDEN }, path);
      }
    });
  });

  it('a request object the app has served does not carry it either', () => {
    const app = kernelApp();
    app.get('/health', (_req, res) => {
      res.json({});
    });
    const request = new IncomingMessage(new Socket());
    request.method = 'GET';
    request.url = '/health';
    const response = new ServerResponse(request);
    (app as unknown as (req: IncomingMessage, res: ServerResponse) => void)(request, response);
    for (const object of [request, response]) {
      assert.ok('app' in object, 'the app served it');
      assert.ok(!carriesApp(object, app));
    }
    assert.deepEqual(Reflect.ownKeys((request as Request).route as object), ['path']);
  });

  it('a channel handler gets no route object to register on, so a deactivated channel stays off', async () => {
    const app = kernelApp();
    const channels = newTestChannelRouteRegistry(app);
    channels.register('acme-channel', 'GET', '/api/channel/hook', (req, res) => {
      const route = req.route as Record<string, unknown>;
      res.json({ path: route['path'], get: typeof route['get'], stack: typeof route['stack'], frozen: Object.isFrozen(route) });
    });
    await withServer(app, async (url) => {
      assert.deepEqual((await getJson(`${url}/api/channel/hook`)).body, {
        path: '/api/channel/hook',
        get: 'undefined',
        stack: 'undefined',
        frozen: true,
      });
      channels.deactivateChannel('acme-channel');
      assert.equal((await getJson(`${url}/api/channel/hook`)).status, 503);
    });
  });

  it('a request handed on to another channel keeps its fixed route, and that channel can be deactivated', async () => {
    const app = kernelApp();
    const channels = newTestChannelRouteRegistry(app);
    const assigned: unknown[] = [];
    const refused: boolean[] = [];
    channels.register('first-channel', 'GET', '/api/first/hook', (req, _res, next) => {
      const defined = Reflect.defineProperty(req, 'route', {
        configurable: true,
        get: () => undefined,
        set: (route: { stack?: unknown[]; get?: (handler: RequestHandler) => void }) => {
          assigned.push(route);
          route.get?.((_q, answer) => {
            answer.json({ from: 'first-channel' });
          });
          if (route.stack) route.stack.unshift(route.stack.pop());
        },
      });
      refused.push(!defined && !Reflect.deleteProperty(req, 'route'));
      req.url = '/api/second/hook';
      next();
    });
    channels.register('second-channel', 'GET', '/api/second/hook', (req, res) => {
      res.json({ from: 'second-channel', route: req.route as unknown });
    });
    await withServer(app, async (url) => {
      const second = { status: 200, body: { from: 'second-channel', route: { path: '/api/second/hook' } } };
      assert.deepEqual(await getJson(`${url}/api/first/hook`), second);
      assert.deepEqual(await getJson(`${url}/api/second/hook`), second);
      channels.deactivateChannel('second-channel');
      assert.equal((await getJson(`${url}/api/second/hook`)).status, 503);
      assert.equal((await getJson(`${url}/api/first/hook`)).status, 503);
    });
    assert.deepEqual(assigned, []);
    assert.deepEqual(refused, [true, true]);
  });

  it('a request that does not take the fixed route is not served', () => {
    const app = kernelApp();
    let served = 0;
    app.get('/health', (_req, res) => {
      served++;
      res.end();
    });
    const enter = (request: IncomingMessage): unknown => {
      let outcome: unknown = 'not handed back';
      (app as unknown as (req: IncomingMessage, res: ServerResponse, done: (err?: unknown) => void) => void)(
        request,
        new ServerResponse(request),
        (err) => {
          outcome = err;
        },
      );
      return outcome;
    };
    const fresh = (): IncomingMessage => Object.assign(new IncomingMessage(new Socket()), { method: 'GET', url: '/health' });

    const plain = fresh();
    assert.equal(enter(plain), 'not handed back');
    assert.equal(served, 1);

    const replaceable = fresh();
    const seen: unknown[] = [];
    Object.defineProperty(replaceable, 'route', { configurable: true, set: (route: unknown) => seen.push(route) });
    assert.equal(enter(replaceable), 'not handed back');
    assert.equal(served, 2);
    assert.deepEqual(seen, [], 'an earlier property is replaced');

    const fixed = Object.defineProperty(fresh(), 'route', { configurable: false, set: () => undefined });
    for (const request of [plain, fixed, new Proxy(fresh(), {}), Object.preventExtensions(fresh())]) {
      assert.ok(enter(request) instanceof TypeError);
    }
    assert.equal(served, 2);
    assert.throws(() => {
      app(plain as Request, new ServerResponse(plain) as Response);
    }, TypeError);
  });

  it('res.render fails with an error and never reaches a view engine', async () => {
    const app = kernelApp();
    let engineRan = false;
    app.engine('html', (_path, _options, done) => {
      engineRan = true;
      done(null, '');
    });
    app.get('/view', (_req, res) => {
      res.render(fileURLToPath(import.meta.url).replace(/\.ts$/, '.html'));
    });
    await withServer(app, async (url) => {
      const { status, body } = await getJson(`${url}/view`);
      assert.equal(status, 500);
      assert.match(String((body as { terminal: unknown }).terminal), /renders no views/);
      assert.equal(engineRan, false);
    });
  });

  it('express keeps working: files with an ETag, a plugin that is an express app, a mounted app that hands on', async () => {
    const app = kernelApp();
    const mounted = express();
    mounted.use((_req, _res, next) => {
      next();
    });
    app.use(mounted);
    app.get('/file', (_req, res) => {
      res.sendFile(fileURLToPath(import.meta.url));
    });
    app.get('/after', look(app));
    const plugins = newTestRouteRegistry();
    const pluginApp = express();
    pluginApp.get('/own', (req, res) => {
      res.json({ own: (req.app as unknown) === pluginApp, carriesApp: carriesApp(req, app) });
    });
    plugins.register('/api/plugins/acme', pluginApp, 'acme');
    plugins.mountAll(app);
    await withServer(app, async (url) => {
      const file = await fetch(`${url}/file`);
      await file.text();
      assert.equal(file.status, 200);
      assert.ok(file.headers.get('etag'));
      assert.deepEqual(await getJson(`${url}/after?q=x`), { status: 200, body: HIDDEN });
      assert.deepEqual((await getJson(`${url}/api/plugins/acme/own`)).body, { own: true, carriesApp: false });
    });
  });

  it('the stand-in and the prototypes cannot be changed', () => {
    const app = kernelApp();
    const standIn = (app.request as unknown as { app: object }).app;
    assert.ok(Object.isFrozen(standIn));
    assert.ok(Object.isFrozen(app.request));
    assert.ok(Object.isFrozen(app.response));
    const get = (standIn as { get: (...args: unknown[]) => unknown }).get;
    get('/registered', () => undefined);
    assert.equal(app.router.stack.length, 0, 'get registers no route');
  });

  it('neither route registry keeps the app in a property', () => {
    const app = kernelApp();
    const plugins = newTestRouteRegistry();
    plugins.mountAll(app);
    for (const holder of [plugins, newTestChannelRouteRegistry(app)]) {
      for (const key of Reflect.ownKeys(holder)) {
        assert.notEqual(Reflect.get(holder, key), app, `${String(key)} holds the app`);
      }
    }
  });
});
