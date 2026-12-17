import {
  toSemanticAnswer,
  withDataText,
  withoutDataText,
  type AiDisclosure,
  type ChatAgent,
  type ChatAgentToolDefinition,
  type ChatStreamEvent,
  type ChatStreamObserver,
  type ChatTurnInput,
  type FastLaneDecision,
  type SemanticAnswer,
} from '@idaria/channel-sdk';
import type { ChatTriageOutcome, ChatTriageRequest } from '@idaria/fast-path';
import type { CaptureDisclosure, DataPayload, DataPlanGuard } from '@idaria/plugin-api';

import { installActingAgent } from './actingAgent.js';
import type { KernelBuiltMarker } from './kernelBuilt.js';
import { turnIdentityOf } from './kernelTurnIdentity.js';
import { turnContext, type AgentTurnGrants } from './turnContext.js';
import { carriedScopedData, currentCallAudience } from './toolAccessScope.js';
import { carriesAccessScopeLabel } from './turnRecordWriter.js';
import { isValidSessionId } from './chatSessionStore.js';
import { fastLaneCallOf } from './fastLaneHandoff.js';
import { currentTurnStop } from './turnStop.js';
import type { SessionLogEntry } from './sessionLogger.js';
import type { SummaryBoundaryGuard } from './summaryBoundaryGuard.js';

/** #2716 / ADR 0442 — the fast lane's slot of the acting-agent opener, taken when this module loads. */
const actingAgentFor = installActingAgent('fastLane');

/**
 * Deterministic fast lane for every NON-canvas channel (web chat, HTTP API,
 * Teams, Telegram, Slack, …) — a `ChatAgent` decorator around the bundle's
 * agent (outside the fact check). Per human text turn it asks the `fastLane@1`
 * service (`@idaria/fast-path`) for ONE fast-model triage:
 *
 *   - deterministic → the service ran the ONE read query and rendered the
 *     templated summary + a markdown table; the wrapper streams it as
 *     `text_delta` + `done` (the normal ChatAgent event shape every channel
 *     renders), records the turn through the session logger, and the inner
 *     agent is never called;
 *   - agent → the turn passes through unchanged, with the triage's
 *     simple/complex verdict as `routeHint` (the model router takes it
 *     instead of classifying again; ignored when routing is off);
 *   - any miss (service absent, channel filtered, privacy refusal, invalid
 *     plan, tool error, …) → the inner agent, byte-for-byte.
 *
 * Why the fact check may be bypassed for a hit: the answer carries no model
 * claim. The rows are system data straight from the tool, the figures are
 * computed (`{count}`, currency-safe `{sum:…}`), and the triage model only
 * chose a query and a sentence template from the masked request — it never
 * saw a row. That is the contract `ChatAgent.holdsContentUntilVerdict`
 * states for a wrapper's own content, so the flag is forwarded unchanged.
 *
 * Canvas turns are the canvas agent runtime's (it runs its own composer on
 * the same service); slash commands, attachments, empty text, structured
 * actions and system/headless turns (schedules, conductor steps, fact check
 * retries, fresh checks, answer-size re-runs) are never triaged.
 */

export interface FastLaneTriagePort {
  channelEnabled(channel: string): boolean;
  triageChatTurn(req: ChatTriageRequest): Promise<ChatTriageOutcome>;
}

export interface FastLaneAgentDeps {
  /**
   * ADR 0447 rule 2 — the kernel's marker, handed by the builder that wires
   * this agent. Without it the wrapper is built unmarked and its triage
   * refuses to act for the agent (rule 4).
   */
  markKernelBuilt?: KernelBuiltMarker;
  /** the `fastLane@1` service, resolved lazily per turn */
  fastLaneService: () => FastLaneTriagePort | undefined;
  /** the tools the wrapped agent itself offers its model now — the fast
   *  path plans and runs only these (∩ the configured fast-lane tools);
   *  undefined = unknown → no fast lane (fail closed) */
  permittedTools: () => ReadonlySet<string> | undefined;
  /**
   * The tools of `names` the wrapped agent's dispatch guards would refuse on
   * this turn (`AgentRuntime.toolsRefusedForTurn`: the audience floor). The
   * fast lane runs its tool outside the agent's tool loop, so a refused tool
   * is dropped from what it may run and the turn reaches the agent, which
   * refuses it as usual. A throw means no fast lane (fail closed). Absent:
   * nothing is dropped.
   */
  refusedTools?: (input: ChatTurnInput, names: ReadonlySet<string>) => Promise<ReadonlySet<string>>;
  /** the definitions of those tools the fast lane may plan generically
   *  (`ChatAgent.offeredToolDefinitions`); absent → catalog/learned only */
  toolDefinitions?: () => ReadonlyArray<ChatAgentToolDefinition>;
  /** the bundle's session logger — a hit is recorded like any turn */
  logSession?: (
    entry: SessionLogEntry,
  ) => Promise<{ turnExternalId: string; captureDisclosure?: CaptureDisclosure }>;
  /** a Privacy Shield runs: the recorded turn gets an EMPTY masked view so
   *  no capture decorator sends the rows to a model of its own */
  privacyShielded: () => boolean;
  /**
   * #1876 — the agent's own AI disclosure for a fast-lane answer: the same
   * per-turn resolution and first-turn fold as any answer of this agent
   * (`AgentRuntime.discloseCliAnswer`). Absent → the text goes out as is.
   */
  disclose?: (
    answer: string,
    input: ChatTurnInput,
  ) => { readonly answer: string; readonly aiDisclosure?: AiDisclosure };
  /** #1876 — the agent whose fast lane this is: learned plans and the answer
   *  cache are keyed by it. */
  agentSlug?: string;
  /** ADR-0393 — that agent's own grant check (`AgentRuntime.isToolGranted`).
   *  The kernel asks it for every tool the triage runs. Absent: the triage
   *  acts for no agent, and the kernel refuses its calls to other plugins'
   *  tools. */
  grants?: AgentTurnGrants;
  /** #2085 — the agent's boundary check, applied to every plan (new or
   *  cached) before it runs (spec 2042 §5.13 1a). */
  checkPlan?: DataPlanGuard;
  /** Criterion 33 — the agent's boundaries over the planner's summary
   *  template and column labels (model-written prose), new or cached; the
   *  service runs it with `checkPlan`, before the fetch. A refusal is a
   *  miss: the agent's full loop answers instead. */
  checkSummary?: SummaryBoundaryGuard;
  log: (message: string) => void;
}

/** Session scopes of headless, non-human turns. */
const SYSTEM_SCOPE = /^(schedule|conductor|conductor-builder|routine|plan|system)[:_-]/;

/** The channel a turn came from — for the channel filter and the logs. */
export function channelOfTurn(input: ChatTurnInput): string {
  const fromOrigin = input.origin?.channelType?.trim().toLowerCase();
  if (fromOrigin) return fromOrigin;
  if (input.channelIdentity?.channelKind) return input.channelIdentity.channelKind;
  const scope = input.sessionScope ?? '';
  if (scope.startsWith('http-')) return 'http';
  if (scope.startsWith('teams-')) return 'teams';
  if (scope.startsWith('telegram')) return 'telegram';
  if (scope.startsWith('slack')) return 'slack';
  // a browser chat tab id (the web UI's sessionId)
  if (isValidSessionId(scope)) return 'web';
  return 'api';
}

/** Why a turn is not triaged at all, or undefined when it may be. */
export function passThroughReason(input: ChatTurnInput): string | undefined {
  if (input.canvasSessionId !== undefined) return 'canvas';
  if (input.canvasRefresh !== undefined || input.canvasState !== undefined) return 'canvas';
  if (input.action !== undefined || input.target !== undefined) return 'action';
  const text = input.userMessage.trim();
  if (text.length === 0) return 'empty';
  if (text.startsWith('/')) return 'command';
  if ((input.attachments?.length ?? 0) > 0) return 'attachments';
  // ADR-0433 — stored uploads are bound (and, for an agent that keeps them
  // from its model, marked) by the agent's ingest: never answered here.
  if ((input.storedAttachments?.length ?? 0) > 0) return 'stored_attachments';
  if (input.sessionScope === undefined || SYSTEM_SCOPE.test(input.sessionScope)) return 'system';
  // #2317 (ADR-0278) — `chatContextHint` (a chat's recent routine
  // deliveries) is NOT a reason: it is context, not an instruction for this
  // turn, and a delivery would otherwise keep the chat off the fast lane for
  // its whole 24-hour window. A turn the triage hands on keeps it.
  if (
    input.extraSystemHint !== undefined ||
    input.fixedSystemHint !== undefined ||
    input.expectedDomainTool !== undefined ||
    input.freshCheck === true ||
    // #2217 — a tool-less turn is the inner agent's to answer as asked; the
    // triage would answer it with its own tool-bearing decision.
    input.toolsOff === true ||
    input.answerVerbosity !== undefined ||
    input.routeHint !== undefined ||
    input.planHint !== undefined ||
    input.fastLaneCall !== undefined
  ) {
    return 'system';
  }
  return undefined;
}

type Decision =
  | {
      kind: 'answer';
      text: string;
      toolCalls: number;
      turnId?: string;
      captureDisclosure?: CaptureDisclosure;
      decision?: FastLaneDecision;
      /** `text` already carries the fold; this is the structured carrier. */
      aiDisclosure?: AiDisclosure;
      /** The summary sentence alone — what streams as a delta (neither a
       *  disclosure nor side-channel rows go out as a delta). */
      prose: string;
      /** #2085 — the rows, as side-channel data (rendered into `text`);
       *  empty when there are none. */
      data: readonly DataPayload[];
      /** `text` without the rendering of `data`. */
      textWithoutData: string;
    }
  | { kind: 'agent'; input: ChatTurnInput; decision?: FastLaneDecision };

/** The channel-facing copy of the fast lane's decision trace. */
function toFastLaneDecision(
  trace: NonNullable<ChatTriageOutcome['decision']>,
  answered: boolean,
): FastLaneDecision {
  return {
    provider: trace.provider,
    ...(trace.model !== undefined ? { model: trace.model } : {}),
    verdict: trace.verdict,
    ...(trace.route !== undefined ? { route: trace.route } : {}),
    ...(trace.tool !== undefined ? { tool: trace.tool } : {}),
    confidence: trace.confidence,
    ms: trace.ms,
    ...(trace.direct === true ? { direct: true as const } : {}),
    ...(answered ? { answered: true as const } : {}),
    ...(trace.steps !== undefined && trace.steps.length > 0 ? { steps: trace.steps.map((s) => ({ ...s })) } : {}),
  };
}

/** `done` stamped with the decision; every other event unchanged. */
async function* stampDecision(
  events: AsyncIterable<ChatStreamEvent>,
  decision: FastLaneDecision | undefined,
): AsyncGenerator<ChatStreamEvent> {
  for await (const event of events) {
    yield decision !== undefined && event.type === 'done' ? { ...event, fastLaneDecision: decision } : event;
  }
}

/** `grants` with the `refused` tools taken out; unchanged when none are. */
function withRefused(
  grants: AgentTurnGrants | undefined,
  refused: ReadonlySet<string>,
): AgentTurnGrants | undefined {
  if (grants === undefined || refused.size === 0) return grants;
  return {
    isToolGranted: (name, pluginId, agentScope) =>
      !refused.has(name) && grants.isToolGranted(name, pluginId, agentScope),
    holdsPlugin: (pluginId) => grants.holdsPlugin(pluginId),
  };
}

/** The wrapper keeps the agent it decorates reachable for introspection
 *  (tests and diagnostics read the CLI agent's construction deps). */
export interface FastLaneChatAgent extends ChatAgent {
  readonly inner: ChatAgent;
}

export function wrapChatAgentWithFastLane(inner: ChatAgent, deps: FastLaneAgentDeps): FastLaneChatAgent {
  async function record(
    input: ChatTurnInput,
    text: string,
    toolCalls: number,
  ): Promise<{ turnId: string; captureDisclosure?: CaptureDisclosure } | undefined> {
    if (!deps.logSession || input.sessionScope === undefined) return undefined;
    const shielded = deps.privacyShielded();
    // ADR 0424 §10 — the triage ran in this call, so this call's record says
    // whether a scoped tool's data is in the answer: the turn's label set, or
    // the run that stated the audience (a routine has no label set).
    const audience = currentCallAudience();
    const scoped =
      carriesAccessScopeLabel(turnContext.current()?.discretion) ||
      (audience !== undefined && carriedScopedData(audience));
    try {
      const { turnExternalId, captureDisclosure } = await deps.logSession({
        scope: input.sessionScope,
        userMessage: input.userMessage,
        assistantAnswer: text,
        toolCalls,
        iterations: 0,
        ...(input.userId !== undefined ? { userId: input.userId } : {}),
        // No model saw the rows: under a shield, an EMPTY masked view tells
        // a capture decorator to send nothing to a model of its own.
        ...(shielded ? { maskedView: { userMessage: '', assistantAnswer: '' } } : {}),
        unprotected: !shielded,
        ...(scoped ? { accessScoped: true } : {}),
      });
      return { turnId: turnExternalId, ...(captureDisclosure ? { captureDisclosure } : {}) };
    } catch (err) {
      deps.log(`[fast-lane] session log failed: ${err instanceof Error ? err.message : String(err)}`);
      return undefined;
    }
  }

  async function decide(input: ChatTurnInput): Promise<Decision> {
    if (passThroughReason(input) !== undefined) return { kind: 'agent', input };
    // A turn the person stopped before it began runs no triage (a model call):
    // the agent ends it as stopped at once.
    if (currentTurnStop() !== undefined) return { kind: 'agent', input };
    const fp = deps.fastLaneService();
    const channel = channelOfTurn(input);
    if (!fp || !fp.channelEnabled(channel)) return { kind: 'agent', input };
    let permittedTools: ReadonlySet<string> | undefined;
    try {
      permittedTools = deps.permittedTools();
    } catch {
      permittedTools = undefined;
    }
    if (permittedTools === undefined) {
      deps.log(`[fast-lane] miss channel=${channel} reason=tool-set-unknown`);
      return { kind: 'agent', input };
    }
    // The dispatch guards of the turn this would have been: a tool they
    // refuse is not the fast lane's to run.
    let refused: ReadonlySet<string> = new Set();
    if (deps.refusedTools !== undefined) {
      try {
        refused = await deps.refusedTools(input, permittedTools);
      } catch (err) {
        deps.log(
          `[fast-lane] miss channel=${channel} reason=dispatch-guard-failed: ${err instanceof Error ? err.message : String(err)}`,
        );
        return { kind: 'agent', input };
      }
    }
    if (refused.size > 0) {
      const kept = new Set([...permittedTools].filter((name) => !refused.has(name)));
      deps.log(
        `[fast-lane] channel=${channel} dropped tools the dispatch guards refuse: ${[...permittedTools].filter((name) => refused.has(name)).join(', ')}`,
      );
      permittedTools = kept;
    }
    let toolDefinitions: ReadonlyArray<ChatAgentToolDefinition> | undefined;
    try {
      toolDefinitions = deps.toolDefinitions?.();
    } catch {
      toolDefinitions = undefined; // generic specs are an extra, never a reason to miss
    }
    if (toolDefinitions !== undefined && refused.size > 0) {
      toolDefinitions = toolDefinitions.filter((d) => !refused.has(d.name));
    }
    let outcome: ChatTriageOutcome;
    try {
      const request: ChatTriageRequest = {
        channel,
        permittedTools,
        ...(toolDefinitions !== undefined ? { toolDefinitions } : {}),
        ...(input.sessionScope !== undefined ? { sessionKey: input.sessionScope } : {}),
        ...(deps.agentSlug !== undefined ? { agentSlug: deps.agentSlug } : {}),
        ...(deps.checkPlan !== undefined ? { checkPlan: deps.checkPlan } : {}),
        ...(deps.checkSummary !== undefined ? { checkSummary: deps.checkSummary } : {}),
        userMessage: input.userMessage,
      };
      // ADR-0393 — the triage runs a tool for this agent before its turn
      // exists; stating the agent lets the kernel check its grant on the call.
      // #2507 / ADR-0409 — and the identity it acts for: this agent, the
      // turn's user, the rest from the scope the turn was called in (the
      // kernel's: the `chatAgent@1` facade drops a plugin scope's identity).
      // A refused tool is also refused at the call itself, should the
      // triage name it anyway.
      const grants = withRefused(deps.grants, refused);
      outcome =
        grants !== undefined
          ? await actingAgentFor(agent).run(
              grants,
              () => fp.triageChatTurn(request),
              turnIdentityOf(deps.agentSlug ?? 'default', turnContext.current(), input.userId),
            )
          : await fp.triageChatTurn(request);
    } catch (err) {
      deps.log(`[fast-lane] miss channel=${channel} reason=triage-threw: ${err instanceof Error ? err.message : String(err)}`);
      return { kind: 'agent', input };
    }
    if (outcome.kind === 'agent') {
      // #2300 / ADR-0265 — a call that already ran goes to the agent as its
      // first tool round (the agent runtime replays it through its dispatch
      // path), so it is not run twice and the fact check sees it.
      const fastLaneCall = outcome.executed
        ? fastLaneCallOf(outcome.executed, outcome.reason)
        : undefined;
      return {
        kind: 'agent',
        // a miss without any hint passes the very same input object on
        input:
          outcome.route || outcome.planHint || fastLaneCall
            ? {
                ...input,
                ...(outcome.route ? { routeHint: outcome.route } : {}),
                ...(outcome.planHint ? { planHint: outcome.planHint } : {}),
                ...(fastLaneCall ? { fastLaneCall } : {}),
              }
            : input,
        ...(outcome.decision ? { decision: toFastLaneDecision(outcome.decision, false) } : {}),
      };
    }
    // #2085 — the summary is prose (the model wrote its template) and passes
    // the identity guard around this wrapper; the rows are side-channel data:
    // rendered for people, never in the transcript a later model reads.
    const prose = outcome.summary;
    const data: readonly DataPayload[] = outcome.table.rows.length > 0 ? [outcome.table] : [];
    const recorded = await record(input, prose, outcome.toolCalls);
    // Marked after recording: the transcript keeps the answer, as for a turn.
    const combined = withDataText(prose, data);
    const disclosed = deps.disclose?.(combined, input);
    const text = disclosed?.answer ?? combined;
    return {
      kind: 'answer',
      text,
      prose,
      data,
      textWithoutData: withoutDataText(text, data),
      ...(disclosed?.aiDisclosure ? { aiDisclosure: disclosed.aiDisclosure } : {}),
      toolCalls: outcome.toolCalls,
      ...recorded,
      ...(outcome.decision ? { decision: toFastLaneDecision(outcome.decision, true) } : {}),
    };
  }

  const agent: FastLaneChatAgent = {
    inner,
    offeredToolNames: () => deps.permittedTools() ?? new Set<string>(),
    ...(deps.toolDefinitions !== undefined ? { offeredToolDefinitions: deps.toolDefinitions } : {}),
    async chat(input: ChatTurnInput): Promise<SemanticAnswer> {
      const d = await decide(input);
      if (d.kind === 'agent') return inner.chat(d.input);
      // The fold is in `d.text`: the carrier joins after the conversion, so
      // `toSemanticAnswer` does not fold a second time.
      const answer = toSemanticAnswer({
        answer: d.text,
        toolCalls: d.toolCalls,
        iterations: 0,
        ...(d.turnId ? { turnId: d.turnId } : {}),
      });
      return {
        ...answer,
        ...(d.data.length > 0 ? { data: d.data, textWithoutData: d.textWithoutData } : {}),
        ...(d.aiDisclosure ? { aiDisclosure: d.aiDisclosure } : {}),
      };
    },
    async *chatStream(input: ChatTurnInput, observer?: ChatStreamObserver): AsyncGenerator<ChatStreamEvent> {
      const d = await decide(input);
      if (d.kind === 'agent') {
        yield* stampDecision(inner.chatStream(d.input, observer), d.decision);
        return;
      }
      yield { type: 'text_delta', text: d.prose };
      yield {
        type: 'done',
        answer: d.text,
        toolCalls: d.toolCalls,
        iterations: 0,
        ...(d.turnId ? { turnId: d.turnId } : {}),
        ...(d.captureDisclosure ? { captureDisclosure: d.captureDisclosure } : {}),
        ...(d.aiDisclosure ? { aiDisclosure: d.aiDisclosure } : {}),
        ...(d.data.length > 0 ? { data: d.data, textWithoutData: d.textWithoutData } : {}),
        ...(d.decision ? { fastLaneDecision: d.decision } : {}),
      };
    },
    ...(inner.holdsContentUntilVerdict !== undefined
      ? { holdsContentUntilVerdict: inner.holdsContentUntilVerdict }
      : {}),
  };
  return deps.markKernelBuilt ? deps.markKernelBuilt(agent) : agent;
}
