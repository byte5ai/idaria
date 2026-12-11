/**
 * ADR 0424 §8–§10 — the edges the code review of the tool part asked to pin:
 * the originator at a fixed destination, `turnAudienceHolds` labelling the
 * turn, consultation taking the asking turn's record, the egress check on the
 * CLI loopback and `ctx.tools.invoke`, workflow steps and event triggers,
 * `published_by`, graph capture of a scoped turn, the Teams tenant on an
 * origin, a later turn with a reader who lacks the scope, and the one place
 * a scoped handler is reached from.
 */

import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import type { Request } from 'express';
import { InMemoryMemoryStore } from '@idaria/memory';
// The facade runs against the package build (`@idaria/orchestrator`); its turn
// scope is that copy's.
import {
  createDiscretionTurnState as pkgDiscretionState,
  currentAgentTurn as pkgCurrentAgentTurn,
  NativeToolRegistry as PkgNativeToolRegistry,
  turnContext as pkgTurnContext,
} from '@idaria/orchestrator';

import { NativeToolRegistry } from '../../packages/harness-agent-runtime/src/nativeToolRegistry.js';
import {
  ACCESS_SCOPE_TOOL_REFUSAL,
  scopeEgressFor,
  statedRunAudience,
  type ToolAccessAuthority,
} from '../../packages/harness-agent-runtime/src/toolAccessScope.js';
import { outsideAgentTurn, turnContext } from '../../packages/harness-agent-runtime/src/turnContext.js';
import { createDiscretionTurnState, peopleEgressDecision } from '../../packages/harness-agent-runtime/src/discretion/turnLabels.js';
import { guardScopeLabelsAtTool } from '../../packages/harness-agent-runtime/src/discretion/toolFlow.js';
import { checkFlow } from '../../packages/harness-agent-runtime/src/discretion/flowRule.js';
import { EVERYONE, unionLabels } from '../../packages/harness-agent-runtime/src/discretion/labels.js';
import { SessionLogger } from '../../packages/harness-agent-runtime/src/sessionLogger.js';
import { TurnRecordWriter } from '../../packages/harness-agent-runtime/src/turnRecordWriter.js';
import type { CallAudience } from '../../packages/harness-agent-runtime/src/callAudience.js';
import { accessScopesFacadeFor } from '../../src/accessScopes/facade.js';
import { createAccessScopeResolver } from '../../src/accessScopes/accessScopeResolver.js';
import { InMemoryAccessScopeGrantStore } from '../../src/accessScopes/accessScopeGrantStore.js';
import { RealStepEffects } from '../../src/conductor/realStepEffects.js';
import { ConductorRunExecutor } from '../../src/conductor/runExecutor.js';
import { publisherOf } from '../../src/conductor/workflowPublisher.js';
import { triggerAudience } from '../../src/triggers/kernelExecutors.js';
import { readTurnOrigin } from '../../src/channels/channelDispatcher.js';
import type { Trigger } from '../../src/triggers/types.js';
import { openAgentTurn as pkgOpenAgentTurn, runWithCallAudience as pkgRunWithCallAudience, setToolAccessAuthority as pkgSetAuthority } from '../_helpers/kernelBootHandles.js';
import { runWithCallAudience, setToolAccessAuthority } from '../_helpers/kernelBootHandlesSrc.js';
import { setAccessScopeAnswers } from '../_helpers/kernelModuleHandles.js';
import { ToolDispatchService } from '../_helpers/kernelBuiltHoldersSrc.js';
import { signedInRequest } from '../_helpers/requestIdentity.js';

const PLUGIN = '@acme/hr';
const SCOPE = 'hr.absences';
const CAP = `scope:${PLUGIN}:${SCOPE}`;
const ACCOUNT = '5e4d3c2b-1a09-48f7-a6e5-d4c3b2a19087';
const label = unionLabels([{ kind: 'access_scope', plugin: PLUGIN, scope: SCOPE }]);

/** Holds for `holders` only (readers by principal; originators by principal). */
function authority(holders: readonly string[]): ToolAccessAuthority {
  const holds = (principal: string | undefined): boolean => principal !== undefined && holders.includes(principal);
  return {
    forReaders: async (_p, _s, readers) =>
      readers.every((r) => holds(r.principal)) ? { outcome: 'held' } : { outcome: 'refused', reason: 'not_held' },
    forOriginator: async (_p, _s, o) =>
      o && 'principal' in o && holds(o.principal) ? { outcome: 'held', via: 'binding' } : { outcome: 'refused', reason: 'not_held' },
    recordUnattendedUse: async () => undefined,
    labelReachesReaders: async (_p, _s, readers) => readers.every((r) => holds(r.principal)),
    labelReachesOriginator: async (_p, _s, o) => o !== undefined && 'principal' in o && holds(o.principal),
  };
}

function scopedRegistry(): { registry: NativeToolRegistry; calls: string[] } {
  const calls: string[] = [];
  const registry = new NativeToolRegistry();
  registry.register('hr_absences', {
    spec: { name: 'hr_absences', description: 'd', input_schema: { type: 'object', properties: {} } },
    agentId: PLUGIN,
    accessScope: SCOPE,
    handler: async () => {
      calls.push('ran');
      return 'absence data';
    },
  });
  return { registry, calls };
}

afterEach(() => {
  setToolAccessAuthority(undefined);
  setAccessScopeAnswers(undefined);
});

void describe('ADR 0424 §9 — the destination an originator fixed', () => {
  void it('asks the originator per label, now: a label they do not hold does not go out', async () => {
    setToolAccessAuthority(authority(['user:creator@example.com']));
    const run = (principal: string): CallAudience => ({ kind: 'unattended', run: 'schedule', ref: 'r', originator: { principal } });
    const held = await runWithCallAudience(run('user:creator@example.com'), () => scopeEgressFor(label));
    assert.equal(checkFlow(label, { kind: 'people', readers: EVERYONE, ...held }).allowed, true);
    const foreign = await runWithCallAudience(run('user:someone-else@example.com'), () => scopeEgressFor(label));
    assert.equal(checkFlow(label, { kind: 'people', readers: EVERYONE, ...foreign }).allowed, false);
  });

  void it('refuses a later turn whose readers now include someone without the scope', async () => {
    setToolAccessAuthority(authority(['user:a@example.com']));
    const discretion = createDiscretionTurnState({ initial: label });
    const decide = (readers: string[]) =>
      runWithCallAudience({ kind: 'readers', readers: async () => readers.map((principal) => ({ principal })) }, () =>
        peopleEgressDecision(discretion),
      );
    assert.equal((await decide(['user:a@example.com']))?.allowed, true);
    assert.equal((await decide(['user:a@example.com', 'user:new@example.com']))?.allowed, false);
  });
});

void describe('ADR 0424 §10 — turnAudienceHolds labels the turn', () => {
  void it('adds the scope label when it answers held', async () => {
    // The facade is kernel code and reaches the package build: the authority
    // and the stated run are that module's own, so they are set there.
    pkgSetAuthority(authority(['user:a@example.com']));
    const catalog = { get: (id: string) => (id === PLUGIN ? { plugin: { permissions_summary: { access_scopes: [{ id: SCOPE, label: { en: 'A' }, reason: { en: 'r' } }] } } } : undefined) };
    setAccessScopeAnswers(createAccessScopeResolver({ catalog: () => catalog, store: new InMemoryAccessScopeGrantStore(), log: () => undefined }));
    const discretion = pkgDiscretionState({});
    const answer = await pkgRunWithCallAudience({ kind: 'readers', readers: async () => [{ principal: 'user:a@example.com' }] }, () =>
      pkgTurnContext.run({ turnId: 't', turnDate: 'd', discretion }, () => accessScopesFacadeFor(PLUGIN)!.turnAudienceHolds(SCOPE)),
    );
    pkgSetAuthority(undefined);
    assert.deepEqual(answer, { outcome: 'held', by: 'readers' });
    assert.deepEqual(discretion.labels.labels, [{ kind: 'access_scope', plugin: PLUGIN, scope: SCOPE }]);
  });
});

void describe('ADR 0424 §8 — a consulted agent answers to whom the asking turn answers', () => {
  void it('finds the audience the broker stated, outside the asking agent turn', () => {
    const asker: CallAudience = { kind: 'readers', readers: async () => [{ principal: 'user:a@example.com' }] };
    assert.equal(runWithCallAudience(asker, () => outsideAgentTurn(() => statedRunAudience())), asker);
    assert.equal(outsideAgentTurn(() => statedRunAudience()), undefined);
  });
});

void describe('ADR 0424 §10 — a scope label makes every tool call an egress', () => {
  const tool = { system: '@acme/crm', effect: 'read' as const };
  void it('refuses another plugin’s tool and passes the declaring plugin’s tool with the same scope', async () => {
    const discretion = createDiscretionTurnState({ initial: label });
    await turnContext.run({ turnId: 't', turnDate: 'd', discretion }, async () => {
      assert.match((await guardScopeLabelsAtTool(undefined, 'crm_lookup', tool)) ?? '', /was not called/);
      assert.equal(await guardScopeLabelsAtTool(undefined, 'hr_other', { system: PLUGIN, effect: 'read', scope: CAP }), undefined);
      assert.match(
        (await guardScopeLabelsAtTool(undefined, 'hr_other', { system: PLUGIN, effect: 'read', scope: `scope:${PLUGIN}:hr.birthdays` })) ?? '',
        /was not called/,
      );
    });
  });

  void it('refuses on the subscription-CLI loopback before the handler runs', async () => {
    const registry = new NativeToolRegistry();
    const calls: string[] = [];
    registry.register('crm_lookup', {
      spec: { name: 'crm_lookup', description: 'd', input_schema: { type: 'object', properties: {} } },
      agentId: '@acme/crm',
      handler: async () => {
        calls.push('ran');
        return 'x';
      },
    });
    const dispatch = new ToolDispatchService({ nativeTools: registry, scopeLabelEgress: async () => 'Error: refused' });
    const out = await dispatch.dispatch('crm_lookup', {});
    assert.equal(out.isError, true);
    assert.deepEqual(calls, []);
  });
});

void describe('ADR 0424 §8/§9 — workflow steps and event triggers', () => {
  void it('refuses a scoped tool in a workflow step while the run state carries no labels, and runs it once on', async () => {
    setToolAccessAuthority(authority(['user:saver@example.com']));
    const { registry, calls } = scopedRegistry();
    const deps = {
      getRegistry: () => undefined,
      invokeAction: async (toolId: string) => String(await registry.get(toolId)!.handler!({})),
    };
    const step = { id: 's1', type: 'action', actionId: 'hr_absences' } as never;
    const meta = { runId: 'run-1', triggerKind: 'cron' as const, publishedBy: ACCOUNT };
    const closed = await new RealStepEffects(deps).runActionStep(step, {}, meta);
    assert.equal((closed.result as { text: string }).text, ACCESS_SCOPE_TOOL_REFUSAL);
    assert.deepEqual(calls, []);
  });

  void it('refuses a scoped tool in a workflow step even when the run is driven from inside an agent turn', async () => {
    // Kernel code (RealStepEffects) reaches the package build: registry,
    // authority and agent turn are that module's.
    pkgSetAuthority(authority(['user:a@example.com']));
    const calls: string[] = [];
    const registry = new PkgNativeToolRegistry();
    registry.register('hr_absences', {
      spec: { name: 'hr_absences', description: 'd', input_schema: { type: 'object', properties: {} } },
      agentId: PLUGIN,
      accessScope: SCOPE,
      handler: async () => {
        calls.push('ran');
        return 'rows';
      },
    });
    const deps = {
      getRegistry: () => undefined,
      invokeAction: async (toolId: string) => String(await registry.get(toolId)!.handler!({})),
    };
    const step = { id: 's1', type: 'action', actionId: 'hr_absences' } as never;
    const meta = { runId: 'run-1', triggerKind: 'manual' as const, publishedBy: ACCOUNT };
    // A turn whose readers all hold the scope: the step must not borrow them.
    const grants = { isToolGranted: () => true, holdsPlugin: () => true };
    const turn = pkgOpenAgentTurn(grants, undefined, undefined, {
      kind: 'readers',
      readers: async () => [{ principal: 'user:a@example.com' }],
    });
    const out = await turn.run(() => new RealStepEffects(deps).runActionStep(step, {}, meta));
    pkgSetAuthority(undefined);
    assert.equal((out.result as { text: string }).text, ACCESS_SCOPE_TOOL_REFUSAL);
    assert.deepEqual(calls, []);
  });

  void it('drives a run outside the agent turn it is started or resumed from', async () => {
    const graph = { entryStepId: 'a', steps: [{ id: 'a', kind: 'action', actionId: 'hr_absences' }], transitions: [] } as never;
    const run: Record<string, unknown> = {
      id: 'run1', workflowVersionId: 'v1', status: 'running', currentStepId: 'a', context: {}, triggerKind: 'manual',
      triggerSource: null, startedAt: new Date(0), endedAt: null, cancelRequestedBy: null,
      cancelRequestedAt: null, errorCode: null, errorMessage: null,
    };
    const insideTurn: boolean[] = [];
    const executor = new ConductorRunExecutor({
      workflowStore: {
        getBySlug: async () => ({ id: 'w1', slug: 'wf', status: 'enabled', activeVersionId: 'v1' }),
        getVersion: async () => ({ id: 'v1', workflowId: 'w1', version: 1, graph }),
        getById: async () => ({ id: 'w1', slug: 'wf' }),
      },
      runStore: {
        create: async () => run,
        get: async () => run,
        acquireLease: async () => undefined,
        stepsForRun: async () => [],
        isCancelRequested: async () => false,
        park: async () => undefined,
        recordStepAndAdvance: async (input: { status: string }) => void (run.status = input.status),
      },
      awaitStore: { create: async () => ({}), get: async () => null, close: async () => true },
      effects: {
        runAgentStep: async () => ({ result: { text: 'ok' }, actor: { kind: 'agent', agentSlug: 'x' } }),
        runActionStep: async () => {
          insideTurn.push(pkgCurrentAgentTurn() !== undefined);
          return { result: { text: 'action' }, actor: { kind: 'action' } };
        },
      },
      resolveGroupMembers: async () => ({ members: [], partial: false, bySource: [] }),
    } as never);
    const turn = pkgOpenAgentTurn({ isToolGranted: () => true, holdsPlugin: () => true }, undefined, undefined, {
      kind: 'readers',
      readers: async () => [{ principal: 'user:a@example.com' }],
    });
    await turn.run(() => executor.startRun({ slug: 'wf', payload: {}, awaitCompletion: true }));
    run.status = 'running';
    await turn.run(() => executor.resumeRun('run1', 'lease1'));
    assert.deepEqual(insideTurn, [false, false]);
  });

  void it('gives an event trigger no originator and a timed trigger its own', () => {
    const base = { id: 't1', originator: { principal: 'user:creator@example.com' } } as unknown as Trigger;
    assert.deepEqual(triggerAudience({ ...base, kind: 'on_event' }), { kind: 'unattended', run: 'trigger', ref: 't1' });
    assert.deepEqual(triggerAudience({ ...base, kind: 'wake_at' }), {
      kind: 'unattended',
      run: 'trigger',
      ref: 't1',
      originator: { principal: 'user:creator@example.com' },
    });
  });

  void it('records the saving account as published_by, a uuid only', () => {
    assert.equal(publisherOf(signedInRequest({ uid: ACCOUNT })), ACCOUNT);
    assert.equal(publisherOf(signedInRequest({ uid: 'operator@example.com' })), null);
    assert.equal(publisherOf({} as Request), null);
  });
});

void describe('ADR 0424 §10 — graph capture and the Teams tenant', () => {
  void it('stores a scoped turn in the graph as session continuity only', async () => {
    const ingests: Array<{ tailOnly?: boolean; entityRefs: unknown[] }> = [];
    const graph = { ingestTurn: async (t: { tailOnly?: boolean; entityRefs: unknown[] }) => void ingests.push(t) } as never;
    const logger = new SessionLogger(new InMemoryMemoryStore(), graph);
    const extracted: string[] = [];
    const factExtractor = { extractAndIngest: async (input: { turnId: string }) => void extracted.push(input.turnId) } as never;
    // Automatic memory on (ADR-0428): only the scope decides here.
    const writer = new TurnRecordWriter({ sessionLogger: logger, factExtractor, memoryExtractionAllowed: async () => true });
    const ref = [{ system: 'odoo', model: 'hr.leave', id: 1 }];
    const scopedTurn = createDiscretionTurnState({ initial: label });
    const plainTurn = createDiscretionTurnState({});
    // The writer decides by the state of the turn it writes, not by the scope
    // the write runs in: a deferred write (fact check) can run in another one.
    const scopedId = await turnContext.run({ turnId: 'other', turnDate: 'd', discretion: plainTurn }, () =>
      writer.writeRow({ scope: 's1', userMessage: 'q', assistantAnswer: 'a', entityRefs: ref as never }, 'test', scopedTurn),
    );
    const plainId = await turnContext.run({ turnId: 'other', turnDate: 'd', discretion: scopedTurn }, () =>
      writer.writeRow({ scope: 's2', userMessage: 'q', assistantAnswer: 'a', entityRefs: ref as never }, 'test', plainTurn),
    );
    // No fact is learned from the scoped turn; the plain one is extracted as before.
    const facts = { userMessage: 'q', assistantAnswer: 'a' };
    writer.startFactExtraction(scopedId, facts, []);
    writer.startFactExtraction(plainId, facts, []);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(extracted, [plainId]);
    // A row nobody marked is knowledge as before, whatever scope it is logged in.
    await turnContext.run({ turnId: 't', turnDate: 'd', discretion: scopedTurn }, () =>
      logger.log({ scope: 's3', userMessage: 'q', assistantAnswer: 'a', entityRefs: ref as never }),
    );
    assert.deepEqual(ingests.map((i) => [i.tailOnly === true, i.entityRefs.length]), [
      [true, 0],
      [false, 1],
      [false, 1],
    ]);
  });

  void it('takes an Entra tenant from a Teams origin only, and only as a GUID', () => {
    const tenant = '7A1B2C3D-0000-4000-8000-000000000001';
    const scope = { kind: 'personal', userId: 'u' };
    assert.equal(readTurnOrigin({ channelType: 'teams', scope, entraTenantId: tenant }, '@idaria/channel-teams')?.entraTenantId, tenant.toLowerCase());
    assert.equal(readTurnOrigin({ channelType: 'teams', scope, entraTenantId: 'contoso' }, '@idaria/channel-teams')?.entraTenantId, undefined);
    assert.equal(readTurnOrigin({ channelType: 'slack', scope, entraTenantId: tenant }, '@idaria/channel-slack')?.entraTenantId, undefined);
  });
});

void describe('ADR 0424 §8 — one place a scoped handler is reached from', () => {
  void it('every registry accessor hands out the checking wrapper, which refuses without a record', async () => {
    setToolAccessAuthority(authority(['user:a@example.com']));
    const { registry, calls } = scopedRegistry();
    const handlers = [
      registry.get('hr_absences')?.handler,
      ...registry.listEntries().filter((e) => e.name === 'hr_absences').map((e) => e.handler),
      ...registry.listWithHandler().filter((e) => e.name === 'hr_absences').map((e) => e.handler),
    ];
    for (const handler of handlers) assert.equal(await handler?.({}), ACCESS_SCOPE_TOOL_REFUSAL);
    assert.deepEqual(calls, []);
  });

  void it('pins the modules that call registry handlers: a new one must be reviewed for the check', async () => {
    const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
    // Each of these takes the handler from the registry, so it gets the wrapper.
    const allowed = new Map<string, RegExp>([
      ['packages/harness-agent-runtime/src/agentRuntime.ts', /reg\.handler\(/],
      ['packages/harness-agent-runtime/src/toolDispatchService.ts', /nativeHandler\(handlerInput/],
      ['src/platform/pluginContext.ts', /const handler = entry\.handler;/],
      ['src/platform/pluginToolInvoker.ts', /entry\.handler\(input\)/],
      ['src/plugins/setupOptionsResolver.ts', /entry\.handler\(input\)/],
      ['src/agents/helperToolHydration.ts', /const handler = reg\.handler;/],
    ]);
    for (const [file, pattern] of allowed) {
      assert.match(await readFile(resolve(root, file), 'utf8'), pattern, file);
    }
  });
});
