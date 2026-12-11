// Run: node --test scripts/dev-env/seed-groups.test.mjs
// Checks the seed's groups against an in-memory fake client (no kernel,
// nothing on idaria-dev).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { KernelError } from './kernel-client.mjs';
import { SEED_GROUPS, ensureGroups } from './seed-groups.mjs';

function fakeKernel() {
  const groups = new Map();
  const calls = [];
  return {
    groups,
    calls,
    async post(path, body) {
      calls.push({ path, body });
      if (path.endsWith('/groups')) {
        if (groups.has(body.key)) throw new KernelError('POST', path, 409, { code: 'conductor.group_exists' });
        groups.set(body.key, new Set());
        return { ok: true };
      }
      const key = decodeURIComponent(path.split('/').at(-2));
      groups.get(key).add(body.memberId);
      return { members: [...groups.get(key)] };
    },
  };
}

test('every group:<key> the seed agents name has a group', () => {
  const named = [...readFileSync(new URL('./seed.mjs', import.meta.url), 'utf8').matchAll(/'group:([a-z0-9_-]+)'/g)].map((m) => m[1]);
  assert.ok(named.length >= 3);
  for (const key of named) assert.ok(SEED_GROUPS.some((g) => g.key === key), `no group for group:${key}`);
});

test('creates groups with canonical members, the admin included, and is idempotent', async () => {
  const k = fakeKernel();
  await ensureGroups(k, () => {}, 'Admin@Dev.Local');
  await ensureGroups(k, () => {}, 'Admin@Dev.Local');
  for (const group of SEED_GROUPS) {
    const members = k.groups.get(group.key);
    assert.ok(members.has('user:admin@dev.local'));
    assert.equal(members.size, group.members.length + 1);
    for (const h of members) assert.equal(h, h.toLowerCase());
  }
});
