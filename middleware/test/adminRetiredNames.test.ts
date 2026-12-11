/**
 * The administrator is `admin` in code — what still carries the former word
 * in a deployment's configuration is refused by name, never aliased and never
 * dropped silently:
 *
 *   - the old environment variable refuses boot and names the new one;
 *   - a manifest's old audience value and old kernel service ids are named
 *     (`retiredManifestNames.test.ts` proves the refusal at every door).
 *
 * The old names are spelled here only to prove they are refused.
 */

import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { ConfigSchema } from '../src/config.js';
import { parseSetupProfile } from '../src/plugins/manifestLoader.js';
import { retiredAdminNameOf } from '../src/plugins/retiredAdminManifestNames.js';
import { RETIRED_ADMIN_ENV, retiredAdminEnvIssues } from '../src/retiredAdminEnv.js';

const MIDDLEWARE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('administrator rename — a retired environment variable refuses boot', () => {
  it('lists the variable with a successor the schema knows', () => {
    assert.deepEqual([...RETIRED_ADMIN_ENV.entries()], [
      ['OPERATOR_TOOLS_DAILY_MODEL_CALLS', 'ADMIN_TOOLS_DAILY_MODEL_CALLS'],
    ]);
    for (const [retired, successor] of RETIRED_ADMIN_ENV) {
      assert.ok(successor in ConfigSchema.shape, `${successor} is not a config variable`);
      assert.ok(!(retired in ConfigSchema.shape), `${retired} is still a config variable`);
    }
  });

  it('names the old and the new variable; set but empty is still set', () => {
    assert.deepEqual(retiredAdminEnvIssues({ ADMIN_TOOLS_DAILY_MODEL_CALLS: '500' }), []);
    for (const [retired, successor] of RETIRED_ADMIN_ENV) {
      for (const value of ['500', '']) {
        const issues = retiredAdminEnvIssues({ [retired]: value });
        assert.equal(issues.length, 1);
        assert.match(issues[0]!, new RegExp(`${retired}: renamed to ${successor}\\. Set ${successor} and remove ${retired}`));
      }
    }
  });

  it('the kernel config does not load while it is set, and loads without it', () => {
    const load = (extra: Record<string, string>) =>
      spawnSync(process.execPath, ['--import', 'tsx', '-e', "await import('./src/config.ts')"], {
        cwd: MIDDLEWARE_ROOT,
        env: { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '', ...extra },
        encoding: 'utf8',
      });
    for (const [retired, successor] of RETIRED_ADMIN_ENV) {
      const refused = load({ [retired]: '500' });
      assert.notEqual(refused.status, 0, `${retired} must refuse boot`);
      assert.match(refused.stderr, /Invalid configuration/);
      assert.match(refused.stderr, new RegExp(`${retired}: renamed to ${successor}\\b`));
    }
    const ok = load({ ADMIN_TOOLS_DAILY_MODEL_CALLS: '500' });
    assert.equal(ok.status, 0, ok.stderr);
  });
});

describe('administrator rename — retired manifest names are found by name', () => {
  it('the audience value, with what to write instead', () => {
    const found = retiredAdminNameOf({ listing: { setup_profile: { audience: 'operator' } } });
    assert.equal(found?.field, 'listing.setup_profile.audience');
    assert.equal(found?.name, 'operator');
    assert.equal(found?.renamedTo, 'admin');
    // The lenient parser alone would drop the value without a word.
    assert.equal(parseSetupProfile({ audience: 'operator' }), undefined);
    assert.deepEqual(parseSetupProfile({ audience: 'admin' }), { audience: 'admin' });
  });

  it('the two kernel services, in requires and optional_requires, keeping the version', () => {
    assert.equal(retiredAdminNameOf({ requires: ['memory@1', ' operatorJobs@1 '] })?.renamedTo, 'adminJobs@1');
    assert.equal(retiredAdminNameOf({ optional_requires: ['operatorDirectSend@^1'] })?.renamedTo, 'adminDirectSend@^1');
    assert.equal(retiredAdminNameOf({ requires: ['operatorJobs'] })?.renamedTo, 'adminJobs');
  });

  it('leaves the current names and the IT administrator of the customer alone', () => {
    for (const doc of [
      { listing: { setup_profile: { audience: 'admin' } } },
      { listing: { setup_profile: { audience: 'it_admin' } } },
      { requires: ['adminJobs@1'], optional_requires: ['adminDirectSend@1'] },
      { requires: ['operatorJobsLookalike@1'] },
      {},
      null,
    ]) {
      assert.equal(retiredAdminNameOf(doc), undefined, JSON.stringify(doc));
    }
  });
});
