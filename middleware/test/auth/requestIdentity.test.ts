// ADR 0449 — kernel code takes a request's identity from the kernel's record of
// it, what is mounted behind the session gate runs only with that record, and
// plugins read the record through fixed views. Real gates, real server.

import { strict as assert } from 'node:assert';
import { readdirSync, readFileSync } from 'node:fs';
import { IncomingMessage, ServerResponse, type Server } from 'node:http';
import { Socket, type AddressInfo } from 'node:net';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import cookieParser from 'cookie-parser';
import express, { Router, type Express, type Request, type RequestHandler } from 'express';
import { apiKeyPrincipalOf, requireApiKey, type ApiKeyStore } from '@idaria/api-key-auth';

import { auditActorFromRequest, recordOperatorAudit } from '../../src/auth/adminAuditLog.js';
import { publicPaths } from '../../src/auth/publicPaths.js';
import { createOptionalSession, createRequireAuth, createSessionGate, SESSION_COOKIE } from '../../src/auth/requireAuth.js';
import { fixIdentityViews, IdentityWithdrawnError, installRequestIdentity, sessionOf, teamsSsoUserOf } from '../../src/auth/requestIdentity.js';
import { signSession, type SessionClaims } from '../../src/auth/sessionJwt.js';
import { guardSignedInMounts, selfAuthenticated } from '../../src/auth/signedInMounts.js';
import { createTeamsSsoGate } from '../../src/auth/teamsSsoGate.js';
import { EmailWhitelist } from '../../src/auth/whitelist.js';
import { createRouteAccess } from '../../src/accessScopes/routeAccess.js';
import { hideKernelApp } from '../../src/http/kernelAppStandIn.js';
import { createAppServer, createTerminalHandler } from '../../src/http/terminalHandler.js';
import { PluginRouteRegistry } from '../../src/platform/pluginRouteRegistry.js';
import { createAgentBuilderRouter } from '../../src/routes/agentBuilder.js';
import { createInstallRouter } from '../../src/routes/install.js';
import { requestIdentity, signIn } from '../_helpers/requestIdentity.js';

const KEY = new TextEncoder().encode('request-identity-test-key-0123456789');
const ANNA: SessionClaims = {
  sub: 'anna@example.com',
  email: 'anna@example.com',
  display_name: 'Anna Beispiel',
  provider: 'local',
  role: 'admin',
};
const OTHER = { ...ANNA, sub: 'bernd@example.com', email: 'bernd@example.com' };
const DEPS = { signingKey: KEY, whitelist: new EmailWhitelist(''), identity: requestIdentity };
const PUBLIC = [/^\/api\/open(?:\/|$|\?)/];

/** An app wired as `src/index.ts` wires it, up to the first mount. */
function kernelApp(): { app: Express; requireAuth: RequestHandler } {
  const app = express();
  hideKernelApp(app);
  const requireAuth = createRequireAuth({ ...DEPS, publicPaths: PUBLIC });
  guardSignedInMounts(app, requireAuth);
  app.use(cookieParser());
  return { app, requireAuth };
}

const whoIs: RequestHandler = (req, res) => {
  res.json({ who: sessionOf(req)?.sub ?? null });
};

async function withServer(app: Express, run: (url: string, server: Server) => Promise<void>): Promise<void> {
  const server = createAppServer(app, createTerminalHandler({ warn: () => undefined, error: () => undefined }));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await run(`http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, server);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const cookieOf = async (claims: SessionClaims): Promise<Record<string, string>> => ({
  cookie: `${SESSION_COOKIE}=${await signSession(claims, KEY)}`,
});

async function get(url: string, headers: Record<string, string> = {}): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(url, { headers });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** Gives a request the server never received to its listener and waits for the answers. */
async function deliver(
  server: Server,
  url: string,
  prepare: (req: IncomingMessage) => void = () => undefined,
  onAnswer: (req: IncomingMessage, status: number) => void = () => undefined,
): Promise<{ status: number; text: string }[]> {
  const req = Object.assign(new IncomingMessage(new Socket()), { method: 'GET', url });
  prepare(req);
  const answers: { status: number; text: string }[] = [];
  const res = new ServerResponse(req);
  res.end = ((chunk?: unknown) => {
    answers.push({ status: res.statusCode, text: String(chunk ?? '') });
    if (answers.length === 1) onAnswer(req, res.statusCode);
    return res;
  }) as typeof res.end;
  server.emit('request', req, res);
  await new Promise((resolve) => setTimeout(resolve, 50));
  return answers;
}

describe('ADR 0449 the record of a request', () => {
  it('names the caller the gate verified, and the writer is taken once', async () => {
    const { app, requireAuth } = kernelApp();
    app.use('/api/who', requireAuth, whoIs);
    await withServer(app, async (url) => {
      assert.deepEqual(await get(`${url}/api/who`, await cookieOf(ANNA)), { status: 200, body: { who: ANNA.sub } });
      assert.equal((await get(`${url}/api/who`)).status, 401);
    });
    assert.throws(() => installRequestIdentity(), /already taken/);
  });

  it('does not change with the request or with what a gate was handed', () => {
    const req = {};
    const claims = { ...ANNA };
    signIn(req, claims);
    claims.sub = OTHER.sub;
    assert.equal(sessionOf(req)?.sub, ANNA.sub);
    assert.ok(Object.isFrozen(sessionOf(req)));
    assert.throws(() => Object.assign(req, { session: OTHER }), TypeError);
    assert.equal(Reflect.defineProperty(req, 'session', { value: OTHER }), false);
    assert.equal((req as { session?: SessionClaims }).session?.sub, ANNA.sub);
    assert.equal(sessionOf(Object.create(req) as object), undefined);
    assert.equal(sessionOf(new Proxy(req, {})), undefined);
    signIn(req, undefined);
    assert.equal((req as { session?: SessionClaims }).session, undefined);
  });

  it('is not stated on a request with a foreign fixed view', () => {
    for (const name of ['session', 'teamsSsoUser']) {
      const req = Object.defineProperty({}, name, { configurable: false, get: () => OTHER });
      assert.throws(() => fixIdentityViews(req), TypeError);
      assert.throws(() => signIn(req, ANNA), TypeError);
      assert.equal(sessionOf(req), undefined);
      assert.equal(teamsSsoUserOf(req), undefined);
    }
  });

  it('is withdrawn when a later gate refuses, and reading it then fails', async () => {
    const req = { cookies: {} } as unknown as Request;
    signIn(req, ANNA);
    let answered = 0;
    const res = { status: (code: number) => ({ json: () => (answered = code) }) };
    await createSessionGate(DEPS)(req, res as never, () => assert.fail('passed'));
    assert.equal(answered, 401);
    assert.throws(() => sessionOf(req), IdentityWithdrawnError);
    assert.equal((req as { session?: SessionClaims }).session, undefined);
    signIn(req, ANNA);
    assert.equal(sessionOf(req)?.sub, ANNA.sub);
    await createOptionalSession(DEPS)(req, res as never, () => undefined);
    assert.throws(() => sessionOf(req), IdentityWithdrawnError);
    requestIdentity.teamsSsoUser(req, { oid: 'o', tenantId: 't', appId: 'a' });
    requestIdentity.teamsSsoUser(req, undefined);
    assert.throws(() => teamsSsoUserOf(req), IdentityWithdrawnError);
  });

  it('still names the actor of finished work in the audit trail', async () => {
    const req = {} as Request;
    const actors: unknown[] = [];
    const audit = { record: (entry: { actor: unknown }) => Promise.resolve(void actors.push(entry.actor)) };
    signIn(req, ANNA);
    signIn(req, undefined);
    await recordOperatorAudit(audit, req, { action: 'user.create', target: 'user:1' });
    assert.deepEqual(actors, [{ email: ANNA.email }]);
    assert.deepEqual(auditActorFromRequest({} as Request), {});
  });
});

describe('ADR 0449 mounts behind the session gate', () => {
  it('run only for a request with a verified session', async () => {
    const { app, requireAuth } = kernelApp();
    let ran = 0;
    const count: RequestHandler = (_req, res) => {
      ran++;
      res.json({ ran });
    };
    app.use('/api/used', requireAuth, count);
    app.get('/api/routed', requireAuth, [count]);
    app.options('/api/options', requireAuth, count);
    app.route('/api/route').all(requireAuth).get(count);
    await withServer(app, async (url, server) => {
      for (const target of ['/api/used', '/api/routed', '/api/route', '/api/options']) {
        const method = target === '/api/options' ? 'OPTIONS' : 'GET';
        const refused = await deliver(
          server,
          target,
          (req) => Object.defineProperty(Object.assign(req, { method }), 'session', { configurable: true, value: OTHER, writable: true }),
          (req) => (req as unknown as { next?: () => void }).next?.(),
        );
        assert.equal(refused[0]?.status, 401);
        const claimed = await deliver(server, target, (req) => Object.assign(req, { method, originalUrl: '/api/open', session: OTHER }));
        assert.deepEqual(claimed.map((a) => a.status), [404]);
      }
      assert.equal(ran, 0);
      assert.equal((await get(`${url}/api/used`, await cookieOf(ANNA))).status, 200);
      assert.equal((await get(`${url}/api/routed`, await cookieOf(ANNA))).status, 200);
      assert.equal((await get(`${url}/api/route`, await cookieOf(ANNA))).status, 200);
      assert.equal(ran, 3);
    });
  });

  it('serve the two OAuth callbacks from their own routers, without a session', async () => {
    const app = express();
    hideKernelApp(app);
    const requireAuth = createRequireAuth({ ...DEPS, publicPaths: publicPaths() });
    guardSignedInMounts(app, requireAuth);
    app.use(cookieParser());
    const [oauthCallbackRouter, mcpOAuthCallbackRouter] = [Router(), Router()];
    app.use('/api/v1/install', oauthCallbackRouter);
    app.use('/api/v1/operator', mcpOAuthCallbackRouter);
    const oauthBroker = {
      callback: () => Promise.resolve({ redirectUrl: '/done' }),
      redirectForError: () => '/failed',
    };
    app.use('/api/v1/install', requireAuth, createInstallRouter({ oauthCallbackRouter, service: {}, oauthBroker } as never));
    const live = { getConfigStore: () => ({}), getRegistry: () => ({}), getGraphStore: () => ({}) };
    app.use('/api/v1/operator', requireAuth, createAgentBuilderRouter({ mcpOAuthCallbackRouter, ...live } as never));
    await withServer(app, async (url) => {
      const status = async (target: string) => (await fetch(`${url}${target}`, { redirect: 'manual' })).status;
      assert.equal(await status('/api/v1/install/oauth/callback'), 302);
      assert.equal(await status('/api/v1/install/oauth/start'), 401);
      // 501: the handler's own answer, no MCP OAuth is configured here.
      assert.equal(await status('/api/v1/operator/mcp-oauth/callback'), 501);
      assert.equal(await status('/api/v1/operator/mcp-servers'), 401);
    });
  });

  it('let a public path through to its own route', async () => {
    const { app, requireAuth } = kernelApp();
    const broad = Router();
    broad.use(() => assert.fail('a router behind the gate ran without a session'));
    app.use('/api', requireAuth, broad);
    app.use('/api/open/self', requireAuth, selfAuthenticated((_req, res) => void res.json({ route: 'self' })));
    app.use('/api/open', (_req, res) => void res.json({ route: 'open' }));
    await withServer(app, async (url) => {
      assert.deepEqual((await get(`${url}/api/open`)).body, { route: 'open' });
      assert.deepEqual((await get(`${url}/api/open/self`)).body, { route: 'self' });
      assert.equal((await get(`${url}/api/closed`)).status, 401);
    });
  });

  it('keep settings, error handlers and mounts without the gate as they are', async () => {
    const { app, requireAuth } = kernelApp();
    app.set('probe', 7);
    assert.equal(app.get('probe'), 7);
    app.get('/free', whoIs);
    const onError: express.ErrorRequestHandler = (_err, _req, res, _next) => void res.status(418).json({ handled: true });
    app.use('/fails', () => {
      throw new Error('expected');
    });
    app.use('/fails', requireAuth, onError);
    await withServer(app, async (url) => {
      assert.deepEqual(await get(`${url}/free`), { status: 200, body: { who: null } });
      assert.equal((await get(`${url}/fails`)).status, 418);
    });
  });
});

describe('ADR 0449 what a request carries', () => {
  it('req.next ends a request and does not continue it', async () => {
    const { app } = kernelApp();
    let continued = 0;
    app.use('/ends', (req, _res, _next) => {
      (req as unknown as { next: (value?: unknown) => void }).next(req.query['with']);
    });
    app.use('/fails', (req) => {
      (req as unknown as { next: (err: unknown) => void }).next(new Error('expected'));
    });
    const inner = Router();
    inner.use((_req, _res, next) => next());
    app.use('/nested', inner, (req) => (req as unknown as { next: () => void }).next());
    app.use('/file', (_req, res) => res.sendFile(path.dirname(fileURLToPath(import.meta.url))));
    app.use((_req, res) => {
      continued++;
      res.json({});
    });
    await withServer(app, async (url) => {
      for (const target of ['/ends', '/ends?with=route', '/ends?with=router', '/nested', '/file']) {
        assert.equal((await get(`${url}${target}`)).status, 404, target);
      }
      assert.equal((await get(`${url}/fails`)).status, 500);
      assert.equal(continued, 0);
      assert.equal((await get(`${url}/other`)).status, 200);
    });
  });

  it('a plugin route reads the verified session on req.session and serves nobody else', async () => {
    const { app } = kernelApp();
    let served = 0;
    const routes = new PluginRouteRegistry({ sessionAuth: () => createSessionGate(DEPS) });
    routes.register(
      '/p/example',
      (req: Request, res: express.Response) => {
        served++;
        res.json({ sub: (req as { session?: SessionClaims }).session?.sub });
      },
      'example',
    );
    const open = new PluginRouteRegistry({ sessionAuth: () => (_req, _res, next) => next() });
    open.register('/p/unverified', whoIs, 'unverified');
    routes.mountAll(app);
    open.mountAll(app);
    await withServer(app, async (url, server) => {
      assert.deepEqual((await get(`${url}/p/example`, await cookieOf(ANNA))).body, { sub: ANNA.sub });
      const refused = await deliver(
        server,
        '/p/example',
        (req) => Object.assign(req, { session: OTHER }),
        (req) => (req as unknown as { next?: () => void }).next?.(),
      );
      assert.equal(refused[0]?.status, 401);
      assert.equal(served, 1);
      assert.equal((await get(`${url}/p/unverified`)).status, 401);
    });
  });

  it('a refused plugin route is not served when its refusal cannot be sent', async () => {
    const { app } = kernelApp();
    let served = 0;
    const serve: RequestHandler = (_req, res) => {
      served++;
      res.end();
    };
    const access = createRouteAccess({
      identity: {} as never,
      log: () => undefined,
      resolver: {
        evaluate: (_plugin: string, _person: unknown, asked?: object) =>
          Promise.resolve({ held: [], ...(asked ? { answer: { outcome: 'refused', reason: 'not_held' } } : {}) }),
      } as never,
    });
    const routes = new PluginRouteRegistry({
      sessionAuth: () => createSessionGate(DEPS),
      routeAccess: () => access,
      teamsSsoAuth: (source) =>
        createTeamsSsoGate(source, {
          identity: requestIdentity,
          onRefuse: () => undefined,
          verifier: { verify: () => Promise.reject(new Error('refused')) } as never,
        }),
    });
    routes.register('/p/session', serve, 'one');
    routes.register('/p/teams', serve, 'two', { auth: 'teams-sso' });
    routes.register('/p/scoped', serve, 'three', { auth: 'session', scope: 'sample' });
    // Registered before the access check is wired: a scoped route answers 503.
    const early = new PluginRouteRegistry({ sessionAuth: () => createSessionGate(DEPS) });
    early.register('/p/early', serve, 'four', { auth: 'session', scope: 'sample' });
    let failure: unknown;
    app.use((_req, res, next) => {
      res.status = () => {
        throw failure;
      };
      next();
    });
    routes.mountAll(app);
    early.mountAll(app);
    await withServer(app, async (url) => {
      for (failure of ['route', 'router', undefined, null, new Error('expected')]) {
        await fetch(`${url}/p/session`);
        await fetch(`${url}/p/teams`);
        await fetch(`${url}/p/teams`, { headers: { authorization: 'Bearer x' }, signal: AbortSignal.timeout(100) }).catch(() => undefined);
        await fetch(`${url}/p/scoped`, { headers: await cookieOf(ANNA) });
        await fetch(`${url}/p/early`, { headers: await cookieOf(ANNA) });
        assert.equal(served, 0, String(failure));
      }
      await fetch(`${url}/p/session`, { headers: await cookieOf(ANNA) });
      assert.equal(served, 1);
    });
  });

  it('a route outside the gates reads nobody, whatever the request came with', async () => {
    const { app } = kernelApp();
    const seen: unknown[] = [];
    app.get('/free', (req, res) => {
      const { session, teamsSsoUser } = req as { session?: unknown; teamsSsoUser?: unknown };
      seen.push(session, teamsSsoUser, sessionOf(req));
      res.json({});
    });
    await withServer(app, async (_url, server) => {
      const answers = await deliver(server, '/free', (req) => Object.assign(req, { session: OTHER, teamsSsoUser: { oid: 'x' } }));
      assert.deepEqual(answers.map((a) => a.status), [200]);
    });
    assert.deepEqual(seen, [undefined, undefined, undefined]);
  });

  it('an API key principal counts for the store that verified it', async () => {
    const storeFor = (id: string): ApiKeyStore =>
      ({ verify: async () => ({ id, scopes: ['chat:write'], rateLimitPerMinute: 5 }) }) as unknown as ApiKeyStore;
    const [kernelStore, otherStore] = [storeFor('kernel-key'), storeFor('other-key')];
    const req = { headers: { authorization: 'Bearer x' }, method: 'GET', path: '/' } as unknown as Request;
    await requireApiKey({ apiKeys: otherStore })(req, {} as never, () => undefined);
    assert.equal(apiKeyPrincipalOf(req, kernelStore), undefined);
    assert.equal(apiKeyPrincipalOf(req, otherStore)?.keyId, 'other-key');
    await requireApiKey({ apiKeys: kernelStore })(req, {} as never, () => undefined);
    assert.equal(apiKeyPrincipalOf(req, kernelStore)?.keyId, 'kernel-key');
  });
});

describe('ADR 0449 the kernel sources', () => {
  const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src');
  const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));

  it('read no identity from a field of the request', () => {
    const reads = files.filter((file) => {
      const code = readFileSync(path.join(SRC, file), 'utf8').replace(/^\s*(?:\*|\/\/|\/\*).*$/gm, '');
      return (
        /\b(?:req|request)(?: as [^;]*?\))?\s*\??\.(?:session|teamsSsoUser|apiKey)\b/.test(code) ||
        /\{[^{}]*\b(?:session|teamsSsoUser|apiKey)\b[^{}]*\}\s*=\s*\(?(?:req|request)\b(?!\.)/.test(code) ||
        /['"`]x-(?:user|account|principal|caller)\b/i.test(code)
      );
    });
    // Generated plugin code reads the view, as every plugin does.
    assert.deepEqual(reads.filter((file) => file !== path.join('plugins', 'builder', 'codegenUiRoute.ts')), []);
  });

  it('read a withdrawn session for the audit trail only, and mount through the app only', () => {
    const using = (pattern: RegExp) => files.filter((file) => pattern.test(readFileSync(path.join(SRC, file), 'utf8'))).sort();
    assert.deepEqual(using(/\blastSessionOf\b/), ['auth/adminAuditLog.ts', 'auth/requestIdentity.ts', 'conductor/webhookRoutes.ts'].map(path.normalize));
    assert.deepEqual(using(/\bapp\.router\b/), []);
  });

  it('wire the rule before the first mount and hand the writer to gates only', () => {
    const index = readFileSync(path.join(SRC, 'index.ts'), 'utf8');
    assert.match(index, /^  hideKernelApp\(app\);\n(?:  \/\/.*\n)*  guardSignedInMounts\(app, requireAuth\);$/m);
    assert.match(index, /^const requestIdentity = installRequestIdentity\(\);$/m);
    for (const name of ['oauthCallbackRouter', 'mcpOAuthCallbackRouter']) {
      assert.match(index, new RegExp(`^  app\\.use\\('[^']+', ${name}\\);$`, 'm'));
      assert.match(index, new RegExp(`^      ${name},$`, 'm'));
    }
    const uses = index.match(/^.*\brequestIdentity\b(?!\.js).*$/gm) ?? [];
    assert.equal(uses.length, 4, uses.join('\n'));
  });
});
