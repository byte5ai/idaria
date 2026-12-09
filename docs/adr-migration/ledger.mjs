#!/usr/bin/env node
// Builds or refreshes docs/adr-migration/ledger.tsv: one row per ADR in docs/adr/.
// Measured columns are recomputed on every run; the working columns the migration
// agent fills in (class, target, note, done) are kept for every number already present.
// Run from the repository root: node docs/adr-migration/ledger.mjs
// Full git history gives the `origin` column; in a shallow clone it reads "unknown"
// (set LEDGER_TRUST_HISTORY=1 when a shallow clone was fetched deep enough to reach the first ADR).

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const ADR_DIR = path.join(ROOT, 'docs/adr');
const LEDGER = path.join(ROOT, 'docs/adr-migration/ledger.tsv');
const ADR_FILE = /^(\d{4})-[a-z0-9-]+\.md$/;

const MEASURED = ['num', 'file', 'title', 'status', 'superseded_by', 'date', 'words', 'code_refs', 'areas', 'origin', 'cited_by'];
const WORKING = ['class', 'target', 'note', 'done'];
const COLUMNS = [...MEASURED, ...WORKING];

// Topic-map area (first words of its name) -> area spec slug. Keep in step with PLAN.md.
const AREAS = [
  ['Product, licence', 'product-docs'],
  ['Agent model', 'agent-model'],
  ['Facilitators', 'facilitators'],
  ['Plugin platform', 'plugin-platform'],
  ['Builder, sandbox', 'builder'],
  ['Turn pipeline', 'turn-pipeline'],
  ['Models:', 'models'],
  ['Privacy Shield', 'privacy'],
  ['Authentication', 'auth'],
  ['Memory, knowledge graph', 'memory'],
  ['Conductor', 'conductor'],
  ['Channels', 'channels'],
  ['MCP', 'mcp'],
  ['Built-in tool plugins', 'builtin-tools'],
  ['Web UI', 'web-ui'],
  ['Desktop app', 'desktop'],
  ['Deployment', 'deployment'],
  ['CI, tests', 'ci-process'],
];

const git = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 });
const clean = (v) => String(v ?? '').replace(/[\t\r\n]+/g, ' ').trim();

function section(text, heading) {
  const start = text.indexOf(`\n${heading}\n`);
  if (start === -1) return '';
  const rest = text.slice(start + heading.length + 2);
  const next = rest.search(/\n## /);
  return next === -1 ? rest : rest.slice(0, next);
}

const readme = readFileSync(path.join(ADR_DIR, 'README.md'), 'utf8');

// Index: number -> date.
const dates = new Map();
for (const line of section(readme, '## Index').split('\n')) {
  const m = line.match(/^\|\s*(\d{4})\s*\|.*\|\s*(\d{4}-\d{2}-\d{2})\s*\|\s*$/);
  if (m) dates.set(m[1], m[2]);
}

// Topic map: number -> area slugs.
const areasOf = new Map();
for (const line of section(readme, '## Topic map').split('\n')) {
  if (!line.startsWith('| ') || line.startsWith('| Area') || line.startsWith('| ----')) continue;
  const name = line.split('|')[1].trim();
  const slug = AREAS.find(([prefix]) => name.startsWith(prefix))?.[1] ?? `UNMAPPED:${name.slice(0, 30)}`;
  for (const m of line.matchAll(/\((\d{4})-[a-z0-9-]+\.md\)/g)) {
    const list = areasOf.get(m[1]) ?? [];
    if (!list.includes(slug)) list.push(slug);
    areasOf.set(m[1], list);
  }
}

// Origin: subject prefix of the commit that first added the number.
const origin = new Map();
const shallow = git(['rev-parse', '--is-shallow-repository']).trim() === 'true' && !process.env.LEDGER_TRUST_HISTORY;
if (!shallow) {
  let subject = '';
  for (const line of git(['log', '--reverse', '--diff-filter=A', '--format=C\t%s', '--name-only', '--', 'docs/adr']).split('\n')) {
    if (line.startsWith('C\t')) { subject = line.slice(2); continue; }
    const m = line.match(/^docs\/adr\/(\d{4})-/);
    if (m && !origin.has(m[1])) origin.set(m[1], (subject.match(/^([a-z]+)[(:!]/)?.[1]) ?? 'other');
  }
}

// Citations: "ADR 0123", "ADR-0123", "ADRs 0123" and links to 0123-*.md, outside the record itself,
// the ADR index and the migration folder.
const citedBy = new Map();
let grep = '';
try {
  grep = git(['grep', '-oE', 'ADRs? ?-?0[0-9]{3}|0[0-9]{3}-[a-z0-9-]+\\.md', '--', '.', ':!docs/adr/README.md', ':!docs/adr-migration', ':!docs/adr/archive']);
} catch (e) { if (e.status !== 1) throw e; }
for (const line of grep.split('\n')) {
  const sep = line.indexOf(':');
  if (sep === -1) continue;
  const file = line.slice(0, sep);
  const num = line.slice(sep + 1).match(/0\d{3}/)?.[0];
  if (!num || file.startsWith(`docs/adr/${num}-`)) continue;
  citedBy.set(num, (citedBy.get(num) ?? 0) + 1);
}

// Working columns from the existing ledger.
const kept = new Map();
if (existsSync(LEDGER)) {
  const [head, ...rows] = readFileSync(LEDGER, 'utf8').trimEnd().split('\n');
  const cols = head.split('\t');
  for (const row of rows) {
    const cells = row.split('\t');
    const rec = Object.fromEntries(cols.map((c, i) => [c, cells[i] ?? '']));
    kept.set(rec.num, rec);
  }
}

const rows = [];
const seen = new Set();
for (const file of readdirSync(ADR_DIR).filter((f) => ADR_FILE.test(f) && !f.startsWith('0000')).sort()) {
  const num = file.slice(0, 4);
  seen.add(num);
  const text = readFileSync(path.join(ADR_DIR, file), 'utf8');
  const title = text.match(/^#\s+\d{4}\s+[—-]\s+(.*)$/m)?.[1] ?? '';
  const statusLine = section(text, '## Status').split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  const superseders = [...statusLine.matchAll(/(?:superseded|refined|amended)[^\n]*?(\d{4})/gi)].map((m) => m[1]);
  const allRefs = [...statusLine.matchAll(/\[(?:ADR-?)?(\d{4})\]/g)].map((m) => m[1]);
  const codeRefs = (text.match(/`[^`\n]*(?:[a-z][A-Z]|\/[^`\n]*\.[a-z]{2,4})[^`\n]*`/g) ?? []).length;
  const prev = kept.get(num) ?? {};
  rows.push({
    num,
    file,
    title,
    status: statusLine.split(/[\s;—-]/)[0],
    superseded_by: [...new Set(/supersed|refin|amend/i.test(statusLine) ? allRefs.concat(superseders) : [])].join(','),
    date: dates.get(num) ?? '',
    words: text.split(/\s+/).filter(Boolean).length,
    code_refs: codeRefs,
    areas: (areasOf.get(num) ?? []).join(','),
    origin: shallow ? 'unknown' : (origin.get(num) ?? 'unknown'),
    cited_by: citedBy.get(num) ?? 0,
    class: prev.class ?? '',
    target: prev.target ?? '',
    note: prev.note ?? '',
    done: prev.done ?? '',
  });
}

// Numbers that left docs/adr (archived during the migration) keep their row untouched.
for (const [num, rec] of kept) if (!seen.has(num)) rows.push(rec);
rows.sort((a, b) => a.num.localeCompare(b.num));

writeFileSync(LEDGER, [COLUMNS.join('\t'), ...rows.map((r) => COLUMNS.map((c) => clean(r[c])).join('\t'))].join('\n') + '\n');

const unclassified = rows.filter((r) => !r.class).length;
const fresh = rows.filter((r) => !kept.has(r.num)).map((r) => r.num);
console.log(`ledger: ${rows.length} rows, ${unclassified} unclassified${fresh.length && kept.size ? `, new since last run: ${fresh.join(' ')}` : ''}`);
