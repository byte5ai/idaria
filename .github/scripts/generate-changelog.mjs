#!/usr/bin/env node
// Generates the GitHub Release notes from Conventional Commit subjects
// (Keep-a-Changelog sections). Zero dependencies (git + node only) so it runs
// in CI without a package install. The release workflow calls it; nothing
// writes docs/CHANGELOG.md any more (CIP-11): GitHub Releases are the changelog.
//
// Usage:
//   notes <fromRef> <toRef> <outPath>
//     Categorize commits in the range and write the markdown body (no version
//     header) to outPath — used as `gh release create --notes-file`.

import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const EXCLUDE_TYPES = new Set(['chore', 'docs', 'test', 'ci', 'style', 'build']);
const SECTION_BY_TYPE = { feat: 'Added', fix: 'Fixed', perf: 'Changed', refactor: 'Changed', revert: 'Changed' };
const SECTION_ORDER = ['Added', 'Changed', 'Fixed'];

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8' });
}

function categorize(range) {
  const RS = '\x1e';
  const FS = '\x1f';
  const raw = git(['log', '--no-merges', `--pretty=format:%H${FS}%s${FS}%b${RS}`, range]);
  const sections = { Added: [], Changed: [], Fixed: [] };
  const breaking = [];

  for (const rec of raw.split(RS)) {
    const trimmed = rec.replace(/^\n/, '');
    if (!trimmed.trim()) continue;
    const parts = trimmed.split(FS);
    const subject = parts[1] ?? '';
    const body = parts.slice(2).join(FS) ?? '';
    const m = subject.match(/^([a-z]+)(\(([^)]+)\))?(!)?:\s*(.+)$/);
    if (!m) continue;
    const [, type, , scope, bang, desc] = m;
    const entry = scope ? `**${scope}**: ${desc}` : desc;
    const isBreaking = Boolean(bang) || /BREAKING CHANGE/.test(body);
    if (isBreaking) breaking.push(entry);
    if (EXCLUDE_TYPES.has(type)) continue;
    const section = SECTION_BY_TYPE[type] || 'Changed';
    sections[section].push(entry);
  }

  let out = '';
  if (breaking.length) {
    out += `### ⚠ BREAKING CHANGES\n\n${breaking.map((e) => `- ${e}`).join('\n')}\n\n`;
  }
  for (const section of SECTION_ORDER) {
    if (!sections[section].length) continue;
    out += `### ${section}\n\n${sections[section].map((e) => `- ${e}`).join('\n')}\n\n`;
  }
  if (!out.trim()) {
    out = '_No user-facing changes._\n';
  }
  return out.trim() + '\n';
}


function main() {
  const [, , mode, ...args] = process.argv;
  if (mode !== 'notes' || args.length !== 3) {
    console.error('Usage: generate-changelog.mjs notes <fromRef> <toRef> <outPath>');
    process.exit(1);
  }
  const [fromRef, toRef, outPath] = args;
  writeFileSync(outPath, categorize(`${fromRef}..${toRef}`));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
