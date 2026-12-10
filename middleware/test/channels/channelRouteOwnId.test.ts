import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import type { AddressInfo } from 'node:net';

import cookieParser from 'cookie-parser';
import express, { Router, type Express, type RequestHandler } from 'express';
import type { CoreApi } from '@idaria/channel-sdk';

import { createSessionGate, SESSION_COOKIE } from '../../src/auth/requireAuth.js';
import { signSession } from '../../src/auth/sessionJwt.js';
import { EmailWhitelist } from '../../src/auth/whitelist.js';
import { createCoreApi } from '../../src/channels/coreApi.js';
import { ExpressRouteRegistry } from '../../src/channels/routeRegistry.js';
import { ChannelTypeClaims, scopeCoreApiToChannel } from '../../src/channels/scopedCoreApi.js';
import { listenLoopback } from '../_helpers/listenLoopback.js';
import { requestIdentity } from '../_helpers/requestIdentity.js';

/**
 * ADR 0452 — a channel registers routes, routers and sockets under its own
 * plugin id only. The transition list and the owner of a mount are keyed by
 * that id, so the scoped core API refuses any other id instead of passing it
 * on.
 */

const SIGNING_KEY = new Uint8Array(32).fill(29);
const OPERATOR = 'operator@example.com';
const TEAMS = '@idaria/channel-teams';
const UI = '@idaria/ui-channel';
const OTHER = '@acme/channel-other';

const sessionDeps = {
  identity: requestIdentity,
  signingKey: SIGNING_KEY,
  whitelist: new EmailWhitelist(OPERATOR),
};

interface Harness {
  readonly app: Express;
  readonly routes: ExpressRouteRegistry;
  readonly logs: string[];
  scoped(channelId: string): CoreApi;
}

function harness(): Harness {
  const app = express();
  app.use(cookieParser());
  const gate = createSessionGate(sessionDeps) as unknown as RequestHandler;
  const routes = new ExpressRouteRegistry(app, { sessionGate: () => gate });
  const core = createCoreApi({ dispatcher: {} as never, routes });
  const claims = new ChannelTypeClaims();
  const logs: string[] = [];
  return {
    app,
    routes,
    logs,
    scoped: (channelId) => scopeCoreApiToChannel(core, channelId, claims, (m) => logs.push(m)),
  };
}

async function statusOf(app: Express, path: string, cookie?: string): Promise<{ status: number; body: string }> {
  const server = await listenLoopback(app);
  try {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${String(port)}${path}`, cookie ? { headers: { cookie } } : {});
    return { status: res.status, body: await res.text() };
  } finally {
    server.close();
  }
}

async function operatorCookie(): Promise<string> {
  const token = await signSession(
    { sub: 'op-1', email: OPERATOR, display_name: 'Op', provider: 'local', role: 'admin' },
    SIGNING_KEY,
  );
  return `${SESSION_COOKIE}=${token}`;
}

const ok: RequestHandler = (_req, res) => {
  res.json({ ok: true });
};

describe('ADR 0452 a channel registers under its own plugin id', () => {
  it('its own id registers; another id is refused and logged', () => {
    const h = harness();
    const other = h.scoped(OTHER);
    other.registerRoute(OTHER, 'GET', '/other/state', ok);
    other.registerRouter(OTHER, '/other', Router());
    assert.throws(() => {
      other.registerRoute(TEAMS, 'GET', '/other/claimed', ok);
    }, /only under its own plugin id/);
    assert.throws(() => {
      other.registerRouter(UI, '/other-router', Router());
    }, /only under its own plugin id/);
    assert.deepEqual(
      h.routes.describe().map((r) => [r.channelId, r.path]),
      [[OTHER, '/other/state']],
    );
    assert.equal(h.logs.filter((l) => l.includes('[security-audit]') && l.includes('refused')).length, 2);
  });

  it('the transition list applies to its real owner only', async () => {
    const owner = harness();
    owner.scoped(TEAMS).registerRouter(TEAMS, '/attachments', Router().get('/{*key}', ok));
    owner.scoped(UI).registerRoute(UI, 'GET', '/idaria-ui/info', ok);
    assert.equal((await statusOf(owner.app, '/attachments/a.png')).status, 200);
    assert.equal((await statusOf(owner.app, '/idaria-ui/info')).status, 200);

    const other = harness();
    const scoped = other.scoped(OTHER);
    assert.throws(() => {
      scoped.registerRouter(TEAMS, '/attachments', Router().get('/{*key}', ok));
    });
    scoped.registerRouter(OTHER, '/attachments', Router().get('/{*key}', ok));
    scoped.registerRoute(OTHER, 'GET', '/idaria-ui/info', ok);
    assert.equal((await statusOf(other.app, '/attachments/a.png')).status, 401);
    assert.equal((await statusOf(other.app, '/idaria-ui/info')).status, 401);
    const cookie = await operatorCookie();
    assert.equal((await statusOf(other.app, '/attachments/a.png', cookie)).status, 200);
  });

  it("another channel cannot rebind a channel's router or route", () => {
    const h = harness();
    h.scoped(TEAMS).registerRouter(TEAMS, '/attachments', Router());
    h.scoped(UI).registerRoute(UI, 'GET', '/idaria-ui/info', ok);
    const other = h.scoped(OTHER);
    assert.throws(() => {
      other.registerRouter(TEAMS, '/attachments', Router());
    }, /only under its own plugin id/);
    assert.throws(() => {
      other.registerRouter(OTHER, '/attachments', Router());
    }, /already owned/);
    assert.throws(() => {
      other.registerRoute(UI, 'GET', '/idaria-ui/info', ok);
    }, /only under its own plugin id/);
    assert.throws(() => {
      other.registerRoute(OTHER, 'GET', '/idaria-ui/info', ok);
    }, /already owned/);
  });

  it('a WebSocket endpoint registers under its own id only', () => {
    const registered: string[] = [];
    const core = {
      ...createCoreApi({ dispatcher: {} as never, routes: {} as never }),
      registerWebSocket: (channelId: string, path: string) => {
        registered.push(`${channelId} ${path}`);
      },
    } as CoreApi;
    const scoped = scopeCoreApiToChannel(core, UI, new ChannelTypeClaims());
    scoped.registerWebSocket?.(UI, '/idaria-ui/canvas', () => undefined);
    assert.throws(() => {
      scoped.registerWebSocket?.(TEAMS, '/teams/socket', () => undefined);
    }, /only under its own plugin id/);
    assert.deepEqual(registered, [`${UI} /idaria-ui/canvas`]);
  });

  it('a deactivated channel answers 503 without naming the channel', async () => {
    const h = harness();
    h.scoped(OTHER).registerRoute(OTHER, 'GET', '/other/state', ok);
    h.routes.deactivateChannel(OTHER);
    const { status, body } = await statusOf(h.app, '/other/state');
    assert.equal(status, 503);
    assert.deepEqual(JSON.parse(body), { code: 'channel.inactive', message: 'this channel is currently deactivated' });
    assert.ok(!body.includes(OTHER));
  });
});
