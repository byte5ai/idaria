/**
 * `scripts/migration-reapply-skips.mjs` — which applied files cannot be applied
 * a second time once a later file renamed what they name.
 *
 * Wave R3 adds the `renames-table:` declaration: an earlier file that names a
 * renamed table would re-create it beside the renamed one on the re-apply pass
 * (`CREATE TABLE IF NOT EXISTS`), so it is superseded like a file that names a
 * renamed column.
 */

import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

// @ts-expect-error -- a plain script without type declarations
import { supersededMigrations } from '../scripts/migration-reapply-skips.mjs';

const MIDDLEWARE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const superseded = supersededMigrations as (dir: string) => string[];

describe('migration re-apply skips', () => {
  it('a renames-table declaration supersedes every earlier file that names the old table', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'reapply-'));
    try {
      writeFileSync(path.join(dir, '0001_make.sql'), 'CREATE TABLE IF NOT EXISTS old_things (id int);');
      writeFileSync(path.join(dir, '0002_other.sql'), 'CREATE TABLE IF NOT EXISTS others (id int);');
      writeFileSync(path.join(dir, '0003_index.sql'), 'CREATE INDEX IF NOT EXISTS i ON old_things (id);');
      writeFileSync(path.join(dir, '0004_prefix.sql'), 'CREATE TABLE IF NOT EXISTS very_old_things_too (id int);');
      writeFileSync(
        path.join(dir, '0005_rename.sql'),
        '-- renames-table: old_things new_things\nALTER TABLE old_things RENAME TO new_things;',
      );
      writeFileSync(path.join(dir, '0006_later.sql'), '-- old_things was renamed');
      assert.deepEqual(superseded(dir), ['0001_make.sql', '0003_index.sql']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the core series: every earlier file that creates a renamed chat table is superseded by 0161', () => {
    const skipped = new Set(superseded(path.join(MIDDLEWARE_ROOT, 'migrations')));
    for (const file of [
      '0048_observed_invites.sql',
      '0068_conversation_messages.sql',
      '0073_execution_scopes.sql',
      '0075_process_bound_messages.sql',
      '0107_session_conversations.sql',
      '0130_agent_teams.sql',
      '0133_agent_room_presence.sql',
      '0135_conversation_room_access.sql',
    ]) {
      assert.ok(skipped.has(file), file);
    }
    assert.ok(!skipped.has('0161_conversation_to_chat.sql'));
  });

  it('the subsystem series declare their renames too', () => {
    assert.ok(
      superseded(path.join(MIDDLEWARE_ROOT, 'packages/harness-knowledge-graph-neon/src/migrations')).includes(
        '0031_teams_conversation_refs.sql',
      ),
    );
    assert.ok(superseded(path.join(MIDDLEWARE_ROOT, 'src/conductor/migrations')).includes('0001_conductor.sql'));
    assert.ok(superseded(path.join(MIDDLEWARE_ROOT, 'src/plugins/routines/migrations')).includes('0001_routines.sql'));
  });
});
