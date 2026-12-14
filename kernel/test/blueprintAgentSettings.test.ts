/**
 * #2066 — per-agent settings of a blueprint (spec 2043 §7): a moderator's
 * default methods and reminder policy.
 *
 *   1. THE MANIFEST DECLARES THE FIELDS (`blueprint.agent_settings`), read
 *      strictly: the moderator plugin's block (fixture copy) parses, an
 *      unknown type or a duplicate key rejects the manifest.
 *   2. VALUES ARE VALIDATED against the fields; `null` clears a field so the
 *      plugin's instance setting applies again; stale values are not passed on.
 *   3. THE ROUTE reads and writes them, refuses invalid values with 422 and
 *      without a write, audits a change.
 */

import { strict as assert } from 'node:assert';
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { after, before, beforeEach, describe, it } from 'node:test';

import express from 'express';
import { parse as parseYaml } from 'yaml';

import {
  effectiveBlueprintAgentSettings,
  getBlueprint,
  validateBlueprintAgentSettings,
  type BlueprintAgentSetting,
  type BlueprintAgentSettingValue,
} from '@idaria/orchestrator/dist/registry/blueprint.js';
import type { AuditEntryInput } from '../src/auth/adminAuditLog.js';
import type { AgentBlueprintSettingsStore } from '../src/platform/agentBlueprintSettingsStore.js';
import { readBlueprintManifest } from '../src/plugins/blueprintManifest.js';
import { createAdminAgentBlueprintSettingsRouter } from '../src/routes/adminAgentBlueprintSettings.js';
import { inMemoryTransaction } from './_helpers/inMemoryTransaction.js';
import { registerBlueprint } from './_helpers/kernelBootHandles.js';
import { listenLoopback } from './_helpers/listenLoopback.js';

async function fixtureBlock(): Promise<Record<string, unknown>> {
  const raw = await fs.readFile(new URL('./fixtures/blueprint-plugin.manifest.yaml', import.meta.url), 'utf-8');
  return (parseYaml(raw) as { blueprint: Record<string, unknown> }).blueprint;
}

const FIELDS: readonly BlueprintAgentSetting[] = [
  {
    key: 'default_decision_method',
    type: 'enum',
    label: { en: 'Default decision method', de: 'Standard-Entscheidungsmethode' },
    options: [
      { value: 'ranked', label: 'Ranked' },
      { value: 'consent', label: 'Consent' },
    ],
  },
  { key: 'reminder_offsets_hours', type: 'number_list', label: 'Reminders', maxItems: 3 },
];

describe('blueprint agent settings: manifest (#2066)', () => {
  it("reads the moderator plugin's agent_settings", async () => {
    const read = readBlueprintManifest(await fixtureBlock());
    assert.ok('descriptor' in read, JSON.stringify(read));
    const settings = read.descriptor.agentSettings ?? [];
    assert.deepEqual(
      settings.map((s) => `${s.key}:${s.type}`),
      [
        'default_decision_method:enum',
        'default_prioritisation_method:enum',
        'ranked_points:number_list',
        'reminder_offsets_hours:number_list',
      ],
    );
    const method = settings[0]!;
    assert.equal(method.type, 'enum');
    assert.deepEqual(
      method.type === 'enum' ? method.options.map((o) => o.value) : [],
      ['ranked', 'single', 'approval', 'consent'],
    );
    assert.equal(read.descriptor.omits.includes('working_mode'), false, 'working modes are allowed');
  });

  it('a block without agent_settings has none', () => {
    const read = readBlueprintManifest({ id: 'coach', omits: [] });
    assert.ok('descriptor' in read);
    assert.equal(read.descriptor.agentSettings, undefined);
  });

  it('rejects a type the kernel cannot validate, a duplicate key and an enum without options', () => {
    const base = { id: 'coach', omits: [] };
    const field = { key: 'tone', label: 'Tone' };
    const cases: [unknown, RegExp][] = [
      [[{ ...field, type: 'free_text' }], /not a setting type this kernel can validate/],
      [[{ ...field, type: 'enum', options: [{ value: 'a', label: 'A' }] }, { ...field, type: 'enum', options: [{ value: 'a', label: 'A' }] }], /declared twice/],
      [[{ ...field, type: 'enum', options: [] }], /options must be a list/],
      [[{ ...field, key: 'Bad Key', type: 'number_list' }], /key must be lowercase/],
      [[{ ...field, type: 'number_list', max_items: 0 }], /max_items/],
      ['not a list', /must be a list/],
    ];
    for (const [agentSettings, error] of cases) {
      const read = readBlueprintManifest({ ...base, agent_settings: agentSettings });
      assert.ok('error' in read, JSON.stringify(agentSettings));
      assert.match(read.error, error);
    }
  });
});

describe('blueprint agent settings: validation (#2066)', () => {
  const descriptor = { agentSettings: FIELDS };

  it('accepts declared values and null as "use the instance setting"', () => {
    assert.deepEqual(
      validateBlueprintAgentSettings(descriptor, {
        default_decision_method: 'consent',
        reminder_offsets_hours: [48, 4],
      }),
      { settings: { default_decision_method: 'consent', reminder_offsets_hours: [48, 4] } },
    );
    assert.deepEqual(
      validateBlueprintAgentSettings(descriptor, { default_decision_method: null, reminder_offsets_hours: [] }),
      { settings: { default_decision_method: null, reminder_offsets_hours: null } },
    );
  });

  it('refuses an undeclared key, an unknown option and a bad list', () => {
    const checked = validateBlueprintAgentSettings(descriptor, {
      tone: 'loud',
      default_decision_method: 'dictator',
      reminder_offsets_hours: [24, -1],
    });
    assert.ok('issues' in checked);
    assert.deepEqual(
      checked.issues.map((i) => i.key),
      ['tone', 'default_decision_method', 'reminder_offsets_hours'],
    );
    assert.ok('issues' in validateBlueprintAgentSettings(descriptor, { reminder_offsets_hours: [1e300] }));
    const tooMany = validateBlueprintAgentSettings(descriptor, { reminder_offsets_hours: [1, 2, 3, 4] });
    assert.ok('issues' in tooMany);
    assert.ok('issues' in validateBlueprintAgentSettings(descriptor, ['x']));
    assert.ok('issues' in validateBlueprintAgentSettings(undefined, { default_decision_method: 'consent' }));
  });

  it('passes on only stored values that still fit the fields', () => {
    assert.deepEqual(
      effectiveBlueprintAgentSettings(descriptor, {
        default_decision_method: 'single',
        reminder_offsets_hours: [12],
        dropped: true,
      }),
      { reminder_offsets_hours: [12] },
    );
    assert.deepEqual(effectiveBlueprintAgentSettings(descriptor, null), {});
  });
});

describe('blueprint agent settings: route (#2066)', () => {
  const stored = new Map<string, Record<string, unknown>>();
  const audits: AuditEntryInput[] = [];
  let writes = 0;
  /** ADR 0482 — set to make the next audit insert fail. */
  let auditFails = false;
  let server: Server;
  let base = '';
  let dispose: () => void = () => {};

  const store: AgentBlueprintSettingsStore = {
    get: (agentId) => Promise.resolve(stored.get(agentId) ?? {}),
    merge: (agentId, changes: Readonly<Record<string, BlueprintAgentSettingValue | null>>) => {
      writes += 1;
      const next: Record<string, unknown> = { ...(stored.get(agentId) ?? {}) };
      for (const [key, value] of Object.entries(changes)) {
        if (value === null) delete next[key];
        else next[key] = value;
      }
      stored.set(agentId, next);
      return Promise.resolve(next);
    },
  };

  const agents: Record<string, { id: string; blueprint: string }> = {
    mara: { id: 'id-mara', blueprint: 'moderator' },
    hr: { id: 'id-hr', blueprint: 'standard' },
  };

  before(async () => {
    dispose = registerBlueprint({ ...getBlueprint('moderator')!, source: '@idaria/agent-facilitator', agentSettings: FIELDS });
    const app = express();
    app.use(express.json());
    app.use(
      '/agents',
      createAdminAgentBlueprintSettingsRouter({
        getAgent: (slug) => Promise.resolve(agents[slug]),
        getStore: () => store,
        recordAudit: (entry, tx) => {
          if (auditFails) return Promise.reject(new Error('audit insert failed'));
          assert.ok(tx, 'the audit row is written inside the step');
          audits.push(entry);
          return Promise.resolve();
        },
        // The rollback puts the stored settings back as they were.
        transaction: inMemoryTransaction(() => {
          const snapshot = new Map([...stored].map(([k, v]) => [k, { ...v }]));
          return () => {
            stored.clear();
            for (const [k, v] of snapshot) stored.set(k, v);
          };
        }),
      }),
    );
    server = await listenLoopback(app);
    base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  });

  after(async () => {
    dispose();
    await new Promise<void>((r) => server.close(() => r()));
  });

  beforeEach(() => {
    stored.clear();
    audits.length = 0;
    writes = 0;
    auditFails = false;
  });

  it('ADR 0482 — an audit row that cannot be written: 500, the settings stay as they were', async () => {
    stored.set('id-mara', { reminder_offsets_hours: [24] });
    auditFails = true;
    const res = await call('PUT', '/agents/mara/blueprint-settings', {
      settings: { default_decision_method: 'consent', reminder_offsets_hours: null },
    });
    assert.equal(res.status, 500);
    assert.deepEqual(stored.get('id-mara'), { reminder_offsets_hours: [24] });
    assert.equal(audits.length, 0);
  });

  const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };

  it('answers the fields of the blueprint and only the set values', async () => {
    stored.set('id-mara', { reminder_offsets_hours: [24] });
    const res = await call('GET', '/agents/mara/blueprint-settings');
    assert.equal(res.status, 200);
    assert.equal(res.json['blueprint'], 'moderator');
    assert.deepEqual(
      (res.json['fields'] as { key: string; max_items: number | null }[]).map((f) => [f.key, f.max_items]),
      [
        ['default_decision_method', null],
        ['reminder_offsets_hours', 3],
      ],
    );
    assert.deepEqual(res.json['values'], { reminder_offsets_hours: [24] });
  });

  it('stores a moderator default, clears another and audits the change', async () => {
    stored.set('id-mara', { reminder_offsets_hours: [24] });
    const res = await call('PUT', '/agents/mara/blueprint-settings', {
      settings: { default_decision_method: 'consent', reminder_offsets_hours: null },
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual(res.json['values'], { default_decision_method: 'consent' });
    assert.deepEqual(stored.get('id-mara'), { default_decision_method: 'consent' });
    assert.equal(audits.length, 1);
    assert.equal(audits[0]!.action, 'agent.blueprint_settings_change');
    assert.equal(audits[0]!.target, 'agent:id-mara');
    assert.deepEqual(audits[0]!.before, { reminder_offsets_hours: [24] });
  });

  it('refuses invalid values with 422 and writes nothing', async () => {
    const res = await call('PUT', '/agents/mara/blueprint-settings', {
      settings: { default_decision_method: 'dictator' },
    });
    assert.equal(res.status, 422);
    assert.equal(res.json['error'], 'invalid_blueprint_settings');
    assert.equal(writes, 0);
    assert.equal(audits.length, 0);
  });

  it('a standard agent has no fields, and every value is refused', async () => {
    const read = await call('GET', '/agents/hr/blueprint-settings');
    assert.deepEqual(read.json['fields'], []);
    const write = await call('PUT', '/agents/hr/blueprint-settings', { settings: { default_decision_method: 'consent' } });
    assert.equal(write.status, 422);
    assert.equal(writes, 0);
  });

  it('answers 404 for an unknown agent', async () => {
    assert.equal((await call('GET', '/agents/ghost/blueprint-settings')).status, 404);
  });
});
