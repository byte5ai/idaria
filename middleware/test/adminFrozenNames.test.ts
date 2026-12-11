/**
 * The administrator is `admin` in code — the names that did NOT follow, each
 * with its reason, pinned to the exact string.
 *
 * The cut is hard everywhere else. These stay byte-identical because they are
 * registered or stored where the kernel cannot rewrite them:
 *
 *   1. the MCP OAuth callback path, a redirect URI registered at third-party
 *      authorization servers and in deployments' own configuration (ADR 0175);
 *   2. the keys of the privacy receipt, which is hash-chained and signed
 *      (migrations 0039, 0041): stored rows are never rewritten and the reader
 *      keeps understanding them;
 *   3. the key of the instance's shared MCP token (`mcp_oauth_tokens.user_key`);
 *   4. the old name of the send log in the list of relations plugin SQL may
 *      never touch, while the applied migration 0140 still creates it.
 *
 * And one name that was `admin` before and is a different surface: the
 * bearer-token endpoints under `/api/admin` stay apart from the session routes
 * under `/api/v1/admin`.
 *
 * A change to one of these is a decision with consequences outside this
 * repository, never a tidy-up: this test is where it becomes visible.
 */

import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import type { AdminClearedFieldEntry, BypassedToolEntry, PrivacyReceipt } from '@idaria/plugin-api';

import { publicPaths, STATIC_PUBLIC_PATHS } from '../src/auth/publicPaths.js';
import { KERNEL_SQL_RELATIONS } from '../src/platform/kernelSqlRelations.js';
import { validateDeclaredPublicPath } from '../src/platform/publicPathGrants.js';
import { ADMIN_TOKEN_PATH } from '../src/routes/adminTokenMount.js';
import { SERVICE_USER_KEY } from '../src/services/mcpSignInMode.js';

const MIDDLEWARE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file: string): string => readFileSync(path.join(MIDDLEWARE_ROOT, file), 'utf8');

const CALLBACK = '/api/v1/operator/mcp-oauth/callback';

describe('frozen name: the MCP OAuth callback path', () => {
  it('is a public path under its former prefix, and the renamed prefix has no such path', () => {
    for (const list of [STATIC_PUBLIC_PATHS, publicPaths()]) {
      assert.ok(list.some((p) => p.test(CALLBACK)), CALLBACK);
      assert.ok(list.some((p) => p.test(`${CALLBACK}?code=abc&state=xyz`)));
      assert.ok(!list.some((p) => p.test('/api/v1/admin/mcp-oauth/callback')), 'no second callback path');
    }
  });

  it('the kernel mounts the callback router on that prefix and derives the default redirect URI from it', () => {
    const index = read('src/index.ts');
    assert.match(index, /app\.use\('\/api\/v1\/operator', mcpOAuthCallbackRouter\);/);
    assert.match(index, /app\.use\('\/api\/v1\/operator\/mcp-oauth\/callback', createOptionalSession\(sessionDeps\)\);/);
    assert.match(index, /`\$\{flowPublicBaseUrl\}\/api\/v1\/operator\/mcp-oauth\/callback`/);
    assert.match(read('src/routes/agentBuilder.ts'), /\(options\.mcpOAuthCallbackRouter \?\? router\)\.get\('\/mcp-oauth\/callback'/);
  });

  it('no plugin can claim a public path under the root the callback lives on', () => {
    const ctx = { corePublicPaths: publicPaths(), ownRoutePrefixes: ['/api/v1/operator/mcp-oauth'] };
    for (const claim of [CALLBACK, '/api/v1/operator/mcp-oauth', '/api/v1/admin/agents']) {
      const result = validateDeclaredPublicPath(claim, ctx);
      assert.equal(result.ok, false, claim);
    }
  });
});

describe('frozen name: the keys of the signed privacy receipt', () => {
  it('the receipt lists fields an administrator cleared under its stored key', () => {
    const entry: AdminClearedFieldEntry = { toolName: 'odoo_read', field: 'x_note' } as AdminClearedFieldEntry;
    // Compiles only while the key keeps its name (checked by `npm run typecheck:test`).
    const receipt: Pick<PrivacyReceipt, 'operatorClearedFields'> = { operatorClearedFields: [entry] };
    assert.deepEqual(Object.keys(receipt), ['operatorClearedFields']);
    assert.match(read('packages/plugin-api/src/privacyReceipt.ts'), /readonly operatorClearedFields\?: readonly AdminClearedFieldEntry\[\];/);
  });

  it('a bypass states its reason with the stored value', () => {
    const bypass: BypassedToolEntry = { toolName: 'lookup', pluginId: '@acme/x', reason: 'operator_setting', bytes: 9 };
    assert.equal(bypass.reason, 'operator_setting');
    const source = read('packages/plugin-api/src/privacyReceipt.ts');
    assert.equal(source.match(/readonly reason: 'operator_setting';/g)?.length, 2, 'both receipt entries that carry the reason');
  });

  it('the privacy shield writes the key it always wrote', () => {
    assert.match(
      read('packages/harness-plugin-privacy-shield/src/service.ts'),
      /\{ operatorClearedFields: clearedByRule \}/,
    );
  });
});

describe('frozen name: the key of the shared MCP token', () => {
  it('is the literal the token table has stored since migration 0015', () => {
    assert.equal(SERVICE_USER_KEY, 'operator');
    // 0031 grandfathers servers by exactly this key.
    assert.match(read('migrations/0031_mcp_oauth_iss_delegation.sql'), /t\.user_key = 'operator'/);
  });
});

describe('frozen name: the former send log table stays out of reach of plugin SQL', () => {
  it('both the old and the new relation name are protected', () => {
    assert.ok(KERNEL_SQL_RELATIONS.has('operator_direct_sends'));
    assert.ok(KERNEL_SQL_RELATIONS.has('admin_direct_sends'));
  });
});

describe('the bearer-token surface stays apart from the session routes', () => {
  it('lives under /api/admin, outside /api/v1/admin', () => {
    assert.equal(ADMIN_TOKEN_PATH, '/api/admin');
    assert.ok(!ADMIN_TOKEN_PATH.startsWith('/api/v1/'));
    assert.ok(!'/api/v1/admin/agents'.startsWith(`${ADMIN_TOKEN_PATH}/`), 'no session route falls under the token mount');
    const index = read('src/index.ts');
    assert.match(index, /import \{ ADMIN_TOKEN_PATH, mountAdminTokenSurface \} from '\.\/routes\/adminTokenMount\.js';/);
    assert.doesNotMatch(index, /app\.use\(\s*'\/api\/admin['/]/, 'nothing else is mounted on the token path');
  });
});
