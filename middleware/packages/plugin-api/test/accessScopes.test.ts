import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  ACCESS_SCOPES_MAX_DECLARED,
  ACCESS_SCOPE_LABEL_MAX_LENGTH,
  ACCESS_SCOPE_REQUIRED_CODE,
  AccessScopeRequiredError,
  accessScopeCapability,
  isAccessScopeId,
  parseAccessScopeCapability,
  parseAccessScopesDeclaration,
  readRouteCaller,
  requireRouteScope,
  routeScopeGuard,
  type RouteCaller,
} from '../src/accessScopes.js';

const entry = (id: string): Record<string, unknown> => ({
  id,
  label: { en: 'Absences', de: 'Abwesenheiten' },
  reason: 'Shows who is absent.',
});

describe('parseAccessScopesDeclaration (ADR 0424)', () => {
  it('reads a valid declaration and turns a bare string into English', () => {
    const parsed = parseAccessScopesDeclaration([entry('hr.absences'), entry('hr.birthdays')]);
    assert.deepEqual(parsed.rejected, []);
    assert.deepEqual(parsed.scopes, [
      {
        id: 'hr.absences',
        label: { en: 'Absences', de: 'Abwesenheiten' },
        reason: { en: 'Shows who is absent.' },
      },
      {
        id: 'hr.birthdays',
        label: { en: 'Absences', de: 'Abwesenheiten' },
        reason: { en: 'Shows who is absent.' },
      },
    ]);
  });

  it('reads an absent declaration as no scopes', () => {
    assert.deepEqual(parseAccessScopesDeclaration(undefined), { scopes: [], rejected: [] });
    assert.deepEqual(parseAccessScopesDeclaration(null), { scopes: [], rejected: [] });
  });

  it('reads nothing from a declaration that is not a list', () => {
    const parsed = parseAccessScopesDeclaration({ id: 'hr.absences' });
    assert.deepEqual(parsed.scopes, []);
    assert.deepEqual(parsed.rejected, [{ index: -1, problem: 'not_a_list' }]);
  });

  it('leaves an invalid entry out and never repairs it', () => {
    const parsed = parseAccessScopesDeclaration([
      'hr.absences',
      entry('HR.Absences'),
      entry('hr:absences'),
      entry('hr..absences'),
      entry('*'),
      { id: 'hr.no_label', reason: 'r' },
      { id: 'hr.empty_label', label: { en: '  ' }, reason: 'r' },
      { id: 'hr.long_label', label: 'x'.repeat(ACCESS_SCOPE_LABEL_MAX_LENGTH + 1), reason: 'r' },
      { id: 'hr.no_reason', label: 'l' },
      { id: 'hr.bad_reason', label: 'l', reason: { en: 7 } },
      { id: 'hr.bad_locale', label: { 'not a locale': 'l' }, reason: 'r' },
      entry('hr.ok'),
    ]);
    assert.deepEqual(parsed.scopes.map((s) => s.id), ['hr.ok']);
    assert.deepEqual(
      parsed.rejected.map((r) => [r.index, r.problem]),
      [
        [0, 'not_an_entry'],
        [1, 'invalid_id'],
        [2, 'invalid_id'],
        [3, 'invalid_id'],
        [4, 'invalid_id'],
        [5, 'invalid_label'],
        [6, 'invalid_label'],
        [7, 'invalid_label'],
        [8, 'invalid_reason'],
        [9, 'invalid_reason'],
        [10, 'invalid_label'],
      ],
    );
  });

  it('keeps the first of two entries with one id', () => {
    const parsed = parseAccessScopesDeclaration([
      entry('hr.absences'),
      { ...entry('hr.absences'), label: 'Other' },
    ]);
    assert.equal(parsed.scopes.length, 1);
    assert.deepEqual(parsed.scopes[0]?.label, { en: 'Absences', de: 'Abwesenheiten' });
    assert.deepEqual(parsed.rejected, [{ index: 1, id: 'hr.absences', problem: 'duplicate_id' }]);
  });

  it('reads at most the declared maximum', () => {
    const many = Array.from({ length: ACCESS_SCOPES_MAX_DECLARED + 2 }, (_, i) => entry(`s${i}`));
    const parsed = parseAccessScopesDeclaration(many);
    assert.equal(parsed.scopes.length, ACCESS_SCOPES_MAX_DECLARED);
    assert.deepEqual(parsed.rejected.map((r) => r.problem), ['too_many', 'too_many']);
  });
});

describe('scope ids and capability tokens (ADR 0424)', () => {
  it('accepts lower-case dotted ids only', () => {
    for (const id of ['hr', 'hr.absences', 'a1.b_2']) assert.equal(isAccessScopeId(id), true, id);
    for (const id of ['', 'Hr', '1hr', 'hr.', '.hr', 'hr-absences', 'hr:x', '*', 'x'.repeat(65), 7, null]) {
      assert.equal(isAccessScopeId(id), false, String(id));
    }
  });

  it('round-trips a token, also for a plugin id with a scope and a slash', () => {
    const token = accessScopeCapability('@idaria/agent-example', 'hr.absences');
    assert.equal(token, 'scope:@idaria/agent-example:hr.absences');
    assert.deepEqual(parseAccessScopeCapability(token), {
      pluginId: '@idaria/agent-example',
      scopeId: 'hr.absences',
    });
  });

  it('builds no token for an invalid scope id and reads none from a wildcard', () => {
    assert.throws(() => accessScopeCapability('@idaria/agent-example', '*'));
    assert.throws(() => accessScopeCapability(' ', 'hr.absences'));
    for (const token of ['scope:*', 'scope:@idaria/agent-example:*', 'scope:hr.absences', 'tool:hr.absences', 'scope::hr']) {
      assert.equal(parseAccessScopeCapability(token), undefined, token);
    }
  });
});

const caller = (scopes: RouteCaller['scopes'], administrator = false): RouteCaller => ({
  kind: 'teams-sso',
  principal: 'user:mira.sonntag@example.com',
  administrator,
  scopes,
});

describe('requireRouteScope (ADR 0424)', () => {
  it('refuses when the host stated no caller', () => {
    for (const req of [{}, undefined, null, 'req', { idariaCaller: undefined }]) {
      assert.throws(
        () => requireRouteScope(req, 'hr.absences'),
        (err: unknown) => err instanceof AccessScopeRequiredError && err.refusal === 'no_caller',
      );
    }
  });

  it('refuses a caller value that is not a well-formed RouteCaller', () => {
    const malformed: unknown[] = [
      { kind: 'public', administrator: false, scopes: [{ id: 'hr.absences', via: 'binding' }] },
      { kind: 'session', scopes: [{ id: 'hr.absences', via: 'binding' }] },
      { kind: 'session', administrator: 'yes', scopes: [{ id: 'hr.absences', via: 'binding' }] },
      { kind: 'session', administrator: true, scopes: ['hr.absences'] },
      { kind: 'session', administrator: true, scopes: [{ id: 'hr.absences', via: 'role' }] },
      { kind: 'session', administrator: true, scopes: 'hr.absences' },
      { kind: 'session', principal: 7, administrator: true, scopes: [] },
    ];
    for (const idariaCaller of malformed) {
      assert.equal(readRouteCaller({ idariaCaller }), undefined);
      assert.throws(() => requireRouteScope({ idariaCaller }, 'hr.absences'), AccessScopeRequiredError);
    }
  });

  it('refuses a caller who holds another scope, an administrator flag alone included', () => {
    const req = { idariaCaller: caller([{ id: 'hr.birthdays', via: 'binding' }], true) };
    assert.throws(
      () => requireRouteScope(req, 'hr.absences'),
      (err: unknown) => err instanceof AccessScopeRequiredError && err.refusal === 'not_held',
    );
  });

  it('returns the caller who holds the scope, by binding or as administrator', () => {
    const bound = caller([{ id: 'hr.absences', via: 'binding' }]);
    assert.equal(requireRouteScope({ idariaCaller: bound }, 'hr.absences'), bound);
    const admin = caller([{ id: 'hr.absences', via: 'administrator' }], true);
    assert.equal(requireRouteScope({ idariaCaller: admin }, 'hr.absences'), admin);
  });

  it('carries a response that names no scope', () => {
    const err = new AccessScopeRequiredError('hr.absences', 'not_held');
    assert.equal(err.status, 403);
    assert.deepEqual(err.toResponseBody(), {
      code: ACCESS_SCOPE_REQUIRED_CODE,
      message: 'You do not have access to this.',
    });
    assert.equal(JSON.stringify(err.toResponseBody()).includes('hr.absences'), false);
  });
});

describe('routeScopeGuard (ADR 0424)', () => {
  const run = (req: unknown): { status?: number; body?: unknown; nextCalls: unknown[][] } => {
    const seen: { status?: number; body?: unknown; nextCalls: unknown[][] } = { nextCalls: [] };
    const res = {
      status(code: number) {
        seen.status = code;
        return {
          json(body: unknown) {
            seen.body = body;
            return undefined;
          },
        };
      },
    };
    routeScopeGuard('hr.absences')(req, res, (...args: unknown[]) => {
      seen.nextCalls.push(args);
    });
    return seen;
  };

  it('answers 403 and does not call the handler without the scope', () => {
    const seen = run({});
    assert.equal(seen.status, 403);
    assert.deepEqual(seen.body, { code: 'access.scope_required', message: 'You do not have access to this.' });
    assert.deepEqual(seen.nextCalls, []);
  });

  it('passes a caller who holds the scope on, once and without an error', () => {
    const seen = run({ idariaCaller: caller([{ id: 'hr.absences', via: 'binding' }]) });
    assert.equal(seen.status, undefined);
    assert.deepEqual(seen.nextCalls, [[]]);
  });
});
