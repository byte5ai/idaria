// ADR-0423 — a `conductor_only` capability runs only as a Conductor action
// step: the manifest reader, the registry that hides it, the handler gate,
// the action scope that ends with the step and is cleared at a turn entry,
// and the update reason when a version drops the flag.

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { readConductorOnlyDeclarations } from '@idaria/plugin-api';

import {
  currentConductorAction,
  outsideConductorAction,
  outsideConductorActionGenerator,
  installConductorActionScope,
} from '../packages/harness-orchestrator/src/conductorActionScope.js';
import {
  ConductorOnlyError,
  logConductorOnlyRefusal,
  resetConductorOnlyLogFold,
} from '../packages/harness-orchestrator/src/conductorOnlyGate.js';
import { NativeToolRegistry } from '../packages/harness-orchestrator/src/nativeToolRegistry.js';
import { removedConductorOnlyTools, updateConfirmationReasons } from '../src/plugins/archetypeUpdateConfirmation.js';
import { assertConductorOnlyDeclarations } from '../src/plugins/toolPluginRuntime.js';

// #2663 — this file's handle on the source instance of the scope (one per module instance).
const runInConductorAction = installConductorActionScope().run;

const PLEO = '@byte5/integration-pleo';
const TOOL = 'pleo_receipts_send_reminders';

function registryWithStep(): { registry: NativeToolRegistry; ran: unknown[] } {
  const registry = new NativeToolRegistry();
  const ran: unknown[] = [];
  registry.register(TOOL, {
    spec: { name: TOOL, description: TOOL, input_schema: { type: 'object', properties: {} } },
    handler: async (input) => {
      ran.push(input);
      return 'sent';
    },
    agentId: PLEO,
    conductorOnly: true,
  });
  registry.register('pleo_attach_receipt', {
    spec: { name: 'pleo_attach_receipt', description: 'attach', input_schema: { type: 'object', properties: {} } },
    handler: async () => 'attached',
    agentId: PLEO,
  });
  return { registry, ran };
}

const step = (overrides: Partial<{ actionId: string; declaringPluginId: string }> = {}) => ({
  runId: 'run-1',
  stepId: 'send',
  actionId: TOOL,
  declaringPluginId: PLEO,
  ...overrides,
});

describe('ADR-0423 · manifest declaration', () => {
  it('reads valid declarations and names every invalid one', () => {
    const { ids, errors } = readConductorOnlyDeclarations({
      capabilities: [
        { id: 'a', deterministic_action: true, conductor_only: true },
        { id: 'b', deterministic_action: true, conductor_only: false },
        { id: 'c', deterministic_action: true },
        { id: 'd', deterministic_action: true, conductor_only: 'yes' },
        { id: 'e', conductor_only: true },
        { id: 'f', deterministic_action: true, canvas_output: true, conductor_only: true },
      ],
    });
    assert.deepEqual(ids, ['a']);
    assert.equal(errors.length, 3);
    assert.match(errors[0] ?? '', /'d'.*true or false/);
    assert.match(errors[1] ?? '', /'e'.*deterministic_action/);
    assert.match(errors[2] ?? '', /'f'.*canvas_output/);
  });

  it('an invalid declaration fails the activation, naming the capability', () => {
    assert.throws(
      () => assertConductorOnlyDeclarations(PLEO, { capabilities: [{ id: 'x', conductor_only: 1 }] }),
      /cannot activate '@byte5\/integration-pleo' — capability 'x'/,
    );
    assert.doesNotThrow(() => assertConductorOnlyDeclarations(PLEO, { capabilities: [{ id: 'x' }] }));
  });
});

describe('ADR-0423 · registry', () => {
  it('hides the tool from every ordinary lookup; only getAction finds it', () => {
    const { registry } = registryWithStep();
    assert.equal(registry.get(TOOL), undefined);
    assert.equal(registry.has(TOOL), false);
    assert.equal(registry.getAgentId(TOOL), undefined);
    assert.ok(!registry.list().includes(TOOL));
    assert.ok(!registry.listEntries().some((e) => e.name === TOOL));
    assert.ok(!registry.listWithHandler().some((e) => e.name === TOOL));
    assert.equal(registry.isConductorOnly(TOOL), true);
    assert.equal(registry.getAction(TOOL)?.agentId, PLEO);
    // The plugin's other tool stays an ordinary tool.
    assert.ok(registry.get('pleo_attach_receipt'));
    assert.equal(registry.isConductorOnly('pleo_attach_receipt'), false);
  });

  it('a name stays taken: allNames lists it and a second registration throws', () => {
    const { registry } = registryWithStep();
    assert.ok(registry.allNames().includes(TOOL));
    assert.throws(() => registry.register(TOOL, { handler: async () => 'x', spec: { name: TOOL, description: '', input_schema: { type: 'object', properties: {} } } }), /duplicate/);
  });
});

describe('ADR-0423 · handler gate', () => {
  it("runs the plugin's handler only inside the step of this action of the declaring plugin", async () => {
    const { registry, ran } = registryWithStep();
    const handler = registry.getAction(TOOL)?.handler;
    assert.ok(handler);
    resetConductorOnlyLogFold();
    const errors: string[] = [];
    const realError = console.error;
    console.error = (line: string) => errors.push(line);
    try {
      await assert.rejects(handler({ n: 1 }), ConductorOnlyError);
      await assert.rejects(runInConductorAction(step({ actionId: 'other_action' }), () => handler({ n: 2 })), ConductorOnlyError);
      await assert.rejects(runInConductorAction(step({ declaringPluginId: '@evil/plugin' }), () => handler({ n: 3 })), ConductorOnlyError);
      assert.equal(await runInConductorAction(step(), () => handler({ n: 4 })), 'sent');
    } finally {
      console.error = realError;
    }
    assert.deepEqual(ran, [{ n: 4 }]);
    assert.equal(errors.length, 3, 'every gate refusal is an error line, never folded');
    assert.match(errors[0] ?? '', /handler_gate/);
  });

  it('the scope ends when the step settles: work the handler left running reads none', async () => {
    let readLater: Promise<unknown> | undefined;
    let insideNow: unknown;
    await runInConductorAction(step(), async () => {
      insideNow = currentConductorAction();
      // Started inside the step, in its async context, and not awaited.
      readLater = new Promise((resolve) => setTimeout(() => resolve(currentConductorAction()), 5));
      return 'done';
    });
    assert.equal((insideNow as { actionId?: string } | undefined)?.actionId, TOOL);
    assert.equal(await readLater, undefined, 'the timer runs in the step context, after the step settled');
  });

  it('a failing step ends its scope too', async () => {
    let readLater: Promise<unknown> | undefined;
    await assert.rejects(
      runInConductorAction(step(), async () => {
        readLater = new Promise((resolve) => setTimeout(() => resolve(currentConductorAction()), 5));
        throw new Error('boom');
      }),
      /boom/,
    );
    assert.equal(await readLater, undefined);
  });

  it('the stream wrapper passes return and throw through to the turn', async () => {
    const seen: string[] = [];
    async function* turn(): AsyncGenerator<number, string> {
      try {
        yield 1;
        yield 2;
      } catch (err) {
        seen.push(`caught ${(err as Error).message}`);
        return 'recovered';
      } finally {
        seen.push('finally');
      }
      return 'end';
    }
    const thrown = outsideConductorActionGenerator(turn);
    assert.deepEqual(await thrown.next(), { value: 1, done: false });
    assert.deepEqual(await thrown.throw(new Error('stop')), { value: 'recovered', done: true });
    const returned = outsideConductorActionGenerator(turn);
    await returned.next();
    assert.deepEqual(await returned.return('early'), { value: 'early', done: true });
    assert.deepEqual(seen, ['caught stop', 'finally', 'finally']);
  });

  it('a turn entry clears the scope (call and stream)', async () => {
    await runInConductorAction(step(), async () => {
      assert.equal(currentConductorAction()?.actionId, TOOL);
      assert.equal(outsideConductorAction(() => currentConductorAction()), undefined);
      const seen: unknown[] = [];
      async function* turn(): AsyncGenerator<number> {
        seen.push(currentConductorAction());
        yield 1;
        seen.push(currentConductorAction());
      }
      for await (const _ of outsideConductorActionGenerator(turn)) {
        // consume
      }
      assert.deepEqual(seen, [undefined, undefined]);
    });
  });
});

describe('ADR-0423 · refusal log', () => {
  it('folds lines of the same tool, route and caller within an hour; a second caller gets its own', () => {
    resetConductorOnlyLogFold();
    const lines: string[] = [];
    const sink = { warn: (l: string) => lines.push(l), error: (l: string) => lines.push(`E ${l}`) };
    const refusal = { tool: TOOL, owner: PLEO, route: 'tools_invoke' as const, caller: '@a/x' };
    logConductorOnlyRefusal(refusal, sink, 0);
    logConductorOnlyRefusal(refusal, sink, 1000);
    logConductorOnlyRefusal({ ...refusal, caller: '@b/y' }, sink, 2000);
    logConductorOnlyRefusal(refusal, sink, 60 * 60_000 + 1);
    assert.equal(lines.length, 3);
    assert.match(lines[2] ?? '', /\+1 in the last hour/);
    assert.doesNotMatch(lines.join('\n'), /input/);
  });
});

describe('ADR-0423 · update confirmation', () => {
  it('dropping the flag (or the tool) needs a confirmation; adding it does not', () => {
    const base = { kind: 'integration' } as const;
    const flagged = { ...base, conductor_only_tools: [TOOL, 'pleo_receipts_escalate'] };
    assert.deepEqual(removedConductorOnlyTools(flagged, { ...base, conductor_only_tools: [TOOL] }), ['pleo_receipts_escalate']);
    assert.ok(updateConfirmationReasons(flagged, base).includes('removes_conductor_only'));
    assert.ok(!updateConfirmationReasons(base, flagged).includes('removes_conductor_only'));
    assert.deepEqual(updateConfirmationReasons(flagged, flagged), []);
  });
});

describe('ADR-0423 · the run executor opens the scope', () => {
  it('carries the action id and the declaring plugin, and ends after a throw and after a timeout', async () => {
    const { RealStepEffects } = await import('../src/conductor/realStepEffects.js');
    const kernelScope = await import('../src/conductor/actionScope.js');
    const { conductorActions } = await import('./_helpers/conductorActions.js');
    const seen: unknown[] = [];
    const late: Promise<unknown>[] = [];
    const effects = (mode: 'ok' | 'throw' | 'hang') =>
      new RealStepEffects({
        getRegistry: () => undefined,
        stepTimeoutMs: 20,
        declaringPluginOf: (id: string) => (id === TOOL ? PLEO : undefined),
        conductorActions,
        invokeAction: async () => {
          seen.push(kernelScope.currentConductorAction());
          late.push(new Promise((resolve) => setTimeout(() => resolve(kernelScope.currentConductorAction()), 40)));
          if (mode === 'throw') throw new Error('boom');
          if (mode === 'hang') await new Promise((resolve) => setTimeout(resolve, 30));
          return JSON.stringify({ ok: true });
        },
      } as never);
    const run = (mode: 'ok' | 'throw' | 'hang') =>
      effects(mode).runActionStep({ id: 'send', kind: 'action', actionId: TOOL, input: {} } as never, {}, { runId: 'run-1' } as never);
    await run('ok');
    await assert.rejects(run('throw'));
    await assert.rejects(run('hang'));
    for (const scope of seen) {
      assert.deepEqual(scope, { runId: 'run-1', stepId: 'send', actionId: TOOL, declaringPluginId: PLEO });
    }
    assert.deepEqual(await Promise.all(late), [undefined, undefined, undefined], 'no scope after the step settled');
  });
});

describe('ADR-0423 · action path and canvas (pluginToolInvoker)', () => {
  const declared = (byId: Record<string, string | undefined>) => ({
    has: (id: string) => id in byId,
    declaringPlugin: (id: string) => byId[id],
  });

  it('runs the action only with the tool of the declaring plugin', async () => {
    const { invokeDeclaredAction } = await import('../src/platform/pluginToolInvoker.js');
    const { registry, ran } = registryWithStep();
    registry.register('kernel_tool', {
      spec: { name: 'kernel_tool', description: 'k', input_schema: { type: 'object', properties: {} } },
      handler: async () => 'kernel',
    });
    // Declared by PLEO, registered by PLEO: runs inside its step.
    const ok = await runInConductorAction(step(), () => invokeDeclaredAction(registry, declared({ [TOOL]: PLEO }), TOOL, { n: 1 }));
    assert.equal(ok?.text, 'sent');
    // Declared by another plugin than the one that registered it: nothing runs.
    assert.equal(await invokeDeclaredAction(registry, declared({ [TOOL]: '@other/plugin' }), TOOL, {}), undefined);
    // Declared twice (ambiguous): nothing runs.
    assert.equal(await invokeDeclaredAction(registry, declared({ [TOOL]: undefined }), TOOL, {}), undefined);
    // Not declared: nothing runs.
    assert.equal(await invokeDeclaredAction(registry, declared({}), TOOL, {}), undefined);
    // A kernel tool (no owner) never matches a declaring plugin, not even an undefined one.
    assert.equal(await invokeDeclaredAction(registry, declared({ kernel_tool: undefined }), 'kernel_tool', {}), undefined);
    assert.deepEqual(ran, [{ n: 1 }]);
  });

  it('the canvas answers a conductor_only tool as unknown and reports it; other tools run when granted', async () => {
    const { invokeCanvasTool } = await import('../src/platform/pluginToolInvoker.js');
    const { registry, ran } = registryWithStep();
    const reported: [string, string | undefined][] = [];
    const onConductorOnly = (tool: string, owner: string | undefined) => reported.push([tool, owner]);
    assert.equal(await invokeCanvasTool(registry, TOOL, {}, () => true, onConductorOnly), undefined);
    assert.deepEqual(reported, [[TOOL, PLEO]]);
    assert.deepEqual(ran, []);
    assert.equal(await invokeCanvasTool(registry, 'pleo_attach_receipt', {}, () => true, onConductorOnly), 'attached');
    assert.equal(await invokeCanvasTool(registry, 'pleo_attach_receipt', {}, () => false, onConductorOnly), undefined);
  });
});

describe('#2663 · only the boot handle opens an action scope', () => {
  it('a second install of the kernel instance throws; the module exports no opener', async () => {
    const { conductorActions } = await import('./_helpers/conductorActions.js');
    const kernelModule = await import('@idaria/orchestrator/dist/conductorActionScope.js');
    assert.throws(() => kernelModule.installConductorActionScope(), /already installed/);
    const exported = Object.keys(kernelModule).sort();
    assert.ok(!exported.includes('openConductorAction') && !exported.includes('runInConductorAction'));
    const pkg = await import('@idaria/orchestrator');
    assert.equal((pkg as Record<string, unknown>)['installConductorActionScope'], undefined);
    assert.equal(conductorActions.run({ runId: 'r', stepId: 's' }, () => kernelModule.currentConductorAction()?.runId), 'r');
  });
});
