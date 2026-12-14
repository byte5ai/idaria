import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { PersonRowDeclaration } from '@idaria/plugin-api';

import {
  buildPersonValueSets,
  selectorIdentity,
  valuesForKey,
} from '../src/services/personIdentityValues.js';
import {
  PSEUDONYM_LENGTH,
  anonymizeStatement,
  columnMismatch,
  countStatement,
  deleteStatement,
  newPseudonym,
  uniqueConflictStatement,
  uniqueIndexRisks,
  type ColumnInfo,
  type ResolvedTable,
  type UniqueIndexInfo,
} from '../src/services/pluginPersonDataSql.js';

/**
 * ADR 0426 — the SQL of the plugin layer and the value sets it binds. The
 * statements carry identifiers from the catalog and the validated declaration
 * only; every value, path segment and the pseudonym is a parameter.
 */

const IDARIA_USER = '4c1d7e20-0000-4000-8000-00000000c0de';
const ACCOUNT = '9a8b7c6d-0000-4000-8000-0000000000aa';
const AAD = 'A1B2C3D4-0000-4000-8000-0000000000AD';

const sets = buildPersonValueSets({
  idariaUserId: IDARIA_USER,
  accountIds: [ACCOUNT],
  identities: [
    { channelKind: 'teams', channelUserId: AAD },
    { channelKind: 'web', channelUserId: ACCOUNT },
    { channelKind: 'telegram', channelUserId: '777001' },
  ],
  emails: ['Testperson.Alpha@Example.test'],
  accountAadObjectIds: ['e1e1e1e1-0000-4000-8000-0000000000e1'],
});

function cols(entries: Record<string, Partial<ColumnInfo>>): Map<string, ColumnInfo> {
  return new Map(Object.entries(entries).map(([k, v]) => [k, { type: 'text', nullable: true, ...v }]));
}

const table: ResolvedTable = {
  schema: 'public',
  table: 'plg_acme_tool_participants',
  columns: cols({ principal_id: {}, email: {}, state: { type: 'jsonb' }, display_name: {}, note: {} }),
};

describe('person value sets (ADR 0426 D3)', () => {
  it('builds one set per form from the plan', () => {
    assert.deepEqual(sets.forms.idaria_user_id, [IDARIA_USER]);
    assert.deepEqual(sets.forms.account_id, [ACCOUNT]);
    assert.deepEqual(sets.forms.channel_identity, [`teams:${AAD}`, `web:${ACCOUNT}`, 'telegram:777001']);
    assert.deepEqual(sets.forms.channel_user_id, [AAD, ACCOUNT, '777001']);
    // Teams identities plus the Entra ids of the accounts, lower case.
    assert.deepEqual(sets.forms.aad_object_id, [AAD.toLowerCase(), 'e1e1e1e1-0000-4000-8000-0000000000e1']);
    // ADR 0032: `user:<channel-user-id>`, canonical lower case.
    assert.ok(sets.forms.principal.includes(`user:${AAD.toLowerCase()}`));
    assert.ok(sets.forms.principal.includes('user:777001'));
    // Spec 2042 §5.3: `user:<kind>-…:<id>` and `user:<e-mail>`.
    assert.ok(sets.forms.routing_principal.includes(`user:teams-aad:${AAD.toLowerCase()}`));
    assert.ok(sets.forms.routing_principal.includes('user:telegram-chat:777001'));
    assert.ok(sets.forms.routing_principal.includes('user:testperson.alpha@example.test'));
    assert.deepEqual(sets.forms.email, ['testperson.alpha@example.test']);
  });

  it('narrows channel_user_id by channel', () => {
    assert.deepEqual(valuesForKey(sets, { column: 'c', form: 'channel_user_id', channel: 'telegram' }), ['777001']);
    assert.deepEqual(valuesForKey(sets, { column: 'c', form: 'channel_user_id', channel: 'slack' }), []);
  });

  it('reads a <kind>~<id> selector as its own identity', () => {
    assert.deepEqual(selectorIdentity('telegram~5550001'), [{ channelKind: 'telegram', channelUserId: '5550001' }]);
    assert.deepEqual(selectorIdentity(IDARIA_USER), []);
    assert.deepEqual(selectorIdentity('~x'), []);
  });
});

describe('plugin purge statements (ADR 0426)', () => {
  const person: PersonRowDeclaration = {
    keys: [
      { column: 'principal_id', form: 'principal' },
      { column: 'state', json_path: ['organizer', 'aadObjectId'], form: 'aad_object_id' },
      { column: 'state', json_path: ['votes', '*', 'by'], form: 'idaria_user_id' },
    ],
    action: 'delete',
  };

  it('binds every value and path segment; identifiers are quoted', () => {
    const statement = countStatement(table, person, sets);
    assert.ok(statement);
    assert.match(statement.text, /^SELECT count\(\*\)::int AS n FROM "public"\."plg_acme_tool_participants" AS t WHERE /);
    // Case-insensitive forms lower the column side.
    assert.match(statement.text, /lower\(t\."principal_id"::text\) = ANY\(\$1::text\[\]\)/);
    assert.match(statement.text, /t\."state"::jsonb #>> \$3::text\[\]/);
    assert.match(statement.text, /jsonb_array_elements\(CASE WHEN jsonb_typeof/);
    for (const value of [...sets.forms.principal, AAD.toLowerCase(), IDARIA_USER, 'organizer', 'votes']) {
      assert.ok(!statement.text.includes(value), `value ${value} leaked into SQL text`);
    }
    assert.deepEqual(statement.values[2], ['organizer', 'aadObjectId']);
    assert.deepEqual(statement.values[4], ['votes']);
    assert.deepEqual(statement.values[5], ['by']);
  });

  it('keeps a hostile json path segment a parameter', () => {
    const hostile: PersonRowDeclaration = {
      keys: [{ column: 'state', json_path: ["x'); DROP TABLE users; --"], form: 'email' }],
      action: 'delete',
    };
    const statement = deleteStatement(table, hostile, sets);
    assert.ok(statement);
    assert.ok(!statement.text.includes('DROP'));
    assert.deepEqual(statement.values[1], ["x'); DROP TABLE users; --"]);
  });

  it('refuses an identifier outside the declaration grammar', () => {
    const bad: ResolvedTable = { ...table, table: 'x"; drop' };
    assert.throws(() => countStatement(bad, person, sets), /refusing identifier/);
  });

  it('builds no statement when no key has a value', () => {
    const empty = buildPersonValueSets({ accountIds: [], identities: [], emails: [] });
    assert.equal(countStatement(table, person, empty), undefined);
  });

  it('returns the object keys of deleted rows when asked', () => {
    const statement = deleteStatement(
      { schema: 'public', table: 'teams_attachments', columns: cols({ user_id: {}, storage_key: {} }) },
      { keys: [{ column: 'user_id', form: 'aad_object_id' }], action: 'delete' },
      sets,
      'storage_key',
    );
    assert.ok(statement);
    assert.match(statement.text, / RETURNING t\."storage_key"::text AS object_key$/);
  });

  it('anonymize binds replacement texts and the pseudonym; json columns get a json string', () => {
    const anon: PersonRowDeclaration = {
      keys: [
        { column: 'principal_id', form: 'principal' },
        { column: 'state', json_path: ['organizer', 'aadObjectId'], form: 'aad_object_id' },
      ],
      action: 'anonymize',
      set: { principal_id: 'pseudonym', display_name: { value: 'removed' }, email: null, state: null },
    };
    const statement = anonymizeStatement(table, anon, sets, 'purged:secret-run-value');
    assert.ok(statement);
    assert.match(statement.text, /^UPDATE "public"\."plg_acme_tool_participants" AS t SET "principal_id" = \$1, "display_name" = \$2, "email" = NULL, "state" = NULL WHERE /);
    assert.ok(!statement.text.includes('purged:'));
    assert.equal(statement.values[0], 'purged:secret-run-value');
    assert.equal(statement.values[1], 'removed');
    const json = anonymizeStatement(table, { ...anon, set: { principal_id: null, state: { value: 'gone' } } }, sets, 'p');
    assert.match(json?.text ?? '', /"state" = to_jsonb\(\$1::text\)/);
  });

  it('reports a declaration that does not fit the live columns', () => {
    const live = cols({ a: {}, j: { type: 'jsonb' }, n: { nullable: false }, u: { type: 'uuid' } });
    const key = (column: string, jsonPath?: string[]): PersonRowDeclaration['keys'][number] => ({
      column,
      form: 'email',
      ...(jsonPath ? { json_path: jsonPath } : {}),
    });
    assert.equal(columnMismatch({ keys: [key('missing')], action: 'delete' }, live), 'column_missing');
    assert.equal(columnMismatch({ keys: [key('a', ['x'])], action: 'delete' }, live), 'json_path_not_json');
    assert.equal(columnMismatch({ keys: [key('n')], action: 'anonymize', set: { n: null } }, live), 'set_not_nullable');
    assert.equal(columnMismatch({ keys: [key('a')], action: 'anonymize', set: { a: null, u: 'pseudonym' } }, live), 'set_type_mismatch');
    assert.equal(columnMismatch({ keys: [key('a')], action: 'anonymize', set: { a: null, u: null } }, live), undefined);
    assert.equal(columnMismatch({ keys: [key('j', ['x'])], action: 'delete' }, live), undefined);
  });

  it('refuses a key on json without a path and a key on an array column', () => {
    const live = cols({ j: { type: 'jsonb' }, js: { type: 'json' }, arr: { type: '_text', isArray: true } });
    assert.equal(columnMismatch({ keys: [{ column: 'j', form: 'email' }], action: 'delete' }, live), 'json_column_without_path');
    assert.equal(columnMismatch({ keys: [{ column: 'js', form: 'email' }], action: 'delete' }, live), 'json_column_without_path');
    assert.equal(columnMismatch({ keys: [{ column: 'arr', form: 'principal' }], action: 'delete' }, live), 'array_column');
    assert.equal(
      columnMismatch({ keys: [{ column: 'arr', json_path: ['x'], form: 'principal' }], action: 'delete' }, live),
      'array_column',
    );
  });

  it('refuses a pseudonym or value longer than a varchar(n)/char(n)', () => {
    assert.equal(newPseudonym().length, PSEUDONYM_LENGTH);
    const live = cols({
      short: { type: 'varchar', maxLength: PSEUDONYM_LENGTH - 1 },
      fits: { type: 'varchar', maxLength: PSEUDONYM_LENGTH },
      tiny: { type: 'bpchar', maxLength: 3 },
    });
    const anon = (set: NonNullable<PersonRowDeclaration['set']>): PersonRowDeclaration => ({
      keys: [{ column: 'fits', form: 'principal' }],
      action: 'anonymize',
      set: { fits: 'pseudonym', ...set },
    });
    assert.equal(columnMismatch(anon({ short: 'pseudonym' }), live), 'set_too_long');
    assert.equal(columnMismatch(anon({ tiny: { value: 'gone' } }), live), 'set_too_long');
    assert.equal(columnMismatch(anon({ tiny: { value: 'x' } }), live), undefined);
    assert.equal(columnMismatch(anon({}), live), undefined);
  });
});

describe('unique indexes vs one pseudonym per run (ADR 0426 D1)', () => {
  const unique = (columns: string[], extra: Partial<UniqueIndexInfo> = {}): UniqueIndexInfo => ({
    name: `u_${columns.join('_')}`,
    columns,
    hasExpression: false,
    nullsNotDistinct: false,
    ...extra,
  });
  const anon: PersonRowDeclaration = {
    keys: [
      { column: 'principal_id', form: 'principal' },
      { column: 'email', form: 'email' },
    ],
    action: 'anonymize',
    set: { principal_id: 'pseudonym', display_name: { value: 'removed' }, email: null },
  };

  it('a fixed value without a pseudonym in the index is a static conflict', () => {
    assert.deepEqual(uniqueIndexRisks(anon, [unique(['meeting', 'display_name'])]), ['conflict']);
    assert.deepEqual(uniqueIndexRisks(anon, [unique(['display_name'])]), ['conflict']);
    // NULLS NOT DISTINCT: the null written collides like a value.
    assert.deepEqual(uniqueIndexRisks(anon, [unique(['meeting', 'email'], { nullsNotDistinct: true })]), ['conflict']);
  });

  it('a pseudonym in the index is checked on the data, grouped by the unwritten columns', () => {
    assert.deepEqual(uniqueIndexRisks(anon, [unique(['meeting', 'principal_id'])]), [
      { index: 'u_meeting_principal_id', groupBy: ['meeting'], nullsNotDistinct: false },
    ]);
    assert.deepEqual(uniqueIndexRisks(anon, [unique(['principal_id', 'display_name'])]), [
      { index: 'u_principal_id_display_name', groupBy: [], nullsNotDistinct: false },
    ]);
  });

  it('ignores indexes it cannot break', () => {
    // Nothing written, or a null written (nulls distinct).
    assert.deepEqual(uniqueIndexRisks(anon, [unique(['id']), unique(['meeting', 'email'])]), []);
  });

  it('builds the duplicate check with bound values and quoted columns', () => {
    const statement = uniqueConflictStatement(table, anon, sets, { index: 'u', groupBy: ['note'], nullsNotDistinct: false });
    assert.ok(statement);
    assert.match(statement.text, /^SELECT EXISTS \(SELECT 1 FROM "public"\."plg_acme_tool_participants" AS t WHERE \(.+\) AND t\."note" IS NOT NULL GROUP BY t\."note" HAVING count\(\*\) > 1\) AS conflict$/);
    assert.ok(!statement.text.includes('testperson'));
    const all = uniqueConflictStatement(table, anon, sets, { index: 'u', groupBy: [], nullsNotDistinct: false });
    assert.match(all?.text ?? '', /GROUP BY \(\) HAVING/);
  });
});
