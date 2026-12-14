/**
 * Spec 2042 §5.10, ADR 0450 rule 3 — the kernel's mirror of the kill switches
 * holds the one setter of the gate's halts and writes it on every refresh.
 *
 * This file must not import `_helpers/modelGatewayHandles.ts`: that takes the
 * handle the mirror's module holds.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { modelCallHaltFor } from '@idaria/usage-telemetry';
import { installModelCallHalts } from '@idaria/usage-telemetry/dist/modelCallMeter.js';

import { installModelCallHaltMirror } from '../src/execution/modelCallHalts.js';
import type { ExecutionScopeStore } from '../src/execution/scopeStore.js';

type KillSwitches = Awaited<ReturnType<ExecutionScopeStore['listKillSwitches']>>;

/** Taken as `src/index.ts` takes it at boot. */
const createModelCallHaltMirror = installModelCallHaltMirror();

describe('model call halt mirror', () => {
  it('a later take of the setter or of the mirror factory throws', () => {
    assert.throws(() => installModelCallHalts(), /already taken/);
    assert.throws(() => installModelCallHaltMirror(), /already taken/);
  });

  it('mirrors every change, and keeps the last halts while the store fails', async () => {
    let read: () => Promise<KillSwitches> = async () => [];
    const logged: string[] = [];
    const mirror = createModelCallHaltMirror({
      store: () => ({ listKillSwitches: () => read() }),
      agentSlugs: async () => new Map([['agent-1', 'mira']]),
      log: (message) => logged.push(message),
    });
    const on = (level: 'instance' | 'agent', reason: string): KillSwitches =>
      [{ level, reason, ...(level === 'agent' ? { agentId: 'agent-1' } : {}) }] as unknown as KillSwitches;

    read = async () => on('agent', 'runaway');
    await mirror.refresh();
    assert.equal(modelCallHaltFor('mira'), 'runaway');
    assert.equal(modelCallHaltFor('karl'), undefined);

    read = async () => {
      throw new Error('database unavailable');
    };
    await mirror.refresh();
    assert.equal(modelCallHaltFor('mira'), 'runaway');
    assert.equal(logged.length, 1);

    read = async () => on('instance', 'incident');
    await mirror.refresh();
    assert.equal(modelCallHaltFor('karl'), 'incident');

    read = async () => [];
    await mirror.refresh();
    assert.equal(modelCallHaltFor('mira'), undefined);
  });
});
