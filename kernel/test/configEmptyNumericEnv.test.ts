/**
 * An empty numeric env var (`FOO=`) counts as unset.
 *
 * `z.coerce.number()` reads `""` as 0. On its own that would stop the boot
 * with "Too small" for fields with a lower bound, and silently set 0 where 0
 * has a meaning of its own (`AGENT_TURN_MAX_PER_MINUTE`: no ceiling). The
 * schema turns a blank into "unset" for every numeric field, so the field's
 * default applies; an explicit `0` and a non-numeric value still reach the
 * field's own checks.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { ConfigSchema } from '../src/config.js';

type Field = { safeParse(value: unknown): { success: boolean; data?: unknown } };
const fields = ConfigSchema.shape as unknown as Record<string, Field>;

/** Every field that takes a number: unset or given a digit string, it yields one. */
const numericKeys = Object.keys(fields).filter((key) =>
  [undefined, '1', '64', '1000'].some((sample) => {
    const parsed = fields[key]!.safeParse(sample);
    return parsed.success && typeof parsed.data === 'number';
  }),
);

describe('config: an empty numeric variable counts as unset (#2970)', () => {
  it('covers the numeric fields of the schema', () => {
    // A lower bound, so a new field does not break this.
    assert.ok(numericKeys.length >= 77, `found only ${numericKeys.length} numeric fields`);
    for (const key of [
      'AUTH_SESSION_MAX_LIFETIME_HOURS',
      'AUTH_LOGIN_IPV6_PREFIX',
      'AUTH_LOGIN_MAX_INFLIGHT',
      'AGENT_TURN_MAX_PER_MINUTE',
      'WS_SESSION_FRAME_RECHECK_MS',
      'LLM_MODEL_DISCOVERY_INTERVAL_MS',
    ]) {
      assert.ok(numericKeys.includes(key), `${key} is not seen as numeric`);
    }
  });

  it('gives every numeric field its unset value for an empty or blank one', () => {
    for (const key of numericKeys) {
      const unset = fields[key]!.safeParse(undefined);
      assert.equal(unset.success, true, `${key} must accept being unset`);
      for (const blank of ['', '   ']) {
        const parsed = fields[key]!.safeParse(blank);
        assert.equal(parsed.success, true, `${key}=${JSON.stringify(blank)} must not fail`);
        assert.equal(parsed.data, unset.data, `${key}=${JSON.stringify(blank)} must equal unset`);
      }
    }
  });

  it('boots with the defaults for the three settings of the report', () => {
    const parsed = ConfigSchema.parse({
      AUTH_SESSION_MAX_LIFETIME_HOURS: '',
      AUTH_LOGIN_IPV6_PREFIX: '',
      AUTH_LOGIN_MAX_INFLIGHT: '',
    });
    assert.equal(parsed.AUTH_SESSION_MAX_LIFETIME_HOURS, 12);
    assert.equal(parsed.AUTH_LOGIN_IPV6_PREFIX, 64);
    assert.equal(parsed.AUTH_LOGIN_MAX_INFLIGHT, 4);
  });

  it('keeps the turn ceiling for an empty value and lifts it only for an explicit 0', () => {
    assert.equal(ConfigSchema.parse({ AGENT_TURN_MAX_PER_MINUTE: '' }).AGENT_TURN_MAX_PER_MINUTE, 60);
    assert.equal(ConfigSchema.parse({ AGENT_TURN_MAX_PER_MINUTE: '0' }).AGENT_TURN_MAX_PER_MINUTE, 0);
    assert.equal(ConfigSchema.parse({ WS_SESSION_FRAME_RECHECK_MS: '0' }).WS_SESSION_FRAME_RECHECK_MS, 0);
  });

  it('keeps the MCP re-scan for an empty value and turns it off only for an explicit 0 (#3116)', () => {
    assert.equal(ConfigSchema.parse({ MCP_RESCAN_INTERVAL_MS: '' }).MCP_RESCAN_INTERVAL_MS, 21_600_000);
    assert.equal(ConfigSchema.parse({}).MCP_RESCAN_INTERVAL_MS, 21_600_000);
    assert.equal(ConfigSchema.parse({ MCP_RESCAN_INTERVAL_MS: '0' }).MCP_RESCAN_INTERVAL_MS, 0);
    assert.equal(ConfigSchema.safeParse({ MCP_RESCAN_INTERVAL_MS: 'hourly' }).success, false);
  });

  it('still refuses a non-numeric value and a value outside the bounds', () => {
    assert.equal(ConfigSchema.safeParse({ AUTH_LOGIN_MAX_INFLIGHT: 'four' }).success, false);
    assert.equal(ConfigSchema.safeParse({ AGENT_TURN_MAX_PER_MINUTE: 'abc' }).success, false);
    assert.equal(ConfigSchema.safeParse({ AUTH_SESSION_MAX_LIFETIME_HOURS: '0' }).success, false);
    assert.equal(ConfigSchema.safeParse({ AUTH_SESSION_MAX_LIFETIME_HOURS: '3' }).success, false);
    assert.equal(ConfigSchema.parse({ AUTH_SESSION_MAX_LIFETIME_HOURS: '24' }).AUTH_SESSION_MAX_LIFETIME_HOURS, 24);
  });

  it('leaves a non-numeric field alone', () => {
    assert.equal(ConfigSchema.safeParse({ HOST: '' }).success, false);
  });
});
