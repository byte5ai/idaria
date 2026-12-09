import {
  answerWithheldText,
  assertArchetypeAllows,
  outsideAgentTurn,
  runWithLiveTurnOrigin,
  scopeEgressFor,
  type CallAudience,
  today,
  turnContext,
  UNKNOWN_READERS,
  type LabelSet,
  type LiveTurnOrigin,
  type OrchestratorRegistry,
  type ReaderIdentity,
  type Readers,
  runAsUnattendedWork,
  type WorkflowStepTurnOpener,
  type WorkflowStepTurnScope,
  violationSummary,
} from '@idaria/orchestrator';
import {
  addressedBotKey,
  isChannelEvent,
  resolveAddressedBot,
  type DefaultChannelBotKey,
} from './channelBotOwnership.js';
import type { SemanticAnswer } from '@idaria/channel-sdk';
import type { JsonObject, JsonValue, Step } from '@idaria/conductor-core';

import type { ConductorActionOpener } from './actionScope.js';
import { renderActionInput, renderAgentPrompt, renderAgentRef } from './runInterpolation.js';
import type { ConductorSayOutcome, ConductorSayService } from './sayService.js';
import type { ActionInvocationOutput, StepEffects, StepExecution, StepMeta } from './stepEffects.js';
import type { WorkflowTriggerOrigin } from './workflowTriggerSource.js';
import {
  parseWorkflowActionResult,
  summaryCounts,
  WORKFLOW_ACTION_RESULT_KIND,
  type StoredActionResult,
} from './typedActionResult.js';
import { WEBHOOK_POST_ACTION_ID, WEBHOOK_POST_DEFAULT_POSTCONDITION } from './webhookPostAction.js';
import { DISCUSSION_AUTHORIZATION } from './discussionService.js';
import { parseMcpActionId } from './mcpActionId.js';
import { runError } from './runError.js';
import {
  conversationContextKeyOf,
  growRunLabels,
  RunDiscretion,
  RunDiscretionRefusedError,
  UNREADABLE_RUN_LABELS,
} from './runDiscretion.js';

import { installCallAudiences } from '@idaria/orchestrator/dist/toolAccessScope.js';

/** #2716 / ADR 0442 — this module's slot of the call-audience opener, taken when it loads. */
const runWithCallAudience = installCallAudiences('conductor');

/** Thrown when a single step's I/O exceeds the per-step hard budget (`stepTimeoutMs`). */
export class StepTimeoutError extends Error {
  constructor(label: string, ms: number) {
    super(`${label} exceeded the ${ms}ms step timeout`);
    this.name = 'StepTimeoutError';
  }
}

/**
 * ADR 0419 — the host cannot run this action at all (no id, no invoker wired,
 * nothing registered under the id). A configuration fault, not a failure of the
 * service the action talks to; classified as `action_refused` by name.
 */
export class ActionUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ActionUnavailableError';
  }
}

/**
 * ADR 0417 — an action that declares `output_schema` returned no valid typed
 * result. Classified as `action_result_invalid` by name (`actionRunError`,
 * ADR 0419): the step takes its fallback when it has one, else the run fails.
 */
export class ActionResultInvalidError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ActionResultInvalidError';
  }
}

/**
 * Bound a step's I/O so no single step runs unbounded. This is the resume-safety pair to the run
 * lease: with `stepTimeoutMs` < the resume worker's `staleMs`, a step always settles (or fails) before
 * a stalled run could be claimed and re-driven — closing the last at-least-once window (a still-running
 * step being re-executed). Best-effort: the underlying turn isn't force-killed, but the run stops
 * waiting and records the step `failed`, so it can take its fallback deterministically.
 *
 * NOTE: this Promise.race timeout shape is duplicated in toolPluginRuntime / routes/runtime /
 * previewRuntime / migrationRunner. Follow-up: extract one shared `withTimeout` util. This copy adds
 * the typed StepTimeoutError + the `ms<=0` disable guard the others lack.
 */
async function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  if (!(ms > 0)) return p;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    // Deliberately NOT unref'd: this timer MUST fire to enforce the budget (unlike the workers'
    // long-lived poll timers). It is always cleared in `finally` once the race settles.
    timer = setTimeout(() => reject(new StepTimeoutError(label, ms)), ms);
  });
  try {
    return await Promise.race([p, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface RealStepEffectsDeps {
  /** the multi-orchestrator registry — resolves an Agent (orchestrator) by slug. */
  getRegistry: () => OrchestratorRegistry | undefined;
  /** The deployment's configured default bot per channel type — the one bot
   *  without an identity row that still has an owner (`channelBotOwnership`).
   *  Absent: only provisioned bots can start an agent step. */
  defaultChannelBotKey?: DefaultChannelBotKey;
  /** invoke a deterministic-action / connector tool by id (a plugin-registered tool). */
  invokeAction?: (toolId: string, input: unknown) => Promise<ActionInvocationOutput | undefined>;
  /** ADR-0423 — the plugin whose manifest declares an action id (the action scope carries it). */
  declaringPluginOf?: (toolId: string) => string | undefined;
  /**
   * #2663 — the kernel's handle on the Conductor action scope, taken once at
   * boot. Absent: actions run without a scope, so a `conductor_only` action is
   * refused and kernel services read no run or step (fail closed).
   */
  conductorActions?: ConductorActionOpener;
  /**
   * ADR 0438 / ADR 0442 — the kernel's handle on the workflow-step turn scope,
   * taken once at boot. Absent: a labelled run's agent step fails before its
   * turn starts (fail closed).
   */
  workflowStepTurns?: WorkflowStepTurnOpener;
  /** ADR 0417 — the result schema an action's capability declares (`output_schema`),
   *  `undefined` when it declares none. Absent: no action has a typed result. */
  actionOutputSchema?: (toolId: string) => string | undefined;
  /** Per-step hard budget in ms. MUST be < the resume worker's staleMs (default 900_000). 0 disables. */
  stepTimeoutMs?: number;
  /** Publishes a `say` step's answer into the run's bound conversation. Absent
   *  (no database / no channel plugin) = agent dialogue degrades to silent
   *  turns: the run still works, nothing reaches the chat. */
  say?: ConductorSayService;
  /**
   * ADR 0424 §8 — the people of a channel conversation, enumerated again at
   * every call (`undefined` when they cannot be read in full). A run a
   * person's channel message set off is for them.
   */
  conversationReaders?: (channelType: string, conversationId: string) => Promise<readonly ReaderIdentity[] | undefined>;
  /**
   * ADR 0424 §10 — whether scoped tools may run in workflow steps. Off until
   * a run's state and step outputs carry discretion labels; the audiences
   * below are what a step gets once it is on.
   */
  scopedToolsInWorkflows?: boolean;
  /**
   * ADR 0438 — the flow rule at the run's egresses (agent, integration, people)
   * with its audit. Absent: a rule without declarations, grants or field rights,
   * so a labelled run fails closed at every check.
   */
  discretion?: RunDiscretion;
  /**
   * ADR 0438 §5 — who reads a channel conversation now, as idaria user ids, for
   * the people egress of a `say`. Absent: not known (fail closed).
   */
  conversationLabelReaders?: (channelType: string, conversationId: string) => Promise<Readers>;
  log?: (msg: string) => void;
}

// 10 min — generous for an agent turn, and strictly < the resume worker's DEFAULT_RESUME_STALE_MS
// (15 min). That ordering is the resume-safety invariant; a test asserts it so a tweak can't break it.
export const DEFAULT_STEP_TIMEOUT_MS = 600_000;

/**
 * Real step execution — no stubs.
 *  - agent step: resolves `step.agentId` (an Agent / orchestrator-instance slug) in the
 *    multi-orchestrator registry and runs a genuine turn via `bundle.agent.chat(...)`,
 *    the same headless entrypoint the schedule worker uses. The Agent's prose answer
 *    becomes the step result (`{ text }`).
 *  - action step: invokes the named connector/deterministic tool and captures its output.
 *
 * This is the seam that distinguishes an *Agent* (an independent orchestrator instance that
 * runs a full tool/sub-agent/memory loop) from a sub-agent or a bare model call.
 */
export class RealStepEffects implements StepEffects {
  private readonly stepTimeoutMs: number;
  private readonly discretion: RunDiscretion;

  constructor(private readonly deps: RealStepEffectsDeps) {
    this.stepTimeoutMs = deps.stepTimeoutMs ?? DEFAULT_STEP_TIMEOUT_MS;
    this.discretion = deps.discretion ?? new RunDiscretion({ ...(deps.log ? { log: deps.log } : {}) });
  }

  /**
   * ADR 0424 §8/§9 — whom a step's tool calls are for. A run a person's
   * channel message set off is for the readers of that conversation, read
   * again at every call through the reference the run carries; without it
   * nobody is. Any other run is unattended, and its originator is the account
   * that saved the version.
   */
  private audienceOf(context: JsonObject, meta: StepMeta): CallAudience {
    // ADR 0424 §10 — a step's output goes into the run's state, which carries
    // no discretion labels yet: scoped data could reach later steps and
    // `say` posts without its scope. Until labels travel with the run state,
    // no scoped tool runs in a workflow (owner decision, 2026-12-08).
    if (this.deps.scopedToolsInWorkflows !== true) {
      return { kind: 'closed', why: 'workflow run state carries no labels' };
    }
    if (isChannelTriggered(meta)) {
      const conversationId = typeof context['conversationId'] === 'string' ? context['conversationId'] : undefined;
      const readersOf = this.deps.conversationReaders;
      return {
        kind: 'readers',
        // The channel-event rule names Teams only (`isChannelEvent`).
        readers: () =>
          conversationId && readersOf ? readersOf('teams', conversationId) : Promise.resolve(undefined),
      };
    }
    return {
      kind: 'unattended',
      run: 'workflow',
      ref: meta.runId,
      ...(meta.publishedBy ? { originator: { accountUserId: meta.publishedBy } } : {}),
    };
  }

  async runAgentStep(step: Step, context: JsonObject, meta: StepMeta): Promise<StepExecution> {
    // The agent may be named by the RUN rather than by the graph
    // (`agentId: "{{ctx.speaker}}"`). That is what lets a single step serve a
    // rotating cast: two participants, or five, without a step per voice and
    // without a slot per participant frozen into the pattern.
    const rawSlug = step.agentId;
    if (!rawSlug) throw new Error(`agent step '${step.id}' has no agentId (Agent slug)`);
    const slug = renderAgentRef(rawSlug, context).trim();
    if (!slug) {
      throw new Error(
        `agent step '${step.id}' resolved '${rawSlug}' to an empty agent slug — the run context does not name a speaker`,
      );
    }

    const registry = this.deps.getRegistry();
    if (!registry) throw new Error('orchestrator registry is unavailable (no graphPool / registry not built)');

    // WORK STARTED BY A MESSAGE TO A BOT RUNS AS THAT BOT'S AGENT. FULL STOP.
    //
    // A person addresses one bot in a group chat. If a workflow triggered by
    // that message runs as a DIFFERENT agent, the answer carries that agent's
    // permissions while wearing the addressed bot's name — and nobody in the
    // chat can see the substitution. Observed in production: a message to an
    // agent with no plugin grants at all produced live HR data, because the
    // workflow behind it was configured to run as the platform fallback, which
    // is granted every installed plugin.
    //
    // This is deliberately NOT a warning and NOT a capability intersection.
    // Both leave the outcome depending on how somebody configured a graph, and
    // the rule has to hold regardless of configuration: the addressed bot's
    // agent runs, or nothing runs.
    //
    // Scoped to CHANNEL triggers. A manual, scheduled or webhook run has no
    // addressed bot, no impersonation risk, and keeps behaving exactly as
    // before — which is why the rule keys on the trigger, not on the step.
    assertChannelOriginAllows(
      step,
      context,
      meta,
      registry,
      this.deps.defaultChannelBotKey,
      this.deps.log,
    );

    const entry = registry.get(slug);
    if (!entry) {
      throw new Error(`Agent '${slug}' is not active in the orchestrator registry`);
    }
    // #2060 — a workflow step consults an agent on somebody's behalf. A
    // facilitator is run by its engine only (`agentTurn`), never as a step.
    assertArchetypeAllows(entry.agent, 'consultation');

    // ADR 0438 §3 — the step's agent receives what the run carries: an agent
    // egress. Refused: the agent is not run; the step takes its fallback. A
    // preview performs no egress and records no decision.
    if (meta.runLabels !== undefined && meta.preview !== true) {
      const verdict = await this.discretion.checkAgentStep(meta.runLabels, { runId: meta.runId, stepId: step.id, agentSlug: slug });
      if (verdict.verdict === 'refused') throw new RunDiscretionRefusedError('agent', slug, verdict.violations);
      if (verdict.verdict === 'audit_only') {
        this.deps.log?.(`[conductor] agent step '${step.id}' → '${slug}': discretion would refuse (audit only, run ${meta.runId})`);
      }
    }

    const userMessage = step.prompt
      ? renderAgentPrompt(step.prompt, context)
      : `Conductor workflow step "${step.id}". Run your configured task. Run context: ${JSON.stringify(context)}`;

    const isPreview = meta.preview === true;
    this.deps.log?.(
      `[conductor] agent step '${step.id}' → Agent '${slug}' (run ${meta.runId}${isPreview ? ', preview without tools' : ''})`,
    );

    // ADR-0018 — a discussion speaker whose consultation grants were revoked
    // does not get another turn (tools, reads, model cost): the run ends here,
    // before the agent works, not only when its answer would be posted.
    const participants = discussionParticipants(context);
    if (step.say && this.deps.say && !isPreview && participants) {
      const ungranted = await this.deps.say.ungrantedPartner(slug, step.say.channel, participants);
      if (ungranted !== undefined) {
        throw new Error(
          `agents '${slug}' and '${ungranted}' no longer hold consultation grants for each other — the discussion ends`,
        );
      }
    }

    // ADR 0442 — a labelled run's step turn needs the workflow-step scope to
    // start with the run's labels; without the kernel's handle it does not run.
    if (meta.runLabels !== undefined && !this.deps.workflowStepTurns) {
      throw new Error(`agent step '${step.id}': the run carries labels and the workflow-step scope is not wired`);
    }

    // A publishing step is one people are watching for. Show that this agent is
    // composing while it works — the turn regularly runs twenty seconds, and
    // silence in a chat reads as nothing happening. Stopped in `finally` so a
    // thrown turn never leaves the dots running.
    // #2217 — a preview shows nothing in any chat, typing included.
    const stopTyping =
      step.say && this.deps.say && !isPreview
        ? this.deps.say.startTyping({
            agentSlug: slug,
            channelType: step.say.channel,
            conversationId: typeof context.conversationId === 'string' ? context.conversationId : '',
          })
        : () => undefined;

    // ADR 0438 §3 — a labelled run's step turn starts with the run's set and hands
    // what it keeps back here; it is not checked against people when it ends.
    const stepScope: WorkflowStepTurnScope | undefined =
      meta.runLabels !== undefined ? { agentSlug: slug, labels: meta.runLabels, result: {} } : undefined;
    const chat = () =>
      entry.built.bundle.agent.chat(
        // #2217 — a preview turn runs without tools and without a session
        // scope: no transcript row, no graph turn, no recall into a later
        // live run. A live step keeps its per-run bucket.
        isPreview
          ? { userMessage, toolsOff: true }
          : { userMessage, sessionScope: `conductor:${meta.runId}:${step.id}` },
      );
    let answer;
    try {
      answer = await withTimeout(
        runWithCallAudience(this.audienceOf(context, meta), () => runUnattendedStep(() => runWithLiveTurnOrigin(stepTurnOrigin(meta, participants !== undefined), () =>
          stepScope && this.deps.workflowStepTurns ? this.deps.workflowStepTurns.run(stepScope, chat) : chat(),
        ))),
        this.stepTimeoutMs,
        `agent step '${step.id}'`,
      );
    } finally {
      stopTyping();
    }
    // Fail closed: a turn that handed nothing back adds a label nobody may read.
    const addedLabels: LabelSet | undefined = stepScope ? (stepScope.result.labels ?? UNREADABLE_RUN_LABELS) : undefined;
    if (stepScope && stepScope.result.labels === undefined) {
      this.deps.log?.(`[conductor] agent step '${step.id}' → '${slug}': the turn handed back no labels; the run is marked unreadable`);
    }
    // ADR-0404 — a tool of the turn committed and a later step threw: the
    // notice is no step result. The step fails, the run is not continued on
    // it, and nothing repeats the turn (the committed call would run twice).
    if (answer.degraded === true) throw new AgentStepIncompleteError(step.id, answer);

    // #330 C3 — structured verdicts: mirror of the action-step's `data` field.
    // A fenced ```json block in the agent's answer becomes `result.data`, so
    // transition guards can branch on `stepResult.data.…` deterministically.
    // Tolerant by design: missing/broken JSON just means no `data` — a guard
    // like `ne stepResult.data.dodMet true` then keeps the bounded loop going.
    // #2085 — the run context feeds later steps' models: side-channel rows
    // stay out of it; only a published `say` carries them to people.
    const prose = answer.textWithoutData ?? answer.text;
    const data = extractFencedJson(prose);
    // The agent-dialogue seam: without `say` an agent step's prose never leaves
    // the run context (which is why two agent bots could not converse). With
    // it, the turn is published into the run's bound conversation — and the
    // OUTCOME is recorded on the step, so a silent failure can never read as a
    // delivered utterance.
    const runAfter = meta.runLabels !== undefined ? growRunLabels(meta.runLabels, addedLabels) : undefined;
    const said = step.say && !isPreview ? await this.publish(step, context, meta, slug, answer.text, runAfter) : undefined;
    // ADR-0018 — a revoked consultation grant ends the discussion instead of
    // letting it run on in silence until its turn ceiling.
    if (said !== undefined && !said.said && said.reason === 'not_granted') {
      throw new Error(said.message);
    }
    return {
      result: {
        text: prose,
        ...(data !== undefined ? { data } : {}),
        ...(said !== undefined ? { said: said.said, ...(said.said ? {} : { sayError: said.reason }) } : {}),
        // The trace shows a say the preview deliberately did not publish.
        ...(isPreview && step.say ? { say: 'skipped_in_preview' } : {}),
        ...(isPreview ? { previewed: true } : {}),
      },
      actor: { kind: 'agent', agentSlug: slug },
      ...(addedLabels ? { addedLabels } : {}),
      // ADR 0438 §5 / owner decision 8b — a refused `say` is recorded on the step;
      // an unattended run's end opens an incident on the workflow (ADR 0419).
      ...(said !== undefined && !said.said && said.reason === 'discretion'
        ? {
            stepError: runError('discretion_refused', said.message, {
              stepKind: 'agent',
              ref: slug,
              egress: 'people',
              violations: [...(said.violations ?? [])],
            }),
          }
        : {}),
    };
  }

  /** Never throws — a chat we could not reach must not fail the run. */
  private async publish(
    step: Step,
    context: JsonObject,
    meta: StepMeta,
    slug: string,
    text: string,
    runLabels: LabelSet | undefined,
  ): Promise<ConductorSayOutcome & { violations?: readonly string[] }> {
    const say = step.say!;
    if (!this.deps.say) {
      return { said: false, reason: 'no_provider', message: 'no say service wired (no database / no channel plugin)' };
    }
    const conversationId = typeof context.conversationId === 'string' ? context.conversationId : '';
    const participants = discussionParticipants(context);
    // ADR 0438 §5 — a `say` is a people egress against the run's whole set, with
    // the destination's readers enumerated now. Refused: nothing of the step's text
    // goes out; a run a person's channel message started gets the withheld line.
    let posted = text;
    let refusal: { message: string; violations: readonly string[] } | undefined;
    if (runLabels !== undefined && runLabels.labels.length > 0) {
      refusal = await this.sayRefusal(say.channel, conversationId, runLabels, meta, step.id, slug);
      if (refusal) {
        if (!isChannelTriggered(meta)) {
          this.deps.log?.(`[conductor] say step '${step.id}' withheld by discretion (run ${meta.runId}); nothing posted`);
          return { said: false, reason: 'discretion', message: refusal.message, violations: refusal.violations };
        }
        posted = answerWithheldText(undefined);
      }
    }
    const outcome = await this.deps.say
      .say({
        workflowId: meta.workflowId ?? null,
        runId: meta.runId,
        agentSlug: slug,
        speaker: say.speaker ?? slug,
        channelType: say.channel,
        conversationId,
        text: posted,
        ...(participants ? { participants } : {}),
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        this.deps.log?.(`[conductor] say step '${step.id}' failed: ${message}`);
        return { said: false as const, reason: 'channel_error' as const, message };
      });
    // The withheld line went out (or did not): the step's own text was not said.
    if (refusal) {
      this.deps.log?.(`[conductor] say step '${step.id}' withheld by discretion (run ${meta.runId}); the withheld line was ${outcome.said ? 'posted' : 'not posted'}`);
      return { said: false, reason: 'discretion', message: refusal.message, violations: refusal.violations };
    }
    return outcome;
  }

  /** ADR 0438 §5 — the people check of a `say`; undefined = it may go out. Never throws. */
  private async sayRefusal(
    channelType: string,
    conversationId: string,
    labels: LabelSet,
    meta: StepMeta,
    stepId: string,
    slug: string,
  ): Promise<{ message: string; violations: readonly string[] } | undefined> {
    const refused = (violations: readonly string[]) => ({
      message: 'the run holds information the readers of this conversation may not know',
      violations,
    });
    try {
      const readers: Readers =
        conversationId && this.deps.conversationLabelReaders
          ? await this.deps.conversationLabelReaders(channelType, conversationId)
          : UNKNOWN_READERS;
      // ADR 0424 §10 — a scope label reaches the people of the conversation only
      // when they hold it, enumerated now.
      const readersOf = this.deps.conversationReaders;
      const accessScopes = (
        await runWithCallAudience(
          { kind: 'readers', readers: () => (conversationId && readersOf ? readersOf(channelType, conversationId) : Promise.resolve(undefined)) },
          () => scopeEgressFor(labels),
        )
      ).accessScopes;
      const target = await this.discretion.peopleTarget(readers, {
        ...(conversationId ? { contextKey: conversationContextKeyOf(channelType, conversationId) } : {}),
        ...(accessScopes ? { accessScopes } : {}),
      });
      const decision = this.discretion.checkPeople(labels, target, { runId: meta.runId, stepId, agentSlug: slug });
      return decision.allowed ? undefined : refused(violationSummary(decision));
    } catch (err) {
      this.deps.log?.(`[conductor] say step '${stepId}': discretion check failed, withheld: ${err instanceof Error ? err.message : String(err)}`);
      return refused(['check_failed']);
    }
  }

  async runActionStep(step: Step, context: JsonObject, meta: StepMeta): Promise<StepExecution> {
    const toolId = step.actionId;
    if (!toolId) throw new ActionUnavailableError(`action step '${step.id}' has no actionId`);
    if (!this.deps.invokeAction) {
      throw new ActionUnavailableError('action execution is not wired (no deterministic-action invoker)');
    }

    // #1709 — the input is authored in the graph and carries `{{ctx.*}}` /
    // `{{steps.*}}` the same way a prompt does. Rendered HERE, per call, against
    // this run's context: a connector that received the raw token posted the
    // template text to whatever it talks to.
    const input = renderActionInput(step.input ?? {}, context);
    this.deps.log?.(`[conductor] action step '${step.id}' → tool '${toolId}' (run ${meta.runId})`);
    // ADR-0420 / ADR-0423 — kernel services the action calls read run, step,
    // action id and declaring plugin from here; the scope ends when the step
    // settles, timeout included. ADR 0424 — the run's audience decides a
    // scoped tool, outside any agent turn the run was driven from.
    const invoke = this.deps.invokeAction;
    const declaringPluginId = this.deps.declaringPluginOf?.(toolId);
    const action = this.deps.conductorActions?.open({
      runId: meta.runId,
      stepId: step.id,
      actionId: toolId,
      ...(declaringPluginId !== undefined ? { declaringPluginId } : {}),
    });
    const audience = this.audienceOf(context, meta);
    // ADR 0438 §3 — an action that writes (or declared nothing) is an integration
    // egress of the run, checked before the tool runs.
    const egress =
      meta.runLabels !== undefined
        ? actionEgressTarget(toolId, declaringPluginId, (system, tool) => this.discretion.toolEffectOf(system, tool))
        : undefined;
    if (egress && meta.runLabels !== undefined) {
      const decision = await this.discretion.checkIntegration(meta.runLabels, egress, { runId: meta.runId, stepId: step.id });
      if (!decision.allowed) {
        action?.end();
        throw new RunDiscretionRefusedError('integration', egress.system, violationSummary(decision));
      }
    }
    let out: Awaited<ReturnType<typeof invoke>>;
    try {
      out = await withTimeout(
        runWithCallAudience(audience, () =>
          outsideAgentTurn(() => (action ? action.run(() => invoke(toolId, input)) : invoke(toolId, input))),
        ),
        this.stepTimeoutMs,
        `action step '${step.id}'`,
      );
    } finally {
      action?.end();
    }
    if (out === undefined) {
      throw new ActionUnavailableError(`action '${toolId}' is not registered or returned nothing`);
    }
    const text = typeof out === 'string' ? out : out.text;
    const typedResult = this.typedResult(toolId, typeof out === 'string' ? undefined : out.structured);

    let data: JsonValue;
    try {
      data = JSON.parse(text) as JsonValue;
    } catch {
      data = text;
    }
    // #1703 — `webhook.post` reports a refused delivery in its result instead of
    // throwing (a throw never reaches the engine, so no fallback could fire). Give
    // the step the matching postcondition unless its author declared one, so a
    // non-2xx is `unmet`: the graph's error path, or a surfaced failure when it has
    // none. Keyed on the action id, not on "any result with an `ok` field" — a
    // plugin tool that happens to answer `{ok:false}` keeps its current meaning.
    const defaultPostcondition =
      step.postcondition === undefined && toolId === WEBHOOK_POST_ACTION_ID
        ? WEBHOOK_POST_DEFAULT_POSTCONDITION
        : undefined;
    return {
      // ADR 0417 — the run context gets the counts and the mode only; positions
      // and messages carry person data and stay with the step row.
      result: {
        text,
        data,
        ...(typedResult
          ? { counts: summaryCounts(typedResult.data), ...(typedResult.data.mode ? { mode: typedResult.data.mode } : {}) }
          : {}),
      },
      actor: { kind: 'action', actionId: toolId },
      ...(defaultPostcondition ? { defaultPostcondition } : {}),
      ...(typedResult ? { typedResult } : {}),
      // ADR 0438 §2 — the result enters the run with the label of its system;
      // `webhook.post` brings nothing back into the run's set.
      ...(egress && egress.system !== WEBHOOK_POST_ACTION_ID
        ? { addedLabels: await this.discretion.actionResultLabels(egress.system) }
        : {}),
    };
  }

  /**
   * ADR 0417 — the checked typed result of an action that declares one. An action
   * without the declaration keeps today's behaviour (`structured` ignored); one
   * with it fails its step when the result is missing, of another kind or invalid,
   * because the run view would otherwise show nothing without saying why.
   */
  private typedResult(
    toolId: string,
    structured: { kind: string; data: unknown } | undefined,
  ): StoredActionResult | undefined {
    const declared = this.deps.actionOutputSchema?.(toolId);
    if (declared === undefined) return undefined;
    if (declared !== WORKFLOW_ACTION_RESULT_KIND) {
      throw new ActionResultInvalidError(`action '${toolId}' declares output_schema '${declared}', which this kernel does not know`);
    }
    if (structured?.kind !== declared) {
      throw new ActionResultInvalidError(`action '${toolId}' declares ${declared} but returned no structured result of that kind`);
    }
    const parsed = parseWorkflowActionResult(structured.data);
    if (!parsed.ok) {
      throw new ActionResultInvalidError(`action '${toolId}' returned an invalid ${declared} result: ${parsed.problem}`);
    }
    return { kind: WORKFLOW_ACTION_RESULT_KIND, data: parsed.value };
  }
}

/** ADR-0018 — the cast of a run the discussion service started (it marks the
 *  context with {@link DISCUSSION_AUTHORIZATION}); `undefined` for any other
 *  run, so a user workflow with its own `participants` key needs no grants. */
/**
 * ADR 0376 — what starts an agent step's turn: an agent discussion (#2067, a
 * run agents started themselves) or a workflow, named by its workflow id.
 */
/**
 * #2564 (ADR-0206, ADR-0242) — an agent step of a run has nobody to answer an MCP sign-in or
 * input request, whatever started the run (the action invoker passes `unattended` for the
 * same reason). Its turn runs with `mcpUnattended`, so such an outcome ends as a typed
 * `auth_required` / `input_required` refusal instead of starting an OAuth flow or parking a
 * question. The open scope is kept as it is (identity, privacy handle, capture callbacks:
 * the turn inherited them before) and only gains the flag, which nothing lifts.
 */
export function runUnattendedStep<T>(fn: () => Promise<T>): Promise<T> {
  const open = turnContext.current();
  // #2603 — the kernel's record carries the mark too (`turnContext@1.isUnattended`).
  return runAsUnattendedWork(() =>
    turnContext.run({ ...(open ?? { turnId: '', turnDate: today() }), mcpUnattended: true }, fn),
  );
}

/** ADR 0424 §8 / ADR 0438 §5 — the run was started by a person's channel message. */
export function isChannelTriggered(meta: Pick<StepMeta, 'triggerKind' | 'triggerEventId'>): boolean {
  const eventId = meta.triggerEventId;
  return (meta.triggerKind === 'event' || meta.triggerKind === 'webhook') && eventId !== undefined && isChannelEvent(eventId);
}

/**
 * ADR 0438 §3 — the system an action writes to and what calling it does there:
 * a plugin's tool by its manifest declaration, an MCP tool as undeclared (`unknown`,
 * checked like a write), `webhook.post` as an integration nobody declared.
 */
export function actionEgressTarget(
  toolId: string,
  declaringPluginId: string | undefined,
  toolEffectOf: (system: string, toolName: string) => 'read' | 'write' | 'none' | 'unknown',
): { readonly system: string; readonly effect: 'read' | 'write' | 'none' | 'unknown'; readonly declared: boolean } {
  if (toolId === WEBHOOK_POST_ACTION_ID) return { system: WEBHOOK_POST_ACTION_ID, effect: 'write', declared: false };
  const mcp = parseMcpActionId(toolId);
  if (mcp) return { system: `mcp:${mcp.serverId}`, effect: 'unknown', declared: true };
  const system = declaringPluginId ?? toolId;
  return { system, effect: declaringPluginId ? toolEffectOf(system, toolId) : 'unknown', declared: true };
}

export function stepTurnOrigin(meta: StepMeta, isDiscussion: boolean): LiveTurnOrigin {
  const kind = isDiscussion ? 'discussion' : 'workflow';
  return meta.workflowId ? { kind, ref: meta.workflowId } : { kind };
}

function discussionParticipants(context: JsonObject): readonly string[] | undefined {
  if (context.authorization !== DISCUSSION_AUTHORIZATION || !Array.isArray(context.participants)) return undefined;
  return context.participants.filter((p): p is string => typeof p === 'string');
}

/** #330 C3 — the LAST fenced ```json block in an agent answer, parsed. Size-
 *  capped and tolerant: anything malformed or oversized yields undefined
 *  (guards then treat the verdict as absent — bounded loops, never a crash). */
export function extractFencedJson(text: string, maxBytes = 16_384): JsonValue | undefined {
  const matches = [...text.matchAll(/```json\s*\n([\s\S]*?)```/g)];
  const last = matches[matches.length - 1]?.[1];
  if (!last || Buffer.byteLength(last, 'utf8') > maxBytes) return undefined;
  try {
    return JSON.parse(last) as JsonValue;
  } catch {
    return undefined;
  }
}

/**
 * Refuse an agent step whose run began with a message to a DIFFERENT bot.
 *
 * Three outcomes, and the middle one is the point:
 *
 *  - not a channel trigger → allowed, unchanged (manual, schedule, webhook).
 *  - channel trigger, bot unknown → REFUSED. A channel run whose origin cannot
 *    be established is exactly the case that must not be guessed: the plugin
 *    builds that omit the bot id are the ones that produced the impersonation,
 *    so treating "unknown" as "fine" would keep the hole open for precisely
 *    the deployments that have it.
 *  - channel trigger, bot known → the step must BE that bot's agent.
 */
function assertChannelOriginAllows(
  step: Step,
  context: JsonObject,
  meta: StepMeta,
  registry: OrchestratorRegistry,
  defaultBotKey: DefaultChannelBotKey | undefined,
  log?: (msg: string) => void,
): void {
  // ADR 0435 — a follow-up of a chain that began on a channel stays bound to the agent
  // that channel event was addressed to, at every hop.
  if (meta.triggerKind === 'workflow') {
    // `undefined` = the caller could not say where the chain began. Fail closed like an
    // unreadable record (ADR 0127): only an explicit null means "not a channel chain".
    const origin = meta.triggerOrigin === undefined ? { eventId: 'unknown', addressedAgent: null } : meta.triggerOrigin;
    assertWorkflowOriginAllows(step, origin, log);
    return;
  }
  const eventId = meta.triggerEventId;
  const isChannelTrigger =
    (meta.triggerKind === 'event' || meta.triggerKind === 'webhook') &&
    eventId !== undefined &&
    isChannelEvent(eventId);
  if (!isChannelTrigger) return;

  const botKey = addressedBotKey(context);
  if (botKey === undefined) {
    log?.(
      `[conductor] agent step '${step.id}' refused — run started by '${String(eventId)}' ` +
        `but the payload names no addressed bot, so its permissions cannot be established`,
    );
    throw new Error(
      `agent step '${step.id}' cannot run: the channel event '${String(eventId)}' does not identify ` +
        `the bot it was addressed to, so the step's permissions cannot be bound to it`,
    );
  }

  // The same owner normal chat routes this bot to: a provisioned identity, or
  // — for the configured default bot only — its binding, then the fallback.
  const conversationId =
    typeof context['conversationId'] === 'string' ? context['conversationId'] : undefined;
  const owner = resolveAddressedBot(registry, 'teams', botKey, defaultBotKey, conversationId);
  if (owner.kind === 'refused') {
    const why =
      owner.reason === 'identity-unavailable'
        ? `belongs to Agent '${owner.ownerAgentId}', which is not active`
        : owner.reason === 'no-agent'
          ? 'is the default bot, but no binding or fallback Agent is active for it'
          : 'is neither a provisioned bot nor the configured default bot';
    log?.(`[conductor] agent step '${step.id}' refused — addressed bot '${botKey}' ${why}`);
    throw new Error(
      `agent step '${step.id}' cannot run: the addressed bot '${botKey}' resolves to no active Agent (${why})`,
    );
  }

  if (owner.agentSlug !== step.agentId) {
    log?.(
      `[conductor] agent step '${step.id}' refused — addressed bot '${botKey}' belongs to Agent ` +
        `'${owner.agentSlug}' but the step is configured to run as '${String(step.agentId)}'`,
    );
    throw new Error(
      `agent step '${step.id}' cannot run as '${String(step.agentId)}': the message was addressed to ` +
        `Agent '${owner.agentSlug}'. Work started by a message to a bot runs with that bot's ` +
        `permissions only — configure this step for '${owner.agentSlug}', or trigger the workflow ` +
        `another way.`,
    );
  }
}

/**
 * ADR 0435 — the origin rule for a run a `workflow` trigger started. No origin: the
 * chain began with a manual, scheduled, webhook or non-channel event run, and nothing
 * binds it. An origin whose agent is unknown refuses every agent step (an origin that
 * cannot be established is refused, not guessed — ADR 0127). Otherwise the step must
 * run as the agent the first run's message was addressed to.
 */
function assertWorkflowOriginAllows(
  step: Step,
  origin: WorkflowTriggerOrigin | null,
  log?: (msg: string) => void,
): void {
  if (origin === null) return;
  if (origin.addressedAgent === null) {
    log?.(
      `[conductor] agent step '${step.id}' refused — the workflow chain began with '${origin.eventId}', ` +
        `whose addressed bot resolves to no active Agent`,
    );
    throw new Error(
      `agent step '${step.id}' cannot run: the workflow chain began with the channel event '${origin.eventId}', ` +
        `and the Agent it was addressed to could not be established`,
    );
  }
  if (origin.addressedAgent !== step.agentId) {
    log?.(
      `[conductor] agent step '${step.id}' refused — the workflow chain began with a message to Agent ` +
        `'${origin.addressedAgent}' but the step is configured to run as '${String(step.agentId)}'`,
    );
    throw new Error(
      `agent step '${step.id}' cannot run as '${String(step.agentId)}': the workflow chain began with a ` +
        `message to Agent '${origin.addressedAgent}', and work started by a message to a bot runs with ` +
        `that bot's permissions only — also in the workflows that follow it`,
    );
  }
}

/**
 * ADR-0404 — an agent step whose turn ended degraded: a tool call committed,
 * a later step of the turn threw. Carries the tool ids and the reference for
 * the run record (`runErrorFromThrow` stores the message, redacted); never
 * the notice text, which is written for a person in a chat.
 */
export class AgentStepIncompleteError extends Error {
  readonly committedTools: readonly string[];
  readonly correlationId?: string;

  constructor(stepId: string, answer: Pick<SemanticAnswer, 'committedTools' | 'correlationId'>) {
    const tools = answer.committedTools ?? [];
    super(
      `agent step '${stepId}': the turn did not finish after tools had already run (${tools.join(', ') || 'unknown'})` +
        `${answer.correlationId ? `, reference ${answer.correlationId}` : ''}; not repeated automatically`,
    );
    this.name = 'AgentStepIncompleteError';
    this.committedTools = [...tools];
    if (answer.correlationId) this.correlationId = answer.correlationId;
  }
}
