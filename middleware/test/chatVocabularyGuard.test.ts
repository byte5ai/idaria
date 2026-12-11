/**
 * Wave R3 — vocabulary guard: the place people and agents talk in is a chat.
 *
 * The former word (the one the glossary retires, in every spelling the code
 * used) is gone from `middleware/src`, `middleware/packages` and
 * `middleware/test`: from identifiers, file names, strings, comments and
 * model-facing text. This test fails when it comes back.
 *
 * Two kinds of exception exist, both listed below with their reason:
 *
 *  - WORDS that only share letters with the former word, or that belong to a
 *    third party (Bot Framework, the OpenAI Realtime API, the Claude Code
 *    CLI). They are removed from a line before it is checked, wherever they
 *    stand.
 *  - PLACES that still spell the former word: history that is never
 *    rewritten, the modules that refuse or move the retired names, the one
 *    frozen literal of the channel memory key, and files that mirror a
 *    third-party payload. An entry may name the lines it allows; every other
 *    line of that file is checked like the rest of the tree.
 *
 * An entry that no longer matches anything fails too, so the lists cannot
 * outlive their reasons.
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

const STEM = ['conver', 'sation'].join('');
const STEM_CAP = ['Conver', 'sation'].join('');
/** Any spelling of the former word, any case, and its German form. */
const FORMER_WORD = new RegExp(['[ck]on', 'ver', 'sation'].join(''), 'i');

/** Build output and dependencies: not sources, and stale after a rename. */
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', '.turbo', 'coverage']);
const SKIPPED_FILE = /\.tsbuildinfo$/;
const TEXT_FILE = /\.(ts|tsx|mts|cts|js|mjs|cjs|json|ya?ml|md|sql|sh|txt|snap|html|css)$/;

interface AllowedWord {
  readonly pattern: RegExp;
  readonly reason: string;
}

/** False friends and third-party names; removed from a line before the check. */
const ALLOWED_WORDS: readonly AllowedWord[] = [
  {
    pattern: new RegExp(`${STEM}al\\w*`, 'gi'),
    reason: 'the adjective (a "…al builder", "…al glue"): a way of working, not the place',
  },
  {
    pattern: new RegExp(`(?:${STEM_CAP}|${STEM})Reference`, 'g'),
    reason: 'the Bot Framework type of a stored Teams reference',
  },
  {
    pattern: new RegExp(`continue${STEM_CAP}(?:Async)?|${STEM}Update|/v3/${STEM}s`, 'g'),
    reason: 'Bot Framework SDK method, activity type and REST path',
  },
  {
    pattern: new RegExp(`End${STEM_CAP}`, 'g'),
    reason: "a tool of the Claude Code CLI, on the kernel's deny list for spawned CLIs",
  },
  {
    pattern: new RegExp(`${STEM_CAP}Entry`, 'g'),
    reason: 'a type name of a foreign SDK the builder strips from generated code (listed in a comment)',
  },
];

interface AllowedPlace {
  /** Matched against the path relative to `middleware/`, with forward slashes. */
  readonly file: RegExp;
  /**
   * Absent: the whole file is allowed, its name included. Present: only what it
   * matches is allowed, and every other line of the file is checked.
   */
  readonly line?: RegExp;
  /**
   * With `line`: `'line'` (default) allows the whole matching line (the rule
   * describes a kind of line), `'token'` allows only the matched text (the
   * rule describes a name), so the rest of the line is still checked.
   */
  readonly allows?: 'line' | 'token';
  readonly reason: string;
}

const BOT_FRAMEWORK_KEY = new RegExp(
  [
    `\\b${STEM}: \\{`, // { <key>: { id } } literal of a reference
    `\\\\?"${STEM}\\\\?":\\s*\\{`, // the same inside a JSON string
    `\\['${STEM}'\\]`, // ref[<key>]
    `#>> '\\{${STEM},[a-zA-Z]+\\}'`, // SQL path into a stored reference (jsonb)
    `\\b${STEM}\\?: unknown \\}\\)\\.${STEM}\\b`, // structural read of a reference
    `\`${STEM}\\.(?:id|name)\``, // prose naming the key path
    `${STEM}\\?\\.id`, // quoted code of the Teams channel plugin
    `${STEM}Type: 'groupChat'`, // Microsoft's type value inside a reference
  ].join('|'),
  'g',
);

const ALLOWED_PLACES: readonly AllowedPlace[] = [
  {
    file: /(^|\/)CHANGELOG\.md$/,
    reason: 'release history of a package; published entries are never rewritten',
  },
  {
    file: /\/migrations\/\d{4}_[a-z0-9_]+\.sql$/,
    reason:
      'applied migrations are never edited; the renaming migrations (core 0161, knowledge-graph 0044, Conductor 0024, routines 0015) name the old objects and values they move',
  },
  {
    file: /^packages\/transcription-adapter-openai\//,
    reason: 'event types of the OpenAI Realtime API (third-party wire names)',
  },
  {
    file: /^packages\/harness-channel-sdk\/src\/turnOrigin\.ts$/,
    line: /CHAT_SCOPE_MEMORY_KEY_KIND = '/,
    reason:
      'FROZEN NAME: the first part of the hashed tuple of a chat scope; existing channel memory keys contain it (test/chatScopeMemoryKeyFrozen.test.ts)',
  },
  {
    file: /^test\/chatScopeMemoryKeyFrozen\.test\.ts$/,
    reason: 'pins memory keys as they were derived before the rename, digest and readable stem',
  },
  {
    file: /^src\/retiredChatEnv\.ts$/,
    reason: 'the one module that spells the retired environment variables, to refuse boot by name',
  },
  {
    file: /^src\/plugins\/chatStoredConfig\.ts$/,
    reason: 'the one module that spells the retired configuration value, to move it at boot',
  },
  {
    file: /^src\/plugins\/retiredChatManifestNames\.ts$/,
    reason: 'the one module that spells the retired manifest names, to refuse them by name',
  },
  {
    file: /^src\/platform\/kernelSqlRelations\.ts$/,
    line: /^\s*(\/\/|'[a-z_]+',$)/,
    reason: 'the old relation names stay protected from plugin SQL while the applied migrations still create them',
  },
  {
    file: /^test\/chatRetiredNames\.test\.ts$/,
    reason: 'feeds the retired environment, configuration and manifest names in to prove they are refused or moved',
  },
  {
    file: /^test\/chatRenameMigration\.pg\.test\.ts$/,
    reason: 'builds the old-shaped rows and objects that the renaming migrations move',
  },
  {
    file: /^test\/_helpers\/chatRenamedSql\.ts$/,
    reason: 'names the renaming migration files and reads an earlier migration with the names they left, for pg tests on a renamed schema',
  },
  {
    file: /^test\/teamsChatRefsMigration\.pg\.test\.ts$/,
    reason: 'runs the applied knowledge-graph migration 0031 alone, in the shape it creates (before 0043 renames the table)',
  },
  {
    file: /^src\/triggers\/retiredEventPayloadKey\.ts$/,
    reason: 'the one module that spells the former payload key of an event, so a chat-bound hook does not hear such an event as "no chat"',
  },
  {
    file: /^test\/(?:blueprint|moderator)VocabularyGuard\.test\.ts$/,
    reason: 'these guards allow applied migration files by their file names, two of which carry the former word',
  },
  {
    file: /^test\/rebrand\/renamedTableLocations\.test\.ts$/,
    reason: 'pins that the rebrand instance migration lists each renamed table under its old and its new name',
  },
  {
    file: /^test\/botPresenceStoredRef\.pg\.test\.ts$/,
    reason: 'stores a Bot Framework reference as Teams sends it and pins that the kernel reads the topic under Microsoft\'s key',
  },
  {
    file: /^test\/migrationReapplySkips\.test\.ts$/,
    reason: 'asserts which applied files the renaming migrations supersede, by their file names and declarations',
  },
  {
    file: /^test\/.*\.pg\.test\.ts$/,
    line: /\d{4}_[a-z0-9_]+\.sql|\d{4}_[a-z0-9_]+'/,
    reason: 'a pg test that applies named migration files spells their file names',
  },
  {
    file: /^test\/botVocabularyGuard\.test\.ts$/,
    line: /'migrations\/\d{4}_[a-z0-9_]+\.sql'/,
    reason: 'the allow-list of another guard names an applied migration file',
  },
  {
    file: /^test\/(adminRenameMigration|blueprintModeratorRenameMigrations)\.pg\.test\.ts$/,
    reason: 'build old-shaped rows for core 0155, 0156 and 0160, which run before 0161 renames these tables and columns',
  },
  {
    file: /^(src|test)\//,
    line: BOT_FRAMEWORK_KEY,
    allows: 'token',
    reason:
      'the keys of a Bot Framework reference (Microsoft wire format): read structurally by the kernel and written by test fixtures',
  },
  {
    file: /^packages\/harness-channel-sdk\/src\/scopeId\.ts$/,
    line: BOT_FRAMEWORK_KEY,
    allows: 'token',
    reason: 'a comment quoting the Teams channel plugin reading the Bot Framework activity',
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

function withoutAllowedWords(text: string, used: Set<AllowedWord>): string {
  let out = text;
  for (const word of ALLOWED_WORDS) {
    const next = out.replace(word.pattern, '');
    if (next !== out) used.add(word);
    out = next;
  }
  return out;
}

interface Hit {
  readonly file: string;
  readonly where: string;
}

function scan(): { hits: Hit[]; placesUsed: Set<AllowedPlace>; wordsUsed: Set<AllowedWord> } {
  const hits: Hit[] = [];
  const placesUsed = new Set<AllowedPlace>();
  const wordsUsed = new Set<AllowedWord>();
  for (const root of SCANNED_ROOTS) {
    for (const absolute of walk(path.join(MIDDLEWARE_ROOT, root))) {
      const file = path.relative(MIDDLEWARE_ROOT, absolute).split(path.sep).join('/');
      const places = ALLOWED_PLACES.filter((entry) => entry.file.test(file));
      const wholeFile = places.find((entry) => entry.line === undefined);
      const lineRules = places.filter((entry) => entry.line !== undefined);
      const found: string[] = [];
      if (FORMER_WORD.test(file)) {
        if (wholeFile) placesUsed.add(wholeFile);
        else found.push('file name');
      }
      if (TEXT_FILE.test(file)) {
        const lines = readFileSync(absolute, 'utf8').split('\n');
        for (const [index, raw] of lines.entries()) {
          if (!FORMER_WORD.test(raw)) continue;
          let rest = withoutAllowedWords(raw, wordsUsed);
          if (!FORMER_WORD.test(rest)) continue;
          if (wholeFile) {
            placesUsed.add(wholeFile);
            continue;
          }
          for (const rule of lineRules) {
            const pattern = new RegExp(rule.line!.source, rule.line!.flags.replace('g', ''));
            if (!pattern.test(raw)) continue;
            placesUsed.add(rule);
            rest = rule.allows === 'token' ? rest.replace(new RegExp(rule.line!.source, 'g'), '') : '';
          }
          if (FORMER_WORD.test(rest)) found.push(`line ${String(index + 1)}: ${raw.trim().slice(0, 140)}`);
        }
      }
      for (const where of found.slice(0, 5)) hits.push({ file, where });
    }
  }
  return { hits, placesUsed, wordsUsed };
}

describe('wave R3 — the former word for a chat stays out of the code', () => {
  const { hits, placesUsed, wordsUsed } = scan();

  it('no file outside the allow-lists spells the former word', () => {
    assert.deepEqual(
      hits.map((hit) => `${hit.file} — ${hit.where}`),
      [],
      'Say "chat" (the place people and agents talk in). If the match is history, a frozen name or a ' +
        'third-party name, add it to ALLOWED_WORDS or ALLOWED_PLACES with its reason.',
    );
  });

  it('every allow-list entry still has something that needs it', () => {
    const unusedPlaces = ALLOWED_PLACES.filter((entry) => !placesUsed.has(entry)).map((entry) => `${String(entry.file)} (${entry.reason})`);
    const unusedWords = ALLOWED_WORDS.filter((entry) => !wordsUsed.has(entry)).map((entry) => `${String(entry.pattern)} (${entry.reason})`);
    assert.deepEqual([...unusedPlaces, ...unusedWords], [], 'remove the allow-list entries nothing needs any more');
  });

  it('the pattern catches every spelling the code used', () => {
    for (const spelling of [
      `${STEM}Id`,
      `${STEM}_id`,
      `${STEM_CAP}Roster`,
      `${STEM.toUpperCase()}_MESSAGES_LISTEN`,
      `per_${STEM}`,
      `sendTo${STEM_CAP}`,
      `${STEM}s`,
      ['Kon', 'ver', 'sation'].join(''),
      ['Themen', 'kon', 'ver', 'sation'].join(''),
    ]) {
      assert.ok(FORMER_WORD.test(`x ${spelling} y`), spelling);
    }
    // The new word and its existing neighbours are not matched.
    for (const fine of ['chatId', 'ChatAgent', 'chatSessions', 'ChatTurnInput', 'webChat', 'conversion', 'conversant']) {
      assert.ok(!FORMER_WORD.test(fine), fine);
    }
  });

  it('the allowed words do not hide the place', () => {
    const used = new Set<AllowedWord>();
    for (const stillCaught of [`${STEM}Ref`, `${STEM}Id`, `the ${STEM} of`, `${STEM_CAP}Roster`]) {
      assert.ok(FORMER_WORD.test(withoutAllowedWords(stillCaught, used)), stillCaught);
    }
    for (const allowed of [`${STEM}al builder`, `${STEM_CAP}Reference`, `continue${STEM_CAP}Async`, `End${STEM_CAP}`]) {
      assert.ok(!FORMER_WORD.test(withoutAllowedWords(allowed, used)), allowed);
    }
  });
});
