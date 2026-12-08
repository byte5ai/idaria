/**
 * #2579 — the kernel copy of `query_graph` (`@idaria/verifier`) answers in the
 * shape of integration-odoo 0.9.0: flat rows, person models under `people`,
 * and `piiFields` per column. The Privacy Shield applies a declaration to the
 * columns of the one record array only, so a declared person column must come
 * out masked even where an operator entry would clear it, while journal,
 * account and department names stay readable.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { GraphNode, KnowledgeGraph } from '@idaria/plugin-api';
import {
  nonPersonalFieldRule,
  parseNonPersonalFields,
} from '@idaria/plugin-privacy-guard/dist/nonPersonalFields.js';
import { buildDigest } from '@idaria/plugin-privacy-guard/dist/v4/digest.js';
import { createDatasetStore } from '@idaria/plugin-privacy-guard/dist/v4/datasetStore.js';
import { createShapeClassifier } from '@idaria/plugin-privacy-guard/dist/v4/shapeClassifier.js';

import { createGraphLookupTool } from '../packages/harness-verifier/src/graphLookupTool.js';

const NODES: Record<string, Array<Record<string, unknown>>> = {
  'hr.employee': [
    { system: 'odoo', model: 'hr.employee', id: 7, displayName: 'Lena Hofmann', workEmail: 'lena.hofmann@example.com', workPhone: '+49 30 1234567', jobTitle: 'Controller' },
    { system: 'odoo', model: 'hr.employee', id: 9, displayName: 'Jonas Weber', workEmail: 'jonas.weber@example.com', jobTitle: 'Buyer' },
  ],
  'res.partner': [
    { system: 'odoo', model: 'res.partner', id: 42, displayName: 'Mara Klein', email: 'mara@example.org', vat: 'DE123456789' },
  ],
  'hr.department': [
    { system: 'odoo', model: 'hr.department', id: 3, displayName: 'Finance', managerName: 'Lena Hofmann' },
  ],
  'account.journal': [{ system: 'odoo', model: 'account.journal', id: 1, displayName: 'Bank', code: 'BNK1' }],
};

const graph = {
  async findEntities(opts: { model: string; limit?: number }): Promise<GraphNode[]> {
    return (NODES[opts.model] ?? []).map((props) => ({ props }) as unknown as GraphNode);
  },
} as unknown as KnowledgeGraph;

/** The tool answers with a JSON string (never the structured result variant). */
async function answer(tool: ReturnType<typeof createGraphLookupTool>, model: string): Promise<string> {
  const out = await tool.handle({ model });
  assert.equal(typeof out, 'string');
  return out as string;
}

async function lookup(scope: 'accounting' | 'hr' | 'crm', model: string): Promise<Record<string, unknown>> {
  const tool = createGraphLookupTool(scope, { graph });
  return JSON.parse(await answer(tool, model)) as Record<string, unknown>;
}

/** Every column an operator could clear, cleared — the declaration must still win. */
function storeClearing(columns: readonly string[]) {
  const config = columns.map((c) => `query_graph:${c}`).join('\n');
  const rule = nonPersonalFieldRule(parseNonPersonalFields(config).entries);
  const classify = createShapeClassifier(rule === undefined ? {} : { nonPersonal: rule });
  return createDatasetStore({ classify, buildDigest, turnId: 't-2579' });
}

describe('query_graph (kernel copy) — answer shape and declared PII (#2579)', () => {
  it('lists person models under people, with synced fields as flat columns', async () => {
    const answer = await lookup('hr', 'hr.employee');
    assert.equal(answer.entities, undefined);
    assert.deepEqual(answer.people, [
      { workEmail: 'lena.hofmann@example.com', workPhone: '+49 30 1234567', jobTitle: 'Controller', id: 7, displayName: 'Lena Hofmann' },
      { workEmail: 'jonas.weber@example.com', jobTitle: 'Buyer', id: 9, displayName: 'Jonas Weber' },
    ]);
    const departments = await lookup('hr', 'hr.department');
    assert.equal(departments.people, undefined);
    assert.deepEqual(departments.entities, [{ managerName: 'Lena Hofmann', id: 3, displayName: 'Finance' }]);
    assert.ok(!JSON.stringify(departments).includes('extras'));
  });

  it('the CRM scope has no graph lookup', async () => {
    const tool = createGraphLookupTool('crm', { graph });
    assert.match(await answer(tool, 'res.partner'), /model_not_allowed/);
  });

  it('masks every declared person column, even where an operator cleared it', async () => {
    const tool = createGraphLookupTool('hr', { graph });
    const store = storeClearing(['displayName', 'workEmail', 'workPhone', 'jobTitle']);
    const { datasetId, digest } = store.internToolResult('query_graph', await answer(tool, 'hr.employee'), undefined, tool.piiFields);
    const fields = new Map(store.get(datasetId)!.schema.fields.map((f) => [f.path, f.classification]));
    for (const column of ['displayName', 'workEmail', 'workPhone']) {
      assert.equal(fields.get(column), 'sensitive-masked', column);
    }
    assert.equal(fields.get('jobTitle'), 'safe-cleartext', 'an undeclared, cleared column stays clear');
    const wire = JSON.stringify(digest);
    for (const value of ['Lena Hofmann', 'Jonas Weber', 'lena.hofmann@example.com', '+49 30 1234567']) {
      assert.ok(!wire.includes(value), `${value} reached the digest`);
    }
  });

  it('masks a partner and its VAT id, and a department manager, but not the department or journal name', async () => {
    const tool = createGraphLookupTool('accounting', { graph });
    const store = storeClearing(['displayName', 'email', 'vat', 'managerName', 'code']);

    const partner = store.internToolResult('query_graph', await answer(tool, 'res.partner'), undefined, tool.piiFields);
    const partnerFields = new Map(store.get(partner.datasetId)!.schema.fields.map((f) => [f.path, f.classification]));
    for (const column of ['displayName', 'email', 'vat']) assert.equal(partnerFields.get(column), 'sensitive-masked', column);

    const dept = store.internToolResult('query_graph', await answer(tool, 'hr.department'), undefined, tool.piiFields);
    const deptFields = new Map(store.get(dept.datasetId)!.schema.fields.map((f) => [f.path, f.classification]));
    assert.equal(deptFields.get('managerName'), 'sensitive-masked');
    assert.equal(deptFields.get('displayName'), 'safe-cleartext', 'a department name is not a person');

    const journal = store.internToolResult('query_graph', await answer(tool, 'account.journal'), undefined, tool.piiFields);
    const journalFields = new Map(store.get(journal.datasetId)!.schema.fields.map((f) => [f.path, f.classification]));
    assert.equal(journalFields.get('displayName'), 'safe-cleartext', 'a journal name is not a person');
  });
});
