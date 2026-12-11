/**
 * #2088 (K2) — blueprint plugins.
 *
 * A plugin of manifest kind `blueprint` delivers an agent blueprint: its
 * manifest carries the descriptor the kernel enforces. This suite covers the
 * path from the manifest to the enforced descriptor: strict reading (an
 * unknown kind or an unknown descriptor entry rejects the manifest),
 * registration of what is installed, the engine found by kind as well as by
 * the blueprint it delivers, and the explicit confirmation at install.
 */

import { strict as assert } from 'node:assert';
import { afterEach, describe, it } from 'node:test';

import {
  BLUEPRINT_ADDITIONS,
  BLUEPRINT_OMISSIONS,
  applyBlueprintContract,
  blueprintAdds,
  blueprintOmits,
  blueprintRequires,
  MODERATOR_NEUTRALITY_BLOCK,
  getBlueprint,
  listBlueprints,
  roleContractOf,
} from '@idaria/orchestrator';

import type { Plugin } from '../src/api/admin-v1.js';
import {
  blueprintPluginFor,
  createBlueprintRegistrySync,
  installedBlueprintPlugins,
} from '../src/platform/blueprintRegistrySync.js';
import {
  assertEngineOnlyForModerators,
  declaresModerationEngine,
  moderationEnginePluginIds,
  resolveModerationEngine,
} from '../src/platform/moderatorGuard.js';
import { readBlueprintManifest } from '../src/plugins/blueprintManifest.js';
import { capabilityPluginIds } from '../src/plugins/capabilityPlugins.js';
import { InstallError, InstallService } from '../src/plugins/installService.js';
import { adaptManifestV1 } from '../src/plugins/manifestLoader.js';
import { retiredManifestKinds } from '../src/plugins/retiredPluginKinds.js';
import { buildOperatorBlueprints } from '../src/routes/operatorBlueprints.js';
import { syncBlueprintsAndAttachEngine } from '../src/platform/moderatorEngineAttach.js';
import { registerBlueprint } from './_helpers/kernelBootHandles.js';

const ENGINE = '@idaria/agent-facilitator';
const CONTRACT = '## Neutrality contract (plugin)\nYou moderate. You hold no opinion on the content.';

const MODERATOR_BLOCK = {
  id: 'moderator',
  label: { en: 'Moderator', de: 'Moderator' },
  label_plural: { en: 'Moderators', de: 'Moderatoren' },
  description: { en: 'Moderates group processes.', de: 'Moderiert Gruppenprozesse.' },
  noun: 'a moderator',
  omits: [...BLUEPRINT_OMISSIONS],
  omission_reasons: { memory: 'a moderator keeps no general memory (plugin wording)' },
  adds: [...BLUEPRINT_ADDITIONS],
  requires: ['own_channel_identity'],
  role_contract: CONTRACT,
};

function manifest(over: { kind?: unknown; id?: string; blueprint?: unknown; provides?: string[] } = {}): Record<string, unknown> {
  return {
    schema_version: '1',
    identity: {
      id: over.id ?? ENGINE,
      ...('kind' in over ? (over.kind === undefined ? {} : { kind: over.kind }) : { kind: 'blueprint' }),
      domain: 'moderation',
      name: 'Blueprint Moderator',
      version: '1.1.0',
    },
    ...(over.provides ? { provides: over.provides } : {}),
    ...('blueprint' in over ? (over.blueprint === undefined ? {} : { blueprint: over.blueprint }) : { blueprint: MODERATOR_BLOCK }),
  };
}

/** `adaptManifestV1` with its rejection reasons captured instead of printed. */
function load(doc: Record<string, unknown>): { plugin: Plugin | null; warnings: string } {
  const original = console.warn;
  const lines: string[] = [];
  console.warn = (...args: unknown[]) => void lines.push(args.map(String).join(' '));
  try {
    return { plugin: adaptManifestV1(doc), warnings: lines.join('\n') };
  } finally {
    console.warn = original;
  }
}

function sources(installed: { id: string; status?: string; doc: Record<string, unknown> }[]) {
  const plugins = new Map(installed.map((p) => [p.id, load(p.doc).plugin]));
  return {
    installedRegistry: { list: () => installed.map((p) => ({ id: p.id, status: p.status ?? 'active' })) } as never,
    catalog: { get: (id: string) => (plugins.get(id) ? { plugin: plugins.get(id)! } : undefined) } as never,
  };
}

describe('manifest kind', () => {
  it('rejects a kind the kernel does not know instead of loading it as an agent plugin', () => {
    // `provider` and `ui` were never kernel kinds (spec 2042 §5.10 retires
    // them in the Hub's vocabulary); a typo stays a typo.
    for (const kind of ['blueprnt', 'systemfunction', 'provider', 'ui', 'Agent', 42, '']) {
      const { plugin, warnings } = load(manifest({ kind, blueprint: undefined }));
      assert.equal(plugin, null, `kind ${JSON.stringify(kind)} must be rejected`);
      assert.match(warnings, /manifest rejected: plugin '@idaria\/agent-facilitator' has identity\.kind .* which this kernel does not know \(it knows: integration, tool, skill, channel, model, blueprint, system-function, agent-template, agent\)/);
    }
  });

  it('ADR 0458: rejects a kind that is gone and names the kinds to declare instead', () => {
    for (const { kind, successors } of retiredManifestKinds()) {
      const { plugin, warnings } = load(manifest({ kind, blueprint: undefined }));
      assert.equal(plugin, null, `kind ${kind} must be rejected, not read as ${successors.join('/')}`);
      assert.match(warnings, new RegExp(`manifest rejected: plugin '@idaria/agent-facilitator': kind '${kind}' is retired`));
      for (const successor of successors) assert.ok(warnings.includes(`'${successor}'`), successor);
    }
    assert.ok(retiredManifestKinds().length > 0);
  });

  it('keeps every known kind, and a manifest without the field stays an agent plugin', () => {
    for (const kind of ['agent', 'integration', 'channel', 'tool', 'skill', 'model', 'system-function', 'agent-template']) {
      const doc = manifest({ kind, blueprint: undefined });
      // A template package delivers at least one template (spec 2042 §5.10).
      if (kind === 'agent-template') doc['agent_templates'] = [{ id: 'hr', name: 'Hanna' }];
      assert.equal(load(doc).plugin?.kind, kind);
    }
    assert.equal(load(manifest({ kind: undefined, blueprint: undefined })).plugin?.kind, 'agent');
  });

  it("an `blueprint:` block on another kind is ignored and says so", () => {
    const { plugin, warnings } = load(manifest({ kind: 'tool' }));
    assert.equal(plugin?.kind, 'tool');
    assert.equal(plugin?.blueprint, undefined);
    assert.match(warnings, /only read for identity\.kind 'blueprint'/);
  });
});

describe('the blueprint descriptor of a manifest', () => {
  it('is read in full and travels on the plugin', () => {
    const { plugin } = load(manifest());
    assert.equal(plugin?.kind, 'blueprint');
    assert.deepEqual(plugin?.blueprint, {
      id: 'moderator',
      omits: [...BLUEPRINT_OMISSIONS],
      adds: [...BLUEPRINT_ADDITIONS],
      requires: ['own_channel_identity'],
      noun: 'a moderator',
      label: { en: 'Moderator', de: 'Moderator' },
      labelPlural: { en: 'Moderators', de: 'Moderatoren' },
      description: { en: 'Moderates group processes.', de: 'Moderiert Gruppenprozesse.' },
      omissionReasons: { memory: 'a moderator keeps no general memory (plugin wording)' },
      roleContract: CONTRACT,
    });
  });

  it('a minimal descriptor: an id and an explicit, possibly empty, list of omissions', () => {
    const read = readBlueprintManifest({ id: 'coach', omits: [] });
    assert.deepEqual(read, {
      descriptor: { id: 'coach', omits: [], adds: [], requires: [], noun: "an agent of the blueprint 'coach'" },
    });
  });

  it('rejects what the kernel could not enforce, with the reason', () => {
    const error = (block: unknown): string => {
      const read = readBlueprintManifest(block);
      return 'error' in read ? read.error : 'accepted';
    };
    assert.match(error(undefined), /needs a `blueprint:` block/);
    assert.match(error({ id: 'Moderator', omits: [] }), /blueprint\.id must be/);
    assert.match(error({ id: 'standard', omits: [] }), /built-in blueprint/);
    assert.match(error({ id: 'coach' }), /blueprint\.omits is required/);
    assert.match(error({ id: 'coach', omits: 'memory' }), /blueprint\.omits must be a list/);
    // The point of strictness: an omission the kernel does not know cannot be skipped.
    assert.match(error({ id: 'coach', omits: ['memory', 'web_access'] }), /blueprint\.omits names "web_access", which this kernel cannot enforce/);
    assert.match(error({ id: 'coach', omits: [], adds: ['root_shell'] }), /blueprint\.adds names "root_shell"/);
    assert.match(error({ id: 'coach', omits: [], requires: ['a_pony'] }), /blueprint\.requires names "a_pony"/);
    assert.match(error({ id: 'coach', omits: [], omission_reasons: { memory: 'x' } }), /names 'memory', which is not in blueprint\.omits/);
    assert.match(error({ id: 'coach', omits: [], label: { fr: 'Coach' } }), /blueprint\.label must be/);
    assert.match(error({ id: 'coach', omits: [], role_contract: 'x'.repeat(8_001) }), /blueprint\.role_contract/);
    // And the manifest as a whole is rejected for it.
    const { plugin, warnings } = load(manifest({ blueprint: { id: 'coach', omits: ['web_access'] } }));
    assert.equal(plugin, null);
    assert.match(warnings, /manifest rejected: plugin '@idaria\/agent-facilitator': blueprint\.omits names "web_access"/);
    assert.equal(load(manifest({ blueprint: undefined })).plugin, null, 'kind blueprint without a descriptor');
  });
});

describe('registration: what is installed is what is enforced', () => {
  const disposers: (() => Promise<unknown>)[] = [];
  afterEach(async () => {
    for (const dispose of disposers.splice(0)) await dispose();
    assert.equal(getBlueprint('moderator')?.source, 'kernel', 'the suite leaves the registry as it found it');
    assert.equal(getBlueprint('coach'), undefined);
  });

  function syncWith(installed: () => Parameters<typeof sources>[0]) {
    const logs: string[] = [];
    /** `(id, source)` of every upsert of a row. */
    const writes: unknown[][] = [];
    /** The blueprint ids of every "the kernel delivers these again" reset. */
    const resets: unknown[] = [];
    const sync = createBlueprintRegistrySync({
      register: registerBlueprint,
      sources: () => sources(installed()),
      rows: () => ({
        query: (text: string, values?: readonly unknown[]) => {
          if (/^\s*INSERT/i.test(text)) writes.push([...(values ?? [])]);
          else resets.push(values?.[0]);
          return Promise.resolve();
        },
      }),
      log: (m) => logs.push(m),
    });
    return { sync, logs, writes, resets };
  }

  // Boot without a config store (an instance without LLM access, so the
  // orchestrator publishes none): the blueprint sync must still run, or the
  // kernel seed stays in force until the next restart.
  it('boot without a config store still registers the plugin descriptor; nothing is attached', async () => {
    let installed = [{ id: ENGINE, doc: manifest() }];
    const h = syncWith(() => installed);
    disposers.push(async () => {
      installed = [];
      await h.sync.sync();
    });
    const attached: unknown[] = [];
    await syncBlueprintsAndAttachEngine({
      sync: () => h.sync.sync(),
      getStore: () => undefined,
      attach: (store) => {
        attached.push(store);
        return Promise.resolve();
      },
      reload: () => undefined,
      log: () => undefined,
    });
    assert.equal(getBlueprint('moderator')?.source, ENGINE, 'the plugin descriptor is in force without a config store');
    assert.deepEqual(attached, [], 'attaching needs the config store');
  });

  it('an installed blueprint plugin replaces the kernel seed, and an uninstall brings the seed back', async () => {
    let installed = [{ id: ENGINE, doc: manifest() }];
    const h = syncWith(() => installed);
    disposers.push(async () => {
      installed = [];
      await h.sync.sync();
    });

    assert.deepEqual(await h.sync.sync(), { registered: ['moderator'], removed: [], conflicts: [] });
    assert.equal(getBlueprint('moderator')?.source, ENGINE);
    assert.deepEqual(h.writes, [['moderator', ENGINE]], 'agent_blueprints.source names the plugin');
    // The plugin's descriptor is the one enforced.
    assert.equal(roleContractOf('moderator'), CONTRACT);
    assert.match(getBlueprint('moderator')?.omissionReasons?.memory ?? '', /plugin wording/);
    assert.equal(blueprintOmits({ blueprint: 'moderator' }, 'memory'), true);
    assert.equal(blueprintAdds({ blueprint: 'moderator' }, 'agent_turn'), true);
    assert.equal(blueprintRequires({ blueprint: 'moderator' }, 'own_channel_identity'), true);

    // Unchanged installed set: nothing is done twice.
    assert.deepEqual(await h.sync.sync(), { registered: [], removed: [], conflicts: [] });
    assert.equal(h.writes.length, 1);

    installed = [];
    assert.deepEqual(await h.sync.sync(), { registered: [], removed: ['moderator'], conflicts: [] });
    assert.equal(getBlueprint('moderator')?.source, 'kernel');
    assert.equal(roleContractOf('moderator'), MODERATOR_NEUTRALITY_BLOCK);
    assert.deepEqual(h.writes.at(-1), ['moderator', 'kernel']);
    assert.match(h.logs.join('\n'), /the kernel's own descriptor applies again/);
    // A plugin uninstalled while the process was down left its id in the row:
    // every sync resets the rows of what the kernel itself delivers.
    assert.deepEqual(h.resets.at(-1), ['standard', 'moderator']);
    assert.deepEqual(h.resets[0], ['standard'], 'while the plugin delivered moderator, only standard was the kernel\'s');
  });

  it('a stopped or broken plugin still registers: its omissions hold while it is down', async () => {
    let installed = [{ id: ENGINE, status: 'errored', doc: manifest() }];
    const h = syncWith(() => installed);
    disposers.push(async () => {
      installed = [];
      await h.sync.sync();
    });
    await h.sync.sync();
    assert.equal(getBlueprint('moderator')?.source, ENGINE);
  });

  it('a third blueprint exists while its plugin is installed and omits everything once it is gone', async () => {
    const coach = {
      id: '@acme/blueprint-coach',
      doc: manifest({
        id: '@acme/blueprint-coach',
        blueprint: {
          id: 'coach',
          omits: ['memory'],
          adds: [],
          // #2066 — declared per-agent settings travel from the manifest
          // through the catalog into the registered descriptor.
          agent_settings: [{ key: 'tone', type: 'enum', label: 'Tone', options: [{ value: 'calm', label: 'Calm' }] }],
        },
      }),
    };
    let installed = [coach];
    const h = syncWith(() => installed);
    disposers.push(async () => {
      installed = [];
      await h.sync.sync();
    });
    await h.sync.sync();
    assert.deepEqual(listBlueprints().map((d) => d.id).sort(), ['coach', 'moderator', 'standard']);
    assert.equal(blueprintOmits({ blueprint: 'coach' }, 'memory'), true);
    assert.deepEqual(
      getBlueprint('coach')?.agentSettings?.map((f) => `${f.key}:${f.type}`),
      ['tone:enum'],
    );
    assert.equal(blueprintOmits({ blueprint: 'coach' }, 'plugin_grant'), false);
    assert.equal(blueprintAdds({ blueprint: 'coach' }, 'agent_turn'), false, 'not listed, not given');
    assert.equal(applyBlueprintContract('coach', 'You coach.'), 'You coach.', 'no role contract, nothing appended');

    installed = [];
    await h.sync.sync();
    assert.equal(getBlueprint('coach'), undefined);
    assert.equal(blueprintOmits({ blueprint: 'coach' }, 'plugin_grant'), true, 'deny all without a descriptor');
    assert.match(h.logs.join('\n'), /its agents omit everything until a plugin delivers it again/);
  });

  it('two plugins for one blueprint: neither is registered', async () => {
    let installed = [
      { id: ENGINE, doc: manifest() },
      { id: '@acme/other-moderator', doc: manifest({ id: '@acme/other-moderator' }) },
    ];
    const h = syncWith(() => installed);
    disposers.push(async () => {
      installed = [];
      await h.sync.sync();
    });
    assert.deepEqual(await h.sync.sync(), { registered: [], removed: [], conflicts: ['moderator'] });
    assert.equal(getBlueprint('moderator')?.source, 'kernel', 'the previous state stays');
    assert.equal(blueprintPluginFor(sources(installed), 'moderator'), undefined);
    assert.match(h.logs.join('\n'), /more than one installed plugin delivers the blueprint 'moderator'/);
  });

  it('a database that refuses the row does not undo the descriptor', async () => {
    let installed = [{ id: ENGINE, doc: manifest() }];
    const logs: string[] = [];
    const sync = createBlueprintRegistrySync({
      register: registerBlueprint,
      sources: () => sources(installed),
      rows: () => ({ query: () => Promise.reject(new Error('relation "agent_blueprints" does not exist')) }),
      log: (m) => logs.push(m),
    });
    disposers.push(async () => {
      installed = [];
      await sync.sync();
    });
    await sync.sync();
    assert.equal(getBlueprint('moderator')?.source, ENGINE);
    assert.match(logs.join('\n'), /could not record 'moderator'/);
  });
});

describe('the role contract of a blueprint', () => {
  it('closes the identity once, and swaps out the kernel block a stored prompt still carries', async () => {
    assert.equal(applyBlueprintContract('standard', 'You are HR.'), 'You are HR.');
    assert.equal(applyBlueprintContract('moderator', 'You are Mara.'), `You are Mara.\n\n${MODERATOR_NEUTRALITY_BLOCK}`);
    assert.equal(applyBlueprintContract('moderator', null), MODERATOR_NEUTRALITY_BLOCK);

    const installed = [{ id: ENGINE, doc: manifest() }];
    let current = installed;
    const sync = createBlueprintRegistrySync({ register: registerBlueprint, sources: () => sources(current) });
    await sync.sync();
    try {
      const stored = `You are Mara.\n\n${MODERATOR_NEUTRALITY_BLOCK}`;
      const once = applyBlueprintContract('moderator', stored);
      assert.equal(once, `You are Mara.\n\n${CONTRACT}`, 'one contract, the plugin\'s, at the end');
      assert.equal(applyBlueprintContract('moderator', once), once, 'idempotent');
    } finally {
      current = [];
      await sync.sync();
    }
  });
});

describe('the moderation engine: found by the blueprint it delivers', () => {
  const legacy = { id: ENGINE, doc: manifest({ kind: 'tool', blueprint: undefined, provides: ['moderationEngine@1'] }) };
  const byKind = { id: ENGINE, doc: manifest() };

  it('a blueprint plugin that delivers `moderator` is the engine; a `provides: moderationEngine@1` line alone is not', () => {
    assert.equal(declaresModerationEngine(load(byKind.doc).plugin ?? undefined), true);
    assert.deepEqual(resolveModerationEngine(sources([byKind])), { state: 'bound', pluginId: ENGINE });
    // #2088 (K6): the form of engine plugins 1.0.x.
    assert.equal(declaresModerationEngine(load(legacy.doc).plugin ?? undefined), false);
    assert.deepEqual(moderationEnginePluginIds(sources([legacy])), []);
    assert.deepEqual(resolveModerationEngine(sources([legacy])), { state: 'none' });
  });

  it('a blueprint plugin for another blueprint, or any other plugin, is not the engine', () => {
    const coach = { id: '@acme/blueprint-coach', doc: manifest({ id: '@acme/blueprint-coach', blueprint: { id: 'coach', omits: [] } }) };
    const odoo = { id: '@idaria/integration-odoo', doc: manifest({ id: '@idaria/integration-odoo', kind: 'integration', blueprint: undefined }) };
    assert.deepEqual(moderationEnginePluginIds(sources([coach, odoo])), []);
    assert.deepEqual(resolveModerationEngine(sources([coach, odoo])), { state: 'none' });
    assert.deepEqual(installedBlueprintPlugins(sources([coach, odoo])).map((p) => p.pluginId), ['@acme/blueprint-coach']);
  });

  it('two blueprint plugins that deliver `moderator` are ambiguous; the old form next to one changes nothing', () => {
    const second = { id: '@acme/second-engine', doc: manifest({ id: '@acme/second-engine' }) };
    assert.deepEqual(resolveModerationEngine(sources([byKind, second])), {
      state: 'ambiguous',
      pluginIds: ['@acme/second-engine', ENGINE],
    });
    const old = { id: '@acme/legacy-engine', doc: manifest({ id: '@acme/legacy-engine', kind: 'tool', blueprint: undefined, provides: ['moderationEngine@1'] }) };
    assert.deepEqual(resolveModerationEngine(sources([byKind, old])), { state: 'bound', pluginId: ENGINE });
  });
});

describe('a blueprint plugin is attached only to agents of its blueprint', () => {
  const coach = { id: '@acme/blueprint-coach', doc: manifest({ id: '@acme/blueprint-coach', blueprint: { id: 'coach', omits: [] } }) };
  const moderation = { id: ENGINE, doc: manifest() };
  const s = sources([coach, moderation]);
  const grant = (pluginId: string, enabled = true) => [{ pluginId, enabled }];

  it('refuses it for an agent of another blueprint, standard included', () => {
    assert.throws(
      () => assertEngineOnlyForModerators({ slug: 'hr', blueprint: 'standard' }, grant('@acme/blueprint-coach'), s),
      /agent "hr" has the blueprint 'standard': a blueprint plugin can only be granted to agents of its own blueprint — refused: @acme\/blueprint-coach \(blueprint 'coach'\)/,
    );
    assert.throws(
      () => assertEngineOnlyForModerators({ slug: 'mara', blueprint: 'moderator' }, grant('@acme/blueprint-coach'), s),
      /blueprint 'moderator'.*refused: @acme\/blueprint-coach/,
    );
    assert.throws(() => assertEngineOnlyForModerators({ slug: 'cora', blueprint: 'coach' }, grant(ENGINE), s), /refused: @idaria\/agent-facilitator/);
  });

  it('is no capability plugin: never offered for a grant to agents (#2054)', () => {
    const odoo = { id: '@idaria/integration-odoo', doc: manifest({ id: '@idaria/integration-odoo', kind: 'integration', blueprint: undefined }) };
    const all = sources([coach, moderation, odoo]);
    assert.deepEqual(
      capabilityPluginIds(['@acme/blueprint-coach', ENGINE, '@idaria/integration-odoo'], all.catalog),
      ['@idaria/integration-odoo'],
    );
  });

  it('allows it for its own agents, and a switched-off row is no grant', () => {
    assert.doesNotThrow(() => assertEngineOnlyForModerators({ slug: 'cora', blueprint: 'coach' }, grant('@acme/blueprint-coach'), s));
    assert.doesNotThrow(() => assertEngineOnlyForModerators({ slug: 'mara', blueprint: 'moderator' }, grant(ENGINE), s));
    assert.doesNotThrow(() => assertEngineOnlyForModerators({ slug: 'hr', blueprint: 'standard' }, grant('@acme/blueprint-coach', false), s));
  });
});

describe('installing a blueprint plugin needs an explicit confirmation', () => {
  function service(doc: Record<string, unknown>): InstallService {
    const plugin = load(doc).plugin!;
    return new InstallService({
      catalog: { get: (id: string) => (id === plugin.id ? { plugin, manifest: doc } : undefined) } as never,
      registry: { has: () => false, list: () => [], get: () => undefined } as never,
      vault: { get: () => Promise.resolve(undefined), setMany: () => Promise.resolve(), purge: () => Promise.resolve() } as never,
      onUninstall: () => Promise.resolve(),
      onInstalled: () => Promise.resolve(),
    } as never);
  }

  it('without it the install is refused, and the refusal carries what is being confirmed', () => {
    let caught: unknown;
    try {
      service(manifest()).create(ENGINE);
    } catch (err) {
      caught = err;
    }
    assert.ok(caught instanceof InstallError);
    assert.deepEqual([caught.code, caught.status], ['install.blueprint_confirmation_required', 409]);
    assert.match(caught.message, /adds the agent blueprint 'moderator' to this instance/);
    const details = caught.details as { blueprint: { id: string; omits: string[]; adds: string[] } };
    assert.equal(details.blueprint.id, 'moderator');
    assert.deepEqual(details.blueprint.adds, [...BLUEPRINT_ADDITIONS]);
    assert.deepEqual(details.blueprint.omits, [...BLUEPRINT_OMISSIONS]);
    assert.throws(() => service(manifest()).create(ENGINE, { confirmedBlueprint: false }), InstallError);
  });

  it('with it the install job is created; other kinds never ask', () => {
    assert.equal(service(manifest()).create(ENGINE, { confirmedBlueprint: true }).plugin_id, ENGINE);
    const legacy = manifest({ kind: 'tool', blueprint: undefined });
    assert.equal(service(legacy).create(ENGINE).plugin_id, ENGINE);
  });
});

describe('GET /operator/blueprints', () => {
  it('lists standard first, the descriptor in force and who delivers it, with agent counts', async () => {
    const before = buildOperatorBlueprints(listBlueprints(), [], ['standard', 'standard', 'moderator']);
    assert.deepEqual(before.map((a) => [a.id, a.source, a.built_in, a.plugin, a.agent_count]), [
      ['standard', 'kernel', true, null, 2],
      ['moderator', 'kernel', false, null, 1],
    ]);
    assert.deepEqual(before[1]?.adds, [...BLUEPRINT_ADDITIONS]);

    let current = [{ id: ENGINE, status: 'active', doc: manifest() }];
    const sync = createBlueprintRegistrySync({ register: registerBlueprint, sources: () => sources(current) });
    await sync.sync();
    try {
      const list = buildOperatorBlueprints(listBlueprints(), installedBlueprintPlugins(sources(current)), undefined);
      const moderator = list.find((a) => a.id === 'moderator');
      assert.deepEqual(moderator?.plugin, { id: ENGINE, status: 'active' });
      assert.deepEqual(moderator?.label_plural, { en: 'Moderators', de: 'Moderatoren' });
      assert.equal(moderator?.agent_count, null, 'no config store, no count');
      assert.deepEqual(moderator?.agent_settings, [], 'this manifest declares none');
    } finally {
      current = [];
      await sync.sync();
    }
  });
});
