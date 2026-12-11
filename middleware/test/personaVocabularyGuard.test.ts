/**
 * ADR 0460 and ADR 0461 — the code says "working mode" and "personality".
 *
 * Until 2026-12-11 the code called both "persona": a skill an agent carries as
 * a working mode was a "persona skill", and the axes that set how an agent
 * speaks were its "persona". Both names are gone (a hard cut: no alias, no
 * dual read). This guard fails when the old word comes back in the kernel
 * source, the packages or the tests.
 *
 * What stays, and why, is listed in `ALLOWED` with the number of lines each
 * file may hold. A new line with the old word fails even in a listed file.
 * False friends never match: `personal*`, `impersonat*`, `person` followed by
 * a capital letter (`personActive`).
 *
 * The second half proves that a plugin manifest which still uses an old word
 * is rejected by name (the manifest is the plugin-facing contract).
 */

import { strict as assert } from 'node:assert';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { readAgentTemplates } from '../src/plugins/agentTemplateManifest.js';
import { readArchetypeManifest } from '../src/plugins/archetypeManifest.js';

const MIDDLEWARE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOTS = ['src', 'packages', 'test', 'assets'];
const SKIPPED_DIRS = new Set(['node_modules', 'dist', 'coverage']);
const TEXT_FILE = /\.(?:ts|tsx|js|mjs|cjs|json|md|ya?ml|sql|txt|html|css|sh)$/;

/** The old word, without its false friends. */
const OLD_WORD = /(?<![mM])(?:[Pp]ersona|PERSONA)(?![lL])/;

/**
 * History that is never rewritten: changelogs, and the SQL files of every
 * migration series (a migration file is immutable once applied). Only the
 * `.sql` file itself: a runner, a helper or a test that sits in a
 * `migrations` directory is code and is scanned.
 */
function isHistory(file: string): boolean {
  return file.endsWith('/CHANGELOG.md') || /\/migrations\/[^/]+\.sql$/.test(file);
}

/** Files that may hold the old word, with the number of lines and the reason. */
const ALLOWED: Readonly<Record<string, { readonly lines: number; readonly why: string }>> = {
  // Detectors: the old word is what a third party may still send, so it stays
  // in the list of refused words next to the new one.
  'packages/harness-agent-runtime/src/workingModeIdentity.ts': { lines: 4, why: 'refused frontmatter key and phrases of a working mode' },
  'src/routes/agentBuilder.ts': { lines: 1, why: 'refused request field of a working-mode request' },
  'src/plugins/pluginBoundary.ts': { lines: 2, why: 'refused manifest key of a plugin' },
  'src/plugins/builder/agentSpec.ts': { lines: 2, why: 'retired spec key that stored drafts still carry' },
  'src/plugins/builder/previewChatService.ts': { lines: 1, why: 'names the retired spec keys' },
  'src/platform/kernelSqlRelations.ts': { lines: 2, why: 'the old relation name stays protected from plugins' },
  // Named rejections of a renamed manifest word.
  'src/plugins/archetypeManifest.ts': { lines: 1, why: 'renamed omission, rejected by name' },
  'src/plugins/agentTemplateManifest.ts': { lines: 1, why: 'renamed template key, rejected by name' },
  'src/routes/operatorAgents.ts': { lines: 4, why: 'renamed identity field, refused by name' },
  // Shipped text that tells a plugin author which keys are refused.
  'assets/boilerplate/integration/CLAUDE.md': { lines: 1, why: 'lists the refused manifest keys' },
  'assets/boilerplate/tool/CLAUDE.md': { lines: 1, why: 'lists the refused manifest keys' },
  'packages/agent-reference-maximum/INTEGRATION.md': { lines: 1, why: 'lists the refused manifest keys' },
  // Tests that feed the old word in to prove it is refused or ignored.
  'test/personaVocabularyGuard.test.ts': { lines: 40, why: 'this guard' },
  'test/retiredManifestNames.test.ts': { lines: 10, why: 'old manifest words are refused by name at upload, install and boot' },
  'test/operatorAgentsIdentityRoutes.test.ts': { lines: 3, why: 'old identity field is refused' },
  'test/pluginBoundary.test.ts': { lines: 4, why: 'old manifest key is refused' },
  'test/installService.test.ts': { lines: 1, why: 'old manifest key is refused' },
  'test/specToAgentMd.test.ts': { lines: 2, why: 'old draft key is ignored' },
  'test/builder/agentSpec.test.ts': { lines: 4, why: 'old draft key is ignored' },
  'test/builder/specPatcher.test.ts': { lines: 1, why: 'old draft key is refused in a patch' },
  'test/builder/buildPipelineService.test.ts': { lines: 3, why: 'old draft key is ignored' },
  'test/builder/previewChatService.test.ts': { lines: 1, why: 'old draft key is ignored' },
  'test/builder/previewChatSystemPrompt.test.ts': { lines: 1, why: 'old draft key is ignored' },
  'test/builder/boilerplateSource.test.ts': { lines: 1, why: 'old manifest key is never generated' },
  'test/builder/codegen.test.ts': { lines: 1, why: 'old manifest key is never generated' },
  'test/agentIdentityStore.pg.test.ts': { lines: 1, why: 'file name of applied migration 0053' },
};

function textFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || SKIPPED_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) textFiles(full, out);
    else if (entry.isFile() && TEXT_FILE.test(entry.name) && entry.name !== 'package-lock.json') out.push(full);
  }
  return out;
}

interface Hit {
  readonly file: string;
  readonly lines: readonly string[];
}

function scan(): Hit[] {
  const hits: Hit[] = [];
  for (const root of ROOTS) {
    for (const full of textFiles(path.join(MIDDLEWARE, root))) {
      const file = path.relative(MIDDLEWARE, full).split(path.sep).join('/');
      if (isHistory(`/${file}`)) continue;
      const lines = readFileSync(full, 'utf8')
        .split('\n')
        .flatMap((text, i) => (OLD_WORD.test(text) ? [`${String(i + 1)}: ${text.trim().slice(0, 160)}`] : []));
      if (OLD_WORD.test(path.basename(file))) hits.push({ file, lines: ['(file name)', ...lines] });
      else if (lines.length > 0) hits.push({ file, lines });
    }
  }
  return hits;
}

const hits = scan();

describe('persona vocabulary guard (ADR 0460, ADR 0461)', () => {
  it('scans the kernel source, the packages and the tests', () => {
    const scanned = ROOTS.flatMap((root) => textFiles(path.join(MIDDLEWARE, root)));
    assert.ok(scanned.length > 1000, `only ${String(scanned.length)} files scanned`);
  });

  it('finds the old word only in the listed files', () => {
    const unlisted = hits
      .filter((hit) => ALLOWED[hit.file] === undefined)
      .map((hit) => `${hit.file}\n    ${hit.lines.join('\n    ')}`);
    assert.deepEqual(unlisted, [], 'the old word "persona" is back; say "working mode" or "personality" (ADR 0460, ADR 0461)');
  });

  it('finds no more lines with the old word in a listed file than the list allows', () => {
    const grown = hits
      .filter((hit) => hit.lines.length > (ALLOWED[hit.file]?.lines ?? Infinity))
      .map((hit) => `${hit.file}: ${String(hit.lines.length)} lines, ${String(ALLOWED[hit.file]?.lines)} allowed\n    ${hit.lines.join('\n    ')}`);
    assert.deepEqual(grown, [], 'a listed file gained a line with the old word');
  });

  it('lists no file that is clean or gone', () => {
    const withHits = new Set(hits.map((hit) => hit.file));
    const stale = Object.keys(ALLOWED).filter((file) => !withHits.has(file));
    assert.deepEqual(stale, [], 'remove these files from ALLOWED');
  });

  it('knows its false friends', () => {
    for (const friend of ['personal', 'Personalakte', 'PERSONAL', 'impersonation', 'IMPERSONATION', 'personActive', 'non_personal_fields', 'personality']) {
      assert.equal(OLD_WORD.test(friend), false, friend);
    }
    for (const old of ['persona', 'Persona', 'persona_skill', 'personaSkills', 'PERSONA_KEYS', '<persona>', 'webPersonaDelivery']) {
      assert.equal(OLD_WORD.test(old), true, old);
    }
  });
});

describe('a manifest that still uses a renamed word is rejected by name', () => {
  it('ADR 0460: archetype.omits naming persona_skill', () => {
    const read = readArchetypeManifest({ id: 'coach', omits: ['memory', 'persona_skill'] });
    assert.ok('error' in read);
    assert.match(read.error, /archetype\.omits names 'persona_skill', which is called 'working_mode' since ADR 0460/);
  });

  it('ADR 0460: archetype.omission_reasons keyed by persona_skill', () => {
    const read = readArchetypeManifest({ id: 'coach', omits: ['working_mode'], omission_reasons: { persona_skill: 'no modes' } });
    assert.ok('error' in read);
    assert.match(read.error, /archetype\.omission_reasons names 'persona_skill', which is called 'working_mode'/);
  });

  it('ADR 0460: the new omission value is read', () => {
    const read = readArchetypeManifest({ id: 'coach', omits: ['working_mode'], omission_reasons: { working_mode: 'no modes' } });
    assert.ok('descriptor' in read, JSON.stringify(read));
    assert.deepEqual(read.descriptor.omits, ['working_mode']);
  });

  it('ADR 0461: an agent template with the key persona', () => {
    const read = readAgentTemplates([{ id: 'hr', name: 'Hanna', persona: { axes: { warmth: 80 } } }], 'agent-template');
    assert.ok('error' in read);
    assert.equal(read.error, "agent_templates[0].persona: the key is called 'personality' since ADR 0461: rename it in the manifest");
  });

  it('ADR 0461: the new template key is read', () => {
    const read = readAgentTemplates([{ id: 'hr', name: 'Hanna', personality: { axes: { warmth: 80 } } }], 'agent-template');
    assert.ok('templates' in read, JSON.stringify(read));
    assert.deepEqual(read.templates[0]?.personality, { axes: { warmth: 80 } });
  });
});
