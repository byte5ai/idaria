/**
 * ADR-0431 — a writing team member's run starts without the context labels of
 * other conversations its lead recalled (`initialLabels`), but everything the
 * run stores keeps them (`keptLabels`): a stored process, note or memorable is
 * never narrower than what the run was handed, so a later turn that reuses it
 * is checked as strictly as before.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { turnContext } from '../../packages/harness-agent-runtime/src/turnContext.js';
import { readersOf, unionLabels, type DiscretionLabel, type LabelSet } from '../../packages/harness-agent-runtime/src/discretion/labels.js';
import type { DiscretionPort, LabelSubjectKind } from '../../packages/harness-agent-runtime/src/discretion/port.js';
import { createDiscretionTurnState, labelsToKeep } from '../../packages/harness-agent-runtime/src/discretion/turnLabels.js';
import {
  guardIntegrationEgress,
  labelSubjectWithTurn,
  mergeSubjectWithTurn,
} from '../../packages/harness-agent-runtime/src/discretion/toolFlow.js';

const SALES = 'teams:sales';
const sales = readersOf(['a', 'b']);
const earlierChat: DiscretionLabel = { kind: 'context', key: 'teams:sales-weekly', readers: sales };
const CRM = '@idaria/crm';

function portFor(persisted: Array<[LabelSubjectKind, string, LabelSet]>): DiscretionPort {
  return {
    // The CRM is read by the sales chat plus one more person.
    declarationOf: async () => ({
      readership: { readers: readersOf(['a', 'b', 'c']), acceptsSystems: [], acceptsClassifications: [] },
      sensitivity: 'internal',
    }) as never,
    labelsOf: async () => new Map(),
    persistLabels: async (kind, id, _agent, labels) => {
      persisted.push([kind, id, labels]);
    },
    mergeLabels: async (kind, id, _agent, labels) => {
      persisted.push([kind, id, labels]);
    },
    audit: () => undefined,
    toolEffectOf: () => 'write',
  };
}

function inMemberRun<T>(fn: () => Promise<T>, kept?: LabelSet): Promise<T> {
  const discretion = createDiscretionTurnState({
    contextKey: SALES,
    resolveReaders: async () => sales,
    initial: { labels: [] },
    ...(kept ? { kept } : {}),
  });
  return turnContext.run({ turnId: 't', turnDate: '2026-12-08', discretion }, fn);
}

const hasEarlier = (labels: LabelSet | undefined) =>
  labels?.labels.some((l) => l.kind === 'context' && l.key === earlierChat.key) === true;

describe('ADR-0431: what a writing member stores keeps what it was spared', () => {
  it('the write passes, the stored subjects keep the recalled conversation', async () => {
    const persisted: Array<[LabelSubjectKind, string, LabelSet]> = [];
    const port = portFor(persisted);
    const kept = unionLabels([earlierChat]);
    await inMemberRun(async () => {
      assert.equal(await guardIntegrationEgress(port, 'crm_create', { system: CRM, effect: 'write' }), undefined);
      await labelSubjectWithTurn(port, 'memorable', 'mk-1', 'crm-agent');
      await mergeSubjectWithTurn(port, 'process', 'p-1', 'crm-agent');
      assert.ok(hasEarlier(await labelsToKeep(turnContext.current()?.discretion)));
    }, kept);
    assert.deepEqual(
      persisted.map(([kind, id, labels]) => [kind, id, hasEarlier(labels)]),
      [
        ['memorable', 'mk-1', true],
        ['process', 'p-1', true],
      ],
    );
  });

  it('a turn reusing what was stored is checked as before: the write is refused', async () => {
    const persisted: Array<[LabelSubjectKind, string, LabelSet]> = [];
    const port = portFor(persisted);
    const discretion = createDiscretionTurnState({
      contextKey: SALES,
      resolveReaders: async () => sales,
      initial: unionLabels([earlierChat]),
    });
    const refusal = await turnContext.run({ turnId: 't2', turnDate: '2026-12-08', discretion }, () =>
      guardIntegrationEgress(port, 'crm_create', { system: CRM, effect: 'write' }),
    );
    assert.ok(refusal, 'the stored conversation label still refuses the write');
  });

  it('without kept labels nothing is added', async () => {
    await inMemberRun(async () => {
      assert.equal(hasEarlier(await labelsToKeep(turnContext.current()?.discretion)), false);
    });
  });
});
