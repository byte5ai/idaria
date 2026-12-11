import { test } from 'node:test';
import assert from 'node:assert/strict';

import Anthropic from '@anthropic-ai/sdk';
import { InMemoryNudgeRegistry } from '@idaria/plugin-api';
import type { EntityRefBus, KnowledgeGraph, MemoryStore } from '@idaria/plugin-api';

import type { AgentRuntimeDeps } from '../packages/harness-agent-runtime/src/buildAgentRuntime.js';
import type { NativeToolRegistry } from '../packages/harness-agent-runtime/src/nativeToolRegistry.js';
import type { AgentRow } from '../packages/harness-agent-runtime/src/registry/configStore.js';
import { buildForAgent } from '../packages/harness-agent-runtime/src/registry/applyDiff.js';

/**
 * Wave 8 — regression guard, twin of buildForAgentRouting.test.ts: verifies
 * `buildForAgent` forwards its resolved `workingModes` param through to the
 * per-Agent agent runtime's private field (read via a structural cast, same
 * convention as uiSupportSurface.test.ts / buildForAgentRouting.test.ts).
 * Guards against the exact "forgotten field in the factory's hand-list"
 * regression that once broke modelRouting.
 */

function fakeNativeToolRegistry(): NativeToolRegistry {
  const names = new Set<string>();
  return {
    has: (name: string) => names.has(name),
    register: (name: string) => {
      names.add(name);
      return () => names.delete(name);
    },
  } as unknown as NativeToolRegistry;
}

function deps(): AgentRuntimeDeps {
  return {
    client: new Anthropic({ apiKey: 'test-key' }),
    knowledgeGraph: {} as KnowledgeGraph,
    memoryStore: {} as MemoryStore,
    entityRefBus: {} as EntityRefBus,
    nativeToolRegistry: fakeNativeToolRegistry(),
    nudgeRegistry: new InMemoryNudgeRegistry(),
    responseGuard: () => undefined,
    privacyShield: () => undefined,
  };
}

function agentRow(slug: string): AgentRow {
  return {
    id: '00000000-0000-0000-0000-000000000001',
    slug,
    name: slug,
    description: null,
    privacyProfile: 'default',
    status: 'enabled',
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
}

const personality = [
  {
    skillId: '00000000-0000-0000-0000-0000000000a1',
    slug: 'sales-bot',
    name: 'Sales',
    description: 'Handles pricing and quotes',
    body: 'You are the Sales personality.',
  },
];

function workingModesOf(built: ReturnType<typeof buildForAgent>): unknown {
  return (built.agentRuntime as unknown as { workingModes?: unknown }).workingModes;
}

test('buildForAgent forwards workingModes into the per-Agent agent runtime', () => {
  const built = buildForAgent(
    agentRow('accounting'),
    deps(),
    { model: 'm', maxTokens: 100, maxToolIterations: 4 },
    personality,
  );

  assert.deepEqual(
    workingModesOf(built),
    personality,
    'per-Agent agent runtime must carry the working-mode candidates so it emits turn_working_mode',
  );
});

test('buildForAgent leaves workingModes empty when none are resolved for this agent', () => {
  const built = buildForAgent(agentRow('plain'), deps(), {
    model: 'm',
    maxTokens: 100,
    maxToolIterations: 4,
  });

  assert.deepEqual(
    workingModesOf(built),
    [],
    'no working modes in → empty on the agent runtime (no classifier call, no event)',
  );
});
