import { strict as assert } from 'node:assert';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

// ADR 0463 — a named set of people is a `group` in code, its people are
// `members`. Before that the code said `role` and `holder` (ADR 0110, 0130).
// The cut was hard, so this guard fails when the old spelling comes back in
// `middleware/src`, `middleware/packages` or `middleware/test`.
//
// `role` has many other meanings that stay (a model message's role, a database
// role, an account's role, an agent's job, an archetype's role contract), and
// `holder` has too (the holder of an await, of a reservation, of a lock, a
// kernel-built holder). The guard therefore does not forbid the words. It
// forbids the identifiers, literals and stored names that only the
// people-group meaning ever had.

const HERE = dirname(fileURLToPath(import.meta.url));
const MIDDLEWARE = join(HERE, '..');
const ROOTS = ['src', 'packages', 'test'] as const;

const SCANNED = /\.(ts|tsx|mts|mjs|js|json|md|sql)$/;
const SKIPPED_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage', '.turbo']);

interface Rule {
  readonly name: string;
  readonly pattern: RegExp;
}

const RULES: readonly Rule[] = [
  { name: 'channel-sdk type or method', pattern: /\bRole(?:Source|Holder|Lookup|Membership|GrantRow|DenialRow)|\bAggregateRoleLookup\b|\b(?:Aggregate)?HolderLookup/ },
  { name: 'group key', pattern: /\brole_?[kK]eys?\b/ },
  { name: 'group lookup method', pattern: /\b(?:rolesFor|resolveRoles|holdersFor|resolveHolders|resolveRoleHolders|rolesOf|hasRole)\b/ },
  { name: 'grant store method', pattern: /\b(?:roleGrants|roleDenials|grantToRole|denyToRole|revokeFromRole|liftRoleDenial|listRoleGrants|listRoleDenials)\b/ },
  { name: 'Conductor store', pattern: /\bConductorRole|\b(?:createRole|deleteRole|listRoles|listRoleKeys|roleStore|roleMembership|roleHolder\w*|addHolder|removeHolder)\b/ },
  { name: 'router handle', pattern: /\b(?:PrincipalRoles|installedPrincipalRoles|setPrincipalRoles|setRoleMembership|principalRoles|audienceRoleSources|roleSubjectOf|ownerRoleSubject)\b/ },
  { name: 'kernel symbol', pattern: /\b(?:lockPublishedRoles|PublishRoleUnavailableError|roleChangeAuditEntry|auditRoleChange|targetedRoleResolver|ROLE_MEMBERSHIP_REFRESH_MS|LOCAL_ROLE_HOLDER_SOURCE_ID)\b/ },
  { name: 'member id', pattern: /\bholder_id\b|\bholderId\b/ },
  { name: 'stored name', pattern: /\b(?:conductor_roles?_?\w*|audience_role_\w+|approver_role_key)\b/ },
  { name: 'error or diagnostic code', pattern: /\b(?:no_role_holder|unknown_role(?:_ref)?|role_resolution_\w+|role_has_no_holders)\b|conductor\.roles?_\w+/ },
  { name: 'audit target', pattern: /conductor-role:/ },
  { name: 'slot placeholder', pattern: /slot:role:/ },
  { name: 'principal wire form', pattern: /['"`]role:[A-Za-z0-9<${]/ },
  { name: 'principal kind', pattern: /(?:\bkind|principalKind|principal_kind|_kind)['"]?\s*(?:[:=]=*|!==?)\s*['"]role['"]|\(\s*['"]role['"]\s*,/ },
  { name: 'route segment', pattern: /['"`/]roles\/(?::key|deny)|\/conductors\/roles|audience-grants\/roles|['"`]\/roles['"`]/ },
];

/**
 * Files that may carry an old name, each with the reason. A path ending in
 * `/` allows the directory.
 */
const ALLOWED: Readonly<Record<string, string>> = {
  // History: applied migration files are never edited; 0154 and Conductor 0023
  // name the old objects to rename them.
  'migrations/': 'core migration series (applied files and the rename 0154)',
  'src/conductor/migrations/': 'Conductor migration series (applied files and the rename 0023)',
  // The cut itself: code and tests that name the retired spelling to refuse or migrate it.
  'packages/conductor-core/src/retiredNames.ts': 'refuses the retired spelling by name',
  'packages/conductor-core/test/retiredNames.test.ts': 'tests that refusal',
  'test/groupRenameMigrations.pg.test.ts': 'seeds role-shaped rows for the rename migrations',
  'test/groupVocabularyGuard.test.ts': 'this guard',
  'test/principal.test.ts': '`role:eng` as a prefix that no longer parses',
  'test/moduleOwnTurnStores.test.ts': 'the global key of the time before ADR 0442',
  'src/platform/kernelSqlRelations.ts': 'the old relation names stay protected from plugins',
  'packages/plugin-api/CHANGELOG.md': 'the 2.0.0 entry names what a plugin author has to replace',
  // False friends: a database role is a `kind: \'role\'` object of a plugin's database.
  'src/platform/pluginDataService.ts': 'database role',
  'test/pluginDataMemory.test.ts': 'database role',
  // False friend: the privacy shield's "role nouns" (Geschäftsführer, Kollegin).
  'packages/harness-plugin-privacy-shield/': '`hasRole` of role nouns',
};

function isAllowed(path: string): boolean {
  return Object.keys(ALLOWED).some((entry) => (entry.endsWith('/') ? path.startsWith(entry) : path === entry));
}

function walk(dir: string, out: string[]): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) walk(join(dir, entry.name), out);
    } else if (SCANNED.test(entry.name)) {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

function scannedFiles(): string[] {
  return ROOTS.flatMap((root) => walk(join(MIDDLEWARE, root), []))
    .map((abs) => relative(MIDDLEWARE, abs).split(sep).join('/'))
    .concat(walk(join(MIDDLEWARE, 'migrations'), []).map((abs) => relative(MIDDLEWARE, abs).split(sep).join('/')));
}

function findings(path: string, text: string): string[] {
  const hits: string[] = [];
  text.split('\n').forEach((line, index) => {
    for (const rule of RULES) {
      const match = rule.pattern.exec(line);
      if (match) hits.push(`${path}:${String(index + 1)} ${rule.name}: ${match[0]}`);
    }
  });
  return hits;
}

describe('ADR 0463 — the people-group meaning of role is spelled group', () => {
  it('no old identifier, literal or stored name is left outside the allow-list', () => {
    const hits = scannedFiles()
      .filter((path) => !isAllowed(path))
      .flatMap((path) => findings(path, readFileSync(join(MIDDLEWARE, path), 'utf8')));
    assert.deepEqual(hits, [], 'say group / member (ADR 0463), or add a false friend to ALLOWED with its reason');
  });

  it('every allow-list entry still exists and still needs its place', () => {
    const files = scannedFiles();
    for (const entry of Object.keys(ALLOWED)) {
      const covered = files.filter((path) => (entry.endsWith('/') ? path.startsWith(entry) : path === entry));
      assert.ok(covered.length > 0, `${entry}: nothing to allow, remove the entry`);
      if (entry === 'test/groupVocabularyGuard.test.ts') continue;
      const used = covered.some((path) => findings(path, readFileSync(join(MIDDLEWARE, path), 'utf8')).length > 0);
      assert.ok(used, `${entry}: no old name inside, remove the entry`);
    }
  });

  it('the rules catch the old spelling and leave the false friends alone', () => {
    const old = [
      "import type { RoleSourceRegistry, RoleHolderSource } from '@idaria/channel-sdk';",
      "const p = { kind: 'role', roleKey: 'hr' };",
      "makePrincipal('role', 'finance')",
      "principals: ['role:vertrieb']",
      "router.post('/roles/:key/holders', handler);",
      "res.status(404).json({ code: 'conductor.role_not_found' });",
      "runError('no_role_holder', 'nobody')",
      '"principal": { "kind": "role", "ref": "slot:role:approver" }',
      'SELECT key FROM conductor_roles',
      'await store.grantToRole(key, capability)',
      'target: `conductor-role:${key}`',
      'if (snapshot.hasRole(principal, key)) return true;',
      "if (principal.kind !== 'role') return [];",
      "if (row.principal_kind != 'role') continue;",
    ];
    for (const line of old) assert.ok(findings('x.ts', line).length > 0, line);

    const friends = [
      "{ role: 'user', content: 'hi' }",
      "if (message.role === 'assistant') continue;",
      "if (message.role !== 'assistant') continue;",
      "const mine = { holderKind: 'agent_discussion', role: 'home' as const };",
      "SELECT rolname FROM pg_roles WHERE rolname = $1",
      'const role: UserRole = claims.role;',
      'roleContract: archetype.role_contract',
      'resolveRole(ModelRole.helper)',
      "if (err instanceof AwaitResponderNotHolderError) return 'not_a_holder';",
      'const holders = await resolveAwaitHolders(aw, resolveGroup);',
      "{ code: 'holder_unreachable', principalId }",
      "{ kind: 'group', groupKey: 'hr' }",
      "scopes: [{ id: 'hr.absences', via: 'role' }]",
    ];
    for (const line of friends) assert.deepEqual(findings('x.ts', line), [], line);
  });
});
