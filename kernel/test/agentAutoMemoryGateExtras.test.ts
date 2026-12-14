import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { agentAutoMemoryGate } from '@idaria/orchestrator-extras/dist/agentAutoMemory.js';

// #2610 / ADR-0428 — the extras ask the kernel's `ConfigStore.readAutoMemory`
// (they read `agents` nowhere themselves) and fail closed.
describe('#2610 · agentAutoMemoryGate (agent-runtime-extras)', () => {
  const storeAnswering = (answer: boolean | undefined | unknown | Error) => ({
    readAutoMemory: (slug: string) => {
      assert.equal(slug, 'hr');
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer as boolean | undefined);
    },
  });

  it('true only for an explicit true', async () => {
    assert.equal(await agentAutoMemoryGate(() => storeAnswering(true), () => {})('hr'), true);
  });

  for (const [label, resolve] of [
    ['off', () => storeAnswering(false)],
    ['no live row', () => storeAnswering(undefined)],
    ['non-boolean', () => storeAnswering('t')],
    ['read fails', () => storeAnswering(new Error('connection refused'))],
    ['no config store', () => undefined],
    ['store without the reader', () => ({})],
    [
      'resolving the store throws',
      () => {
        throw new Error('service not declared');
      },
    ],
  ] as const) {
    it(`${label} → off`, async () => {
      const logs: string[] = [];
      const allowed = await agentAutoMemoryGate(resolve, (m) => logs.push(m))('hr');
      assert.equal(allowed, false);
      assert.equal(logs.length, label === 'off' ? 0 : 1, 'an unreadable switch is logged, an explicit off is not');
    });
  }

  it('calls the reader on the store, so a class method reading `this` works', async () => {
    class Store {
      private readonly answer = true;
      readAutoMemory(slug: string): Promise<boolean | undefined> {
        assert.equal(slug, 'hr');
        return Promise.resolve(this.answer);
      }
    }
    const store = new Store();
    assert.equal(await agentAutoMemoryGate(() => store, () => assert.fail('no log for a readable on'))('hr'), true);
  });

  it('resolves the store at every read, so a store that appears later counts', async () => {
    let store: ReturnType<typeof storeAnswering> | undefined;
    const allowed = agentAutoMemoryGate(() => store, () => {});
    assert.equal(await allowed('hr'), false);
    store = storeAnswering(true);
    assert.equal(await allowed('hr'), true);
  });

  it('an empty slug is off without a read', async () => {
    const resolve = () => assert.fail('no read for an empty slug');
    assert.equal(await agentAutoMemoryGate(resolve, () => {})(''), false);
  });
});
