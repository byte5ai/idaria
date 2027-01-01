/**
 * TRN-73 — the calendar tools keep the caller's SSO context per turn id, so
 * the agent runtime must install it under the same turn id its tool calls run
 * in. Installed anywhere else (outside the turn, under another id), every
 * calendar call of the turn answers `sso_unavailable` and no other test fails.
 * This drives a real turn through `chat` and `chatStream`, with the model
 * calling `find_free_slots`, and checks which assertion reached the token
 * exchange.
 *
 * Imported from SOURCE so the check sees the code under test. All values are
 * synthetic.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { NativeToolRegistry } from '../../packages/harness-agent-runtime/src/nativeToolRegistry.js';
import { FindFreeSlotsTool } from '../../packages/harness-agent-runtime/src/tools/findFreeSlotsTool.js';
import { kernelCapabilityGrantId } from '../../packages/harness-agent-runtime/src/kernelCapabilities.js';
import { drain, scriptedModel, text, toolCalls, toolResultContents } from '../_helpers/replayTurnFixture.js';
import { AgentRuntime } from '../_helpers/kernelBuiltHoldersSrc.js';

const FIND_INPUT = { durationMinutes: 30, windowStart: '2026-12-18T09:00:00Z', windowDays: 1 };

function calendarTurn(): {
  readonly agentRuntime: AgentRuntime;
  readonly assertions: string[];
  readonly model: ReturnType<typeof scriptedModel>;
} {
  const assertions: string[] = [];
  const obo = {
    acquireTokenForUser: async (assertion: string) => {
      assertions.push(assertion);
      return `token-for-${assertion}`;
    },
  };
  const calendar = {
    getSelfAddress: async () => 'host@example.com',
    findMeetingTimes: async () => [],
    getSchedule: async () => [{ user: 'host@example.com', availabilityView: '0000' }],
  };
  let next = 0;
  const cache = {
    put: (entry: { start: string; end: string; attendees: string[] }) => ({
      ...entry,
      slotId: `slot-${String(next++)}`,
      expiresAt: Date.now() + 60_000,
    }),
    get: () => undefined,
    consume: () => undefined,
  };
  const tool = new FindFreeSlotsTool(
    ...([obo, calendar, cache] as unknown as ConstructorParameters<typeof FindFreeSlotsTool>),
  );
  const model = scriptedModel([toolCalls(['find_free_slots', FIND_INPUT]), text('Hier sind freie Termine.')]);
  const agentRuntime = new AgentRuntime({
    provider: model.provider,
    model: 'test',
    maxTokens: 1024,
    maxToolIterations: 3,
    domainTools: [],
    nativeToolRegistry: new NativeToolRegistry(),
    findFreeSlotsTool: tool,
    // AGT-22 — a kernel capability is held only through its grant.
    grantedPluginIds: [kernelCapabilityGrantId('calendar')],
  });
  return { agentRuntime, assertions, model };
}

const INPUT = { userMessage: 'Finde einen Termin.', sessionScope: 'sess-cal', ssoAssertion: 'assertion-caller' };

function toolResult(model: ReturnType<typeof scriptedModel>): string {
  return toolResultContents(model.requests[1]).join('\n');
}

describe('calendar SSO context in a real turn (TRN-73)', () => {
  it('chat: the tool call uses the assertion the turn installed', async () => {
    const t = calendarTurn();
    await t.agentRuntime.chat({ ...INPUT });
    assert.deepEqual(t.assertions, ['assertion-caller']);
    assert.doesNotMatch(toolResult(t.model), /sso_unavailable/);
  });

  it('chatStream: the tool call uses the assertion the turn installed', async () => {
    const t = calendarTurn();
    await drain(t.agentRuntime.chatStream({ ...INPUT }));
    assert.deepEqual(t.assertions, ['assertion-caller']);
    assert.doesNotMatch(toolResult(t.model), /sso_unavailable/);
  });

  it('a turn without an assertion gets sso_unavailable', async () => {
    const t = calendarTurn();
    const { ssoAssertion: _drop, ...withoutAssertion } = INPUT;
    void _drop;
    await t.agentRuntime.chat(withoutAssertion);
    assert.deepEqual(t.assertions, []);
    assert.match(toolResult(t.model), /sso_unavailable/);
  });
});
