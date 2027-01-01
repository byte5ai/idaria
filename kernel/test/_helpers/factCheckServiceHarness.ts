/**
 * Drives a REAL `FactCheckService` over a scripted agent runtime and a stubbed
 * fact check pipeline, and records what the service hands each collaborator.
 *
 * For the stream path it also records which events the consumer had already
 * received at the moment the pipeline was asked for a verdict. The service is
 * an async generator the consumer pulls from, so that snapshot is exact: an
 * event the consumer holds when `verify` runs was delivered before the
 * verdict existed.
 */

import type {
  FactCheckInput,
  FactCheckPipeline,
  FactCheckStore,
  FactCheckVerdict,
} from '@idaria/fact-check';

import type {
  ChatStreamEvent,
  ChatStreamObserver,
  ChatTurnInput,
  ChatTurnResult,
} from '../../packages/harness-channel-sdk/src/chatAgent.js';
import type { SemanticAnswer } from '../../packages/harness-channel-sdk/src/outgoing.js';
import { toSemanticAnswer, type AgentRuntime } from '../../packages/harness-agent-runtime/src/agentRuntime.js';
import type { TurnHookRunner } from '../../packages/harness-agent-runtime/src/turnHooks.js';
import { FactCheckService } from './kernelBuiltHoldersSrc.js';

/** A verdict the stub pipeline returns, or an error it rejects with. */
export type ScriptedVerdict = FactCheckVerdict | Error;

export interface FactCheckHarnessOptions {
  mode: 'shadow' | 'enforce';
  enabled?: boolean;
  /** One event script per `agentRuntime.chatStream` call; the last repeats. */
  streams?: readonly (readonly ChatStreamEvent[])[];
  /** One result per `agentRuntime.runTurn` call; the last repeats. */
  results?: readonly ChatTurnResult[];
  /** One verdict per `pipeline.verify` call; the last repeats. */
  verdicts: readonly ScriptedVerdict[];
  maxRetries?: number;
  /** Administrator locale for the withheld-answer notice. */
  locale?: string;
  /** Called when the pipeline is asked for a verdict, before it answers — for
   *  a consumer outside the harness (a wrapping agent) to snapshot what it
   *  holds at that moment. */
  onVerify?: () => void;
  /** ADR 0424 — the agent runtime hands out a verification context per pass
   *  input (recorded in `takenContexts`). */
  verificationContexts?: boolean;
}

export interface PersistedRow {
  status: FactCheckVerdict['status'];
  retryCount: number;
  mode: 'shadow' | 'enforce';
}

/** #1571 — the `run_id` and `agent` a stored row carries. */
export interface PersistedIds {
  runId: string;
  agent?: string;
}

export interface FactCheckHarness {
  readonly service: FactCheckService;
  /** The input of each `pipeline.verify` call. */
  readonly verifyInputs: FactCheckInput[];
  /** Event types the stream consumer held when each `verify` call ran. */
  readonly receivedAtVerify: string[][];
  readonly streamCalls: { input: ChatTurnInput; observer: ChatStreamObserver | undefined }[];
  readonly runTurnInputs: ChatTurnInput[];
  /** ADR 0424 — the pass inputs a verification context was taken for. */
  readonly takenContexts: ChatTurnInput[];
  /** Inputs passed to `markScreeningReentry`, by identity. */
  readonly reentries: ChatTurnInput[];
  readonly persisted: PersistedRow[];
  readonly persistedIds: PersistedIds[];
  /** Turn-hook points the service fired. */
  readonly hookPoints: string[];
  /** Every line the service logged. */
  readonly logs: string[];
  /** Correlation ids of the MCP input forms the service discarded. */
  readonly discardedMcpInputs: string[];
  /** Drains `service.chatStream` and returns every event it yielded. */
  stream(input?: ChatTurnInput, observer?: ChatStreamObserver): Promise<ChatStreamEvent[]>;
}

export const USER_INPUT: ChatTurnInput = {
  userMessage: 'Wie hoch war der Umsatz im dritten Quartal?',
  sessionScope: 'scope-1',
};

function pick<T>(list: readonly T[], index: number, what: string): T {
  const value = list[Math.min(index, list.length - 1)];
  if (value === undefined) throw new Error(`harness: no ${what} scripted`);
  return value;
}

export function createFactCheckHarness(opts: FactCheckHarnessOptions): FactCheckHarness {
  const received: ChatStreamEvent[] = [];
  const verifyInputs: FactCheckInput[] = [];
  const receivedAtVerify: string[][] = [];
  const streamCalls: FactCheckHarness['streamCalls'] = [];
  const runTurnInputs: ChatTurnInput[] = [];
  const takenContexts: ChatTurnInput[] = [];
  const reentries: ChatTurnInput[] = [];
  const persisted: PersistedRow[] = [];
  const persistedIds: PersistedIds[] = [];
  const hookPoints: string[] = [];
  const logs: string[] = [];
  const discardedMcpInputs: string[] = [];
  const streams = opts.streams ?? [];
  const results = opts.results ?? [];

  // ADR-0404 — a recognisable stand-in for the localized notice.
  const expandDegradedResult = (result: ChatTurnResult): ChatTurnResult =>
    result.degraded === true
      ? { ...result, answer: `expanded(${(result.committedTools ?? []).join(',')})` }
      : result;

  const agentRuntime = {
    agentId: 'default',
    ...(opts.verificationContexts
      ? {
          takeVerificationContext(input: ChatTurnInput) {
            takenContexts.push(input);
            return {
              audience: { kind: 'readers', readers: async () => [] },
              discretion: undefined,
              turn: { turnId: `t${String(takenContexts.length)}`, agentSlug: 'default', turnDate: '2026-12-08' },
            };
          },
        }
      : {}),
    markScreeningReentry(input: ChatTurnInput): void {
      reentries.push(input);
    },
    discardMcpInputCard(correlationId: string): void {
      discardedMcpInputs.push(correlationId);
    },
    // The scripted turns run no tools; the request ledger has nothing to
    // replay (`factCheckServiceWriteSafety.test.ts` drives a real one).
    bindToolReplayLedger(): () => void {
      return () => undefined;
    },
    async *chatStream(
      input: ChatTurnInput,
      observer?: ChatStreamObserver,
    ): AsyncGenerator<ChatStreamEvent> {
      const script = pick(streams, streamCalls.length, 'stream');
      streamCalls.push({ input, observer });
      for (const event of script) {
        await Promise.resolve();
        yield event;
      }
    },
    expandDegradedResult,
    // #3197 — the runtime's delivery step: the stand-in expansion, then the converter.
    deliverChatAnswer(result: ChatTurnResult): SemanticAnswer {
      return toSemanticAnswer(expandDegradedResult(result));
    },
    runTurn(input: ChatTurnInput): Promise<ChatTurnResult> {
      const result = pick(results, runTurnInputs.length, 'runTurn result');
      runTurnInputs.push(input);
      return Promise.resolve(result);
    },
  } as unknown as AgentRuntime;

  const pipeline = {
    verify(input: FactCheckInput): Promise<FactCheckVerdict> {
      const next = pick(opts.verdicts, verifyInputs.length, 'verdict');
      verifyInputs.push(input);
      receivedAtVerify.push(received.map((e) => e.type));
      opts.onVerify?.();
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
    },
  } as unknown as FactCheckPipeline;

  const store = {
    persist(row: {
      input: { runId: string; agent?: string };
      verdict: FactCheckVerdict;
      retryCount: number;
      mode: 'shadow' | 'enforce';
    }) {
      persisted.push({ status: row.verdict.status, retryCount: row.retryCount, mode: row.mode });
      persistedIds.push({
        runId: row.input.runId,
        ...(row.input.agent !== undefined ? { agent: row.input.agent } : {}),
      });
      return Promise.resolve();
    },
  } as unknown as FactCheckStore;

  const turnHookRegistry: TurnHookRunner = {
    run(point) {
      hookPoints.push(point);
      return Promise.resolve([]);
    },
  };

  const service = new FactCheckService({
    agentRuntime,
    pipeline,
    store,
    enabled: opts.enabled ?? true,
    mode: opts.mode,
    maxRetries: opts.maxRetries ?? 1,
    log: (line: string) => {
      logs.push(line);
    },
    turnHookRegistry,
    ...(opts.locale !== undefined ? { locale: opts.locale } : {}),
  });

  return {
    service,
    verifyInputs,
    receivedAtVerify,
    streamCalls,
    runTurnInputs,
    takenContexts,
    reentries,
    persisted,
    persistedIds,
    hookPoints,
    logs,
    discardedMcpInputs,
    async stream(input = USER_INPUT, observer) {
      received.length = 0;
      for await (const event of service.chatStream(input, observer)) received.push(event);
      return [...received];
    },
  };
}
