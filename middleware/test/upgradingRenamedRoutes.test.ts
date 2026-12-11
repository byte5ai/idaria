/**
 * The renamed-route list in `docs/upgrading.md` against the routes in the code.
 *
 * The list tells every API client (the admin UI first) which paths the admin
 * rename moved. Written by hand it named routes of the bearer-token surface
 * `/api/admin` as moved and missed routes that did move. It is generated now
 * (`scripts/http-routes.mjs` on the release before and on this one); this
 * suite keeps the documented side that this tree can prove:
 *
 *   - every "Now" route exists, no "Before" route does;
 *   - every first path segment listed as "prefix only" has routes under the
 *     new prefix and none under the old;
 *   - the reverse: no first segment under `/api/v1/admin/` is missing from
 *     the list unless it is named here as older than the rename;
 *   - what the list says did not move, did not move.
 */
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { listHttpRoutes } from '../scripts/http-routes.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const DOC = readFileSync(resolve(HERE, '..', '..', 'docs', 'upgrading.md'), 'utf8');
const { routes } = listHttpRoutes(resolve(HERE, '..', 'src'));
const ROUTES = new Set(routes.filter((r) => !r.startsWith('MOUNT ')));

const OLD_PREFIX = '/api/v1/operator';
const NEW_PREFIX = '/api/v1/admin';
/**
 * First segments that were under `/api/v1/admin/` before the rename and kept
 * their path, so the list of moved segments does not name them. Taken from
 * the route list of the release before (`scripts/http-routes.mjs` on main).
 */
const ALREADY_ADMIN = new Set([
  'agent-templates',
  'audience-grants',
  'audit',
  'auth',
  'bulk-promote',
  'chats',
  'cli-backends',
  'credential-asks',
  'credentials',
  'directory',
  'duplicates',
  'embedding-provider',
  'inconsistencies',
  'last-turn',
  'memory',
  'model-gateway',
  'model-work',
  'privacy',
  'providers',
  'publish',
  'runtime',
  'sandboxes',
  'settings',
  'topics',
  'transcription-provider',
  'update',
  'users',
  'vault-status',
]);

function block(): string {
  const start = DOC.indexOf('<!-- renamed-routes:start');
  const end = DOC.indexOf('<!-- renamed-routes:end -->');
  assert.ok(start >= 0 && end > start, 'docs/upgrading.md lost the renamed-routes block');
  return DOC.slice(start, end);
}

function prefixOnlySegments(): string[] {
  const text = block();
  const from = text.indexOf('**Prefix only.**');
  const to = text.indexOf('**Prefix and name.**');
  assert.ok(from >= 0 && to > from);
  const list = text.slice(from, to).split('\n\n')[1] ?? '';
  return [...list.matchAll(/`([a-z0-9-]+)`/g)].map((m) => m[1]!);
}

function renamedPairs(): Array<[string, string]> {
  return [...block().matchAll(/^\s*\| `([A-Z]+ \/[^`]+)` \| `([A-Z]+ \/[^`]+)` \|$/gm)].map((m) => [m[1]!, m[2]!]);
}

const firstSegment = (route: string, prefix: string): string | null => {
  const path = route.slice(route.indexOf(' ') + 1);
  return path.startsWith(`${prefix}/`) ? (path.slice(prefix.length + 1).split('/')[0] ?? null) : null;
};

describe('docs/upgrading.md — the renamed routes are the routes of the code', () => {
  it('the route reader finds the admin API', () => {
    assert.ok(ROUTES.size > 300, `only ${String(ROUTES.size)} routes found; the reader no longer follows the mounts`);
    assert.ok(ROUTES.has(`GET ${NEW_PREFIX}/agents`));
  });

  it('every "Now" route exists and no "Before" route does', () => {
    const pairs = renamedPairs();
    assert.ok(pairs.length >= 30, 'the table of renamed routes is gone or was reformatted');
    const missing = pairs.filter(([, now]) => !ROUTES.has(now)).map(([, now]) => now);
    assert.deepEqual(missing, [], 'documented as the new path, but the code defines no such route');
    const stillThere = pairs.filter(([before]) => ROUTES.has(before)).map(([before]) => before);
    assert.deepEqual(stillThere, [], 'documented as renamed, but the code still serves the old path');
  });

  it('every "prefix only" segment has routes under the new prefix and none under the old', () => {
    const segments = prefixOnlySegments();
    assert.ok(segments.length >= 20, 'the list of moved segments is gone or was reformatted');
    const newSegments = new Set([...ROUTES].map((r) => firstSegment(r, NEW_PREFIX)));
    assert.deepEqual(
      segments.filter((s) => !newSegments.has(s)),
      [],
      'listed as moved, but no route under /api/v1/admin/<segment>',
    );
    // The bearer-token surface was never part of the move.
    assert.ok(!segments.includes('run-trace') && !segments.includes('security'));
  });

  it('no admin segment is missing from the list', () => {
    const documented = new Set(prefixOnlySegments());
    for (const [, now] of renamedPairs()) {
      const segment = firstSegment(now, NEW_PREFIX);
      if (segment) documented.add(segment);
    }
    const undocumented = [...new Set([...ROUTES].map((r) => firstSegment(r, NEW_PREFIX)))]
      .filter((s): s is string => s !== null && !s.startsWith(':'))
      // The callback is defined in the builder's file but registered on a router of its
      // own that is mounted under the old prefix (next test); the reader follows the file.
      .filter((s) => s !== 'mcp-oauth')
      .filter((s) => !documented.has(s) && !ALREADY_ADMIN.has(s))
      .sort();
    assert.deepEqual(
      undocumented,
      [],
      'routes under /api/v1/admin/<segment> that the upgrade notes do not list as moved; if the segment is new or was always under /api/v1/admin, add it to ALREADY_ADMIN',
    );
  });

  it('only the MCP OAuth callback is still served under the old prefix', () => {
    const old = [...ROUTES].filter((r) => r.includes(`${OLD_PREFIX}/`) || r.endsWith(OLD_PREFIX));
    assert.deepEqual(old, [], 'a route is defined under the old prefix');
    const index = readFileSync(resolve(HERE, '..', 'src', 'index.ts'), 'utf8');
    assert.match(index, /app\.use\('\/api\/v1\/operator', mcpOAuthCallbackRouter\)/);
    const builder = readFileSync(resolve(HERE, '..', 'src', 'routes', 'agentBuilder.ts'), 'utf8');
    assert.match(builder, /\(options\.mcpOAuthCallbackRouter \?\? router\)\.get\('\/mcp-oauth\/callback'/);
    assert.ok(DOC.includes(`**The MCP OAuth callback stays** \`${OLD_PREFIX}/mcp-oauth/callback\``));
  });

  it('the bearer-token surface is documented as unchanged and is unchanged', () => {
    const bearer = readFileSync(resolve(HERE, '..', 'src', 'routes', 'admin.ts'), 'utf8');
    assert.match(bearer, /router\.get\('\/run-trace'/);
    assert.match(bearer, /router\.get\('\/security\/screening'/);
    assert.match(DOC, /bearer-token endpoints under `\/api\/admin`\*\* \(`run-trace`, `security\/screening`/);
    assert.ok(![...ROUTES].some((r) => r.includes(`${NEW_PREFIX}/run-trace`) || r.includes(`${NEW_PREFIX}/security`)));
  });
});
