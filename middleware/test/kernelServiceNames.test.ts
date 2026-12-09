/**
 * #2707 — `KERNEL_PUBLISHED_SERVICE_NAMES` lists every name the kernel
 * publishes. This test parses each `.provide(…)` call in `src/` (whatever
 * the registry variable is called; the exceptions are listed with a reason) and fails when a published name is missing from the set, or the set
 * lists a name nothing publishes any more. (`decorateOnProvide` names a
 * service a plugin publishes and the kernel wraps; it is not read here.)
 */
import { strict as assert } from 'node:assert';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

import { KERNEL_PUBLISHED_SERVICE_NAMES } from '../src/platform/kernelServiceNames.js';

const here = dirname(fileURLToPath(import.meta.url));
const middleware = join(here, '..');

function tsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist') continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...tsFiles(path));
    else if (path.endsWith('.ts') && !path.endsWith('.d.ts')) out.push(path);
  }
  return out;
}

/** Parses a file; comments and strings never read as a call. */
function sourceOf(file: string): ts.SourceFile {
  return ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
}

/** Every value each `export const FOO = 'bar'` takes across the kernel and the workspace packages. */
function stringConstants(): Map<string, Set<string>> {
  const consts = new Map<string, Set<string>>();
  const roots = [
    join(middleware, 'src'),
    ...readdirSync(join(middleware, 'packages')).map((p) => join(middleware, 'packages', p, 'src')),
  ];
  for (const root of roots) {
    let files: string[];
    try {
      files = tsFiles(root);
    } catch {
      continue;
    }
    for (const file of files) {
      for (const statement of sourceOf(file).statements) {
        if (!ts.isVariableStatement(statement)) continue;
        if (!statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
        for (const decl of statement.declarationList.declarations) {
          if (ts.isIdentifier(decl.name) && decl.initializer && ts.isStringLiteral(decl.initializer)) {
            consts.set(decl.name.text, new Set([...(consts.get(decl.name.text) ?? []), decl.initializer.text]));
          }
        }
      }
    }
  }
  return consts;
}

/**
 * `.provide(…)` calls in `src/` that are not a kernel registration, each with
 * its reason. Any other `.provide(` call, whatever its receiver is called,
 * counts as one.
 */
const NOT_KERNEL_PUBLISHED: ReadonlyArray<{ site: string; arg: string; reason: string }> = [
  {
    site: join('src', 'platform', 'pluginContext.ts'),
    arg: 'key',
    reason: 'the plugin-facing accessor forwards the plugin\'s own key',
  },
  {
    site: join('src', 'platform', 'turnContextService.ts'),
    arg: 'TURN_CONTEXT_SERVICE_NAME',
    reason: 'decorated with no plugin provider (ADR-0408); plugins cannot provide it either way',
  },
];

/** The first argument of every kernel registration (`<anything>.provide(…)`) in `src/`. */
function kernelRegistrations(): Map<string, string[]> {
  const consts = stringConstants();
  const found = new Map<string, string[]>();
  for (const file of tsFiles(join(middleware, 'src'))) {
    const source = sourceOf(file);
    const site = relative(middleware, file);
    const visit = (node: ts.Node): void => {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'provide'
      ) {
        const arg = node.arguments[0];
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        const argText = arg?.getText(source) ?? '';
        const skipped = NOT_KERNEL_PUBLISHED.some((s) => s.site === site && s.arg === argText);
        if (!skipped) {
          let key: string | undefined;
          if (arg && ts.isStringLiteral(arg)) key = arg.text;
          else if (arg && ts.isIdentifier(arg)) {
            const values = consts.get(arg.text);
            assert.ok(
              values === undefined || values.size === 1,
              `${site}:${line}: '${arg.text}' names more than one exported string — rename one`,
            );
            key = values ? [...values][0] : undefined;
          }
          assert.ok(
            key !== undefined,
            `${site}:${line}: cannot resolve the service name '${argText}' — use a literal or an exported string constant, or list the site in NOT_KERNEL_PUBLISHED`,
          );
          const name = key.split('@')[0]!;
          found.set(name, [...(found.get(name) ?? []), `${site}:${line}`]);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return found;
}

describe('#2707: the set of kernel-published service names is complete', () => {
  const registered = kernelRegistrations();

  it('lists every name the kernel registers', () => {
    const missing = [...registered.keys()].filter((name) => !KERNEL_PUBLISHED_SERVICE_NAMES.has(name));
    assert.deepEqual(missing, [], `add to KERNEL_PUBLISHED_SERVICE_NAMES: ${missing.map((n) => `${n} (${registered.get(n)?.join(', ')})`).join('; ')}`);
  });

  it('lists no name the kernel does not register', () => {
    const stale = [...KERNEL_PUBLISHED_SERVICE_NAMES].filter((name) => !registered.has(name));
    assert.deepEqual(stale, []);
  });
});
