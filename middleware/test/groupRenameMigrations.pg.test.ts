import { strict as assert } from 'node:assert';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';

import { Client, Pool } from 'pg';

import { runConductorMigrations } from '../src/conductor/migrator.js';
import { probePgTest } from './_helpers/pgTestDb.js';

// ADR 0463 — the two migrations that turn `role` into `group` (core 0154,
// Conductor 0023), run against data in the shape the files before them wrote.
//
// Each series is applied into a schema of its own (search_path), from the
// real files up to the one before the rename, so the old shape is the one
// production has and not a copy typed into this test. The schema is dropped
// at the end; nothing outside it is touched.

const HERE = dirname(fileURLToPath(import.meta.url));
const CORE_DIR = join(HERE, '../migrations');
const CONDUCTOR_DIR = join(HERE, '../src/conductor/migrations');
const CORE_FILE = '0154_group_principals.sql';
const CONDUCTOR_FILE = '0023_groups.sql';

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'groupRenameMigrations',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

function filesBefore(dir: string, file: string): string[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.sql') && f < file)
    .sort();
}

async function inFreshSchema(run: (db: Client) => Promise<void>): Promise<void> {
  const schema = `grp_mig_${randomBytes(6).toString('hex')}`;
  const db = new Client({ connectionString: PG_URL });
  await db.connect();
  try {
    await db.query(`CREATE SCHEMA ${schema}`);
    // The schema alone: with `public` behind it, the renames would see the tables
    // of other suites and take their own for done.
    await db.query(`SET search_path TO ${schema}`);
    await run(db);
  } finally {
    await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => undefined);
    await db.end();
  }
}

async function applyAll(db: Client, dir: string, files: readonly string[]): Promise<void> {
  for (const file of files) await db.query(readFileSync(join(dir, file), 'utf8'));
}

async function relationExists(db: Client, name: string): Promise<boolean> {
  const r = await db.query<{ oid: string | null }>('SELECT to_regclass($1)::text AS oid', [name]);
  return r.rows[0]?.oid !== null;
}

async function columnsOf(db: Client, table: string): Promise<string[]> {
  const r = await db.query<{ attname: string }>(
    `SELECT attname FROM pg_attribute
      WHERE attrelid = to_regclass($1) AND attnum > 0 AND NOT attisdropped ORDER BY attnum`,
    [table],
  );
  return r.rows.map((row) => row.attname);
}

// Today's fixture graph and a bundled template, turned back into the shape the
// kernel wrote before ADR 0463. The migration must give back today's files.
interface GraphLike {
  steps: { id: string; human?: { principal: { kind: string; ref: string } } }[];
}
interface ManifestLike {
  graph: GraphLike;
  slots: Record<string, unknown>;
}

const NEW_GRAPH = JSON.parse(
  readFileSync(join(HERE, '../packages/conductor-core/fixtures/valid-release-signoff.json'), 'utf8'),
) as GraphLike;
const NEW_MANIFEST = JSON.parse(
  readFileSync(join(HERE, '../src/conductor/templates/expense-approval.json'), 'utf8'),
) as ManifestLike;

function toOldGraph(graph: GraphLike): GraphLike {
  const old = structuredClone(graph);
  for (const step of old.steps) {
    const principal = step.human?.principal;
    if (principal?.kind !== 'group') continue;
    principal.kind = 'role';
    principal.ref = principal.ref.replace(/^slot:group:/, 'slot:role:');
  }
  return old;
}

function toOldManifest(manifest: ManifestLike): ManifestLike {
  const { groups, ...otherSlots } = manifest.slots;
  return { ...structuredClone(manifest), graph: toOldGraph(manifest.graph), slots: { ...otherSlots, roles: groups } };
}

const OLD_GRAPH = toOldGraph(NEW_GRAPH);
const OLD_MANIFEST = toOldManifest(NEW_MANIFEST);
const GROUP_STEP = NEW_GRAPH.steps.find((step) => step.human?.principal.kind === 'group');

describe('ADR 0463 — Conductor migration 0023 against role-shaped data (pg)', { skip: !pgAvailable }, () => {
  const rename = readFileSync(join(CONDUCTOR_DIR, CONDUCTOR_FILE), 'utf8');

  async function seedOldShape(db: Client): Promise<{ workflowId: string; runId: string }> {
    await db.query(`INSERT INTO conductor_roles (key, label) VALUES ('approvers', 'Approvers'), ('Head-Of-Sales', 'Sales')`);
    await db.query(
      `INSERT INTO conductor_role_assignments (role_key, holder_id) VALUES ('approvers', 'ann@example.com'), ('approvers', 'ben@example.com')`,
    );
    const wf = await db.query<{ id: string }>(
      `INSERT INTO conductor_workflows (slug, name) VALUES ('sign-off', 'Sign-off') RETURNING id`,
    );
    const workflowId = wf.rows[0]!.id;
    const version = await db.query<{ id: string }>(
      `INSERT INTO conductor_workflow_versions (workflow_id, version, graph) VALUES ($1, 1, $2) RETURNING id`,
      [workflowId, JSON.stringify(OLD_GRAPH)],
    );
    await db.query(`INSERT INTO conductor_workflow_drafts (workflow_id, graph) VALUES ($1, $2)`, [
      workflowId,
      JSON.stringify(OLD_GRAPH),
    ]);
    await db.query(`INSERT INTO conductor_templates (id, created_by) VALUES ('expense', 'ann')`);
    await db.query(`INSERT INTO conductor_template_versions (template_id, version, manifest) VALUES ('expense', 1, $1)`, [
      JSON.stringify(OLD_MANIFEST),
    ]);
    const run = await db.query<{ id: string }>(
      `INSERT INTO conductor_runs (workflow_version_id, status, trigger_kind, error_code)
       VALUES ($1, 'failed', 'manual', 'no_role_holder') RETURNING id`,
      [version.rows[0]!.id],
    );
    const runId = run.rows[0]!.id;
    await db.query(
      `INSERT INTO conductor_run_steps (run_id, step_id, seq, actor, error_code)
       VALUES ($1, 'sign', 0, '{"kind":"human","noHolder":true}', 'no_role_holder')`,
      [runId],
    );
    await db.query(
      `INSERT INTO conductor_awaits (run_id, step_id, principal_kind, principal_ref, channel_type, message)
       VALUES ($1, 'sign', 'role', 'approvers', 'teams', 'ok?'),
              ($1, 'tell', 'user', 'ann@example.com', 'teams', 'fyi'),
              ($1, 'tick', 'timer', 'tick', 'timer', '')`,
      [runId],
    );
    await db.query(
      `INSERT INTO conductor_ephemeral_attachments (agent_slug, channel_type, channel_key, role_key, expires_at)
       VALUES ('facilitator', 'teams', 'conv-1', 'approvers', now() + interval '1 day')`,
    );
    return { workflowId, runId };
  }

  async function assertNewShape(db: Client, ids: { workflowId: string; runId: string }): Promise<void> {
    for (const gone of ['conductor_roles', 'conductor_role_assignments', 'conductor_role_assignments_role_idx']) {
      assert.equal(await relationExists(db, gone), false, `${gone} is gone`);
    }
    assert.equal(await relationExists(db, 'conductor_group_members_group_idx'), true);

    const groups = await db.query<{ key: string }>('SELECT key FROM conductor_groups ORDER BY key');
    assert.deepEqual(groups.rows.map((r) => r.key).sort(), ['Head-Of-Sales', 'approvers'], 'keys keep their case');
    const members = await db.query<{ group_key: string; member_id: string }>(
      'SELECT group_key, member_id FROM conductor_group_members ORDER BY member_id',
    );
    assert.deepEqual(members.rows, [
      { group_key: 'approvers', member_id: 'ann@example.com' },
      { group_key: 'approvers', member_id: 'ben@example.com' },
    ]);
    const memberColumns = await columnsOf(db, 'conductor_group_members');
    assert.ok(!memberColumns.includes('role_key') && !memberColumns.includes('holder_id'));
    assert.ok((await columnsOf(db, 'conductor_ephemeral_attachments')).includes('group_key'));
    assert.ok(!(await columnsOf(db, 'conductor_ephemeral_attachments')).includes('role_key'));

    const constraints = await db.query<{ conname: string }>(
      `SELECT conname FROM pg_constraint
        WHERE conrelid IN (to_regclass('conductor_groups'), to_regclass('conductor_group_members')) ORDER BY conname`,
    );
    assert.deepEqual(
      constraints.rows.map((r) => r.conname),
      ['conductor_group_members_group_key_fkey', 'conductor_group_members_pkey', 'conductor_groups_pkey'],
    );
    const triggers = await db.query<{ tgname: string }>(
      `SELECT tgname FROM pg_trigger WHERE tgrelid = to_regclass('conductor_group_members') AND NOT tgisinternal`,
    );
    assert.deepEqual(triggers.rows.map((r) => r.tgname), ['conductor_group_changed_trg']);
    const fn = await db.query<{ proname: string }>(
      `SELECT proname FROM pg_proc WHERE pronamespace = current_schema()::regnamespace
          AND proname IN ('conductor_notify_role_changed', 'conductor_notify_group_changed', 'conductor_0023_group_graph')`,
    );
    assert.deepEqual(fn.rows.map((r) => r.proname), ['conductor_notify_group_changed']);

    const awaits = await db.query<{ step_id: string; principal_kind: string }>(
      'SELECT step_id, principal_kind FROM conductor_awaits WHERE run_id = $1 ORDER BY step_id',
      [ids.runId],
    );
    assert.deepEqual(awaits.rows, [
      { step_id: 'sign', principal_kind: 'group' },
      { step_id: 'tell', principal_kind: 'user' },
      { step_id: 'tick', principal_kind: 'timer' },
    ]);
    await assert.rejects(
      db.query(`UPDATE conductor_awaits SET principal_kind = 'role' WHERE run_id = $1 AND step_id = 'tell'`, [ids.runId]),
      /conductor_awaits_principal_kind_check/,
    );

    const run = await db.query<{ error_code: string }>('SELECT error_code FROM conductor_runs WHERE id = $1', [ids.runId]);
    assert.equal(run.rows[0]?.error_code, 'no_group_member');
    const step = await db.query<{ error_code: string; actor: unknown }>(
      'SELECT error_code, actor FROM conductor_run_steps WHERE run_id = $1',
      [ids.runId],
    );
    assert.equal(step.rows[0]?.error_code, 'no_group_member');
    assert.deepEqual(step.rows[0]?.actor, { kind: 'human', noHolder: true }, 'the actor blob is a record, not rewritten');

    for (const table of ['conductor_workflow_versions', 'conductor_workflow_drafts']) {
      const r = await db.query<{ graph: unknown }>(`SELECT graph FROM ${table} WHERE workflow_id = $1`, [ids.workflowId]);
      assert.deepEqual(r.rows[0]?.graph, NEW_GRAPH, `${table}: only the group principal changes, step order stays`);
    }
    // The in-use check of `deleteGroup` finds the reference under the new kind.
    const inUse = await db.query<{ n: string }>(
      `SELECT count(*) AS n FROM conductor_workflow_versions WHERE graph->'steps' @> $1::jsonb`,
      [JSON.stringify([{ human: { principal: { kind: 'group', ref: GROUP_STEP!.human!.principal.ref } } }])],
    );
    assert.equal(Number(inUse.rows[0]?.n), 1);

    const manifest = await db.query<{ manifest: unknown }>(
      `SELECT manifest FROM conductor_template_versions WHERE template_id = 'expense'`,
    );
    assert.deepEqual(manifest.rows[0]?.manifest, NEW_MANIFEST, 'the stored manifest is the bundled template of today');
  }

  it('renames tables, columns and the trigger and rewrites kinds, codes, graphs and manifests', async () => {
    await inFreshSchema(async (db) => {
      await applyAll(db, CONDUCTOR_DIR, filesBefore(CONDUCTOR_DIR, CONDUCTOR_FILE));
      const ids = await seedOldShape(db);
      await db.query(rename);
      await assertNewShape(db, ids);
      // A second run changes nothing (the schema CI applies every file twice).
      await db.query(rename);
      await assertNewShape(db, ids);
    });
  });

  it('the rewritten manifest and graph are what the kernel validates today', async () => {
    const { checkTemplateManifest, validate } = await import('@idaria/conductor-core');
    await inFreshSchema(async (db) => {
      await applyAll(db, CONDUCTOR_DIR, filesBefore(CONDUCTOR_DIR, CONDUCTOR_FILE));
      const ids = await seedOldShape(db);
      await db.query(rename);
      const graph = await db.query<{ graph: never }>('SELECT graph FROM conductor_workflow_versions WHERE workflow_id = $1', [
        ids.workflowId,
      ]);
      assert.deepEqual(validate(graph.rows[0]!.graph).errors, []);
      const manifest = await db.query<{ manifest: never }>(`SELECT manifest FROM conductor_template_versions`);
      assert.deepEqual(checkTemplateManifest(manifest.rows[0]!.manifest).errors, []);
      // The old shape, as stored before the migration, is refused by name.
      assert.deepEqual(
        validate(OLD_GRAPH as never).errors.map((e) => e.code),
        ['retired_principal_kind'],
      );
      assert.ok(
        checkTemplateManifest(OLD_MANIFEST as never).errors.some((e) => e.code === 'template_retired_slot_kind'),
      );
    });
  });

  // The slug `groups` became a reserved route segment. No version of the
  // kernel can change a slug, so the migration must never stop on one.
  describe('a workflow with the slug "groups"', () => {
    const CHAIN_GRAPH = (source: string) => ({
      entryStepId: 'a',
      triggers: [
        { id: 'manual', kind: 'manual' },
        { id: 'after', kind: 'workflow', sourceWorkflows: ['sign-off', source, 'other'], outcomes: ['completed'] },
      ],
      steps: [{ id: 'a', kind: 'end' }],
    });

    async function slugs(db: Client): Promise<string[]> {
      const r = await db.query<{ slug: string }>('SELECT slug FROM conductor_workflows');
      return r.rows.map((row) => row.slug).sort();
    }

    function notices(db: Client): string[] {
      const seen: string[] = [];
      db.on('notice', (n) => seen.push(n.message ?? ''));
      return seen;
    }

    it('a removed one is left alone and does not stop the migration', async () => {
      await inFreshSchema(async (db) => {
        await applyAll(db, CONDUCTOR_DIR, filesBefore(CONDUCTOR_DIR, CONDUCTOR_FILE));
        await seedOldShape(db);
        await db.query(`INSERT INTO conductor_workflows (slug, name, reaped_at) VALUES ('groups', 'Groups', now())`);
        const seen = notices(db);
        await db.query(rename);
        assert.equal(await relationExists(db, 'conductor_groups'), true, 'the rename ran');
        assert.deepEqual(await slugs(db), ['groups', 'sign-off']);
        assert.deepEqual(seen.filter((m) => m.startsWith('conductor.')), []);
      });
    });

    it('a live one gets the slug groups-workflow, triggers that name it follow, and a notice says so', async () => {
      await inFreshSchema(async (db) => {
        await applyAll(db, CONDUCTOR_DIR, filesBefore(CONDUCTOR_DIR, CONDUCTOR_FILE));
        const ids = await seedOldShape(db);
        const taken = await db.query<{ id: string }>(
          `INSERT INTO conductor_workflows (slug, name) VALUES ('groups', 'Groups') RETURNING id`,
        );
        const groupsId = taken.rows[0]!.id;
        const version = await db.query<{ id: string }>(
          `INSERT INTO conductor_workflow_versions (workflow_id, version, graph) VALUES ($1, 1, $2) RETURNING id`,
          [groupsId, JSON.stringify({ entryStepId: 'a', triggers: [{ id: 'manual', kind: 'manual' }], steps: [{ id: 'a', kind: 'end' }] })],
        );
        await db.query(`INSERT INTO conductor_runs (workflow_version_id, status, trigger_kind) VALUES ($1, 'completed', 'manual')`, [
          version.rows[0]!.id,
        ]);
        // Another workflow starts when a run of `groups` ends: published and as a draft.
        const follower = await db.query<{ id: string }>(
          `INSERT INTO conductor_workflows (slug, name) VALUES ('follow-up', 'Follow-up') RETURNING id`,
        );
        await db.query(`INSERT INTO conductor_workflow_versions (workflow_id, version, graph) VALUES ($1, 1, $2)`, [
          follower.rows[0]!.id,
          JSON.stringify(CHAIN_GRAPH('groups')),
        ]);
        await db.query(`INSERT INTO conductor_workflow_drafts (workflow_id, graph) VALUES ($1, $2)`, [
          follower.rows[0]!.id,
          JSON.stringify(CHAIN_GRAPH('groups')),
        ]);

        const seen = notices(db);
        await db.query(rename);

        assert.deepEqual(await slugs(db), ['follow-up', 'groups-workflow', 'sign-off']);
        const renamed = await db.query<{ id: string }>(`SELECT id FROM conductor_workflows WHERE slug = 'groups-workflow'`);
        assert.equal(renamed.rows[0]?.id, groupsId, 'the same workflow, with its versions and runs');
        const runs = await db.query<{ n: string }>(
          `SELECT count(*)::text AS n FROM conductor_runs r JOIN conductor_workflow_versions v ON v.id = r.workflow_version_id WHERE v.workflow_id = $1`,
          [groupsId],
        );
        assert.equal(runs.rows[0]?.n, '1');

        for (const table of ['conductor_workflow_versions', 'conductor_workflow_drafts']) {
          const g = await db.query<{ graph: ReturnType<typeof CHAIN_GRAPH> }>(
            `SELECT graph FROM ${table} WHERE workflow_id = $1`,
            [follower.rows[0]!.id],
          );
          assert.deepEqual(g.rows[0]?.graph, CHAIN_GRAPH('groups-workflow'), `${table}: the trigger names the new slug, order kept`);
        }
        // The rest of the migration ran over the same data.
        const signOff = await db.query<{ graph: GraphLike }>('SELECT graph FROM conductor_workflow_versions WHERE workflow_id = $1', [
          ids.workflowId,
        ]);
        assert.equal(signOff.rows[0]?.graph.steps.find((st) => st.human)?.human?.principal.kind, 'group');

        const named = seen.filter((m) => m.startsWith('conductor.reserved_slug_renamed: '));
        assert.equal(named.length, 1, seen.join('\n'));
        assert.ok(named[0]?.includes(groupsId) && named[0].includes('"groups"') && named[0].includes('"groups-workflow"'), named[0]);

        // A second run finds nothing to rename.
        const again = notices(db);
        await db.query(rename);
        assert.deepEqual(await slugs(db), ['follow-up', 'groups-workflow', 'sign-off']);
        assert.deepEqual(again.filter((m) => m.startsWith('conductor.')), []);
      });
    });

    it('takes the next free number when groups-workflow is taken, also by a removed workflow and in another case', async () => {
      await inFreshSchema(async (db) => {
        await applyAll(db, CONDUCTOR_DIR, filesBefore(CONDUCTOR_DIR, CONDUCTOR_FILE));
        await db.query(
          `INSERT INTO conductor_workflows (slug, name, reaped_at) VALUES
             ('Groups', 'Groups', NULL),
             ('groups-workflow', 'Taken', NULL),
             ('Groups-Workflow-2', 'Removed', now())`,
        );
        await db.query(rename);
        assert.deepEqual(await slugs(db), ['Groups-Workflow-2', 'groups-workflow', 'groups-workflow-3']);
      });
    });

    it('the migrator writes the rename to the boot log', async () => {
      const schema = `grp_mig_${randomBytes(6).toString('hex')}`;
      const pool = new Pool({ connectionString: PG_URL, options: `-c search_path=${schema}`, max: 1 });
      try {
        await pool.query(`CREATE SCHEMA ${schema}`);
        const before = filesBefore(CONDUCTOR_DIR, CONDUCTOR_FILE);
        for (const file of before) await pool.query(readFileSync(join(CONDUCTOR_DIR, file), 'utf8'));
        // The ledger as a kernel of the previous version left it.
        await pool.query(`CREATE TABLE _conductor_migrations (id TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
        for (const file of before) await pool.query('INSERT INTO _conductor_migrations (id) VALUES ($1)', [file]);
        const wf = await pool.query<{ id: string }>(`INSERT INTO conductor_workflows (slug, name) VALUES ('groups', 'Groups') RETURNING id`);

        const log: string[] = [];
        await runConductorMigrations(pool, (m) => log.push(m));

        const line = log.find((m) => m.includes('conductor.reserved_slug_renamed'));
        assert.ok(line, log.join('\n'));
        assert.match(line, /^\[conductor\] migration 0023_groups\.sql: conductor\.reserved_slug_renamed: workflow /);
        assert.ok(line.includes(wf.rows[0]!.id) && line.includes('"groups-workflow"'));
        assert.equal(log.some((m) => /already exists, skipping/.test(m)), false, "Postgres' own notices stay out of the log");
        const slug = await pool.query<{ slug: string }>('SELECT slug FROM conductor_workflows');
        assert.deepEqual(slug.rows.map((r) => r.slug), ['groups-workflow']);
      } finally {
        await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => undefined);
        await pool.end();
      }
    });
  });
});

describe('ADR 0463 — core migration 0154 against role-shaped data (pg)', { skip: !pgAvailable }, () => {
  const rename = readFileSync(join(CORE_DIR, CORE_FILE), 'utf8');

  async function seedOldShape(db: Client): Promise<string> {
    await db.query(`INSERT INTO audience_role_grants (role_key, capability, granted_by) VALUES ('Head-Of-Sales', 'memory:hr', 'ann')`);
    await db.query(`INSERT INTO audience_role_denials (role_key, capability, denied_by) VALUES ('interns', 'memory:hr', 'ann')`);
    // Rows that hang on a parent (an agent, a dev job) are written without
    // their foreign keys in the way; the rewrite depends on neither parent.
    const agentId = randomUUID();
    await db.query(`SET session_replication_role = replica`);
    await db.query(
      `INSERT INTO agent_availability_principals (agent_id, principal)
       VALUES ($1, 'role:Head-Of-Sales'), ($1, 'user:ann@example.com'), ($1, 'user:role:odd-id')`,
      [agentId],
    );
    await db.query(
      `INSERT INTO dev_job_gates (job_id, principal_kind, principal_ref)
       VALUES (gen_random_uuid(), 'role', 'approvers'), (gen_random_uuid(), 'user', 'ann@example.com')`,
    );
    await db.query(`SET session_replication_role = DEFAULT`);
    await db.query(
      `INSERT INTO plugin_access_scope_grants (plugin_id, scope_id, principal, granted_by)
       VALUES ('de.example.hr', 'hr.absences', 'role:hr', 'ann'), ('de.example.hr', 'hr.absences', 'user:ann@example.com', 'ann')`,
    );
    return agentId;
  }

  async function assertNewShape(db: Client, agentId: string): Promise<void> {
    for (const gone of ['audience_role_grants', 'audience_role_denials']) {
      assert.equal(await relationExists(db, gone), false, `${gone} is gone`);
    }
    const grants = await db.query<{ group_key: string }>('SELECT group_key FROM audience_group_grants');
    assert.deepEqual(grants.rows, [{ group_key: 'Head-Of-Sales' }]);
    const denials = await db.query<{ group_key: string }>('SELECT group_key FROM audience_group_denials');
    assert.deepEqual(denials.rows, [{ group_key: 'interns' }]);
    const pkeys = await db.query<{ conname: string }>(
      `SELECT conname FROM pg_constraint WHERE contype = 'p'
          AND conrelid IN (to_regclass('audience_group_grants'), to_regclass('audience_group_denials')) ORDER BY conname`,
    );
    assert.deepEqual(pkeys.rows.map((r) => r.conname), ['audience_group_denials_pkey', 'audience_group_grants_pkey']);

    const availability = await db.query<{ principal: string }>(
      'SELECT principal FROM agent_availability_principals WHERE agent_id = $1 ORDER BY principal',
      [agentId],
    );
    assert.deepEqual(
      availability.rows.map((r) => r.principal),
      ['group:Head-Of-Sales', 'user:ann@example.com', 'user:role:odd-id'],
      'only the prefix of a group principal changes; a user id that contains "role:" stays',
    );
    await assert.rejects(
      db.query(`INSERT INTO agent_availability_principals (agent_id, principal) VALUES ($1, 'role:late')`, [agentId]),
      /agent_availability_principals_principal_check/,
    );

    const bindings = await db.query<{ principal: string }>('SELECT principal FROM plugin_access_scope_grants ORDER BY principal');
    assert.deepEqual(bindings.rows.map((r) => r.principal), ['group:hr', 'user:ann@example.com']);
    await assert.rejects(
      db.query(
        `INSERT INTO plugin_access_scope_grants (plugin_id, scope_id, principal, granted_by) VALUES ('p', 'a.b', 'role:late', 'ann')`,
      ),
      /plugin_access_scope_grants_principal_check/,
    );

    assert.ok((await columnsOf(db, 'dev_repos')).includes('approver_group_key'));
    assert.ok(!(await columnsOf(db, 'dev_repos')).includes('approver_role_key'));
    const gateCheck = await db.query<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conrelid = to_regclass('dev_job_gates') AND conname = 'dev_job_gates_principal_kind_check'`,
    );
    const gates = await db.query<{ principal_kind: string }>('SELECT principal_kind FROM dev_job_gates ORDER BY principal_kind');
    assert.deepEqual(gates.rows.map((r) => r.principal_kind), ['group', 'user']);
    assert.match(gateCheck.rows[0]?.def ?? '', /'group'/);
    assert.doesNotMatch(gateCheck.rows[0]?.def ?? '', /'role'/);
  }

  it('renames the audience tables and rewrites stored principals and kinds', async () => {
    await inFreshSchema(async (db) => {
      await applyAll(db, CORE_DIR, filesBefore(CORE_DIR, CORE_FILE));
      const agentId = await seedOldShape(db);
      await db.query(rename);
      await assertNewShape(db, agentId);
      await db.query(rename);
      await assertNewShape(db, agentId);
    });
  });

  it('rewrites the kind of a credential owner, a grantee and both sides of an ask', async () => {
    await inFreshSchema(async (db) => {
      await applyAll(db, CORE_DIR, filesBefore(CORE_DIR, CORE_FILE));
      // The kind columns carry no CHECK; the rows are written without their
      // foreign keys in the way, which is all this rewrite depends on.
      await db.query(`SET session_replication_role = replica`);
      await db.query(
        `INSERT INTO credential_grants (credential_id, principal_kind, principal_ref, mode, purpose, granted_by)
         VALUES (gen_random_uuid(), 'role', 'finance', 'standing', 'books', 'ann'),
                (gen_random_uuid(), 'user', 'ann@example.com', 'standing', 'books', 'ann')`,
      );
      await db.query(`SET session_replication_role = DEFAULT`);
      await db.query(rename);
      const kinds = await db.query<{ principal_kind: string }>(
        'SELECT principal_kind FROM credential_grants ORDER BY principal_kind',
      );
      assert.deepEqual(kinds.rows.map((r) => r.principal_kind), ['group', 'user']);
    });
  });

  it('a binding stored at the length limit still fits: the new prefix is one character longer', async () => {
    await inFreshSchema(async (db) => {
      await applyAll(db, CORE_DIR, filesBefore(CORE_DIR, CORE_FILE));
      const longest = `role:${'k'.repeat(315)}`;
      assert.equal(longest.length, 320);
      await db.query(
        `INSERT INTO plugin_access_scope_grants (plugin_id, scope_id, principal, granted_by) VALUES ('p', 'a.b', $1, 'ann')`,
        [longest],
      );
      await db.query(rename);
      const stored = await db.query<{ principal: string }>('SELECT principal FROM plugin_access_scope_grants');
      assert.deepEqual(stored.rows.map((r) => r.principal), [`group:${'k'.repeat(315)}`]);
    });
  });

  it('does not stop on a workflow with the slug "groups": the Conductor series renames it', async () => {
    await inFreshSchema(async (db) => {
      await applyAll(db, CORE_DIR, filesBefore(CORE_DIR, CORE_FILE));
      await db.query(`CREATE TABLE conductor_workflows (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), slug TEXT NOT NULL)`);
      await db.query(`INSERT INTO conductor_workflows (slug) VALUES ('Groups')`);
      await db.query(rename);
      assert.equal(await relationExists(db, 'audience_group_grants'), true);
      const slug = await db.query<{ slug: string }>('SELECT slug FROM conductor_workflows');
      assert.deepEqual(slug.rows.map((r) => r.slug), ['Groups'], 'the core series does not touch workflows');
    });
  });
});
