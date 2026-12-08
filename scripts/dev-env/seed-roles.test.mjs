// Run: node --test scripts/dev-env/seed-roles.test.mjs
// Checks the seed's role groups against an in-memory fake client (no kernel,
// nothing on idaria-dev).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { KernelError } from './kernel-client.mjs';
import { ROLE_GROUPS, ensureRoleGroups } from './seed-roles.mjs';

function fakeKernel() {
  const roles = new Map();
  const calls = [];
  return {
    roles,
    calls,
    async post(path, body) {
      calls.push({ path, body });
      if (path.endsWith('/roles')) {
        if (roles.has(body.key)) throw new KernelError('POST', path, 409, { code: 'conductor.role_exists' });
        roles.set(body.key, new Set());
        return { ok: true };
      }
      const key = decodeURIComponent(path.split('/').at(-2));
      roles.get(key).add(body.holderId);
      return { holders: [...roles.get(key)] };
    },
  };
}

test('every role:<key> the seed agents name has a group', () => {
  const named = [...readFileSync(new URL('./seed.mjs', import.meta.url), 'utf8').matchAll(/'role:([a-z0-9_-]+)'/g)].map((m) => m[1]);
  assert.ok(named.length >= 3);
  for (const key of named) assert.ok(ROLE_GROUPS.some((g) => g.key === key), `no group for role:${key}`);
});

test('creates groups with canonical members, the admin included, and is idempotent', async () => {
  const k = fakeKernel();
  await ensureRoleGroups(k, () => {}, 'Admin@Dev.Local');
  await ensureRoleGroups(k, () => {}, 'Admin@Dev.Local');
  for (const group of ROLE_GROUPS) {
    const holders = k.roles.get(group.key);
    assert.ok(holders.has('user:admin@dev.local'));
    assert.equal(holders.size, group.members.length + 1);
    for (const h of holders) assert.equal(h, h.toLowerCase());
  }
});
