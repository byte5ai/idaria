/**
 * ADR-0451: docs state what holds. `docs/adr/` keeps only the decisions in
 * force, each a short record; `docs/areas/` holds one spec per area with the
 * numbered rules; `docs/adr/REDIRECTS.md` says where every number that left
 * went. AGENTS.md ("ADR-Abgleich") sends every task through the area specs and
 * the ADRs they list, so this guard keeps the three layers in step: the index,
 * the budgets, the links between specs and ADRs, and the redirects.
 */

import { strict as assert } from 'node:assert';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ADR_FILE = /^(\d{4})-[a-z0-9-]+\.md$/;
const TEMPLATE_NUMBER = '0000';
const INDEX_HEADING = '## Index';
const ADR_WORD_BUDGET = 700;
const SPEC_WORD_BUDGET = 4000;
/** DOC-32: files directly under docs/ and AGENTS.md, which agents load as context. */
const DOC_WORD_BUDGET = 4000;
const AGENTS_WORD_BUDGET = 1500;
const DOC_BUDGET_EXEMPT = new Set([
  'CHANGELOG.md',
  'upgrading.md',
  'terminology.md',
  'creating-plugins.md',
  'teams-multi-agent-identities.md',
]);
const CODE_PATH = /[\w./-]+\.(?:tsx?|mjs|sql)\b/g;
const RULE_ANCHOR = /<a id="([a-z]+)-(\d+)"><\/a>\*\*([A-Z]+)-(\d+)\*\*/g;
const ISSUE_LINK = /^https:\/\/github\.com\/byte5ai\/idaria\/issues\/\d+$/;

function findDocsDir(start: string): string {
  let dir = start;
  for (;;) {
    const candidate = path.join(dir, 'docs');
    if (existsSync(path.join(candidate, 'adr', 'README.md'))) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error(`no docs/adr/README.md above ${start}`);
    dir = parent;
  }
}

/** The text of one `## ` section, without the sections that follow it. */
function section(text: string, heading: string, file: string): string {
  const start = text.indexOf(`\n${heading}\n`);
  assert.notEqual(start, -1, `${file} has no "${heading}" section`);
  const rest = text.slice(start + heading.length + 2);
  const next = rest.search(/\n## /);
  return next === -1 ? rest : rest.slice(0, next);
}

const words = (text: string): number => text.split(/\s+/).filter(Boolean).length;

const docsDir = findDocsDir(HERE);
const adrDir = path.join(docsDir, 'adr');
const areasDir = path.join(docsDir, 'areas');
const readme = readFileSync(path.join(adrDir, 'README.md'), 'utf8');
const redirects = readFileSync(path.join(adrDir, 'REDIRECTS.md'), 'utf8');
const records = readdirSync(adrDir)
  .filter((name) => ADR_FILE.test(name) && !name.startsWith(TEMPLATE_NUMBER))
  .sort();
const recordNumbers = new Set(records.map((name) => name.slice(0, 4)));
const specs = readdirSync(areasDir)
  .filter((name) => name.endsWith('.md') && name !== 'README.md')
  .sort();
const specText = new Map(specs.map((name) => [name, readFileSync(path.join(areasDir, name), 'utf8')]));

/** Every rule id defined in the area specs, with the file that defines it. */
const ruleFile = new Map<string, string>();
for (const [name, text] of specText) {
  for (const m of text.matchAll(RULE_ANCHOR)) ruleFile.set(`${m[3]}-${m[4]}`, name);
}

/** `| <a id="NNNN"></a>NNNN | [title](permalink) | now |` rows of REDIRECTS.md. */
const redirectRows = redirects
  .split('\n')
  .filter((line) => /^\| <a id="\d{4}"><\/a>\d{4} \|/.test(line));
const rowNumber = (line: string): string => line.slice(9, 13);

describe('docs/adr and docs/areas guard (ADR-0451)', () => {
  it('finds the records, the specs and the redirects', () => {
    assert.ok(records.length > 0, 'no ADR files found');
    assert.ok(specs.length > 0, 'no area specs found');
    assert.ok(redirectRows.length > 0, 'REDIRECTS.md has no rows');
  });

  it('gives every number to exactly one record', () => {
    const byNumber = new Map<string, string[]>();
    for (const name of records) {
      const number = name.slice(0, 4);
      byNumber.set(number, [...(byNumber.get(number) ?? []), name]);
    }
    const duplicates = [...byNumber.values()].filter((names) => names.length > 1);
    assert.deepEqual(duplicates, [], 'two ADR files share a number');
  });

  it('lists every record in the index and every index row has a file', () => {
    const index = section(readme, INDEX_HEADING, 'docs/adr/README.md');
    const missing = records.filter((name) => !index.includes(`](${name})`));
    assert.deepEqual(missing, [], 'ADR files without a row in the index');
    const linked = [...index.matchAll(/\]\((\d{4}-[a-z0-9-]+\.md)\)/g)].map((m) => m[1] ?? '');
    const dead = [...new Set(linked)].filter((name) => !existsSync(path.join(adrDir, name)));
    assert.deepEqual(dead, [], 'index rows for ADR files that do not exist');
  });

  it('titles every record with its own number and gives it no status', () => {
    const wrong = records.filter((name) => {
      const text = readFileSync(path.join(adrDir, name), 'utf8');
      const firstLine = text.split('\n', 1)[0] ?? '';
      return !firstLine.startsWith(`# ${name.slice(0, 4)} `) || /^## Status\b/m.test(text);
    });
    assert.deepEqual(wrong, [], 'ADR files with a wrong title or a "## Status" section');
  });

  it('keeps every record within 700 words and free of code paths', () => {
    const over = records
      .map((name) => [name, words(readFileSync(path.join(adrDir, name), 'utf8'))] as const)
      .filter(([, count]) => count > ADR_WORD_BUDGET);
    assert.deepEqual(over, [], `ADR files over ${ADR_WORD_BUDGET} words`);
    const withPaths = records
      .map((name) => [name, readFileSync(path.join(adrDir, name), 'utf8').match(CODE_PATH) ?? []] as const)
      .filter(([, hits]) => hits.length > 0);
    assert.deepEqual(withPaths, [], 'ADR files that name .ts, .tsx, .mjs or .sql paths');
  });

  it('links every record from at least one area spec', () => {
    const all = [...specText.values()].join('\n');
    const unlinked = records.filter((name) => !all.includes(`../adr/${name}`));
    assert.deepEqual(unlinked, [], 'ADR files no area spec links to');
  });

  it('keeps the files directly under docs/ and AGENTS.md within their word budgets (DOC-32)', () => {
    const over = readdirSync(docsDir)
      .filter((name) => name.endsWith('.md') && !DOC_BUDGET_EXEMPT.has(name))
      .filter((name) => words(readFileSync(path.join(docsDir, name), 'utf8')) > DOC_WORD_BUDGET);
    assert.deepEqual(over, [], `docs/*.md over ${DOC_WORD_BUDGET} words; move the rules into an area spec`);
    const agents = words(readFileSync(path.join(docsDir, '..', 'AGENTS.md'), 'utf8'));
    assert.ok(agents <= AGENTS_WORD_BUDGET, `AGENTS.md has ${agents} words, budget ${AGENTS_WORD_BUDGET}`);
  });

  it('keeps every area spec within 4,000 words with unique rule ids that match their prefix', () => {
    const over = [...specText].filter(([, text]) => words(text) > SPEC_WORD_BUDGET).map(([name]) => name);
    assert.deepEqual(over, [], `area specs over ${SPEC_WORD_BUDGET} words`);
    const seen = new Map<string, string>();
    const problems: string[] = [];
    for (const [name, text] of specText) {
      for (const m of text.matchAll(RULE_ANCHOR)) {
        const id = `${m[3]}-${m[4]}`;
        if ((m[1] ?? '').toUpperCase() !== m[3] || m[2] !== m[4]) problems.push(`${name}: anchor ${m[1]}-${m[2]} for ${id}`);
        if (seen.has(id)) problems.push(`${id} in ${name} and ${seen.get(id)}`);
        seen.set(id, name);
      }
    }
    assert.deepEqual(problems, [], 'rule ids that repeat or do not match their anchor');
  });

  it('redirects every number at most once, and only numbers without a file', () => {
    const numbers = redirectRows.map((line) => rowNumber(line));
    const twice = numbers.filter((n, i) => numbers.indexOf(n) !== i);
    assert.deepEqual(twice, [], 'numbers with more than one row in REDIRECTS.md');
    const withFile = numbers.filter((n) => recordNumbers.has(n));
    assert.deepEqual(withFile, [], 'numbers in REDIRECTS.md that still have an ADR file');
  });

  it('points every redirect at an ADR, a rule or an issue that exists', () => {
    const problems: string[] = [];
    for (const line of redirectRows) {
      const number = rowNumber(line);
      const now = line.split(' | ').slice(2).join(' | ');
      const targets = [...now.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1] ?? '');
      if (targets.length === 0 && !/no longer holds: /.test(now)) problems.push(`${number}: no target`);
      for (const target of targets) {
        if (/^https:/.test(target)) {
          if (!ISSUE_LINK.test(target)) problems.push(`${number}: ${target}`);
          continue;
        }
        if (target.startsWith('#')) {
          if (!redirectRows.some((row) => row.includes(`<a id="${target.slice(1)}">`))) problems.push(`${number}: ${target}`);
          continue;
        }
        const [file, anchor] = target.split('#');
        if (ADR_FILE.test(file ?? '')) {
          if (!existsSync(path.join(adrDir, file ?? ''))) problems.push(`${number}: ${target}`);
          continue;
        }
        const ruleId = (anchor ?? '').toUpperCase();
        const spec = path.basename(file ?? '');
        if (!(file ?? '').startsWith('../areas/') || ruleFile.get(ruleId) !== spec) problems.push(`${number}: ${target}`);
      }
    }
    assert.deepEqual(problems, [], 'REDIRECTS.md targets that are malformed or do not exist');
  });

  it('resolves every ADR number an area spec cites, through a file or a redirect', () => {
    const redirected = new Set(redirectRows.map((line) => rowNumber(line)));
    const unresolved = new Set<string>();
    for (const text of specText.values()) {
      for (const m of text.matchAll(/\bADRs? (\d{4})\b/g)) {
        const n = m[1] ?? '';
        if (!recordNumbers.has(n) && !redirected.has(n)) unresolved.add(n);
      }
    }
    assert.deepEqual([...unresolved].sort(), [], 'ADR numbers cited in area specs with neither a file nor a redirect');
  });
});
