/**
 * Vocabulary guard: the check of an answer against excerpts before it goes out
 * is the fact check (`factCheck`, `fact-check`, `fact_check`, `FACT_CHECK_*`).
 *
 * The former word for it (an agent noun built on "verify") is gone from
 * `middleware/src`, `middleware/packages` and `middleware/test`: from
 * identifiers, file names, strings, comments and model-facing text. This test
 * fails when it comes back.
 *
 * The same noun still names other things, and those keep it:
 *
 *   - the PKCE code value of an OAuth flow (RFC 7636, a third party's field);
 *   - the SCRAM value a Postgres role stores;
 *   - the Teams SSO token check and the administrator session check;
 *   - the provider credential check;
 *   - the scanners of imported skills, MCP tools and plugin packages, and the
 *     version their verdicts are keyed by;
 *   - the checker of the receipt chain (server side and the offline script).
 *
 * So a line passes when nothing of the former word is left after the tokens of
 * those concepts and the frozen names are taken out. What remains must be on
 * the allow-list: a path, a reason, and for a shared file the pattern a line
 * has to match, so the answer check cannot come back in that file under the
 * cover of its neighbour. An entry that no longer matches anything fails too.
 *
 * Frozen names (kept on purpose, pinned at the end of this file):
 *
 *   - the receipt key that counts the fact check's model requests keeps its
 *     former name: receipts are hash-chained and signed, stored rows are never
 *     rewritten, and one key must read old and new rows alike.
 *
 * The patterns are assembled from parts so that this file does not match
 * itself.
 */

import { strict as assert } from 'node:assert';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const MIDDLEWARE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCANNED_ROOTS = ['src', 'packages', 'test'] as const;

const NOUN = ['verif', 'ier'].join('');
const CAP = NOUN[0]!.toUpperCase() + NOUN.slice(1);
const UPPER = NOUN.toUpperCase();
/** Any spelling of the former word, any case, inside any identifier. */
const FORMER_WORD = new RegExp(NOUN, 'i');

/** The receipt key: signed stored data, never renamed. */
const FROZEN_RECEIPT_KEY = `${NOUN}Egress`;

/**
 * Tokens of the other concepts that share the noun. Each is removed from a
 * line before the line is tested; none of them can name the answer check.
 */
const FALSE_FRIEND_TOKENS = new RegExp(
  [
    // The frozen receipt key, as a whole word only.
    `\\b${FROZEN_RECEIPT_KEY}\\b`,
    // PKCE (RFC 7636).
    `code_?${NOUN}`,
    `[cC]ode${CAP}`,
    `${UPPER}_BYTES`,
    `PKCE ${NOUN}s?`,
    // SCRAM.
    `scram${CAP}`,
    `${UPPER}_CHARACTERS`,
    `${NOUN}Matches`,
    // Teams SSO token check, administrator session check.
    `[tT]eamsSso${CAP}\\w*`,
    `Teams SSO ${NOUN}`,
    `admin-session ${NOUN}`,
    // Provider credential check.
    `[pP]roviderCredential${CAP}`,
    // Scanners of skills, MCP tools and plugin packages.
    `skillVerdictLlm${CAP}`,
    `\\w*Llm${CAP}`,
    `LLM ${NOUN}`,
    `llm_${NOUN}_unavailable`,
    `regexPattern${CAP}`,
    `structuralSchema${CAP}`,
    `shouldRun${CAP}`,
    `RECENT_${UPPER}_RUNS`,
    `SYNC_${UPPER}S`,
    `CURRENT_${UPPER}_VERSION`,
    `${NOUN}Version`,
    `${NOUN}_version`,
    `per-${NOUN}`,
    // Receipt chain checker.
    `runOffline${CAP}`,
    `offline[- ]${NOUN}`,
  ].join('|'),
  'g',
);

/** Build output and dependencies: not sources, and stale after a rename. */
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', '.turbo', 'coverage']);
const SKIPPED_FILE = /\.tsbuildinfo$/;
const TEXT_FILE = /\.(ts|tsx|mts|cts|js|mjs|cjs|json|ya?ml|md|sql|sh|txt|snap|html|css|py|jsonl)$/;

interface AllowedPath {
  /** Matched against the path relative to `middleware/`, with forward slashes. */
  readonly pattern: RegExp;
  readonly reason: string;
  /** Shared files: only lines that match this are allowed. */
  readonly line?: RegExp;
}

const ALLOW_LIST: readonly AllowedPath[] = [
  // ── History ────────────────────────────────────────────────────────────
  {
    pattern: /(^|\/)CHANGELOG\.md$/,
    reason: 'release history of a package; published entries are never rewritten',
  },
  {
    pattern: /\/migrations\/\d{4}_[a-z0-9_]+\.sql$/,
    reason:
      'applied migrations are never edited (knowledge-graph 0012, 0028, 0034 and the unread graph series); knowledge-graph 0043 and memory 0002 name the objects and keys they move',
  },
  {
    pattern: /^packages\/harness-fact-check\/src\/claimTypes\.ts$/,
    reason: 'link to the design plan, a history file that keeps its name',
    line: /docs\/plans\//,
  },
  // ── The rename machinery ───────────────────────────────────────────────
  {
    pattern: /^src\/plugins\/safetyPluginRename\.ts$/,
    reason: 'the one kernel module that spells the former plugin id and setup keys, to move stored state before plugins start',
  },
  {
    pattern: /^src\/retiredSafetyEnv\.ts$/,
    reason: 'the one module that spells the retired environment variables, to refuse boot by name',
  },
  {
    pattern: /^packages\/harness-fact-check\/src\/retiredConfigKeys\.ts$/,
    reason: 'the one module of the plugin that spells its retired setup keys, to refuse activation by name',
  },
  {
    pattern: /^src\/platform\/kernelSqlRelations\.ts$/,
    reason: 'the former table names stay protected from plugin SQL while knowledge-graph 0012 still creates them',
  },
  {
    pattern: /^test\/(retiredSafetyNames|safetyPluginRename)\.test\.ts$/,
    reason: 'feed the former names in to prove they are refused, and build the old-shaped state the boot step moves',
  },
  {
    pattern: /^test\/shieldFactCheckRenameMigration\.pg\.test\.ts$/,
    reason: 'builds the old-shaped tables, rows and documents the migrations move',
  },
  // ── False friends: files of another concept ────────────────────────────
  {
    pattern: /^(src|test)\/auth\/|^test\/platform\/teamsSsoRouteAuth\.test\.ts$/,
    reason: 'Teams SSO token check, OAuth client (PKCE) and session check',
  },
  {
    pattern: /^(src\/plugins|test)\/oauth\/|^src\/services\/mcpOAuth(Client|Service)\.ts$|^test\/(mcpOAuth|pkceSdk|mcpSourceSchema\.pg)\.test\.ts$|^packages\/plugin-api\/src\/pkce\.ts$|^packages\/llm-provider\/src\/oauthDeviceFlow\.ts$/,
    reason: 'PKCE code value of an OAuth flow (RFC 7636)',
  },
  {
    pattern: /^src\/services\/secretRedaction\.ts$|^src\/directory\/directoryConnectRoutes\.ts$|^test\/flowState\.test\.ts$/,
    reason: 'PKCE code value and the token check of a sign-in flow, in prose',
  },
  {
    pattern: /^src\/receipts\/|^test\/(provenance\w+|receiptChain\w+\.pg|receiptHashChain|turnReceipts)\.test\.ts$|^test\/_helpers\/receiptChainFixtures\.ts$|^test\/rebrand\/migrateInstance\.pg\.test\.ts$/,
    reason: 'the checker of the receipt chain (server side and offline script)',
  },
  {
    pattern: /^src\/services\/(skillGuard|skillVerdict|skillVerdictLlm\w+(\.fake)?|mcpToolGuard|pluginVerdict)\.ts$|^src\/routes\/agentBuilder\.ts$|^packages\/harness-agent-runtime\/src\/registry\/agentGraphStore\.ts$/,
    reason: 'scanners of imported skills, MCP tools and plugin packages',
  },
  {
    pattern: /^test\/(skillVerdict\w*|skillImportVerdictResponse|pluginVerdictStore\.pg|agentBuilderAdminJob|botSignInModeAcknowledgementMigration\.pg)\.test\.ts$|^test\/adversarial\/adversarialModel\.ts$/,
    reason: 'tests of the skill, MCP tool and plugin package scanners',
  },
  {
    pattern: /^packages\/harness-knowledge-graph-neon\/src\/scramOnlyClient\.ts$|^test\/scramOnlyClient\.test\.ts$/,
    reason: 'the SCRAM value a Postgres role stores',
  },
  {
    pattern: /^test\/builder\/githubAppAuth\.test\.ts$/,
    reason: 'a local variable holding a node:crypto signature check',
  },
  {
    pattern: /^test\/executionScopes\.pg\.test\.ts$/,
    reason: 'a local variable holding the grant verification service',
  },
  // ── False friends: single lines in shared files ────────────────────────
  {
    pattern: /^src\/index\.ts$/,
    reason: 'wiring of the Teams SSO token check',
    line: /Teams SSO|createTeamsSsoGate/,
  },
  {
    pattern: /^src\/platform\/pluginRouteRegistry\.ts$/,
    reason: 'the Teams SSO token check a plugin route can ask for',
    line: /composition root has a/,
  },
  {
    pattern: /^src\/routes\/runtime\.ts$/,
    reason: 'the connection and provider credential checks',
    line: /optional \w+ would ship|provider \w+ uses for a credential/,
  },
  {
    pattern: /^test\/adminProvidersRoute\.test\.ts$/,
    reason: 'the provider credential check, in a comment',
    line: /deliberately refuses to call that a working credential/,
  },
  {
    pattern: /^packages\/plugin-api\/api-snapshot\/plugin-api\.d\.ts\.snap$/,
    reason: 'the PKCE helper of the plugin API takes the code value as its parameter',
    line: /computeCodeChallenge\(/,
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

/** True when the former word is left after the other concepts' tokens are removed. */
const spellsFormerWord = (text: string): boolean => FORMER_WORD.test(text.replace(FALSE_FRIEND_TOKENS, ''));

interface Hit {
  readonly file: string;
  readonly where: string;
}

function scan(): { hits: Hit[]; allowedUsed: Set<AllowedPath> } {
  const hits: Hit[] = [];
  const allowedUsed = new Set<AllowedPath>();
  for (const root of SCANNED_ROOTS) {
    for (const absolute of walk(path.join(MIDDLEWARE_ROOT, root))) {
      const file = path.relative(MIDDLEWARE_ROOT, absolute).split(path.sep).join('/');
      const allowed = ALLOW_LIST.find((entry) => entry.pattern.test(file));
      const found: string[] = [];
      let needsAllowance = false;
      if (spellsFormerWord(file)) {
        needsAllowance = true;
        if (allowed === undefined || allowed.line !== undefined) found.push('file name');
      }
      if (TEXT_FILE.test(file)) {
        const lines = readFileSync(absolute, 'utf8').split('\n');
        for (const [index, line] of lines.entries()) {
          if (!spellsFormerWord(line)) continue;
          needsAllowance = true;
          if (allowed === undefined || (allowed.line !== undefined && !allowed.line.test(line))) {
            found.push(`line ${String(index + 1)}: ${line.trim().slice(0, 140)}`);
          }
        }
      }
      if (needsAllowance && allowed) allowedUsed.add(allowed);
      for (const where of found.slice(0, 5)) hits.push({ file, where });
    }
  }
  return { hits, allowedUsed };
}

describe('the former word for the fact check stays out of the code', () => {
  const { hits, allowedUsed } = scan();

  it('no file outside the allow-list spells the former word', () => {
    assert.deepEqual(
      hits.map((hit) => `${hit.file} — ${hit.where}`),
      [],
      'Say "fact check" (factCheck, fact-check, fact_check, FACT_CHECK_*), never a bare "fact". ' +
        'If the match names another concept, qualify it (a token in FALSE_FRIEND_TOKENS) or add the path to ALLOW_LIST with its reason.',
    );
  });

  it('every allow-list entry still has a file that needs it', () => {
    const unused = ALLOW_LIST.filter((entry) => !allowedUsed.has(entry)).map((entry) => `${String(entry.pattern)} (${entry.reason})`);
    assert.deepEqual(unused, [], 'remove the allow-list entries nothing needs any more');
  });

  it('the pattern catches every spelling the code used', () => {
    for (const spelling of [
      `${CAP}Service`,
      `${NOUN}Summary`,
      `on${CAP}Blocked`,
      `${UPPER}_ENABLED`,
      `${NOUN}_verdicts`,
      `${NOUN}-blocked`,
      `@idaria/${NOUN}`,
      `harness-${NOUN}`,
      `Antwort-${CAP}s`,
      `the ${NOUN} re-entry`,
      `'${NOUN}'`,
      // Longer names that only start like a frozen or foreign token are caught.
      `${FROZEN_RECEIPT_KEY}Stub`,
      `merge${CAP}Egress`,
    ]) {
      assert.ok(spellsFormerWord(`x ${spelling} y`), spelling);
    }
    // The other concepts' tokens, the frozen key, and the new words pass.
    for (const fine of [
      FROZEN_RECEIPT_KEY,
      `receipt.${FROZEN_RECEIPT_KEY}?.requests`,
      `code_${NOUN}`,
      `generateCode${CAP}()`,
      `createTeamsSso${CAP}`,
      `providerCredential${CAP}.ts`,
      `CURRENT_${UPPER}_VERSION`,
      `${NOUN}_version`,
      `createLlm${CAP}`,
      'FactCheckService',
      'fact_check_verdicts',
      'fact-check-blocked',
      'verified',
      'verification',
      'verifyConnection',
    ]) {
      assert.ok(!spellsFormerWord(fine), fine);
    }
  });
});

describe('frozen names of the fact check rename', () => {
  const read = (relative: string): string => readFileSync(path.join(MIDDLEWARE_ROOT, relative), 'utf8');

  it('the signed receipt keeps its key for the fact check requests, typed with the new name', () => {
    const source = read('packages/plugin-api/src/privacyReceipt.ts');
    assert.match(source, new RegExp(`readonly ${FROZEN_RECEIPT_KEY}\\?: FactCheckEgressSummary;`));
    assert.doesNotMatch(source, /factCheckEgress\??:/, 'no second key: one key reads old and new receipts alike');
    const snapshot = read('packages/plugin-api/api-snapshot/plugin-api.d.ts.snap');
    assert.match(snapshot, new RegExp(`readonly ${FROZEN_RECEIPT_KEY}\\?: FactCheckEgressSummary;`));
    assert.match(snapshot, /export interface FactCheckEgressSummary/);
  });

  it('the receipt writer books fact check requests under that key', () => {
    const merged = read('packages/harness-agent-runtime/src/requestReceipts.ts');
    assert.match(merged, new RegExp(`\\b${FROZEN_RECEIPT_KEY}\\b`));
    const shield = read('packages/harness-plugin-privacy-shield/src/service.ts');
    assert.match(shield, new RegExp(`\\b${FROZEN_RECEIPT_KEY}\\b`));
  });

  it('the applied knowledge-graph migrations keep their file names', () => {
    const files = readdirSync(path.join(MIDDLEWARE_ROOT, 'packages/harness-knowledge-graph-neon/src/migrations'));
    for (const name of [`0012_${NOUN}_tables.sql`, `0034_${NOUN}_verdict_reason.sql`, '0043_fact_check_tables.sql']) {
      assert.ok(files.includes(name), name);
    }
  });
});
