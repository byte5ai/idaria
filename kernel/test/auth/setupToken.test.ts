/**
 * Administrator authorisation for the first-user wizard (`auth/setupToken.ts`).
 *
 * The policy is small but it decides who can become admin of a fresh
 * install, so each branch is pinned. There is no exemption: the desktop app's
 * (its supervisor's flag plus a loopback bind) went with the app (ADR 0481),
 * and no bind address, request header or public URL ever skips the token.
 */

import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  generateSetupToken,
  initSetupToken,
  resolveSetupTokenPolicy,
  setupWizardOpenAtBoot,
  setupTokenMatches,
  type SetupTokenPolicyInput,
  type SetupTokenStore,
} from '../../src/auth/setupToken.js';

const OPEN: SetupTokenPolicyInput = {
  configured: undefined,
  setupRequired: true,
  localProviderActive: true,
};

describe('resolveSetupTokenPolicy', () => {
  it('an administrator-configured token always wins', () => {
    for (const input of [OPEN, { ...OPEN, setupRequired: false }]) {
      assert.deepEqual(
        resolveSetupTokenPolicy({ ...input, configured: 'admin-chosen-token-123' }),
        { kind: 'env', token: 'admin-chosen-token-123' },
      );
    }
  });

  it('no wizard on this boot → no token needed', () => {
    assert.deepEqual(resolveSetupTokenPolicy({ ...OPEN, setupRequired: false }), {
      kind: 'not_needed',
    });
  });

  it('no users but no local provider: the wizard is closed, so no token', () => {
    assert.deepEqual(resolveSetupTokenPolicy({ ...OPEN, localProviderActive: false }), {
      kind: 'not_needed',
    });
  });

  it('the wizard is open at boot only with no user and an active local provider', () => {
    assert.equal(setupWizardOpenAtBoot(OPEN), true);
    assert.equal(setupWizardOpenAtBoot({ ...OPEN, localProviderActive: false }), false);
    assert.equal(setupWizardOpenAtBoot({ ...OPEN, setupRequired: false }), false);
  });

  it('every open wizard generates a token', () => {
    assert.deepEqual(resolveSetupTokenPolicy(OPEN), { kind: 'generate' });
  });
});

describe('generateSetupToken', () => {
  it('is base64url, 32 characters, and fresh every call', () => {
    const a = generateSetupToken();
    const b = generateSetupToken();
    assert.match(a, /^[A-Za-z0-9_-]{32}$/);
    assert.match(b, /^[A-Za-z0-9_-]{32}$/);
    assert.notEqual(a, b);
  });
});

describe('setupTokenMatches', () => {
  const expected = 'test-token-0123456789abcdef';

  it('accepts exactly the expected value', () => {
    assert.equal(setupTokenMatches(expected, expected), true);
  });

  it('refuses everything else', () => {
    for (const received of [
      undefined,
      null,
      42,
      [expected],
      { token: expected },
      '',
      expected.slice(0, -1),
      `${expected}x`,
      expected.toUpperCase(),
      ` ${expected}`,
      'x'.repeat(10_000),
    ]) {
      assert.equal(setupTokenMatches(expected, received), false, JSON.stringify(received)?.slice(0, 40));
    }
  });
});

/** In-memory stand-in for the platform_settings row. */
class MemoryTokenStore implements SetupTokenStore {
  stored: string | undefined;
  claims: string[] = [];
  clears = 0;
  failClaim: Error | undefined;

  async claim(candidate: string): Promise<string> {
    this.claims.push(candidate);
    if (this.failClaim) throw this.failClaim;
    this.stored ??= candidate;
    return this.stored;
  }

  async clear(): Promise<void> {
    this.clears += 1;
    this.stored = undefined;
  }
}

describe('initSetupToken (boot wiring)', () => {
  it('generated: persists the token, logs it exactly once, and gates the wizard with it', async () => {
    const store = new MemoryTokenStore();
    const logs: string[] = [];
    let generated = 0;
    const boot = await initSetupToken({
      ...OPEN,
      store,
      generate: () => {
        generated += 1;
        return 'generated-token-0123456789abcdef';
      },
      log: (m) => logs.push(m),
    });
    assert.deepEqual(boot, { token: 'generated-token-0123456789abcdef', source: 'generated' });
    assert.equal(generated, 1);
    assert.deepEqual(store.claims, ['generated-token-0123456789abcdef']);
    const tokenLines = logs.filter((l) => l.includes('generated-token-0123456789abcdef'));
    assert.equal(tokenLines.length, 1, logs.join('\n'));
    assert.match(tokenLines[0] ?? '', /setup token: generated-token-0123456789abcdef/);
  });

  it('generated: a token another replica already stored wins over this boot’s candidate', async () => {
    const store = new MemoryTokenStore();
    store.stored = 'replica-a-token-0123456789abcdef';
    const logs: string[] = [];
    const boot = await initSetupToken({
      ...OPEN,
      store,
      generate: () => 'replica-b-candidate-0123456789ab',
      log: (m) => logs.push(m),
    });
    assert.equal(boot.token, 'replica-a-token-0123456789abcdef');
    assert.ok(logs.some((l) => l.includes('replica-a-token-0123456789abcdef')));
    assert.ok(!logs.some((l) => l.includes('replica-b-candidate')), 'the losing candidate is never shown');
  });

  it('generated: a store failure still gates the wizard, with a replica-local token', async () => {
    const store = new MemoryTokenStore();
    store.failClaim = new Error('platform_settings unavailable');
    const logs: string[] = [];
    const boot = await initSetupToken({
      ...OPEN,
      store,
      generate: () => 'local-only-token-0123456789abcde',
      log: (m) => logs.push(m),
    });
    assert.deepEqual(boot, { token: 'local-only-token-0123456789abcde', source: 'generated' });
    assert.ok(logs.some((l) => /this replica only/.test(l)), logs.join('\n'));
  });

  it('env: gates with the configured token and never prints it', async () => {
    const store = new MemoryTokenStore();
    const logs: string[] = [];
    const boot = await initSetupToken({
      ...OPEN,
      configured: 'admin-chosen-token-123',
      store,
      log: (m) => logs.push(m),
    });
    assert.deepEqual(boot, { token: 'admin-chosen-token-123', source: 'env' });
    assert.ok(!logs.some((l) => l.includes('admin-chosen-token-123')));
    assert.ok(logs.some((l) => l.includes('ADMIN_SETUP_TOKEN')));
    assert.deepEqual(store.claims, [], 'an administrator token is never persisted');
  });

  it('not needed: clears a token left over from a finished setup', async () => {
    const store = new MemoryTokenStore();
    store.stored = 'leftover-token-0123456789abcdef';
    const boot = await initSetupToken({ ...OPEN, setupRequired: false, store, log: () => undefined });
    assert.deepEqual(boot, { token: undefined, source: 'not_needed' });
    assert.equal(store.clears, 1);
    assert.equal(store.stored, undefined);
  });
});

/**
 * `config` is parsed once at import, so each case loads `src/config.ts` in a
 * fresh child process with a controlled environment.
 */
describe('initSetupToken without the local provider', () => {
  const failingStore = (): SetupTokenStore => ({
    claim: () => Promise.reject(new Error('claim must not run')),
    clear: () => Promise.reject(new Error('clear must not run')),
  });

  it('no local provider: prints no token, says why the wizard is closed, keeps a stored token', async () => {
    const lines: string[] = [];
    const boot = await initSetupToken({
      ...OPEN,
      localProviderActive: false,
      store: failingStore(),
      generate: () => 'must-not-be-generated-000000000000',
      log: (m) => lines.push(m),
    });
    assert.deepEqual(boot, { token: undefined, source: 'not_needed' });
    assert.equal(lines.length, 1);
    assert.match(lines[0] ?? '', /wizard stays closed/);
    assert.match(lines[0] ?? '', /AUTH_PROVIDERS/);
    assert.doesNotMatch(lines.join('\n'), /setup token:|wizard unlocked|must-not-be-generated/);
  });

  it('env, no local provider: the gate stays, the log does not point at a wizard', async () => {
    const lines: string[] = [];
    const boot = await initSetupToken({
      ...OPEN,
      configured: 'admin-chosen-token-123',
      localProviderActive: false,
      store: failingStore(),
      log: (m) => lines.push(m),
    });
    assert.deepEqual(boot, { token: 'admin-chosen-token-123', source: 'env' });
    assert.equal(lines.length, 1);
    assert.match(lines[0] ?? '', /wizard stays closed/);
    assert.doesNotMatch(lines.join('\n'), /admin-chosen-token-123|requires the setup token/);
  });
});

describe('config: ADMIN_SETUP_TOKEN', () => {
  const CONFIG_URL = pathToFileURL(
    resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'config.ts'),
  ).href;

  function loadConfig(env: Record<string, string>): { ok: boolean; output: string } {
    const script =
      `const { config } = await import(${JSON.stringify(CONFIG_URL)});` +
      'console.log(JSON.stringify({ token: config.ADMIN_SETUP_TOKEN ?? null, desktop: "IDARIA_DESKTOP_EMBEDDED" in config }));';
    const base = { ...process.env };
    delete base['ADMIN_SETUP_TOKEN'];
    delete base['IDARIA_DESKTOP_EMBEDDED'];
    const res = spawnSync(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '-e', script],
      { env: { ...base, ...env }, encoding: 'utf8', timeout: 60_000 },
    );
    return { ok: res.status === 0, output: `${res.stdout}${res.stderr}` };
  }

  it('an empty ADMIN_SETUP_TOKEN= line means unset instead of failing boot', () => {
    const res = loadConfig({ ADMIN_SETUP_TOKEN: '' });
    assert.equal(res.ok, true, res.output);
    assert.match(res.output, /"token":null/);
  });

  it('a token shorter than 16 characters fails boot and names the variable', () => {
    const res = loadConfig({ ADMIN_SETUP_TOKEN: 'too-short' });
    assert.equal(res.ok, false);
    assert.match(res.output, /ADMIN_SETUP_TOKEN/);
  });

  it('a token longer than the matcher accepts fails boot instead of never matching', () => {
    const res = loadConfig({ ADMIN_SETUP_TOKEN: 'x'.repeat(513) });
    assert.equal(res.ok, false);
    assert.match(res.output, /ADMIN_SETUP_TOKEN/);
  });

  it('a valid token parses through; the dropped desktop flag is ignored, not an error', () => {
    const res = loadConfig({
      ADMIN_SETUP_TOKEN: 'admin-chosen-token-123',
      IDARIA_DESKTOP_EMBEDDED: 'true',
    });
    assert.equal(res.ok, true, res.output);
    assert.match(res.output, /"token":"admin-chosen-token-123"/);
    assert.match(res.output, /"desktop":false/, 'ADR 0481: the flag no longer reaches the config');
  });
});
