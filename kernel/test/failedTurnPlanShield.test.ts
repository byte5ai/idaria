/**
 * A plan whose turn failed before writing its Turn, under a Privacy Shield:
 * a plugin reads it only when the failed turn stamped it protected, and a
 * plugin cannot write that stamp itself.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { InMemoryKnowledgeGraph } from '@idaria/knowledge-graph-inmemory';
import { type GraphReadScope } from '@idaria/orchestrator';
import { planNodeId, type KnowledgeGraph } from '@idaria/plugin-api';

import { boundKnowledgeGraph } from '../src/platform/boundedGraphServices.js';
import { isPlanReadableUnderShield } from '../src/platform/shieldedNeighbors.js';
import { inKernelAgentTurn } from './_helpers/kernelAgentTurn.js';

const CREATED_AT = '2026-06-05T10:00:00.000Z';

describe('a failed turn\'s plan under a Privacy Shield', () => {
  it('is readable only when its failed turn ran shielded', async () => {
    const kg = new InMemoryKnowledgeGraph();
    await kg.ingestPlan({ planId: 'p-shielded', scope: 'a::s', createdAt: CREATED_AT, failedTurn: { turnId: 'r-1', unprotected: false } });
    await kg.ingestPlan({ planId: 'p-open', scope: 'a::s', createdAt: CREATED_AT, failedTurn: { turnId: 'r-2', unprotected: true } });
    await kg.ingestPlan({ planId: 'p-unknown', scope: 'a::s', createdAt: CREATED_AT });
    const readable = async (planId: string) =>
      isPlanReadableUnderShield(kg, (await kg.getPlan(planNodeId(planId)))!, 'another-turn');
    assert.equal(await readable('p-shielded'), true);
    assert.equal(await readable('p-open'), false);
    assert.equal(await readable('p-unknown'), false, 'no Turn and no stamp: provenance unknown');
  });

  it('a plugin cannot stamp a plan with a failed turn\'s readers', async () => {
    const raw = new InMemoryKnowledgeGraph();
    const bound = boundKnowledgeGraph(raw as unknown as KnowledgeGraph, '@acme/planner');
    const scope: GraphReadScope = { kind: 'user', userId: 'u-a', agentScopePrefix: 'atlas::', ownScope: 'atlas::web-1' };
    await inKernelAgentTurn(
      { turnId: 't-1', turnDate: '2026-06-05', agentSlug: 'atlas', sessionScope: 'web-1', graphReadScope: { value: scope } },
      async () => {
        await assert.rejects(
          bound.ingestPlan({
            planId: 't-1',
            scope: 'atlas::web-1',
            createdAt: CREATED_AT,
            failedTurn: { turnId: 't-1', unprotected: false },
          }),
        );
      },
    );
    assert.equal(await raw.getPlan(planNodeId('t-1')), null);
  });
});
