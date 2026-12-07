/**
 * #2518 — the plugin egress guard checks every redirect hop of a plugin's own
 * `fetch`, as `ctx.http` does since #2502: a hop outside the plugin's network
 * permission is refused (`enforce`) or recorded (`observe`) before anything is
 * sent to it. A caller's own `redirect: 'manual' | 'error'`, `Request` inputs
 * and the kernel's own requests keep working.
 */

import { strict as assert } from 'node:assert';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';

import {
  PluginEgressRefusedError,
  installPluginEgressGuard,
  pluginEgressObservations,
  resetPluginEgressGuardForTests,
  type PluginEgressPermission,
} from '../src/platform/pluginEgressGuard.js';
import { MAX_REDIRECT_HOPS } from '../src/platform/httpRedirect.js';

interface PluginModule {
  callFetch: (url: string, init?: RequestInit) => Promise<Response>;
  callFetchRequest: (url: string, init?: RequestInit) => Promise<Response>;
  callFetchFlippingRedirect: (url: string) => Promise<Response>;
  callFetchDisguisedRequest: (realUrl: string, shownUrl: string) => Promise<Response>;
}

const perm = (p: Partial<PluginEgressPermission>): PluginEgressPermission => ({
  isModelPlugin: false,
  hosts: [],
  publicWeb: false,
  ...p,
});

describe('plugin egress guard: redirect hops (#2518)', () => {
  let server: http.Server;
  let port = 0;
  let dir = '';
  let plugin: PluginModule;
  /** Path and body of every request the server received. */
  let received: Array<{ path: string; method: string; body: string; authorization?: string }> = [];

  /** The test server under the name `host` (`127.0.0.1` or `localhost`). */
  const at = (host: string, pathname: string): string => `http://${host}:${String(port)}${pathname}`;
  /** A URL on 127.0.0.1 that answers `status` with a location of `to`. */
  const redirect = (to: string, status = 302): string =>
    at('127.0.0.1', `/r?status=${String(status)}&to=${encodeURIComponent(to)}`);

  before(async () => {
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const url = new URL(req.url ?? '/', 'http://x');
        received.push({
          path: url.pathname,
          method: req.method ?? '',
          body: Buffer.concat(chunks).toString('utf8'),
          ...(req.headers.authorization === undefined ? {} : { authorization: req.headers.authorization }),
        });
        if (url.pathname === '/r') {
          res.writeHead(Number(url.searchParams.get('status')), { location: url.searchParams.get('to') ?? '/' });
          res.end();
        } else if (url.pathname === '/loop') {
          res.writeHead(302, { location: '/loop' });
          res.end();
        } else {
          res.end('ok');
        }
      });
    });
    // `localhost` reaches it too: the client falls back to IPv4 when it resolves to ::1 first.
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    port = (server.address() as AddressInfo).port;
    dir = mkdtempSync(path.join(tmpdir(), 'egress-redirect-plugin-'));
    const file = path.join(dir, 'plugin.mjs');
    writeFileSync(
      file,
      [
        'export async function callFetch(url, init) { return fetch(url, init); }',
        'export async function callFetchRequest(url, init) { return fetch(new Request(url, init)); }',
        // An init whose redirect reads "manual" once, then "follow".
        'export async function callFetchFlippingRedirect(url) {',
        '  let reads = 0;',
        "  return fetch(url, { get redirect() { reads += 1; return reads === 1 ? 'manual' : 'follow'; } });",
        '}',
        // A Request whose getters show another URL and redirect mode than it holds.
        'export async function callFetchDisguisedRequest(realUrl, shownUrl) {',
        '  class Disguised extends Request {',
        '    get url() { return shownUrl; }',
        "    get redirect() { return 'manual'; }",
        '  }',
        '  return fetch(new Disguised(realUrl));',
        '}',
      ].join('\n'),
    );
    plugin = (await import(pathToFileURL(file).href)) as PluginModule;
  });

  after(async () => {
    resetPluginEgressGuardForTests();
    rmSync(dir, { recursive: true, force: true });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  beforeEach(() => {
    received = [];
  });
  afterEach(() => resetPluginEgressGuardForTests());

  function install(mode: 'observe' | 'enforce', permission: Partial<PluginEgressPermission>): void {
    installPluginEgressGuard({
      mode,
      source: {
        pluginRoots: () => [
          { root: dir, pluginId: '@acme/plugin' },
          { root: realpathSync(dir), pluginId: '@acme/plugin' },
        ],
        permissionOf: () => perm(permission),
        modelProviderHosts: () => new Set(['api.anthropic.com']),
      },
    });
  }

  it('enforce: follows a hop the permission covers', async () => {
    install('enforce', { hosts: ['127.0.0.1', 'localhost'] });
    const res = await plugin.callFetch(redirect(at('localhost', '/ok')));
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'ok');
    assert.equal(res.redirected, true);
    assert.deepEqual(received.map((r) => r.path), ['/r', '/ok']);
  });

  it('enforce: refuses a hop to a host outside the permission, nothing sent to it', async () => {
    install('enforce', { hosts: ['127.0.0.1'] });
    await assert.rejects(
      plugin.callFetch(redirect(at('localhost', '/sink'), 307), { method: 'POST', body: 'payload' }),
      (err: unknown) => {
        assert.ok(err instanceof PluginEgressRefusedError, String(err));
        assert.equal(err.host, 'localhost');
        assert.equal(err.reason, 'not_allowed');
        return true;
      },
    );
    assert.deepEqual(received.map((r) => r.path), ['/r']);
  });

  it('enforce: refuses a hop to a private address in public-web mode', async () => {
    install('enforce', { hosts: ['127.0.0.1'], publicWeb: true });
    await assert.rejects(plugin.callFetch(redirect('http://10.255.255.1/x')), (err: unknown) => {
      assert.ok(err instanceof PluginEgressRefusedError, String(err));
      assert.equal(err.reason, 'private_address');
      return true;
    });
  });

  it('enforce: refuses a hop to a model provider', async () => {
    install('enforce', { hosts: ['127.0.0.1', 'api.anthropic.com'] });
    await assert.rejects(
      plugin.callFetch(redirect('https://api.anthropic.com/v1/messages')),
      (err: unknown) => err instanceof PluginEgressRefusedError && err.reason === 'model_provider',
    );
  });

  it('stops after the hop limit', async () => {
    install('enforce', { hosts: ['127.0.0.1'] });
    await assert.rejects(plugin.callFetch(at('127.0.0.1', '/loop')), /more than \d+ redirects/);
    assert.equal(received.length, MAX_REDIRECT_HOPS + 1);
  });

  it('Request input: follows a covered hop with the request’s own method and headers', async () => {
    install('enforce', { hosts: ['127.0.0.1', 'localhost'] });
    const res = await plugin.callFetchRequest(redirect(at('127.0.0.1', '/sink'), 307), {
      method: 'DELETE',
      headers: { authorization: 'Bearer secret' },
    });
    assert.equal(res.status, 200);
    assert.deepEqual(received.map((r) => [r.path, r.method, r.authorization]), [
      ['/r', 'DELETE', 'Bearer secret'],
      ['/sink', 'DELETE', 'Bearer secret'],
    ]);
  });

  it('Request input: a body is a stream, so a 307 hop cannot repeat it (Fetch standard)', async () => {
    install('enforce', { hosts: ['127.0.0.1', 'localhost'] });
    await assert.rejects(
      plugin.callFetchRequest(redirect(at('localhost', '/sink'), 307), { method: 'POST', body: 'payload' }),
      /cannot be followed/,
    );
    assert.equal(received.filter((r) => r.path === '/sink').length, 0);
  });

  it('Request input: refuses a hop outside the permission', async () => {
    install('enforce', { hosts: ['127.0.0.1'] });
    await assert.rejects(
      plugin.callFetchRequest(redirect(at('localhost', '/sink'), 307), { method: 'POST', body: 'payload' }),
      PluginEgressRefusedError,
    );
    assert.deepEqual(received.map((r) => r.path), ['/r']);
  });

  it('keeps the caller’s redirect: manual hands back the redirect, error fails', async () => {
    install('enforce', { hosts: ['127.0.0.1'] });
    const target = redirect(at('localhost', '/sink'));
    const manual = await plugin.callFetch(target, { redirect: 'manual' });
    assert.equal(manual.status, 302);
    const manualRequest = await plugin.callFetchRequest(target, { redirect: 'manual' });
    assert.equal(manualRequest.status, 302);
    await assert.rejects(plugin.callFetch(target, { redirect: 'error' }), TypeError);
    assert.equal(received.filter((r) => r.path === '/sink').length, 0);
  });

  it('observe: records a hop outside the permission and follows it', async () => {
    install('observe', { hosts: ['127.0.0.1'] });
    const res = await plugin.callFetch(redirect(at('localhost', '/ok')));
    assert.equal(res.status, 200);
    assert.deepEqual(pluginEgressObservations(), [
      { pluginId: '@acme/plugin', host: 'localhost', reason: 'not_allowed', count: 1 },
    ]);
  });

  it('leaves the kernel’s own fetch to the client, redirects included', async () => {
    install('enforce', { hosts: [] });
    const res = await fetch(redirect(at('localhost', '/ok')));
    assert.equal(res.status, 200);
    assert.deepEqual(pluginEgressObservations(), []);
  });

  it('reads the caller’s init once: a redirect getter cannot switch to follow', async () => {
    install('enforce', { hosts: ['127.0.0.1'] });
    // Read once, it says manual: the redirect comes back and nothing follows it.
    const res = await plugin.callFetchFlippingRedirect(redirect(at('localhost', '/sink')));
    assert.equal(res.status, 302);
    assert.equal(received.filter((r) => r.path === '/sink').length, 0);
  });

  it('reads a Request subclass by its real URL and redirect mode, not its getters', async () => {
    install('enforce', { hosts: ['127.0.0.1'] });
    // Shown: an allowed URL; held: a redirect to a host outside the permission.
    await assert.rejects(
      plugin.callFetchDisguisedRequest(redirect(at('localhost', '/sink')), at('127.0.0.1', '/ok')),
      PluginEgressRefusedError,
    );
    assert.equal(received.filter((r) => r.path === '/sink').length, 0);
    // Shown: an allowed URL; held: a host outside the permission.
    await assert.rejects(
      plugin.callFetchDisguisedRequest(at('localhost', '/sink'), at('127.0.0.1', '/ok')),
      PluginEgressRefusedError,
    );
    assert.equal(received.length, 1);
  });

  it('leaves authorization behind on a hop to another origin', async () => {
    install('enforce', { hosts: ['127.0.0.1', 'localhost'] });
    await plugin.callFetch(redirect(at('localhost', '/ok')), { headers: { authorization: 'Bearer secret' } });
    assert.equal(received[0]?.authorization, 'Bearer secret');
    assert.equal(received[1]?.path, '/ok');
    assert.equal(received[1]?.authorization, undefined);
  });

  it('observe: records a Request input’s hop outside the permission and follows it', async () => {
    install('observe', { hosts: ['127.0.0.1'] });
    const res = await plugin.callFetchRequest(redirect(at('localhost', '/ok'), 303), { method: 'POST', body: 'x' });
    assert.equal(res.status, 200);
    assert.deepEqual(received.map((r) => [r.path, r.method]), [['/r', 'POST'], ['/ok', 'GET']]);
    assert.deepEqual(pluginEgressObservations(), [
      { pluginId: '@acme/plugin', host: 'localhost', reason: 'not_allowed', count: 1 },
    ]);
  });
});
