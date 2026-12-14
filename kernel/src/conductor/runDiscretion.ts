/**
 * ADR 0438 — the discretion label set of a conductor run (ADR 0019 applied to
 * a run instead of a turn).
 *
 * A run has one label set. It only grows; everything the run hands on carries
 * the whole set, whichever step produced it. This module holds what the run
 * executor and the step effects share:
 *
 *  - the stored form (`conductor_runs.discretion_labels`, conductor migration
 *    0021): `null` = a run from before the migration, which keeps the rules in
 *    force before; anything unreadable is a label nobody may read;
 *  - the egress checks of a run (agent, integration, people) with their audit,
 *    label ids only, never content;
 *  - the switch of the agent egress (owner decision 2c): one release audit-only,
 *    then enforced.
 *
 * Pure apart from the injected lookups; no database access of its own.
 */

import {
  checkFlow,
  labelSummary,
  MAX_PERSISTED_LABELS,
  NO_FIELD_CLASS,
  parseLabelSet,
  serializeLabelSet,
  unionLabels,
  UNKNOWN_READERS,
  violationSummary,
  type AccessScopeAllowance,
  type DiscretionLabel,
  type DiscretionPort,
  type FieldClassAllowance,
  type FlowDecision,
  type LabelSet,
  type Readers,
} from '@idaria/orchestrator';

// ── stored form ─────────────────────────────────────────────────────────────

/** The context key `parseLabelSet` gives a set it cannot read. */
const UNREADABLE_KEY = 'unreadable';

/** A label set nobody may read: what an unreadable stored set becomes. */
export const UNREADABLE_RUN_LABELS: LabelSet = parseLabelSet(null);

/**
 * The run's set as stored. `null` (SQL NULL) = no label record: a run from
 * before conductor migration 0021. Anything else is parsed and fails closed.
 */
export function readRunLabels(value: unknown): LabelSet | null {
  if (value === null || value === undefined) return null;
  return parseLabelSet(value);
}

/**
 * The JSON form written to the run or step row. A set larger than the stored
 * bound would read back as unreadable anyway; it is written as such, so the
 * row says what the next reader will see.
 */
export function storableRunLabels(set: LabelSet): unknown[] {
  if (set.labels.length > MAX_PERSISTED_LABELS) return serializeLabelSet(UNREADABLE_RUN_LABELS);
  // Stored exactly as strictly as it reads back (reader and text bounds included).
  const serialized = serializeLabelSet(set);
  return holdsUnreadable(parseLabelSet(serialized)) && !holdsUnreadable(set)
    ? serializeLabelSet(UNREADABLE_RUN_LABELS)
    : serialized;
}

/** True when the set holds the label of a set that could not be read. */
export function holdsUnreadable(set: LabelSet): boolean {
  return set.labels.some((label) => label.kind === 'context' && label.key === UNREADABLE_KEY);
}

/** The run's set grown by `added`; an absent addition leaves it as is. */
export function growRunLabels(run: LabelSet, added: LabelSet | undefined): LabelSet {
  return added === undefined || added.labels.length === 0 ? run : unionLabels(run, added);
}

/**
 * The label a channel event carries when a person's message starts a run:
 * the chat's context label with its readers, as a person's message in
 * a turn carries it. Without a chat id the room is not known.
 */
export function channelEventLabels(channelType: string, chatId: string | undefined, readers: Readers): LabelSet {
  if (!chatId) return { labels: [{ kind: 'context', key: UNREADABLE_KEY, readers: UNKNOWN_READERS }] };
  return { labels: [{ kind: 'context', key: chatContextKeyOf(channelType, chatId), readers }] };
}

/** The context key of a channel chat (`chatContextKey` of a turn). */
export function chatContextKeyOf(channelType: string, chatId: string): string {
  return `${channelType}:${chatId}`;
}

/**
 * The systems an agent may receive data from (the `agent` egress target):
 * its enabled plugins, the base modules every agent holds, and each MCP server
 * it holds a tool grant on, as `mcp:<serverId>` (the system an MCP action reads as).
 */
export function agentGrantedSystems(input: {
  readonly plugins: ReadonlyArray<{ readonly pluginId: string; readonly enabled: boolean }>;
  readonly toolGrants: ReadonlyArray<{ readonly toolKind: string; readonly mcpServerId?: string | null }>;
  readonly baseModules: Iterable<string>;
}): Set<string> {
  const plugins = input.plugins.filter((p) => p.enabled).map((p) => p.pluginId);
  const mcpServers = input.toolGrants.flatMap((g) =>
    g.toolKind === 'mcp' && g.mcpServerId ? [`mcp:${g.mcpServerId}`] : [],
  );
  return new Set([...plugins, ...input.baseModules, ...mcpServers]);
}

/**
 * {@link agentGrantedSystems} with the MCP tool grants read from the store. A
 * failed read withholds only the MCP servers (fail closed for what is not
 * known); the enabled plugins and base modules are known without it and stay.
 */
export async function readAgentGrantedSystems(input: {
  readonly plugins: ReadonlyArray<{ readonly pluginId: string; readonly enabled: boolean }>;
  readonly readToolGrants: () => Promise<ReadonlyArray<{ readonly toolKind: string; readonly mcpServerId?: string | null }>>;
  readonly baseModules: Iterable<string>;
  readonly log?: (msg: string) => void;
}): Promise<Set<string>> {
  const toolGrants = await input.readToolGrants().catch((err: unknown) => {
    input.log?.(
      `[conductor] reading tool grants failed — MCP servers count as not granted: ${err instanceof Error ? err.message : String(err)}`,
    );
    return [];
  });
  return agentGrantedSystems({ plugins: input.plugins, toolGrants, baseModules: input.baseModules });
}

// ── the agent egress switch ─────────────────────────────────────────────────

/**
 * ADR 0438 §3 / owner decision 2c — the agent egress between steps was
 * evaluated and audited only in its first release (`audit`); it is enforced
 * by default since (#2889). Read from `CONDUCTOR_AGENT_EGRESS_MODE` (config
 * schema: `audit` or `enforce`; any other value stops the kernel at start).
 */
export type AgentEgressMode = 'audit' | 'enforce';

export const DEFAULT_AGENT_EGRESS_MODE: AgentEgressMode = 'enforce';

/** The violation an audit-only refusal is recorded with, beside the real ones. */
export const AUDIT_ONLY_MARKER = 'mode:audit_only';

// ── egress checks ───────────────────────────────────────────────────────────

/**
 * A refused flow of a run. Thrown by a step effect; the executor records it as
 * the step's typed error (`discretion_refused`) and takes the step's fallback.
 */
export class RunDiscretionRefusedError extends Error {
  constructor(
    readonly egress: 'agent' | 'integration',
    readonly target: string,
    readonly violations: readonly string[],
  ) {
    super(`discretion: the run's labels may not flow to ${egress} '${target}' (${violations.join(', ')})`);
    this.name = 'RunDiscretionRefusedError';
  }
}

/** Where a decision of a run is recorded. */
export interface RunEgressRef {
  readonly runId: string;
  readonly stepId: string;
  readonly agentSlug?: string;
}

export interface RunDiscretionDeps {
  /** Integration declarations and the flow audit. Absent: every integration is undeclared, nothing is audited. */
  readonly port?: DiscretionPort;
  /** Plugin ids (and `mcp:<serverId>`) an agent holds grants for. Absent or failing: none (fail closed). */
  readonly grantedSystemsOf?: (agentSlug: string) => ReadonlySet<string> | Promise<ReadonlySet<string>>;
  /** ADR 0438 §3 — the agent egress phase. */
  readonly agentEgressMode?: AgentEgressMode;
  /** Field rights every one of `readers` holds now (`fieldClassesOfReaders`). Absent: none (fail closed). */
  readonly fieldClassesOf?: (readers: Readers) => Promise<FieldClassAllowance>;
  readonly log?: (msg: string) => void;
}

/** What the people of an egress may know. */
export interface PeopleEgressTarget {
  /** The destination chat's context key: its own label passes. */
  readonly contextKey?: string;
  readonly readers: Readers;
  /** Field rights of every reader. Absent = none. */
  readonly fieldClasses?: FieldClassAllowance;
  /** ADR 0424 — the scopes every reader holds. Absent = none. */
  readonly accessScopes?: AccessScopeAllowance;
}

export interface AgentEgressVerdict {
  readonly verdict: 'allowed' | 'refused' | 'audit_only';
  /** Label ids with their reasons; empty when allowed. */
  readonly violations: readonly string[];
}

const AGENT_EGRESS_ALLOWED: AgentEgressVerdict = { verdict: 'allowed', violations: [] };

/**
 * The flow rule at the egresses of a run. Every refusal, and every allowed
 * flow that crosses a context, is audited with label ids and reasons.
 */
export class RunDiscretion {
  readonly agentEgressMode: AgentEgressMode;

  constructor(private readonly deps: RunDiscretionDeps = {}) {
    this.agentEgressMode = deps.agentEgressMode ?? DEFAULT_AGENT_EGRESS_MODE;
  }

  /**
   * §3 — an agent step is an agent egress: the step agent's grants must cover
   * every `source` label, and a `classification` label refuses, as for a
   * consultation. The run's context labels and scopes are asked where the
   * answer leaves the run, not here. A set that cannot be read refuses.
   */
  async checkAgentStep(labels: LabelSet, ref: RunEgressRef & { readonly agentSlug: string }): Promise<AgentEgressVerdict> {
    if (labels.labels.length === 0) return AGENT_EGRESS_ALLOWED;
    let granted: ReadonlySet<string>;
    try {
      granted = (await this.deps.grantedSystemsOf?.(ref.agentSlug)) ?? new Set<string>();
    } catch (err) {
      this.deps.log?.(`[conductor] grants of '${ref.agentSlug}' unreadable, none assumed: ${errorText(err)}`);
      granted = new Set<string>();
    }
    const checked = labels.labels.filter((label) => label.kind === 'source' || label.kind === 'classification');
    const decision = checkFlow(unionLabels(checked), {
      kind: 'agent',
      agentId: ref.agentSlug,
      grantedSystems: granted,
      readers: UNKNOWN_READERS,
    });
    const violations = [...violationSummary(decision), ...(holdsUnreadable(labels) ? [`context:${UNREADABLE_KEY}:unreadable`] : [])];
    if (violations.length === 0) {
      // #2890 — an allowed flow that crosses a context is audited too, like the other egresses.
      if (crossesContext(labels, undefined)) this.audit(ref, 'agent', ref.agentSlug, true, labels, []);
      return AGENT_EGRESS_ALLOWED;
    }
    const enforced = this.agentEgressMode === 'enforce';
    this.audit(ref, 'agent', ref.agentSlug, false, labels, enforced ? violations : [...violations, AUDIT_ONLY_MARKER]);
    return { verdict: enforced ? 'refused' : 'audit_only', violations };
  }

  /**
   * §3 — an action whose effect is `write` or undeclared is an integration
   * egress, checked before the tool runs; `read` and `none` are not checked.
   * `webhook.post` leaves the instance: an integration nobody declared.
   */
  async checkIntegration(
    labels: LabelSet,
    target: { readonly system: string; readonly effect: 'read' | 'write' | 'none' | 'unknown'; readonly declared: boolean },
    ref: RunEgressRef,
  ): Promise<FlowDecision> {
    if (labels.labels.length === 0) return { allowed: true };
    if (target.effect === 'read' || target.effect === 'none') {
      // ADR 0424 §10 — a scope label leaves with every tool call, a read included.
      const scoped = labels.labels.filter((label) => label.kind === 'access_scope');
      if (scoped.length === 0) return { allowed: true };
      return this.integrationDecision(unionLabels(scoped), target, ref);
    }
    return this.integrationDecision(labels, target, ref);
  }

  private async integrationDecision(
    labels: LabelSet,
    target: { readonly system: string; readonly declared: boolean },
    ref: RunEgressRef,
  ): Promise<FlowDecision> {
    const declaration = target.declared
      ? await this.deps.port?.declarationOf(target.system).catch(() => undefined)
      : undefined;
    const decision = checkFlow(labels, {
      kind: 'integration',
      system: target.system,
      ...(declaration ? { readership: declaration.readership } : {}),
    });
    if (!decision.allowed || crossesContext(labels, undefined)) {
      this.audit(ref, 'integration', target.system, decision.allowed, labels, violationSummary(decision));
    }
    return decision;
  }

  /** What a plugin's tool declared it does (`side_effects`); `unknown` without a port or a declaration. */
  toolEffectOf(system: string, toolName: string): 'read' | 'write' | 'none' | 'unknown' {
    try {
      return this.deps.port?.toolEffectOf?.(system, toolName) ?? 'unknown';
    } catch {
      return 'unknown';
    }
  }

  /** §2 — the label an action's result brings into the run: the system it came from. */
  async actionResultLabels(system: string): Promise<LabelSet> {
    const declaration = await this.deps.port?.declarationOf(system).catch(() => undefined);
    // The label a tool result gets inside a turn (`labelToolRead`).
    const label: DiscretionLabel = { kind: 'source', system, restricted: declaration?.sensitivity === 'restricted' };
    return { labels: [label] };
  }

  /** The people of an egress with their field rights, read now. A failing lookup grants no class. */
  async peopleTarget(
    readers: Readers,
    extra: { readonly contextKey?: string; readonly accessScopes?: AccessScopeAllowance } = {},
  ): Promise<PeopleEgressTarget> {
    let fieldClasses: FieldClassAllowance = NO_FIELD_CLASS;
    if (this.deps.fieldClassesOf) {
      try {
        fieldClasses = await this.deps.fieldClassesOf(readers);
      } catch (err) {
        this.deps.log?.(`[conductor] field rights of the readers unreadable, none assumed: ${errorText(err)}`);
      }
    }
    return { readers, fieldClasses, ...extra };
  }

  /** §5 — people egress (a `say`, a human step): may every reader know what the run carries? */
  checkPeople(labels: LabelSet, target: PeopleEgressTarget, ref: RunEgressRef): FlowDecision {
    if (labels.labels.length === 0) return { allowed: true };
    const decision = checkFlow(labels, {
      kind: 'people',
      ...(target.contextKey !== undefined ? { contextKey: target.contextKey } : {}),
      readers: target.readers,
      fieldClasses: target.fieldClasses ?? NO_FIELD_CLASS,
      ...(target.accessScopes ? { accessScopes: target.accessScopes } : {}),
    });
    if (!decision.allowed || crossesContext(labels, target.contextKey)) {
      this.audit(ref, 'people', target.contextKey ?? 'holders', decision.allowed, labels, violationSummary(decision));
    }
    return decision;
  }

  private audit(
    ref: RunEgressRef,
    egress: 'people' | 'agent' | 'integration',
    target: string,
    allowed: boolean,
    labels: LabelSet,
    violations: readonly string[],
  ): void {
    try {
      this.deps.port?.audit({
        runId: ref.runId,
        stepId: ref.stepId,
        ...(ref.agentSlug ? { agentSlug: ref.agentSlug } : {}),
        egress,
        target,
        allowed,
        labels: labelSummary(labels),
        violations,
      });
    } catch (err) {
      this.deps.log?.(`[conductor] discretion audit failed: ${errorText(err)}`);
    }
  }
}

/** A context label from another chat is in the set: the flow crosses a context. */
function crossesContext(labels: LabelSet, contextKey: string | undefined): boolean {
  return labels.labels.some((label) => label.kind === 'context' && label.key !== contextKey);
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

