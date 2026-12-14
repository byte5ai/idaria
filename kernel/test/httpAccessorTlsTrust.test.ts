import { strict as assert } from 'node:assert';
import { after, before, describe, it } from 'node:test';

import { fetch as undiciFetch, request as undiciRequest, type Dispatcher } from 'undici';

import { HttpForbiddenError, HttpRateLimitError } from '@idaria/plugin-api';

import {
  createHttpAccessor,
  isNamedHttpHost,
  namedHttpHosts,
  type HttpTlsTrust,
} from '../src/platform/httpAccessor.js';
import {
  DEFAULT_HTTP_RATE_LIMIT_PER_MINUTE,
  MAX_HTTP_RATE_LIMIT_PER_MINUTE,
  resolveDeclaredHttpRateLimit,
} from '../src/platform/httpRateLimit.js';
import { createHostTrustAgent } from '../src/platform/tlsTrustDispatcher.js';
import { extractPermissions } from '../src/plugins/manifestLoader.js';
import {
  createTestCa,
  skipWithoutOpenssl,
  startHttpsServer,
  type TestCa,
  type TestHttpsServer,
} from './_helpers/tlsFixtures.js';

/**
 * ADR-0395 — administrator-set TLS trust and the declared rate limit of `ctx.http`.
 *
 * The TLS cases run against real HTTPS servers whose certificates a private
 * test CA issued, because what is decided here is what a TLS handshake
 * accepts: a seam that returned "trusted" would prove nothing.
 */

/** The reason a fetch failed, through undici's `TypeError: fetch failed`. */
function causeText(err: unknown): string {
  const parts: string[] = [];
  let current: unknown = err;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    parts.push(`${(current as { code?: string }).code ?? ''} ${current.message}`);
    current = current.cause;
  }
  return parts.join(' | ');
}

const CERTIFICATE_REFUSED = /UNABLE_TO_VERIFY_LEAF_SIGNATURE|SELF_SIGNED_CERT_IN_CHAIN|unable to verify|self.signed/i;

describe('ctx.http — administrator TLS trust', { skip: skipWithoutOpenssl() }, () => {
  let ca: TestCa;
  /** Presents a certificate for `localhost`. */
  let named: TestHttpsServer;
  /** Presents a certificate for the address `127.0.0.1`, same CA. */
  let byAddress: TestHttpsServer;
  /** Reached as `localhost`, presents a certificate for another name. */
  let wrongName: TestHttpsServer;
  /** `localhost`, answers with a redirect to `byAddress`. */
  let redirecting: TestHttpsServer;

  before(async () => {
    ca = createTestCa();
    named = await startHttpsServer(ca.issue(['localhost']));
    byAddress = await startHttpsServer(ca.issue(['127.0.0.1']));
    wrongName = await startHttpsServer(ca.issue(['elsewhere.example']));
    redirecting = await startHttpsServer(ca.issue(['localhost']), {
      redirectTo: () => `https://127.0.0.1:${String(byAddress.port)}/after`,
    });
  });
  after(async () => {
    await Promise.all([named.close(), byAddress.close(), wrongName.close(), redirecting.close()]);
    ca.dispose();
  });

  const trustFor = (host: string): HttpTlsTrust => ({ host, caPem: ca.caPem });

  it('refuses a private-CA host without trust: verification is on', async () => {
    const http = createHttpAccessor({ agentId: 'a', outbound: ['localhost'] });
    await assert.rejects(
      () => http.fetch(`https://localhost:${String(named.port)}/`),
      (err: unknown) => CERTIFICATE_REFUSED.test(causeText(err)),
    );
  });

  it('reaches the host once the administrator added its CA', async () => {
    const http = createHttpAccessor({
      agentId: 'a',
      outbound: ['localhost'],
      tlsTrust: [trustFor('localhost')],
    });
    const res = await http.fetch(`https://localhost:${String(named.port)}/`);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'ok');
  });

  it('still checks the certificate name of the trusted host', async () => {
    const http = createHttpAccessor({
      agentId: 'a',
      outbound: ['localhost'],
      tlsTrust: [trustFor('localhost')],
    });
    await assert.rejects(
      () => http.fetch(`https://localhost:${String(wrongName.port)}/`),
      (err: unknown) => /ERR_TLS_CERT_ALTNAME_INVALID|does not match/i.test(causeText(err)),
    );
  });

  it('checks the name of the named host, whatever Host header the request carries', async () => {
    const http = createHttpAccessor({
      agentId: 'a',
      outbound: ['localhost'],
      tlsTrust: [trustFor('localhost')],
    });
    await assert.rejects(
      () =>
        http.fetch(`https://localhost:${String(wrongName.port)}/`, {
          headers: { host: 'elsewhere.example' },
        }),
      (err: unknown) => /ERR_TLS_CERT_ALTNAME_INVALID|does not match/i.test(causeText(err)),
    );
    assert.deepEqual(wrongName.hosts, [], 'no request may reach the handler');
  });

  it('does not lend the certificate to another host on a redirect', async () => {
    // Both hosts are named, so the hop itself is allowed; only `localhost`
    // has the certificate.
    const http = createHttpAccessor({
      agentId: 'a',
      outbound: ['localhost', '127.0.0.1'],
      tlsTrust: [trustFor('localhost')],
    });
    const before = byAddress.hosts.length;
    await assert.rejects(
      () => http.fetch(`https://localhost:${String(redirecting.port)}/`),
      (err: unknown) => CERTIFICATE_REFUSED.test(causeText(err)),
    );
    assert.equal(byAddress.hosts.length, before, 'the redirect target must not be reached');
  });

  it('binds the certificate to the host in the dispatcher itself', async () => {
    const agent = createHostTrustAgent({ host: 'localhost', caPem: ca.caPem });
    try {
      const ok = await undiciFetch(`https://localhost:${String(named.port)}/`, { dispatcher: agent });
      assert.equal(ok.status, 200);
      await assert.rejects(
        () => undiciFetch(`https://127.0.0.1:${String(byAddress.port)}/`, { dispatcher: agent }),
        (err: unknown) => CERTIFICATE_REFUSED.test(causeText(err)),
      );
    } finally {
      await agent.close();
    }
  });

  it('checks the certificate against the named host when a request names another server', async () => {
    // undici's lower-level API derives the TLS server name from a Host header.
    // The dispatcher must not let that choose the name the certificate has to
    // match: the administrator trusted the CA for `localhost`, nothing else.
    const agent = createHostTrustAgent({ host: 'localhost', caPem: ca.caPem });
    const reached = wrongName.hosts.length;
    try {
      await assert.rejects(
        () =>
          undiciRequest(`https://localhost:${String(wrongName.port)}/`, {
            dispatcher: agent,
            headers: { host: 'elsewhere.example' },
          }),
        (err: unknown) => /ERR_TLS_CERT_ALTNAME_INVALID|does not match/i.test(causeText(err)),
      );
      assert.equal(wrongName.hosts.length, reached, 'no request may reach the handler');
    } finally {
      await agent.close();
    }
  });

  it('verifies also when the process is told not to', async () => {
    // Node takes the default of `rejectUnauthorized` from this variable. The
    // dispatcher of a trusted host states the value itself.
    const previous = process.env['NODE_TLS_REJECT_UNAUTHORIZED'];
    process.env['NODE_TLS_REJECT_UNAUTHORIZED'] = '0';
    const agent = createHostTrustAgent({ host: 'localhost', caPem: ca.caPem });
    try {
      await assert.rejects(
        () => undiciFetch(`https://localhost:${String(wrongName.port)}/`, { dispatcher: agent }),
        (err: unknown) => /ERR_TLS_CERT_ALTNAME_INVALID|does not match/i.test(causeText(err)),
      );
      await assert.rejects(
        () => undiciFetch(`https://127.0.0.1:${String(byAddress.port)}/`, { dispatcher: agent }),
        (err: unknown) => CERTIFICATE_REFUSED.test(causeText(err)),
      );
    } finally {
      if (previous === undefined) delete process.env['NODE_TLS_REJECT_UNAUTHORIZED'];
      else process.env['NODE_TLS_REJECT_UNAUTHORIZED'] = previous;
      await agent.close();
    }
  });

  it('trusts a host named by its address', async () => {
    const http = createHttpAccessor({
      agentId: 'a',
      outbound: ['127.0.0.1'],
      tlsTrust: [trustFor('127.0.0.1')],
    });
    const res = await http.fetch(`https://127.0.0.1:${String(byAddress.port)}/`);
    assert.equal(res.status, 200);
  });

  it('keeps the allow-list: trust for a host the plugin does not name opens nothing', async () => {
    const http = createHttpAccessor({
      agentId: 'a',
      outbound: ['api.example.com'],
      tlsTrust: [trustFor('localhost')],
    });
    await assert.rejects(
      () => http.fetch(`https://localhost:${String(named.port)}/`),
      HttpForbiddenError,
    );
  });

  it('keeps the address check of public-web mode on a trusted host', async () => {
    const http = createHttpAccessor({
      agentId: 'a',
      outbound: ['localhost'],
      webScanner: true,
      auditMode: 'public-web',
      tlsTrust: [trustFor('localhost')],
    });
    const reached = named.hosts.length;
    await assert.rejects(
      () => http.fetch(`https://localhost:${String(named.port)}/`),
      (err: unknown) => /SSRF guard/.test(causeText(err)),
    );
    assert.equal(named.hosts.length, reached, 'a loopback address must not be reached');
  });

  it('keeps the rate limit on a trusted host', async () => {
    const http = createHttpAccessor({
      agentId: 'a',
      outbound: ['localhost'],
      tlsTrust: [trustFor('localhost')],
      rateLimitPerMinute: 1,
    });
    await http.fetch(`https://localhost:${String(named.port)}/`);
    await assert.rejects(
      () => http.fetch(`https://localhost:${String(named.port)}/`),
      HttpRateLimitError,
    );
  });

  it('keeps the room host prohibition and the model endpoint block on a trusted host', async () => {
    const denied = createHttpAccessor({
      agentId: 'a',
      outbound: ['localhost'],
      tlsTrust: [trustFor('localhost')],
      audienceDeniesHost: async () => true,
    });
    await assert.rejects(
      () => denied.fetch(`https://localhost:${String(named.port)}/`),
      HttpForbiddenError,
    );
    const model = createHttpAccessor({
      agentId: 'a',
      outbound: ['localhost'],
      tlsTrust: [trustFor('localhost')],
      modelProviderDeniesHost: () => true,
    });
    await assert.rejects(
      () => model.fetch(`https://localhost:${String(named.port)}/`),
      /model provider endpoint/,
    );
  });
});

describe('ctx.http — which requests use a trust dispatcher', () => {
  const marker = { name: 'trust-dispatcher' } as unknown as Dispatcher;

  function recording(opts: Partial<Parameters<typeof createHttpAccessor>[0]> = {}): {
    http: ReturnType<typeof createHttpAccessor>;
    built: Array<{ trust: HttpTlsTrust; publicOnly: boolean }>;
    sent: Array<{ url: string; init: Record<string, unknown> }>;
  } {
    const built: Array<{ trust: HttpTlsTrust; publicOnly: boolean }> = [];
    const sent: Array<{ url: string; init: Record<string, unknown> }> = [];
    const http = createHttpAccessor({
      agentId: 'a',
      outbound: ['erp.internal.example', '*.wild.example'],
      tlsTrust: [{ host: 'ERP.internal.example', caPem: 'PEM' }],
      trustDispatcher: (trust, o) => {
        built.push({ trust, publicOnly: o.publicOnly });
        return marker;
      },
      guardedFetch: async (url, init) => {
        sent.push({ url, init });
        return new Response('ok');
      },
      ...opts,
    });
    return { http, built, sent };
  }

  it('sends https requests to the trusted host through one dispatcher', async () => {
    const { http, built, sent } = recording();
    await http.fetch('https://erp.internal.example/a');
    await http.fetch('https://ERP.internal.example/b');
    assert.equal(built.length, 1, 'the dispatcher is built once per host');
    assert.equal(built[0]!.publicOnly, false);
    assert.equal(sent.length, 2);
    assert.equal(sent[0]!.init['dispatcher'], marker);
  });

  it('matches a trusted IPv6 host written with brackets in the URL', async () => {
    const { http, built, sent } = recording({
      outbound: ['fd00::1'],
      tlsTrust: [{ host: 'fd00::1', caPem: 'PEM' }],
    });
    await http.fetch('https://[FD00::1]:8443/');
    assert.equal(built.length, 1);
    assert.equal(sent[0]!.init['dispatcher'], marker);
  });

  it('leaves other named hosts and plain http on the default path', async (t) => {
    const calls: string[] = [];
    t.mock.method(globalThis, 'fetch', async (url: string) => {
      calls.push(url);
      return new Response('ok');
    });
    const { http, built, sent } = recording();
    await http.fetch('https://api.wild.example/');
    await http.fetch('http://erp.internal.example/');
    assert.deepEqual(calls, ['https://api.wild.example/', 'http://erp.internal.example/']);
    assert.equal(built.length, 0);
    assert.equal(sent.length, 0);
  });

  it('ignores trust for a host the plugin does not name, also in public-web mode', async () => {
    const { http, built, sent } = recording({
      outbound: [],
      webScanner: true,
      auditMode: 'public-web',
      tlsTrust: [{ host: 'example.org', caPem: 'PEM' }],
    });
    await http.fetch('https://example.org/');
    assert.equal(built.length, 0);
    assert.equal(sent.length, 1);
    assert.notEqual(sent[0]!.init['dispatcher'], marker, 'the guarded agent, not a trust dispatcher');
  });

  it('asks for the address check when the mode is public-web', async () => {
    const { http, built } = recording({
      outbound: ['example.org'],
      webScanner: true,
      auditMode: 'public-web',
      tlsTrust: [{ host: 'example.org', caPem: 'PEM' }],
    });
    await http.fetch('https://example.org/');
    assert.deepEqual(built.map((b) => b.publicOnly), [true]);
  });

  it('sends the request to the URL it checked', async (t) => {
    const calls: unknown[] = [];
    t.mock.method(globalThis, 'fetch', async (url: unknown) => {
      calls.push(url);
      return new Response('ok');
    });
    const { http, sent } = recording();
    // A value that reads differently the second time it is turned into a string.
    const shifting = (first: string, later: string): string => {
      let reads = 0;
      return { toString: () => (reads++ === 0 ? first : later) } as unknown as string;
    };
    await http.fetch(shifting('https://api.wild.example/a', 'https://elsewhere.example/'));
    await http.fetch(shifting('https://erp.internal.example/b', 'https://elsewhere.example/'));
    assert.deepEqual(calls, ['https://api.wild.example/a']);
    assert.equal(sent[0]!.url, 'https://erp.internal.example/b');
  });

  it('counts administrator host_list hosts as named only in allowlist mode', () => {
    const base = { outbound: ['a.example'], extraHosts: ['b.example'] };
    assert.deepEqual(namedHttpHosts({ ...base, webScanner: true, auditMode: 'allowlist' }), {
      mode: 'allowlist',
      hosts: ['a.example', 'b.example'],
    });
    assert.deepEqual(namedHttpHosts({ ...base, webScanner: true, auditMode: 'public-web' }).hosts, ['a.example']);
    assert.deepEqual(namedHttpHosts({ ...base, auditMode: 'allowlist' }), {
      mode: 'single-host',
      hosts: ['a.example'],
    });
    assert.equal(isNamedHttpHost(['*.wild.example'], 'api.wild.example'), true);
    assert.equal(isNamedHttpHost(['*.wild.example'], 'wild.example'), false);
  });

  it('serialises a FormData body for the trusted path', async () => {
    const { http, sent } = recording();
    const form = new FormData();
    form.set('field', 'value');
    await http.fetch('https://erp.internal.example/upload', {
      method: 'POST',
      body: form,
      headers: { 'x-extra': '1' },
    });
    const init = sent[0]!.init;
    assert.ok(Buffer.isBuffer(init['body']));
    const headers = new Headers(init['headers'] as Array<[string, string]>);
    assert.match(headers.get('content-type') ?? '', /^multipart\/form-data; boundary=/);
    assert.equal(headers.get('x-extra'), '1');
    assert.match((init['body'] as Buffer).toString('utf8'), /name="field"\r\n\r\nvalue/);
  });
});

describe('ctx.http — declared rate limit', () => {
  it('caps a declared budget and ignores an unusable one', () => {
    assert.equal(resolveDeclaredHttpRateLimit(300), 300);
    assert.equal(resolveDeclaredHttpRateLimit(1), 1);
    assert.equal(resolveDeclaredHttpRateLimit(5_000), MAX_HTTP_RATE_LIMIT_PER_MINUTE);
    for (const value of [0, -5, 1.5, '300', null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.equal(resolveDeclaredHttpRateLimit(value), undefined, String(value));
    }
  });

  it('shows the effective budget on the permission summary', (t) => {
    t.mock.method(console, 'warn', () => {});
    const of = (network: Record<string, unknown>): number | undefined =>
      extractPermissions({ network }, '@test/rate').network_rate_limit_per_minute;
    assert.equal(of({ outbound: ['a.example'], rate_limit_per_minute: 240 }), 240);
    assert.equal(of({ outbound: ['a.example'], rate_limit_per_minute: 100_000 }), MAX_HTTP_RATE_LIMIT_PER_MINUTE);
    // #2798 — the default counts too: the summary always names the budget.
    assert.equal(of({ outbound: ['a.example'], rate_limit_per_minute: 'many' }), DEFAULT_HTTP_RATE_LIMIT_PER_MINUTE);
    assert.equal(of({ outbound: ['a.example'] }), DEFAULT_HTTP_RATE_LIMIT_PER_MINUTE);
    assert.equal(extractPermissions({}, '@test/rate').network_rate_limit_per_minute, DEFAULT_HTTP_RATE_LIMIT_PER_MINUTE);
  });

  it('gives a plugin without a declaration the default budget', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => new Response('ok'));
    const http = createHttpAccessor({ agentId: 'a', outbound: ['x.example.com'] });
    for (let i = 0; i < DEFAULT_HTTP_RATE_LIMIT_PER_MINUTE; i += 1) {
      await http.fetch('https://x.example.com/');
    }
    await assert.rejects(() => http.fetch('https://x.example.com/'), HttpRateLimitError);
  });
});
