/**
 * ADR 0424 §8/§9 — the ONE place a scoped tool's handler is called from: the
 * registry stores only the checking wrapper, so every caller that takes the
 * handler from the registry (model loop, CLI loopback, public tool server,
 * `ctx.tools.invoke`, workflow actions, trigger data actions) gets the check.
 */

import { strict as assert } from 'node:assert';
import { afterEach, describe, it } from 'node:test';

import { NativeToolRegistry } from '../../packages/harness-agent-runtime/src/nativeToolRegistry.js';
import {
  ACCESS_SCOPE_TOOL_REFUSAL,
  carriedScopedData,
  type ToolAccessAuthority,
  type UnattendedUse,
} from '../../packages/harness-agent-runtime/src/toolAccessScope.js';
import { turnContext } from '../../packages/harness-agent-runtime/src/turnContext.js';
import { createDiscretionTurnState } from '../../packages/harness-agent-runtime/src/discretion/turnLabels.js';
import type { CallAudience } from '../../packages/harness-agent-runtime/src/callAudience.js';
import { runWithCallAudience, setToolAccessAuthority } from '../_helpers/kernelBootHandlesSrc.js';

const PLUGIN = '@acme/hr';
const spec = { name: 'hr_absences', description: 'd', input_schema: { type: 'object' as const, properties: {} } };

function authority(opts: { held?: boolean; failAudit?: boolean; uses?: UnattendedUse[] } = {}): ToolAccessAuthority {
  return {
    forReaders: async () => (opts.held === false ? { outcome: 'refused', reason: 'not_held' } : { outcome: 'held' }),
    forOriginator: async (_p, _s, originator) =>
      !originator ? { outcome: 'refused', reason: 'no_originator' } : opts.held === false ? { outcome: 'refused', reason: 'not_held' } : { outcome: 'held', via: 'binding' },
    recordUnattendedUse: async (use) => {
      if (opts.failAudit) throw new Error('audit down');
      opts.uses?.push(use);
    },
    labelReachesReaders: async () => opts.held !== false,
    labelReachesOriginator: async () => opts.held !== false,
  };
}

function scopedRegistry(calls: string[]): NativeToolRegistry {
  const registry = new NativeToolRegistry();
  registry.register(spec.name, {
    spec,
    agentId: PLUGIN,
    accessScope: 'hr.absences',
    handler: async () => {
      calls.push('ran');
      return 'absence data';
    },
  });
  return registry;
}

const readers = (list: Array<{ principal: string }>): CallAudience => ({
  kind: 'readers',
  readers: async () => list,
});

afterEach(() => setToolAccessAuthority(undefined));

void describe('ADR 0424 — the registry hands out only the checking wrapper', () => {
  void it('stores no handler of a scoped tool as given, on both registration paths', async () => {
    const calls: string[] = [];
    const registry = scopedRegistry(calls);
    const original = async () => 'x';
    registry.registerHandler('hr_raw', { handler: original, agentId: PLUGIN, accessScope: 'hr.absences' });
    assert.notEqual(registry.get('hr_raw')?.handler, original);
    // Without an authority (a kernel that is not wired) nothing runs.
    assert.equal(await registry.get(spec.name)?.handler?.({}), ACCESS_SCOPE_TOOL_REFUSAL);
    assert.deepEqual(calls, []);
  });

  void it('refuses a call nobody is on record for (a plugin job, a route)', async () => {
    setToolAccessAuthority(authority());
    const calls: string[] = [];
    assert.equal(await scopedRegistry(calls).get(spec.name)?.handler?.({}), ACCESS_SCOPE_TOOL_REFUSAL);
    assert.deepEqual(calls, []);
  });

  void it('runs for readers who hold the scope and labels the turn with it', async () => {
    setToolAccessAuthority(authority());
    const calls: string[] = [];
    const discretion = createDiscretionTurnState({});
    const out = await runWithCallAudience(readers([{ principal: 'user:a@example.com' }]), () =>
      turnContext.run({ turnId: 't', turnDate: 'd', discretion }, () => scopedRegistry(calls).get(spec.name)!.handler!({})),
    );
    assert.equal(out, 'absence data');
    assert.deepEqual(discretion.labels.labels, [{ kind: 'access_scope', plugin: PLUGIN, scope: 'hr.absences' }]);
  });

  void it('refuses when a reader does not hold it, and when readers cannot be established', async () => {
    setToolAccessAuthority(authority({ held: false }));
    const calls: string[] = [];
    const registry = scopedRegistry(calls);
    assert.equal(
      await runWithCallAudience(readers([{ principal: 'user:a@example.com' }]), () => registry.get(spec.name)!.handler!({})),
      ACCESS_SCOPE_TOOL_REFUSAL,
    );
    setToolAccessAuthority(authority());
    assert.equal(
      await runWithCallAudience({ kind: 'readers', readers: async () => undefined }, () => registry.get(spec.name)!.handler!({})),
      ACCESS_SCOPE_TOOL_REFUSAL,
    );
    assert.deepEqual(calls, []);
  });

  void it('runs an unattended run for an originator who holds it, recording one row per run and scope', async () => {
    const uses: UnattendedUse[] = [];
    setToolAccessAuthority(authority({ uses }));
    const calls: string[] = [];
    const registry = scopedRegistry(calls);
    const run: CallAudience = { kind: 'unattended', run: 'schedule', ref: 'r-1', originator: { accountUserId: '5e4d3c2b-1a09-48f7-a6e5-d4c3b2a19087' } };
    await runWithCallAudience(run, async () => {
      await registry.get(spec.name)!.handler!({});
      await registry.get(spec.name)!.handler!({});
    });
    assert.deepEqual(calls, ['ran', 'ran']);
    assert.deepEqual(uses.map((u) => [u.run, u.ref, u.scopeId, u.toolName]), [['schedule', 'r-1', 'hr.absences', spec.name]]);
  });

  void it('refuses an unattended run without an originator, and when its audit row cannot be written', async () => {
    setToolAccessAuthority(authority({ failAudit: true }));
    const calls: string[] = [];
    const registry = scopedRegistry(calls);
    assert.equal(
      await runWithCallAudience({ kind: 'unattended', run: 'trigger', ref: 't-1' }, () => registry.get(spec.name)!.handler!({})),
      ACCESS_SCOPE_TOOL_REFUSAL,
    );
    assert.equal(
      await runWithCallAudience(
        { kind: 'unattended', run: 'trigger', ref: 't-2', originator: { principal: 'user:a@example.com' } },
        () => registry.get(spec.name)!.handler!({}),
      ),
      ACCESS_SCOPE_TOOL_REFUSAL,
    );
    assert.deepEqual(calls, []);
  });

  void it('marks a run whose tool output carried scoped data, and only that run', async () => {
    setToolAccessAuthority(authority());
    const registry = scopedRegistry([]);
    const used: CallAudience = { kind: 'unattended', run: 'schedule', ref: 'r-1', originator: { principal: 'user:a@example.com' } };
    const idle: CallAudience = { kind: 'unattended', run: 'schedule', ref: 'r-2', originator: { principal: 'user:a@example.com' } };
    await runWithCallAudience(used, () => registry.get(spec.name)!.handler!({}));
    assert.equal(carriedScopedData(used), true);
    assert.equal(carriedScopedData(idle), false);
  });

  void it('leaves a tool without a scope as it was', async () => {
    const registry = new NativeToolRegistry();
    const handler = async () => 'open';
    registry.register('open_tool', { spec: { ...spec, name: 'open_tool' }, agentId: PLUGIN, handler });
    assert.equal(registry.get('open_tool')?.handler, handler);
  });
});
