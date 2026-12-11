/**
 * Spec 2042 §5.4 / ADR-0018 — the run of a consulted agent B on behalf of A.
 *
 * The kernel runs B's ordinary `ChatAgent.chat()` inside this scope; B's
 * agent runtime reads it at every tool offer and dispatch and narrows the turn
 * to the consultation envelope:
 *  - tools only from plugins in `allowedPluginIds` (the grant's allowed
 *    capabilities ∩ B's grants ∩ A's grants, computed by the kernel);
 *  - no kernel tools that act or read on their own (memory writes, calendar,
 *    choice cards, follow-ups, chat roster), no `consult` (depth 1);
 *  - `memoryAccess: 'discreet'`: recall and the knowledge graph only, and only
 *    when B runs `members` context memory with A's audience; `'none'`: none.
 *
 * A module-private store (like the engine-turn scope, #2662): the kernel loads
 * this package once; a second copy sees no consultation run (fail closed).
 */

import { AsyncLocalStorage } from 'node:async_hooks';

import type { LabelSet, Readers } from '../discretion/labels.js';

export type ConsultationMemoryAccess = 'none' | 'discreet';

export interface ConsultationRunScope {
  /** B: the consulted agent, whose agent runtime the narrowing applies to. */
  readonly agentSlug: string;
  /** A: the consulting agent. */
  readonly fromAgentSlug: string;
  readonly fromTurnId: string;
  /**
   * ADR 0376 — A's turn in the list of running turns (`liveTurns`), taken by
   * the broker when A asks. Absent when A's turn is not listed.
   */
  readonly askedByTurn?: string;
  readonly callId: string;
  /** Plugin ids (or `mcp:<serverId>`) whose tools B may use in this run. */
  readonly allowedPluginIds: ReadonlySet<string>;
  readonly memoryAccess: ConsultationMemoryAccess;
  /**
   * Spec 2042 §5.11 — what A's turn had read when it asked: B's turn starts
   * with these labels, so nothing A may not send somewhere can leave through
   * B (an integration write of B is checked against A's labels too).
   */
  readonly initialLabels?: LabelSet;
  /**
   * ADR-0431 — the labels of A's turn that B's run does not start with (the
   * context labels of other conversations, for a team member that can write).
   * B's egress checks do not see them; everything B's run stores keeps them.
   */
  readonly keptLabels?: LabelSet;
  /**
   * Who reads A's conversation. B answers into that room (it runs with A's
   * origin but carries no sender), so its label of the conversation carries
   * A's readers: resolving the room itself gives `unknown`, which would stick
   * to A's label of the conversation and refuse every later recall from it.
   */
  readonly readers: Readers;
  /**
   * Filled by B's agent runtime when its turn ends: the turn's label set
   * (everything B read, its conversation included) and B's answer as its
   * model wrote it, before the privacy shield restored values for the user
   * (the `redacted` disclosure view).
   */
  readonly result: ConsultationRunResult;
}

export interface ConsultationRunResult {
  labels?: LabelSet;
  wireAnswer?: string;
  /**
   * ADR-0387 item 13 — true only when B's shield vouched that the wire answer
   * holds none of its surrogates (a surrogate amount or date reads like a
   * real figure). Anything else: A's model does not read the wording.
   */
  wireSurrogateFree?: boolean;
  /** True when B's turn ran with a privacy shield (the wire answer is masked). */
  shielded?: boolean;
  /**
   * Set by the broker when B's deadline passed: B's run cannot be aborted,
   * so from then on it gets no tool at all and its answer is discarded.
   */
  expired?: boolean;
}

/** #2662 — module-private: only the consultation broker enters it. */
const consultationRuns = new AsyncLocalStorage<ConsultationRunScope>();

/** Runs `fn` as the consulted agent's run of `scope`. */
export type ConsultationRunner = <T>(scope: ConsultationRunScope, fn: () => T) => T;

let consultationRunsInstalled = false;

/**
 * #2697 / ADR 0442 — the one opener of consultation runs. The kernel takes it
 * when its module loads, before any plugin is loaded, and hands it to the
 * consultation broker only. Every later call throws. Not in the package index.
 */
export function installConsultationRuns(): ConsultationRunner {
  if (consultationRunsInstalled) throw new Error('the consultation run scope is already installed');
  consultationRunsInstalled = true;
  return (scope, fn) => consultationRuns.run(scope, fn);
}

export function currentConsultation(): ConsultationRunScope | undefined {
  return consultationRuns.getStore();
}

/** Kernel tools that may serve a consultation run when memory is `discreet`. */
const DISCREET_MEMORY_TOOLS: ReadonlySet<string> = new Set(['query_knowledge_graph']);

/**
 * May agent `agentSlug` use tool `toolName` (owned by `ownerPluginId`,
 * `undefined` for a kernel tool) right now? Outside a consultation run of
 * this agent: always (the ordinary grant checks apply). Inside: only what
 * the consultation envelope allows. Privacy-shield verb tools (`v4_*`) work
 * on the run's own datasets and stay available.
 */
export function consultationAllowsTool(
  agentSlug: string,
  toolName: string,
  ownerPluginId: string | undefined,
): boolean {
  const scope = currentConsultation();
  if (!scope || scope.agentSlug !== agentSlug) return true;
  // Past the deadline the answer is discarded: nothing may run any more.
  if (scope.result.expired === true) return false;
  if (toolName.startsWith('v4_')) return true;
  // B writes nothing to its memory from a consultation.
  if (toolName === 'memory') return false;
  if (ownerPluginId === undefined) {
    return scope.memoryAccess === 'discreet' && DISCREET_MEMORY_TOOLS.has(toolName);
  }
  return scope.allowedPluginIds.has(ownerPluginId);
}

/** True while `agentSlug` itself answers a consultation (it may not consult further). */
export function isConsultationRunOf(agentSlug: string): boolean {
  return currentConsultation()?.agentSlug === agentSlug;
}

/** What the consulted agent's model gets for a tool outside the envelope. */
export function consultationToolRefusal(name: string): string {
  return `Error: tool \`${name}\` is not available while answering a colleague's consultation.`;
}
