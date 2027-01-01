/**
 * Stub agent runtime for the fact check wrapper's privacy hand-over tests. It
 * implements `markPrivacyFinalizeHeld` / `takePrivacyEgress` /
 * `isPrivacyShieldActive` with recording continuations, so a test pins the
 * wrapper's side of the contract: which view reaches the pipeline, when
 * `done` is emitted, and how often each turn is finalized. Like the real
 * agent runtime, a pass that throws or whose stream ends before `done` hands
 * nothing over and settles its own receipt (`closeUndeliveredPass`).
 */

import { strict as assert } from 'node:assert';

import type {
  ClaimVerdict,
  FactCheckInput,
  FactCheckPipeline,
  FactCheckPrivacy,
  FactCheckVerdict,
} from '@idaria/fact-check';
import type { PrivacyReceipt } from '@idaria/plugin-api';
import type {
  ChatStreamEvent,
  ChatTurnInput,
  ChatTurnResult,
} from '../../packages/harness-channel-sdk/src/chatAgent.js';
import { toSemanticAnswer, type AgentRuntime } from '../../packages/harness-agent-runtime/src/agentRuntime.js';
import type { PrivacyEgressContinuation } from '../../packages/harness-agent-runtime/src/privacyEgress.js';
import type { ToolReplayLedger } from '../../packages/harness-agent-runtime/src/toolReplayLedger.js';

export interface RecordingContinuation extends PrivacyEgressContinuation {
  finalizeCalls: number;
  readonly receipt: PrivacyReceipt;
}

export interface ContinuationOpts {
  readonly wireAnswer?: string | undefined;
  /** The prompt the turn's model received; defaults to the run's input. */
  readonly wireUserMessage?: string;
  readonly maskWouldAlter?: boolean;
  readonly unresolved?: number;
  /** A server-rendered answer with no model prose (system data only). */
  readonly systemDataOnly?: boolean;
  /** What the view's `restore` maps the wire answer to; identity by default. */
  readonly restore?: (text: string) => string;
}

function receiptFor(n: number): PrivacyReceipt {
  return {
    datasetsInterned: n,
    fieldsMasked: 0,
    fieldsCleartext: 0,
    verbsExecuted: [],
    pseudonymProjectionUsed: false,
    verifierEgress: { requests: n, maskedSpans: [] },
  };
}

function recordingContinuation(
  n: number,
  opts: ContinuationOpts,
  input: ChatTurnInput,
  /** Like the real agent runtime: a bound request ledger collects the
   *  receipt, and the earliest pass with one owns the request's one row. */
  ledger: ToolReplayLedger | undefined,
  rows: PrivacyReceipt[],
): RecordingContinuation {
  // Taken at hand-over: the continuation is finalized after the next pass began.
  const pass = ledger?.pass ?? 0;
  const receipt = receiptFor(n);
  const view: FactCheckPrivacy | undefined =
    opts.wireAnswer === undefined
      ? undefined
      : {
          wireUserMessage: opts.wireUserMessage ?? input.userMessage,
          wireAnswer: opts.wireAnswer,
          admitWireView: async () => undefined,
          projectForWire: async (t) => t,
          restore: async (t) => (opts.restore ? opts.restore(t) : t),
        };
  const c: RecordingContinuation = {
    receiptId: `turn-${String(n)}`,
    factCheckPrivacy: view,
    systemDataOnly: opts.systemDataOnly === true,
    receipt,
    finalizeCalls: 0,
    maskWouldAlter: async () => opts.maskWouldAlter === true,
    countUnresolvedSurrogates: async () => opts.unresolved ?? 0,
    finalize: async () => {
      c.finalizeCalls += 1;
      if (ledger === undefined) rows.push(receipt);
      else {
        ledger.receipts.add(receipt, {
          pass,
          rowId: c.receiptId,
          write: async (merged) => {
            rows.push(merged);
          },
        });
      }
      return receipt;
    },
  };
  return c;
}

/** The receipt a pass that never handed over settles itself (run index
 *  `run`); its verb names the run, so a merged receipt shows it. */
export function undeliveredReceipt(run: number): PrivacyReceipt {
  return {
    datasetsInterned: 0,
    fieldsMasked: 0,
    fieldsCleartext: 0,
    verbsExecuted: [`undelivered-run-${String(run)}`],
    pseudonymProjectionUsed: false,
  };
}

export interface StubState {
  readonly marks: ChatTurnInput[];
  readonly runs: ChatTurnInput[];
  readonly continuations: RecordingContinuation[];
  /** The receipts of passes that threw or ended before `done`, settled by
   *  the agent runtime itself (only with `privacyActive`). */
  readonly undelivered: PrivacyReceipt[];
  /** The receipt rows written (`turn_receipts`): one per request. */
  readonly rows: PrivacyReceipt[];
  streamClosed: boolean;
}

export function stubAgentRuntime(opts: {
  readonly results?: readonly ChatTurnResult[];
  readonly stream?: readonly ChatStreamEvent[];
  /** Hand the finalisation over when marked (a privacy provider is wired). */
  readonly handOver?: boolean;
  readonly privacyActive?: boolean;
  /** Per-turn continuation options, by run index; default: a view whose
   *  wire answer is the run's own answer. */
  readonly continuation?: (index: number, result: ChatTurnResult) => ContinuationOpts;
  readonly throwOnRun?: number;
}): { agentRuntime: AgentRuntime; state: StubState } {
  const held = new WeakSet<object>();
  const stashed = new WeakMap<object, RecordingContinuation>();
  const ledgers = new WeakMap<object, ToolReplayLedger>();
  const state: StubState = {
    marks: [],
    runs: [],
    continuations: [],
    undelivered: [],
    rows: [],
    streamClosed: false,
  };
  /** A pass that ended without handing over closes itself, like the real
   *  agent runtime: its receipt is the turn's own row, or joins the bound
   *  request's with the pass's offer to own the row — which an earlier pass
   *  with a receipt takes over. */
  const closeUndelivered = (input: ChatTurnInput, run: number): void => {
    held.delete(input);
    if (opts.privacyActive !== true) return;
    const receipt = undeliveredReceipt(run);
    state.undelivered.push(receipt);
    const ledger = ledgers.get(input);
    if (ledger === undefined) {
      state.rows.push(receipt);
      return;
    }
    ledger.receipts.add(receipt, {
      pass: ledger.pass,
      rowId: `turn-undelivered-${String(run)}`,
      write: async (merged) => {
        state.rows.push(merged);
      },
    });
  };
  const handOver = (input: ChatTurnInput, result: ChatTurnResult): void => {
    if (!held.delete(input) || opts.handOver !== true) return;
    const index = state.continuations.length;
    const c = recordingContinuation(
      index + 1,
      opts.continuation?.(index, result) ?? { wireAnswer: result.answer },
      input,
      ledgers.get(input),
      state.rows,
    );
    state.continuations.push(c);
    stashed.set(input, c);
  };
  const agentRuntime = {
    agentId: 'default',
    markScreeningReentry(): void {},
    bindToolReplayLedger(input: ChatTurnInput, ledger: ToolReplayLedger): () => void {
      ledgers.set(input, ledger);
      return () => {
        if (ledgers.get(input) === ledger) ledgers.delete(input);
      };
    },
    markPrivacyFinalizeHeld(input: ChatTurnInput): void {
      state.marks.push(input);
      held.add(input);
    },
    takePrivacyEgress(input: ChatTurnInput): PrivacyEgressContinuation | undefined {
      const c = stashed.get(input);
      stashed.delete(input);
      return c;
    },
    isPrivacyShieldActive: (): boolean => opts.privacyActive === true,
    // #3197 — the runtime's delivery step, here the plain converter.
    deliverChatAnswer: (result: ChatTurnResult) => toSemanticAnswer(result),
    async runTurn(input: ChatTurnInput): Promise<ChatTurnResult> {
      const index = state.runs.length;
      state.runs.push(input);
      if (opts.throwOnRun === index) {
        closeUndelivered(input, index);
        throw new Error('turn failed');
      }
      const result = opts.results?.[index] ?? opts.results?.[opts.results.length - 1];
      assert.ok(result, 'stub has no scripted result');
      handOver(input, result);
      return result;
    },
    async *chatStream(input: ChatTurnInput): AsyncGenerator<ChatStreamEvent> {
      const index = state.runs.length;
      state.runs.push(input);
      let reachedDone = false;
      try {
        for (const event of opts.stream ?? []) {
          if (event.type === 'done') {
            handOver(input, { answer: event.answer, toolCalls: 0, iterations: 0 });
            reachedDone = true;
          }
          await Promise.resolve();
          yield event;
        }
      } finally {
        if (!reachedDone) closeUndelivered(input, index);
        state.streamClosed = true;
      }
    },
  };
  return { agentRuntime: agentRuntime as unknown as AgentRuntime, state };
}

/** A pipeline that returns `sequence` in order and records its inputs. */
export function verdicts(sequence: readonly FactCheckVerdict[]): {
  pipeline: FactCheckPipeline;
  inputs: FactCheckInput[];
  onVerify: { hook?: () => void };
} {
  const inputs: FactCheckInput[] = [];
  const onVerify: { hook?: () => void } = {};
  let i = 0;
  const pipeline = {
    verify: async (input: FactCheckInput): Promise<FactCheckVerdict> => {
      inputs.push(input);
      onVerify.hook?.();
      const v = sequence[i] ?? sequence[sequence.length - 1]!;
      i += 1;
      return v;
    },
  } as unknown as FactCheckPipeline;
  return { pipeline, inputs, onVerify };
}

/** A pipeline whose every verification throws. */
export function failingPipeline(): FactCheckPipeline {
  return {
    verify: async (): Promise<FactCheckVerdict> => {
      throw new Error('fact check provider down');
    },
  } as unknown as FactCheckPipeline;
}

const CLAIM = {
  id: 'c_001',
  text: 'Die Rechnung ist offen',
  type: 'qualitative' as const,
  expectedSource: 'odoo' as const,
  relatedEntities: [],
};
// The channel badge only shows when at least one claim was checked.
export const APPROVED: FactCheckVerdict = {
  status: 'approved',
  claims: [{ status: 'verified', claim: CLAIM, source: 'odoo' }],
  latencyMs: 0,
};
const CONFIRMED_CLAIM = { ...CLAIM, id: 'c_002', text: 'Die Rechnung ist gebucht' };
// Borderline (#132): one claim confirmed, one a check could not confirm —
// the only shape that buys a re-sample (`isBorderlineVerdict`).
export const BORDERLINE: FactCheckVerdict = {
  status: 'approved_with_disclaimer',
  claims: [
    { status: 'verified', claim: CONFIRMED_CLAIM, source: 'odoo' },
    { status: 'unverified', claim: CLAIM, reason: 'no evidence' },
  ],
  unverified: [{ status: 'unverified', claim: CLAIM, reason: 'no evidence' }],
  latencyMs: 0,
};
export const TRUTH = 'Tatsaechlich-Wert-4711';
const CONTRADICTION: ClaimVerdict = {
  status: 'contradicted',
  claim: CLAIM,
  truth: TRUTH,
  source: 'odoo',
  detail: `Δ=${TRUTH}`,
};
export const BLOCKED: FactCheckVerdict = {
  status: 'blocked',
  claims: [CONTRADICTION],
  contradictions: [CONTRADICTION],
  latencyMs: 0,
};

export function turn(answer: string, extra: Partial<ChatTurnResult> = {}): ChatTurnResult {
  return { answer, toolCalls: 0, iterations: 1, ...extra };
}

export const SILENT = (): void => undefined;
