import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { parseSignInMode, resolveMcpUserKey, SERVICE_USER_KEY } from '../src/services/mcpSignInMode.js';
import { MIDDLEWARE, vocabularyGuardTests } from './_helpers/identifierVocabularyGuard.js';

// Whose identity a call to an MCP server acts as is the server's `sign-in
// mode` in code (glossary of 2026-12-08: "sign-in as the user"). Before, it
// was the server's "delegation": `mcp_servers.delegation`, `McpDelegation`,
// `setMcpServerDelegation`, `PUT /mcp-servers/:id/delegation`,
// `recommended_delegation`, `delegation_confirmation_required`. The cut was
// hard, so this guard fails when one of those names comes back.
//
// Frozen, and pinned at the end of this file: the two values `per_user` and
// `service`. They are stored in every `mcp_servers` row and decide whose token
// a call carries; a rename only moves the column name.
//
// "Delegation" has other meanings that stay: Microsoft's delegated
// permissions and the administrator's delegated sign-in for Teams
// (`TeamsDelegatedSignInService`, `delegated_sign_in_required`), the rejected
// idea of agents delegating to agents (ADR 0018), the agent runtime handing a
// question to a helper, a Conductor group's `delegate_id`. The guard therefore
// forbids the MCP names, not the word.

const RULES = [
  { name: 'type, module or store method', pattern: /[mM]cpDelegation|McpServerDelegation/ },
  { name: 'field read', pattern: /\.delegation\b/ },
  { name: 'field or key', pattern: /\bdelegation['"]?\??\s*:|\{\s*delegation\s*[,}]/ },
  { name: 'catalog key or field', pattern: /recommended_?[dD]elegation/ },
  { name: 'error code or audit action', pattern: /delegation_(?:confirmation|identity|change)|invalid_delegation/ },
  { name: 'helper', pattern: /delegationBlocked|DelegationTarget|delegationScope|\b(?:parse|server|record|put|set)Delegation/ },
  { name: 'route or constraint', pattern: /\/delegation\b|mcp_servers_delegation/ },
  { name: 'column', pattern: /SET delegation\b|\bdelegation = '(?:per_user|service)'|\bdelegation IN \(|COLUMN delegation\b/ },
  { name: 'wording', pattern: /per-user delegation|per_user delegation|service delegation|service-delegated|delegation mode/i },
];

describe('an MCP server\'s delegation is spelled sign-in mode', () => {
  vocabularyGuardTests({
    self: 'test/signInModeVocabularyGuard.test.ts',
    rules: RULES,
    hint: 'say signInMode / sign_in_mode (the values per_user and service stay), or add a false friend to the allow-list with its reason',
    allowed: {
      // History: applied migration files are never edited; 0031 added the
      // column and 0158 names it to rename it.
      'migrations/0031_mcp_oauth_iss_delegation.sql': 'the applied file that added the column',
      'migrations/0158_bot_sign_in_mode_acknowledgement.sql': 'names the old column and constraint to rename them',
      // The cut itself: tests that name the retired spelling to refuse or migrate it.
      'test/mcpSignInModeBackfillMigration.pg.test.ts': 'runs migration 0031 as shipped and gates both names of the column',
      'test/botSignInModeAcknowledgementMigration.pg.test.ts': 'seeds old-shaped servers for migration 0158',
      'test/mcpCuratedCatalog.test.ts': 'feeds a catalog with the retired key in to prove it is refused by name',
      'test/mcpGrantsRoute.test.ts': 'sends the retired body field to prove it is refused by name',
      'test/mcpAuthDiscoveryUnavailable.test.ts': 'sends the retired body field to prove it is refused by name',
    },
    old: [
      "export type McpDelegation = 'per_user' | 'service';",
      "if (server.delegation !== 'service') return;",
      "const SERVER = { id: 'srv-1', delegation: 'per_user' };",
      'delegation?: McpDelegation;',
      'await graph.setMcpServerDelegation(id, delegation);',
      "const mode = catalog['recommended_delegation'];",
      'recommendedDelegation: e.recommendedDelegation,',
      "res.status(409).json({ error: 'delegation_confirmation_required' });",
      "res.status(400).json({ error: 'invalid_delegation' });",
      "await audit(req, id, 'mcp_server.delegation_change', before, after);",
      "router.put('/mcp-servers/:id/delegation', handler);",
      "'UPDATE mcp_servers SET delegation = $2 WHERE id = $1'",
      'return signInBlocked ?? delegationBlockedMessage(server.name);',
      '`The MCP server "${name}" is set to per-user delegation`',
      '// only service-delegated servers are callable',
    ],
    friends: [
      'const tokens: DelegatedTokenSet = await store.refreshDelegatedToken(tenant);',
      "res.status(409).json({ error: 'delegated_sign_in_required' });",
      '// Spec 2042 §5.4 — consultation instead of delegation.',
      "description: 'Agent runtime, der Delegation, Eskalation und Teamstruktur steuert.',",
      'delegation.toolInnerCalls += 1;',
      '// a helper answers one delegated question',
      'delegate_id TEXT NOT NULL,',
      "const SERVER = { id: 'srv-1', signInMode: 'per_user' };",
      "'UPDATE mcp_servers SET sign_in_mode = $2 WHERE id = $1'",
      '// it delegates OAuth to the issuer',
    ],
  });

  it('frozen: the two stored values are still per_user and service', () => {
    assert.equal(parseSignInMode('per_user'), 'per_user');
    assert.equal(parseSignInMode('service'), 'service');
    for (const renamed of ['as_user', 'shared', 'true', '']) assert.equal(parseSignInMode(renamed), null, renamed);
    // And they still decide the key: the caller or nobody, or the one shared key.
    assert.equal(resolveMcpUserKey({ signInMode: 'per_user' }, 'ada@example.com'), 'ada@example.com');
    assert.equal(resolveMcpUserKey({ signInMode: 'per_user' }, null), null);
    assert.equal(resolveMcpUserKey({ signInMode: 'service' }, 'ada@example.com'), SERVICE_USER_KEY);
  });

  it('frozen: Microsoft\'s delegated sign-in keeps its word', () => {
    const teams = readFileSync(join(MIDDLEWARE, 'src/services/teamsDelegatedSignInService.ts'), 'utf8');
    assert.match(teams, /delegated_sign_in_required|DelegatedSignIn/);
  });
});
