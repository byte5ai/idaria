/**
 * The instance migration of the rebrand runs before the first boot of the new
 * image, on the schema the old kernel left (docs/rebrand-instance-migration.md).
 * A table that a later migration renames still has its old name then. When the
 * glossary renames replaced the old table names in the script's row locations,
 * those tables were skipped as "absent" on exactly the instances the script is
 * for. Both names are listed now; this pins it.
 */
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { ROW_LOCATIONS } from '../../../scripts/rebrand/instance/locations.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

/** [name the old kernel left, name after the boot migrations] */
const RENAMED: ReadonlyArray<readonly [string, string]> = [
  ['agent_archetypes', 'agent_blueprints'],
  ['agent_channel_identities', 'agent_bots'],
  ['observed_conversation_invites', 'observed_chat_invites'],
  ['conversation_message_subscriptions', 'chat_message_subscriptions'],
  ['conversation_reservations', 'chat_reservations'],
  ['conversation_process_messages', 'chat_process_messages'],
  ['conversation_link_requests', 'chat_link_requests'],
  ['teams_conversation_refs', 'teams_chat_refs'],
];

it('every table a later migration renames is listed under both names, with the same columns', () => {
  const byTable = new Map((ROW_LOCATIONS as ReadonlyArray<{ table: string; columns: unknown }>).map((l) => [l.table, l.columns]));
  for (const [before, after] of RENAMED) {
    assert.ok(byTable.has(before), `${before}: the name the old kernel left is not listed`);
    assert.ok(byTable.has(after), `${after}: the name after the boot migrations is not listed`);
    assert.deepEqual(byTable.get(before), byTable.get(after), `${before} and ${after} list different columns`);
  }
});

it('the routine reference column is read under both names', () => {
  const routines = (ROW_LOCATIONS as ReadonlyArray<{ table: string; columns: Array<{ name: string }> }>).find((l) => l.table === 'routines');
  const names = routines?.columns.map((c) => c.name) ?? [];
  assert.ok(names.includes('conversation_ref') && names.includes('chat_ref'), names.join(', '));
});

it('the known plugin ids are read from the blueprint table under both names', () => {
  const migrate = readFileSync(resolve(HERE, '..', '..', '..', 'scripts', 'rebrand', 'instance', 'migrate.mjs'), 'utf8');
  assert.match(migrate, /\['agent_archetypes', 'source'\], \['agent_blueprints', 'source'\]/);
});
