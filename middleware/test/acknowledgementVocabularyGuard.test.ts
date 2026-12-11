import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { CONVERSATION_REACTIONS } from '@idaria/plugin-api';

import { KERNEL_SQL_RELATIONS } from '../src/platform/kernelSqlRelations.js';
import { MIDDLEWARE, vocabularyGuardTests } from './_helpers/identifierVocabularyGuard.js';

// The administrator's explicit yes to a risky tool, an imported skill or a
// plugin package is an `acknowledgement` in code (glossary of 2026-12-08).
// Before, the code abbreviated it: `skill_verdict_acks`, `acked_by`,
// `plugin_verdicts.ack_*`, `McpToolVerdictAckRow`, `POST …/verdict/ack`,
// `mcp_server_has_unacked_risks`. The cut was hard, so this guard fails when
// one of those names comes back.
//
// Frozen, and pinned at the end of this file: every `receipt` name. A receipt
// is privacy evidence (`turn_receipts`, `TurnReceipt`, the receipt hash chain),
// never an acknowledgement, and nothing of it was renamed.
//
// Other acknowledgements stay as they are: an administrator acknowledges a
// workflow incident (`/incident/acknowledge`, `acknowledged_by` in the
// Conductor series), an agent reacts with `acknowledge`, a channel sends a
// pace "ack", a protocol handshake acks. The guard therefore forbids the
// verdict names, not the word.

const RULES = [
  { name: 'store type or method', pattern: /VerdictAcks?\b|\b(?:upsert|get)Ack\b/ },
  { name: 'route', pattern: /verdict\/ack\b/ },
  { name: 'table or audit action', pattern: /verdict_acks?\b/ },
  { name: 'column or field', pattern: /acked_(?:by|at)|\backed(?:By|At)\b|\back_(?:by|at|severity)\b|\back(?:By|At|Severity|Stale|Valid)\b/ },
  { name: 'error code', pattern: /unacked|store\.ack_failed/ },
];

describe('the administrator\'s yes to a verdict is spelled acknowledgement', () => {
  vocabularyGuardTests({
    self: 'test/acknowledgementVocabularyGuard.test.ts',
    rules: RULES,
    hint: 'say acknowledgement / acknowledged_by / acknowledge, or add a false friend to the allow-list with its reason',
    allowed: {
      // History: applied migration files are never edited; 0158 names the old
      // objects to rename them.
      'migrations/0007_skill_verdict.sql': 'the applied file that created the skill table',
      'migrations/0008_mcp_tool_verdict.sql': 'the applied file that created the tool table',
      'migrations/0021_plugin_verdict.sql': 'the applied file that added the plugin columns',
      'migrations/0158_bot_sign_in_mode_acknowledgement.sql': 'names the old objects to rename them',
      'src/platform/kernelSqlRelations.ts': 'the old relation names stay protected from plugin SQL',
      'test/botSignInModeAcknowledgementMigration.pg.test.ts': 'seeds old-shaped rows for migration 0158',
    },
    old: [
      'INSERT INTO skill_verdict_acks (content_hash, verifier_version, acked_by) VALUES ($1, $2, $3)',
      'const acks = await graph.listMcpToolVerdictAcks(version);',
      'export interface McpToolVerdictAckRow { ackedBy: string; ackedAt: Date }',
      'UPDATE plugin_verdicts SET ack_by = $1, ack_at = now(), ack_severity = severity',
      'return { ackBy: row.ack_by, ackAt: row.ack_at };',
      "router.post('/:id/verdict/ack', handler);",
      "await audit(req, id, 'mcp_server.verdict_ack', undefined, after);",
      "res.status(409).json({ error: 'mcp_server_has_unacked_risks' });",
      "answerInternalError(res, { code: 'store.ack_failed' }, err);",
      'getAck: (hash, version) => graph.getSkillVerdictAck(hash, version),',
    ],
    friends: [
      "router.post('/:slug/incident/acknowledge', handler);",
      'UPDATE conductor_workflow_incidents SET acknowledged_by = $2, acknowledged_at = now()',
      "code: 'incident_ack_failed'",
      "export const CONVERSATION_REACTIONS = ['acknowledge'];",
      "fire('ack', () => hooks.sendAck(paceAckText(opts.locale)));",
      '"fallbackTransitionId": "t-ack-timeout",',
      'SELECT receipt FROM turn_receipts WHERE turn_id = $1',
      'const receipt: TurnReceipt = await store.append(entry);',
      'const acknowledgement = await graph.upsertSkillVerdictAcknowledgement(hash, version, by);',
      'handshake: offer → select → ack',
    ],
  });

  it('frozen: a receipt is privacy evidence and keeps its name', () => {
    assert.ok(KERNEL_SQL_RELATIONS.has('turn_receipts'));
    const api = readFileSync(join(MIDDLEWARE, 'packages/plugin-api/src/turnReceiptStore.ts'), 'utf8');
    assert.match(api, /TurnReceipt/);
    assert.match(readFileSync(join(MIDDLEWARE, 'packages/plugin-api/src/privacyReceipt.ts'), 'utf8'), /Receipt/);
  });

  it('frozen: an incident is acknowledged, and an agent reacts with acknowledge', () => {
    assert.match(readFileSync(join(MIDDLEWARE, 'src/conductor/routes.ts'), 'utf8'), /\/incident\/acknowledge/);
    assert.deepEqual([...CONVERSATION_REACTIONS], ['acknowledge']);
  });
});
