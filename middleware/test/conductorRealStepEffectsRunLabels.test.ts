import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import type { JsonObject, Step } from '@idaria/conductor-core';
import {
  answerWithheldText,
  readersOf,
  workflowStepFor,
  type DiscretionAuditEntry,
  type DiscretionPort,
  type LabelSet,
  type AgentRuntimeRegistry,
  type Readers,
} from '@idaria/orchestrator';

import { actionEgressTarget, isChannelTriggered, RealStepEffects } from '../src/conductor/realStepEffects.js';
import { holdsUnreadable, RunDiscretion, RunDiscretionRefusedError } from '../src/conductor/runDiscretion.js';
import type { StepMeta } from '../src/conductor/stepEffects.js';
import { conductorActions, workflowStepTurns } from './_helpers/conductorActions.js';

// ADR 0438 — the step effects of a labelled run: the agent egress before the
// turn, the turn's labels handed back, the people check of a `say`, and the
// integration check of an action. Fictional ids only.

const ANNA = '11111111-1111-4111-8111-111111111111';
const BEN = '22222222-2222-4222-8222-222222222222';
const BOT_KEY = '28:3c0ffee0-0000-4000-8000-000000000042';
const ANSWER = 'Die Gehaltsliste von Lena Musterfrau lautet …';

const SOURCE_HR: LabelSet = { labels: [{ kind: 'source', system: 'personio', restricted: true }] };
const SOURCE_ODOO: LabelSet = { labels: [{ kind: 'source', system: 'odoo', restricted: false }] };
const CLASSIFIED: LabelSet = { labels: [{ kind: 'classification', class: 'salary' }] };
const roomOf = (conversationId: string, readers: Readers): LabelSet => ({
  labels: [{ kind: 'context', key: `teams:${conversationId}`, readers }],
});

function fakePort(effects: Record<string, 'read' | 'write' | 'none' | 'unknown'> = {}) {
  const audits: DiscretionAuditEntry[] = [];
  const port: DiscretionPort = {
    declarationOf: async () => undefined,
    labelsOf: async () => new Map(),
    persistLabels: async () => undefined,
    toolEffectOf: (system, tool) => effects[`${system}/${tool}`] ?? 'unknown',
    audit: (entry) => audits.push(entry),
  };
  return { port, audits };
}

interface Seen {
  ran: string[];
  /** The run labels the step turn's scope carried, per call. */
  scopeLabels: Array<LabelSet | undefined>;
}

/** An agent whose turn hands back `handBack` (undefined = nothing), like the agent runtime hook. */
function registry(seen: Seen, handBack: LabelSet | undefined): AgentRuntimeRegistry {
  const entryFor = (slug: string) => ({
    agent: { slug, id: `id-${slug}` },
    built: {
      bundle: {
        agent: {
          chat: async () => {
            seen.ran.push(slug);
            const scope = workflowStepFor(slug);
            seen.scopeLabels.push(scope?.labels);
            if (scope && handBack) scope.result.labels = handBack;
            return { text: ANSWER };
          },
        },
      },
    },
  });
  const identityForChannel = (channelType: string, key: string) =>
    channelType === 'teams' && key === BOT_KEY ? entryFor('belegbert') : undefined;
  return {
    identityForChannel,
    identityOwnerFor: (channelType: string, key: string) => identityForChannel(channelType, key)?.agent.id,
    resolveByChannel: (channelType: string, key: string) => identityForChannel(channelType, key),
    get: (slug: string) => entryFor(slug),
  } as unknown as AgentRuntimeRegistry;
}

function harness(opts: {
  handBack?: LabelSet;
  mode?: 'audit' | 'enforce';
  granted?: string[];
  readers?: Readers;
  effects?: Record<string, 'read' | 'write' | 'none' | 'unknown'>;
  declaringPlugin?: string;
  /** ADR 0442 — run the executor without the workflow-step handle. */
  withoutHandle?: boolean;
}) {
  const seen: Seen = { ran: [], scopeLabels: [] };
  const posts: Array<{ text: string; conversationId: string }> = [];
  const invoked: string[] = [];
  const logs: string[] = [];
  const { port, audits } = fakePort(opts.effects);
  const discretion = new RunDiscretion({
    port,
    agentEgressMode: opts.mode ?? 'audit',
    grantedSystemsOf: () => new Set(opts.granted ?? []),
  });
  const effects = new RealStepEffects({
    getRegistry: () => registry(seen, opts.handBack),
    discretion,
    conductorActions,
    ...(opts.withoutHandle ? {} : { workflowStepTurns }),
    conversationLabelReaders: async () => opts.readers ?? readersOf([ANNA]),
    say: {
      say: async (input: { text: string; conversationId: string }) => {
        posts.push({ text: input.text, conversationId: input.conversationId });
        return { said: true as const };
      },
      startTyping: () => () => undefined,
    } as never,
    invokeAction: async (toolId: string) => {
      invoked.push(toolId);
      return JSON.stringify({ ok: true });
    },
    declaringPluginOf: () => opts.declaringPlugin,
    log: (m) => logs.push(m),
  });
  return { effects, seen, posts, invoked, logs, audits };
}

const agentStep = (extra: Partial<Step> = {}): Step =>
  ({ id: 'draft', kind: 'agent', agentId: 'belegbert', prompt: 'p', ...extra }) as Step;
const sayStep = (): Step => agentStep({ say: { channel: 'teams' } } as Partial<Step>);
const cronMeta = (runLabels?: LabelSet): StepMeta => ({
  runId: 'run-1',
  workflowId: 'wf-1',
  triggerKind: 'cron',
  ...(runLabels ? { runLabels } : {}),
});
const channelMeta = (runLabels: LabelSet): StepMeta => ({
  runId: 'run-2',
  workflowId: 'wf-1',
  triggerKind: 'event',
  triggerEventId: 'teams.message.posted',
  runLabels,
});

describe('agent step — the agent egress (ADR 0438 §3)', () => {
  it('enforce: a refused step does not run its agent and throws a typed refusal', async () => {
    const h = harness({ mode: 'enforce', granted: ['odoo'] });
    await assert.rejects(h.effects.runAgentStep(agentStep(), {}, cronMeta(SOURCE_HR)), (err: unknown) => {
      assert.ok(err instanceof RunDiscretionRefusedError);
      assert.equal(err.egress, 'agent');
      assert.equal(err.target, 'belegbert');
      assert.deepEqual(err.violations, ['source:personio:agent_lacks_grant']);
      return true;
    });
    assert.deepEqual(h.seen.ran, []);
    assert.equal(h.audits.length, 1);
  });

  it('audit: the same step runs, the would-be refusal is logged and audited', async () => {
    const h = harness({ mode: 'audit', handBack: SOURCE_HR });
    const exec = await h.effects.runAgentStep(agentStep(), {}, cronMeta(SOURCE_HR));
    assert.deepEqual(h.seen.ran, ['belegbert']);
    assert.ok(h.logs.some((l) => l.includes('audit only')));
    assert.equal(h.audits.length, 1);
    assert.equal(exec.addedLabels, SOURCE_HR);
  });

  it("the step's turn starts with the run's set and hands its labels back as addedLabels", async () => {
    const h = harness({ mode: 'enforce', granted: ['odoo'], handBack: SOURCE_ODOO });
    const exec = await h.effects.runAgentStep(agentStep(), {}, cronMeta(SOURCE_ODOO));
    assert.deepEqual(h.seen.scopeLabels, [SOURCE_ODOO]);
    assert.equal(exec.addedLabels, SOURCE_ODOO);
    assert.equal(exec.stepError, undefined);
  });

  it('a turn that hands back nothing adds a label nobody may read (fail closed)', async () => {
    const h = harness({});
    const exec = await h.effects.runAgentStep(agentStep(), {}, cronMeta({ labels: [] }));
    assert.ok(exec.addedLabels && holdsUnreadable(exec.addedLabels));
    assert.ok(h.logs.some((l) => l.includes('handed back no labels')));
  });

  it('without the boot handle a labelled step fails before its turn runs (ADR 0442)', async () => {
    const h = harness({ mode: 'enforce', granted: ['odoo'], handBack: SOURCE_ODOO, withoutHandle: true });
    await assert.rejects(h.effects.runAgentStep(agentStep(), {}, cronMeta(SOURCE_ODOO)), /workflow-step scope is not wired/);
    assert.deepEqual(h.seen.ran, []);
  });

  it('without the boot handle an unlabelled run still runs its step', async () => {
    const h = harness({ withoutHandle: true });
    await h.effects.runAgentStep(agentStep(), {}, cronMeta());
    assert.deepEqual(h.seen.ran, ['belegbert']);
  });

  it('a run without a label record runs as before: no scope, no check, no labels', async () => {
    const h = harness({ mode: 'enforce' });
    const exec = await h.effects.runAgentStep(agentStep(), {}, cronMeta());
    assert.deepEqual(h.seen.scopeLabels, [undefined]);
    assert.equal('addedLabels' in exec, false);
    assert.deepEqual(h.audits, []);
  });
});

describe('agent step with say — the people egress (ADR 0438 §5)', () => {
  it('posts the answer when the run may reach the conversation', async () => {
    const h = harness({ handBack: { labels: [] } });
    const labels = roomOf('conv-1', readersOf([ANNA, BEN]));
    const exec = await h.effects.runAgentStep(sayStep(), { conversationId: 'conv-1' }, cronMeta(labels));
    assert.deepEqual(h.posts, [{ text: ANSWER, conversationId: 'conv-1' }]);
    assert.equal((exec.result as JsonObject).said, true);
    assert.equal(exec.stepError, undefined);
  });

  it('unattended run: a refused say posts nothing and records discretion_refused on the step', async () => {
    const h = harness({ handBack: { labels: [] }, readers: readersOf([ANNA, BEN]) });
    // The run read in a room only Anna is in; the destination also has Ben.
    const labels = roomOf('conv-1', readersOf([ANNA]));
    const exec = await h.effects.runAgentStep(sayStep(), { conversationId: 'conv-2' }, cronMeta(labels));
    assert.deepEqual(h.posts, [], 'nothing reaches the chat: nobody asked');
    const result = exec.result as JsonObject;
    assert.equal(result.said, false);
    assert.equal(result.sayError, 'discretion');
    assert.equal(exec.stepError?.code, 'discretion_refused');
    assert.equal(exec.stepError?.detail?.egress, 'people');
    assert.deepEqual(exec.stepError?.detail?.violations, ['context:teams:conv-1:readers_not_covered']);
    assert.ok(!JSON.stringify(exec.stepError).includes('Musterfrau'), 'the record holds no content');
    const refusal = h.audits.find((a) => a.egress === 'people' && !a.allowed);
    assert.equal(refusal?.target, 'teams:conv-2');
  });

  it('labels added by the step itself count at its say (the grown set is checked)', async () => {
    const h = harness({ handBack: CLASSIFIED, readers: readersOf([ANNA]) });
    const exec = await h.effects.runAgentStep(sayStep(), { conversationId: 'conv-1' }, cronMeta({ labels: [] }));
    assert.deepEqual(h.posts, []);
    assert.equal(exec.stepError?.code, 'discretion_refused');
  });

  it('readers that cannot be enumerated refuse (fail closed)', async () => {
    const h = harness({ handBack: { labels: [] } });
    const effects = new RealStepEffects({
      getRegistry: () => registry(h.seen, { labels: [] }),
      workflowStepTurns,
      say: { say: async () => { h.posts.push({ text: 'x', conversationId: 'x' }); return { said: true as const }; }, startTyping: () => () => undefined } as never,
      // No discretion, no conversationLabelReaders wired.
    });
    const exec = await effects.runAgentStep(sayStep(), { conversationId: 'conv-2' }, cronMeta(roomOf('conv-1', readersOf([ANNA]))));
    assert.deepEqual(h.posts, []);
    assert.equal(exec.stepError?.code, 'discretion_refused');
  });

  it('a reader lookup that throws refuses with check_failed', async () => {
    const h = harness({ handBack: { labels: [] } });
    const effects = new RealStepEffects({
      getRegistry: () => registry(h.seen, { labels: [] }),
      workflowStepTurns,
      conversationLabelReaders: async () => { throw new Error('roster down'); },
      say: { say: async () => { h.posts.push({ text: 'x', conversationId: 'x' }); return { said: true as const }; }, startTyping: () => () => undefined } as never,
    });
    const exec = await effects.runAgentStep(sayStep(), { conversationId: 'conv-2' }, cronMeta(roomOf('conv-1', readersOf([ANNA]))));
    assert.deepEqual(h.posts, []);
    assert.deepEqual(exec.stepError?.detail?.violations, ['check_failed']);
  });

  it("channel-triggered run: the withheld line goes out instead of the answer, and the step still records the refusal", async () => {
    const h = harness({ handBack: { labels: [] }, readers: readersOf([ANNA]) });
    const context: JsonObject = { botId: BOT_KEY, conversationId: 'conv-1' };
    // The conversation's own context passes; the classification does not.
    const labels: LabelSet = { labels: [...roomOf('conv-1', readersOf([ANNA])).labels, ...CLASSIFIED.labels] };
    const exec = await h.effects.runAgentStep(sayStep(), context, channelMeta(labels));
    assert.deepEqual(h.posts, [{ text: answerWithheldText(undefined), conversationId: 'conv-1' }]);
    assert.ok(!h.posts[0]!.text.includes('Musterfrau'));
    const result = exec.result as JsonObject;
    assert.equal(result.said, false);
    assert.equal(result.sayError, 'discretion');
    assert.equal(exec.stepError?.code, 'discretion_refused');
    assert.deepEqual(exec.stepError?.detail?.violations, ['classification:salary:readers_lack_field_right']);
  });

  it('a legacy run (no label record) posts as before', async () => {
    const h = harness({ readers: readersOf([ANNA, BEN]) });
    const exec = await h.effects.runAgentStep(sayStep(), { conversationId: 'conv-2' }, cronMeta());
    assert.deepEqual(h.posts, [{ text: ANSWER, conversationId: 'conv-2' }]);
    assert.equal(exec.stepError, undefined);
  });
});

describe('action step — the integration egress (ADR 0438 §3)', () => {
  const crmWrite: Step = { id: 'push', kind: 'action', actionId: 'crm_update' } as Step;

  it('refuses a write of a restricted source into an undeclared system before the tool runs', async () => {
    const h = harness({ declaringPlugin: 'crm', effects: { 'crm/crm_update': 'write' } });
    await assert.rejects(h.effects.runActionStep(crmWrite, {}, cronMeta(SOURCE_HR)), (err: unknown) => {
      assert.ok(err instanceof RunDiscretionRefusedError);
      assert.equal(err.egress, 'integration');
      assert.equal(err.target, 'crm');
      return true;
    });
    assert.deepEqual(h.invoked, []);
    assert.equal(h.audits[0]?.egress, 'integration');
    assert.equal(h.audits[0]?.runId, 'run-1');
    assert.equal(h.audits[0]?.stepId, 'push');
  });

  it('does not check a read, and labels its result with the declaring system', async () => {
    const h = harness({ declaringPlugin: 'crm', effects: { 'crm/crm_update': 'read' } });
    const exec = await h.effects.runActionStep(crmWrite, {}, cronMeta(SOURCE_HR));
    assert.deepEqual(h.invoked, ['crm_update']);
    assert.deepEqual(exec.addedLabels, { labels: [{ kind: 'source', system: 'crm', restricted: false }] });
  });

  it('treats an MCP tool as an undeclared effect of mcp:<serverId>', async () => {
    const h = harness({});
    const step: Step = { id: 'mcp', kind: 'action', actionId: 'mcp:srv-9:attach_receipt' } as Step;
    await assert.rejects(h.effects.runActionStep(step, {}, cronMeta(SOURCE_HR)), (err: unknown) => {
      assert.ok(err instanceof RunDiscretionRefusedError);
      assert.equal(err.target, 'mcp:srv-9');
      return true;
    });
    const ok = await h.effects.runActionStep(step, {}, cronMeta({ labels: [] }));
    assert.deepEqual(ok.addedLabels, { labels: [{ kind: 'source', system: 'mcp:srv-9', restricted: false }] });
  });

  it('webhook.post: checked like a write nobody declared, and adds no label to the run', async () => {
    const h = harness({});
    const step: Step = { id: 'hook', kind: 'action', actionId: 'webhook.post', input: { url: 'https://hooks.example.test/x' } } as Step;
    // A room only Anna is in may not go out to an undeclared target.
    await assert.rejects(h.effects.runActionStep(step, {}, cronMeta(roomOf('conv-1', readersOf([ANNA])))), RunDiscretionRefusedError);
    assert.deepEqual(h.invoked, []);
    // An unrestricted source may; the result brings nothing back into the set.
    const exec = await h.effects.runActionStep(step, {}, cronMeta(SOURCE_ODOO));
    assert.deepEqual(h.invoked, ['webhook.post']);
    assert.equal('addedLabels' in exec, false);
  });

  it('a legacy run is neither checked nor labelled', async () => {
    const h = harness({ declaringPlugin: 'crm', effects: { 'crm/crm_update': 'write' } });
    const exec = await h.effects.runActionStep(crmWrite, {}, cronMeta());
    assert.deepEqual(h.invoked, ['crm_update']);
    assert.equal('addedLabels' in exec, false);
    assert.deepEqual(h.audits, []);
  });
});

describe('actionEgressTarget / isChannelTriggered', () => {
  const effectOf = () => 'write' as const;
  it('maps webhook.post, MCP and plugin tools to their system and effect', () => {
    assert.deepEqual(actionEgressTarget('webhook.post', 'anything', effectOf), { system: 'webhook.post', effect: 'write', declared: false });
    assert.deepEqual(actionEgressTarget('mcp:srv-1:x', undefined, effectOf), { system: 'mcp:srv-1', effect: 'unknown', declared: true });
    assert.deepEqual(actionEgressTarget('crm_update', 'crm', effectOf), { system: 'crm', effect: 'write', declared: true });
    // Without a declaring plugin the tool id stands in and the effect is unknown.
    assert.deepEqual(actionEgressTarget('crm_update', undefined, effectOf), { system: 'crm_update', effect: 'unknown', declared: true });
  });

  it('knows a run a person started by a channel message', () => {
    assert.equal(isChannelTriggered({ triggerKind: 'event', triggerEventId: 'teams.message.posted' }), true);
    assert.equal(isChannelTriggered({ triggerKind: 'webhook', triggerEventId: 'teams.message.posted' }), true);
    assert.equal(isChannelTriggered({ triggerKind: 'event', triggerEventId: 'invoice.created' }), false);
    assert.equal(isChannelTriggered({ triggerKind: 'cron' }), false);
  });
});

describe('preview — no agent egress check and no audit (ADR 0438 §3)', () => {
  it('runs the agent of a preview step with labels the rule would refuse, recording nothing', async () => {
    const h = harness({ mode: 'enforce', handBack: CLASSIFIED });
    const exec = await h.effects.runAgentStep(agentStep(), {}, { runId: 'preview:wf', preview: true, runLabels: SOURCE_HR });
    assert.deepEqual(h.seen.ran, ['belegbert']);
    assert.deepEqual(h.audits, []);
    // The preview still keeps its set in memory: the turn's labels come back.
    assert.equal(exec.addedLabels, CLASSIFIED);
  });
});
