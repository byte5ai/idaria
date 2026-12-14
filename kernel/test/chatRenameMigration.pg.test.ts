/**
 * Wave R3 — the renaming migrations against a real Postgres, with rows that
 * exist before they run: core 0161, knowledge-graph 0044, Conductor 0024 and
 * routines 0015 turn the objects named after conversations into chat objects,
 * and the stored values follow.
 *
 *   - the nine core tables, the Teams reference table, their columns,
 *     constraints, indexes and the sequence are renamed, rows kept;
 *   - the notify trigger fires on the new NOTIFY channel, and the old function
 *     is gone;
 *   - `agent_triggers` (context kind with its CHECK, target kind, kernel event
 *     ids, filter paths, placeholders), `execution_scopes.targets`,
 *     `execution_authorizations.target`, the kernel's own reference shapes,
 *     the Conductor run context, stored workflow graphs and the per-agent
 *     disclosure frequency carry the new names;
 *   - a Bot Framework reference keeps Microsoft's keys;
 *   - applied twice, like schema CI does.
 *
 * Own schema (search_path pinned) so parallel pg suites never collide.
 */

import { strict as assert } from 'node:assert';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Client, Pool } from 'pg';

import { ObservedChatInvites } from '../src/platform/observedChatInvites.js';
import { PgObservedInvitePersistence } from '../src/platform/observedInvitePersistence.js';
import { probePgTest } from './_helpers/pgTestDb.js';

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'chatRenameMigration',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SERIES = {
  core: { dir: resolve(ROOT, 'migrations'), file: '0161_conversation_to_chat.sql' },
  graph: { dir: resolve(ROOT, 'packages/harness-knowledge-graph-neon/src/migrations'), file: '0044_conversation_to_chat.sql' },
  conductor: { dir: resolve(ROOT, 'src/conductor/migrations'), file: '0024_conversation_to_chat.sql' },
  routines: { dir: resolve(ROOT, 'src/plugins/routines/migrations'), file: '0015_conversation_to_chat.sql' },
} as const;
const SCHEMA = `chat_rename_${String(process.pid)}`;

const TEAMS_REF = {
  channelId: 'msteams',
  serviceUrl: 'https://smba.example/emea/',
  conversation: { id: '19:hr@thread.v2', conversationType: 'groupChat' },
  bot: { id: '28:bot' },
};

describe('migrations 0161 / 0044 / 0024 / 0015 — conversation objects become chat objects', { skip: !pgAvailable }, () => {
  let pool: Pool;
  let agentId: string;
  let subscriptionId: string;
  let scopeId: string;
  let runId: string;
  let versionId: string;

  async function names(sql: string): Promise<string[]> {
    const res = await pool.query<{ name: string }>(sql, [SCHEMA]);
    return res.rows.map((r) => r.name).sort();
  }
  async function one<T extends Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T> {
    const res = await pool.query<T>(sql, params);
    assert.equal(res.rows.length, 1, sql);
    return res.rows[0]!;
  }
  async function applyEarlier(series: keyof typeof SERIES, only?: readonly string[]): Promise<void> {
    const { dir, file } = SERIES[series];
    const earlier = (await readdir(dir)).filter((f) => f.endsWith('.sql') && f < file && (!only || only.includes(f))).sort();
    for (const f of earlier) await pool.query(await readFile(resolve(dir, f), 'utf8'));
  }
  async function applyRename(series: keyof typeof SERIES): Promise<void> {
    const { dir, file } = SERIES[series];
    const sql = await readFile(resolve(dir, file), 'utf8');
    await pool.query(sql);
    await pool.query(sql);
  }

  before(async () => {
    const bootstrap = new Pool({ connectionString: PG_URL, max: 1 });
    await bootstrap.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await bootstrap.query(`CREATE SCHEMA ${SCHEMA}`);
    await bootstrap.end();
    pool = new Pool({ connectionString: PG_URL, max: 2, options: `-c search_path=${SCHEMA},public` });

    // The world before the rename: every earlier file of each series, then rows.
    await applyEarlier('core');
    await applyEarlier('graph', ['0013_teams_attachments.sql', '0031_teams_conversation_refs.sql']);
    // Conductor and routines: the files that create the tables seeded below.
    // (The later files of those series replace triggers by name, which a
    // schema beside a migrated `public` cannot do.)
    await applyEarlier('conductor', ['0001_conductor.sql']);
    await applyEarlier('routines', ['0001_routines.sql']);

    agentId = (
      await pool.query<{ id: string }>(`INSERT INTO agents (slug, name) VALUES ('chat-rename', 'Chat Rename') RETURNING id`)
    ).rows[0]!.id;

    // Stored chat messages: subscription, event, process binding.
    subscriptionId = (
      await pool.query<{ id: string }>(
        `INSERT INTO conversation_message_subscriptions (agent_id, agent_slug, channel_type, conversation_id, channel_key, plugin_id, process_id)
         VALUES ($1, 'chat-rename', 'teams', '19:hr@thread.v2', '28:bot', '@test/engine', 'p-1') RETURNING id`,
        [agentId],
      )
    ).rows[0]!.id;
    await pool.query(
      `INSERT INTO conversation_message_events (subscription_id, message_id, revision, kind, dedupe_key, author_kind, author_id, occurred_at)
       VALUES ($1, 'm-1', 1, 'created', 'm-1:1', 'user', 'u-1', now())`,
      [subscriptionId],
    );
    await pool.query(
      `INSERT INTO conversation_reservations (channel_type, conversation_id, holder_kind, process_id)
       VALUES ('teams', '19:hr@thread.v2', 'agent_discussion', 'p-1')`,
    );
    await pool.query(
      `INSERT INTO observed_conversation_invites (channel_type, conversation_id, invite, seen_at) VALUES ('teams', '19:hr@thread.v2', $1, $2)`,
      [
        // The payload as the previous kernel persisted it (`ObservedInvite` before the rename).
        JSON.stringify({
          channelId: '28:bot',
          channelType: 'teams',
          conversationId: '19:hr@thread.v2',
          addedBy: { id: 'u-1' },
          occurredAt: '2026-12-01T10:00:00.000Z',
        }),
        Date.now(),
      ],
    );
    await pool.query(
      `INSERT INTO agent_selections (channel_type, conversation_key, principal, agent_id) VALUES ('teams', '19:hr@thread.v2', 'user:u-1', $1)`,
      [agentId],
    );
    await pool.query(
      `INSERT INTO open_card_questions (channel_type, conversation_id, message_id, agent_slug, card_id, card, expires_at)
       VALUES ('teams', '19:hr@thread.v2', 'm-9', 'chat-rename', 'c-1',
               '{"id":"c-1","questions":[{"id":"q1","kind":"person","candidates":"conversation_members"},{"id":"q2","kind":"choice","candidates":[{"id":"a","label":"conversation_members"}]}]}',
               now() + interval '1 day')`,
    );
    await pool.query(
      `INSERT INTO system_notice_outbox (code, agent_id, channel_type, conversation_id, text, locale)
       VALUES ('test.notice', $1, 'teams', '19:hr@thread.v2', 'hello', 'en')`,
      [agentId],
    );
    await pool.query(
      `INSERT INTO attachment_scope_bindings (storage_key, scope_kind, scope_ref, channel_conversation_id) VALUES ('k/1', 'chat', 'teams-19', '19:hr@thread.v2')`,
    );

    // Recipient grants: a Bot Framework reference, and the kernel's own shape.
    await pool.query(
      `INSERT INTO agent_recipient_grants (agent_id, channel, conversation_id, delivery_ref, granted_by) VALUES
         ($1, 'teams', '19:hr@thread.v2', $2::jsonb, 'admin'),
         ($1, 'telegram', '-100', '{"conversationId":"-100"}'::jsonb, 'admin'),
         ($1, 'slack', 'C1', '{"conversationId":"C1","team":"T1","token":"plugin-owned"}'::jsonb, 'admin')`,
      [agentId, JSON.stringify(TEAMS_REF)],
    );

    // Triggers: a hook in a chat, a schedule with a target, a meeting hook.
    const trigger = (extra: string, values: string): string =>
      `INSERT INTO agent_triggers (agent_id, agent_slug, kind, purpose, context_kind, context_id, actions, until,
                                   budget_per_firing_usd, budget_total_usd, model_calls_per_firing, created_by, max_runs${extra})
       VALUES ($1, 'chat-rename', ${values})`;
    await pool.query(
      trigger(
        ', event_id, event_filter, delivery_ref',
        `'on_event', 'watch', 'conversation', 'teams:19:hr@thread.v2',
         '[{"type":"post","template":"new message in {{event.conversationId}} ({{ event.conversationId }})"}]'::jsonb,
         now() + interval '1 day', 0.01, 0.1, 1, 'agent', 5, 'conversation.message.created',
         '{"op":"eq","path":"ctx.conversationId","value":"19:hr@thread.v2"}'::jsonb,
         '{"kind":"channel","channelId":"telegram","conversationId":"-100"}'::jsonb`,
      ),
      [agentId],
    );
    await pool.query(
      trigger(
        ', target, event_id',
        `'on_event', 'members', 'meeting', 'teams:19:meet@thread.v2', '[]'::jsonb, now() + interval '1 day', 0.01, 0.1, 1, 'agent', 5,
         '{"kind":"conversation","channel":"telegram","ref":{"conversationId":"-100"}}'::jsonb, 'conversation.members.added'`,
      ),
      [agentId],
    );
    await pool.query(
      trigger(
        ', target, event_id',
        `'on_event', 'plugin event', 'task', 't-1', '[]'::jsonb, now() + interval '1 day', 0.01, 0.1, 1, 'agent', 5,
         $2::jsonb, 'conversation.custom.by_plugin'`,
      ),
      [agentId, JSON.stringify({ kind: 'conversation', channel: 'teams', ref: TEAMS_REF })],
    );
    await pool.query(
      `INSERT INTO agent_trigger_context_activity (context_kind, context_id, last_activity_at) VALUES
         ('conversation', 'teams:19:hr@thread.v2', now()), ('meeting', 'teams:19:hr@thread.v2', now())`,
    );

    // Execution scopes: targets and an authorization.
    scopeId = (
      await pool.query<{ id: string }>(
        `INSERT INTO execution_scopes (agent_id, agent_slug, plugin_id, process_id, kind, deadline, absolute_limit, budget_actions, budget_model_calls, targets)
         VALUES ($1, 'chat-rename', '@test/engine', 'p-1', 'active', now() + interval '1 hour', now() + interval '2 hours', 10, 10,
                 '[{"kind":"conversation","channelType":"teams","conversationId":"19:hr@thread.v2"},{"kind":"person","channelType":"teams","personId":"u-1"}]'::jsonb)
         RETURNING id`,
        [agentId],
      )
    ).rows[0]!.id;
    await pool.query(
      `INSERT INTO execution_authorizations (scope_id, action, purpose, phase, target)
       VALUES ($1, 'post', 'moderation', 'during', '{"kind":"conversation","channelType":"teams","conversationId":"19:hr@thread.v2"}'::jsonb)`,
      [scopeId],
    );

    await pool.query(
      `INSERT INTO agent_plugins (agent_id, plugin_id, config) VALUES
         ($1, '@idaria/orchestrator', '{"ai_disclosure_frequency":"per_conversation","other":"kept"}'::jsonb),
         ($1, '@test/other', '{"ai_disclosure_frequency":"per_answer"}'::jsonb)`,
      [agentId],
    );

    // Knowledge-graph series: the Teams reference table.
    await pool.query(`INSERT INTO teams_conversation_refs (conversation_id, bot_app_id, ref) VALUES ('19:hr@thread.v2', 'bot', $1::jsonb)`, [
      JSON.stringify(TEAMS_REF),
    ]);

    // Occurrences of the hook: one waits to fire, one is done (a record, left as written).
    await pool.query(
      `INSERT INTO agent_trigger_occurrences (trigger_id, occurrence_key, due_at, payload, state)
       SELECT id, 'waiting', now(), '{"conversationId":"19:hr@thread.v2","messageId":"m-1"}'::jsonb, 'pending' FROM agent_triggers WHERE purpose = 'watch'
       UNION ALL
       SELECT id, 'fired', now(), '{"conversationId":"19:hr@thread.v2"}'::jsonb, 'done' FROM agent_triggers WHERE purpose = 'watch'`,
    );

    // Conductor series: a binding, a run under way, a stored graph.
    await pool.query(
      `INSERT INTO conductor_channel_bindings (user_id, channel_type, conversation_ref) VALUES
         ('00000000-0000-4000-8000-000000000001', 'teams', $1::jsonb), ('00000000-0000-4000-8000-000000000002', 'telegram', '{"kind":"channel","channelId":"telegram","conversationId":"-100"}'::jsonb)`,
      [JSON.stringify(TEAMS_REF)],
    );
    const workflowId = (
      await pool.query<{ id: string }>(`INSERT INTO conductor_workflows (slug, name) VALUES ('chat-rename', 'Chat Rename') RETURNING id`)
    ).rows[0]!.id;
    versionId = (
      await pool.query<{ id: string }>(
        `INSERT INTO conductor_workflow_versions (workflow_id, version, graph) VALUES ($1, 1, $2::jsonb) RETURNING id`,
        [
          workflowId,
          JSON.stringify({
            steps: [
              { id: 's1', prompt: 'Answer in {{ctx.conversationId}}', guard: { op: 'exists', path: 'ctx.conversationId' } },
              // A step's own result may be a third-party tool's: its keys stay.
              { id: 's2', postcondition: { op: 'exists', path: 'stepResult.conversationId' } },
            ],
            triggers: [
              { kind: 'workflow', sourceWorkflows: ['intake'], pass: { conversationId: 'conversationId', topic: 'topic', room: 'conversationId' } },
              { kind: 'event', event: 'x.happened', filter: { op: 'eq', path: 'stepResult.conversationId', value: '19:hr@thread.v2' } },
              { kind: 'manual' },
            ],
          }),
        ],
      )
    ).rows[0]!.id;
    runId = (
      await pool.query<{ id: string }>(
        `INSERT INTO conductor_runs (workflow_version_id, trigger_kind, context)
         VALUES ($1, 'manual', '{"conversationId":"19:hr@thread.v2","topic":"budget"}'::jsonb) RETURNING id`,
        [versionId],
      )
    ).rows[0]!.id;

    // Routines series.
    await pool.query(
      `INSERT INTO routines (tenant, user_id, name, cron, prompt, channel, conversation_ref) VALUES
         ('t', 'u-1', 'teams routine', '0 8 * * *', 'p', 'teams', $1::jsonb),
         ('t', 'u-1', 'generic routine', '0 8 * * *', 'p', 'telegram', '{"kind":"channel","channelId":"telegram","conversationId":"-100"}'::jsonb),
         ('t', 'u-1', 'web routine', '0 8 * * *', 'p', 'web', '{"kind":"http-chat","sessionScope":"s","sessionId":"abc"}'::jsonb)`,
      [JSON.stringify(TEAMS_REF)],
    );

    await applyRename('core');
    await applyRename('graph');
    await applyRename('conductor');
    await applyRename('routines');
  });

  after(async () => {
    if (!pool) return;
    await pool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await pool.end();
  });

  it('no table, column, constraint, index, sequence, trigger or function keeps the former word', async () => {
    const relations = await names(
      `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relname LIKE '%conversation%'`,
    );
    assert.deepEqual(relations, []);
    const columns = await names(
      `SELECT c.relname || '.' || a.attname AS name
         FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped AND a.attname LIKE '%conversation%'`,
    );
    assert.deepEqual(columns, []);
    const constraints = await names(
      `SELECT c.conname AS name FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE n.nspname = $1 AND (c.conname LIKE '%conversation%' OR pg_get_constraintdef(c.oid) LIKE '%conversation%')`,
    );
    assert.deepEqual(constraints, []);
    const triggers = await names(
      `SELECT t.tgname AS name FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND NOT t.tgisinternal AND t.tgname LIKE '%conversation%'`,
    );
    assert.deepEqual(triggers, []);
    const functions = await names(
      `SELECT p.proname AS name FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = $1 AND (p.proname LIKE '%conversation%' OR p.prosrc LIKE '%conversation%')`,
    );
    assert.deepEqual(functions, []);
  });

  it('the renamed tables exist with their rows and the names the code spells', async () => {
    const tables = await names(
      `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relkind = 'r' AND (c.relname LIKE 'chat\\_%' OR c.relname IN ('observed_chat_invites', 'teams_chat_refs'))`,
    );
    assert.deepEqual(tables, [
      'chat_agent_presence',
      'chat_link_requests',
      'chat_message_events',
      'chat_message_subscriptions',
      'chat_process_messages',
      'chat_reservations',
      'chat_room_access',
      'chat_team_invites',
      'observed_chat_invites',
      'teams_chat_refs',
    ]);
    assert.equal((await one<{ chat_id: string }>(`SELECT chat_id FROM chat_message_subscriptions WHERE id = $1`, [subscriptionId])).chat_id, '19:hr@thread.v2');
    assert.equal((await one<{ n: string }>(`SELECT count(*) AS n FROM chat_message_events`)).n, '1');
    assert.equal((await one<{ chat_id: string }>(`SELECT chat_id FROM chat_reservations`)).chat_id, '19:hr@thread.v2');
    assert.equal((await one<{ chat_id: string }>(`SELECT chat_id FROM observed_chat_invites`)).chat_id, '19:hr@thread.v2');
    // The persisted invite names its chat by the new key, so hydration restores it instead of dropping the row.
    assert.deepEqual((await one<{ invite: unknown }>(`SELECT invite FROM observed_chat_invites`)).invite, {
      channelId: '28:bot',
      channelType: 'teams',
      chatId: '19:hr@thread.v2',
      addedBy: { id: 'u-1' },
      occurredAt: '2026-12-01T10:00:00.000Z',
    });
    const dropped: string[] = [];
    const invites = new ObservedChatInvites({ log: (m) => dropped.push(m) });
    invites.attachPersistence(new PgObservedInvitePersistence(pool));
    await invites.hydrate();
    assert.deepEqual(dropped, ['invite index hydrated: 1 persisted invite(s) restored']);
    assert.equal((await one<{ chat_key: string }>(`SELECT chat_key FROM agent_selections`)).chat_key, '19:hr@thread.v2');
    // An open card names the people of the chat by the new value; a label that merely reads the same is text.
    assert.deepEqual(await one<{ chat_id: string; card: unknown }>(`SELECT chat_id, card FROM open_card_questions`), {
      chat_id: '19:hr@thread.v2',
      card: {
        id: 'c-1',
        questions: [
          { id: 'q1', kind: 'person', candidates: 'chat_members' },
          { id: 'q2', kind: 'choice', candidates: [{ id: 'a', label: 'conversation_members' }] },
        ],
      },
    });
    assert.equal((await one<{ chat_id: string }>(`SELECT chat_id FROM system_notice_outbox`)).chat_id, '19:hr@thread.v2');
    assert.equal((await one<{ channel_chat_id: string }>(`SELECT channel_chat_id FROM attachment_scope_bindings`)).channel_chat_id, '19:hr@thread.v2');
    // The two names `PgChatMessageStore` matches as strings on a unique violation.
    const indexes = await names(
      `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relkind = 'i' AND c.relname IN ('chat_message_events_transcript_revision_uq', 'chat_message_events_revision_uq', 'open_card_questions_chat_idx', 'idx_teams_attachments_chat')`,
    );
    assert.deepEqual(indexes, ['chat_message_events_revision_uq', 'chat_message_events_transcript_revision_uq', 'idx_teams_attachments_chat', 'open_card_questions_chat_idx']);
    // A new event still draws from the renamed sequence.
    await pool.query(
      `INSERT INTO chat_message_events (subscription_id, message_id, revision, kind, dedupe_key, author_kind, author_id, occurred_at)
       VALUES ($1, 'm-2', 1, 'created', 'm-2:1', 'user', 'u-1', now())`,
      [subscriptionId],
    );
  });

  it('a subscription change wakes the listeners on the new NOTIFY channel only', async () => {
    const listener = new Client({ connectionString: PG_URL, options: `-c search_path=${SCHEMA},public` });
    await listener.connect();
    const heard: string[] = [];
    listener.on('notification', (n) => heard.push(n.channel));
    try {
      await listener.query('LISTEN chat_message_subscriptions_changed');
      await listener.query('LISTEN conversation_message_subscriptions_changed');
      await pool.query(`UPDATE chat_message_subscriptions SET ended_at = now() WHERE id = $1`, [subscriptionId]);
      await listener.query('SELECT 1');
      await new Promise((r) => setTimeout(r, 200));
      await listener.query('SELECT 1');
      assert.deepEqual([...new Set(heard)], ['chat_message_subscriptions_changed']);
    } finally {
      await listener.end();
    }
  });

  it('an occurrence that waits to fire carries its chat under the key the actions read', async () => {
    const rows = await pool.query<{ occurrence_key: string; payload: unknown }>(
      `SELECT occurrence_key, payload FROM agent_trigger_occurrences ORDER BY occurrence_key`,
    );
    assert.deepEqual(rows.rows, [
      { occurrence_key: 'fired', payload: { conversationId: '19:hr@thread.v2' } },
      { occurrence_key: 'waiting', payload: { chatId: '19:hr@thread.v2', messageId: 'm-1' } },
    ]);
  });

  it('triggers carry the new context kind, target kind, event ids, filter paths and placeholders', async () => {
    const rows = (
      await pool.query<{
        purpose: string;
        context_kind: string;
        event_id: string;
        target: Record<string, unknown> | null;
        event_filter: Record<string, unknown> | null;
        actions: unknown;
        delivery_ref: Record<string, unknown> | null;
      }>(`SELECT purpose, context_kind, event_id, target, event_filter, actions, delivery_ref FROM agent_triggers ORDER BY purpose`)
    ).rows;
    const byPurpose = new Map(rows.map((r) => [r.purpose, r]));
    const watch = byPurpose.get('watch')!;
    assert.equal(watch.context_kind, 'chat');
    assert.equal(watch.event_id, 'chat.message.created');
    assert.deepEqual(watch.event_filter, { op: 'eq', path: 'ctx.chatId', value: '19:hr@thread.v2' });
    assert.deepEqual(watch.actions, [{ type: 'post', template: 'new message in {{event.chatId}} ({{ event.chatId }})' }]);
    assert.deepEqual(watch.delivery_ref, { kind: 'channel', channelId: 'telegram', chatId: '-100' });
    const members = byPurpose.get('members')!;
    assert.equal(members.context_kind, 'meeting');
    assert.equal(members.event_id, 'chat.members.added');
    assert.deepEqual(members.target, { kind: 'chat', channel: 'telegram', ref: { chatId: '-100' } });
    // An event id a plugin chose is not the kernel's to rename; a Bot Framework
    // reference inside a target keeps Microsoft's keys.
    const plugin = byPurpose.get('plugin event')!;
    assert.equal(plugin.event_id, 'conversation.custom.by_plugin');
    assert.deepEqual(plugin.target, { kind: 'chat', channel: 'teams', ref: TEAMS_REF });

    assert.deepEqual(
      (await pool.query<{ context_kind: string }>(`SELECT context_kind FROM agent_trigger_context_activity ORDER BY context_kind`)).rows.map((r) => r.context_kind),
      ['chat', 'meeting'],
    );
    // The CHECK admits the new value and refuses the old one.
    await assert.rejects(
      pool.query(`UPDATE agent_triggers SET context_kind = 'conversation' WHERE purpose = 'watch'`),
      /agent_triggers_context_check/,
    );
  });

  it('execution scopes and authorizations name the chat', async () => {
    const scope = await one<{ targets: unknown }>(`SELECT targets FROM execution_scopes WHERE id = $1`, [scopeId]);
    assert.deepEqual(scope.targets, [
      { kind: 'chat', channelType: 'teams', chatId: '19:hr@thread.v2' },
      { kind: 'person', channelType: 'teams', personId: 'u-1' },
    ]);
    // The containment the linked-chat store asks for finds the scope again.
    const held = await pool.query(`SELECT 1 FROM execution_scopes WHERE targets @> $1::jsonb`, [
      JSON.stringify([{ kind: 'chat', channelType: 'teams', chatId: '19:hr@thread.v2' }]),
    ]);
    assert.equal(held.rowCount, 1);
    const authorization = await one<{ target: unknown }>(`SELECT target FROM execution_authorizations WHERE scope_id = $1`, [scopeId]);
    assert.deepEqual(authorization.target, { kind: 'chat', channelType: 'teams', chatId: '19:hr@thread.v2' });
  });

  it("the kernel's own reference shapes carry chatId; a channel's own reference is untouched", async () => {
    const grants = (
      await pool.query<{ channel: string; chat_id: string; delivery_ref: unknown }>(
        `SELECT channel, chat_id, delivery_ref FROM agent_recipient_grants ORDER BY channel`,
      )
    ).rows;
    assert.deepEqual(grants, [
      { channel: 'slack', chat_id: 'C1', delivery_ref: { conversationId: 'C1', team: 'T1', token: 'plugin-owned' } },
      { channel: 'teams', chat_id: '19:hr@thread.v2', delivery_ref: TEAMS_REF },
      { channel: 'telegram', chat_id: '-100', delivery_ref: { chatId: '-100' } },
    ]);
    assert.deepEqual((await one<{ ref: unknown; chat_id: string }>(`SELECT chat_id, ref FROM teams_chat_refs`)), {
      chat_id: '19:hr@thread.v2',
      ref: TEAMS_REF,
    });
    const bindings = (await pool.query<{ user_id: string; chat_ref: unknown }>(`SELECT user_id, chat_ref FROM conductor_channel_bindings ORDER BY user_id`)).rows;
    assert.deepEqual(bindings, [
      { user_id: '00000000-0000-4000-8000-000000000001', chat_ref: TEAMS_REF },
      { user_id: '00000000-0000-4000-8000-000000000002', chat_ref: { kind: 'channel', channelId: 'telegram', chatId: '-100' } },
    ]);
    const routines = (await pool.query<{ name: string; chat_ref: unknown }>(`SELECT name, chat_ref FROM routines ORDER BY name`)).rows;
    assert.deepEqual(routines, [
      { name: 'generic routine', chat_ref: { kind: 'channel', channelId: 'telegram', chatId: '-100' } },
      { name: 'teams routine', chat_ref: TEAMS_REF },
      { name: 'web routine', chat_ref: { kind: 'http-chat', sessionScope: 's', sessionId: 'abc' } },
    ]);
  });

  it('a run under way keeps its chat, and a stored graph reads the new context key', async () => {
    assert.deepEqual((await one<{ context: unknown }>(`SELECT context FROM conductor_runs WHERE id = $1`, [runId])).context, {
      chatId: '19:hr@thread.v2',
      topic: 'budget',
    });
    assert.deepEqual((await one<{ graph: unknown }>(`SELECT graph FROM conductor_workflow_versions WHERE id = $1`, [versionId])).graph, {
      steps: [
        { id: 's1', prompt: 'Answer in {{ctx.chatId}}', guard: { op: 'exists', path: 'ctx.chatId' } },
        { id: 's2', postcondition: { op: 'exists', path: 'stepResult.conversationId' } },
      ],
      // The chat crosses to a follow-up run, and an event trigger still matches its chat.
      triggers: [
        { kind: 'workflow', sourceWorkflows: ['intake'], pass: { chatId: 'chatId', topic: 'topic', room: 'chatId' } },
        { kind: 'event', event: 'x.happened', filter: { op: 'eq', path: 'stepResult.chatId', value: '19:hr@thread.v2' } },
        { kind: 'manual' },
      ],
    });
  });

  it('a per-agent disclosure frequency of the old name is moved, everything else kept', async () => {
    const configs = (await pool.query<{ plugin_id: string; config: unknown }>(`SELECT plugin_id, config FROM agent_plugins ORDER BY plugin_id`)).rows;
    assert.deepEqual(configs, [
      { plugin_id: '@idaria/orchestrator', config: { ai_disclosure_frequency: 'per_chat', other: 'kept' } },
      { plugin_id: '@test/other', config: { ai_disclosure_frequency: 'per_answer' } },
    ]);
  });
});
