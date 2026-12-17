/**
 * Spec 2042 §5.11 / §6 criterion 27 — labels persist through memory:
 *
 *  - a memory note keeps the labels of the turn that wrote it (by physical
 *    path) and a later turn that reads it carries them, so its answer to a
 *    wider room and its CRM write are refused;
 *  - a memory write that would carry another chat's knowledge into a
 *    tier with other readers is refused before anything is written, also
 *    through the real agent runtime's `memory` dispatch;
 *  - a recalled memorable brings the labels it was written with.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import type { KnowledgeGraph } from '@idaria/plugin-api';
import { InMemoryMemoryStore, MemoryToolHandler } from '@idaria/memory';

import type { ChatTurnInput } from '../../packages/harness-channel-sdk/src/chatAgent.js';
import { NativeToolRegistry } from '../../packages/harness-agent-runtime/src/nativeToolRegistry.js';
import { type AgentRuntimeOptions } from '../../packages/harness-agent-runtime/src/agentRuntime.js';
import { turnContext } from '../../packages/harness-agent-runtime/src/turnContext.js';
import {
  readersOf,
  unionLabels,
  type DiscretionLabel,
  type LabelSet,
} from '../../packages/harness-agent-runtime/src/discretion/labels.js';
import type { DiscretionAuditEntry, DiscretionPort, LabelSubjectKind } from '../../packages/harness-agent-runtime/src/discretion/port.js';
import {
  createDiscretionTurnState,
  currentTurnLabels,
  peopleEgressDecision,
} from '../../packages/harness-agent-runtime/src/discretion/turnLabels.js';
import { guardIntegrationEgress, guardMemoryEgress } from '../../packages/harness-agent-runtime/src/discretion/toolFlow.js';
import { LabelledMemoryStore } from '../../packages/harness-agent-runtime/src/discretion/labelledMemoryStore.js';
import { MemoryBinder } from '../../packages/harness-agent-runtime/src/memoryBinder.js';
import { parseSessionScope } from '../../packages/harness-channel-sdk/src/scopeId.js';
import { scriptedModel, text, toolCalls, verifiedTurn } from '../_helpers/replayTurnFixture.js';
import { approved, blocked } from '../_helpers/factCheckVerdictFixtures.js';
import { AgentRuntime } from '../_helpers/kernelBuiltHoldersSrc.js';
import { loadManifestFromPath } from '../../src/plugins/manifestLoader.js';
import { declaredToolEffect } from '../../src/plugins/toolSideEffects.js';

const HR_DM = 'teams:dm-hr';
const SALES = 'teams:sales';
const hrReaders = readersOf(['hr-mgr']);
const salesReaders = readersOf(['s1', 's2']);
const hrSource: DiscretionLabel = { kind: 'source', system: '@idaria/odoo-hr', restricted: true };
const hrContext: DiscretionLabel = { kind: 'context', key: HR_DM, readers: hrReaders };

function fakePort(seed: Array<[LabelSubjectKind, string, LabelSet]> = []) {
  const stored = new Map<string, LabelSet>(seed.map(([kind, id, labels]) => [`${kind}|${id}`, labels]));
  const audits: DiscretionAuditEntry[] = [];
  const port: DiscretionPort = {
    declarationOf: async (integration) =>
      integration === '@idaria/crm'
        ? {
            sensitivity: 'internal',
            readership: { readers: { kind: 'everyone' }, acceptsSystems: [], acceptsClassifications: [] },
          }
        : undefined,
    labelsOf: async (kind, ids) =>
      new Map(ids.flatMap((id) => (stored.has(`${kind}|${id}`) ? [[id, stored.get(`${kind}|${id}`)!]] : []))),
    persistLabels: async (kind, id, _agent, labels) => {
      stored.set(`${kind}|${id}`, labels);
    },
    dropLabels: async (kind, id) => {
      stored.delete(`${kind}|${id}`);
    },
    audit: (entry) => audits.push(entry),
  };
  return { port, stored, audits };
}

function inTurn<T>(contextKey: string, readers: ReturnType<typeof readersOf>, initial: LabelSet | undefined, fn: () => Promise<T>) {
  const discretion = createDiscretionTurnState({
    contextKey,
    resolveReaders: async () => readers,
    ...(initial ? { initial } : {}),
  });
  return turnContext.run({ turnId: `t-${contextKey}`, turnDate: '2026-11-20', discretion }, fn);
}

describe('memory notes keep the labels of the turn that wrote them (criterion 27)', () => {
  it('a note written in the HR 1:1 refuses the sales answer and the CRM write weeks later', async () => {
    const { port, stored } = fakePort();
    const store = new LabelledMemoryStore(new InMemoryMemoryStore(), port, 'mira');
    await inTurn(HR_DM, hrReaders, unionLabels([hrSource]), () =>
      store.createFile('/memories/agent/p.md', 'P leaves at the end of the month'),
    );
    const kept = stored.get('memory_file|/memories/agent/p.md');
    assert.ok(kept?.labels.some((l) => l.kind === 'context' && l.key === HR_DM));
    assert.ok(kept?.labels.some((l) => l.kind === 'source' && l.system === '@idaria/odoo-hr'));

    await inTurn(SALES, salesReaders, undefined, async () => {
      await store.readFile('/memories/agent/p.md');
      assert.ok(currentTurnLabels().labels.some((l) => l.kind === 'context' && l.key === HR_DM));
      const answer = await peopleEgressDecision(turnContext.current()?.discretion);
      assert.equal(answer?.allowed, false, 'the sales room may not read it');
      const crm = await guardIntegrationEgress(port, 'crm_note', { system: '@idaria/crm', effect: 'write' });
      assert.ok(crm, 'the CRM write carrying it is refused');
    });
  });

  it('labels move with a renamed note and go with a deleted one; outside a turn nothing is recorded', async () => {
    const { port, stored } = fakePort();
    const store = new LabelledMemoryStore(new InMemoryMemoryStore(), port, 'mira');
    await inTurn(HR_DM, hrReaders, undefined, () => store.createFile('/memories/a.md', 'x'));
    await store.rename('/memories/a.md', '/memories/b.md');
    assert.equal(stored.has('memory_file|/memories/a.md'), false);
    assert.ok(stored.has('memory_file|/memories/b.md'));
    await store.delete('/memories/b.md');
    assert.equal(stored.has('memory_file|/memories/b.md'), false);
    await store.createFile('/memories/c.md', 'y');
    assert.equal(stored.has('memory_file|/memories/c.md'), false);
  });
});

describe('label layer edges (review follow-ups)', () => {
  it('the members index is read for every room without lending one room\'s labels to another', async () => {
    const { port } = fakePort();
    const raw = new InMemoryMemoryStore();
    const binder = new MemoryBinder({
      agentSlug: 'mira',
      root: new LabelledMemoryStore(raw, port, 'mira'),
      indexStore: raw,
      mode: 'members',
    });
    const origin = (conv: string) => ({ channelType: 'teams', scope: parseSessionScope(`msteams::${conv}`) });
    await inTurn('teams:r', readersOf(['x', 'y']), unionLabels([hrContext]), () =>
      binder.forAudience(origin('r'), { kind: 'known', members: ['x', 'y'] }),
    );
    await inTurn('teams:z', readersOf(['z']), undefined, async () => {
      await binder.forAudience(origin('z'), { kind: 'known', members: ['z'] });
      assert.equal(currentTurnLabels().labels.length, 0, 'no foreign room label from the index');
    });
  });

  it('a spelling variant of the path reads the note with its labels', async () => {
    const { port } = fakePort();
    const store = new LabelledMemoryStore(new InMemoryMemoryStore(), port, 'mira');
    await inTurn(HR_DM, hrReaders, undefined, () => store.createFile('/memories/n/a.md', 'x'));
    await inTurn(SALES, salesReaders, undefined, async () => {
      await store.readFile('/memories/n//a.md');
      assert.ok(currentTurnLabels().labels.some((l) => l.kind === 'context' && l.key === HR_DM));
    });
  });

  it('a renamed directory takes its files\' labels along; a note is not written when its labels cannot be stored', async () => {
    const { port, stored } = fakePort();
    const store = new LabelledMemoryStore(new InMemoryMemoryStore(), port, 'mira');
    await inTurn(HR_DM, hrReaders, undefined, () => store.createFile('/memories/dir/a.md', 'x'));
    await store.rename('/memories/dir', '/memories/moved');
    assert.ok(stored.has('memory_file|/memories/moved/a.md'));
    assert.equal(stored.has('memory_file|/memories/dir/a.md'), false);
    await store.delete('/memories/moved');
    assert.equal(stored.has('memory_file|/memories/moved/a.md'), false);

    const inner = new InMemoryMemoryStore();
    const broken = new LabelledMemoryStore(inner, { ...port, persistLabels: async () => Promise.reject(new Error('db down')) }, 'mira');
    await assert.rejects(inTurn(HR_DM, hrReaders, undefined, () => broken.createFile('/memories/b.md', 'x')));
    assert.equal(await inner.fileExists('/memories/b.md'), false);
  });

  it('labels only grow per path until the note is deleted', async () => {
    const { port, stored } = fakePort();
    const store = new LabelledMemoryStore(new InMemoryMemoryStore(), port, 'mira');
    await inTurn(HR_DM, hrReaders, undefined, () => store.createFile('/memories/c.md', 'x'));
    await inTurn(SALES, salesReaders, undefined, () => store.writeFile('/memories/c.md', 'y'));
    const keys = stored.get('memory_file|/memories/c.md')?.labels.map((l) => (l.kind === 'context' ? l.key : l.kind));
    assert.deepEqual(keys?.sort(), [HR_DM, SALES].sort());
  });
});

describe('the memory egress (spec §5.11 "Memory write")', () => {
  it('another chat\'s knowledge only goes into a tier whose readers may all know it', async () => {
    const { port, audits } = fakePort();
    // Own chat only: always into its own tiers, even an agent-wide one.
    const own = await inTurn(SALES, salesReaders, undefined, () => guardMemoryEgress(port, { kind: 'unknown' }, 'memory'));
    assert.equal(own, undefined);
    // Recalled HR knowledge: not into the agent-wide tier, nor the sales members' tier …
    const wide = await inTurn(SALES, salesReaders, unionLabels([hrContext]), () =>
      guardMemoryEgress(port, { kind: 'unknown' }, 'memory'),
    );
    assert.match(wide ?? '', /memory was not changed/);
    const members = await inTurn(SALES, salesReaders, unionLabels([hrContext]), () =>
      guardMemoryEgress(port, salesReaders, 'memory'),
    );
    assert.ok(members);
    // … but into a tier only the HR manager reads.
    const narrow = await inTurn(SALES, salesReaders, unionLabels([hrContext]), () =>
      guardMemoryEgress(port, hrReaders, 'memory'),
    );
    assert.equal(narrow, undefined);
    assert.ok(audits.some((a) => a.egress === 'memory' && !a.allowed));
    assert.equal(JSON.stringify(audits).includes('leaves'), false);
  });
});

/** Canonical id = channel id: enough identity for the roster rule. */
const knowledgeGraph = new Proxy(
  {},
  {
    get(_target, prop) {
      if (prop === 'resolveOrCreateChannelIdentity') {
        return async (input: { channelUserId: string }) => ({ idariaUserId: input.channelUserId });
      }
      return undefined;
    },
  },
) as unknown as KnowledgeGraph;

function groupTurn(members: string[]) {
  const participants = Object.assign(
    async () => members.map((id) => ({ kind: 'user', channelUserId: id, displayName: id })),
    { completeRoster: true },
  );
  return {
    input: {
      userMessage: 'Notier dir das bitte.',
      sessionScope: 'sales-group',
      userId: members[0],
      origin: {
        channelType: 'teams',
        scope: { kind: 'chat', chatId: 'sales' },
        chatType: 'group',
        channelChatId: 'sales',
      },
    } as ChatTurnInput,
    participants,
  };
}

describe('memory through the real agent runtime', () => {
  function build(
    responses: Parameters<typeof scriptedModel>[0],
    recall: { turns?: string[]; insights?: string[]; unlabelled?: boolean },
  ) {
    const narrow = unionLabels([hrContext]);
    const { port } = fakePort(
      recall.unlabelled
        ? []
        : [
            ...(recall.turns ?? []).map((id) => ['turn', id, narrow] as [LabelSubjectKind, string, LabelSet]),
            ...(recall.insights ?? []).map((id) => ['memorable', id, narrow] as [LabelSubjectKind, string, LabelSet]),
          ],
    );
    const memory = new InMemoryMemoryStore();
    const model = scriptedModel(responses);
    const agentRuntime = new AgentRuntime({
      provider: model.provider,
      model: 'test',
      maxTokens: 1024,
      maxToolIterations: 4,
      domainTools: [],
      nativeToolRegistry: new NativeToolRegistry(),
      agentId: 'mira',
      knowledgeGraph,
      discretion: port,
      memoryToolHandler: new MemoryToolHandler(memory),
      contextRetriever: {
        assembleForBudget: async () => ({
          text: '\n[früher] P verlässt das Unternehmen',
          included: (recall.turns ?? []).map((turnId) => ({ turnId, score: 1, chars: 10, reason: 'fts', origin: 'fts' })),
          excluded: [],
          recalled: {
            plans: [],
            processes: [],
            insights: (recall.insights ?? []).map((mkId) => ({ mkId, kind: 'fact', summary: 'P verlässt', score: 1 })),
          },
          stats: { candidatePool: 1, compactMode: false, tokensUsed: 10 },
        }),
      },
    } as unknown as AgentRuntimeOptions);
    return { agentRuntime, model, memory };
  }

  it('a memory write carrying recalled HR knowledge into the agent-wide memory is refused, nothing is written', async () => {
    const { agentRuntime, memory } = build(
      [
        toolCalls(['memory', { command: 'create', path: '/memories/p.md', file_text: 'P verlässt das Unternehmen' }]),
        text('Erledigt.'),
      ],
      { turns: ['turn-hr'] },
    );
    const { input, participants } = groupTurn(['hr-mgr']);
    await turnContext.runWithChatParticipants(participants as never, () => agentRuntime.chat(input));
    assert.equal(await memory.fileExists('/memories/p.md'), false);
  });

  it('the same write without foreign knowledge goes through (the dispatch hook is what refused above)', async () => {
    const { agentRuntime, memory } = build(
      [
        toolCalls(['memory', { command: 'create', path: '/memories/p.md', file_text: 'Notiz aus diesem Chat' }]),
        text('Erledigt.'),
      ],
      {},
    );
    const { input, participants } = groupTurn(['hr-mgr']);
    await turnContext.runWithChatParticipants(participants as never, () => agentRuntime.chat(input));
    assert.equal(await memory.fileExists('/memories/p.md'), true);
  });

  it('a recalled memorable brings its labels: the answer to the sales group is withheld', async () => {
    const { agentRuntime } = build([text('Kurz: P verlässt das Unternehmen.')], { insights: ['mk:1'] });
    const { input, participants } = groupTurn(['s1', 's2']);
    const result = await turnContext.runWithChatParticipants(participants as never, () => agentRuntime.chat(input));
    assert.equal(result.text.includes('verlässt'), false);

    const control = build([text('Kurz: P verlässt das Unternehmen.')], { insights: ['mk:1'], unlabelled: true });
    const open = await turnContext.runWithChatParticipants(participants as never, () => control.agentRuntime.chat(input));
    assert.match(open.text, /verlässt/, 'without stored labels the same recall answers');
  });

  it('the recall card of a recalled memorable is not shown to a room that may not read it', async () => {
    // The cards precede the answer: on the streaming path they went out
    // before the people-egress check of the answer ran.
    const cardsOf = async (unlabelled: boolean) => {
      const { agentRuntime } = build([text('Kurz: P verlässt das Unternehmen.')], { insights: ['mk:1'], unlabelled });
      const { input, participants } = groupTurn(['s1', 's2']);
      const events: Array<{ type: string; channel?: string }> = [];
      await turnContext.runWithChatParticipants(participants as never, async () => {
        for await (const ev of agentRuntime.chatStream(input)) events.push(ev as { type: string; channel?: string });
      });
      return events.filter((e) => e.type === 'turn_annotation' && e.channel === 'kg_recall');
    };
    assert.equal((await cardsOf(false)).length, 0, 'no card for the sales group');
    assert.equal((await cardsOf(true)).length, 1, 'without stored labels the same recall shows its card');

    // The buffered path (Teams) drops the card with the withheld answer.
    const { agentRuntime } = build([text('Kurz: P verlässt das Unternehmen.')], { insights: ['mk:1'] });
    const { input, participants } = groupTurn(['s1', 's2']);
    const result = await turnContext.runWithChatParticipants(participants as never, () => agentRuntime.chat(input));
    assert.equal((result as { recalled?: unknown }).recalled, undefined);
  });

  describe('the memory tool a memory plugin registered is no integration', () => {
    const MEMORY_PLUGINS = ['harness-memory', 'harness-memory-postgres'] as const;

    async function memoryManifest(pkg: (typeof MEMORY_PLUGINS)[number]) {
      const path = fileURLToPath(new URL(`../../packages/${pkg}/manifest.yaml`, import.meta.url));
      const entry = await loadManifestFromPath(path);
      assert.ok(entry, `${pkg} manifest did not load`);
      return entry.plugin;
    }

    async function withPluginMemory(
      responses: Parameters<typeof scriptedModel>[0],
      {
        related = [hrContext],
        ownHandler = true,
        domainTools = [],
        helperEffect,
        ready = true,
      }: {
        related?: DiscretionLabel[];
        ownHandler?: boolean;
        domainTools?: unknown[];
        helperEffect?: 'read';
        ready?: boolean;
      } = {},
    ) {
      const { port: base, audits } = fakePort([['turn', 'turn-hr', unionLabels(related)]]);
      const manifest = await memoryManifest('harness-memory-postgres');
      const port: DiscretionPort = {
        ...base,
        toolEffectOf: (system, tool) =>
          system === '@idaria/memory-postgres'
            ? declaredToolEffect(manifest, tool)
            : system === '@test/helper' && helperEffect
              ? helperEffect
              : 'unknown',
        ...(helperEffect ? { pluginEffectOf: (system: string) => (system === '@test/helper' ? helperEffect : 'unknown') } : {}),
      };
      const memory = new InMemoryMemoryStore();
      const pluginHandler = new MemoryToolHandler(memory);
      const registry = new NativeToolRegistry();
      registry.registerHandler('memory', {
        handler: async (input: unknown) => pluginHandler.handle(input),
        agentId: '@idaria/memory-postgres',
      });
      const model = scriptedModel(responses);
      const agentRuntime = new AgentRuntime({
        provider: model.provider,
        model: 'test',
        maxTokens: 1024,
        maxToolIterations: 4,
        domainTools,
        nativeToolRegistry: registry,
        ...(ready ? {} : { isPluginToolsReady: () => false }),
        agentId: 'mira',
        knowledgeGraph,
        discretion: port,
        ...(ownHandler ? { memoryToolHandler: new MemoryToolHandler(memory) } : {}),
        contextRetriever: {
          assembleForBudget: async () => ({
            text: '\n[früher] P verlässt das Unternehmen',
            included: [{ turnId: 'turn-hr', score: 1, chars: 10, reason: 'fts', origin: 'fts' }],
            excluded: [],
            recalled: { plans: [], processes: [], insights: [] },
            stats: { candidatePool: 1, compactMode: false, tokensUsed: 10 },
          }),
        },
      } as unknown as AgentRuntimeOptions);
      return { agentRuntime, model, memory, audits };
    }

    it('both memory plugins declare `none` for the memory tool', async () => {
      for (const pkg of MEMORY_PLUGINS) {
        assert.equal(declaredToolEffect(await memoryManifest(pkg), 'memory'), 'none', pkg);
      }
    });

    it('a view in a turn with another chat\'s context reads the note; nothing is audited for the plugin', async () => {
      const { agentRuntime, model, memory, audits } = await withPluginMemory([
        toolCalls(['memory', { command: 'view', path: '/memories/prefs.md' }]),
        text('Erledigt.'),
      ]);
      await memory.createFile('/memories/prefs.md', 'kurze Antworten');
      const { input, participants } = groupTurn(['s1', 's2']);
      await turnContext.runWithChatParticipants(participants as never, () => agentRuntime.chat(input));
      const fed = JSON.stringify(model.requests[1]?.messages ?? []);
      assert.match(fed, /kurze Antworten/);
      assert.equal(fed.includes('was not called'), false);
      assert.equal(audits.some((a) => a.target === '@idaria/memory-postgres'), false);
    });

    it('a write is still checked against the readers of the tier, not a plugin readership', async () => {
      const { agentRuntime, memory, audits } = await withPluginMemory([
        toolCalls(['memory', { command: 'create', path: '/memories/p.md', file_text: 'P verlässt das Unternehmen' }]),
        text('Erledigt.'),
      ]);
      const { input, participants } = groupTurn(['hr-mgr']);
      await turnContext.runWithChatParticipants(participants as never, () => agentRuntime.chat(input));
      assert.equal(await memory.fileExists('/memories/p.md'), false);
      assert.ok(audits.some((a) => a.egress === 'memory' && !a.allowed));
      assert.equal(audits.some((a) => a.egress === 'integration'), false);
    });

    it('a plugin\'s own memory handler is held to the memory row too', async () => {
      const write = await withPluginMemory(
        [
          toolCalls(['memory', { command: 'create', path: '/memories/p.md', file_text: 'P verlässt das Unternehmen' }]),
          text('Erledigt.'),
        ],
        { ownHandler: false },
      );
      const { input, participants } = groupTurn(['hr-mgr']);
      await turnContext.runWithChatParticipants(participants as never, () => write.agentRuntime.chat(input));
      assert.equal(await write.memory.fileExists('/memories/p.md'), false);
      assert.ok(write.audits.some((a) => a.egress === 'memory' && !a.allowed));

      const read = await withPluginMemory(
        [toolCalls(['memory', { command: 'view', path: '/memories/prefs.md' }]), text('Erledigt.')],
        { ownHandler: false },
      );
      await read.memory.createFile('/memories/prefs.md', 'kurze Antworten');
      await turnContext.runWithChatParticipants(participants as never, () => read.agentRuntime.chat(input));
      assert.match(JSON.stringify(read.model.requests[1]?.messages ?? []), /kurze Antworten/);
    });

    it('a plugin\'s memory handler that is not ready refuses before the memory row runs', async () => {
      const { agentRuntime, model, memory, audits } = await withPluginMemory(
        [
          toolCalls(['memory', { command: 'create', path: '/memories/p.md', file_text: 'P verlässt das Unternehmen' }]),
          text('Erledigt.'),
        ],
        { ownHandler: false, ready: false },
      );
      const { input, participants } = groupTurn(['hr-mgr']);
      await turnContext.runWithChatParticipants(participants as never, () => agentRuntime.chat(input));
      assert.match(JSON.stringify(model.requests[1]?.messages ?? []), /has not completed its connection/);
      assert.equal(await memory.fileExists('/memories/p.md'), false);
      assert.equal(audits.some((a) => a.egress === 'memory'), false);
    });

    it('a helper\'s memory tool is held to the memory row of the turn that delegates to it', async () => {
      const writes: string[] = [];
      const helperTool = {
        name: 'ask_helper',
        domain: 'helper',
        agentId: '@test/helper',
        spec: { name: 'ask_helper', description: 'Delegates to a helper.', input_schema: { type: 'object', properties: {} } },
        handle: async (input: unknown) => {
          const handler = turnContext.current()?.helperMemoryHandler;
          assert.ok(handler, 'the delegation publishes a memory handler');
          const result = await handler.handle(input);
          writes.push(result);
          return result;
        },
      };
      const create = { command: 'create', path: '/memories/p.md', file_text: 'P verlässt das Unternehmen' };
      const { agentRuntime, memory, audits } = await withPluginMemory(
        [toolCalls(['ask_helper', create]), text('Erledigt.')],
        { domainTools: [helperTool], helperEffect: 'read' },
      );
      const { input, participants } = groupTurn(['hr-mgr']);
      await turnContext.runWithChatParticipants(participants as never, () => agentRuntime.chat(input));
      assert.equal(writes.length, 1, 'the helper ran');
      assert.match(writes[0] ?? '', /memory was not changed/);
      assert.equal(await memory.fileExists('/memories/p.md'), false);
      assert.ok(audits.some((a) => a.egress === 'memory' && !a.allowed));
    });

    it('the subscription CLI\'s memory tool is held to the memory row; a view still reads', async () => {
      const { agentRuntime, memory, audits } = await withPluginMemory([]);
      await memory.createFile('/memories/prefs.md', 'kurze Antworten');
      const { input } = groupTurn(['hr-mgr']);
      const cli = await agentRuntime.bindCliTurnMemory(input);
      assert.ok(cli, 'the CLI turn gets a memory tool');
      const create = { command: 'create', path: '/memories/p.md', file_text: 'P verlässt das Unternehmen' };
      const refused = await inTurn(SALES, salesReaders, unionLabels([hrContext]), () => cli.handler.handle(create));
      assert.match(refused, /^Error: memory was not changed/);
      assert.equal(await memory.fileExists('/memories/p.md'), false);
      assert.ok(audits.some((a) => a.egress === 'memory' && !a.allowed));
      const view = await inTurn(SALES, salesReaders, unionLabels([hrContext]), () =>
        cli.handler.handle({ command: 'view', path: '/memories/prefs.md' }),
      );
      assert.match(view, /kurze Antworten/);
      const own = await inTurn(SALES, salesReaders, undefined, () => cli.handler.handle(create));
      assert.doesNotMatch(own, /^Error/, 'the turn\'s own chat still writes');
    });

    it('a scope label still keeps the memory tool out', async () => {
      const scope: DiscretionLabel = { kind: 'access_scope', plugin: '@idaria/odoo-hr', scope: 'employees' };
      const { agentRuntime, model, memory, audits } = await withPluginMemory(
        [toolCalls(['memory', { command: 'view', path: '/memories/prefs.md' }]), text('Erledigt.')],
        { related: [hrContext, scope] },
      );
      await memory.createFile('/memories/prefs.md', 'kurze Antworten');
      const { input, participants } = groupTurn(['hr-mgr']);
      await turnContext.runWithChatParticipants(participants as never, () => agentRuntime.chat(input));
      const fed = JSON.stringify(model.requests[1]?.messages ?? []);
      assert.doesNotMatch(fed, /kurze Antworten/);
      assert.match(fed, /was not called/);
      assert.ok(audits.some((a) => a.egress === 'integration' && a.target === '@idaria/memory-postgres' && !a.allowed));
    });
  });

  it('a fact check re-entry that replays the memory read keeps the note\'s labels', async () => {
    const narrow = unionLabels([hrContext]);
    const { port } = fakePort([['memory_file', '/memories/p.md', narrow]]);
    const memory = new InMemoryMemoryStore();
    await memory.createFile('/memories/p.md', 'P verlässt das Unternehmen');
    const view = ['memory', { command: 'view', path: '/memories/p.md' }] as const;
    const t = verifiedTurn({
      responses: [toolCalls(view), text('P verlässt das Unternehmen.'), toolCalls(view), text('Korrigiert: P verlässt das Unternehmen.')],
      verdicts: [blocked(), approved()],
      agentRuntime: {
        agentId: 'mira',
        knowledgeGraph,
        discretion: port,
        memoryToolHandler: new MemoryToolHandler(new LabelledMemoryStore(memory, port, 'mira')),
      } as never,
    });
    const { input, participants } = groupTurn(['s1', 's2']);
    const sa = await turnContext.runWithChatParticipants(participants as never, () => t.service.chat(input));
    assert.equal(t.model.requests.length >= 3, true, 'the correction retry ran');
    assert.equal(sa.text.includes('verlässt'), false, 'the corrected answer still carries the HR label');
  });
});
