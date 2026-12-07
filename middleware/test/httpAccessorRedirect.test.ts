import { strict as assert } from 'node:assert';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';

import { HttpForbiddenError } from '@idaria/plugin-api';

import { createHttpAccessor } from '../src/platform/httpAccessor.js';
import {
  MAX_REDIRECT_HOPS,
  initForRedirect,
  redirectTargetOf,
} from '../src/platform/httpRedirect.js';
import { PluginEgressRefusedError } from '../src/platform/pluginEgressGuard.js';
import { HttpBlockedAddressError } from '../src/platform/ssrfGuard.js';

/**
 * `ctx.http` and redirects: every hop passes the checks of a first URL
 * before a request is sent to it.
 *
 * One server on 127.0.0.1 is reached under two host names, `localhost` and
 * `127.0.0.1`, so a hop from one to the other is a hop to another host.
 */

interface Seen {
  readonly method: string;
  readonly host: string;
  readonly path: string;
  readonly authorization: string | undefined;
  readonly cookie: string | undefined;
  readonly contentType: string | undefined;
  readonly body: string;
}

async function bodyOf(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

describe('ctx.http — redirects', () => {
  let server: Server;
  let port = 0;
  const seen: Seen[] = [];
  /** What `/go` answers: status and location. */
  let answer: { status: number; location: string } = { status: 302, location: '/done' };

  const viaName = (path: string): string => `http://localhost:${String(port)}${path}`;
  const viaAddress = (path: string): string => `http://127.0.0.1:${String(port)}${path}`;

  before(async () => {
    server = createServer((req, res) => {
      void bodyOf(req).then((body) => {
        seen.push({
          method: req.method ?? '',
          host: req.headers.host ?? '',
          path: req.url ?? '',
          authorization: req.headers.authorization,
          cookie: req.headers.cookie,
          contentType: req.headers['content-type'],
          body,
        });
        if (req.url === '/go') {
          res.writeHead(answer.status, { location: answer.location }).end('moved');
          return;
        }
        if (req.url === '/bad-location') {
          res.writeHead(302, { location: 'http://[' }).end('moved');
          return;
        }
        if (req.url === '/loop') {
          res.writeHead(302, { location: '/loop' }).end();
          return;
        }
        res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });
  after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  beforeEach(() => {
    seen.length = 0;
    answer = { status: 302, location: '/done' };
  });

  it('follows a redirect that stays on a named host', async () => {
    const http = createHttpAccessor({ agentId: 'a', outbound: ['localhost'] });
    const res = await http.fetch(viaName('/go'));
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'ok');
    assert.deepEqual(seen.map((r) => r.path), ['/go', '/done']);
    // What a caller reads after a followed redirect stays true.
    assert.equal(res.redirected, true);
    assert.equal(res.url, viaName('/done'));

    const direct = await http.fetch(viaName('/done'), { redirect: 'follow' });
    assert.equal(direct.redirected, false);
  });

  it('refuses a hop to a host the plugin does not name', async () => {
    answer = { status: 302, location: viaAddress('/done') };
    const http = createHttpAccessor({ agentId: 'a', outbound: ['localhost'] });
    await assert.rejects(() => http.fetch(viaName('/go')), HttpForbiddenError);
    assert.deepEqual(seen.map((r) => r.path), ['/go'], 'no request may reach the hop');
  });

  it('follows a hop to another named host', async () => {
    answer = { status: 302, location: viaAddress('/done') };
    const http = createHttpAccessor({ agentId: 'a', outbound: ['localhost', '127.0.0.1'] });
    const res = await http.fetch(viaName('/go'));
    assert.equal(res.status, 200);
    assert.deepEqual(seen.map((r) => r.host), [`localhost:${String(port)}`, `127.0.0.1:${String(port)}`]);
  });

  it('holds the room prohibition for a hop', async () => {
    answer = { status: 302, location: viaAddress('/done') };
    const http = createHttpAccessor({
      agentId: 'a',
      outbound: ['localhost', '127.0.0.1'],
      audienceDeniesHost: async (host) => host === '127.0.0.1',
    });
    await assert.rejects(() => http.fetch(viaName('/go')), HttpForbiddenError);
    assert.deepEqual(seen.map((r) => r.path), ['/go']);
  });

  it('holds the model provider block for a hop', async () => {
    answer = { status: 307, location: viaAddress('/done') };
    const http = createHttpAccessor({
      agentId: 'a',
      outbound: ['localhost', '127.0.0.1'],
      modelProviderDeniesHost: (host) => host === '127.0.0.1',
    });
    await assert.rejects(() => http.fetch(viaName('/go')), PluginEgressRefusedError);
    assert.deepEqual(seen.map((r) => r.path), ['/go']);
  });

  it('refuses a hop to another scheme', async () => {
    answer = { status: 302, location: 'file:///etc/hosts' };
    const http = createHttpAccessor({ agentId: 'a', outbound: ['localhost'] });
    await assert.rejects(() => http.fetch(viaName('/go')), HttpBlockedAddressError);
  });

  it('checks the address of a hop in public-web mode', async () => {
    const asked: string[] = [];
    const http = createHttpAccessor({
      agentId: 'a',
      outbound: [],
      webScanner: true,
      auditMode: 'public-web',
      guardedFetch: async (url, init) => {
        asked.push(url);
        assert.equal(init['redirect'], 'manual', 'the client must not follow by itself');
        return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest' } });
      },
    });
    await assert.rejects(() => http.fetch('https://public.example/start'), HttpBlockedAddressError);
    assert.deepEqual(asked, ['https://public.example/start']);
  });

  it('stops after the hop limit', async () => {
    const http = createHttpAccessor({ agentId: 'a', outbound: ['localhost'] });
    await assert.rejects(() => http.fetch(viaName('/loop')), /more than \d+ redirects/);
    assert.equal(seen.length, MAX_REDIRECT_HOPS + 1);
  });

  it('costs one unit of the budget, however many hops', async () => {
    const http = createHttpAccessor({ agentId: 'a', outbound: ['localhost'], rateLimitPerMinute: 2 });
    await http.fetch(viaName('/go'));
    await http.fetch(viaName('/go'));
    assert.equal(seen.length, 4);
  });

  it('turns a POST into a GET without body on 302', async () => {
    const http = createHttpAccessor({ agentId: 'a', outbound: ['localhost'] });
    const res = await http.fetch(viaName('/go'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"a":1}',
    });
    assert.equal(res.status, 200);
    assert.deepEqual(
      seen.map((r) => [r.method, r.body, r.contentType]),
      [
        ['POST', '{"a":1}', 'application/json'],
        ['GET', '', undefined],
      ],
    );
  });

  it('repeats method and body on 307', async () => {
    answer = { status: 307, location: '/done' };
    const http = createHttpAccessor({ agentId: 'a', outbound: ['localhost'] });
    await http.fetch(viaName('/go'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"a":1}',
    });
    assert.deepEqual(
      seen.map((r) => [r.method, r.body, r.contentType]),
      [
        ['POST', '{"a":1}', 'application/json'],
        ['POST', '{"a":1}', 'application/json'],
      ],
    );
  });

  it('keeps credentials on the origin and leaves them behind on another', async () => {
    const http = createHttpAccessor({ agentId: 'a', outbound: ['localhost', '127.0.0.1'] });
    const headers = { authorization: 'Bearer t', cookie: 's=1', 'x-kept': 'yes' };
    await http.fetch(viaName('/go'), { headers });
    assert.deepEqual(seen.map((r) => r.authorization), ['Bearer t', 'Bearer t']);

    seen.length = 0;
    answer = { status: 302, location: viaAddress('/done') };
    await http.fetch(viaName('/go'), { headers });
    assert.deepEqual(seen.map((r) => r.authorization), ['Bearer t', undefined]);
    assert.deepEqual(seen.map((r) => r.cookie), ['s=1', undefined]);
  });

  it('hands a redirect back when the caller asks for manual', async () => {
    const http = createHttpAccessor({ agentId: 'a', outbound: ['localhost'] });
    const res = await http.fetch(viaName('/go'), { redirect: 'manual' });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/done');
    assert.deepEqual(seen.map((r) => r.path), ['/go']);
  });

  it('fails on a redirect when the caller asks for error', async () => {
    const http = createHttpAccessor({ agentId: 'a', outbound: ['localhost'] });
    await assert.rejects(() => http.fetch(viaName('/go'), { redirect: 'error' }), TypeError);
    assert.deepEqual(seen.map((r) => r.path), ['/go']);
  });

  it('reads the caller\'s redirect option once', async () => {
    answer = { status: 302, location: viaAddress('/done') };
    const http = createHttpAccessor({ agentId: 'a', outbound: ['localhost'] });
    let reads = 0;
    const init = {
      get redirect(): NonNullable<RequestInit['redirect']> {
        reads += 1;
        return reads <= 2 ? 'manual' : 'follow';
      },
    };
    const res = await http.fetch(viaName('/go'), init);
    assert.equal(res.status, 302, 'the answer is handed back, nothing is followed');
    assert.equal(reads, 1);
    assert.deepEqual(seen.map((r) => r.path), ['/go'], 'no request may reach the hop');
  });

  it('fails on a location that is no URL and releases the answer', async () => {
    const http = createHttpAccessor({ agentId: 'a', outbound: ['localhost'] });
    await assert.rejects(() => http.fetch(viaName('/bad-location')), /names no valid URL/);

    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      cancel() {
        cancelled = true;
      },
    });
    const scanner = createHttpAccessor({
      agentId: 'a',
      outbound: [],
      webScanner: true,
      auditMode: 'public-web',
      guardedFetch: async () => new Response(body, { status: 302, headers: { location: 'http://[' } }),
    });
    await assert.rejects(() => scanner.fetch('https://public.example/start'), /names no valid URL/);
    assert.equal(cancelled, true);
  });

  it('turns a PUT into a GET on 303 and keeps a HEAD', async () => {
    answer = { status: 303, location: '/done' };
    const http = createHttpAccessor({ agentId: 'a', outbound: ['localhost'] });
    await http.fetch(viaName('/go'), { method: 'PUT', body: 'x' });
    await http.fetch(viaName('/go'), { method: 'HEAD' });
    assert.deepEqual(
      seen.map((r) => [r.method, r.body]),
      [
        ['PUT', 'x'],
        ['GET', ''],
        ['HEAD', ''],
        ['HEAD', ''],
      ],
    );
  });

  it('sends a form again on 307', async () => {
    answer = { status: 307, location: '/done' };
    const http = createHttpAccessor({ agentId: 'a', outbound: ['localhost'] });
    const form = new FormData();
    form.set('field', 'value');
    const res = await http.fetch(viaName('/go'), { method: 'POST', body: form });
    assert.equal(res.status, 200);
    assert.equal(seen.length, 2);
    for (const request of seen) {
      assert.match(request.contentType ?? '', /^multipart\/form-data/);
      assert.match(request.body, /name="field"\r\n\r\nvalue/);
    }
  });

  it('returns a redirect answer without location as it is', async () => {
    const http = createHttpAccessor({
      agentId: 'a',
      outbound: [],
      webScanner: true,
      auditMode: 'public-web',
      guardedFetch: async () => new Response(null, { status: 304 }),
    });
    const res = await http.fetch('https://public.example/start');
    assert.equal(res.status, 304);
  });
});

describe('redirectTargetOf', () => {
  const answer = (location: string): Response =>
    new Response(null, { status: 302, headers: { location } });

  it('resolves a relative location and keeps the fragment that was asked', () => {
    const asked = new URL('https://a.example/x/y?q=1#part');
    assert.equal(redirectTargetOf(answer('../z'), asked).href, 'https://a.example/z#part');
    assert.equal(redirectTargetOf(answer('/z#own'), asked).href, 'https://a.example/z#own');
    assert.equal(redirectTargetOf(answer('//b.example/z'), asked).href, 'https://b.example/z#part');
  });
});

describe('initForRedirect', () => {
  const from = new URL('https://a.example/x');
  const same = new URL('https://a.example/y');
  const other = new URL('https://b.example/y');

  it('leaves a same-origin repeat untouched', () => {
    const init: RequestInit = { method: 'PUT', body: 'x', headers: { authorization: 'k' } };
    assert.equal(initForRedirect(init, 308, from, same), init);
  });

  it('turns everything but HEAD into GET on 303', () => {
    assert.equal(initForRedirect({ method: 'DELETE' }, 303, from, same).method, 'GET');
    assert.equal(initForRedirect({ method: 'HEAD' }, 303, from, same).method, 'HEAD');
    assert.equal(initForRedirect({ method: 'PUT', body: 'x' }, 302, from, same).method, 'PUT');
  });

  it('drops origin-bound headers on another port, scheme or host', () => {
    for (const to of [other, new URL('https://a.example:8443/y'), new URL('http://a.example/y')]) {
      const next = initForRedirect(
        { headers: { Authorization: 'k', Cookie: 'c', Host: 'a.example', 'x-kept': '1' } },
        302,
        from,
        to,
      );
      assert.deepEqual(next.headers, [['x-kept', '1']], to.href);
    }
  });

  it('refuses a body that can be read only once, except on 303', () => {
    const body = new ReadableStream<Uint8Array>();
    for (const status of [301, 302, 307, 308]) {
      assert.throws(
        () => initForRedirect({ method: 'POST', body }, status, from, same),
        /read only once/,
        String(status),
      );
    }
    assert.equal(initForRedirect({ method: 'POST', body }, 303, from, same).body, undefined);
  });
});
