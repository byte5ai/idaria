/**
 * Spec 2042 §5.11 at the tool boundary:
 *
 * - **Entry:** a capability result carries the label of its source system
 *   (`restricted` when the administrator declared the system restricted) and, when
 *   the privacy shield let personal data through unmasked (an administrator
 *   bypass of a tool that declares personal fields, or of an MCP server), the
 *   classification `personal`.
 * - **Egress:** a call that may write data out is checked against the
 *   integration's declared readership BEFORE it runs. A refused call returns a
 *   structured refusal to the model; it never runs and is audited, with label
 *   ids only. What writes:
 *   - `write`: a declared `writeCapabilities` (#542), a manifest
 *     `capabilities[].side_effects: write`, or an MCP tool without
 *     `readOnlyHint` — checked against every label;
 *   - `read` / `none` (declared, or an MCP `readOnlyHint`) — not checked;
 *   - `unknown` (declared nothing) — like a write, checked against every
 *     label. Plugins may still ship tools without a declaration, bundled
 *     ones included: such a tool gets nothing from another chat unless that
 *     chat is readable by everyone or the administrator declared a readership
 *     within its readers.
 *   A `read` still sends its input out (a search query), so what the turn
 *   recalled from another chat can reach the system inside it. That is
 *   accepted: `read` means the call changes nothing there, not that nothing
 *   leaves.
 * A refusal names its reason codes and the system, so the trace shows the
 * administrator what to change; never a label key or any withheld content.
 */

import { turnContext } from '../turnContext.js';
import { checkFlow, violationSummary, type FlowDecision } from './flowRule.js';
import { EMPTY_LABEL_SET, labelSummary, unionLabels, UNKNOWN_READERS, type DiscretionLabel, type LabelSet, type Readers } from './labels.js';
import type { DiscretionPort, LabelSubjectKind } from './port.js';
import { addTurnLabels, currentDiscretion, labelsToKeep, resolvedTurnLabels } from './turnLabels.js';

/** What a tool declared it does to its system (`unknown`: nothing declared). */
export type ToolEffect = 'read' | 'write' | 'none' | 'unknown';

/** Which system a tool belongs to, and what calling it does there. */
export interface ToolSystem {
  /** Plugin id, or `mcp:<serverId>` for an MCP server's tool. */
  readonly system: string;
  /**
   * What the runtime knows from the tool itself (`writeCapabilities`, MCP
   * annotations). `unknown` is refined through the plugin's manifest
   * (`DiscretionPort.toolEffectOf`).
   */
  readonly effect: ToolEffect;
  /** A plugin's helper (domain tool): refined by the plugin's declarations as a whole. */
  readonly helper?: boolean;
  /** ADR 0424 — the tool's own access scope (`scope:<plugin>:<id>`), if any. */
  readonly scope?: string;
}

function effectOf(port: DiscretionPort | undefined, toolName: string, tool: ToolSystem): ToolEffect {
  if (tool.effect !== 'unknown') return tool.effect;
  if (tool.helper) return port?.pluginEffectOf?.(tool.system) ?? 'unknown';
  return port?.toolEffectOf?.(tool.system, toolName) ?? 'unknown';
}

/**
 * The refusal text the model gets, and the trace shows: the reason, never the
 * withheld content. With a refused decision it also names the reason codes
 * and the system, which is what an administrator needs to declare a readership.
 */
export function integrationRefusal(toolName: string, system?: string, decision?: FlowDecision): string {
  const text =
    `Error: \`${toolName}\` was not called. This turn holds information that may not be sent to ` +
    'that system (discretion: its declared readership does not cover where the information came from). ' +
    'Tell the user plainly that you cannot pass it on there, without quoting it.';
  if (system === undefined || !decision || decision.allowed) return text;
  const reasons = [...new Set(decision.violations.map((v) => v.reason))].sort();
  return `${text} Reason for the administrator: ${reasons.join(', ')} (system \`${system}\`).`;
}

/**
 * One log line per refused call: the tool, the system and the reason codes,
 * and the classification that was not accepted. A context or scope label is
 * never named: its key identifies a chat or a group of people.
 */
function logRefusedEgress(toolName: string, system: string, decision: FlowDecision): void {
  if (decision.allowed) return;
  const reasons = [...new Set(decision.violations.map((v) => v.reason))].sort();
  const classes = [
    ...new Set(
      decision.violations.flatMap((v) => (v.label.kind === 'classification' ? [`classification:${v.label.class}`] : [])),
    ),
  ].sort();
  console.warn(
    `[discretion] refused \`${toolName}\`: target=${system} reasons=${reasons.join(',')}` +
      (classes.length > 0 ? ` labels=${classes.join(',')}` : ''),
  );
}

/**
 * Check an outbound call before it runs. Returns the refusal text, or
 * undefined when the call may proceed. Outside a labelled turn: undefined.
 */
export async function guardIntegrationEgress(
  port: DiscretionPort | undefined,
  toolName: string,
  tool: ToolSystem | undefined,
): Promise<string | undefined> {
  const state = currentDiscretion();
  if (!state || !tool) return undefined;
  // ADR 0424 §10 — with a scope label in the turn every plugin and MCP tool
  // call leaves, whatever it declares it does: a read sends its input out as
  // a write sends its payload.
  const scopeRefusal = await guardScopeLabelEgress(port, toolName, tool, state.labels);
  if (scopeRefusal !== undefined) return scopeRefusal;
  const effect = effectOf(port, toolName, tool);
  if (effect === 'read' || effect === 'none') return undefined;
  // `write` and `unknown` alike: every label of the turn.
  const labels = await resolvedTurnLabels(state);
  const declaration = await port?.declarationOf(tool.system);
  const decision = checkFlow(labels, {
    kind: 'integration',
    system: tool.system,
    ...(declaration ? { readership: declaration.readership } : {}),
    ...(state.contextKey !== undefined ? { currentContextKey: state.contextKey } : {}),
  });
  const crossContext = labels.labels.some((l) => l.kind === 'context' && l.key !== state.contextKey);
  if (!decision.allowed || crossContext) {
    const ctx = turnContext.current();
    port?.audit({
      ...(ctx?.turnId ? { turnId: ctx.turnId } : {}),
      ...(ctx?.agentSlug ? { agentSlug: ctx.agentSlug } : {}),
      egress: 'integration',
      target: tool.system,
      allowed: decision.allowed,
      labels: labelSummary(labels),
      violations: violationSummary(decision),
    });
  }
  logRefusedEgress(toolName, tool.system, decision);
  return decision.allowed ? undefined : integrationRefusal(toolName, tool.system, decision);
}

/**
 * ADR 0424 §10 — the scope labels of the turn against a tool call. It passes
 * back into a tool of the declaring plugin registered with that same scope;
 * nowhere else (a system's declared readership is kept by knowledge-graph
 * ids, which no scope binding names, so it cannot be shown to hold a scope).
 */
async function guardScopeLabelEgress(
  port: DiscretionPort | undefined,
  toolName: string,
  tool: ToolSystem,
  labels: LabelSet,
): Promise<string | undefined> {
  const scoped = labels.labels.filter((label) => label.kind === 'access_scope');
  if (scoped.length === 0) return undefined;
  const declaration = await port?.declarationOf(tool.system).catch(() => undefined);
  const decision = checkFlow(unionLabels(scoped), {
    kind: 'integration',
    system: tool.system,
    ...(declaration ? { readership: declaration.readership } : {}),
    ...(tool.scope !== undefined ? { toolScope: tool.scope } : {}),
  });
  if (decision.allowed) return undefined;
  const ctx = turnContext.current();
  port?.audit({
    ...(ctx?.turnId ? { turnId: ctx.turnId } : {}),
    ...(ctx?.agentSlug ? { agentSlug: ctx.agentSlug } : {}),
    egress: 'integration',
    target: tool.system,
    allowed: false,
    labels: labelSummary(unionLabels(scoped)),
    violations: violationSummary(decision),
  });
  logRefusedEgress(toolName, tool.system, decision);
  return integrationRefusal(toolName, tool.system, decision);
}

/**
 * ADR 0424 §10 — the scope-label part of {@link guardIntegrationEgress}
 * alone, for dispatch paths that do not run the whole integration check
 * (the subscription-CLI loopback server).
 */
export async function guardScopeLabelsAtTool(
  port: DiscretionPort | undefined,
  toolName: string,
  tool: ToolSystem | undefined,
): Promise<string | undefined> {
  const state = currentDiscretion();
  if (!state || !tool) return undefined;
  return guardScopeLabelEgress(port, toolName, tool, state.labels);
}

/** Label what a tool call brought into the turn. */
export async function labelToolRead(
  port: DiscretionPort | undefined,
  tool: ToolSystem | undefined,
): Promise<void> {
  const state = currentDiscretion();
  if (!state || !tool) return;
  const declaration = await port?.declarationOf(tool.system).catch(() => undefined);
  const labels: DiscretionLabel[] = [
    { kind: 'source', system: tool.system, restricted: declaration?.sensitivity === 'restricted' },
  ];
  // The shield let personal data through for this turn (administrator bypass of
  // a tool that declares personal fields, or of an MCP server): the model saw
  // it unmasked. A handle that cannot tell counts every bypass (fail closed).
  const privacy = turnContext.current()?.privacyHandle;
  const sawPersonal =
    privacy?.hasBypassedPersonalData !== undefined
      ? privacy.hasBypassedPersonalData()
      : privacy?.hasBypassed?.() === true;
  if (sawPersonal) labels.push({ kind: 'classification', class: 'personal' });
  addTurnLabels(labels);
}

/** The refusal text the model gets for a memory write that would carry too much. */
export function memoryRefusal(): string {
  return (
    'Error: memory was not changed. This turn holds information from another chat ' +
    'that not everyone who can read this memory may know (discretion). Do not try to store it in other words.'
  );
}

/**
 * Spec 2042 §5.11 "Memory write" — may what this turn has read be written
 * into a memory tier read by `readers`? The turn's own chat always
 * passes into its own tiers; knowledge from elsewhere passes only when every
 * reader of the tier may know it. Returns the refusal, or undefined.
 * Outside a labelled turn: undefined.
 */
export async function guardMemoryEgress(
  port: DiscretionPort | undefined,
  readers: Readers,
  target: string,
): Promise<string | undefined> {
  const state = currentDiscretion();
  if (!state) return undefined;
  const labels = await resolvedTurnLabels(state);
  const decision = checkFlow(labels, {
    kind: 'memory',
    ...(state.contextKey !== undefined ? { contextKey: state.contextKey } : {}),
    readers,
  });
  const crossContext = labels.labels.some((l) => l.kind === 'context' && l.key !== state.contextKey);
  if (!decision.allowed || crossContext) {
    const ctx = turnContext.current();
    port?.audit({
      ...(ctx?.turnId ? { turnId: ctx.turnId } : {}),
      ...(ctx?.agentSlug ? { agentSlug: ctx.agentSlug } : {}),
      egress: 'memory',
      target,
      allowed: decision.allowed,
      labels: labelSummary(labels),
      violations: violationSummary(decision),
    });
  }
  return decision.allowed ? undefined : memoryRefusal();
}

/**
 * Spec 2042 §5.11 — a written subject (a memorable) keeps the active turn's
 * labels, plus `extra`. Outside a labelled turn, or with nothing to keep:
 * nothing. Never throws; a failure is logged (the subject stays unlabelled).
 */
export async function labelSubjectWithTurn(
  port: DiscretionPort | undefined,
  kind: LabelSubjectKind,
  id: string,
  agentSlug: string,
  extra: readonly DiscretionLabel[] = [],
): Promise<void> {
  const state = currentDiscretion();
  if (!port || !state) return;
  const labels = unionLabels(await labelsToKeep(state), extra);
  if (labels.labels.length === 0) return;
  await port.persistLabels(kind, id, agentSlug, labels).catch((err: unknown) => {
    console.error(`[discretion] persisting the labels of ${kind} ${id} failed:`, err);
  });
}

/**
 * Spec 2042 §5.11 — reusing written subjects (recalled turns, memorables,
 * processes) adds the labels they kept to the active turn. A lookup failure
 * fails closed: the turn gets a label nobody is known to be allowed to read,
 * so nothing of it can flow outside this chat. Never throws.
 * Returns the union of what was added (empty when nothing was, or on failure).
 */
export async function labelTurnWithSubjects(
  port: DiscretionPort | undefined,
  kind: LabelSubjectKind,
  ids: readonly string[],
): Promise<LabelSet> {
  if (!port || ids.length === 0 || !currentDiscretion()) return EMPTY_LABEL_SET;
  try {
    const found = await port.labelsOf(kind, ids);
    for (const labels of found.values()) addTurnLabels(labels);
    return unionLabels(...found.values());
  } catch (err) {
    console.error(`[discretion] ${kind} label lookup failed — labelling the turn unreadable:`, err);
    addTurnLabels([{ kind: 'context', key: 'unreadable', readers: UNKNOWN_READERS }]);
    return EMPTY_LABEL_SET;
  }
}

/**
 * #2198 — add `labels` to what a subject keeps: atomically through the
 * port's `mergeLabels`, else read, union and persist. Throws what the port
 * throws.
 */
export async function mergeSubjectLabels(
  port: DiscretionPort,
  kind: LabelSubjectKind,
  id: string,
  agentSlug: string,
  labels: LabelSet,
): Promise<void> {
  if (port.mergeLabels) {
    await port.mergeLabels(kind, id, agentSlug, labels);
    return;
  }
  const existing = (await port.labelsOf(kind, [id])).get(id);
  await port.persistLabels(kind, id, agentSlug, existing ? unionLabels(existing, labels) : labels);
}

/**
 * Spec 2042 §5.11 / #2198 — a subject written again (an edited process)
 * keeps what it kept and gains the active turn's labels, atomically where
 * the port can. Outside a labelled turn, or with nothing to add: nothing.
 * Never throws; a failure is logged.
 */
export async function mergeSubjectWithTurn(
  port: DiscretionPort | undefined,
  kind: LabelSubjectKind,
  id: string,
  agentSlug: string,
): Promise<void> {
  const state = currentDiscretion();
  if (!port || !state) return;
  const labels = await labelsToKeep(state);
  if (labels.labels.length === 0) return;
  await mergeSubjectLabels(port, kind, id, agentSlug, labels).catch((err: unknown) => {
    console.error(`[discretion] adding to the labels of ${kind} ${id} failed:`, err);
  });
}
