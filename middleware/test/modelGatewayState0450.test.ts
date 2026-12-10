/**
 * ADR 0450 — the model gateway's state is private to its module, a second copy
 * of the package decides nothing, and the kernel claims the gate slot at boot.
 */

import { strict as assert } from 'node:assert';
import { afterEach, describe, it } from 'node:test';

import { admitModelCall, MODEL_CALL_GATE_SLOT, ModelCallRefusedError } from '@idaria/llm-provider';
import {
  installModelCallGate,
  meterModelCalls,
  modelCallHaltFor,
  modelGatewayMode,
  onUncoveredModelCall,
  runInExecutionContext,
} from '@idaria/usage-telemetry';
import { claimModelCallGate } from '@idaria/usage-telemetry/dist/modelCallMeter.js';

import { resetModelGatewayForTests, setModelCallHalts, setModelGatewayMode } from './_helpers/modelGatewayHandles.js';

type Meter = typeof import('@idaria/usage-telemetry/dist/modelCallMeter.js');

const slots = globalThis as unknown as Record<symbol, unknown>;

/** A second instance of the module, as a bundled copy of the package would be. */
async function secondCopy(name: string): Promise<Meter> {
  const url = import.meta.resolve('@idaria/usage-telemetry/dist/modelCallMeter.js');
  return (await import(`${url}?copy=${name}`)) as Meter;
}

function refusedWith(code: ModelCallRefusedError['code']): (err: unknown) => boolean {
  return (err) => (err as Error).name === 'ModelCallRefusedError' && (err as ModelCallRefusedError).code === code;
}

afterEach(() => {
  delete slots[MODEL_CALL_GATE_SLOT];
  installModelCallGate();
  resetModelGatewayForTests();
});

describe('ADR 0450 rules 1 and 2 — the state is the module\'s', () => {
  it('no global key leads to the gateway state', () => {
    setModelGatewayMode('enforce');
    setModelCallHalts({ instance: 'incident' });
    for (const prefix of ['idaria', 'omadia']) {
      assert.equal(slots[Symbol.for(`${prefix}.llm.modelGatewayState`)], undefined);
    }
  });

  it('a second copy neither changes the kernel\'s mode and halts nor replaces its check', async () => {
    claimModelCallGate();
    const kernelCheck = slots[MODEL_CALL_GATE_SLOT];
    setModelGatewayMode('enforce');
    setModelCallHalts({ agents: new Map([['mira', 'runaway']]) });

    const copy = await secondCopy('state');
    copy.installModelGatewayMode()('observe');
    copy.installModelCallHalts()({});
    copy.installAmbientExecutionContext()(() => ({ kind: 'operator_job', ownerId: 'forged' }));
    copy.installModelCallGate();

    assert.equal(slots[MODEL_CALL_GATE_SLOT], kernelCheck);
    assert.equal(modelGatewayMode(), 'enforce');
    assert.equal(modelCallHaltFor('mira'), 'runaway');
    assert.equal(copy.modelCallHaltFor('mira'), undefined);
    assert.throws(() => admitModelCall('complete'), refusedWith('no_context'));
    await runInExecutionContext({ kind: 'agent_turn', ownerId: 'mira', agentSlug: 'mira' }, async () => {
      assert.throws(() => admitModelCall('complete'), refusedWith('kill_switch'));
    });
  });

  it('a map handed to the setter is copied: changing it later lifts no halt', () => {
    const agents = new Map([['mira', 'runaway']]);
    setModelCallHalts({ agents });
    agents.clear();
    assert.equal(modelCallHaltFor('mira'), 'runaway');
  });
});

describe('ADR 0450 rule 4 — the uncovered-call listener decides nothing', () => {
  it('a listener that throws neither refuses a call nor hides a refusal', async () => {
    onUncoveredModelCall(() => {
      // Has no string form: reporting the failure must not throw either.
      throw Object.create(null);
    });
    admitModelCall('complete');
    setModelGatewayMode('enforce');
    const { refused } = await meterModelCalls(async () => {
      assert.throws(() => admitModelCall('embed'), refusedWith('no_context'));
    });
    assert.equal(refused, 1);
  });

  it('a listener is handed the report only, not the state it could change', () => {
    setModelGatewayMode('enforce');
    setModelCallHalts({ agents: new Map([['mira', 'runaway']]) });
    const receivers: unknown[] = [];
    onUncoveredModelCall(function (this: unknown) {
      receivers.push(this);
    });
    assert.throws(() => admitModelCall('complete'), refusedWith('no_context'));
    assert.deepEqual(receivers, [undefined]);
  });
});

describe('ADR 0450 rule 5 — the kernel claims the gate slot', () => {
  it('fills an empty slot, and accepts its own check', () => {
    delete slots[MODEL_CALL_GATE_SLOT];
    claimModelCallGate();
    assert.equal(typeof slots[MODEL_CALL_GATE_SLOT], 'function');
    claimModelCallGate();
    setModelGatewayMode('enforce');
    assert.throws(() => admitModelCall('complete'), refusedWith('no_context'));
  });

  it('throws on a slot somebody else filled and leaves it as it is', async () => {
    const foreign = (): void => undefined;
    for (const value of [foreign, null, 'open']) {
      slots[MODEL_CALL_GATE_SLOT] = value;
      assert.throws(() => claimModelCallGate(), /not the kernel's/);
      assert.equal(slots[MODEL_CALL_GATE_SLOT], value);
    }
    delete slots[MODEL_CALL_GATE_SLOT];
    (await secondCopy('claim')).installModelCallGate();
    assert.throws(() => claimModelCallGate(), /not the kernel's/);
  });

  it('throws on an accessor that swallows the assignment', () => {
    delete slots[MODEL_CALL_GATE_SLOT];
    Object.defineProperty(globalThis, MODEL_CALL_GATE_SLOT, {
      configurable: true,
      get: () => undefined,
      set: () => undefined,
    });
    assert.throws(() => claimModelCallGate(), /not the kernel's/);
  });

  it('the lazy install never replaces a check', () => {
    const foreign = (): void => undefined;
    slots[MODEL_CALL_GATE_SLOT] = foreign;
    installModelCallGate();
    assert.equal(slots[MODEL_CALL_GATE_SLOT], foreign);
  });
});
