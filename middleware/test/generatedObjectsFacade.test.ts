/**
 * ADR-0408 (#2707) — a plugin's `generatedObjects@1` is the contract's two
 * members, bound to the plugin's own producer id. The kernel keeps the
 * registry (`count`, `release`, `rows`, `recordFor`).
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { perCallerService, type GeneratedObjectsService } from '@idaria/plugin-api';

import {
  createGeneratedObjectsRegistry,
  generatedObjectsFacade,
  InMemoryGeneratedObjectStore,
  type GeneratedObjectsRegistry,
} from '../src/services/generatedObjects.js';
import { KERNEL_SERVICE_CALLER, ServiceRegistry } from '../src/platform/serviceRegistry.js';

function setup(): { registry: GeneratedObjectsRegistry; services: ServiceRegistry; logs: string[] } {
  const store = new InMemoryGeneratedObjectStore();
  const registry = createGeneratedObjectsRegistry({
    store: () => store,
    currentTurn: () => ({ ownerIdariaUserId: 'u1', scope: 's1' }),
  });
  const logs: string[] = [];
  const services = new ServiceRegistry();
  services.provide(
    'generatedObjects',
    perCallerService((caller) =>
      caller.pluginId === KERNEL_SERVICE_CALLER.pluginId
        ? registry
        : generatedObjectsFacade(registry, caller.pluginId, (m) => logs.push(m)),
    ),
  );
  return { registry, services, logs };
}

const plugin = { agentId: '@test/office', pluginId: '@test/office' };

describe('#2707: generatedObjects@1 reaches a plugin as its contract', () => {
  it('has exactly record and registerDeleter, and is frozen', () => {
    const { services } = setup();
    const facade = services.get<GeneratedObjectsService>('generatedObjects', plugin)!;
    assert.deepEqual(Object.keys(facade).sort(), ['record', 'registerDeleter']);
    assert.equal(Object.isFrozen(facade), true);
    for (const member of ['count', 'release', 'rows', 'recordFor']) {
      assert.equal((facade as unknown as Record<string, unknown>)[member], undefined, member);
    }
  });

  it('the kernel keeps the registry', () => {
    const { registry, services } = setup();
    assert.equal(services.get('generatedObjects'), registry);
  });

  it('records and deletes the plugin\'s own objects', async () => {
    const { registry, services } = setup();
    const facade = services.get<GeneratedObjectsService>('generatedObjects', plugin)!;
    const deleted: string[] = [];
    facade.registerDeleter('@test/office', async (key) => {
      deleted.push(key);
    });
    await facade.record('@test/office', 'k1');
    assert.deepEqual(
      (await registry.rows({ all: true })).map((r) => [r.producer, r.storageKey]),
      [['@test/office', 'k1']],
    );
    await registry.release({ all: true });
    assert.deepEqual(deleted, ['k1']);
  });

  it('refuses another producer\'s id', async () => {
    const { registry, services, logs } = setup();
    const facade = services.get<GeneratedObjectsService>('generatedObjects', plugin)!;
    await facade.record('@idaria/diagrams', 'k2');
    assert.deepEqual(await registry.rows({ all: true }), []);
    assert.equal(logs.length, 1);
    assert.throws(() => facade.registerDeleter('@idaria/diagrams', async () => {}), /only for its own objects/);
    // The other producer can still register its own deleter.
    const other = services.get<GeneratedObjectsService>('generatedObjects', {
      agentId: '@idaria/diagrams',
      pluginId: '@idaria/diagrams',
    })!;
    const dispose = other.registerDeleter('@idaria/diagrams', async () => {});
    dispose();
  });
});
