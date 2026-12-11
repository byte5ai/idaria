// ADR-0418 — the curated MCP catalog: strict parse, trust, exact matching,
// typed listing outcomes and the RFC 9728 / 8414 metadata check.

import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import {
  entryMatches,
  isTrustedCatalogSource,
  CatalogFormatError,
  McpCuratedCatalog,
  parseCatalogDocument,
  verifyCatalogEntry,
  type CuratedMcpEntry,
} from '../src/services/mcpCuratedCatalog.js';
import { McpAuthDiscoveryError, type DiscoveredAuth } from '../src/services/mcpAuthDiscovery.js';

const HUB = { registry: 'idaria-public', trusted: true };

function pleoEntry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: 'io.pleo/mcp',
    title: 'Pleo',
    description: 'Pleo spend.',
    version: '1',
    remotes: [{ type: 'streamable-http', url: 'https://mcp.pleo.io/mcp' }],
    catalog: {
      id: 'pleo',
      aliases: ['pleo', 'Pleo Expenses'],
      vendor: 'Pleo Technologies A/S',
      vendor_verified: true,
      auth: { kind: 'oauth', issuer: 'https://mcp.pleo.io' },
      recommended_sign_in_mode: 'service',
      recommended_access: 'plugin_only',
      tools: {
        read: ['pleo_search_company_expenses', 'pleo_get_employees'],
        write: ['pleo_batch_add_receipts_to_expenses'],
      },
      test_tools: ['pleo_get_employees'],
      plugin: '@idaria/integration-pleo',
      ...overrides,
    },
  };
}

function doc(...servers: unknown[]): Record<string, unknown> {
  return { catalog_version: 1, servers };
}

function parsed(overrides: Record<string, unknown> = {}): CuratedMcpEntry {
  const [entry] = parseCatalogDocument(doc(pleoEntry(overrides)), HUB);
  assert.ok(entry, 'entry parses');
  return entry;
}

const PLEO_METADATA: DiscoveredAuth = {
  resource: {
    resource: 'https://mcp.pleo.io',
    authorizationServers: ['https://mcp.pleo.io'],
    scopesSupported: ['authenticated'],
    bearerMethods: ['header'],
  },
  server: {
    issuer: 'https://mcp.pleo.io',
    authorizationEndpoint: 'https://mcp.pleo.io/oauth/authorize',
    tokenEndpoint: 'https://mcp.pleo.io/oauth/token',
    registrationEndpoint: 'https://mcp.pleo.io/oauth/register',
    revocationEndpoint: null,
    codeChallengeMethods: ['S256'],
    grantTypes: ['authorization_code', 'refresh_token'],
    scopesSupported: ['authenticated'],
    issParameterSupported: false,
    clientIdMetadataDocumentSupported: false,
  },
};

describe('parseCatalogDocument (ADR-0418)', () => {
  it('reads a complete entry', () => {
    const entry = parsed();
    assert.equal(entry.catalogId, 'pleo');
    assert.equal(entry.name, 'Pleo');
    assert.equal(entry.endpoint, 'https://mcp.pleo.io/mcp');
    assert.deepEqual(entry.testTools, ['pleo_get_employees']);
    assert.equal(entry.recommendedAccess, 'plugin_only');
    assert.deepEqual(entry.auth, { kind: 'oauth', issuer: 'https://mcp.pleo.io' });
  });

  it('refuses a document without catalog_version 1', () => {
    assert.throws(() => parseCatalogDocument({ servers: [pleoEntry()] }, HUB), /catalog_version/);
    assert.throws(() => parseCatalogDocument({ catalog_version: 2, servers: [pleoEntry()] }, HUB), /catalog_version/);
  });

  it('refuses a document that still uses the retired key recommended_delegation, by name', () => {
    const retired = pleoEntry({ recommended_delegation: 'service' });
    delete (retired['catalog'] as Record<string, unknown>)['recommended_sign_in_mode'];
    assert.throws(
      () => parseCatalogDocument(doc(pleoEntry(), retired), HUB),
      (err: unknown) =>
        err instanceof CatalogFormatError &&
        err.code === 'retired_catalog_key' &&
        /recommended_delegation, which is called recommended_sign_in_mode/.test(err.message),
    );
  });

  it('drops an entry whose catalog object does not parse in full, never fills defaults', () => {
    const cases: Record<string, unknown>[] = [
      { id: 'Not Valid' },
      { vendor_verified: 'yes' },
      { auth: { kind: 'oauth' } },
      { auth: { kind: 'oauth', issuer: 'http://mcp.pleo.io' } },
      { recommended_sign_in_mode: 'shared' },
      { recommended_access: 'agents' },
      { tools: { read: ['a'], write: ['a'] } },
      { test_tools: ['pleo_batch_add_receipts_to_expenses'] },
      { plugin: 42 },
    ];
    for (const overrides of cases) {
      assert.deepEqual(parseCatalogDocument(doc(pleoEntry(overrides)), HUB), [], JSON.stringify(overrides));
    }
  });

  it('accepts only a public https Streamable-HTTP remote', () => {
    const sse = { ...pleoEntry(), remotes: [{ type: 'sse', url: 'https://mcp.pleo.io/sse' }] };
    const plain = { ...pleoEntry(), remotes: [{ type: 'streamable-http', url: 'http://mcp.pleo.io/mcp' }] };
    const internal = { ...pleoEntry(), remotes: [{ type: 'streamable-http', url: 'https://10.0.0.5/mcp' }] };
    assert.deepEqual(parseCatalogDocument(doc(sse, plain, internal), HUB), []);
  });

  it('keeps the first entry of a duplicated catalog id', () => {
    const second = { ...pleoEntry(), title: 'Second' };
    const entries = parseCatalogDocument(doc(pleoEntry(), second), HUB);
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.name, 'Pleo');
  });
});

describe('trust and matching (ADR-0418)', () => {
  it('vouches only for registry.idaria.ai and its alias hub.idaria.ai', () => {
    assert.equal(isTrustedCatalogSource('https://registry.idaria.ai'), true);
    assert.equal(isTrustedCatalogSource('https://hub.idaria.ai/'), true);
    assert.equal(isTrustedCatalogSource('https://registry.idaria.ai.evil.example'), false);
    assert.equal(isTrustedCatalogSource('http://registry.idaria.ai'), false);
    // Same origin is not enough: only the Hub's canonical base is vouched.
    assert.equal(isTrustedCatalogSource('https://registry.idaria.ai/someone-elses/'), false);
    assert.equal(isTrustedCatalogSource('https://registry.idaria.ai/?x=1'), false);
    assert.equal(isTrustedCatalogSource('https://user:pw@registry.idaria.ai/'), false);
    assert.equal(isTrustedCatalogSource('https://registry.idaria.ai/#frag'), false);
    assert.equal(isTrustedCatalogSource('https://hub.customer.example'), false);
  });

  it('matches id, name and aliases exactly after trim and case folding', () => {
    const entry = parsed();
    assert.equal(entryMatches(entry, ' PLEO '), true);
    assert.equal(entryMatches(entry, 'pleo expenses'), true);
    assert.equal(entryMatches(entry, 'ple'), false);
    assert.equal(entryMatches(entry, 'pleo.'), false);
    assert.equal(entryMatches(entry, ''), false);
  });
});

describe('verifyCatalogEntry (RFC 9728 / 8414)', () => {
  it('verifies Pleo-shaped metadata (resource = origin, DCR, S256)', async () => {
    const result = await verifyCatalogEntry(parsed(), async () => PLEO_METADATA);
    assert.equal(result.verdict, 'verified');
    assert.equal(result.clientRegistration, 'dcr');
  });

  it('names the failed check on a mismatch', async () => {
    const otherIssuer: DiscoveredAuth = {
      ...PLEO_METADATA,
      server: { ...PLEO_METADATA.server, issuer: 'https://auth.attacker.example' },
    };
    const r1 = await verifyCatalogEntry(parsed(), async () => otherIssuer);
    assert.equal(r1.verdict, 'mismatch');
    assert.equal(r1.checks.find((c) => c.check === 'issuer_matches')?.ok, false);

    const otherResource: DiscoveredAuth = {
      ...PLEO_METADATA,
      resource: { ...PLEO_METADATA.resource, resource: 'https://mcp.other.example' },
    };
    const r2 = await verifyCatalogEntry(parsed(), async () => otherResource);
    assert.equal(r2.checks.find((c) => c.check === 'resource_matches')?.ok, false);

    const noPkce: DiscoveredAuth = { ...PLEO_METADATA, server: { ...PLEO_METADATA.server, codeChallengeMethods: ['plain'] } };
    assert.equal((await verifyCatalogEntry(parsed(), async () => noPkce)).verdict, 'mismatch');

    const noClient: DiscoveredAuth = { ...PLEO_METADATA, server: { ...PLEO_METADATA.server, registrationEndpoint: null } };
    const r4 = await verifyCatalogEntry(parsed(), async () => noClient);
    assert.equal(r4.checks.find((c) => c.check === 'client_obtainable')?.ok, false);
  });

  it('is unavailable when the metadata cannot be read right now, mismatch when absent', async () => {
    const down = await verifyCatalogEntry(parsed(), async () => {
      throw new McpAuthDiscoveryError('discovery_unavailable', 'timeout');
    });
    assert.equal(down.verdict, 'unavailable');
    const none = await verifyCatalogEntry(parsed(), async () => null);
    assert.equal(none.verdict, 'mismatch');
  });

  it('never verifies an entry from another registry', async () => {
    const [entry] = parseCatalogDocument(doc(pleoEntry()), { registry: 'customer', trusted: false });
    assert.ok(entry);
    let asked = false;
    const result = await verifyCatalogEntry(entry, async () => {
      asked = true;
      return PLEO_METADATA;
    });
    assert.equal(result.verdict, 'mismatch');
    assert.equal(asked, false, 'no metadata read for an unvouched entry');
  });
});

describe('McpCuratedCatalog listing outcomes', () => {
  const json = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const allowAll = async (): Promise<null> => null;

  it('reports no_catalog_source without registries', async () => {
    const catalog = new McpCuratedCatalog({ listSources: async () => [], checkUrl: allowAll, log: () => {} });
    assert.deepEqual(await catalog.list(), { status: 'no_catalog_source' });
  });

  it('reports catalog_unavailable when every source fails, including a wrong version', async () => {
    const catalog = new McpCuratedCatalog({
      listSources: async () => [{ name: 'idaria-public', url: 'https://registry.idaria.ai' }],
      fetchImpl: (async () => json({ catalog_version: 9, servers: [] })) as typeof fetch,
      checkUrl: allowAll,
      log: () => {},
    });
    const listing = await catalog.list();
    assert.equal(listing.status, 'catalog_unavailable');
    assert.equal(listing.status === 'catalog_unavailable' && listing.reason, 'unsupported_catalog_version');
  });

  it('treats a 404 as a registry without a catalog, and orders vouched entries first', async () => {
    const fetchImpl = (async (url: string | URL) => {
      const u = String(url);
      if (u.startsWith('https://registry.idaria.ai/')) return json(doc(pleoEntry()));
      if (u.startsWith('https://private.example/')) return json(doc({ ...pleoEntry({ id: 'acme' }), title: 'Acme' }));
      return json({}, 404);
    }) as typeof fetch;
    const catalog = new McpCuratedCatalog({
      listSources: async () => [
        { name: 'private', url: 'https://private.example' },
        { name: 'idaria-public', url: 'https://registry.idaria.ai' },
        { name: 'empty', url: 'https://empty.example' },
      ],
      fetchImpl,
      checkUrl: allowAll,
      log: () => {},
    });
    const listing = await catalog.list();
    assert.equal(listing.status, 'ok');
    if (listing.status !== 'ok') return;
    assert.deepEqual(listing.entries.map((e) => [e.catalogId, e.source.trusted]), [['pleo', true], ['acme', false]]);
    assert.deepEqual(listing.unavailableSources, []);
    const found = await catalog.trustedEntry('acme');
    assert.equal(found.status, 'not_found', 'an entry from another registry is not a catalog entry');
  });

  it('answers catalog_unavailable, not not_found, for a missing entry while a source is down', async () => {
    const fetchImpl = (async (url: string | URL) => {
      if (String(url).startsWith('https://registry.idaria.ai/')) throw new TypeError('fetch failed');
      return json(doc());
    }) as typeof fetch;
    const catalog = new McpCuratedCatalog({
      listSources: async () => [
        { name: 'idaria-public', url: 'https://registry.idaria.ai' },
        { name: 'other', url: 'https://other.example' },
      ],
      fetchImpl,
      checkUrl: allowAll,
      log: () => {},
    });
    assert.equal((await catalog.trustedEntry('pleo')).status, 'catalog_unavailable');
  });

  it('never follows a redirect and refuses a registry the outbound rule refuses', async () => {
    let sawRedirectMode: string | undefined;
    const catalog = new McpCuratedCatalog({
      listSources: async () => [{ name: 'idaria-public', url: 'https://registry.idaria.ai' }],
      fetchImpl: (async (_url: string | URL, init?: RequestInit) => {
        sawRedirectMode = init?.redirect;
        return json(doc(pleoEntry()));
      }) as typeof fetch,
      checkUrl: allowAll,
      log: () => {},
    });
    await catalog.list();
    assert.equal(sawRedirectMode, 'error');

    const refused = new McpCuratedCatalog({
      listSources: async () => [{ name: 'meta', url: 'http://169.254.169.254' }],
      fetchImpl: (async () => {
        throw new Error('must not be called');
      }) as typeof fetch,
      checkUrl: async () => ({ code: 'blocked_host' }),
      log: () => {},
    });
    const listing = await refused.list();
    assert.equal(listing.status, 'catalog_unavailable');
  });
});
