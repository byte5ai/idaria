#!/usr/bin/env node
/**
 * The HTTP routes of the kernel, read from the source.
 *
 * WHY
 * ---
 * `docs/upgrading.md` tells every API client which paths a release renamed.
 * A list written by hand was wrong twice in one release (it named routes of
 * the bearer-token surface `/api/admin` as moved, and missed routes that
 * did move). The list is now generated from two source trees with this
 * script, and `test/upgradingRenamedRoutes.test.ts` checks the documented
 * paths against the routes of the tree it runs in.
 *
 * HOW
 * ---
 * Static, no boot: every `x.use('/api…', …, router)` in `src/` is a mount.
 * Its last argument is followed to the file that builds the router (an
 * imported factory, or a local constant initialised by one), and every
 * `router.get|post|put|patch|delete|all('/…')` of that file is a route under
 * the mount, as are the routers that file mounts in turn. A mount whose
 * router cannot be followed (a property of an object, a router from a
 * workspace package) is listed as `MOUNT <path>` only and reported as
 * unresolved, so a gap is visible instead of silent.
 *
 * Usage:
 *   node scripts/http-routes.mjs [src-dir]          # one line per route
 *
 * To compare two releases, run it on a checkout of each (`git archive <ref>
 * middleware/src | tar -x -C <dir>`) and diff the output.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

/**
 * @param {string} srcDir absolute path of a `middleware/src` tree
 * @returns {{ routes: string[], unresolved: string[] }} `METHOD /path` and `MOUNT /path` lines, sorted
 */
export function listHttpRoutes(srcDir) {
  const root = resolve(srcDir);
  const METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'all']);
  function walk(d, out = []) {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      if (statSync(p).isDirectory()) walk(p, out);
      else if (p.endsWith('.ts') && !p.endsWith('.d.ts')) out.push(p);
    }
    return out;
  }
  const files = walk(root);
  const parsed = new Map();
  const sf = (f) => {
    if (!parsed.has(f))
      parsed.set(f, ts.createSourceFile(f, readFileSync(f, 'utf8'), ts.ScriptTarget.Latest, true));
    return parsed.get(f);
  };
  const lit = (n) =>
    n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) ? n.text : null;
  // per file: routes [{method,path}], subuses [{path, target}], imports name->file, decl name->initializer
  function info(f) {
    const s = sf(f);
    const routes = [];
    const uses = [];
    const imports = new Map();
    const decls = new Map();
    const visit = (n) => {
      if (ts.isImportDeclaration(n) && n.importClause && lit(n.moduleSpecifier)?.startsWith('.')) {
        const spec = lit(n.moduleSpecifier).replace(/\.js$/, '');
        let target = resolve(dirname(f), spec + '.ts');
        if (!existsSync(target)) target = resolve(dirname(f), spec, 'index.ts');
        const nb = n.importClause.namedBindings;
        if (nb && ts.isNamedImports(nb))
          for (const el of nb.elements) imports.set(el.name.text, target);
        if (n.importClause.name) imports.set(n.importClause.name.text, target);
      }
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer)
        decls.set(n.name.text, n.initializer);
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
        const m = n.expression.name.text;
        const p = lit(n.arguments[0]);
        if (METHODS.has(m) && p !== null && p.startsWith('/'))
          routes.push({ method: m.toUpperCase(), path: p });
        if (m === 'use') {
          const last = n.arguments[n.arguments.length - 1];
          if (p !== null && p.startsWith('/'))
            uses.push({
              path: p,
              target: last,
              line: s.getLineAndCharacterOfPosition(n.getStart()).line + 1,
            });
          else if (n.arguments.length >= 1 && !p)
            uses.push({
              path: '',
              target: last,
              line: s.getLineAndCharacterOfPosition(n.getStart()).line + 1,
            });
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(s);
    return { routes, uses, imports, decls };
  }
  const cache = new Map();
  const I = (f) => {
    if (!cache.has(f)) cache.set(f, info(f));
    return cache.get(f);
  };
  function targetFile(f, node, depth = 0) {
    if (!node || depth > 4) return null;
    const inf = I(f);
    if (ts.isCallExpression(node)) return targetFile(f, node.expression, depth + 1);
    if (ts.isIdentifier(node)) {
      if (inf.imports.has(node.text)) return inf.imports.get(node.text);
      if (inf.decls.has(node.text)) return targetFile(f, inf.decls.get(node.text), depth + 1);
      return null;
    }
    if (ts.isPropertyAccessExpression(node)) return targetFile(f, node.expression, depth + 1);
    if (ts.isAwaitExpression(node) || ts.isParenthesizedExpression(node) || ts.isAsExpression(node))
      return targetFile(f, node.expression, depth + 1);
    return null;
  }
  const out = new Set();
  const unresolved = [];
  function expand(file, prefix, seen) {
    if (!file || !existsSync(file) || seen.has(file + prefix)) return;
    seen.add(file + prefix);
    const inf = I(file);
    for (const r of inf.routes)
      out.add(`${r.method} ${(prefix + r.path).replace(/\/+$/, '') || '/'}`);
    for (const u of inf.uses) {
      const t = targetFile(file, u.target);
      if (t && t !== file) expand(t, prefix + u.path, seen);
    }
  }
  for (const f of files) {
    const inf = I(f);
    for (const u of inf.uses) {
      if (!u.path.startsWith('/api')) continue;
      out.add(`MOUNT ${u.path}`);
      const t = targetFile(f, u.target);
      if (!t || t === f) {
        unresolved.push(`${u.path} (${f.slice(root.length + 1)}:${String(u.line)})`);
        continue;
      }
      expand(t, u.path, new Set());
    }
    for (const r of inf.routes) if (r.path.startsWith('/api')) out.add(`${r.method} ${r.path}`);
  }
  return { routes: [...out].sort(), unresolved };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const here = dirname(fileURLToPath(import.meta.url));
  const { routes, unresolved } = listHttpRoutes(process.argv[2] ?? join(here, '..', 'src'));
  process.stdout.write(`${routes.join('\n')}\n`);
  if (unresolved.length > 0)
    process.stderr.write(`mounts whose router could not be followed:\n${unresolved.join('\n')}\n`);
}
