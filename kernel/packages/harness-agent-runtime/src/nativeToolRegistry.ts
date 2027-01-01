/**
 * Agent-runtime-native tool registry.
 *
 * Mirrors the existing DomainTool hot-register pattern (registerDomainTool /
 * unregisterDomainTool on the agent runtime) for the **second** tool class:
 * agent-runtime-native tools (memory, query_knowledge_graph, render_diagram,
 * ask_user_choice, …). These are the tools the top-level AgentRuntime calls
 * directly — never delegated to a helper.
 *
 * v2: entries can carry `{spec, handler, promptDoc, attachmentSink}`. Two
 * registration flavors coexist during the plugin-extraction transition:
 *   - **Name-only**: `register(name)` — marker that the agent runtime's own
 *     hardcoded dispatch knows this tool (memory, knowledge_graph, …). No
 *     handler stored; the agent runtime's `if (name === X)` branch still
 *     handles dispatch, and buildSystemPrompt picks up the doc from its own
 *     hardcoded template.
 *   - **Full**: `register(name, { handler, spec, promptDoc, attachmentSink })`
 *     — contributed by a plugin. The agent runtime routes dispatch through
 *     the stored handler, appends the promptDoc (if any) to the tool-list
 *     section, and drains the attachmentSink at turn end.
 *
 * Plugins always use the full form. Kernel-internal code may still use the
 * marker form until the specific tool migrates to plugin-contributed.
 */

import { scopedToolHandler } from './toolAccessScope.js';
import type {
  NativeToolAttachmentSink,
  NativeToolHandler,
  NativeToolSpec,
  ToolPIIField,
  WriteCapability,
} from '@idaria/plugin-api';

import { conductorOnlyHandler } from './conductorOnlyGate.js';

export interface NativeToolRegistration {
  readonly name: string;
  /** Present iff the tool was registered with a handler (plugin-contributed
   *  or kernel-refactored to full form). Absent for marker-only kernel
   *  registrations; dispatch falls through to the hardcoded branches. */
  readonly handler?: NativeToolHandler;
  /**
   * ADR 0424 — the access scope (local id of `agentId`'s declaration) the
   * tool needs. When set, `handler` is the registry's checking wrapper
   * (`scopedToolHandler`), never the plugin's handler itself.
   */
  readonly accessScope?: string;
  /** Canonical spec for the system-prompt tool list. Required whenever
   *  handler is present. */
  readonly spec?: NativeToolSpec;
  /** Optional system-prompt doc block, spliced into the tool-list section. */
  readonly promptDoc?: string;
  /** Optional per-turn attachment collector; drained after each turn. */
  readonly attachmentSink?: NativeToolAttachmentSink;
  /**
   * OB-77 (Palaia Phase 8) — Domain bucket for Nudge-Pipeline multi-domain
   * detection. Set by the kernel at registration time: spec.domain wins
   * (per-spec override), else the plugin's manifest domain (`ctx.domain`),
   * else `unknown.<plugin-id>` fallback. Always present for full
   * registrations; absent for marker-only kernel entries (memory,
   * query_knowledge_graph etc. are meta-tools that intentionally don't
   * count toward multi-domain triggers).
   */
  readonly domain?: string;
  /**
   * Slice 2.5 — originating plugin's agent-id (manifest `identity.id`).
   * Set by the `ToolsAccessor.register` shim in pluginContext at
   * registration time. Used by the agent runtime dispatch hook to attribute
   * a bypass receipt entry. Absent for marker-only kernel registrations.
   */
  readonly agentId?: string;
  /**
   * #1598 — the ONE agent runtime (its `agentId`/slug) this tool belongs to,
   * for tools an agent runtime registers for itself in this kernel-wide
   * registry (deferred helper tools). Every other agent runtime neither
   * sees nor runs it. Absent = not agent-runtime-owned.
   */
  readonly agentScope?: string;
  /**
   * Slice 2.5 — closure that reads the originating plugin's runtime
   * config, scoped to the plugin's own ConfigAccessor chain (same one
   * the plugin sees via `ctx.config.get(key)`). Used by the agent runtime
   * dispatch hook to resolve `_privacy_mode` / `_privacy_bypass_scopes`
   * at dispatch time so the administrator's choice takes effect immediately
   * without restart. Absent for marker-only kernel registrations.
   */
  readonly readConfig?: (key: string) => unknown | undefined;
  /**
   * #542 prerequisite — the tool's declared write capabilities, i.e. the
   * assertion "dispatching me may MUTATE data".
   *
   * This is the carrier the `WriteCapability` contract was always meant to land
   * on. `plugin-api`'s `pluginContext.ts` notes that the annotation deliberately
   * does NOT go on `NativeToolSpec`, because the whole spec is forwarded verbatim
   * into the Anthropic tools list and unknown fields are rejected there — it
   * belongs on "a non-model-facing carrier (manifest annotation / registration
   * metadata)". This registration IS that carrier.
   *
   * Read by `ToolDispatchService` to decide whether a dispatch needs at-most-once
   * protection. Absent or empty ⇒ treated as read-only: no idempotency dedupe,
   * and the MCP transient-retry mitigation stays fully in force. A plugin that
   * mutates data MUST declare this or it forfeits duplicate-write protection.
   */
  readonly writeCapabilities?: readonly WriteCapability[];
  /** Spec 2042 §5.10 — the PII fields of the tool's result
   *  (`ToolRegistrationOptions.piiFields`), handed to the Privacy Shield with
   *  every interned result of this tool. */
  readonly piiFields?: readonly ToolPIIField[];
  /** ADR 0430 — result columns the plugin declares not personal
   *  (`ToolRegistrationOptions.nonPersonalFields`). A proposal for the
   *  field-classification page only; the Privacy Shield never reads it. */
  readonly nonPersonalFields?: readonly string[];
  /** ADR 0494 — the plugin declares that the tool returns public information
   *  only (`ToolRegistrationOptions.publicResults`). Read only where a result
   *  passed the Privacy Shield raw. */
  readonly publicResults?: boolean;
  /** #2338 / ADR-0299 — the effect the plugin declared at registration
   *  (`ToolRegistrationOptions.sideEffects`); wins over the manifest. */
  readonly sideEffects?: 'read' | 'write' | 'none';
  /**
   * #2319 — the discretion system (Spec 2042 §5.11) a KERNEL tool reaches.
   * Without it a kernel tool belongs to no system and skips the integration
   * egress check and read labelling; with it the tool is checked like an
   * integration (`AgentRuntime.toolSystemOf`), with `sideEffects` as its
   * effect. A function derives the system from the call's input (the
   * credential broker: one system per named credential, so data read through
   * one credential is checked before it leaves through another). Ignored for
   * plugin tools (`agentId` wins).
   */
  readonly kernelSystem?: string | ((input: unknown) => string);
  /**
   * #2319 — only the model's tool loop may dispatch this tool. A plugin's
   * `ctx.tools.invoke` is refused, because that path skips the Privacy
   * Shield and the dispatch guards while the ambient turn would still name
   * the agent and the person.
   */
  readonly modelDispatchOnly?: boolean;
  /**
   * ADR-0423 — the manifest capability declares `conductor_only: true`: the
   * tool runs only as the action of a Conductor step. Stamped by the kernel
   * from the manifest of the registering plugin. Such an entry is hidden from
   * every ordinary lookup of the registry and its `handler` is the gate of
   * `conductorOnlyGate.ts`; only {@link NativeToolRegistry.getAction} finds it.
   */
  readonly conductorOnly?: boolean;
  /**
   * #1346 — per-turn availability (`ToolRegistrationOptions.isAvailable`).
   * Read through {@link isOfferedThisTurn}, never directly. Absent ⇒ offered.
   */
  readonly isAvailable?: () => boolean;
}

/** Predicates that already threw once — warned about once, not per round. */
const warnedPredicates = new WeakSet<() => boolean>();

/**
 * #1346 — should this registration be ADVERTISED on the current turn?
 *
 * Gates the tool list and the prompt docs, never dispatch. Must be called
 * inside the turn scope so the predicate can read per-turn state. A predicate
 * that throws hides the tool: offering a tool whose availability could not
 * be established is exactly the failed round-trip this gate exists to avoid.
 * It is not silent, though: the first throw per predicate is logged, so a
 * plugin whose tool vanished from every turn leaves a trace.
 */
export function isOfferedThisTurn(
  entry: Pick<NativeToolRegistration, 'isAvailable'> & { readonly name?: string },
): boolean {
  const predicate = entry.isAvailable;
  if (!predicate) return true;
  try {
    return predicate();
  } catch (err) {
    if (!warnedPredicates.has(predicate)) {
      warnedPredicates.add(predicate);
      console.warn(
        `[native-tools] isAvailable for '${entry.name ?? '<unnamed>'}' threw — tool hidden: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    return false;
  }
}

export interface NativeToolRegistrationOptions {
  handler: NativeToolHandler;
  spec: NativeToolSpec;
  promptDoc?: string;
  attachmentSink?: NativeToolAttachmentSink;
  /** OB-77 — see `NativeToolRegistration.domain`. Resolved by the kernel
   *  before calling `register`. */
  domain?: string;
  /** Slice 2.5 — see `NativeToolRegistration.agentId`. Set by
   *  `ToolsAccessor.register` from the activating plugin's context. */
  agentId?: string;
  /** #1598 — see `NativeToolRegistration.agentScope`. */
  agentScope?: string;
  /** Slice 2.5 — see `NativeToolRegistration.readConfig`. Set by
   *  `ToolsAccessor.register` as `(k) => config.get(k)`. */
  readConfig?: (key: string) => unknown | undefined;
  /** #542 — see `NativeToolRegistration.writeCapabilities`. */
  writeCapabilities?: readonly WriteCapability[];
  /** Spec 2042 §5.10 — see `NativeToolRegistration.piiFields`. */
  piiFields?: readonly ToolPIIField[];
  /** ADR 0430 — see `NativeToolRegistration.nonPersonalFields`. */
  nonPersonalFields?: readonly string[];
  /** ADR 0494 — see `NativeToolRegistration.publicResults`. */
  publicResults?: boolean;
  /** #2338 — see `NativeToolRegistration.sideEffects`. */
  sideEffects?: 'read' | 'write' | 'none';
  /** #2319 — see `NativeToolRegistration.kernelSystem`. */
  kernelSystem?: string | ((input: unknown) => string);
  /** #2319 — see `NativeToolRegistration.modelDispatchOnly`. */
  modelDispatchOnly?: boolean;
  /** ADR-0423 — see `NativeToolRegistration.conductorOnly`. Set by the kernel only. */
  conductorOnly?: boolean;
  /** #1346 — see `NativeToolRegistration.isAvailable`. */
  isAvailable?: () => boolean;
  /** ADR 0424 — see `NativeToolRegistration.accessScope`. Needs `agentId`. */
  accessScope?: string;
}

/**
 * Options for the handler-only registration path. Used by plugins that
 * ship a handler for a tool whose wire-spec the kernel emits itself — the
 * canonical case today is the Anthropic-native `memory` tool, which uses
 * `{type: 'memory_20250818', name: 'memory'}` rather than the generic
 * `{name, description, input_schema}` shape.
 */
export interface NativeToolHandlerRegistrationOptions {
  handler: NativeToolHandler;
  promptDoc?: string;
  attachmentSink?: NativeToolAttachmentSink;
  /** Issue #474 (round 8) — see `NativeToolRegistration.agentId`. Set by
   *  `ToolsAccessor.registerHandler` from the activating plugin's context,
   *  mirroring `NativeToolRegistrationOptions.agentId` on the `register()`
   *  path. Absent for a genuinely kernel-internal `registerHandler()` call —
   *  such an entry stays always-available, matching `register()`'s
   *  kernel-internal (marker-only) convention. */
  agentId?: string;
  /** #542 — see `NativeToolRegistration.writeCapabilities`. Honoured on this
   *  path too: a handler-only registration is dispatchable by name, so it needs
   *  the same duplicate-write protection as a `register()`-contributed tool. */
  writeCapabilities?: readonly WriteCapability[];
  /** Spec 2042 §5.10 — see `NativeToolRegistration.piiFields`. */
  piiFields?: readonly ToolPIIField[];
  /** ADR 0430 — see `NativeToolRegistration.nonPersonalFields`. */
  nonPersonalFields?: readonly string[];
  /** ADR 0494 — see `NativeToolRegistration.publicResults`. */
  publicResults?: boolean;
  /** #2338 — see `NativeToolRegistration.sideEffects`. */
  sideEffects?: 'read' | 'write' | 'none';
  /** ADR-0423 — see `NativeToolRegistration.conductorOnly`. Set by the kernel only. */
  conductorOnly?: boolean;
  /** #1346 — see `NativeToolRegistration.isAvailable`. Gates the promptDoc
   *  on this path (there is no spec to hide). */
  isAvailable?: () => boolean;
  /** ADR 0424 — see `NativeToolRegistration.accessScope`. Needs `agentId`. */
  accessScope?: string;
}

/**
 * ADR 0424 §8 — the handler the registry hands out. A tool with an access
 * scope gets the checking wrapper; the plugin's handler itself is never
 * stored, so no caller can reach it without the check.
 */
function guardedHandler(
  name: string,
  options: { readonly handler: NativeToolHandler; readonly accessScope?: string; readonly agentId?: string },
): NativeToolHandler {
  if (options.accessScope === undefined) return options.handler;
  if (!options.agentId) {
    throw new Error(`NativeToolRegistry: '${name}' names an access scope but no owning plugin`);
  }
  return scopedToolHandler(options.agentId, options.accessScope, name, options.handler);
}

/** ADR-0423 — a `conductor_only` handler is stored behind the gate, never bare. */
function gatedHandler(
  name: string,
  options: { readonly handler: NativeToolHandler; readonly agentId?: string; readonly conductorOnly?: boolean },
): NativeToolHandler {
  return options.conductorOnly === true ? conductorOnlyHandler(name, options.agentId, options.handler) : options.handler;
}

/**
 * What the registry stores: the access-scope check (ADR 0424) inside the
 * `conductor_only` gate (ADR-0423). Neither is ever stored bare.
 */
function storedHandler(
  name: string,
  options: {
    readonly handler: NativeToolHandler;
    readonly agentId?: string;
    readonly accessScope?: string;
    readonly conductorOnly?: boolean;
  },
): NativeToolHandler {
  return gatedHandler(name, { ...options, handler: guardedHandler(name, options) });
}

/**
 * #3350 — a tool name is already registered. Names the holder (`agentId`, or
 * the kernel) so the administrator sees which plugin to remove; the activation
 * classifier reads it by `name` as `tool_name_conflict`.
 */
export class ToolNameConflictError extends Error {
  constructor(
    readonly toolName: string,
    readonly ownerId: string | undefined,
  ) {
    super(
      `NativeToolRegistry: duplicate native-tool name '${toolName}' — already registered by ` +
        (ownerId !== undefined ? `plugin '${ownerId}'; two plugins cannot use the same tool name` : 'the kernel'),
    );
    this.name = 'ToolNameConflictError';
  }
}

export class NativeToolRegistry {
  private readonly entries = new Map<string, NativeToolRegistration>();

  /**
   * Marker-only registration (kernel path). Throws on duplicate.
   */
  register(name: string): () => void;
  /**
   * Full registration with handler + spec. Use from plugins or when a
   * kernel tool is refactored to self-register. Throws on duplicate.
   */
  register(name: string, options: NativeToolRegistrationOptions): () => void;
  register(
    name: string,
    options?: NativeToolRegistrationOptions,
  ): () => void {
    const taken = this.entries.get(name);
    if (taken) throw new ToolNameConflictError(name, taken.agentId);
    const entry: NativeToolRegistration = options
      ? {
          name,
          handler: storedHandler(name, options),
          spec: options.spec,
          ...(options.accessScope !== undefined ? { accessScope: options.accessScope } : {}),
          ...(options.promptDoc !== undefined
            ? { promptDoc: options.promptDoc }
            : {}),
          ...(options.attachmentSink
            ? { attachmentSink: options.attachmentSink }
            : {}),
          ...(options.domain !== undefined ? { domain: options.domain } : {}),
          ...(options.agentId !== undefined ? { agentId: options.agentId } : {}),
          ...(options.agentScope !== undefined
            ? { agentScope: options.agentScope }
            : {}),
          ...(options.readConfig !== undefined
            ? { readConfig: options.readConfig }
            : {}),
          ...(options.writeCapabilities !== undefined
            ? { writeCapabilities: options.writeCapabilities }
            : {}),
          ...(options.piiFields !== undefined ? { piiFields: options.piiFields } : {}),
          ...(options.nonPersonalFields !== undefined ? { nonPersonalFields: options.nonPersonalFields } : {}),
          ...(options.publicResults === true ? { publicResults: true } : {}),
          ...(options.sideEffects !== undefined ? { sideEffects: options.sideEffects } : {}),
          ...(options.kernelSystem !== undefined ? { kernelSystem: options.kernelSystem } : {}),
          ...(options.modelDispatchOnly === true ? { modelDispatchOnly: true } : {}),
          ...(options.conductorOnly === true ? { conductorOnly: true } : {}),
          ...(options.isAvailable !== undefined
            ? { isAvailable: options.isAvailable }
            : {}),
        }
      : { name };
    this.entries.set(name, entry);
    return () => {
      // Only this registration: a later one under the same name stays.
      if (this.entries.get(name) === entry) this.entries.delete(name);
    };
  }

  /**
   * Handler-only registration. Used for tools whose spec the kernel emits
   * itself (e.g. `memory_20250818`). The registry stores the handler,
   * promptDoc, attachmentSink, and (Issue #474 round 8) `agentId` —
   * dispatch finds the handler by name but the system-prompt tool list
   * picks up `spec` only from full registrations, so this entry never
   * contributes an `input_schema` tool. `agentId` still flows through the
   * exact same `isToolAvailable(agentId)` gate `register()`-contributed
   * entries use, so a plugin-originated `registerHandler()` tool cannot
   * bypass the readiness gate just because it took this path instead of
   * `register()`. Throws on duplicate.
   */
  registerHandler(
    name: string,
    options: NativeToolHandlerRegistrationOptions,
  ): () => void {
    const taken = this.entries.get(name);
    if (taken) throw new ToolNameConflictError(name, taken.agentId);
    const entry: NativeToolRegistration = {
      name,
      handler: storedHandler(name, options),
      ...(options.accessScope !== undefined ? { accessScope: options.accessScope } : {}),
      ...(options.promptDoc !== undefined
        ? { promptDoc: options.promptDoc }
        : {}),
      ...(options.attachmentSink
        ? { attachmentSink: options.attachmentSink }
        : {}),
      ...(options.agentId !== undefined ? { agentId: options.agentId } : {}),
      ...(options.writeCapabilities !== undefined
        ? { writeCapabilities: options.writeCapabilities }
        : {}),
      ...(options.piiFields !== undefined ? { piiFields: options.piiFields } : {}),
      ...(options.nonPersonalFields !== undefined ? { nonPersonalFields: options.nonPersonalFields } : {}),
      ...(options.publicResults === true ? { publicResults: true } : {}),
      ...(options.sideEffects !== undefined ? { sideEffects: options.sideEffects } : {}),
      ...(options.conductorOnly === true ? { conductorOnly: true } : {}),
      ...(options.isAvailable !== undefined
        ? { isAvailable: options.isAvailable }
        : {}),
    };
    this.entries.set(name, entry);
    return () => {
      // Only this registration: a later one under the same name stays.
      if (this.entries.get(name) === entry) this.entries.delete(name);
    };
  }

  /**
   * Drop every tool a plugin registered. The kernel calls it when a plugin's
   * activation FAILS after it already registered tools, and when a plugin
   * deactivates: an activation that threw never returned a handle, so nothing
   * would run the plugin's own disposers, and the next attempt would fail with
   * "duplicate native-tool name" instead of the real error (or of working).
   * Returns the names removed. Kernel-registered tools (no owner) are untouched.
   */
  unregisterBySource(agentId: string): string[] {
    const removed: string[] = [];
    for (const [name, entry] of this.entries) {
      if (entry.agentId === agentId) {
        this.entries.delete(name);
        removed.push(name);
      }
    }
    return removed;
  }

  /**
   * ADR-0423 — every ordinary lookup below sees only what an agent, a plugin,
   * a canvas or a tool server may reach: a `conductor_only` entry is not
   * there. The Conductor's action path uses {@link getAction}.
   */
  private visible(name: string): NativeToolRegistration | undefined {
    const entry = this.entries.get(name);
    return entry?.conductorOnly === true ? undefined : entry;
  }

  private visibleEntries(): NativeToolRegistration[] {
    return Array.from(this.entries.values()).filter((e) => e.conductorOnly !== true);
  }

  has(name: string): boolean {
    return this.visible(name) !== undefined;
  }

  /** Name-only list — kept for API compatibility with the v1 consumer in
   *  the agent runtime's existing dispatch bookkeeping. */
  list(): readonly string[] {
    return this.visibleEntries().map((e) => e.name);
  }

  /** Full entry for a given name, or undefined (also for a `conductor_only` tool). */
  get(name: string): NativeToolRegistration | undefined {
    return this.visible(name);
  }

  /**
   * ADR-0423 — the entry for a Conductor action step, `conductor_only` tools
   * included. Kernel code of the run executor only; its handler still runs
   * the plugin's code only inside that step's action scope.
   */
  getAction(name: string): NativeToolRegistration | undefined {
    return this.entries.get(name);
  }

  /**
   * ADR-0423 — every registered name, `conductor_only` tools included: for a
   * check whether a new name is still free (the Builder's collision lint).
   */
  allNames(): readonly string[] {
    return Array.from(this.entries.keys());
  }

  /** ADR-0423 — is `name` registered as a `conductor_only` tool? */
  isConductorOnly(name: string): boolean {
    return this.entries.get(name)?.conductorOnly === true;
  }

  /**
   * OB-77 — domain lookup for the Nudge-Pipeline ToolTrace builder. Returns
   * `undefined` for unknown names AND for marker-only kernel meta-tools
   * (memory, query_knowledge_graph, ask_user_choice, suggest_follow_ups)
   * that intentionally don't carry a domain.
   */
  getDomain(name: string): string | undefined {
    return this.visible(name)?.domain;
  }

  /**
   * Slice 2.5 — originating-plugin lookup for the agent runtime's privacy
   * dispatch hook. Returns the agent-id (manifest `identity.id`) of the
   * plugin that contributed this tool, or `undefined` for marker-only
   * kernel entries.
   */
  getAgentId(name: string): string | undefined {
    return this.visible(name)?.agentId;
  }

  /** All entries, in registration order. */
  listEntries(): readonly NativeToolRegistration[] {
    return this.visibleEntries();
  }

  /** Entries that carry a handler (registered with full options). */
  listWithHandler(): readonly NativeToolRegistration[] {
    return this.visibleEntries().filter((e) => !!e.handler);
  }
}
