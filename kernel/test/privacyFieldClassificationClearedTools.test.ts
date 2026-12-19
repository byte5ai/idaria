/**
 * The tools the field classification clears, for results that bypass the
 * Privacy Shield: only a tool whose every known field passes unmasked, and
 * only by a list that was loaded.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { clearedToolsOf, createClearedTools } from '../src/privacy/fieldClassification/clearedTools.js';
import type { FieldStatus } from '../src/privacy/fieldClassification/engine.js';
import type { FieldCandidate } from '../src/privacy/fieldClassification/store.js';

const field = (toolName: string, status: FieldStatus): FieldCandidate => ({ toolName, status }) as FieldCandidate;

describe('which tools the field classification clears', () => {
  it('a tool with every field confirmed or auto-approved is cleared', () => {
    const cleared = clearedToolsOf([
      field('list_products', 'confirmed'),
      field('list_products', 'auto_approved'),
      field('crm_search', 'confirmed'),
      field('crm_search', 'personal'),
    ]);
    assert.deepEqual([...cleared], ['list_products']);
  });

  it('one field in any other status keeps the tool uncleared, in either order', () => {
    const open: FieldStatus[] = ['suggested', 'needs_clarification', 'personal', 'confirmed_conflict', 'rejected', 'kept_masked', 'auto_revoked'];
    for (const status of open) {
      assert.equal(clearedToolsOf([field('t', 'confirmed'), field('t', status)]).size, 0, status);
      assert.equal(clearedToolsOf([field('t', status), field('t', 'confirmed')]).size, 0, status);
    }
    assert.equal(clearedToolsOf([]).size, 0);
  });
});

describe('the cleared-tools lookup', () => {
  it('clears nothing before the first load, and answers from the loaded list after it', async () => {
    const tools = createClearedTools({ store: { list: async () => [field('list_products', 'confirmed')] } });
    assert.equal(tools.isCleared('list_products'), false, 'not loaded yet');
    await tools.refresh();
    assert.equal(tools.isCleared('list_products'), true);
    assert.equal(tools.isCleared('unknown_tool'), false);
  });

  it('reloads after the TTL, so a field taken back unclears its tool', async () => {
    let at = 0;
    let status: FieldStatus = 'confirmed';
    let loads = 0;
    const tools = createClearedTools({
      store: {
        list: async () => {
          loads += 1;
          return [field('list_products', status)];
        },
      },
      now: () => at,
      ttlMs: 1000,
    });
    await tools.refresh();
    assert.equal(tools.isCleared('list_products'), true);
    assert.equal(loads, 1, 'a fresh list is not reloaded');
    status = 'kept_masked';
    at = 1000;
    tools.isCleared('list_products');
    await tools.refresh();
    assert.equal(tools.isCleared('list_products'), false);
    assert.equal(loads, 2);
  });

  it('a failed load clears nothing and is logged', async () => {
    const logs: string[] = [];
    let fail = false;
    const tools = createClearedTools({
      store: {
        list: async () => {
          if (fail) throw new Error('db down');
          return [field('list_products', 'confirmed')];
        },
      },
      now: () => 0,
      log: (m) => logs.push(m),
    });
    await tools.refresh();
    assert.equal(tools.isCleared('list_products'), true);
    fail = true;
    await tools.refresh();
    assert.equal(tools.isCleared('list_products'), false);
    assert.deepEqual(logs, ['[field-classification] cleared tools not loaded: db down']);
  });
});
