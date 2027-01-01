import { isClassRef, type EffortLevel, type LlmProvider } from '@idaria/llm-provider';
import type { LocalHelperTool, ModelPolicy } from '@idaria/plugin-api';
import { ToolRefusalError } from '@idaria/plugin-api';

import { createCliHelper } from '../cliHelper.js';
import { LocalHelper } from '../localHelper.js';
import { helperEffortFor } from '../helperEffort.js';
import { resolveConfiguredModel, resolveModelIdForProvider } from './runModel.js';
import { sortBySpecName } from '../toolOrdering.js';
import type {
  McpManager} from '../mcp/mcpClient.js';
import {
  mcpToolToLocalHelperTool,
  type McpServerConfig,
  type McpToolDescriptor,
} from '../mcp/mcpClient.js';
import { helperToolProvider, recordHelperToolProvider } from '../privacyInternPolicy.js';
import {
  createDomainTool,
  type Askable,
  type DomainTool,
} from '../tools/domainQueryTool.js';

import type {
  SkillRow,
  HelperRow,
  ToolGrantRow,
} from './agentGraphStore.js';
import {
  HELPER_CONTRACT,
  helperDefaultModelRef,
  helperModelVerdict,
  helperToolName,
  helperToolNameConflicts,
  mcpGrantHeldBy,
} from './helperRules.js';
import type { KernelBuiltMarker } from '../kernelBuilt.js';

/**
 * Agent Builder P2/P4 — materialise an agent's DB-defined helpers into
 * agent runtime `DomainTool`s.
 *
 * #2050 — these are the agent's HELPERS (spec 2042 §5.2, §5.6): no
 * name or personality towards people, their output is the agent's own work, and
 * their envelope is a subset of the agent's (tools, model policy, budget). See
 * `helperRules.ts` for the shared rules.
 *
 * Each enabled `agent_helpers` row becomes a `LocalHelper` whose system
 * prompt is its skill body (or an inline override), running on its own model
 * with the tools granted to it (native tools resolved via the agent runtime's
 * registry, MCP tools via the `McpManager`). The helper is wrapped in a
 * `DomainTool` (`ask_<name>`) so the parent agent runtime can delegate to it by
 * tool name — the same mechanism plugin-provided domain agents use.
 *
 * Pure-ish factory: the only side effect is constructing `LocalHelper` /
 * MCP-tool closures. Unit-testable by passing a fake client + resolvers.
 */

export interface HelperGraph {
  readonly helpers: readonly HelperRow[];
  readonly toolGrants: readonly ToolGrantRow[];
  readonly skills: readonly SkillRow[];
}

export interface HelperToolDeps {
  readonly provider: LlmProvider;
  readonly defaultModel: string;
  readonly defaultMaxTokens: number;
  readonly defaultMaxIterations: number;
  /** `HELPER_EFFORT` — absent = no effort sent (`helperEffort.ts`). */
  readonly defaultEffort?: EffortLevel;
  /** #309 recursive Shape 3 — when the host provider is the subscription CLI,
   *  run each DB-defined helper through its own CliChatAgent instead of the
   *  in-process LocalHelper. Default false → byte-identical legacy path. */
  readonly hostIsCliProvider?: boolean;
  /** ADR 0447 rule 2 — the kernel's marker for the CLI helpers built here (kernel wiring only). */
  readonly markKernelBuilt?: KernelBuiltMarker;
  /** CLI model alias resolver (strip `-cli`). Required only when
   *  hostIsCliProvider is true; defaults to identity otherwise. */
  readonly cliModelAlias?: (model: string) => string;
  /**
   * #1085 — resolves the `claude` binary a CLI helper spawns, per turn.
   * Wired by the kernel (`helperToolHydration`) to its `resolveCliBin` rule;
   * absent ⇒ the bare name from PATH, the pre-#1085 behaviour.
   */
  readonly resolveCliBinary?: () => string;
  /** Resolves an MCP server id → connection config (for mcp tool grants). */
  readonly mcpServersById?: ReadonlyMap<string, McpServerConfig>;
  /** Shared MCP connection pool. Required to honour mcp tool grants. */
  readonly mcpManager?: McpManager;
  /** Resolves a native tool name → a helper-callable tool, if available. */
  readonly nativeTool?: (toolRef: string) => LocalHelperTool | undefined;
  /** Scan-verdict policy gate (epic #459 W1, issue #454): when it returns
   *  true for (serverId, toolName), the grant is NOT materialized into a
   *  callable tool — a high_risk/scan_failed verdict without a valid acknowledgement
   *  must not stay callable just because the grant predates the verdict. */
  readonly blockedMcpGrant?: (serverId: string, toolName: string) => boolean;
  /**
   * #1910 / #1917 — the discovered descriptor (description, input schema,
   * hints) of a granted MCP tool, so a helper's model sees the same tool the
   * agent does. `undefined` means the server no longer offers the tool, and
   * the grant is not materialised. Absent ⇒ a name-only descriptor.
   */
  readonly mcpDescriptor?: (serverId: string, toolName: string) => McpToolDescriptor | undefined;
  /**
   * #2050 — does the PARENT agent hold this granted capability right now?
   * Asked when the helper is built (a grant its agent lacks is never
   * materialised) and again on EVERY call of the helper's tool, so revoking
   * the agent's grant after materialisation removes the helper's access. The
   * kernel answers from the live registry, not from this build's snapshot.
   * Absent ⇒ native grants pass and an MCP grant needs an agent-level grant
   * for the same server and tool in `graph.toolGrants` (the snapshot).
   */
  readonly parentHolds?: (grant: ToolGrantRow) => boolean;
  /** #2050 — the parent agent's model policy; a helper model it does not
   *  allow is refused (`helperModelVerdict`). Absent ⇒ no policy check. */
  readonly parentModelPolicy?: ModelPolicy;
  /** #2050 — the parent agent's per-call output budget and step cap. A
   *  helper's own `maxTokens`/`maxIterations` never exceed them. */
  readonly parentBudget?: { readonly maxTokens: number; readonly maxIterations: number };
  /** #2050 — names of the parent's OTHER tools (plugin domain tools, native
   *  tools). A helper whose `ask_<name>` collides with one is not built. */
  readonly reservedToolNames?: ReadonlySet<string>;
  readonly log?: (msg: string) => void;
}

export function buildHelperDomainTools(
  graph: HelperGraph,
  deps: HelperToolDeps,
): DomainTool[] {
  const skillsById = new Map(graph.skills.map((s) => [s.id, s]));
  const grantsByHelper = new Map<string, ToolGrantRow[]>();
  for (const g of graph.toolGrants) {
    if (!g.helperId) continue;
    const list = grantsByHelper.get(g.helperId);
    if (list) list.push(g);
    else grantsByHelper.set(g.helperId, [g]);
  }

  const tools: DomainTool[] = [];
  const effortFor = helperEffortFor(deps.defaultEffort);
  const enabled = graph.helpers.filter((s) => s.status === 'enabled');
  // #2050 / #1796 — a tool name two helpers (or a helper and another tool of
  // the agent) share is refused for ALL of them, never first-wins: which row
  // the database returned first must not decide which helper silently runs.
  const conflicts = new Map(
    helperToolNameConflicts(enabled, deps.reservedToolNames ?? new Set()).map((c) => [
      c.helperId,
      c,
    ]),
  );
  const parentHolds = deps.parentHolds ?? snapshotParentHolds(graph.toolGrants, deps);
  const runProvider = deps.hostIsCliProvider ? 'claude-cli' : deps.provider?.id;
  const defaultModel = helperDefaultModelRef(
    deps.defaultModel,
    deps.parentModelPolicy,
    runProvider,
  );
  for (const sub of enabled) {
    const conflict = conflicts.get(sub.id);
    if (conflict) {
      deps.log?.(
        `helper tool: helper "${sub.name}" refused — its tool name "${conflict.toolName}" collides with ${
          conflict.withAgentTool ? 'another tool of this agent' : 'another helper of this agent'
        } (rename it in the Agent Builder)`,
      );
      continue;
    }
    const skill = sub.skillId ? skillsById.get(sub.skillId) : undefined;
    const modelVerdict = helperModelVerdict(sub.model, deps.parentModelPolicy, runProvider);
    if (!modelVerdict.allowed) {
      // #2050 — fail loud, never a silent drop: the helper stays a tool of
      // its agent and every call is refused with the reason, so the agent can
      // say why instead of acting as if it had no such helper. The Agent
      // Builder shows the same verdict on the helper (`helperOutOfService`).
      deps.log?.(`helper tool: helper "${sub.name}" out of service — ${modelVerdict.reason}`);
      tools.push(outOfServiceHelperTool(sub, skill?.description, modelVerdict.reason));
      continue;
    }

    const skillBody = skill?.body;
    const basePrompt =
      sub.systemPromptOverride?.trim() ||
      skillBody?.trim() ||
      'Answer the delegated question precisely using your available tools.';
    // #2050 — appended whatever the skill or override says: the helper answers
    // its agent, never a person, and never presents itself by name.
    const systemPrompt = `${basePrompt}\n\n${HELPER_CONTRACT}`;

    const subTools = resolveHelperTools(
      grantsByHelper.get(sub.id) ?? [],
      { ...deps, parentHolds },
    );

    // Resolve the picker-stored ref to the bare `modelId` — for the CLI branch
    // BEFORE the `-cli` strip, exactly like the agent runtime main model (issue
    // #296 BLOCKER). See `resolveCliHelperModel`.
    const subModel = deps.hostIsCliProvider
      ? (deps.cliModelAlias ?? ((model: string) => model))(
          resolveCliHelperModel(sub.model, defaultModel),
        )
      : resolveHelperModel(sub.model, { provider: deps.provider, defaultModel });
    // #1451 — both resolvers end in a raw tail, and the parent's default
    // (`HELPER_DEFAULT_MODEL`) is itself a class ref: with a provider that
    // serves no model in the registry, `class:balanced` used to be handed to
    // `LocalHelper`, which sends it RAW — a vendor 404 on every delegated
    // turn. Skipped like an unresolvable tool grant below: the agent runtime
    // keeps working, this one delegation target is simply not offered.
    if (isClassRef(subModel)) {
      // #2050 — fail loud like a model the policy refuses: the helper's tool
      // stays and says why on every call, instead of vanishing.
      const reason = `its model '${sub.model?.trim() || defaultModel}' does not resolve for the provider '${deps.provider?.id ?? 'unknown'}'`;
      deps.log?.(`helper tool: helper "${sub.name}" out of service — ${reason}`);
      tools.push(outOfServiceHelperTool(sub, skill?.description, reason));
      continue;
    }

    const agent: Askable = deps.hostIsCliProvider
      ? createCliHelper({
          name: sub.name,
          systemPrompt,
          model: subModel,
          tools: subTools,
          ...(deps.resolveCliBinary
            ? { resolveCliBinary: deps.resolveCliBinary }
            : {}),
          ...(deps.markKernelBuilt ? { markKernelBuilt: deps.markKernelBuilt } : {}),
        })
      : new LocalHelper({
          name: sub.name,
          provider: deps.provider,
          model: subModel,
          maxTokens: withinParent(sub.maxTokens ?? deps.defaultMaxTokens, deps.parentBudget?.maxTokens),
          maxIterations: withinParent(
            sub.maxIterations ?? deps.defaultMaxIterations,
            deps.parentBudget?.maxIterations,
          ),
          systemPrompt,
          tools: subTools,
          ...(effortFor !== undefined ? { effortFor } : {}),
        });

    tools.push({
      ...createDomainTool({
        name: helperToolName(sub.name),
        description: helperToolDescription(sub.name, skill?.description),
        agent,
        domain: `helper.${slugifyDomain(sub.name)}`,
      }),
      helper: { helperId: sub.id },
    });
  }
  return tools;
}

/**
 * #2050 — the tool of a helper whose model the agent's model policy does not
 * allow. Offered like the helper (same name and description), but every call
 * is refused with the reason, which reaches the agent's model unchanged
 * (`ToolRefusalError`), so a request for the helper ends in a clear message.
 */
function outOfServiceHelperTool(
  sub: { readonly id: string; readonly name: string },
  skillDescription: string | null | undefined,
  reason: string,
): DomainTool {
  const name = helperToolName(sub.name);
  return {
    ...createDomainTool({
      name,
      description: helperToolDescription(sub.name, skillDescription),
      agent: {
        ask: () =>
          Promise.reject(
            new ToolRefusalError(
              `The helper "${name}" is out of service: ${reason}. An administrator has to change its model in the Agent Builder; nothing ran.`,
            ),
          ),
      },
      domain: `helper.${slugifyDomain(sub.name)}`,
    }),
    helper: { helperId: sub.id },
  };
}

/** A helper's own budget, capped by its parent's (#2050). */
function withinParent(own: number, parent: number | undefined): number {
  return parent !== undefined && parent > 0 ? Math.min(own, parent) : own;
}

/**
 * The default subset rule when the caller wires no live check: native grants
 * pass (the kernel checks plugin assignment), an MCP grant needs an agent-level
 * grant for the same server and tool in the snapshot.
 */
function snapshotParentHolds(
  grants: readonly ToolGrantRow[],
  deps: Pick<HelperToolDeps, 'mcpServersById'>,
): (grant: ToolGrantRow) => boolean {
  return (grant) =>
    grant.toolKind !== 'mcp' ||
    (grant.mcpServerId !== null &&
      mcpGrantHeldBy(
        grants,
        grant.mcpServerId,
        grant.toolRef,
        deps.mcpServersById?.get(grant.mcpServerId)?.name,
      ));
}

/**
 * #2050 — a helper's tool checks, on every call, that its agent still holds
 * the capability. A refused call throws a `ToolRefusalError`: the helper's
 * model reads why, and nothing ran.
 */
function guardedByParent(
  tool: LocalHelperTool,
  grant: ToolGrantRow,
  parentHolds: (grant: ToolGrantRow) => boolean,
  log: ((msg: string) => void) | undefined,
): LocalHelperTool {
  const guarded: LocalHelperTool = {
    ...tool,
    handle: (input: unknown) => {
      if (!parentHolds(grant)) {
        log?.(
          `helper tool: "${tool.spec.name}" refused at call time — the agent no longer holds this capability`,
        );
        return Promise.reject(
          new ToolRefusalError(
            `The tool "${tool.spec.name}" is not available: the agent this helper works for does not hold it.`,
          ),
        );
      }
      return tool.handle(input);
    },
  };
  // #2858 — the Privacy Shield exempts a plugin-provided tool only for its
  // provider (#2511): the guard carries over the record of the tool it wraps.
  recordHelperToolProvider(guarded, helperToolProvider(tool));
  return guarded;
}

/**
 * Description of a helper delegation tool.
 *
 * Doubles as routing text: the agent runtime renders its Fach-Werkzeuge roster as
 * one `- \`name\`: description` line per domain tool, so this string is what the
 * model picks a helper by. The helper's name alone carries no domain
 * information; its skill description does, when the skill has one.
 *
 * #2050 — a helper is the agent's helper, never a named specialist:
 * the description says so and tells the parent's model to present the result
 * as its own work, so "according to <helper>" never reaches a person. The name
 * is therefore not part of the text; the tool name is enough to call it.
 *
 * Stays on a single line for that reason, and states the delegation contract —
 * the helper starts from an empty chat and answers exactly once, so
 * a question that leans on context the parent has will come back wrong.
 *
 * The skill description is administrator- or import-supplied text that lands in
 * the PARENT's system prompt and tool list, so it goes through
 * {@link skillDescriptionForRoster} first (#1219 review). The risk scan and
 * the skill's content hash cover it as well (`scanSkillForRisks`,
 * `computeSkillHash`).
 */
export function helperToolDescription(
  _name: string,
  skillDescription?: string | null,
): string {
  const scope = skillDescriptionForRoster(skillDescription);
  return [
    'Helper of this agent, not a colleague: hand it a focused part of your own work.',
    ...(scope ? [`Handles: ${scope}`] : []),
    'Its answer is your own work: use it in your reply without naming, quoting or' +
      ' crediting the helper.',
    'It sees none of this chat and cannot ask follow-up questions, so' +
      ' send one self-contained question and expect a single answer back.',
  ].join(' ');
}

/** Upper bound for a skill description in the roster: a routing hint, not a
 *  second system prompt smuggled into the parent's. */
export const MAX_ROSTER_SKILL_DESCRIPTION_CHARS = 300;

/**
 * Control and invisible format characters (zero-width, bidi overrides, BOM),
 * plus the characters that could break the roster line's framing: backticks
 * (the tool name sits in a code span) and angle brackets (tag-shaped text).
 */
const UNSAFE_ROSTER_CHARS = /[\p{Cc}\p{Cf}`<>]/gu;

/**
 * A skill description as it may enter the parent's roster: unsafe characters
 * replaced, whitespace collapsed to one line, capped at
 * {@link MAX_ROSTER_SKILL_DESCRIPTION_CHARS} (cut at a word boundary, marked
 * with `…`) and ending in punctuation. Undefined when nothing is left.
 */
export function skillDescriptionForRoster(
  description?: string | null,
): string | undefined {
  if (typeof description !== 'string') return undefined;
  const plain = description
    .replace(UNSAFE_ROSTER_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length === 0) return undefined;
  if (plain.length > MAX_ROSTER_SKILL_DESCRIPTION_CHARS) {
    const cut = plain.slice(0, MAX_ROSTER_SKILL_DESCRIPTION_CHARS - 1);
    const atWord = cut.replace(/\s+\S*$/, '');
    return `${(atWord.length > 0 ? atWord : cut).trimEnd()}…`;
  }
  return /[.!?]$/.test(plain) ? plain : `${plain}.`;
}

/**
 * Resolve a helper's persisted `model` ref to the active provider's concrete
 * bare `modelId` (issue #296 MAJOR 3). `LocalHelper` sends `model` RAW to the
 * provider adapter, exactly like the agent runtime main loop — so a picker-stored
 * provider-qualified id (`anthropic:claude-opus-4-8`) or alias (`opus`) would
 * 404 every delegated turn. Shares the resolver with the agent runtime path
 * (`resolveModelIdForProvider`); an empty / unknown / cross-provider ref
 * degrades to the parent's default model instead of 404ing. The CLI helper
 * path keeps its own alias scheme (`cliModelAlias`) and is not routed here.
 */
export function resolveHelperModel(
  ref: string | null | undefined,
  deps: Pick<HelperToolDeps, 'provider' | 'defaultModel'>,
): string {
  const providerId = deps.provider?.id;
  const picked = resolveConfiguredModel(ref, providerId);
  if (picked !== undefined) return picked;
  // The parent's default is itself a ref (a class ref since the catalog went
  // live-discovered) — resolve it the same way; a raw class ref must never
  // reach the wire.
  //
  // #1451 — the tail can still hand back a class ref when the provider serves
  // NO model in the registry (reachable: an administrator-typed, registry-unknown
  // `model` activates fine in that state). The caller
  // (`buildHelperDomainTools`) therefore skips a helper whose resolved
  // model is still a class ref rather than letting it reach the wire.
  return resolveConfiguredModel(deps.defaultModel, providerId) ?? deps.defaultModel;
}

/**
 * CLI-provider variant of `resolveHelperModel` (issue #296 BLOCKER). The CLI
 * helper runs the picked ref through `cliModelAlias` (which strips the `-cli`
 * suffix back to `opus`/`sonnet`/`haiku`), so the ref must first be resolved to
 * the bare CLI `modelId` — a picker-stored `claude-cli:opus-cli` must become
 * `opus-cli` (→ `opus`), NOT reach the strip raw (→ the invalid `claude-cli:opus`).
 *
 * Resolves against `claude-cli` explicitly (the caller is inside the
 * `hostIsCliProvider` branch and `deps.provider` may be absent on the hydrate
 * path). A ref that does not resolve under `claude-cli` — a legacy bare alias
 * (`opus`) or full vendor id — falls through untouched so `cliModelAlias`
 * handles it exactly as before; an empty ref inherits the parent default.
 * Mirrors the agent runtime main model's overlay resolution in `applyDiff`.
 */
export function resolveCliHelperModel(
  ref: string | null | undefined,
  defaultModel: string,
): string {
  return (
    (resolveModelIdForProvider(ref, 'claude-cli') ?? ref?.trim()) ||
    defaultModel
  );
}

/**
 * Exported for the W0-3 determinism test; production callers should go
 * through `buildHelperDomainTools`.
 */
export function resolveHelperTools(
  grants: readonly ToolGrantRow[],
  deps: HelperToolDeps,
): LocalHelperTool[] {
  const out: LocalHelperTool[] = [];
  const parentHolds = deps.parentHolds;
  const guard = (t: LocalHelperTool, g: ToolGrantRow): LocalHelperTool =>
    parentHolds ? guardedByParent(t, g, parentHolds, deps.log) : t;
  // #1939 — one tool per (kind, server, tool): a duplicated grant row (a second
  // canvas drop) used to become a second tool of the same name, which the
  // provider rejects for the whole helper.
  const seen = new Set<string>();
  for (const g of grants) {
    // #2050 — a grant the parent agent does not hold is never materialised.
    if (parentHolds && !parentHolds(g)) {
      deps.log?.(
        `helper tool: ${g.toolKind} grant "${g.toolRef}" refused — the agent itself does not hold it`,
      );
      continue;
    }
    if (g.toolKind === 'native') {
      if (seen.has(`native ${g.toolRef}`)) continue;
      seen.add(`native ${g.toolRef}`);
      const t = deps.nativeTool?.(g.toolRef);
      if (t) out.push(guard(t, g));
      else deps.log?.(`helper tool: native tool "${g.toolRef}" not resolvable — skipped`);
      continue;
    }
    // mcp
    if (!g.mcpServerId || !deps.mcpManager || !deps.mcpServersById) {
      deps.log?.(`helper tool: mcp grant "${g.toolRef}" missing manager/server — skipped`);
      continue;
    }
    const cfg = deps.mcpServersById.get(g.mcpServerId);
    if (!cfg) {
      deps.log?.(`helper tool: mcp server ${g.mcpServerId} not found — skipped`);
      continue;
    }
    const toolName = mcpToolNameFromRef(g.toolRef, cfg.name);
    const key = `mcp ${g.mcpServerId} ${toolName}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (deps.blockedMcpGrant?.(g.mcpServerId, toolName)) {
      deps.log?.(
        `helper tool: mcp tool "${toolName}" on "${cfg.name}" blocked by scan-verdict policy — skipped`,
      );
      continue;
    }
    const descriptor = deps.mcpDescriptor
      ? deps.mcpDescriptor(g.mcpServerId, toolName)
      : { name: toolName };
    if (descriptor === undefined) {
      deps.log?.(
        `helper tool: mcp tool "${toolName}" is no longer offered by "${cfg.name}" — skipped`,
      );
      continue;
    }
    out.push(guard(mcpToolToLocalHelperTool(deps.mcpManager, cfg, descriptor), g));
  }
  // W0-3 — sort by name. Grants arrive in `created_at` row order, so two
  // machines that were seeded at different times would hand the helper an
  // identical tool SET in a different sequence, defeating prompt caching on
  // the helper's own tool block for no behavioural gain.
  return sortBySpecName(out);
}

/** `toolRef` for an mcp grant is the tool name, optionally prefixed with
 *  "<serverName>:". #1948 — only that prefix is stripped: a tool name may
 *  itself contain `:`, and cutting at the first one made such a tool
 *  ungrantable. */
export function mcpToolNameFromRef(toolRef: string, serverName: string): string {
  const prefix = `${serverName}:`;
  return toolRef.startsWith(prefix) ? toolRef.slice(prefix.length) : toolRef;
}

/** Lowercase dotted-domain segment (matches PLUGIN_DOMAIN_REGEX once prefixed). */
function slugifyDomain(name: string): string {
  let s = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (s.length === 0) s = 'agent';
  if (!/^[a-z]/.test(s)) s = `a${s}`;
  return s;
}
