import { strict as assert } from 'node:assert';
import { dirname, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Pool } from 'pg';

import { AgentGraphStore } from '../packages/harness-agent-runtime/src/registry/agentGraphStore.js';
import { ConfigStore } from '../packages/harness-agent-runtime/src/registry/configStore.js';
import { applyCoreMigrations } from '../packages/harness-agent-runtime/src/registry/migrator.js';
import { withTransaction } from '../src/platform/transaction.js';
import { persistDiscoveredTools } from '../src/services/mcpDiscoveryPersist.js';
import { probePgTest } from './_helpers/pgTestDb.js';

/**
 * ADR 0482 — the Agent Builder's store methods join the route's step. The
 * methods that open their own transaction without one (allowlist replace,
 * skill resources) run on the step's client instead, so a failure later in
 * the step rolls their writes back too.
 */

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'agentGraphStoreStep',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const SCHEMA = `agent_graph_step_${String(process.pid)}`;

describe('AgentGraphStore in a step (pg)', { skip: !pgAvailable }, () => {
  let pool: Pool;

  before(async () => {
    const bootstrap = new Pool({ connectionString: PG_URL, max: 1 });
    await bootstrap.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await bootstrap.query(`CREATE SCHEMA ${SCHEMA}`);
    await bootstrap.end();
    pool = new Pool({ connectionString: PG_URL, max: 2, options: `-c search_path=${SCHEMA},public` });
    await applyCoreMigrations(pool, () => undefined, MIGRATIONS_DIR);
  });

  after(async () => {
    await pool?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`).catch(() => undefined);
    await pool?.end();
  });

  it('a server created with its epoch bump rolls back when the step fails', async () => {
    const graph = new AgentGraphStore(pool);
    await assert.rejects(
      withTransaction(pool, async (tx) => {
        const row = await graph.createMcpServer(
          { name: 'rolled-back', transport: 'http', endpoint: 'https://a.example/mcp', status: 'enabled' },
          tx,
        );
        await graph.bumpMcpGrantEpoch(row.id, tx);
        throw new Error('audit down');
      }),
      /audit down/,
    );
    assert.equal((await graph.listMcpServers()).some((s) => s.name === 'rolled-back'), false);
  });

  it('an allowlist replace inside a failed step keeps the old grants', async () => {
    const graph = new AgentGraphStore(pool);
    const config = new ConfigStore(pool);
    const agent = await config.createAgent({ slug: 'sales', name: 'Sales' });
    const server = await graph.createMcpServer({
      name: 'odoo', transport: 'http', endpoint: 'https://odoo.example/mcp', status: 'enabled',
    });
    await graph.applyMcpToolAllowlist({ agentId: agent.id, mcpServerId: server.id, grantRefs: ['read'], revokeIds: [] });
    const [kept] = (await graph.listAllToolGrants()).filter((g) => g.mcpServerId === server.id);
    assert.ok(kept);

    await assert.rejects(
      withTransaction(pool, async (tx) => {
        await graph.applyMcpToolAllowlist(
          { agentId: agent.id, mcpServerId: server.id, grantRefs: ['write'], revokeIds: [kept.id] },
          tx,
        );
        await graph.setMcpServerSignInMode(server.id, 'per_user', tx);
        throw new Error('audit down');
      }),
      /audit down/,
    );
    const after = (await graph.listAllToolGrants()).filter((g) => g.mcpServerId === server.id);
    assert.deepEqual(after.map((g) => g.toolRef), ['read']);
    const stored = (await graph.listMcpServers()).find((s) => s.id === server.id);
    assert.equal(stored?.signInMode, server.signInMode);
  });

  it('two steps that each revoke a grant of one server and bump its epoch both commit', async () => {
    const graph = new AgentGraphStore(pool);
    const config = new ConfigStore(pool);
    const agent = await config.createAgent({ slug: 'revokes', name: 'Revokes' });
    const server = await graph.createMcpServer({
      name: 'two-revokes', transport: 'http', endpoint: 'https://two.example/mcp', status: 'enabled',
    });
    await graph.applyMcpToolAllowlist({
      agentId: agent.id, mcpServerId: server.id, grantRefs: ['read', 'write', 'kept'], revokeIds: [],
    });
    const grants = (await graph.listAllToolGrants()).filter((g) => g.mcpServerId === server.id);
    const idOf = (toolRef: string): string => grants.find((g) => g.toolRef === toolRef)!.id;

    // Both steps have deleted their own grant before either bumps the epoch:
    // without a common first lock each bump waits on the other step's row.
    let deleted = 0;
    let bothDeleted: () => void = () => undefined;
    const proceed = new Promise<void>((resolve) => {
      bothDeleted = resolve;
    });
    const revoke = (grantId: string) =>
      withTransaction(pool, async (tx) => {
        await graph.deleteToolGrant(grantId, tx);
        deleted += 1;
        if (deleted === 2) bothDeleted();
        await Promise.race([proceed, new Promise((resolve) => setTimeout(resolve, 300))]);
        await graph.bumpMcpGrantEpoch(server.id, tx);
      });
    const results = await Promise.allSettled([revoke(idOf('read')), revoke(idOf('write'))]);
    assert.deepEqual(results.map((r) => r.status), ['fulfilled', 'fulfilled']);
    const left = (await graph.listAllToolGrants()).filter((g) => g.mcpServerId === server.id);
    assert.deepEqual(left.map((g) => g.toolRef), ['kept']);
  });

  it('two discoveries of one server that list its tools in opposite orders both commit', async () => {
    const graph = new AgentGraphStore(pool);
    const server = await graph.createMcpServer({
      name: 'two-discoveries', transport: 'http', endpoint: 'https://disc.example/mcp', status: 'enabled',
    });

    // Each step pauses after its first verdict row until the other has
    // written one too: without a common first lock each then waits on the
    // verdict row the other holds.
    let firstVerdicts = 0;
    let bothWrote: () => void = () => undefined;
    const proceed = new Promise<void>((resolve) => {
      bothWrote = resolve;
    });
    const discover = (names: readonly string[]) =>
      withTransaction(pool, async (tx) => {
        let written = 0;
        await persistDiscoveredTools(
          {
            lockServer: (id) => graph.lockMcpServer(id, tx),
            upsertMcpToolVerdict: async (verdict) => {
              await graph.upsertMcpToolVerdict(verdict, tx);
              written += 1;
              if (written > 1) return;
              firstVerdicts += 1;
              if (firstVerdicts === 2) bothWrote();
              await Promise.race([proceed, new Promise((resolve) => setTimeout(resolve, 300))]);
            },
            pruneMcpToolVerdicts: (id, keep) => graph.pruneMcpToolVerdicts(id, keep, tx),
            setMcpDiscoveredTools: (id, list) => graph.setMcpDiscoveredTools(id, list, tx),
          },
          { id: server.id, discoveredTools: [] },
          names.map((name) => ({ name, description: name, inputSchema: { type: 'object' } })),
        );
      });
    const results = await Promise.allSettled([discover(['read', 'write']), discover(['write', 'read'])]);
    assert.deepEqual(results.map((r) => r.status), ['fulfilled', 'fulfilled']);
    const stored = (await graph.listMcpServers()).find((s) => s.id === server.id);
    assert.deepEqual((stored?.discoveredTools ?? []).map((t) => (t as { name: string }).name), ['read', 'write']);
  });

  it('a delete step reads the authorizations behind the server lock, and one stored meanwhile is refused', async () => {
    const graph = new AgentGraphStore(pool);
    const server = await graph.createMcpServer({
      name: 'deleted-with-tokens', transport: 'http', endpoint: 'https://tok.example/mcp', status: 'enabled',
    });
    const token = (userKey: string) => ({
      serverId: server.id,
      userKey,
      accessTokenRef: `token/${server.id}/${userKey}/access`,
      refreshTokenRef: null,
      expiresAt: null,
      scopes: null,
    });
    await graph.upsertMcpOAuthToken(token('alice'));

    let late: Promise<PromiseSettledResult<void>> | undefined;
    const read = await withTransaction(pool, async (tx) => {
      assert.equal(await graph.lockMcpServer(server.id, tx), true);
      const rows = [];
      for (const userKey of await graph.listMcpOAuthTokenUserKeys(server.id, tx)) {
        rows.push(await graph.getMcpOAuthToken(server.id, userKey, tx));
      }
      // A Connect that finishes now waits for the server row.
      late = graph.upsertMcpOAuthToken(token('late')).then(
        () => ({ status: 'fulfilled' as const, value: undefined }),
        (reason: unknown) => ({ status: 'rejected' as const, reason }),
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      await graph.deleteMcpServer(server.id, tx);
      return rows;
    });
    assert.deepEqual(read.map((row) => row?.userKey), ['alice']);
    assert.equal((await late)?.status, 'rejected', 'no authorization the step did not read was stored');
    assert.deepEqual(await graph.listMcpOAuthTokenUserKeys(server.id), []);
  });

  it('a server takes the id it is handed with its headers and schema, and one of its own without', async () => {
    const graph = new AgentGraphStore(pool);
    const id = '5b9d2e63-4c2f-4d69-8e66-1a2b3c4d5e6f';
    const handed = await graph.createMcpServer({
      id,
      name: 'handed-id',
      transport: 'http',
      endpoint: 'https://handed.example/mcp',
      headers: { 'X-Api-Key': '{header_x_api_key}' },
      configSchema: [{ key: 'header_x_api_key', label: 'X-Api-Key', type: 'string', secret: true, required: true }],
    });
    assert.equal(handed.id, id);
    assert.deepEqual(handed.headers, { 'X-Api-Key': '{header_x_api_key}' });
    assert.deepEqual(handed.configSchema.map((f) => f.key), ['header_x_api_key']);
    const own = await graph.createMcpServer({ name: 'own-id', transport: 'http', endpoint: 'https://own.example/mcp' });
    assert.notEqual(own.id, id);
  });

  it('a source takes the id it is handed, and one of its own without', async () => {
    const graph = new AgentGraphStore(pool);
    const id = '7a0c1f52-3b1e-4c58-9d55-0f1f2a3b4c5d';
    const handed = await graph.createMcpSource({ name: 'handed', url: 'https://a.example', authKind: 'bearer', id });
    assert.equal(handed.id, id);
    const own = await graph.createMcpSource({ name: 'own', url: 'https://b.example' });
    assert.match(own.id, /^[0-9a-f-]{36}$/);
    assert.notEqual(own.id, id);
  });

  it('skill resources replaced inside a failed step stay as they were', async () => {
    const graph = new AgentGraphStore(pool);
    const skill = await graph.upsertSkill({ slug: 'step-skill', name: 'Step', body: 'b', frontmatter: {} });
    await graph.replaceSkillResources(skill.id, [{ name: 'a.md', content: 'old' }]);
    await assert.rejects(
      withTransaction(pool, async (tx) => {
        await graph.replaceSkillResources(skill.id, [{ name: 'b.md', content: 'new' }], tx);
        throw new Error('audit down');
      }),
      /audit down/,
    );
    const resources = await graph.listSkillResources(skill.id);
    assert.deepEqual(resources.map((r) => [r.name, r.content]), [['a.md', 'old']]);
  });
});
