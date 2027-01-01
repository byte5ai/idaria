/**
 * #2707 — `KERNEL_PUBLISHED_SERVICE_NAMES` lists every name the kernel
 * publishes. This test parses each `.provide(…)` call in `src/`, whatever the
 * registry variable is called, and fails when a published name is missing
 * from the set or the set lists a name nothing publishes any more. A name
 * given as an identifier is resolved through the file's own declarations and
 * its import bindings (relative modules and the workspace packages).
 * (`decorateOnProvide` names a service a plugin publishes and the kernel
 * wraps; it is not read here.)
 */
import { strict as assert } from 'node:assert';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

import { KERNEL_PUBLISHED_SERVICE_NAMES } from '../src/platform/kernelServiceNames.js';

const here = dirname(fileURLToPath(import.meta.url));
const kernel = join(here, '..');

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

const sources = new Map<string, ts.SourceFile>();

/** Parses a file once; comments and strings never read as a call. */
function sourceOf(file: string): ts.SourceFile {
  let source = sources.get(file);
  if (!source) {
    source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    sources.set(file, source);
  }
  return source;
}

/** Workspace package name → its `src/index.ts`. */
function workspaceEntries(): Map<string, string> {
  const entries = new Map<string, string>();
  for (const dir of readdirSync(join(kernel, 'packages'))) {
    const pkg = join(kernel, 'packages', dir, 'package.json');
    const entry = join(kernel, 'packages', dir, 'src', 'index.ts');
    if (!existsSync(pkg) || !existsSync(entry)) continue;
    const name = (JSON.parse(readFileSync(pkg, 'utf8')) as { name?: string }).name;
    if (name) entries.set(name, entry);
  }
  return entries;
}
const packages = workspaceEntries();

/** The `.ts` file a module specifier in `from` names, if it is ours. */
function moduleFile(from: string, specifier: string): string | undefined {
  if (packages.has(specifier)) return packages.get(specifier);
  if (!specifier.startsWith('.')) return undefined;
  const base = resolve(dirname(from), specifier).replace(/\.js$/, '');
  return [`${base}.ts`, join(base, 'index.ts')].find((candidate) => existsSync(candidate));
}

/** The string a top-level `const <name> = '…'` in `file` holds, or what an import or re-export binds it to. */
function resolveConstant(file: string, name: string, depth = 0): string | undefined {
  if (depth > 8) return undefined;
  const source = sourceOf(file);
  for (const statement of source.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const decl of statement.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.name.text === name && decl.initializer && ts.isStringLiteral(decl.initializer)) {
          return decl.initializer.text;
        }
      }
    }
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const bindings = statement.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          if (element.name.text !== name) continue;
          const target = moduleFile(file, statement.moduleSpecifier.text);
          return target ? resolveConstant(target, (element.propertyName ?? element.name).text, depth + 1) : undefined;
        }
      }
    }
  }
  // Re-exports: `export { X } from '…'` and `export * from '…'`.
  for (const statement of source.statements) {
    if (!ts.isExportDeclaration(statement) || !statement.moduleSpecifier || !ts.isStringLiteral(statement.moduleSpecifier)) {
      continue;
    }
    const target = moduleFile(file, statement.moduleSpecifier.text);
    if (!target) continue;
    const clause = statement.exportClause;
    if (clause && ts.isNamedExports(clause)) {
      const element = clause.elements.find((e) => e.name.text === name);
      if (element) return resolveConstant(target, (element.propertyName ?? element.name).text, depth + 1);
    } else if (!clause) {
      const value = resolveConstant(target, name, depth + 1);
      if (value !== undefined) return value;
    }
  }
  return undefined;
}

/**
 * #2800 — every string a `const <name> = '…'` anywhere in `source` binds, in
 * any scope. `resolveConstant` reads top-level declarations only, so a local
 * constant that shadows one would resolve to the wrong string; a name bound to
 * more than one string is refused instead.
 */
function stringBindings(source: ts.SourceFile, name: string): Set<string> {
  const found = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === name &&
      node.initializer &&
      ts.isStringLiteral(node.initializer)
    ) {
      found.add(node.initializer.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** The string an identifier names in `file`, or a reason it names none or several. */
function resolveServiceName(file: string, name: string): { key: string } | { problem: string } {
  const key = resolveConstant(file, name);
  const bound = stringBindings(sourceOf(file), name);
  if (key !== undefined) bound.add(key);
  if (bound.size > 1) {
    return { problem: `'${name}' names more than one string (${[...bound].map((v) => `'${v}'`).join(', ')}) — give each its own name` };
  }
  return key === undefined
    ? { problem: `cannot resolve the service name '${name}' — use a literal or a string constant, or list the site in NOT_KERNEL_PUBLISHED` }
    : { key };
}

/**
 * `.provide(…)` calls in `src/` that are not a kernel registration, each with
 * its reason. Any other `.provide(` call counts as one.
 */
const NOT_KERNEL_PUBLISHED: ReadonlyArray<{ site: string; arg: string; reason: string }> = [
  {
    site: join('src', 'platform', 'pluginContext.ts'),
    arg: 'key',
    reason: "the plugin-facing accessor forwards the plugin's own key",
  },
];

/** The first argument of every kernel registration (`<anything>.provide(…)`) in `src/`. */
function kernelRegistrations(): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const file of tsFiles(join(kernel, 'src'))) {
    const source = sourceOf(file);
    const site = relative(kernel, file);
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
          const resolved =
            arg && ts.isStringLiteral(arg)
              ? { key: arg.text }
              : arg && ts.isIdentifier(arg)
                ? resolveServiceName(file, arg.text)
                : { problem: `cannot resolve the service name '${argText}' — use a literal or a string constant, or list the site in NOT_KERNEL_PUBLISHED` };
          assert.ok('key' in resolved, `${site}:${line}: ${'problem' in resolved ? resolved.problem : ''}`);
          const name = resolved.key.split('@')[0]!;
          found.set(name, [...(found.get(name) ?? []), `${site}:${line}`]);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return found;
}

describe('#2800: an identifier that names two strings is refused', () => {
  it('reports a local constant that shadows a top-level one', () => {
    const file = join(kernel, 'src', '__shadowing_fixture__.ts');
    sources.set(
      file,
      ts.createSourceFile(
        file,
        "const NAME = 'alpha';\nexport function wire(r: { provide(n: string): void }): void {\n  const NAME = 'beta';\n  r.provide(NAME);\n}\n",
        ts.ScriptTarget.Latest,
        true,
      ),
    );
    try {
      const resolved = resolveServiceName(file, 'NAME');
      assert.ok('problem' in resolved);
      assert.match(resolved.problem, /'NAME' names more than one string \('alpha', 'beta'\)/);
    } finally {
      sources.delete(file);
    }
  });

  it('accepts a name bound to one string', () => {
    const file = join(kernel, 'src', '__single_fixture__.ts');
    sources.set(file, ts.createSourceFile(file, "const NAME = 'alpha';\n", ts.ScriptTarget.Latest, true));
    try {
      assert.deepEqual(resolveServiceName(file, 'NAME'), { key: 'alpha' });
    } finally {
      sources.delete(file);
    }
  });
});

describe('#2707: the set of kernel-published service names is complete', () => {
  const registered = kernelRegistrations();

  it('lists every name the kernel registers', () => {
    const missing = [...registered.keys()].filter((name) => !KERNEL_PUBLISHED_SERVICE_NAMES.has(name));
    assert.deepEqual(
      missing,
      [],
      `add to KERNEL_PUBLISHED_SERVICE_NAMES: ${missing.map((n) => `${n} (${registered.get(n)?.join(', ')})`).join('; ')}`,
    );
  });

  it('lists no name the kernel does not register', () => {
    const stale = [...KERNEL_PUBLISHED_SERVICE_NAMES].filter((name) => !registered.has(name));
    assert.deepEqual(stale, []);
  });
});
