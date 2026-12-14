/**
 * Migrations 0155 and 0156 against a real Postgres, with rows that exist
 * before they run (the old names appear here to build that state):
 *
 *   0155  `agent_archetypes` -> `agent_blueprints`, `agents.archetype[_settings]`
 *         -> `agents.blueprint[_settings]`, their constraints, the immutability
 *         trigger and its function; stored `archetype_process`,
 *         `archetype_plugin_removed` and "archetype plugin removed"
 *   0156  blueprint `facilitator` -> `moderator` (registry row, agents and
 *         tombstones), the default-agent refusal and its trigger, trigger
 *         context `facilitation` -> `moderation`, and the neutrality contract
 *         in stored identity prompts
 *
 * Proven on the result: the PL/pgSQL bodies read the renamed column (an agent
 * update and a default-agent write work), the CHECKs admit the new values
 * only, the store of this release reads the rows, a moderator's stored prompt
 * carries exactly one contract, and both files are safe to apply again.
 *
 * Own schema (search_path pinned) so parallel pg suites never collide.
 */

import { strict as assert } from 'node:assert';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Pool } from 'pg';

import { probePgTest } from './_helpers/pgTestDb.js';

import { ConfigStore } from '../packages/harness-agent-runtime/src/registry/configStore.js';
import {
  MODERATOR_NEUTRALITY_BLOCK,
  MODERATOR_NEUTRALITY_HEADING,
  applyBlueprintContract,
} from '../packages/harness-agent-runtime/src/registry/moderatorNeutrality.js';

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'blueprintModeratorRenameMigrations',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const MIGRATIONS = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const BLUEPRINTS = '0155_agent_blueprints.sql';
const MODERATOR = '0156_moderator_moderation.sql';
const SCHEMA = `blueprint_moderator_rename_${String(process.pid)}`;
const ENGINE = '@idaria/agent-facilitator';

/** The contract as every release before this one stored it. */
const OLD_CONTRACT = MODERATOR_NEUTRALITY_BLOCK.replace('You are a moderator.', 'You are a facilitator.')
  .replace('about the moderation.', 'about the facilitation.')
  .replace('outside a moderation,', 'outside a facilitation,');
const AUTHORED = 'Dein Name ist Mira. Du leitest Retrospektiven.';

describe('migrations 0155 and 0156 — blueprint, moderator, moderation', { skip: !pgAvailable }, () => {
  let pool: Pool;
  const ids: Record<string, string> = {};

  async function names(sql: string): Promise<string[]> {
    const res = await pool.query<{ name: string }>(sql, [SCHEMA]);
    return res.rows.map((r) => r.name).sort();
  }
  const one = async <T>(sql: string, params: unknown[] = []): Promise<T> => (await pool.query(sql, params)).rows[0] as T;

  before(async () => {
    const bootstrap = new Pool({ connectionString: PG_URL, max: 1 });
    await bootstrap.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await bootstrap.query(`CREATE SCHEMA ${SCHEMA}`);
    await bootstrap.end();
    pool = new Pool({ connectionString: PG_URL, max: 2, options: `-c search_path=${SCHEMA},public` });

    // The world before 0155: every earlier core migration, then rows.
    const earlier = (await readdir(MIGRATIONS)).filter((f) => f.endsWith('.sql') && f < BLUEPRINTS).sort();
    for (const f of earlier) await pool.query(await readFile(resolve(MIGRATIONS, f), 'utf8'));

    // An installed engine plugin had taken the seeded archetype over, and a
    // second plugin had registered one of its own.
    await pool.query(`UPDATE agent_archetypes SET source = $1 WHERE id = 'facilitator'`, [ENGINE]);
    await pool.query(`INSERT INTO agent_archetypes (id, source) VALUES ('coach', '@acme/coach')`);
    for (const [slug, archetype, settings] of [
      ['hr', 'standard', '{}'],
      ['mira', 'facilitator', '{"reminder_hours":[24,2]}'],
      ['gone', 'facilitator', '{}'],
      ['cora', 'coach', '{}'],
    ] as const) {
      ids[slug] = (
        await pool.query<{ id: string }>(
          `INSERT INTO agents (slug, name, archetype, archetype_settings) VALUES ($1, $1, $2, $3::jsonb) RETURNING id`,
          [slug, archetype, settings],
        )
      ).rows[0]!.id;
    }
    await pool.query(`UPDATE agents SET deleted_at = now(), deleted_by = 'admin', status = 'disabled' WHERE id = $1`, [ids['gone']]);

    await pool.query(
      `INSERT INTO conversation_reservations (channel_type, conversation_id, holder_kind, agent_id, plugin_id, process_id, released_at, release_reason)
       VALUES ('teams', 'c-held', 'archetype_process', $1, $2, 'p-1', NULL, NULL),
              ('teams', 'c-ended', 'archetype_process', $1, $2, 'p-0', now(), 'archetype plugin removed'),
              ('teams', 'c-talk', 'agent_discussion', NULL, NULL, 'run-1', NULL, NULL)`,
      [ids['mira'], ENGINE],
    );
    await pool.query(
      `INSERT INTO execution_scopes (agent_id, agent_slug, plugin_id, process_id, kind, state, deadline, absolute_limit,
                                     budget_actions, budget_model_calls, ended_at, end_reason)
       VALUES ($1, 'mira', $2, 'p-0', 'active', 'ended', now(), now(), 1, 1, now(), 'archetype plugin removed'),
              ($1, 'mira', $2, 'p-1', 'active', 'ended', now(), now(), 1, 1, now(), 'stopped by the group')`,
      [ids['mira'], ENGINE],
    );
    await pool.query(
      `INSERT INTO system_notice_outbox (code, agent_id, channel_type, conversation_id, text, locale)
       VALUES ('archetype_plugin_removed', $1, 'teams', 'c-held', 'Mira is out of service.', 'en'),
              ('agent_disabled', $1, 'teams', 'c-held', 'Mira was switched off.', 'en')`,
      [ids['mira']],
    );
    await pool.query(
      `INSERT INTO agent_triggers (agent_id, agent_slug, kind, purpose, context_kind, context_id, fire_at, actions, until,
                                   budget_per_firing_usd, budget_total_usd, model_calls_per_firing, created_by)
       VALUES ($1, 'mira', 'wake_at', 'remind', 'facilitation', 'p-1', now(), '[]'::jsonb, now() + interval '1 day', 0, 0, 0, 'agent'),
              ($1, 'mira', 'wake_at', 'remind', 'meeting', 'm-1', now(), '[]'::jsonb, now() + interval '1 day', 0, 0, 0, 'agent')`,
      [ids['mira']],
    );
    await pool.query(
      `INSERT INTO agent_trigger_context_activity (context_kind, context_id, last_activity_at)
       VALUES ('facilitation', 'p-1', now()), ('meeting', 'm-1', now())`,
    );
    await pool.query(
      `INSERT INTO agent_identities (agent_id, display_name, composed_prompt, composed_prompts)
       VALUES ($1, 'Mira', $2, $3::jsonb), ($4, 'HR', $5, NULL)`,
      [
        ids['mira'],
        `${AUTHORED}\n\n${OLD_CONTRACT}`,
        JSON.stringify({ opus: `${AUTHORED}\n\n${OLD_CONTRACT}`, sonnet: `${AUTHORED} "kurz"\n\n${OLD_CONTRACT}` }),
        ids['hr'],
        'You help HR. A facilitator may ask you for a room.',
      ],
    );

    for (const file of [BLUEPRINTS, MODERATOR, BLUEPRINTS, MODERATOR]) {
      await pool.query(await readFile(resolve(MIGRATIONS, file), 'utf8'));
    }
  });

  after(async () => {
    await pool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await pool.end();
  });

  it('0155 renames table, columns, constraints and trigger and keeps the rows', async () => {
    const tables = await names(`SELECT tablename AS name FROM pg_tables WHERE schemaname = $1 AND tablename IN ('agent_archetypes', 'agent_blueprints')`);
    assert.deepEqual(tables, ['agent_blueprints']);
    const columns = await names(
      `SELECT column_name AS name FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = 'agents' AND (column_name LIKE '%archetype%' OR column_name LIKE '%blueprint%')`,
    );
    assert.deepEqual(columns, ['blueprint', 'blueprint_settings']);
    const constraints = await names(
      `SELECT c.conname AS name FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1 AND t.relname IN ('agents', 'agent_blueprints')
          AND (c.conname LIKE '%archetype%' OR c.conname LIKE '%blueprint%')`,
    );
    assert.deepEqual(constraints, [
      'agent_blueprints_id_check',
      'agent_blueprints_pkey',
      'agents_blueprint_fkey',
      'agents_blueprint_settings_object_check',
    ]);
    const settings = await one<{ blueprint_settings: unknown }>('SELECT blueprint_settings FROM agents WHERE id = $1', [ids['mira']]);
    assert.deepEqual(settings.blueprint_settings, { reminder_hours: [24, 2] });
  });

  it('leaves no index, trigger or function of the schema under an old name', async () => {
    const old = `'%archetype%'`;
    const fac = `'%facilitat%'`;
    assert.deepEqual(await names(`SELECT indexname AS name FROM pg_indexes WHERE schemaname = $1 AND (indexname LIKE ${old} OR indexname LIKE ${fac})`), []);
    assert.deepEqual(
      await names(
        `SELECT tg.tgname AS name FROM pg_trigger tg JOIN pg_class t ON t.oid = tg.tgrelid JOIN pg_namespace n ON n.oid = t.relnamespace
          WHERE n.nspname = $1 AND NOT tg.tgisinternal AND (tg.tgname LIKE ${old} OR tg.tgname LIKE ${fac})`,
      ),
      [],
    );
    assert.deepEqual(
      await names(
        `SELECT p.proname AS name FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = $1 AND (p.proname LIKE ${old} OR p.proname LIKE ${fac} OR p.prosrc LIKE ${old} OR p.prosrc LIKE ${fac})`,
      ),
      [],
    );
    assert.deepEqual(
      await names(
        `SELECT tg.tgname AS name FROM pg_trigger tg JOIN pg_class t ON t.oid = tg.tgrelid JOIN pg_namespace n ON n.oid = t.relnamespace
          WHERE n.nspname = $1 AND NOT tg.tgisinternal AND tg.tgname IN ('agents_blueprint_immutable', 'agent_default_entries_not_moderator')`,
      ),
      ['agent_default_entries_not_moderator', 'agents_blueprint_immutable'],
    );
  });

  it('0156 moves the blueprint id: registry row with its source, live agents and tombstones', async () => {
    const registry = await pool.query<{ id: string; source: string }>('SELECT id, source FROM agent_blueprints ORDER BY id');
    assert.deepEqual(registry.rows, [
      { id: 'coach', source: '@acme/coach' },
      { id: 'moderator', source: ENGINE },
      { id: 'standard', source: 'kernel' },
    ]);
    const agents = await pool.query<{ slug: string; blueprint: string; deleted: boolean }>(
      'SELECT slug, blueprint, deleted_at IS NOT NULL AS deleted FROM agents ORDER BY slug',
    );
    assert.deepEqual(agents.rows, [
      { slug: 'cora', blueprint: 'coach', deleted: false },
      { slug: 'gone', blueprint: 'moderator', deleted: true },
      { slug: 'hr', blueprint: 'standard', deleted: false },
      { slug: 'mira', blueprint: 'moderator', deleted: false },
    ]);
  });

  it('the function bodies read the renamed column: updates, immutability and the default-agent refusal work', async () => {
    await pool.query(`UPDATE agents SET name = 'Mira M.' WHERE id = $1`, [ids['mira']]);
    await assert.rejects(
      pool.query(`UPDATE agents SET blueprint = 'standard' WHERE id = $1`, [ids['mira']]),
      (err: { constraint?: string }) => err.constraint === 'agents_blueprint_immutable',
    );
    await assert.rejects(
      pool.query(`INSERT INTO agent_default_entries (principal, channel_type, agent_id) VALUES ('user:a', 'teams', $1)`, [ids['mira']]),
      (err: { constraint?: string; message?: string }) =>
        err.constraint === 'default_agent_not_moderator' && /a moderator cannot be a default agent/.test(err.message ?? ''),
    );
    await pool.query(`INSERT INTO agent_default_entries (principal, channel_type, agent_id) VALUES ('user:a', 'teams', $1)`, [ids['hr']]);
  });

  it('moves the stored values and leaves every other value alone', async () => {
    const holders = await pool.query<{ conversation_id: string; holder_kind: string; release_reason: string | null }>(
      'SELECT conversation_id, holder_kind, release_reason FROM conversation_reservations ORDER BY conversation_id',
    );
    assert.deepEqual(holders.rows, [
      { conversation_id: 'c-ended', holder_kind: 'blueprint_process', release_reason: 'blueprint plugin removed' },
      { conversation_id: 'c-held', holder_kind: 'blueprint_process', release_reason: null },
      { conversation_id: 'c-talk', holder_kind: 'agent_discussion', release_reason: null },
    ]);
    const reasons = await pool.query<{ end_reason: string }>('SELECT end_reason FROM execution_scopes ORDER BY process_id');
    assert.deepEqual(reasons.rows.map((r) => r.end_reason), ['blueprint plugin removed', 'stopped by the group']);
    const notices = await pool.query<{ code: string }>('SELECT code FROM system_notice_outbox ORDER BY id');
    assert.deepEqual(notices.rows.map((r) => r.code), ['blueprint_plugin_removed', 'agent_disabled']);
    const contexts = await pool.query<{ context_kind: string }>('SELECT context_kind FROM agent_triggers ORDER BY context_kind');
    assert.deepEqual(contexts.rows.map((r) => r.context_kind), ['meeting', 'moderation']);
    const activity = await pool.query<{ context_kind: string }>('SELECT context_kind FROM agent_trigger_context_activity ORDER BY context_kind');
    assert.deepEqual(activity.rows.map((r) => r.context_kind), ['meeting', 'moderation']);
  });

  it('the CHECKs admit the new values only', async () => {
    await assert.rejects(
      pool.query(
        `INSERT INTO conversation_reservations (channel_type, conversation_id, holder_kind, process_id) VALUES ('teams', 'c-x', 'archetype_process', 'p-x')`,
      ),
      (err: { constraint?: string }) => err.constraint === 'conversation_reservations_holder_check',
    );
    await assert.rejects(
      pool.query(`UPDATE agent_triggers SET context_kind = 'facilitation' WHERE context_kind = 'moderation'`),
      (err: { constraint?: string }) => err.constraint === 'agent_triggers_context_check',
    );
    // The other values of both CHECKs came back unchanged.
    await pool.query(`UPDATE agent_triggers SET context_kind = 'task' WHERE context_kind = 'meeting'`);
    await pool.query(`UPDATE agent_triggers SET context_kind = 'meeting' WHERE context_kind = 'task'`);
  });

  it("a moderator's stored prompt carries the contract once, in the new words; other prompts are untouched", async () => {
    const mira = await one<{ composed_prompt: string; composed_prompts: Record<string, string> }>(
      'SELECT composed_prompt, composed_prompts FROM agent_identities WHERE agent_id = $1',
      [ids['mira']],
    );
    assert.equal(mira.composed_prompt, `${AUTHORED}\n\n${MODERATOR_NEUTRALITY_BLOCK}`);
    assert.deepEqual(mira.composed_prompts, {
      opus: `${AUTHORED}\n\n${MODERATOR_NEUTRALITY_BLOCK}`,
      sonnet: `${AUTHORED} "kurz"\n\n${MODERATOR_NEUTRALITY_BLOCK}`,
    });
    // What the registry builds the agent with: one contract, not the old one next to the new.
    const built = applyBlueprintContract('moderator', mira.composed_prompt);
    assert.equal(built, mira.composed_prompt);
    assert.equal(built.split(MODERATOR_NEUTRALITY_HEADING).length - 1, 1);
    assert.ok(!/facilitat/i.test(built));

    const hr = await one<{ composed_prompt: string }>('SELECT composed_prompt FROM agent_identities WHERE agent_id = $1', [ids['hr']]);
    assert.equal(hr.composed_prompt, 'You help HR. A facilitator may ask you for a room.', 'text an administrator wrote is not rewritten');
  });

  it('the store of this release reads and writes the result', async () => {
    const store = new ConfigStore(pool);
    const mira = await store.getAgentBySlug('mira');
    assert.equal(mira?.blueprint, 'moderator');
    const nora = await store.createAgent({ slug: 'nora', name: 'Nora', blueprint: 'moderator' });
    assert.equal(nora.blueprint, 'moderator');
    await assert.rejects(store.createAgent({ slug: 'old', name: 'Old', blueprint: 'facilitator' }));
  });
});
