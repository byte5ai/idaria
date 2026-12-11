/**
 * Vocabulary guard: the person who runs an instance is the administrator, and
 * `admin` in code.
 *
 * The former word is gone from `middleware/src`, `middleware/packages` and
 * `middleware/test`: from identifiers, file names, routes, fields, codes,
 * strings, comments and model-facing text. This test fails when it comes back.
 *
 * What may still spell it is listed below, each with its reason, in two lists:
 *
 *   - FROZEN: names that stay byte-identical because they are registered or
 *     stored outside the kernel's reach. They are allowed wherever they stand,
 *     and only as exactly these strings (`adminFrozenNames.test.ts` pins their
 *     values).
 *   - ALLOW_LIST: files that carry the word for another reason — history that
 *     is never rewritten, the modules that refuse or move the retired names,
 *     and false friends (a query, shell, formula or index operator).
 *
 * An entry that no longer matches anything fails too, so neither list can
 * outlive its reasons. The patterns are assembled from parts so that this
 * file does not match itself.
 */

import { strict as assert } from 'node:assert';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const MIDDLEWARE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCANNED_ROOTS = ['src', 'packages', 'test'] as const;

const WORD = ['oper', 'ator'].join('');
/** Any spelling of the former word, any case, also inside a longer name. */
const FORMER_WORD = new RegExp(WORD, 'i');

/** Build output and dependencies: not sources, and stale after a rename. */
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', '.turbo', 'coverage']);
const SKIPPED_FILE = /\.tsbuildinfo$/;
const TEXT_FILE = /\.(ts|tsx|mts|cts|js|mjs|cjs|json|ya?ml|md|sql|sh|txt|snap|html|css)$/;

interface FrozenName {
  /** Matches the frozen string, and nothing longer. */
  readonly pattern: RegExp;
  readonly reason: string;
}

const FROZEN: readonly FrozenName[] = [
  {
    // Plain, and with the slashes escaped as in a regular expression.
    pattern: new RegExp(`v1\\\\?/${WORD}\\\\?/mcp-oauth\\\\?/callback`, 'g'),
    reason:
      'the MCP OAuth callback path: the redirect URI registered at third-party authorization servers and in deployments (ADR 0175)',
  },
  {
    pattern: new RegExp(`\\b${WORD}ClearedFields\\b`, 'g'),
    reason: 'a key of the privacy receipt, which is hash-chained and signed (migration 0041): stored rows are never rewritten',
  },
  {
    pattern: new RegExp(`\\b${WORD}_setting\\b`, 'g'),
    reason: 'the bypass reason in the privacy receipt, for the same reason as the key above',
  },
  {
    // The root alone, closed by its quote or followed by the router it carries:
    // `'/api/v1/<word>'`, and the line of the memory-surface inventory that names the mount.
    pattern: new RegExp(`\\\\?/api\\\\?/v1\\\\?/${WORD}(?=['"\`]| mcpOAuthCallbackRouter)`, 'g'),
    reason:
      'the root the frozen callback path starts with: the kernel mounts the callback router on it and keeps it reserved, so no plugin can claim the path',
  },
  {
    // The literal in quotes right after the fallback operator, as comments quote the removed tail.
    pattern: new RegExp(`(?:\\|\\||\\?\\?) '${WORD}'|\\\`'${WORD}'\\\``, 'g'),
    reason:
      "comments that quote SERVICE_USER_KEY, the key of the instance's shared MCP token (frozen, see src/services/mcpSignInMode.ts)",
  },
  {
    pattern: new RegExp(`\\b0140_${WORD}_direct_sends\\b`, 'g'),
    reason: 'the file name of an applied migration; applied files are never renamed',
  },
];

interface AllowedPath {
  /** Matched against the path relative to `middleware/`, with forward slashes. */
  readonly pattern: RegExp;
  readonly reason: string;
}

const ALLOW_LIST: readonly AllowedPath[] = [
  // ── history ───────────────────────────────────────────────────────────────
  {
    pattern: /(^|\/)CHANGELOG\.md$/,
    reason: 'release history of a package; published entries are never rewritten',
  },
  {
    // Up to the last file of this wave (core 0162): a later migration that spells the old word is found.
    pattern: /\/migrations\/(?:00\d\d|01[0-5]\d|016[0-2])_[a-z0-9_]+\.sql$/,
    reason: 'applied migrations are never edited; core 0160 names the old objects and values it moves',
  },
  {
    pattern: /^test\/rebrand\//,
    reason: 'tests of the one-time instance migration of the rebrand, whose report keeps its field names',
  },
  // ── the cut itself: code and tests that name a retired spelling to refuse or move it ──
  {
    pattern: /^src\/retiredAdminEnv\.ts$/,
    reason: 'the one module that spells the retired environment variable, to refuse boot by name',
  },
  {
    pattern: /^src\/plugins\/retiredAdminManifestNames\.ts$/,
    reason: 'the one module that spells the retired manifest audience and service ids, to refuse them by name',
  },
  {
    pattern: /^src\/plugins\/retiredAdminRegistryNames\.ts$/,
    reason: 'the one module that spells the names installed.json stored, to move them before bootstrap',
  },
  {
    pattern: /^src\/routes\/uiPrefsRetiredPath\.ts$/,
    reason: 'the one module that spells the former file name of the UI preferences, to move the files',
  },
  {
    pattern: /^packages\/harness-agent-runtime\/src\/chatSessionAvatarPath\.ts$/,
    reason: 'the one module that spells the former avatar route, to move it in stored web chats',
  },
  {
    pattern: /^test\/(adminRetiredNames|retiredManifestNames|adminRegistryNamesRewrite|uiPrefsRetiredPath|chatSessionAvatarPath)\.test\.ts$/,
    reason: 'feed the retired names in to prove they are refused or moved',
  },
  {
    pattern: /^test\/adminRenameMigration\.pg\.test\.ts$/,
    reason: 'seeds the old-shaped rows that migration 0160 moves',
  },
  {
    pattern: /^src\/platform\/kernelSqlRelations\.ts$/,
    reason: 'the old relation name stays protected from plugin SQL while migration 0140 still creates it',
  },
  // ── frozen: the shared MCP token key and the root of the callback path ────
  {
    pattern: /^src\/services\/mcpSignInMode\.ts$/,
    reason:
      "SERVICE_USER_KEY: the key of the instance's shared MCP token in mcp_oauth_tokens; a per-user key is an opaque identity-provider subject, so no other literal is provably free",
  },
  {
    pattern: /^test\/(mcpOAuth|mcpOAuthDisconnect|mcpOAuthTokenState|mcpAuthDiscoveryUnavailable|mcpServerEndpointGuardRoute|agentRuntime\/mcpUserKeyProducer)\.test\.ts$/,
    reason: 'tests that store and resolve tokens under that key',
  },
  {
    pattern: /^test\/(mcpSourceSchema|mcpSignInModeBackfillMigration)\.pg\.test\.ts$/,
    reason: 'pg tests of the token table and of migration 0031, which matches that key',
  },
  {
    pattern: /^test\/adminFrozenNames\.test\.ts$/,
    reason: 'pins every frozen name',
  },
  // ── false friends ─────────────────────────────────────────────────────────
  {
    pattern: /^packages\/harness-plugin-fast-lane\/src\/(literalStripping|refreshRecipes)\.ts$/,
    reason: 'query and domain operators (Odoo domains, FetchXML dates)',
  },
  {
    pattern: /^packages\/harness-channel-sdk\/src\/commandPolicy\.ts$/,
    reason: 'the shell redirection operator',
  },
  {
    pattern: /^packages\/harness-knowledge-graph-neon\/src\/vectorColumnCatalog\.ts$/,
    reason: 'the operator class of a Postgres index',
  },
  {
    pattern: /^packages\/harness-plugin-office\/src\/(formulaPolicy|formulaFunctions)\.ts$/,
    reason: 'spreadsheet formula operators',
  },
  {
    pattern: /^packages\/harness-plugin-privacy-shield\/src\/roleNouns\.ts$/,
    reason: "a word in users' text that the privacy shield treats as a role noun",
  },
  {
    pattern: /^test\/agentTeamsIdentityStore\.pg\.test\.ts$/,
    reason: 'quotes a Postgres error message about a missing comparison operator',
  },
  {
    pattern: /^test\/(memoryAccess\/surfaceInventory|routeErrorTextScan)\.ts$/,
    reason: "the TypeScript compiler API's name for the token of a binary expression",
  },
  {
    pattern: /^test\/adminVocabularyGuard\.test\.ts$/,
    reason: 'this guard: the examples of the last test',
  },
];

function* walk(directory: string): Generator<string> {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) yield* walk(path.join(directory, entry.name));
    } else if (entry.isFile() && !SKIPPED_FILE.test(entry.name)) {
      yield path.join(directory, entry.name);
    }
  }
}

/** The line without the frozen names; records which of them it carried. */
function withoutFrozen(line: string, frozenUsed: Set<FrozenName>): string {
  let rest = line;
  for (const frozen of FROZEN) {
    const next = rest.replace(frozen.pattern, '');
    if (next !== rest) frozenUsed.add(frozen);
    rest = next;
  }
  return rest;
}

interface Hit {
  readonly file: string;
  readonly where: string;
}

function scan(): { hits: Hit[]; allowedUsed: Set<AllowedPath>; frozenUsed: Set<FrozenName> } {
  const hits: Hit[] = [];
  const allowedUsed = new Set<AllowedPath>();
  const frozenUsed = new Set<FrozenName>();
  for (const root of SCANNED_ROOTS) {
    for (const absolute of walk(path.join(MIDDLEWARE_ROOT, root))) {
      const file = path.relative(MIDDLEWARE_ROOT, absolute).split(path.sep).join('/');
      const found: string[] = [];
      if (FORMER_WORD.test(withoutFrozen(file, frozenUsed))) found.push('file name');
      if (TEXT_FILE.test(file)) {
        const lines = readFileSync(absolute, 'utf8').split('\n');
        for (const [index, line] of lines.entries()) {
          if (!FORMER_WORD.test(line)) continue;
          if (FORMER_WORD.test(withoutFrozen(line, frozenUsed))) found.push(`line ${String(index + 1)}: ${line.trim().slice(0, 140)}`);
        }
      }
      if (found.length === 0) continue;
      const allowed = ALLOW_LIST.find((entry) => entry.pattern.test(file));
      if (allowed) allowedUsed.add(allowed);
      else for (const where of found.slice(0, 5)) hits.push({ file, where });
    }
  }
  return { hits, allowedUsed, frozenUsed };
}

describe('the former word for the administrator stays out of the code', () => {
  const { hits, allowedUsed, frozenUsed } = scan();

  it('no file outside the allow-list spells it, apart from the frozen names', () => {
    assert.deepEqual(
      hits.map((hit) => `${hit.file} — ${hit.where}`),
      [],
      'Say "admin" in identifiers, routes, fields and codes and "administrator" in prose. ' +
        'If the match is history, a frozen name or another meaning of the word, add it to FROZEN or ALLOW_LIST with its reason.',
    );
  });

  it('every allow-list entry still has a file that needs it', () => {
    const unused = ALLOW_LIST.filter((entry) => !allowedUsed.has(entry)).map((entry) => `${String(entry.pattern)} (${entry.reason})`);
    assert.deepEqual(unused, [], 'remove the allow-list entries nothing needs any more');
  });

  it('every frozen name is still in use', () => {
    const unused = FROZEN.filter((entry) => !frozenUsed.has(entry)).map((entry) => `${String(entry.pattern)} (${entry.reason})`);
    assert.deepEqual(unused, [], 'a frozen name nothing spells any more is no exception any more: remove it');
  });

  it('the pattern catches every spelling the code used, and a frozen name excuses only itself', () => {
    const none = new Set<FrozenName>();
    for (const spelling of [
      WORD,
      `${WORD}s`,
      `create${WORD[0]!.toUpperCase()}${WORD.slice(1)}AgentsRouter`,
      `${WORD.toUpperCase()}_TOOLS_DAILY_MODEL_CALLS`,
      `${WORD}_override`,
      `${WORD}-agents`,
      `/api/v1/${WORD}/agents`,
      `ctx.${WORD}Auth`,
      `${WORD}DirectSend@1`,
      `x-idaria-${WORD}-job`,
    ]) {
      assert.ok(FORMER_WORD.test(withoutFrozen(`x ${spelling} y`, none)), spelling);
    }
    for (const frozen of [
      `/api/v1/${WORD}/mcp-oauth/callback`,
      `/^\\/api\\/v1\\/${WORD}\\/mcp-oauth\\/callback(?:\\/|$|\\?)/`,
      `receipt.${WORD}ClearedFields`,
      `reason: '${WORD}_setting'`,
      `'0140_${WORD}_direct_sends.sql'`,
    ]) {
      assert.ok(!FORMER_WORD.test(withoutFrozen(frozen, none)), frozen);
    }
    // A longer name around a frozen one is not excused.
    for (const near of [
      `/api/v1/${WORD}/mcp-oauth-clients`,
      `/api/v1/${WORD}/mcp-oauth/callback-router/${WORD}`,
      `${WORD}ClearedFieldsMap`,
      `is_${WORD}_setting`,
      `${WORD}_settings`,
    ]) {
      assert.ok(FORMER_WORD.test(withoutFrozen(near, none)), near);
    }
    for (const fine of ['administrator', 'adminSession', '/api/v1/admin/agents', 'cooperation', 'operation', 'operate']) {
      assert.ok(!FORMER_WORD.test(fine), fine);
    }
  });
});
