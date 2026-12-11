import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import type { ChatTurnInput } from '@idaria/channel-sdk';
import { isUnattendedWork, turnContext } from '@idaria/orchestrator';

import { RealStepEffects } from '../src/conductor/realStepEffects.js';

// #2564 (ADR-0206, ADR-0242) — an agent step of a Conductor run has nobody to
// answer an MCP sign-in or input request. Its turn runs with `mcpUnattended`, so
// the MCP client ends such an outcome as a typed refusal instead of starting an
// OAuth flow or parking a question. The open scope is kept and only gains the flag.

function harness() {
  const seen: Array<{ input: ChatTurnInput; unattended: boolean | undefined; kernel: boolean; mcpUserKey: string | undefined }> = [];
  const effects = new RealStepEffects({
    getRegistry: () =>
      ({
        get: () => ({
          built: {
            bundle: {
              agent: {
                chat: async (input: ChatTurnInput) => {
                  const scope = turnContext.current();
                  seen.push({ input, unattended: scope?.mcpUnattended, kernel: isUnattendedWork(), mcpUserKey: scope?.mcpUserKey });
                  return { text: 'done' };
                },
              },
            },
          },
        }),
      }) as never,
  });
  return { effects, seen };
}

const step = { id: 'work', kind: 'agent' as const, agentId: 'hr', prompt: 'p' };

describe('RealStepEffects — agent steps run unattended (#2564)', () => {
  for (const triggerKind of ['cron', 'event', 'manual'] as const) {
    it(`a ${triggerKind} run's agent step turn carries mcpUnattended`, async () => {
      const { effects, seen } = harness();
      await effects.runAgentStep(step, {}, { runId: 'run-1', triggerKind });
      assert.equal(seen.length, 1);
      assert.equal(seen[0]?.unattended, true);
      assert.equal(seen[0]?.kernel, true, 'unattended work on the kernel record (#2603)');
    });
  }

  it('keeps the open scope (MCP identity) and leaves it unchanged afterwards', async () => {
    const { effects, seen } = harness();
    await turnContext.run({ turnId: 't-1', turnDate: '2026-12-08', mcpUserKey: 'user:lena' }, async () => {
      await effects.runAgentStep(step, {}, { runId: 'run-2', triggerKind: 'channel' });
      assert.equal(turnContext.current()?.mcpUnattended, undefined, 'the caller scope is not changed');
      assert.equal(isUnattendedWork(), false, 'nor is the caller unattended work');
    });
    assert.equal(seen[0]?.unattended, true);
    assert.equal(seen[0]?.mcpUserKey, 'user:lena');
  });
});
