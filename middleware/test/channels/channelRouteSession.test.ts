import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import cookieParser from 'cookie-parser';
import express, { Router, type Express, type RequestHandler } from 'express';

import { createRequireAuth, createSessionGate, SESSION_COOKIE } from '../../src/auth/requireAuth.js';
import { publicPaths } from '../../src/auth/publicPaths.js';
import { signSession } from '../../src/auth/sessionJwt.js';
import { EmailWhitelist } from '../../src/auth/whitelist.js';
import {
  CHANNEL_ROUTE_TRANSITION_LIST,
  transitionEntryFor,
} from '../../src/channels/channelRouteTransition.js';
import { ExpressRouteRegistry } from '../../src/channels/routeRegistry.js';
import { listenLoopback } from '../_helpers/listenLoopback.js';
import { requestIdentity } from '../_helpers/requestIdentity.js';

/**
 * ADR 0452 — a route of the channel registry (`core.registerRoute`,
 * `core.registerRouter`) runs only with a verified session, unless the request
 * is on the kernel's public path list or the registration is on the closed
 * transition list. The suite builds the production order (JSON parser, cookie
 * parser, the blanket `/api` gate, then the channel mounts) with the real
 * session gate, and a second app without the blanket gate to show the check is
 * part of the mount, not of its position.
 */

const SIGNING_KEY = new Uint8Array(32).fill(23);
const TEAMS = '@idaria/channel-teams';
const UI = '@idaria/ui-channel';
const OPERATOR = 'operator@example.com';
const BOT_TOKEN = 'bot-framework-token';
const API_KEY = 'public-api-key';

const sessionDeps = {
  identity: requestIdentity,
  signingKey: SIGNING_KEY,
  whitelist: new EmailWhitelist(OPERATOR),
};

async function operatorCookie(): Promise<string> {
  const token = await signSession(
    { sub: 'op-1', email: OPERATOR, display_name: 'Op', provider: 'local', role: 'admin' },
    SIGNING_KEY,
  );
  return `${SESSION_COOKIE}=${token}`;
}

/** What each handler saw; a handler that never ran is missing here. */
type Calls = string[];

/** Channel routers shaped like the published ones; each authenticates as its platform does. */
function registerChannels(channels: ExpressRouteRegistry, calls: Calls): void {
  // Teams: Bot Framework webhook under `/api`, the token is checked in the handler.
  const teamsApi = Router();
  const botWebhook: RequestHandler = (req, res) => {
    calls.push(`teams-webhook ${req.originalUrl}`);
    if (req.headers.authorization !== `Bearer ${BOT_TOKEN}`) {
      res.status(401).json({ code: 'bot.unauthorized' });
      return;
    }
    res.json({ ok: true });
  };
  teamsApi.post('/messages', botWebhook);
  teamsApi.post('/teams/messages', botWebhook);
  teamsApi.post('/teams/:botSlug/messages', botWebhook);
  channels.registerRouter(TEAMS, '/api', teamsApi);

  // Teams: signed attachment links outside `/api`.
  const attachments = Router();
  attachments.get('/{*key}', (req, res) => {
    calls.push(`teams-attachment ${req.method}`);
    if (req.query['sig'] !== 'valid') {
      res.status(403).json({ code: 'attachment.signature' });
      return;
    }
    res.type('text/plain').send('file');
  });
  attachments.post('/{*key}', (_req, res) => {
    calls.push('teams-attachment POST');
    res.json({ written: true });
  });
  channels.registerRouter(TEAMS, '/attachments', attachments);

  // Public API: chat with an API key (kernel public path), key administration with a session.
  const publicApi = Router();
  publicApi.post('/chat', (req, res) => {
    calls.push('public-api-chat');
    if (req.headers.authorization !== `Bearer ${API_KEY}`) {
      res.status(401).json({ code: 'api_key.missing' });
      return;
    }
    res.json({ answer: 'ok' });
  });
  publicApi.get('/admin/keys', (_req, res) => {
    calls.push('public-api-admin-keys');
    res.json({ keys: [] });
  });
  channels.registerRouter('public-api', '/api/public/v1', publicApi);

  // Telegram: operator administration under `/api`.
  const telegramAdmin = Router();
  telegramAdmin.get('/bindings', (_req, res) => {
    calls.push('telegram-admin');
    res.json({ bindings: [] });
  });
  telegramAdmin.delete('/bindings/:id', (_req, res) => {
    calls.push('telegram-admin-delete');
    res.status(204).end();
  });
  channels.registerRouter('telegram', '/api/telegram/admin', telegramAdmin);

  // UI channel: discovery alias outside `/api`.
  channels.register(UI, 'GET', '/idaria-ui/info', (_req, res) => {
    calls.push('ui-info');
    res.json({ channel: 'ui' });
  });

  // A channel route outside `/api` that is on no list.
  channels.register('other', 'GET', '/other-channel/state', (_req, res) => {
    calls.push('other-state');
    res.json({ state: 'private' });
  });
}

interface Harness {
  readonly url: string;
  readonly calls: Calls;
  readonly channels: ExpressRouteRegistry;
  readonly server: Server;
}

async function start(opts: { blanketGate: boolean }): Promise<Harness> {
  const app: Express = express();
  app.use(express.json());
  app.use(cookieParser());
  if (opts.blanketGate) {
    // The blanket OB-106 gate with the public-path short-circuit, as in production.
    app.use('/api', createRequireAuth({ ...sessionDeps, publicPaths: publicPaths() }) as unknown as RequestHandler);
  }
  const sessionGate = createSessionGate(sessionDeps) as unknown as RequestHandler;
  const channels = new ExpressRouteRegistry(app, { sessionGate: () => sessionGate });
  const calls: Calls = [];
  registerChannels(channels, calls);
  app.use((_req, res) => {
    res.status(404).json({ code: 'not_found' });
  });
  const server = await listenLoopback(app);
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${String(port)}`, calls, channels, server };
}

async function withHarness(
  opts: { blanketGate: boolean },
  run: (h: Harness, cookie: string) => Promise<void>,
): Promise<void> {
  const harness = await start(opts);
  try {
    await run(harness, await operatorCookie());
  } finally {
    harness.server.close();
  }
}

async function call(
  url: string,
  init: { method?: string; cookie?: string; authorization?: string; body?: unknown } = {},
): Promise<number> {
  const headers: Record<string, string> = {};
  if (init.cookie) headers['cookie'] = init.cookie;
  if (init.authorization) headers['authorization'] = init.authorization;
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(url, {
    method: init.method ?? 'GET',
    headers,
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  await res.arrayBuffer();
  return res.status;
}

for (const blanketGate of [true, false]) {
  const topology = blanketGate ? 'behind the blanket /api gate' : 'without the blanket /api gate';

  describe(`ADR 0452 channel routes ${topology}`, () => {
    it('Teams webhook: reaches its handler on the kernel public path with and without a session', async () => {
      await withHarness({ blanketGate }, async (h, cookie) => {
        for (const path of ['/api/messages', '/api/teams/messages', '/api/teams/bot-a/messages']) {
          const auth = `Bearer ${BOT_TOKEN}`;
          assert.equal(await call(`${h.url}${path}`, { method: 'POST', authorization: auth, body: {} }), 200, path);
          assert.equal(await call(`${h.url}${path}`, { method: 'POST', authorization: auth, cookie, body: {} }), 200, path);
          // Its own authentication still answers an anonymous POST.
          assert.equal(await call(`${h.url}${path}`, { method: 'POST', body: {} }), 401, path);
        }
        assert.equal(h.calls.filter((c) => c.startsWith('teams-webhook')).length, 9);
      });
    });

    it('Teams attachments: a signed link opens with and without a session; nothing else does', async () => {
      await withHarness({ blanketGate }, async (h, cookie) => {
        const link = `${h.url}/attachments/teams-attachments/a.png?sig=valid`;
        assert.equal(await call(link), 200);
        assert.equal(await call(link, { cookie }), 200);
        assert.equal(await call(link, { method: 'HEAD' }), 200);
        assert.equal(await call(`${h.url}/attachments/teams-attachments/a.png?sig=wrong`), 403);
        // A method the transition entry does not list needs a session.
        assert.equal(await call(link, { method: 'POST', body: {} }), 401);
        assert.ok(!h.calls.includes('teams-attachment POST'));
        assert.equal(await call(link, { method: 'POST', cookie, body: {} }), 200);
      });
    });

    it('Public API chat: the API key route runs without a session, key administration only with one', async () => {
      await withHarness({ blanketGate }, async (h, cookie) => {
        const chat = `${h.url}/api/public/v1/chat`;
        assert.equal(await call(chat, { method: 'POST', authorization: `Bearer ${API_KEY}`, body: {} }), 200);
        assert.equal(await call(chat, { method: 'POST', authorization: `Bearer ${API_KEY}`, cookie, body: {} }), 200);
        assert.equal(await call(chat, { method: 'POST', body: {} }), 401);

        const keys = `${h.url}/api/public/v1/admin/keys`;
        assert.equal(await call(keys), 401);
        assert.ok(!h.calls.includes('public-api-admin-keys'));
        assert.equal(await call(keys, { cookie }), 200);
        assert.ok(h.calls.includes('public-api-admin-keys'));
      });
    });

    it('Telegram admin: 401 without a session and the handler never runs; served with one', async () => {
      await withHarness({ blanketGate }, async (h, cookie) => {
        assert.equal(await call(`${h.url}/api/telegram/admin/bindings`), 401);
        assert.equal(await call(`${h.url}/api/telegram/admin/bindings/b-1`, { method: 'DELETE' }), 401);
        assert.deepEqual(h.calls.filter((c) => c.startsWith('telegram-admin')), []);

        assert.equal(await call(`${h.url}/api/telegram/admin/bindings`, { cookie }), 200);
        assert.equal(await call(`${h.url}/api/telegram/admin/bindings/b-1`, { method: 'DELETE', cookie }), 204);
        assert.deepEqual(h.calls.filter((c) => c.startsWith('telegram-admin')), ['telegram-admin', 'telegram-admin-delete']);
      });
    });

    it('UI discovery alias: served with and without a session', async () => {
      await withHarness({ blanketGate }, async (h, cookie) => {
        assert.equal(await call(`${h.url}/idaria-ui/info`), 200);
        assert.equal(await call(`${h.url}/idaria-ui/info`, { cookie }), 200);
      });
    });

    it('a channel route outside /api on no list needs a session', async () => {
      await withHarness({ blanketGate }, async (h, cookie) => {
        assert.equal(await call(`${h.url}/other-channel/state`), 401);
        assert.ok(!h.calls.includes('other-state'));
        assert.equal(await call(`${h.url}/other-channel/state`, { cookie }), 200);
      });
    });

    it('a deactivated channel answers 503 before any session check', async () => {
      await withHarness({ blanketGate }, async (h) => {
        h.channels.deactivateChannel('other');
        assert.equal(await call(`${h.url}/other-channel/state`), 503);
      });
    });
  });
}

describe('ADR 0452 the session check is the kernel\'s', () => {
  it('a registry without the session check refuses to register', () => {
    const channels = new ExpressRouteRegistry(express(), { sessionGate: () => undefined });
    assert.throws(() => {
      channels.register('acme', 'GET', '/acme/state', (_req, res) => res.end());
    }, /session check/);
    assert.throws(() => {
      channels.registerRouter('acme', '/acme', Router());
    }, /session check/);
  });

  it('a gate that refuses leaves nothing behind it to continue with', async () => {
    const app = express();
    const reached: string[] = [];
    const refusing: RequestHandler = (_req, res) => {
      res.status(401).json({ code: 'auth.missing' });
    };
    const channels = new ExpressRouteRegistry(app, { sessionGate: () => refusing });
    channels.registerRouter('acme', '/acme', Router().get('/state', (_req, res) => {
      reached.push('handler');
      res.json({});
    }));
    app.use((_req, res) => {
      reached.push('later layer');
      res.status(404).end();
    });
    const server = await listenLoopback(app);
    try {
      const { port } = server.address() as AddressInfo;
      assert.equal(await call(`http://127.0.0.1:${String(port)}/acme/state`), 401);
      assert.deepEqual(reached, []);
    } finally {
      server.close();
    }
  });

  it('a gate that passes on without stating a session does not open the route', async () => {
    const app = express();
    const reached: string[] = [];
    const passesOn: RequestHandler = (_req, _res, next) => {
      next();
    };
    const channels = new ExpressRouteRegistry(app, { sessionGate: () => passesOn });
    channels.register('acme', 'GET', '/acme/state', (_req, res) => {
      reached.push('handler');
      res.json({});
    });
    const server = await listenLoopback(app);
    try {
      const { port } = server.address() as AddressInfo;
      assert.equal(await call(`http://127.0.0.1:${String(port)}/acme/state`), 401);
      assert.deepEqual(reached, []);
    } finally {
      server.close();
    }
  });
});

describe('ADR 0452 the transition list', () => {
  it('is pinned: it holds exactly these registrations and only shrinks', () => {
    // Adding an entry needs an owner decision and a new ADR (ADR 0452 rule 3).
    // Removing one is expected once the plugin release named in `movesWith`
    // serves the path through `ctx.routes`; delete it here as well.
    assert.deepEqual(
      CHANNEL_ROUTE_TRANSITION_LIST.map(({ channelId, kind, path, methods }) => ({
        channelId,
        kind,
        path,
        methods: [...methods],
      })),
      [
        { channelId: TEAMS, kind: 'router', path: '/attachments', methods: ['GET', 'HEAD'] },
        { channelId: UI, kind: 'route', path: '/idaria-ui/info', methods: ['GET', 'HEAD'] },
      ],
    );
    for (const entry of CHANNEL_ROUTE_TRANSITION_LIST) {
      assert.ok(entry.movesWith.length > 0, `${entry.path} names the release that moves it`);
      assert.ok(!entry.path.startsWith('/api'), `${entry.path} is outside /api`);
    }
  });

  it('cannot be changed at run time', () => {
    assert.ok(Object.isFrozen(CHANNEL_ROUTE_TRANSITION_LIST));
    for (const entry of CHANNEL_ROUTE_TRANSITION_LIST) {
      assert.ok(Object.isFrozen(entry));
      assert.ok(Object.isFrozen(entry.methods));
    }
  });

  it('matches the registration, not a request URL', () => {
    assert.ok(transitionEntryFor(TEAMS, 'router', '/attachments'));
    assert.ok(transitionEntryFor(UI, 'route', '/idaria-ui/info'));
    assert.equal(transitionEntryFor(TEAMS, 'route', '/attachments'), undefined);
    assert.equal(transitionEntryFor(UI, 'router', '/idaria-ui/info'), undefined);
    assert.equal(transitionEntryFor(UI, 'router', '/idaria-ui'), undefined);
    assert.equal(transitionEntryFor(TEAMS, 'router', '/attachments/'), undefined);
    // Another channel registering a listed path gets no exception.
    assert.equal(transitionEntryFor(UI, 'router', '/attachments'), undefined);
    assert.equal(transitionEntryFor(TEAMS, 'route', '/idaria-ui/info'), undefined);
  });

  it('a router on a broader prefix gets no exception for a listed route path', async () => {
    const app = express();
    app.use(cookieParser());
    const sessionGate = createSessionGate(sessionDeps) as unknown as RequestHandler;
    const channels = new ExpressRouteRegistry(app, { sessionGate: () => sessionGate });
    const reached: string[] = [];
    channels.registerRouter(UI, '/idaria-ui', Router().get('/info', (_req, res) => {
      reached.push('handler');
      res.json({});
    }));
    const server = await listenLoopback(app);
    try {
      const { port } = server.address() as AddressInfo;
      assert.equal(await call(`http://127.0.0.1:${String(port)}/idaria-ui/info`), 401);
      assert.deepEqual(reached, []);
    } finally {
      server.close();
    }
  });

  it('another channel on a listed path needs a session', async () => {
    const app = express();
    app.use(cookieParser());
    const sessionGate = createSessionGate(sessionDeps) as unknown as RequestHandler;
    const channels = new ExpressRouteRegistry(app, { sessionGate: () => sessionGate });
    const reached: string[] = [];
    channels.registerRouter('acme', '/attachments', Router().get('/{*key}', (_req, res) => {
      reached.push('router');
      res.json({});
    }));
    channels.register('acme', 'GET', '/idaria-ui/info', (_req, res) => {
      reached.push('route');
      res.json({});
    });
    const server = await listenLoopback(app);
    try {
      const { port } = server.address() as AddressInfo;
      const url = `http://127.0.0.1:${String(port)}`;
      assert.equal(await call(`${url}/attachments/a.png`), 401);
      assert.equal(await call(`${url}/idaria-ui/info`), 401);
      assert.deepEqual(reached, []);
      const cookie = await operatorCookie();
      assert.equal(await call(`${url}/attachments/a.png`, { cookie }), 200);
      assert.equal(await call(`${url}/idaria-ui/info`, { cookie }), 200);
    } finally {
      server.close();
    }
  });
});

describe('ADR 0452 a session a kernel gate already verified', () => {
  it('is used as it stands; the mount does not run the gate again', async () => {
    const app = express();
    app.use(cookieParser());
    app.use('/api', createSessionGate(sessionDeps) as unknown as RequestHandler);
    let mountGateRuns = 0;
    const countingGate: RequestHandler = (req, res, next) => {
      mountGateRuns += 1;
      void (createSessionGate(sessionDeps) as unknown as RequestHandler)(req, res, next);
    };
    const channels = new ExpressRouteRegistry(app, { sessionGate: () => countingGate });
    channels.registerRouter('acme', '/api/acme', Router().get('/state', (_req, res) => {
      res.json({});
    }));
    channels.registerRouter('acme', '/acme', Router().get('/state', (_req, res) => {
      res.json({});
    }));
    const server = await listenLoopback(app);
    try {
      const { port } = server.address() as AddressInfo;
      const url = `http://127.0.0.1:${String(port)}`;
      const cookie = await operatorCookie();
      assert.equal(await call(`${url}/api/acme/state`, { cookie }), 200);
      assert.equal(mountGateRuns, 0, 'the blanket gate stated the record');
      assert.equal(await call(`${url}/acme/state`, { cookie }), 200);
      assert.equal(mountGateRuns, 1, 'no gate ran before the mount outside /api');
      assert.equal(await call(`${url}/acme/state`, { cookie: `${SESSION_COOKIE}=not-a-token` }), 401);
    } finally {
      server.close();
    }
  });
});

describe('ADR 0452 a request a handler before the mount rewrote', () => {
  it('is not served without a session as the public path it arrived on', async () => {
    const app = express();
    app.use(cookieParser());
    const sessionGate = createSessionGate(sessionDeps) as unknown as RequestHandler;
    const channels = new ExpressRouteRegistry(app, { sessionGate: () => sessionGate });
    const reached: string[] = [];
    channels.registerRouter('first', '/api', Router().post('/messages', (req, _res, next) => {
      // Relative to the router's mount: the request leaves it as /api/second/state.
      req.url = '/second/state';
      req.method = 'GET';
      next();
    }));
    channels.registerRouter('second', '/api/second', Router().get('/state', (_req, res) => {
      reached.push('second');
      res.json({});
    }));
    const server = await listenLoopback(app);
    try {
      const { port } = server.address() as AddressInfo;
      assert.equal(await call(`http://127.0.0.1:${String(port)}/api/messages`, { method: 'POST', body: {} }), 401);
      assert.deepEqual(reached, []);
    } finally {
      server.close();
    }
  });

  it('a gate that continues twice serves once', async () => {
    const app = express();
    let runs = 0;
    const twice: RequestHandler = (req, res, next) => {
      requestIdentity.session(req, { sub: 'op-1', email: OPERATOR } as never);
      next();
      next();
    };
    const channels = new ExpressRouteRegistry(app, { sessionGate: () => twice });
    channels.register('acme', 'GET', '/acme/state', (_req, res) => {
      runs += 1;
      if (!res.headersSent) res.json({});
    });
    const server = await listenLoopback(app);
    try {
      const { port } = server.address() as AddressInfo;
      assert.equal(await call(`http://127.0.0.1:${String(port)}/acme/state`), 200);
      assert.equal(runs, 1);
    } finally {
      server.close();
    }
  });
});
