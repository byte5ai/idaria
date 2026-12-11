/**
 * #2088 — agent blueprints (migration 0070, spec 2042 §5.1 and §5.10).
 *
 * The blueprint is the job profile of an agent: fixed when the agent is
 * created, never switched. `standard` is built in. Every further blueprint
 * has a DESCRIPTOR the kernel enforces: what agents of it deliberately omit.
 * No call site asks "is this a moderator?" to decide whether something is
 * allowed; it asks {@link blueprintOmits}, and the descriptor answers.
 *
 * Until blueprint plugins ship their own descriptor (manifest kind
 * `blueprint`), the `moderator` descriptor is seeded here with exactly the
 * omissions of spec 2043 §2.3.
 *
 * DENY BY DEFAULT. A blueprint without a registered descriptor (its plugin
 * is gone, or this process does not know it) omits EVERYTHING. The previous
 * rule read an unknown value as `standard`, which would run such an agent
 * with every omission switched off.
 */

export type BlueprintId = string;

export const STANDARD_BLUEPRINT = 'standard';
export const MODERATOR_BLUEPRINT = 'moderator';

/** What a blueprint can deliberately leave out of the agent model. */
export const BLUEPRINT_OMISSIONS = [
  'plugin_grant',
  'tool_grant',
  'memory',
  'default_agent',
  'channel_binding',
  'working_mode',
  'fast_path',
  'agent_to_agent',
  'consultation',
  'helper',
  'assistance',
] as const;
export type BlueprintOmission = (typeof BLUEPRINT_OMISSIONS)[number];

/**
 * What a blueprint ADDS to the agent model: kernel services its plugin may
 * use for agents of the blueprint, and for nobody else. The kernel gives a
 * service only when the descriptor lists it.
 *  - `conversation_messages`: every human message of a conversation the
 *    agent moderates, with platform-stated authorship;
 *  - `agent_turn`: model turns of the agent, run by the kernel for the plugin;
 *  - `own_identity_send`: posts and direct messages as the agent's own
 *    channel identity;
 *  - `session_capabilities`: what a live session's channel can do.
 */
export const BLUEPRINT_ADDITIONS = [
  'conversation_messages',
  'agent_turn',
  'own_identity_send',
  'session_capabilities',
] as const;
export type BlueprintAddition = (typeof BLUEPRINT_ADDITIONS)[number];

/**
 * What an agent of the blueprint must have before it can work.
 *  - `own_channel_identity`: its own identity on the channel it works in; it
 *    never speaks through another agent's.
 */
export const BLUEPRINT_REQUIREMENTS = ['own_channel_identity'] as const;
export type BlueprintRequirement = (typeof BLUEPRINT_REQUIREMENTS)[number];

/** A text in the operator's languages; a plain string is shown as written. */
export type BlueprintText = string | Readonly<Partial<Record<'en' | 'de', string>>>;

/** One choice of an `enum` agent setting. */
export interface BlueprintAgentSettingOption {
  readonly value: string;
  readonly label: BlueprintText;
}

interface BlueprintAgentSettingBase {
  /** Lowercase letters, digits, underscores; unique within the descriptor. */
  readonly key: string;
  readonly label: BlueprintText;
  readonly help?: BlueprintText;
}

/**
 * #2066 — a setting the operator can give each agent of the blueprint (spec
 * 2043 §7: a moderator's default methods and reminder policy). The blueprint
 * plugin declares the fields; the kernel validates, stores and shows them and
 * hands the values to the plugin with the agent's profile. A field left unset
 * means the plugin's own instance setting applies.
 */
export type BlueprintAgentSetting =
  | (BlueprintAgentSettingBase & {
      readonly type: 'enum';
      readonly options: readonly BlueprintAgentSettingOption[];
    })
  | (BlueprintAgentSettingBase & {
      readonly type: 'number_list';
      /** At most this many entries; each a positive number. */
      readonly maxItems: number;
    });

export const BLUEPRINT_AGENT_SETTING_TYPES = ['enum', 'number_list'] as const;
export type BlueprintAgentSettingType = (typeof BLUEPRINT_AGENT_SETTING_TYPES)[number];

/** A stored value of an agent setting. */
export type BlueprintAgentSettingValue = string | readonly number[];

export interface BlueprintDescriptor {
  readonly id: BlueprintId;
  /** Who registered it: `'kernel'` (built in or kernel-seeded) or a plugin id. */
  readonly source: string;
  /** What agents of this blueprint never get. */
  readonly omits: readonly BlueprintOmission[];
  /** What the blueprint adds; absent = nothing. */
  readonly adds?: readonly BlueprintAddition[];
  /** What an agent of it needs before it can work; absent = nothing. */
  readonly requires?: readonly BlueprintRequirement[];
  /** How a refusal names such an agent ("a moderator"). */
  readonly noun: string;
  /** Name of the blueprint for the operator ("Moderator"), plural form
   *  for the directory section ("Moderators"), and one paragraph on what
   *  agents of it do. Absent = the kernel's own texts, or the id. */
  readonly label?: BlueprintText;
  readonly labelPlural?: BlueprintText;
  readonly description?: BlueprintText;
  /** Why, per omission; said to the operator in the refusal. */
  readonly omissionReasons?: Readonly<Partial<Record<BlueprintOmission, string>>>;
  /**
   * The role contract: a fixed block that closes the identity of every agent
   * of the blueprint, after the operator's own sections, and that no identity
   * setting removes (for the moderator the neutrality contract). Absent =
   * the kernel's own block for that blueprint, if it has one.
   */
  readonly roleContract?: string;
  /** Per-agent settings the operator can set; absent = none. */
  readonly agentSettings?: readonly BlueprintAgentSetting[];
}

const STANDARD_DESCRIPTOR: BlueprintDescriptor = Object.freeze({
  id: STANDARD_BLUEPRINT,
  source: 'kernel',
  omits: Object.freeze([]),
  noun: 'a standard agent',
});

/** Spec 2043 §2.3, row by row. */
const MODERATOR_DESCRIPTOR: BlueprintDescriptor = Object.freeze({
  id: MODERATOR_BLUEPRINT,
  source: 'kernel',
  // Spec 2043 §2.3: working modes that add moderation methods are allowed;
  // the working-mode route and the build refuse a mode that replaces who
  // speaks (`findWorkingModeIdentityReplacement`, #2060).
  omits: Object.freeze(BLUEPRINT_OMISSIONS.filter((o) => o !== 'working_mode')),
  adds: Object.freeze([...BLUEPRINT_ADDITIONS]),
  requires: Object.freeze([...BLUEPRINT_REQUIREMENTS]),
  noun: 'a moderator',
  omissionReasons: Object.freeze({
    plugin_grant:
      'a moderator only gets the tools of the moderation engine; business plugins would make it partial',
    tool_grant:
      'a moderator only gets the tools of the moderation engine; other tool grants would make it partial',
    memory:
      'a moderator has no general memory; its only memory is the record of each moderation',
    default_agent:
      'a moderator cannot be the default agent; it never answers for or as someone',
    channel_binding:
      'a moderator speaks only as its own channel identity; a channel binding would let it answer through another bot',
    fast_path: 'a moderator does not use the fast lane',
    agent_to_agent: 'a moderator neither talks to other agents nor is addressed by them',
    consultation: 'a moderator neither consults other agents nor is consulted by them',
    helper: 'a moderator has no helpers and is not attached to other agents',
    assistance: 'a moderator is not an assistant; it only moderates',
  }),
});

/** What the kernel ships itself, restored when a plugin's descriptor goes. */
const SEEDED: ReadonlyMap<BlueprintId, BlueprintDescriptor> = new Map([
  [STANDARD_DESCRIPTOR.id, STANDARD_DESCRIPTOR],
  [MODERATOR_DESCRIPTOR.id, MODERATOR_DESCRIPTOR],
]);

// #2696 / ADR 0442 — one registry per package instance, module-private: no key
// in the global symbol registry reaches it. The kernel loads this package once;
// a second copy (a plugin that bundles it, a test that imports `src` beside
// `dist`) gets a registry of its own that no kernel reader sees.
type Registry = Map<BlueprintId, BlueprintDescriptor>;
const blueprints: Registry = new Map(SEEDED);

const BLUEPRINT_ID_RE = /^[a-z][a-z0-9-]{0,62}$/;

export function isBlueprintId(raw: unknown): raw is BlueprintId {
  return typeof raw === 'string' && BLUEPRINT_ID_RE.test(raw);
}

/**
 * Register (or replace) the descriptor of a blueprint. `standard` is the
 * kernel's own and cannot be redefined. Returns a disposer that removes the
 * descriptor again, after which agents of that blueprint omit everything.
 */
export type BlueprintRegistrar = (descriptor: BlueprintDescriptor) => () => void;

let registrarInstalled = false;

/**
 * #2696 / ADR 0442 — the one writer of the blueprint registry. The kernel takes
 * it when its module loads, before any plugin is loaded, and hands it to the
 * blueprint sync only; every later call throws. Not in the package index.
 */
export function installBlueprintRegistry(): BlueprintRegistrar {
  if (registrarInstalled) throw new Error('the blueprint registry writer is already installed');
  registrarInstalled = true;
  return registerBlueprint;
}

function registerBlueprint(descriptor: BlueprintDescriptor): () => void {
  if (!isBlueprintId(descriptor.id)) {
    throw new Error(`blueprint id '${String(descriptor.id)}' is not valid (lowercase, digits, hyphens)`);
  }
  if (descriptor.id === STANDARD_BLUEPRINT) {
    throw new Error("the blueprint 'standard' is built in and cannot be redefined");
  }
  const unknown = descriptor.omits.filter((o) => !BLUEPRINT_OMISSIONS.includes(o));
  if (unknown.length > 0) {
    throw new Error(`blueprint '${descriptor.id}' names unknown omissions: ${unknown.join(', ')}`);
  }
  const unknownAdds = (descriptor.adds ?? []).filter((a) => !BLUEPRINT_ADDITIONS.includes(a));
  if (unknownAdds.length > 0) {
    throw new Error(`blueprint '${descriptor.id}' names unknown additions: ${unknownAdds.join(', ')}`);
  }
  const unknownRequires = (descriptor.requires ?? []).filter((r) => !BLUEPRINT_REQUIREMENTS.includes(r));
  if (unknownRequires.length > 0) {
    throw new Error(`blueprint '${descriptor.id}' names unknown requirements: ${unknownRequires.join(', ')}`);
  }
  const frozen: BlueprintDescriptor = Object.freeze({
    ...descriptor,
    omits: Object.freeze([...descriptor.omits]),
    adds: Object.freeze([...(descriptor.adds ?? [])]),
    requires: Object.freeze([...(descriptor.requires ?? [])]),
  });
  const previous = blueprints.get(frozen.id);
  blueprints.set(frozen.id, frozen);
  return () => {
    if (blueprints.get(frozen.id) !== frozen) return;
    // What was there before comes back: for `moderator` the kernel's seed,
    // which stays the fallback while an engine plugin without a descriptor of
    // its own is still supported. Anything else is gone, and its agents omit
    // everything.
    const seed = SEEDED.get(frozen.id);
    if (seed) blueprints.set(frozen.id, seed);
    else if (previous && previous.source === 'kernel') blueprints.set(frozen.id, previous);
    else blueprints.delete(frozen.id);
  };
}

/** Does the blueprint of this agent add `addition`? Unknown blueprint = no. */
export function blueprintAdds(agent: BlueprintBearer | undefined | null, addition: BlueprintAddition): boolean {
  if (!agent) return false;
  return getBlueprint(blueprintOf(agent))?.adds?.includes(addition) === true;
}

export function blueprintRequires(
  agent: BlueprintBearer | undefined | null,
  requirement: BlueprintRequirement,
): boolean {
  if (!agent) return false;
  return getBlueprint(blueprintOf(agent))?.requires?.includes(requirement) === true;
}

export function getBlueprint(id: BlueprintId): BlueprintDescriptor | undefined {
  return blueprints.get(id);
}

export function listBlueprints(): BlueprintDescriptor[] {
  return [...blueprints.values()];
}

/** What an agent row says about its blueprint. */
export interface BlueprintBearer {
  readonly blueprint?: BlueprintId | undefined;
}

/** The blueprint stored for a row; a row without one is a standard agent. */
export function parseBlueprint(rawBlueprint: unknown): BlueprintId {
  return isBlueprintId(rawBlueprint) ? rawBlueprint : STANDARD_BLUEPRINT;
}

export function blueprintOf(agent: BlueprintBearer | undefined | null): BlueprintId {
  return parseBlueprint(agent?.blueprint);
}

export function isBlueprint(agent: BlueprintBearer | undefined | null, id: BlueprintId): boolean {
  return agent !== undefined && agent !== null && blueprintOf(agent) === id;
}

/**
 * THE question every write path and every runtime path asks before it hands
 * an agent something a blueprint can leave out. Unknown blueprint = yes.
 */
export function blueprintOmits(agent: BlueprintBearer | undefined | null, omission: BlueprintOmission): boolean {
  if (!agent) return false;
  const descriptor = getBlueprint(blueprintOf(agent));
  return descriptor ? descriptor.omits.includes(omission) : true;
}

/**
 * Thrown wherever an agent is offered something its blueprint omits. A
 * distinct class so routes map it to a 4xx with a stable `code`. The code
 * names the mechanism, not one blueprint: it is thrown for every blueprint
 * other than `standard`.
 */
export class BlueprintOmissionError extends Error {
  readonly code = 'blueprint_omission';
  constructor(
    readonly omission: BlueprintOmission,
    readonly agentSlug: string,
    readonly blueprint: BlueprintId = MODERATOR_BLUEPRINT,
  ) {
    super(BlueprintOmissionError.describe(omission, agentSlug, blueprint));
    this.name = 'BlueprintOmissionError';
  }

  private static describe(omission: BlueprintOmission, agentSlug: string, blueprint: BlueprintId): string {
    const descriptor = getBlueprint(blueprint);
    if (!descriptor) {
      return `agent "${agentSlug}" has the blueprint '${blueprint}', which is not registered on this instance: nothing is granted to it`;
    }
    const reason = descriptor.omissionReasons?.[omission] ?? `the blueprint '${blueprint}' omits ${omission}`;
    return `agent "${agentSlug}" is ${descriptor.noun}: ${reason}`;
  }
}

export function assertBlueprintAllows(
  agent: (BlueprintBearer & { readonly slug: string }) | undefined | null,
  omission: BlueprintOmission,
): void {
  if (agent && blueprintOmits(agent, omission)) {
    throw new BlueprintOmissionError(omission, agent.slug, blueprintOf(agent));
  }
}

/** Largest number a `number_list` value may hold (hours, points): a bound
 *  against nonsense, not a domain rule; the plugin checks its own. */
export const BLUEPRINT_SETTING_MAX_NUMBER = 10_000;

export interface BlueprintAgentSettingIssue {
  readonly key: string;
  readonly message: string;
}

/**
 * #2066 — check settings an operator wants to store for an agent of the
 * blueprint against the descriptor's fields. `null` (or an empty list) for a
 * key clears it: the plugin's instance setting applies again. A key the
 * descriptor does not declare, or a value of the wrong shape, is an issue;
 * nothing is stored then.
 */
export function validateBlueprintAgentSettings(
  descriptor: Pick<BlueprintDescriptor, 'agentSettings'> | undefined,
  raw: unknown,
): { readonly settings: Readonly<Record<string, BlueprintAgentSettingValue | null>> } | { readonly issues: readonly BlueprintAgentSettingIssue[] } {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { issues: [{ key: '', message: 'settings must be an object of key to value' }] };
  }
  const fields = new Map((descriptor?.agentSettings ?? []).map((f) => [f.key, f]));
  const issues: BlueprintAgentSettingIssue[] = [];
  const settings: Record<string, BlueprintAgentSettingValue | null> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const field = fields.get(key);
    if (!field) {
      issues.push({ key, message: 'this blueprint has no such setting' });
      continue;
    }
    if (value === null || (Array.isArray(value) && value.length === 0)) {
      settings[key] = null;
      continue;
    }
    if (field.type === 'enum') {
      if (typeof value !== 'string' || !field.options.some((o) => o.value === value)) {
        issues.push({ key, message: `must be one of: ${field.options.map((o) => o.value).join(', ')}` });
        continue;
      }
      settings[key] = value;
      continue;
    }
    if (
      !Array.isArray(value) ||
      value.length > field.maxItems ||
      !value.every(
        (n) => typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= BLUEPRINT_SETTING_MAX_NUMBER,
      )
    ) {
      issues.push({
        key,
        message: `must be a list of up to ${String(field.maxItems)} positive numbers of at most ${String(BLUEPRINT_SETTING_MAX_NUMBER)}`,
      });
      continue;
    }
    settings[key] = Object.freeze([...(value as number[])]);
  }
  return issues.length > 0 ? { issues } : { settings };
}

/**
 * The stored settings that still fit the descriptor: what the plugin gets and
 * the UI shows. A value the descriptor no longer declares (the plugin dropped
 * a field, or changed its options) is left out rather than passed on.
 */
export function effectiveBlueprintAgentSettings(
  descriptor: Pick<BlueprintDescriptor, 'agentSettings'> | undefined,
  stored: unknown,
): Readonly<Record<string, BlueprintAgentSettingValue>> {
  if (stored === null || typeof stored !== 'object' || Array.isArray(stored)) return {};
  const out: Record<string, BlueprintAgentSettingValue> = {};
  for (const [key, value] of Object.entries(stored as Record<string, unknown>)) {
    const checked = validateBlueprintAgentSettings(descriptor, { [key]: value });
    if ('settings' in checked) {
      const v = checked.settings[key];
      if (v !== null && v !== undefined) out[key] = v;
    }
  }
  return out;
}
