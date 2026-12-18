import type { ChatTurnInput, ChatTurnResult } from './agentRuntime.js';
import {
  HR_RECORDS_TOOL,
  accessScopeLabels,
  labelsOf,
  runInVerificationContext,
  type ScopedOdooReader,
  type VerificationContext,
} from './factCheckScope.js';
import { installCallAudiences } from './toolAccessScope.js';
import type { LabelSet } from './discretion/labels.js';
import type { PrivacyEgressContinuation } from './privacyEgress.js';
import type { RunTracePayload } from './runTraceCollector.js';
import type {
  TurnRecord,
  FactCheckPipeline,
  FactCheckPrivacy,
  FactCheckStore,
  FactCheckVerdict,
} from '@idaria/fact-check';
import { runWithUsageContext } from '@idaria/usage-telemetry';
import { bindVerdictToClaims } from '@idaria/fact-check';
import { privacyShieldVerdict, systemDataVerdict } from './factCheckDelivery.js';
import {
  modelFacingUserMessage,
  factCheckGate,
  type PrivacyEgressHost,
} from './factCheckPrivacyGate.js';
import {
  extractFailedToolsCalled,
  extractKnowledgeGraphCitationRequired,
  extractKnowledgeGraphRefs,
  extractKnowledgeGraphToolsCalled,
  extractPostconditionViolations,
  extractToolsCalled,
  extractTurnId,
  extractTurnRecords,
} from './factCheckTraceEvidence.js';

/** #2716 / ADR 0442 — the judge's slot of the audience opener, taken when this module loads. */
/** ADR 0447 rule 3 — writes only for a fact check service the kernel built. */
const verifiedAudienceFor = installCallAudiences('factCheck');

export interface FactCheckJudgeOptions {
  /**
   * ADR 0447 rule 3 — the fact check service this judge belongs to: the HR read
   * of a checked pass states its audience only for a service the kernel built.
   * The judge is constructed only inside `FactCheckService`, which passes
   * itself; a marked service must not be handed to code that builds a judge.
   */
  readonly holder: object;
  readonly pipeline: FactCheckPipeline;
  readonly store?: FactCheckStore;
  readonly mode: 'shadow' | 'enforce';
  /** The agent runtime's privacy hand-over surface (feature-detected). */
  readonly host: PrivacyEgressHost;
  readonly log: (msg: string) => void;
  /** #1571 — the agent whose answers are checked (`fact_check_verdicts.agent`). */
  readonly agent?: string;
  /** The tools the answering agent holds: a claim about what it cannot reach
   *  is a self-description unless it names one of their systems. */
  readonly offeredToolNames?: () => ReadonlySet<string> | undefined;
  /** ADR 0424 — the verification context of the pass `input` started, once. */
  readonly takeVerificationContext?: (input: ChatTurnInput) => VerificationContext | undefined;
  /** ADR 0424 — HR records through the HR plugin's scoped tool. */
  readonly scopedHrReader?: () => ScopedOdooReader;
  /** ADR 0424 — hands the scope labels a verification added to the request's
   *  later passes (`ToolReplayLedger.addVerificationLabels`). */
  readonly keepVerificationLabels?: (input: ChatTurnInput, labels: LabelSet) => void;
}

/** #1571 — what the judge knows about one verified request across its passes. */
interface RunState {
  /** The request's turn id: the first pass's, the key of its receipt row. */
  turnId?: string;
  /** #1574 — the Odoo records read by the request's passes. A re-entry
   *  replays the first run's tool calls, so it reads nothing itself. */
  records: TurnRecord[];
}

/** Requests whose state the judge keeps at once — a bound in case a request
 *  ends without `release`; the oldest is dropped beyond it. */
const MAX_TRACKED_RUNS = 256;

/**
 * The part of `FactCheckService` that talks to the injected pipeline and
 * store: the verdict on one turn's answer, bound to its claims, and the one
 * stored row per verified request.
 *
 * Every pipeline request goes through the privacy view of the pass it
 * verifies — the first run, a borderline resample, a correction retry, the
 * stream's retry: each hands its own continuation over (`privacyEgress.ts`),
 * and `verdictFor` takes the view from it (`factCheckGate`). Nothing reaches
 * the fact check's provider unmasked: an answer the fact check may not see is
 * never sent.
 */
export class FactCheckJudge {
  private readonly runs = new Map<string, RunState>();

  constructor(private readonly opts: FactCheckJudgeOptions) {}

  /**
   * #1571 — the request's id for logs: the service's run id plus the turn id
   * the stored verdict, the receipt and the token-usage rows carry, once a
   * pass reported it.
   */
  runLabel(runId: string): string {
    const turnId = this.runs.get(runId)?.turnId;
    return turnId !== undefined ? `${runId} turn=${turnId}` : runId;
  }

  /** Forget a finished request's state (its turn id and records). */
  release(runId: string): void {
    this.runs.delete(runId);
  }

  /** The request's state with this pass's trace evidence folded in. */
  private noteRun(runId: string, turn: Pick<ChatTurnResult, 'runTrace'>): RunState {
    let state = this.runs.get(runId);
    if (state === undefined) {
      state = { records: [] };
      this.runs.set(runId, state);
      if (this.runs.size > MAX_TRACKED_RUNS) {
        const oldest = this.runs.keys().next().value;
        if (oldest !== undefined) this.runs.delete(oldest);
      }
    }
    state.turnId ??= extractTurnId(turn.runTrace);
    const seen = new Set(state.records.map((r) => `${r.model}#${String(r.id)}`));
    for (const record of extractTurnRecords(turn.runTrace) ?? []) {
      const key = `${record.model}#${String(record.id)}`;
      if (!seen.has(key)) {
        seen.add(key);
        state.records.push(record);
      }
    }
    return state;
  }

  /**
   * The verdict on one pass's answer (a `done` event or a turn result),
   * through that pass's privacy gate (`factCheckGate`). An answer Privacy
   * Shield rendered server-side is verified by the prose its model wrote;
   * its rows are system data, and one with no prose is `skipped` /
   * `system_data` in either mode, released as it is. An answer the fact check
   * may not see — behind a shield, a pass that handed over no view to verify
   * through — never reaches the pipeline: `enforce` cannot confirm it and
   * records `unavailable` / `privacy_shield`, which withholds it; `shadow`
   * reports nothing (`undefined`).
   */
  async verdictFor(
    runId: string,
    input: ChatTurnInput,
    turn: Pick<ChatTurnResult, 'answer' | 'runTrace' | 'answerSource'> & { readonly textWithoutData?: string },
    egress: PrivacyEgressContinuation | undefined,
    /** The input of the checked pass, when it is not `input` (a correction
     *  retry runs on its own input): its verification context is looked up
     *  by it. */
    passInput: ChatTurnInput = input,
  ): Promise<FactCheckVerdict | undefined> {
    const run = this.noteRun(runId, turn);
    const gate = factCheckGate(turn.answerSource, egress, this.opts.host);
    if (!gate.verify) {
      this.opts.log(
        `[fact-check/service] verification skipped run=${this.runLabel(runId)}: ${gate.reason}`,
      );
      if (gate.systemData === true) return systemDataVerdict();
      return this.opts.mode === 'enforce' ? privacyShieldVerdict() : undefined;
    }
    // A server-rendered answer: the pipeline checks the prose its model
    // wrote, never `turn.answer`, which holds the rendered real values.
    // #2085 — likewise side-channel data: a streamed `done` carries its
    // rendering in `answer` and the text without it, made at render time, in
    // `textWithoutData`; those rows are system data, never checked. A buffered
    // result's `answer` never holds them (`toSemanticAnswer` renders later).
    const answer =
      gate.renderedProse === true && gate.privacy !== undefined
        ? await this.restoredProse(gate.privacy)
        : (turn.textWithoutData ?? turn.answer);
    // ADR 0424 — HR records are read only for the readers of the checked
    // pass, through the HR plugin's scoped tool, and only when the agent holds
    // that tool itself (it could have read them in its turn). Outside a known
    // pass nothing is read; the claim stays unverified.
    const context = this.opts.takeVerificationContext?.(passInput);
    const base =
      context !== undefined && this.offeredTools()?.includes(HR_RECORDS_TOOL) === true
        ? this.opts.scopedHrReader?.()
        : undefined;
    // Only the HR read runs in the checked pass's context: the rest of the
    // verification (model calls, graph reads) stays outside it.
    const hrReader: ScopedOdooReader | undefined =
      context !== undefined && base !== undefined
        ? { execute: (req) => runInVerificationContext(verifiedAudienceFor(this.opts.holder), context, () => base.execute(req)) }
        : undefined;
    // #1571 — the fact check's model calls run after the turn's own context
    // closed; their token-usage rows carry the request's turn id explicitly.
    const verify = async (): Promise<FactCheckVerdict> => {
      const verdict = await this.safeVerify(runId, input, answer, turn.runTrace, gate.privacy, run.records, hrReader);
      // The pass's label state now holds what an HR read added; a later pass
      // of this request starts with those scope labels.
      const scopes = accessScopeLabels(labelsOf(context));
      if (scopes.labels.length > 0) this.opts.keepVerificationLabels?.(input, scopes);
      return verdict;
    };
    return run.turnId !== undefined
      ? runWithUsageContext(
          {
            turnId: run.turnId,
            ...(input.sessionScope !== undefined ? { sessionId: input.sessionScope } : {}),
          },
          verify,
        )
      : verify();
  }

  /** The agent's tools as a list, or `undefined` when unknown (a lookup that
   *  throws counts as unknown: the detector then keeps its older rule). */
  private offeredTools(): string[] | undefined {
    try {
      const names = this.opts.offeredToolNames?.();
      return names ? [...names] : undefined;
    } catch (err) {
      this.opts.log(`[fact-check/service] offered tools unknown: ${errMsg(err)}`);
      return undefined;
    }
  }

  /** The rendered answer's prose with the turn's prompt surrogates restored —
   *  what the user reads above the rows. The masked prose when restore fails:
   *  it holds no real value, so the pipeline may still see it. */
  private async restoredProse(privacy: FactCheckPrivacy): Promise<string> {
    try {
      return await privacy.restore(privacy.wireAnswer);
    } catch (err) {
      this.opts.log(`[fact-check/service] prose restore FAIL: ${errMsg(err)}`);
      return privacy.wireAnswer;
    }
  }

  async safeVerify(
    runId: string,
    input: ChatTurnInput,
    answer: string,
    runTrace: RunTracePayload | undefined,
    privacy: FactCheckPrivacy | undefined,
    turnRecords?: readonly TurnRecord[],
    hrReader?: ScopedOdooReader,
  ): Promise<FactCheckVerdict> {
    const domainToolsCalled = extractToolsCalled(runTrace);
    const toolPostconditionViolations = extractPostconditionViolations(runTrace);
    const knowledgeGraphToolsCalled = extractKnowledgeGraphToolsCalled(runTrace);
    const knowledgeGraphRefs = extractKnowledgeGraphRefs(runTrace);
    const knowledgeGraphCitationRequired = extractKnowledgeGraphCitationRequired(runTrace);
    const failedToolsCalled = extractFailedToolsCalled(runTrace);
    const offeredToolNames = this.offeredTools();
    let returned: unknown;
    try {
      returned = await this.opts.pipeline.verify({
        runId,
        // What the turn's model saw — never an MCP input-card envelope.
        userMessage: modelFacingUserMessage(input.userMessage),
        answer,
        ...(domainToolsCalled ? { domainToolsCalled } : {}),
        ...(toolPostconditionViolations.length > 0
          ? { toolPostconditionViolations }
          : {}),
        ...(knowledgeGraphToolsCalled !== undefined
          ? { knowledgeGraphToolsCalled }
          : {}),
        ...(knowledgeGraphRefs ? { knowledgeGraphRefs } : {}),
        ...(knowledgeGraphCitationRequired !== undefined
          ? { knowledgeGraphCitationRequired }
          : {}),
        ...(failedToolsCalled ? { failedToolsCalled } : {}),
        ...(offeredToolNames ? { offeredToolNames } : {}),
        ...(turnRecords && turnRecords.length > 0 ? { turnRecords } : {}),
        ...(hrReader ? { hrReader } : {}),
        // The pass's privacy view: every model request of the fact check goes
        // through it (absent only when no shield is installed).
        ...(privacy ? { privacy } : {}),
      });
    } catch (err) {
      this.opts.log(`[fact-check/service] pipeline FAIL: ${errMsg(err)}`);
      // Nothing was checked. The reason is a closed code: this verdict is
      // summarised onto the stream, the message stays in the log line above.
      return {
        status: 'unavailable',
        reason: 'pipeline_error',
        claims: [],
        latencyMs: 0,
      };
    }
    // Everything below acts on this verdict, so it is bound once, here: the
    // status its claims back, a closed reason. What did not hold is logged
    // with the raw value; the stream only ever sees the bound verdict.
    const bound = bindVerdictToClaims(returned);
    if (bound.problem !== undefined) {
      this.opts.log(`[fact-check/service] pipeline verdict not taken as returned: ${bound.problem}`);
    }
    return bound.verdict;
  }

  async persist(
    runId: string,
    input: ChatTurnInput,
    verdict: FactCheckVerdict,
    retryCount: number,
  ): Promise<void> {
    const store = this.opts.store;
    if (!store) return;
    try {
      // #1571 — the row carries the request's turn id (the receipt's key and
      // the token-usage rows' turn id) and the agent that answered.
      await store.persist({
        input: {
          runId: this.runs.get(runId)?.turnId ?? runId,
          ...(this.opts.agent !== undefined ? { agent: this.opts.agent } : {}),
          userMessage: input.userMessage,
          answer: '', // intentionally omitted — no PII beyond what's already
          // captured in session_logger/graph. The store only uses `runId`.
        },
        verdict,
        mode: this.opts.mode,
        retryCount,
      });
    } catch (err) {
      this.opts.log(`[fact-check/service] persist FAIL: ${errMsg(err)}`);
    }
  }
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
