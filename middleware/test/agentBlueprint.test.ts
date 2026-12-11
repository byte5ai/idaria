/**
 * #2088 — the blueprint registry and the one question call sites ask.
 *
 * `blueprintOmits(agent, x)` replaces every "is this a moderator?" that
 * decided whether something is allowed. The descriptor answers; a blueprint
 * without one omits everything.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  BLUEPRINT_OMISSIONS,
  BlueprintOmissionError,
  blueprintOf,
  blueprintOmits,
  assertBlueprintAllows,
  getBlueprint,
  isBlueprint,
  listBlueprints,
  installBlueprintRegistry,
  parseBlueprint,
} from '../packages/harness-agent-runtime/src/registry/blueprint.js';

// #2696 — the registry's writer is a boot handle; this test process takes it.
const registerBlueprint = installBlueprintRegistry();

describe('agent blueprints', () => {
  // #2060 — spec 2043 §2.3 omits every row but working modes: modes that add
  // moderation methods are allowed (identity replacement is refused by the
  // working-mode check, `moderatorWorkingModes.test.ts`).
  it('standard is built in and omits nothing; the moderator is seeded with the omissions of spec 2043 §2.3', () => {
    assert.deepEqual(listBlueprints().map((d) => d.id).sort(), ['moderator', 'standard']);
    assert.deepEqual(getBlueprint('standard')?.omits, []);
    const omitted = BLUEPRINT_OMISSIONS.filter((o) => o !== 'working_mode');
    assert.deepEqual([...(getBlueprint('moderator')?.omits ?? [])].sort(), [...omitted].sort());
    assert.equal(blueprintOmits({ blueprint: 'moderator' }, 'working_mode'), false);
    for (const omission of omitted) {
      assert.equal(blueprintOmits({ blueprint: 'standard' }, omission), false);
      assert.equal(blueprintOmits({ blueprint: 'moderator' }, omission), true);
      assert.ok(getBlueprint('moderator')?.omissionReasons?.[omission], `a reason for ${omission}`);
    }
    assert.equal(blueprintOmits(undefined, 'memory'), false, 'no agent, nothing to refuse');
  });

  it('reads the blueprint, and standard where there is none; `kind` no longer counts', () => {
    assert.equal(blueprintOf({ blueprint: 'moderator' }), 'moderator');
    assert.equal(blueprintOf({ blueprint: 'standard' }), 'standard');
    // #2088 (K6): the predecessor field is not read any more.
    assert.equal(blueprintOf({ kind: 'moderator' } as never), 'standard');
    assert.equal(blueprintOf({}), 'standard');
    assert.equal(blueprintOf(undefined), 'standard');
    assert.equal(parseBlueprint(null), 'standard');
    assert.equal(parseBlueprint('Not An Id'), 'standard');
    assert.equal(isBlueprint({ blueprint: 'moderator' }, 'moderator'), true);
    assert.equal(isBlueprint(undefined, 'standard'), false);
  });

  it('a blueprint nobody registered omits everything: it is never run as a standard agent', () => {
    const orphan = { slug: 'coach-1', blueprint: 'coach' };
    for (const omission of BLUEPRINT_OMISSIONS) assert.equal(blueprintOmits(orphan, omission), true);
    assert.throws(
      () => assertBlueprintAllows(orphan, 'plugin_grant'),
      /agent "coach-1" has the blueprint 'coach', which is not registered on this instance/,
    );
  });

  it('a registered descriptor decides, and removing it denies again', () => {
    const dispose = registerBlueprint({
      id: 'coach',
      source: '@acme/blueprint-coach',
      noun: 'a coach',
      omits: ['default_agent', 'memory'],
      omissionReasons: { memory: 'a coach keeps no memory' },
    });
    try {
      const coach = { slug: 'c', blueprint: 'coach' };
      assert.equal(blueprintOmits(coach, 'memory'), true);
      assert.equal(blueprintOmits(coach, 'plugin_grant'), false);
      assert.doesNotThrow(() => assertBlueprintAllows(coach, 'plugin_grant'));
      assert.throws(() => assertBlueprintAllows(coach, 'memory'), /agent "c" is a coach: a coach keeps no memory/);
      assert.throws(
        () => assertBlueprintAllows(coach, 'default_agent'),
        /agent "c" is a coach: the blueprint 'coach' omits default_agent/,
      );
    } finally {
      dispose();
    }
    assert.equal(getBlueprint('coach'), undefined);
    assert.equal(blueprintOmits({ blueprint: 'coach' }, 'plugin_grant'), true);
  });

  it('refuses to redefine standard, an invalid id and an unknown omission', () => {
    assert.throws(() => registerBlueprint({ id: 'standard', source: 'x', noun: 'x', omits: ['memory'] }), /built in/);
    assert.throws(() => registerBlueprint({ id: 'Coach!', source: 'x', noun: 'x', omits: [] }), /not valid/);
    assert.throws(
      () => registerBlueprint({ id: 'coach', source: 'x', noun: 'x', omits: ['everything' as never] }),
      /unknown omissions: everything/,
    );
    assert.deepEqual(getBlueprint('standard')?.omits, []);
  });

  it('the refusal keeps its wording, its code and the old names', () => {
    const mara = { slug: 'mara', blueprint: 'moderator' };
    let caught: unknown;
    try {
      assertBlueprintAllows(mara, 'memory');
    } catch (err) {
      caught = err;
    }
    assert.ok(caught instanceof BlueprintOmissionError);
    assert.deepEqual(
      [caught.code, caught.omission, caught.agentSlug, caught.blueprint],
      ['blueprint_omission', 'memory', 'mara', 'moderator'],
    );
    assert.equal(
      caught.message,
      'agent "mara" is a moderator: a moderator has no general memory; its only memory is the record of each moderation',
    );
    assert.throws(() => assertBlueprintAllows({ slug: 'mara', blueprint: 'moderator' }, 'consultation'), BlueprintOmissionError);
    assert.doesNotThrow(() => assertBlueprintAllows({ slug: 'hr', blueprint: 'standard' }, 'memory'));
  });
});
