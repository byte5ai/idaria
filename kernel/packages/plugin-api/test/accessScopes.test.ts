import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  ACCESS_SCOPES_MAX_DECLARED,
  ACCESS_SCOPE_ID_MAX_LENGTH,
  ACCESS_SCOPE_LABEL_MAX_LENGTH,
  ACCESS_SCOPE_REASON_MAX_LENGTH,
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
  type TurnScopeCheck,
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

  it('accepts values exactly at each limit and rejects one past it', () => {
    const longestId = 'a'.repeat(ACCESS_SCOPE_ID_MAX_LENGTH);
    const atLimit = parseAccessScopesDeclaration([
      {
        id: longestId,
        label: 'l'.repeat(ACCESS_SCOPE_LABEL_MAX_LENGTH),
        reason: 'r'.repeat(ACCESS_SCOPE_REASON_MAX_LENGTH),
      },
    ]);
    assert.deepEqual(atLimit.rejected, []);
    assert.equal(atLimit.scopes[0]?.id, longestId);

    const pastLimit = parseAccessScopesDeclaration([
      { id: `${longestId}a`, label: 'l', reason: 'r' },
      { id: 'hr.label', label: 'l'.repeat(ACCESS_SCOPE_LABEL_MAX_LENGTH + 1), reason: 'r' },
      { id: 'hr.reason', label: 'l', reason: 'r'.repeat(ACCESS_SCOPE_REASON_MAX_LENGTH + 1) },
      { id: 7, label: 'l', reason: 'r' },
    ]);
    assert.deepEqual(pastLimit.scopes, []);
    assert.deepEqual(
      pastLimit.rejected.map((r) => r.problem),
      ['invalid_id', 'invalid_label', 'invalid_reason', 'invalid_id'],
    );

    const exactlyMax = Array.from({ length: ACCESS_SCOPES_MAX_DECLARED }, (_, i) => entry(`s${i}`));
    const full = parseAccessScopesDeclaration(exactlyMax);
    assert.equal(full.scopes.length, ACCESS_SCOPES_MAX_DECLARED);
    assert.deepEqual(full.rejected, []);
  });

  it('keeps the filled entries of a locale map and accepts a regional tag', () => {
    const parsed = parseAccessScopesDeclaration([
      { id: 'hr.absences', label: { en: 'Absences', de: '   ', 'pt-BR': 'Ausências' }, reason: { de: 'Grund' } },
    ]);
    assert.deepEqual(parsed.rejected, []);
    assert.deepEqual(parsed.scopes[0]?.label, { en: 'Absences', 'pt-BR': 'Ausências' });
    assert.deepEqual(parsed.scopes[0]?.reason, { de: 'Grund' });
  });

  it('accepts a text with 32 locales and rejects one with 33', () => {
    const locales = (count: number): Record<string, string> =>
      Object.fromEntries(
        Array.from({ length: count }, (_, i) => [`a${String.fromCharCode(97 + (i % 26))}-X${i}x`, 'text']),
      );
    const atLimit = parseAccessScopesDeclaration([{ id: 'hr.absences', label: locales(32), reason: 'r' }]);
    assert.deepEqual(atLimit.rejected, []);
    assert.equal(Object.keys(atLimit.scopes[0]?.label ?? {}).length, 32);
    const pastLimit = parseAccessScopesDeclaration([{ id: 'hr.absences', label: locales(33), reason: 'r' }]);
    assert.deepEqual(pastLimit.rejected.map((r) => r.problem), ['invalid_label']);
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
    for (const pluginId of ['Has Space', 'a:b', '@Scope/x', '@idaria/', '']) {
      assert.throws(() => accessScopeCapability(pluginId, 'hr.absences'), pluginId);
      assert.equal(parseAccessScopeCapability(`scope:${pluginId}:hr.absences`), undefined, pluginId);
    }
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
      { kind: 'custom', administrator: true, scopes: [{ id: 'hr.absences', via: 'administrator' }] },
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

  it('keeps scope and reason out of what a serializer of own properties sees', () => {
    const err = new AccessScopeRequiredError('hr.absences', 'not_held');
    assert.equal(err.scopeId, 'hr.absences');
    assert.equal(err.refusal, 'not_held');
    assert.equal(Object.keys(err).includes('scopeId'), false);
    assert.equal(Object.keys(err).includes('refusal'), false);
    const serialized = JSON.stringify({ ...err, message: err.message });
    assert.equal(serialized.includes('hr.absences'), false);
    assert.equal(serialized.includes('not_held'), false);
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

  it('answers 403 for a caller value that is not a well-formed RouteCaller', () => {
    const seen = run({ idariaCaller: { kind: 'session', administrator: true, scopes: ['hr.absences'] } });
    assert.equal(seen.status, 403);
    assert.deepEqual(seen.nextCalls, []);
  });

  it('#2760: hands every unexpected failure on as a real Error, never as a value Express skips', () => {
    for (const thrown of ['route', 'router', undefined, null, 0, '', { code: 'x' }]) {
      const req = {
        get idariaCaller(): never {
          throw thrown;
        },
      };
      const seen = run(req);
      assert.equal(seen.status, undefined);
      assert.equal(seen.nextCalls.length, 1);
      const [err] = seen.nextCalls[0]!;
      assert.ok(err instanceof Error, `thrown ${String(thrown)}`);
      assert.equal((err as Error).cause, thrown);
    }
    const original = new TypeError('boom');
    const seen = run({
      get idariaCaller(): never {
        throw original;
      },
    });
    assert.deepEqual(seen.nextCalls, [[original]], 'an Error goes on unchanged');
  });

  it('passes a caller who holds the scope on, once and without an error', () => {
    const seen = run({ idariaCaller: caller([{ id: 'hr.absences', via: 'binding' }]) });
    assert.equal(seen.status, undefined);
    assert.deepEqual(seen.nextCalls, [[]]);
  });
});

describe('TurnScopeCheck (ADR 0424)', () => {
  // Compiles only while the union has exactly these outcomes: a new one must
  // be decided here, so a plugin's switch cannot fall through to "allowed".
  const mayServe = (check: TurnScopeCheck): boolean => {
    switch (check.outcome) {
      case 'held':
        return check.by === 'readers';
      case 'refused':
        return false;
      default: {
        const unreachable: never = check;
        return unreachable;
      }
    }
  };

  it('lets a plugin tell checked readers from an unattended run and a refusal', () => {
    assert.equal(mayServe({ outcome: 'held', by: 'readers' }), true);
    assert.equal(mayServe({ outcome: 'held', by: 'originator', run: 'schedule' }), false);
    assert.equal(mayServe({ outcome: 'refused', reason: 'no_originator' }), false);
    assert.equal(mayServe({ outcome: 'refused', reason: 'unattributed' }), false);
  });
});
