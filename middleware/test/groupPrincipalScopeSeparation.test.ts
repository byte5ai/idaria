import { strict as assert } from 'node:assert';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

import {
  formatPrincipal,
  formatSessionScope,
  parsePrincipal,
  parseSessionScope,
  turnPrincipal,
} from '../packages/harness-channel-sdk/src/index.js';

// ADR 0463 — since the cut, two wire forms start with `group:`:
//
//   - a principal, `group:<key>`: a Conductor group an administrator keeps
//     (`parsePrincipal`, stored in availability and access-scope bindings);
//   - a scope id, `group:<groupRef>`: the owner scope of a skill, a Teams team
//     (`parseSessionScope`, stored in `skills.owner_scope`).
//
// They are kept apart by their type and by where the string lives, not by the
// prefix. These tests pin the three facts ADR 0463 rests on: the parsers give
// different types, no module reads one string with both parsers, and a sender
// never presents a `group:` principal.

const HERE = dirname(fileURLToPath(import.meta.url));
const MIDDLEWARE = join(HERE, '..');

function sources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!['node_modules', 'dist', 'test'].includes(entry.name)) sources(join(dir, entry.name), out);
    } else if (/\.tsx?$/.test(entry.name)) {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

describe('ADR 0463 — a group principal and a group scope never meet', () => {
  it('the same string parses to two types with no field in common but kind', () => {
    const principal = parsePrincipal('group:sales');
    const scope = parseSessionScope('group:sales');
    assert.deepEqual(principal, { kind: 'group', groupKey: 'sales' });
    assert.deepEqual(scope, { kind: 'group', groupRef: 'sales' });
    assert.equal('groupRef' in (principal as object), false);
    assert.equal('groupKey' in scope, false);
    // Each formatter writes its own type back; neither accepts the other's value.
    assert.equal(formatPrincipal(principal!), 'group:sales');
    assert.equal(formatSessionScope(scope), 'group:sales');
  });

  it('a user principal is no scope prefix, a personal scope is no principal', () => {
    assert.equal(parseSessionScope('user:ann@example.com').kind, 'conversation');
    assert.equal(parsePrincipal('personal:ann'), undefined);
    assert.equal(parsePrincipal('org:acme'), undefined);
  });

  it('no module reads a string with both parsers', () => {
    const both = [join(MIDDLEWARE, 'src'), join(MIDDLEWARE, 'packages')]
      .flatMap((root) => sources(root))
      .filter((path) => !path.endsWith('harness-channel-sdk/src/index.ts'))
      .filter((path) => {
        const text = readFileSync(path, 'utf8');
        return /\bparsePrincipal\(/.test(text) && /\bparseSessionScope\(/.test(text);
      })
      .map((path) => relative(MIDDLEWARE, path));
    assert.deepEqual(both, [], 'a module that needs both parsers must keep the two strings in two typed fields');
  });

  it('the routing principal of a sender is always a user', () => {
    const sender = { kind: 'teams-aad', id: 'A1', email: 'Ann@Example.com' };
    assert.equal(turnPrincipal(sender), 'user:ann@example.com');
    // A group principal on the origin is not taken as the sender's own.
    assert.equal(turnPrincipal(sender, { kind: 'group', groupKey: 'sales' }), 'user:ann@example.com');
  });
});
