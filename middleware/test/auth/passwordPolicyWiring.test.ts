import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * ADR 0396 — the policy resolved at boot has to reach every place that sets
 * or watches a password. Three of those take it as an optional dependency
 * (so harnesses keep compiling) and fall back to strict or, for the sign-in
 * watch, to doing nothing. A refactor that drops one argument would therefore
 * pass every behavioural test. This pins the wiring in `src/index.ts` as
 * text, like the other wiring guards do.
 */

const here = dirname(fileURLToPath(import.meta.url));
const index = readFileSync(resolve(here, '../../src/index.ts'), 'utf8');

/** The source of one call, from its name to the end of its argument list. */
function callOf(name: string): string {
  const start = index.indexOf(`${name}(`);
  assert.notEqual(start, -1, `${name}( is not called in src/index.ts`);
  let depth = 0;
  for (let i = start + name.length; i < index.length; i += 1) {
    if (index[i] === '(') depth += 1;
    if (index[i] === ')') {
      depth -= 1;
      if (depth === 0) return index.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced call of ${name}`);
}

describe('password policy wiring in src/index.ts (ADR 0396)', () => {
  it('resolves one policy from the setting, NODE_ENV and the public base URL', () => {
    const call = callOf('createBootPasswordPolicy');
    assert.match(call, /configured:\s*config\.AUTH_PASSWORD_POLICY/);
    assert.match(call, /nodeEnv:\s*process\.env\['NODE_ENV'\]/);
    assert.match(call, /publicBaseUrl:\s*config\.PUBLIC_BASE_URL/);
  });

  it('resolves it before the environment seed can set a password', () => {
    assert.ok(index.indexOf('createBootPasswordPolicy(') < index.indexOf('runAuthBootstrap('));
  });

  for (const consumer of [
    'runAuthBootstrap',
    'createAuthRouter',
    'createAdminUsersRouter',
    'createAdminAuthRouter',
  ]) {
    it(`${consumer} gets the policy`, () => {
      assert.match(callOf(consumer), /\n\s*passwordPolicy,\n/);
    });
  }

  it('sign-in watches with the same policy', () => {
    assert.match(callOf('new LocalPasswordProvider'), /policy:\s*passwordPolicy/);
  });

  it('the public /health handler knows nothing about it', () => {
    const start = index.indexOf("app.get('/health'");
    assert.notEqual(start, -1);
    const handler = index.slice(start, index.indexOf('WELL_KNOWN_PATH', start));
    assert.ok(!/password/i.test(handler), '/health must not report the password policy (ADR 0148)');
  });
});
