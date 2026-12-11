/**
 * ADR-0447 rules 4 and 10: a holder the kernel did not build is refused by each writer it calls.
 *
 * Every exported holder class or factory is built here WITHOUT the kernel's
 * marker, straight from its module (not through `_helpers/kernelBuiltHolders*`
 * or `_helpers/kernelBuiltFactories`, which mark), and driven with minimal
 * stubs to the point where it calls its writer. The writer throws
 * `NotKernelBuiltError` naming the holder's kind, writes one
 * `[security-audit]` line, and nothing behind it runs. Where it is cheap, the
 * same holder built with the marker shows it gets past the check.
 *
 * One package instance throughout: `@idaria/orchestrator/dist` (the instance
 * the kernel modules under `src/` import), with its marker from
 * `_helpers/kernelBootHandles.ts`. All names are fictional.
 */

import { strict as assert } from 'node:assert';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PassThrough } from 'node:stream';
import { beforeEach, describe, it, type TestContext } from 'node:test';

import express from 'express';
import {
  isChatTurnError,
  type ChatAgent,
  type ChatStreamEvent,
  type ChatTurnInput,
  type SemanticAnswer,
} from '@idaria/channel-sdk';
import type { OdooReader, FactCheckPipeline } from '@idaria/fact-check';
import type { AgentSpeaker } from '@idaria/plugin-api';
import {
  currentPluginSandboxScope,
  readersOf,
  turnContext,
  turnFailureCauseOf,
  unionLabels,
} from '@idaria/orchestrator';

import {
  NOT_KERNEL_BUILT,
  NotKernelBuiltError,
  assertKernelBuilt,
  isKernelBuilt,
  resetNotKernelBuiltLogFold,
} from '@idaria/orchestrator/dist/kernelBuilt.js';
import { CliChatAgent, type CliChatAgentDeps } from '@idaria/orchestrator/dist/cliChatAgent.js';
import {
  wrapChatAgentWithFastLane,
  type FastLaneTriagePort,
} from '@idaria/orchestrator/dist/fastLaneAgent.js';
import type { GuardDirectoryEntry } from '@idaria/orchestrator/dist/identityGuard/deterministic.js';
import { IdentityGuard } from '@idaria/orchestrator/dist/identityGuard/guard.js';
import { withIdentityGuard } from '@idaria/orchestrator/dist/identityGuard/guardedChatAgent.js';
import { AgentAnswerEmitter } from '@idaria/orchestrator/dist/management/answerEmitter.js';
import { managementChatAgent } from '@idaria/orchestrator/dist/management/managementChatAgent.js';
import { McpManager, type McpServerConfig } from '@idaria/orchestrator/dist/mcp/mcpClient.js';
import { NativeToolRegistry } from '@idaria/orchestrator/dist/nativeToolRegistry.js';
import { Orchestrator, type OrchestratorOptions } from '@idaria/orchestrator/dist/orchestrator.js';
import { ToolDispatchService } from '@idaria/orchestrator/dist/toolDispatchService.js';
import { wrapChatAgentWithUploadIngest } from '@idaria/orchestrator/dist/uploadIngest.js';
import { createDiscretionTurnState } from '@idaria/orchestrator/dist/discretion/turnLabels.js';
import { kernelCapabilityGrantId } from '@idaria/orchestrator/dist/kernelCapabilities.js';
import {
  HR_RECORDS_TOOL,
  type VerificationContext,
} from '@idaria/orchestrator/dist/factCheckScope.js';
import { FactCheckService } from '@idaria/orchestrator/dist/factCheckService.js';

import { createOrchestratorDispatcher } from '../src/channels/orchestratorDispatcher.js';
import {
  createOriginTypeCheck,
  guardChatAgent,
  type PluginTurnRules,
} from '../src/channels/turnOriginGuard.js';
import { createPluginContext } from '../src/platform/pluginContext.js';
import type { PluginKernelCapabilityGrantStore } from '../src/platform/pluginKernelCapabilityGrantStore.js';
import { ServiceRegistry } from '../src/platform/serviceRegistry.js';
import { createToolInvokeGate, type AgentGrantsRegistry } from '../src/platform/toolInvokeGate.js';
import type { PluginCatalog, PluginCatalogEntry } from '../src/plugins/manifestLoader.js';
import { createChatRouter } from '../src/routes/chat.js';
import { createDataActionRunner } from '../src/triggers/dataActions.js';
import { createKernelExecutors } from '../src/triggers/kernelExecutors.js';
import type { TriggerStore } from '../src/triggers/triggerStore.js';
import type { Trigger } from '../src/triggers/types.js';
import { markKernelBuilt } from './_helpers/kernelBootHandles.js';
import { isSandboxListenDenied, listenLoopback } from './_helpers/listenLoopback.js';
import { scriptedModel } from './_helpers/scriptedModel.js';
import { causeOf } from './_helpers/turnFailureCause.js';
import { routeTurnFrom } from './_helpers/webRouteTurn.js';
import { signIn } from './_helpers/requestIdentity.js';

/** The refusal of rule 4 for `kind`, as a predicate for `assert.rejects`/`assert.throws`. */
const refusalOf =
  (kind: string) =>
  (err: unknown): boolean => {
    assert.ok(
      err instanceof NotKernelBuiltError,
      `expected NotKernelBuiltError, got ${String(err)}`,
    );
    assert.equal(err.code, NOT_KERNEL_BUILT);
    assert.equal(err.holderKind, kind);
    return true;
  };

/** Collects what `console.error` writes during a test (the audit line, and the error a route logs). */
function watchErrors(t: TestContext): {
  readonly audit: () => string[];
  readonly errors: () => unknown[];
} {
  const calls: unknown[][] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => {
    calls.push(args);
  });
  return {
    audit: () =>
      calls
        .map((args) => String(args[0]))
        .filter((line) => line.startsWith('[security-audit] kernel-built:')),
    errors: () => calls.flat().filter((arg) => arg instanceof Error),
  };
}

/** The audit line rule 4 writes for one refusal of `kind`. */
function assertAudited(audit: readonly string[], kind: string): void {
  assert.ok(
    audit.some(
      (line) => line.includes(`a ${kind} the kernel did not build`) && line.includes('refused'),
    ),
    `no audit line for ${kind}: ${audit.join(' | ')}`,
  );
}

async function drain<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const event of stream) out.push(event);
  return out;
}

/**
 * Drains a turn stream and names how it failed: an `error` event's original
 * failure (ADR-0404, `turnFailureCauseOf`), or what the stream threw.
 */
async function streamOutcome(
  stream: AsyncIterable<ChatStreamEvent>,
): Promise<{ readonly events: ChatStreamEvent[]; readonly failure: unknown }> {
  const events: ChatStreamEvent[] = [];
  try {
    for await (const event of stream) {
      events.push(event);
      if (event.type === 'error') return { events, failure: turnFailureCauseOf(event) ?? event };
    }
  } catch (err) {
    return { events, failure: causeOf(err) };
  }
  return { events, failure: undefined };
}

/** A chat agent that counts its turns; the holder under test must never reach it when refused. */
function countingAgent(): { readonly agent: ChatAgent; readonly turns: () => number } {
  let turns = 0;
  const agent = {
    chat: async (): Promise<SemanticAnswer> => {
      turns += 1;
      await Promise.resolve();
      return { text: 'ok' } as SemanticAnswer;
    },
    async *chatStream(): AsyncGenerator<ChatStreamEvent> {
      turns += 1;
      await Promise.resolve();
      yield { type: 'done', answer: 'ok', toolCalls: 0, iterations: 1 } as ChatStreamEvent;
    },
  } as unknown as ChatAgent;
  return { agent, turns: () => turns };
}

const grants = { isToolGranted: () => true, holdsPlugin: () => true };

type CtxOpts = Parameters<typeof createPluginContext>[0];

beforeEach(() => resetNotKernelBuiltLogFold());

describe('ADR-0447 rules 1 and 4 — the mark and the refusal', () => {
  it('refuses an unmarked object and passes a marked one', (t) => {
    const watch = watchErrors(t);
    const holder = {};
    assert.equal(isKernelBuilt(holder), false);
    assert.equal(isKernelBuilt(null), false);
    assert.equal(isKernelBuilt('holder'), false);
    assert.throws(() => assertKernelBuilt(holder, 'test holder'), refusalOf('test holder'));
    assert.equal(markKernelBuilt(holder), holder, 'the marker returns the holder');
    assert.equal(isKernelBuilt(holder), true);
    assert.doesNotThrow(() => assertKernelBuilt(holder, 'test holder'));
    assert.equal(watch.audit().length, 1, 'one audit line for the one refusal');
  });

  it('folds repeated refusals of one kind into one audit line until the fold is reset', (t) => {
    const watch = watchErrors(t);
    for (let i = 0; i < 3; i++)
      assert.throws(() => assertKernelBuilt({}, 'folded holder'), NotKernelBuiltError);
    assert.throws(() => assertKernelBuilt({}, 'other holder'), NotKernelBuiltError);
    assert.equal(watch.audit().filter((line) => line.includes('folded holder')).length, 1);
    assert.equal(watch.audit().filter((line) => line.includes('other holder')).length, 1);
    resetNotKernelBuiltLogFold();
    assert.throws(() => assertKernelBuilt({}, 'folded holder'), NotKernelBuiltError);
    assert.equal(watch.audit().filter((line) => line.includes('folded holder')).length, 2);
  });
});

describe('ADR-0447 rule 10 — holders of @idaria/orchestrator built without the marker', () => {
  it('Orchestrator: the agent-turn opener refuses its turn', async (t) => {
    const watch = watchErrors(t);
    const model = scriptedModel();
    model.script({ text: 'Hallo.' });
    const options = {
      provider: model.provider,
      model: 'test',
      maxTokens: 256,
      maxToolIterations: 1,
      domainTools: [],
      nativeToolRegistry: new NativeToolRegistry(),
    } as unknown as OrchestratorOptions;
    const unmarked = new Orchestrator(options);
    await assert.rejects(
      unmarked.chat({ userMessage: 'Hallo', sessionScope: 'refusal-orch' }),
      (err: unknown) => {
        // ADR-0404 — a failed turn rejects with the fixed sentence; the refusal is its cause.
        assert.ok(isChatTurnError(err), `expected a ChatTurnError, got ${String(err)}`);
        return refusalOf('orchestrator')(causeOf(err));
      },
    );
    assert.equal(model.requests.length, 0, 'no model call for a refused turn');
    assertAudited(watch.audit(), 'orchestrator');

    const marked = markKernelBuilt(new Orchestrator(options));
    const answer = await marked.chat({ userMessage: 'Hallo', sessionScope: 'refusal-orch-marked' });
    assert.equal(model.requests.length, 1, 'the marked orchestrator reaches its model');
    assert.ok(answer.text.includes('Hallo'));
  });

  it('Orchestrator: the agent-turn opener refuses its streamed turn', async (t) => {
    const watch = watchErrors(t);
    const model = scriptedModel();
    model.script({ text: 'Hallo.' });
    const options = {
      provider: model.provider,
      model: 'test',
      maxTokens: 256,
      maxToolIterations: 1,
      domainTools: [],
      nativeToolRegistry: new NativeToolRegistry(),
    } as unknown as OrchestratorOptions;
    const unmarked = new Orchestrator(options);
    const refused = await streamOutcome(
      unmarked.chatStream({ userMessage: 'Hallo', sessionScope: 'refusal-orch-stream' }),
    );
    assert.ok(refusalOf('orchestrator')(refused.failure), 'the refusal ends the stream');
    assert.equal(model.requests.length, 0, 'no model call for a refused turn');
    assertAudited(watch.audit(), 'orchestrator');

    const marked = markKernelBuilt(new Orchestrator(options));
    const passed = await streamOutcome(
      marked.chatStream({ userMessage: 'Hallo', sessionScope: 'refusal-orch-stream-marked' }),
    );
    assert.equal(passed.failure, undefined);
    assert.equal(model.requests.length, 1, 'the marked orchestrator reaches its model');
    assert.ok(passed.events.some((event) => event.type === 'done'));
  });

  describe('CliChatAgent', () => {
    function cli(agentGrants?: typeof grants): {
      readonly agent: CliChatAgent;
      readonly spawned: () => number;
    } {
      let spawned = 0;
      const agent = new CliChatAgent({
        dispatch: {
          listDispatchableToolSpecs: () => [],
          agentSlug: 'nora',
        } as unknown as CliChatAgentDeps['dispatch'],
        ...(agentGrants ? { agentGrants } : {}),
        createLoopbackServer: (() => ({
          start: async () => ({ url: 'http://127.0.0.1:1/mcp', port: 1, bearer: 'bearer' }),
          stop: async () => {},
        })) as never,
        resolveCliVersion: async () => '2.1.187',
        logger: { info: () => undefined, warn: () => undefined },
        spawnFn: (() => {
          spawned += 1;
          return fakeCliProcess();
        }) as unknown as CliChatAgentDeps['spawnFn'],
      });
      return { agent, spawned: () => spawned };
    }

    it('with grants: the agent-turn opener refuses the turn (chat and stream)', async (t) => {
      const watch = watchErrors(t);
      const { agent, spawned } = cli(grants);
      await assert.rejects(
        async () => agent.chat({ userMessage: 'x', sessionScope: 'refusal-cli-1' }),
        refusalOf('CLI runtime'),
      );
      await assert.rejects(
        async () => drain(agent.chatStream({ userMessage: 'x', sessionScope: 'refusal-cli-1' })),
        refusalOf('CLI runtime'),
      );
      assert.equal(spawned(), 0, 'no CLI process for a refused turn');
      assertAudited(watch.audit(), 'CLI runtime');
    });

    it('without grants: the tool call binder refuses the turn', async (t) => {
      const watch = watchErrors(t);
      const { agent, spawned } = cli();
      await assert.rejects(
        async () => agent.chat({ userMessage: 'x', sessionScope: 'refusal-cli-2' }),
        refusalOf('CLI runtime'),
      );
      assert.equal(spawned(), 0);
      assertAudited(watch.audit(), 'CLI runtime');
    });

    it('a marked CLI runtime gets past both writers to its process', async () => {
      const { agent, spawned } = cli(grants);
      markKernelBuilt(agent);
      await drain(agent.chatStream({ userMessage: 'x', sessionScope: 'refusal-cli-3' }));
      assert.equal(spawned(), 1);
    });
  });

  it('ToolDispatchService: the dispatch caller refuses a dispatch', async (t) => {
    const watch = watchErrors(t);
    let ran = 0;
    const registry = new NativeToolRegistry();
    registry.register('probe_tool', {
      spec: {
        name: 'probe_tool',
        description: 'probe',
        input_schema: { type: 'object', properties: {} },
      },
      handler: async () => {
        ran += 1;
        return 'probed';
      },
    } as never);
    const deps = { nativeTools: registry, domainTools: [], agentSlug: 'nora' };
    await assert.rejects(
      new ToolDispatchService(deps).dispatch('probe_tool', {}),
      refusalOf('tool dispatch service'),
    );
    assert.equal(ran, 0, 'the tool did not run');
    assertAudited(watch.audit(), 'tool dispatch service');

    const marked = markKernelBuilt(new ToolDispatchService(deps));
    await marked.dispatch('probe_tool', {});
    assert.equal(ran, 1);
  });

  it('FactCheckService: the call audience refuses the scoped HR read of its judge', async (t) => {
    const watch = watchErrors(t);
    const run = async (
      mark: boolean,
    ): Promise<{ readonly readError: unknown; readonly reads: number }> => {
      let readError: unknown;
      let reads = 0;
      const context: VerificationContext = {
        audience: {
          kind: 'readers',
          readers: async () => [{ principal: 'user:erika.beispiel@example.test' }],
        },
        discretion: createDiscretionTurnState({}),
        turn: { turnId: 'turn-refusal', agentSlug: 'hr', turnDate: '2026-12-09' },
      };
      const orchestrator = {
        agentId: 'hr',
        offeredToolNames: () => new Set([HR_RECORDS_TOOL]),
        takeVerificationContext: () => context,
        scopedHrReader: () => ({
          execute: async () => {
            reads += 1;
            return [];
          },
        }),
        keepVerificationLabels: () => undefined,
        async *chatStream(): AsyncGenerator<ChatStreamEvent> {
          await Promise.resolve();
          yield {
            type: 'done',
            answer: 'Erika hat 5 Tage genommen.',
            toolCalls: 1,
            iterations: 1,
          } as ChatStreamEvent;
        },
      } as unknown as Orchestrator;
      const pipeline = {
        verify: async (input: { hrReader?: OdooReader }) => {
          try {
            await input.hrReader?.execute({
              model: 'hr.leave',
              method: 'search_read',
              positionalArgs: [[]],
              kwargs: {},
            });
          } catch (err) {
            readError = err;
          }
          return { status: 'skipped', reason: 'no_trigger', claims: [], latencyMs: 1 };
        },
      } as unknown as FactCheckPipeline;
      const service = new FactCheckService({
        orchestrator,
        pipeline,
        enabled: true,
        mode: 'shadow',
        log: () => {},
      });
      if (mark) markKernelBuilt(service);
      await drain(service.chatStream({ userMessage: 'Wie viele Tage?' }));
      return { readError, reads };
    };

    const unmarked = await run(false);
    assert.ok(refusalOf('fact check service')(unmarked.readError));
    assert.equal(unmarked.reads, 0, 'nothing was read');
    assertAudited(watch.audit(), 'fact check service');

    const marked = await run(true);
    assert.equal(marked.readError, undefined);
    assert.equal(marked.reads, 1);
  });

  it('wrapChatAgentWithFastLane: the acting agent refuses the triage, the turn falls to the agent', async (t) => {
    const watch = watchErrors(t);
    const run = async (
      mark: boolean,
    ): Promise<{ readonly triaged: number; readonly turns: number; readonly log: string[] }> => {
      let triaged = 0;
      const log: string[] = [];
      const port: FastLaneTriagePort = {
        channelEnabled: () => true,
        triageChatTurn: async () => {
          triaged += 1;
          return { kind: 'agent', reason: 'not a lookup' } as never;
        },
      };
      const inner = countingAgent();
      const wrapped = wrapChatAgentWithFastLane(inner.agent, {
        fastLaneService: () => port,
        permittedTools: () => new Set(['odoo_query']),
        privacyShielded: () => false,
        grants,
        agentSlug: 'nora',
        log: (line: string) => void log.push(line),
        ...(mark ? { markKernelBuilt } : {}),
      });
      await wrapped.chat({ userMessage: 'Offene Rechnungen?', sessionScope: 'teams-conv-refusal' });
      return { triaged, turns: inner.turns(), log };
    };
    const unmarked = await run(false);
    assert.equal(unmarked.triaged, 0, 'the triage did not run');
    assert.equal(unmarked.turns, 1, 'the agent answered instead');
    assert.ok(
      unmarked.log.some(
        (line) => line.includes(NOT_KERNEL_BUILT) && line.includes('fast-lane wrapper'),
      ),
      unmarked.log.join('\n'),
    );
    assertAudited(watch.audit(), 'fast-lane wrapper');

    const marked = await run(true);
    assert.equal(marked.triaged, 1, 'the marked wrapper triages');
  });

  it('withIdentityGuard: the answer record gate refuses the turn', async (t) => {
    const watch = watchErrors(t);
    const speaker: AgentSpeaker = {
      kind: 'agent',
      agentId: 'id-mira',
      slug: 'mira',
      displayName: 'Mira',
    };
    const directory: GuardDirectoryEntry[] = [
      { agentId: 'id-mira', slug: 'mira', displayName: 'Mira' },
    ];
    const emitter = (): AgentAnswerEmitter =>
      new AgentAnswerEmitter({
        speaker,
        guard: () =>
          new IdentityGuard({
            speaker,
            directory,
            judge: { judge: () => Promise.resolve({ verdict: 'pass' }) },
          }),
        locale: () => 'de',
      });
    const inner = countingAgent();
    const unmarked = withIdentityGuard(inner.agent, emitter());
    await assert.rejects(
      unmarked.chat({ userMessage: 'x', sessionScope: 's' }),
      refusalOf('identity guard'),
    );
    await assert.rejects(
      drain(unmarked.chatStream({ userMessage: 'x', sessionScope: 's' })),
      refusalOf('identity guard'),
    );
    assert.equal(inner.turns(), 0);
    assertAudited(watch.audit(), 'identity guard');

    await withIdentityGuard(inner.agent, emitter(), markKernelBuilt).chat({
      userMessage: 'x',
      sessionScope: 's',
    });
    assert.equal(inner.turns(), 1);
  });

  it('managementChatAgent: the routed sender refuses the turn', async (t) => {
    const watch = watchErrors(t);
    const inner = countingAgent();
    const context = {
      channelType: 'teams',
      conversationKey: '19:chat',
      principal: 'user:anna.beispiel@example.com',
    };
    const unmarked = managementChatAgent(inner.agent, context);
    await assert.rejects(unmarked.chat({ userMessage: 'Hallo' }), refusalOf('management agent'));
    await assert.rejects(
      drain(unmarked.chatStream({ userMessage: 'Hallo' })),
      refusalOf('management agent'),
    );
    assert.equal(inner.turns(), 0);
    assertAudited(watch.audit(), 'management agent');

    await managementChatAgent(inner.agent, context, undefined, markKernelBuilt).chat({
      userMessage: 'Hallo',
    });
    assert.equal(inner.turns(), 1);
  });

  it('wrapChatAgentWithUploadIngest: the wrapper refuses its turn before anything is decided', async (t) => {
    const watch = watchErrors(t);
    let decided = 0;
    const decide = async () => {
      decided += 1;
      return 'on' as const;
    };
    const inner = countingAgent();
    const unmarked = wrapChatAgentWithUploadIngest(inner.agent, decide);
    await assert.rejects(unmarked.chat({ userMessage: 'x' }), refusalOf('upload-ingest wrapper'));
    await assert.rejects(
      drain(unmarked.chatStream({ userMessage: 'x' })),
      refusalOf('upload-ingest wrapper'),
    );
    assert.equal(decided, 0);
    assert.equal(inner.turns(), 0);
    assertAudited(watch.audit(), 'upload-ingest wrapper');

    await wrapChatAgentWithUploadIngest(inner.agent, decide, markKernelBuilt).chat({
      userMessage: 'x',
    });
    assert.equal(decided, 1);
    assert.equal(inner.turns(), 1);
  });

  it('McpManager: the auth prompt recorder refuses a blocked call', async (t) => {
    const watch = watchErrors(t);
    const cfg: McpServerConfig = {
      id: '00000000-0000-4000-8000-000000000447',
      name: 'refusal',
      transport: 'http',
      endpoint: 'http://127.0.0.1:1/mcp',
    };
    const options = {
      auth: {
        getToken: async () => null,
        onAuthFailure: async () => null,
        blockedReason: async () => 'no identity to act as',
      },
    };
    const unmarked = new McpManager(options);
    await assert.rejects(unmarked.callToolResult(cfg, 'ping', {}), refusalOf('MCP manager'));
    assertAudited(watch.audit(), 'MCP manager');
    await unmarked.closeAll();

    const marked = markKernelBuilt(new McpManager(options));
    assert.deepEqual(await marked.callToolResult(cfg, 'ping', {}), {
      text: 'no identity to act as',
      status: 'blocked',
    });
    await marked.closeAll();
  });
});

describe('ADR-0447 rule 10 — the kernel factories under src/ built without the marker', () => {
  it('createOrchestratorDispatcher: the channel attestation refuses the turn', async (t) => {
    const watch = watchErrors(t);
    const inner = countingAgent();
    const deps = {
      getChannelBlock: () => undefined,
      getAgentBundle: () => ({ agent: inner.agent }),
    };
    const turn = {
      scope: 'teams::conv-refusal',
      userRef: { kind: 'custom' as const, id: 'u-refusal' },
      text: 'Hallo',
      channelId: 'de.byte5.channel.teams',
    };
    await assert.rejects(
      drain(createOrchestratorDispatcher(deps).streamTurn(turn)),
      refusalOf('channel dispatcher'),
    );
    assert.equal(inner.turns(), 0);
    assertAudited(watch.audit(), 'channel dispatcher');

    const events = await drain(
      createOrchestratorDispatcher({ ...deps, markKernelBuilt }).streamTurn(turn),
    );
    assert.equal(events.at(-1)?.type, 'done');
    assert.equal(inner.turns(), 1);
  });

  it('guardChatAgent (plugin-stated turn scope): the channel attestation refuses the turn', async (t) => {
    const watch = watchErrors(t);
    const plugin = '@idaria/channel-teams';
    const rules: PluginTurnRules = {
      mayState: createOriginTypeCheck(() => ['teams']),
      isChannelPlugin: () => true,
      kernelUser: () => undefined,
    };
    const turn = {
      userMessage: 'Hallo',
      sessionScope: 'teams-conv-refusal',
      channelIdentity: { channelKind: 'teams', channelUserId: 'teams-user-refusal' },
      origin: {
        channelType: 'teams',
        scope: { kind: 'personal', userId: 'teams-user-refusal' },
        messageId: 'm-1',
      },
    } as unknown as ChatTurnInput;
    const inner = countingAgent();
    const unmarked = guardChatAgent(inner.agent, plugin, rules, () => undefined);
    await assert.rejects(async () => unmarked.chat(turn), refusalOf('origin guard'));
    await assert.rejects(async () => drain(unmarked.chatStream(turn)), refusalOf('origin guard'));
    assert.equal(inner.turns(), 0);
    assertAudited(watch.audit(), 'origin guard');

    await guardChatAgent(inner.agent, plugin, rules, () => undefined, markKernelBuilt).chat(turn);
    assert.equal(inner.turns(), 1);
  });

  describe('createChatRouter', () => {
    const serve = async (agent: ChatAgent, mark: boolean): Promise<Server | undefined> => {
      const app = express();
      app.use(express.json());
      app.use((req, _res, next) => {
        signIn(req, {
          sub: 'acc',
          idaria_user_id: '11111111-2222-4333-8444-555555555555',
        });
        next();
      });
      const routeTurn = routeTurnFrom(
        () => agent,
        () => 'nora',
      );
      app.use('/api', createChatRouter({ routeTurn, ...(mark ? { markKernelBuilt } : {}) }));
      try {
        return await listenLoopback(app);
      } catch (err) {
        if (isSandboxListenDenied(err)) return undefined;
        throw err;
      }
    };
    /** Status and body of one `POST` to `path`, the server closed afterwards. */
    const post = async (
      server: Server,
      path: '/api/chat' | '/api/chat/stream',
    ): Promise<{ readonly status: number; readonly body: string }> => {
      try {
        const res = await fetch(
          `http://127.0.0.1:${String((server.address() as AddressInfo).port)}${path}`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ message: 'Hallo' }),
          },
        );
        return { status: res.status, body: await res.text() };
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    };
    /** The status of one `POST /api/chat`, the server closed afterwards. */
    const postOnce = async (server: Server): Promise<number> => (await post(server, '/api/chat')).status;
    /** The NDJSON events of one `POST /api/chat/stream`, the server closed afterwards. */
    const postStreamOnce = async (
      server: Server,
    ): Promise<{ readonly status: number; readonly events: ReadonlyArray<{ readonly type?: string }> }> => {
      const { status, body } = await post(server, '/api/chat/stream');
      const events = body
        .split('\n')
        .filter((row) => row.trim() !== '')
        .map((row) => JSON.parse(row) as { readonly type?: string });
      return { status, events };
    };

    it('the web session account refuses the turn', async (t) => {
      const watch = watchErrors(t);
      const inner = countingAgent();
      const server = await serve(inner.agent, false);
      if (!server) {
        t.skip('loopback listen denied by the sandbox');
        return;
      }
      assert.equal(await postOnce(server), 500);
      assert.equal(inner.turns(), 0);
      assert.ok(
        watch.errors().some((err) => refusalOf('chat routes')(err)),
        'the route logged the refusal',
      );
      assertAudited(watch.audit(), 'chat routes');
    });

    // The stream route has sent its NDJSON headers before the turn starts, so
    // the refusal arrives as the stream's `error` event, not as a status.
    it('the web session account refuses the streamed turn (POST /api/chat/stream)', async (t) => {
      const watch = watchErrors(t);
      const inner = countingAgent();
      const server = await serve(inner.agent, false);
      if (!server) {
        t.skip('loopback listen denied by the sandbox');
        return;
      }
      const { status, events } = await postStreamOnce(server);
      assert.equal(status, 200);
      assert.equal(inner.turns(), 0, 'the agent never streamed');
      assert.equal(events.at(-1)?.type, 'error', 'the stream ends with an error event');
      assert.ok(!events.some((event) => event.type === 'done'), 'no answer was streamed');
      assert.ok(
        watch
          .errors()
          .filter((err) => err instanceof NotKernelBuiltError)
          .some((err) => refusalOf('chat routes')(err)),
        'the stream route logged the refusal',
      );
      assertAudited(watch.audit(), 'chat routes');
    });

    it('a marked chat router streams the turn', async (t) => {
      watchErrors(t);
      const inner = countingAgent();
      const server = await serve(inner.agent, true);
      if (!server) return;
      const { status, events } = await postStreamOnce(server);
      assert.equal(status, 200);
      assert.equal(inner.turns(), 1);
      assert.equal(events.at(-1)?.type, 'done');
    });

    // The router `createChatRouter` marks is an express `Router`, a function object.
    it('a marked chat router gets past the check', async (t) => {
      watchErrors(t);
      const inner = countingAgent();
      const server = await serve(inner.agent, true);
      if (!server) return;
      assert.equal(await postOnce(server), 200);
      assert.equal(inner.turns(), 1);
    });
  });

  it('createKernelExecutors: the seeded discretion refuses a firing with a stored discretion', async (t) => {
    const watch = watchErrors(t);
    const room = 'teams:19:refusal';
    const own = { kind: 'context' as const, key: room, readers: readersOf(['a', 'b']) };
    const trigger = {
      id: '44444444-4444-4444-8444-444444444447',
      agentId: 'a',
      agentSlug: 'erika',
      kind: 'wake_every',
      origin: 'agent',
      ownerKey: null,
      purpose: 'Offene Posten',
      contextKind: 'conversation',
      contextId: room,
      deliveryChannel: 'teams',
      deliveryRef: { conversationId: '19:refusal' },
      target: null,
      discretion: { contextKey: room, readers: readersOf(['a', 'b']), labels: unionLabels([own]) },
      until: new Date('2026-12-31T00:00:00Z'),
      maxRuns: 10,
      runs: 0,
      modelCallsPerFiring: 4,
    } as unknown as Trigger;
    const status = {
      purpose: 'Offene Posten',
      occurrence: { dueAt: '2026-12-09T10:00:00.000Z' },
      checks: [],
      delivered: [],
    };
    let turns = 0;
    const deps = {
      store: {} as TriggerStore,
      dataActions: createDataActionRunner(() => new Map()),
      gate: {
        sendWindow: async () => ({ ok: true as const }),
        send: async () => ({ delivered: true as const }),
      },
      agentChat: () => ({
        chat: async (): Promise<SemanticAnswer> => {
          turns += 1;
          return { text: 'Erinnerung' } as SemanticAnswer;
        },
      }),
    };
    const refused = await createKernelExecutors(deps).turn(trigger, 'go', status);
    assert.equal(refused.delivered, false);
    assert.match(refused.error ?? '', new RegExp(NOT_KERNEL_BUILT));
    assert.equal(turns, 0, 'the firing ran no turn');
    assertAudited(watch.audit(), 'trigger executors');

    await createKernelExecutors({ ...deps, markKernelBuilt }).turn(trigger, 'go', status);
    assert.equal(turns, 1);
  });

  it('createToolInvokeGate: the acting agent refuses a handler run for a named agent', async (t) => {
    const watch = watchErrors(t);
    const registry: AgentGrantsRegistry = {
      getById: (id) =>
        id === 'agent-1'
          ? {
              agent: { id, status: 'enabled', slug: 'nora' },
              built: { orchestrator: grants as never },
            }
          : undefined,
    };
    const deps = {
      pluginId: '@acme/system-function',
      installedKind: 'system-function' as never,
      dependsOn: [],
      agentRegistry: () => registry,
      warn: () => undefined,
    };
    let ran = 0;
    const handler = async () => {
      ran += 1;
      return 'ok';
    };
    const unmarked = createToolInvokeGate(deps);
    await assert.rejects(
      async () => unmarked.runHandler('agent-1', 'agent_grant' as never, handler),
      refusalOf('ctx.tools.invoke gate'),
    );
    assert.equal(ran, 0);
    assertAudited(watch.audit(), 'ctx.tools.invoke gate');

    await createToolInvokeGate({ ...deps, markKernelBuilt }).runHandler(
      'agent-1',
      'agent_grant' as never,
      handler,
    );
    assert.equal(ran, 1);
  });
});

describe('ADR-0447 rule 10 — the plugin context built without the marker', () => {
  const CALLER = '@acme/sandbox-caller';
  const SANDBOX = kernelCapabilityGrantId('sandbox');

  /** A plugin context whose plugin the operator granted the sandbox capability; `invoke('execute')` runs in its sandbox. */
  function sandboxContext(mark: boolean): {
    readonly invoke: () => Promise<string>;
    readonly scopes: (string | undefined)[];
  } {
    const scopes: (string | undefined)[] = [];
    const nativeToolRegistry = new NativeToolRegistry();
    nativeToolRegistry.register('execute', {
      spec: {
        name: 'execute',
        description: 'execute',
        input_schema: { type: 'object', properties: {} },
      },
      handler: async () => {
        scopes.push(currentPluginSandboxScope());
        return 'execute: ok';
      },
    });
    const entry = {
      plugin: {
        id: CALLER,
        kind: 'integration',
        name: CALLER,
        version: '0.1.0',
        domain: 'test',
        setup_fields: [],
        permissions_summary: {
          memory_reads: [],
          memory_writes: [],
          graph_reads: [],
          graph_writes: [],
          network_outbound: [],
          kernel_capabilities: [SANDBOX],
        },
        depends_on: [],
        provides: [],
        requires: [],
        optional_requires: ['turnContext@1', 'nativeToolRegistry@1'],
      },
      manifest: {},
      source_path: `/abs/${CALLER}/manifest.yaml`,
      source_kind: 'manifest-v1',
      origin: 'installed',
    } as unknown as PluginCatalogEntry;
    const catalog = {
      list: () => [entry],
      get: (id: string) => (id === CALLER ? entry : undefined),
      isBundledId: () => false,
    } as unknown as PluginCatalog;
    const kernelCapabilityGrantStore: PluginKernelCapabilityGrantStore = {
      listForPlugin: (pluginId) =>
        Promise.resolve(pluginId === CALLER ? new Set([SANDBOX]) : new Set()),
      grant: () => Promise.resolve(),
      revoke: () => Promise.resolve(false),
      revokeAllForPlugin: () => Promise.resolve(0),
      revokeAllExcept: () => Promise.resolve([]),
    };
    const serviceRegistry = new ServiceRegistry();
    serviceRegistry.provide('turnContext', turnContext);
    serviceRegistry.provide('nativeToolRegistry', nativeToolRegistry);
    const ctx = createPluginContext({
      ...(mark ? { markKernelBuilt } : {}),
      agentId: CALLER,
      vault: {
        get: async () => undefined,
        listKeys: async () => [],
      } as unknown as CtxOpts['vault'],
      registry: {
        has: () => true,
        list: () => [],
        get: () => ({ config: {} }),
      } as unknown as CtxOpts['registry'],
      catalog,
      serviceRegistry,
      nativeToolRegistry: nativeToolRegistry as unknown as CtxOpts['nativeToolRegistry'],
      routeRegistry: {
        register: () => () => {},
        disposeBySource: () => 0,
      } as unknown as CtxOpts['routeRegistry'],
      jobScheduler: {
        register: () => () => {},
        stopForPlugin: () => {},
      } as unknown as CtxOpts['jobScheduler'],
      notificationRouter: {} as unknown as CtxOpts['notificationRouter'],
      uiRouteCatalog: {} as unknown as CtxOpts['uiRouteCatalog'],
      logger: () => {},
      kernelCapabilityGrantStore,
    });
    const invoke = ctx.tools.invoke;
    assert.ok(invoke, 'ctx.tools.invoke must be present');
    return { invoke: () => invoke('execute', {}), scopes };
  }

  it("createPluginContext: the plugin sandbox refuses a call on the plugin's own account", async (t) => {
    const watch = watchErrors(t);
    const unmarked = sandboxContext(false);
    await assert.rejects(unmarked.invoke(), refusalOf('plugin context'));
    assert.deepEqual(unmarked.scopes, [], 'the tool did not run');
    assertAudited(watch.audit(), 'plugin context');

    const marked = sandboxContext(true);
    assert.equal(await marked.invoke(), 'execute: ok');
    assert.deepEqual(marked.scopes, [`plugin:${CALLER}`]);
  });
});

/** A CLI process that answers `ok` once its input is closed. */
function fakeCliProcess() {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const stdin = new PassThrough();
  const child = Object.assign(new PassThrough(), {
    stdin,
    stdout,
    stderr,
    exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
    kill: () => true,
  });
  stdin.resume();
  stdin.on('finish', () => {
    stdout.end(
      `${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok', num_turns: 1 })}\n`,
    );
    stderr.end('');
    child.exitCode = 0;
    child.emit('close', 0, null);
  });
  return child;
}
