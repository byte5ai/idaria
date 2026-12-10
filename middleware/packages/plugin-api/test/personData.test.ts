import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  PERSON_DATA_MAX_KEYS,
  parsePersonPathsDeclaration,
  parseSqlTablesDeclaration,
  personPathForm,
} from '../src/personData.js';

/** ADR 0426 — the one reader of `permissions.sql.tables` and `person_paths`. */

describe('parseSqlTablesDeclaration', () => {
  it('reads the ADR example', () => {
    const parsed = parseSqlTablesDeclaration([
      {
        name: 'plg_acme_tool_contributions',
        person: { keys: [{ column: 'participant_principal', form: 'principal' }], action: 'delete' },
      },
      {
        name: 'plg_acme_tool_participants',
        person: {
          keys: [
            { column: 'principal_id', form: 'principal' },
            { column: 'email', form: 'email' },
          ],
          action: 'anonymize',
          set: { principal_id: 'pseudonym', display_name: { value: 'removed' }, email: null },
          free_text: ['note'],
        },
      },
      {
        name: 'acme_meeting_states',
        person: {
          keys: [{ column: 'state', json_path: ['organizer', 'aadObjectId'], form: 'aad_object_id' }],
          action: 'delete',
        },
      },
      { name: 'notion_pages', person: 'none' },
    ]);
    assert.deepEqual(parsed.issues, []);
    assert.equal(parsed.tables.length, 4);
    assert.equal(parsed.tables[3]?.person, 'none');
    const participants = parsed.tables[1]?.person;
    assert.ok(participants !== 'none' && participants);
    assert.deepEqual(participants.set, { principal_id: 'pseudonym', display_name: { value: 'removed' }, email: null });
    assert.deepEqual(participants.free_text, ['note']);
  });

  it('absent means nothing declared', () => {
    assert.deepEqual(parseSqlTablesDeclaration(undefined), { tables: [], issues: [] });
  });

  it('refuses identifiers that could escape a quoted name', () => {
    for (const name of ['Users', 'a"; drop table x; --', 'x y', '', 'a'.repeat(64), 'public.users']) {
      const parsed = parseSqlTablesDeclaration([{ name, person: 'none' }]);
      assert.deepEqual(parsed.issues, [{ at: 'tables[0].name', problem: 'invalid_name' }], name);
    }
    const column = parseSqlTablesDeclaration([
      { name: 't', person: { keys: [{ column: 'a-b', form: 'email' }], action: 'delete' } },
    ]);
    assert.equal(column.issues[0]?.problem, 'invalid_column');
  });

  it('refuses an unknown form, a channel on another form, a bad json path', () => {
    const cases: Array<[unknown, string]> = [
      [{ column: 'c', form: 'phone' }, 'invalid_form'],
      [{ column: 'c', form: 'email', channel: 'teams' }, 'invalid_channel'],
      [{ column: 'c', form: 'channel_user_id', channel: 'Te ams' }, 'invalid_channel'],
      [{ column: 'c', form: 'email', json_path: [] }, 'invalid_json_path'],
      [{ column: 'c', form: 'email', json_path: ['*', 'a', '*'] }, 'invalid_json_path'],
      [{ column: 'c', form: 'email', json_path: ['a\u0000'] }, 'invalid_json_path'],
    ];
    for (const [key, problem] of cases) {
      const parsed = parseSqlTablesDeclaration([{ name: 't', person: { keys: [key], action: 'delete' } }]);
      assert.equal(parsed.issues[0]?.problem, problem, JSON.stringify(key));
      assert.equal(parsed.tables.length, 0);
    }
    const narrowed = parseSqlTablesDeclaration([
      { name: 't', person: { keys: [{ column: 'c', form: 'channel_user_id', channel: 'telegram' }], action: 'delete' } },
    ]);
    assert.deepEqual(narrowed.issues, []);
  });

  it('anonymize needs a set entry per key column; json keys never take a pseudonym', () => {
    const missing = parseSqlTablesDeclaration([
      {
        name: 't',
        person: { keys: [{ column: 'a', form: 'email' }], action: 'anonymize', set: { b: null } },
      },
    ]);
    assert.equal(missing.issues[0]?.problem, 'key_column_not_set');
    const noSet = parseSqlTablesDeclaration([
      { name: 't', person: { keys: [{ column: 'a', form: 'email' }], action: 'anonymize' } },
    ]);
    assert.equal(noSet.issues[0]?.problem, 'invalid_set');
    const jsonPseudonym = parseSqlTablesDeclaration([
      {
        name: 't',
        person: {
          keys: [{ column: 'j', json_path: ['u'], form: 'email' }],
          action: 'anonymize',
          set: { j: 'pseudonym' },
        },
      },
    ]);
    assert.equal(jsonPseudonym.issues[0]?.problem, 'json_key_pseudonym');
    const setWithDelete = parseSqlTablesDeclaration([
      { name: 't', person: { keys: [{ column: 'a', form: 'email' }], action: 'delete', set: { a: null } } },
    ]);
    assert.equal(setWithDelete.issues[0]?.problem, 'set_with_delete');
    const badValue = parseSqlTablesDeclaration([
      {
        name: 't',
        person: { keys: [{ column: 'a', form: 'email' }], action: 'anonymize', set: { a: { value: 1 } } },
      },
    ]);
    assert.equal(badValue.issues[0]?.problem, 'invalid_set');
  });

  it('refuses duplicates, non-lists, too many keys and a bad person block', () => {
    assert.equal(parseSqlTablesDeclaration('t').issues[0]?.problem, 'not_a_list');
    const dup = parseSqlTablesDeclaration([
      { name: 't', person: 'none' },
      { name: 't', person: 'none' },
    ]);
    assert.deepEqual(dup.issues, [{ at: 'tables[1].name', problem: 'duplicate_name' }]);
    const keys = Array.from({ length: PERSON_DATA_MAX_KEYS + 1 }, () => ({ column: 'a', form: 'email' }));
    assert.equal(parseSqlTablesDeclaration([{ name: 't', person: { keys, action: 'delete' } }]).issues[0]?.problem, 'invalid_keys');
    assert.equal(parseSqlTablesDeclaration([{ name: 't', person: 'nothing' }]).issues[0]?.problem, 'invalid_person');
    assert.equal(parseSqlTablesDeclaration([{ name: 't' }]).issues[0]?.problem, 'invalid_person');
    assert.equal(
      parseSqlTablesDeclaration([{ name: 't', person: { keys: [{ column: 'a', form: 'email' }], action: 'drop' } }]).issues[0]
        ?.problem,
      'invalid_action',
    );
  });
});

describe('person paths', () => {
  it('reads a template with one placeholder below the tree', () => {
    assert.equal(personPathForm('pairings/dm/{channel_user_id}.json'), 'channel_user_id');
    assert.equal(personPathForm('pairings/{idaria_user_id}'), 'idaria_user_id');
    const parsed = parsePersonPathsDeclaration(['pairings/dm/{channel_user_id}.json']);
    assert.deepEqual(parsed, { paths: ['pairings/dm/{channel_user_id}.json'], issues: [] });
  });

  it('refuses escapes, absolute paths, two placeholders, an unknown form', () => {
    for (const template of [
      '/pairings/{email}',
      'pairings/../x/{email}',
      '{email}/x',
      'pairings/{email}/{principal}',
      'pairings/{phone}',
      'pairings',
      'pairings//{email}',
      'pairings/{email',
      'pairings/x\\{email}',
    ]) {
      assert.equal(personPathForm(template), undefined, template);
    }
    const parsed = parsePersonPathsDeclaration(['pairings/{phone}', 3]);
    assert.equal(parsed.paths.length, 0);
    assert.equal(parsed.issues.length, 2);
    assert.equal(parsePersonPathsDeclaration('x').issues[0]?.problem, 'not_a_list');
  });
});
